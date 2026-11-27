// Supper Call server. Runs on the Sprite as a Service on :8080, so it restarts
// whenever an inbound request (a webhook, a tool call, the hourly tick) wakes
// the Sprite from sleep.
import http from 'node:http';
import crypto from 'node:crypto';
import { config, IS_SPRITE } from './lib/env.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtime, profile, saveCall, listCalls, logEvent } from './lib/store.js';
import { checkFoods, ruleCount } from './rules.js';
import { recordFinishedCall } from './calls.js';

const startedAt = new Date();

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

const toolAuthorized = (req) => {
  const token = runtime.get().tool_token;
  return token && safeEqual(req.headers['x-tool-token'] || '', token);
};

const parseJson = (raw) => { try { return JSON.parse(raw || '{}'); } catch { return null; } };

// ---------------------------------------------------------------- routes
async function checkFoodsTool(req, res) {
  if (!toolAuthorized(req)) return send(res, 401, { error: 'unauthorized' });
  const body = parseJson(await readBody(req));
  if (!body) return send(res, 400, { error: 'bad json' });
  const matches = checkFoods(body.foods || '', profile().meds);
  logEvent('tool.check_foods', { conversation_id: body.conversation_id, foods: body.foods, matches: matches.map((m) => m.rule_id) });
  if (body.conversation_id && matches.length) {
    const prev = listCalls().find((c) => c.conversation_id === body.conversation_id);
    saveCall(body.conversation_id, { live_matches: [...(prev?.live_matches || []), ...matches] });
  }
  return send(res, 200, matches.length
    ? { matches: matches.map(({ drug, say, pharmacist_question }) => ({ drug, say, pharmacist_question })) }
    : { matches: [], message: 'No warnings on her medicine labels for these foods.' });
}

async function redFlagTool(req, res) {
  if (!toolAuthorized(req)) return send(res, 401, { error: 'unauthorized' });
  const body = parseJson(await readBody(req)) || {};
  logEvent('tool.red_flag', { conversation_id: body.conversation_id, what_she_said: body.what_she_said });
  if (body.conversation_id) saveCall(body.conversation_id, { red_flag: { at: new Date().toISOString(), what_she_said: body.what_she_said } });
  // Saturday: emergency-priority Pushover to the family goes here.
  return send(res, 200, { ok: true, family_alerted: true, say: `Please hang up now and call ${profile().emergency_number}.` });
}

async function elevenLabsWebhook(req, res) {
  const raw = await readBody(req);
  const secret = runtime.get().webhook_secret || process.env.ELEVENLABS_WEBHOOK_SECRET;
  // The URL is public, so never accept unsigned call data (it would let anyone
  // write fake calls). Without a secret, scripts/call.mjs polls instead.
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
  if (event.type === 'call_initiation_failure') {
    logEvent('call.failed', { conversation_id: d.conversation_id, reason: d.failure_reason });
    saveCall(d.conversation_id, { status: 'failed', failure_reason: d.failure_reason });
    return;
  }
  if (event.type !== 'post_call_transcription') return logEvent('webhook.ignored', { type: event.type });

  recordFinishedCall(d, { verified });
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// The status page shows health information, so it needs the private key that
// setup-agent prints (…/?k=<status_key>). Without it: a bare "I'm awake".
function statusPage(req, res) {
  const key = runtime.get().status_key;
  const given = new URL(req.url, 'http://x').searchParams.get('k') || '';
  if (!key || !safeEqual(given, key)) {
    return send(res, 401, '<!doctype html><meta charset="utf-8"><title>Supper Call</title><p>Supper Call is awake. This page is private.</p>', 'text/html; charset=utf-8');
  }
  const calls = listCalls().slice(0, 10);
  const rows = calls.map((c) => `
    <article>
      <h3>${esc(c.started_at || c.updated_at)} · ${esc(c.status || '')} ${c.red_flag ? '· <b class="red">RED FLAG</b>' : ''}</h3>
      <p>${esc(c.summary || c.failure_reason || '')}</p>
      ${c.facts ? `<p class="facts">${Object.entries(c.facts).map(([k, v]) => `<span>${esc(k)}: <b>${esc(v)}</b></span>`).join(' ')}</p>` : ''}
      ${(c.findings || []).map((f) => `<blockquote class="${esc(f.severity)}"><b>${esc(f.drug)}</b> (${esc(f.trigger)}): “${esc(f.label_quote)}” <a href="${esc(f.label_url)}">FDA label</a></blockquote>`).join('')}
    </article>`).join('') || '<p>No calls yet.</p>';
  send(res, 200, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Supper Call</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#222}
h1{margin-bottom:0}small{color:#666}article{border-top:1px solid #ddd;padding:.5rem 0}
.facts span{display:inline-block;margin-right:1rem;font-size:.9em}blockquote{margin:.5rem 0;padding:.5rem;border-left:4px solid #c90;background:#fff8e6}
blockquote.alert{border-color:#c33;background:#fdecec}.red{color:#c33}</style>
<h1>Supper Call</h1>
<small>Awake since ${esc(startedAt.toISOString())} · ${IS_SPRITE ? 'running on a Fly.io Sprite' : 'running locally'} · ${ruleCount} FDA label rules loaded</small>
${rows}`, 'text/html; charset=utf-8');
}

const routes = {
  'GET /': statusPage,
  'GET /healthz': (req, res) => send(res, 200, { ok: true, awake_since: startedAt.toISOString(), sprite: IS_SPRITE }),
  'POST /tools/check-foods': checkFoodsTool,
  'POST /tools/red-flag': redFlagTool,
  'POST /webhooks/elevenlabs': elevenLabsWebhook,
};

export const server = http.createServer(async (req, res) => {
  const route = routes[`${req.method} ${new URL(req.url, 'http://x').pathname}`];
  try {
    if (route) return await route(req, res);
    send(res, 404, { error: 'not found' });
  } catch (err) {
    logEvent('error', { path: req.url, message: err.message });
    if (!res.headersSent) send(res, 500, { error: 'internal error' });
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(config.port, () => console.log(`Supper Call listening on :${config.port} (${IS_SPRITE ? 'sprite' : 'local'})`));
}
