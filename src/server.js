// Supper Call server. Runs on the Sprite as a Service on :8080, so it restarts
// whenever an inbound request (a webhook, a tool call, the hourly tick) wakes
// the Sprite from sleep.
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, IS_SPRITE } from './lib/env.js';
import { runtime, profile, saveCall, listCalls, logEvent, readJson } from './lib/store.js';
import { connected, connectorStatus } from './lib/connectors.js';
import { checkFoods, ruleCount } from './rules.js';
import { processCall } from './pipeline.js';
import { tick } from './schedule.js';
import { callFamily, callNotes, familyMessage } from './family.js';
import { syncBox } from './intake.js';
import { boxFolders } from './box.js';
import { weeklyReportHook, weekOf } from './report.js';
import { localNow } from './schedule.js';

const startedAt = new Date();

// Run on every tick, before deciding whether to call.
export const tickHooks = {
  box: async () => (boxFolders() && await connected('box') ? syncBox() : null),
  report: weeklyReportHook,
};

// ---------------------------------------------------------------- helpers
const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});

const send = (res, status, body, type = 'application/json') => {
  res.writeHead(status, { 'Content-Type': type });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
};

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// ElevenLabs-Signature: t=<unix>,v0=<hex hmac-sha256 of "<t>.<raw body>">
function verifyElevenLabs(raw, header, secret, toleranceSec = 1800) {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(',').map((p) => {
    const i = p.indexOf('='); return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
  }));
  if (!parts.t || !parts.v0) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSec) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${parts.t}.${raw}`).digest('hex');
  return safeEqual(expected, parts.v0);
}

// Shared secrets live in the Sprite's runtime.json, never in the repo.
const headerMatches = (req, header, key) => {
  const token = runtime.get()[key];
  return Boolean(token) && safeEqual(req.headers[header] || '', token);
};
const toolAuthorized = (req) => headerMatches(req, 'x-tool-token', 'tool_token');

const parseJson = (raw) => { try { return JSON.parse(raw || '{}'); } catch { return null; } };

// ---------------------------------------------------------------- routes
async function checkFoodsTool(req, res) {
  if (!toolAuthorized(req)) return send(res, 401, { error: 'unauthorized' });
  const body = parseJson(await readBody(req));
  if (!body) return send(res, 400, { error: 'bad json' });
  const matches = checkFoods(body.foods || '', profile().meds);
  logEvent('tool.check_foods', { conversation_id: body.conversation_id, foods: body.foods, matches: matches.map((m) => m.rule_id) });
  if (body.conversation_id && matches.length) {
    const prev = readJson(`calls/${body.conversation_id}.json`);
    saveCall(body.conversation_id, { live_matches: [...(prev?.live_matches || []), ...matches] });
  }
  return send(res, 200, matches.length
    ? { matches: matches.map(({ drug, say, pharmacist_question }) => ({ drug, say, pharmacist_question })) }
    : { matches: [], message: 'No warnings on her medicine labels for these foods.' });
}

async function redFlagTool(req, res) {
  if (!toolAuthorized(req)) return send(res, 401, { error: 'unauthorized' });
  const body = parseJson(await readBody(req)) || {};
  const p = profile();
  const id = body.conversation_id || `red-flag-${Date.now()}`;
  logEvent('tool.red_flag', { conversation_id: id });
  const call = saveCall(id, { red_flag: { at: new Date().toISOString(), what_she_said: body.what_she_said } });
  // Only promise what we can do: the family is phoned only if the family line is set up.
  const canAlert = Boolean(p.family_phone && runtime.get().family_agent_id);
  send(res, 200, {
    ok: true,
    family_alert: canAlert ? 'calling now' : 'not set up',
    say: `Please hang up now and call ${p.emergency_number}.${canAlert ? ` I'm phoning ${p.family_name} right away.` : ''}`,
  });
  if (canAlert) {
    const decision = { level: 'emergency', reasons: ['she mentioned an emergency symptom'] };
    const alert = await callFamily({ level: 'emergency', message: familyMessage(call, decision, p), notes: callNotes(call, decision) }, p);
    saveCall(id, { red_flag_alert: alert });
  }
}

async function elevenLabsWebhook(req, res) {
  const raw = await readBody(req);
  const secret = runtime.get().webhook_secret || process.env.ELEVENLABS_WEBHOOK_SECRET;
  // The URL is public, so never accept unsigned call data (it would let anyone
  // write fake calls). Without a secret, the tick and scripts/call.mjs poll instead.
  if (!secret) {
    logEvent('webhook.rejected', { reason: 'no signing secret configured' });
    return send(res, 503, { error: 'webhook signing secret not configured' });
  }
  const verified = verifyElevenLabs(raw, req.headers['elevenlabs-signature'], secret);
  if (!verified) {
    logEvent('webhook.rejected', { reason: 'bad signature' });
    return send(res, 401, { error: 'bad signature' });
  }
  const event = parseJson(raw);
  if (!event?.type) return send(res, 400, { error: 'bad payload' });
  send(res, 200, { ok: true }); // ack fast; ElevenLabs only needs a 200

  const d = event.data || {};
  // Only her calls are processed; the family line's own calls are not hers.
  const own = runtime.get().agent_id;
  if (d.agent_id && own && d.agent_id !== own) return logEvent('webhook.other_agent', { type: event.type, conversation_id: d.conversation_id });
  if (event.type === 'call_initiation_failure') {
    logEvent('call.failed', { conversation_id: d.conversation_id, reason: d.failure_reason });
    saveCall(d.conversation_id, { status: 'failed', outcome: 'missed', failure_reason: d.failure_reason, processed_at: new Date().toISOString() });
    return;
  }
  if (event.type !== 'post_call_transcription') return logEvent('webhook.ignored', { type: event.type });
  await processCall(d, { verified });
}

// Pinged by the scheduled Fly Machine; the request itself wakes the Sprite.
async function tickRoute(req, res) {
  if (!headerMatches(req, 'x-tick-token', 'tick_token')) return send(res, 401, { error: 'unauthorized' });
  await readBody(req);
  send(res, 200, await tick(new Date(), tickHooks));
}

// ---------------------------------------------------------------- status page
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const PROVIDERS = ['elevenlabs', 'ollama', 'typesafe', 'box', 'pinecone', 'apify'];
const LEVEL = { emergency: 'Emergency: family phoned', alert: 'Family phoned tonight', review: 'Needs a human read', weekly: 'Weekly report only' };

function callCard(c) {
  const d = c.decision;
  const jev = c.jev?.answers;
  const steps = c.steps ? Object.entries(c.steps).map(([k, v]) => `<span>${esc(k)}: <b>${esc(v.by)}</b>${v.model ? ` (${esc(v.model)})` : ''}${v.note || v.error ? ` <i>${esc(v.note || v.error)}</i>` : ''}</span>`).join(' ') : '';
  return `
    <article>
      <h3>${esc(c.started_at || c.placed_at || c.updated_at)} · ${esc(c.outcome || c.status || '')} ${c.red_flag ? '· <b class="red">RED FLAG</b>' : ''}</h3>
      ${d ? `<p class="decision ${esc(d.level)}"><b>${esc(LEVEL[d.level] || d.level)}</b> · decided by ${esc(d.by)} · ${esc(d.reasons.join('; '))}${c.alert ? ` · family ${c.alert.sent ? 'phoned' : `not phoned (${esc(c.alert.reason)})`}` : ''}</p>` : ''}
      <p>${esc(c.summary || c.failure_reason || '')}</p>
      ${c.facts ? `<p class="facts">${Object.entries(c.facts).filter(([, v]) => v !== null && v !== '' && !(Array.isArray(v) && !v.length) && typeof v !== 'object').map(([k, v]) => `<span>${esc(k)}: <b>${esc(v)}</b></span>`).join(' ')}</p>` : ''}
      ${(c.findings || []).map((f) => `<blockquote class="${esc(f.severity)}"><b>${esc(f.drug)}</b> (${esc(f.trigger)}): “${esc(f.label_quote)}” <a href="${esc(f.label_url)}">FDA label</a></blockquote>`).join('')}
      ${jev ? `<p class="jev">TypeSafe Jev: ${Object.entries(jev).map(([k, a]) => `<span>${esc(k.replace(/_/g, ' '))} <b>${a.noul != null ? `${Math.round(a.noul * 100)}%` : a.score != null ? `${a.score.toFixed(1)}/2` : esc(a.choice)}</b></span>`).join(' ')}</p>` : ''}
      ${steps ? `<p class="steps">${steps}</p>` : ''}
    </article>`;
}

// The status page shows health information, so it needs the private key that
// setup-agent prints (…/?k=<status_key>). Without it: a bare "I'm awake".
const PRIVATE = '<!doctype html><meta charset="utf-8"><title>Supper Call</title><p>Supper Call is awake. This page is private.</p>';
const keyOk = (req) => {
  const key = runtime.get().status_key;
  return Boolean(key) && safeEqual(new URL(req.url, 'http://x').searchParams.get('k') || '', key);
};

// This week's report as plain text (the same Markdown that goes to Box).
function reportPage(req, res) {
  if (!keyOk(req)) return send(res, 401, PRIVATE, 'text/html; charset=utf-8');
  const p = profile();
  const monday = weekOf(localNow(new Date(), p.timezone || 'UTC').date)[0];
  const saved = readJson(`reports/${monday}.json`);
  send(res, 200, saved?.markdown || 'No report yet this week. It is written on Sunday evening.', 'text/plain; charset=utf-8');
}

async function statusPage(req, res) {
  if (!keyOk(req)) return send(res, 401, PRIVATE, 'text/html; charset=utf-8');
  const p = profile();
  const s = readJson('schedule.json', {});
  const conns = await connectorStatus(PROVIDERS).catch(() => ({}));
  const meds = p.meds.filter((m) => m.approved !== false).map((m) => `${m.name} ${m.dose || ''}`.trim()).join(', ') || 'none approved yet';
  const rows = listCalls().slice(0, 10).map(callCard).join('') || '<p>No calls yet.</p>';
  send(res, 200, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Supper Call</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#222}
h1{margin-bottom:0}small{color:#666}article{border-top:1px solid #ddd;padding:.5rem 0}
.facts span,.jev span,.steps span,.conns span{display:inline-block;margin-right:1rem;font-size:.9em}
.steps,.jev{color:#555}.conns .off{color:#999;text-decoration:line-through}
blockquote{margin:.5rem 0;padding:.5rem;border-left:4px solid #c90;background:#fff8e6}
blockquote.alert{border-color:#c33;background:#fdecec}.red{color:#c33}
.decision{padding:.25rem .5rem;border-radius:4px;background:#eef}.decision.emergency,.decision.alert{background:#fdecec}.decision.review{background:#fff8e6}</style>
<h1>Supper Call</h1>
<small>Awake since ${esc(startedAt.toISOString())} · ${IS_SPRITE ? 'running on a Fly.io Sprite' : 'running locally'} · ${ruleCount} FDA label rules loaded</small>
<p>Calling ${esc(p.elder_name)} daily at ${esc(p.call_time)} (${esc(p.timezone)})${p.paused ? ' · <b>paused</b>' : ''}${p.phone ? '' : ' · <b>no phone number yet</b>'}. Approved medicines: ${esc(meds)}.
${s.last_action ? `<br>Last tick ${esc(s.last_tick)}: ${esc(s.last_action)}.` : ''} <a href="/report?k=${esc(runtime.get().status_key)}">This week's report</a></p>
<p class="conns">Connectors: ${PROVIDERS.map((x) => `<span class="${conns[x] ? '' : 'off'}">${esc(x)}</span>`).join('')}</p>
${rows}`, 'text/html; charset=utf-8');
}

const routes = {
  'GET /': statusPage,
  'GET /report': reportPage,
  'GET /healthz': (req, res) => send(res, 200, { ok: true, awake_since: startedAt.toISOString(), sprite: IS_SPRITE }),
  'POST /tools/check-foods': checkFoodsTool,
  'POST /tools/red-flag': redFlagTool,
  'POST /webhooks/elevenlabs': elevenLabsWebhook,
  'POST /tick': tickRoute,
};

export const server = http.createServer(async (req, res) => {
  const route = routes[`${req.method} ${new URL(req.url, 'http://x').pathname}`];
  try {
    if (route) return await route(req, res);
    send(res, 404, { error: 'not found' });
  } catch (err) {
    logEvent('error', { path: new URL(req.url, 'http://x').pathname, message: err.message });
    if (!res.headersSent) send(res, 500, { error: 'internal error' });
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(config.port, () => console.log(`Supper Call listening on :${config.port} (${IS_SPRITE ? 'sprite' : 'local'})`));
}
