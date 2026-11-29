// Supper Call server. Runs on the Sprite as a Service on :8080, so it restarts
// whenever an inbound request (a webhook, a tool call, the tick, the family
// opening their page) wakes the Sprite from sleep.
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, IS_SPRITE } from './lib/env.js';
import { runtime, profile, saveCall, listCalls, logEvent, readJson } from './lib/store.js';
import { connected, connectorStatus } from './lib/connectors.js';
import { checkFoods, ruleCount } from './rules.js';
import { localReady, LOCAL_MODEL } from './ollama.js';
import { processCall } from './pipeline.js';
import { tick } from './schedule.js';
import { callFamily, callNotes, familyMessage } from './family.js';
import { push, alertFor } from './notify.js';
import { draftMedicine, draftFromPhoto, approveMedicine, removeMedicine, watchList } from './meds.js';
import { weeklyReportHook, weekOf } from './report.js';
import { localNow } from './schedule.js';

const startedAt = new Date();

// Run on every tick, before deciding whether to call.
export const tickHooks = {
  report: weeklyReportHook,
};

// ---------------------------------------------------------------- helpers
const readBody = (req, limit = 1_000_000) => new Promise((resolve, reject) => {
  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > limit) { reject(Object.assign(new Error('body too large'), { status: 413 })); req.destroy(); return; }
    chunks.push(c);
  });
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
  // Only promise what we can do: the family is told only if a push or the
  // family line is set up. Both go out at once when they are.
  const canCall = Boolean(p.family_phone && runtime.get().family_agent_id);
  const canPush = Boolean(p.pushover_user) && await connected('pushover');
  const canAlert = canCall || canPush;
  send(res, 200, {
    ok: true,
    family_alert: canAlert ? 'telling them now' : 'not set up',
    say: `Please hang up now and call ${p.emergency_number}.${canAlert ? ` I'm letting ${p.family_name} know right away.` : ''}`,
  });
  if (canAlert) {
    const decision = { level: 'emergency', reasons: ['she mentioned an emergency symptom'] };
    const [pushed, called] = await Promise.all([
      canPush ? push({ level: 'emergency', ...alertFor(call, decision, p) }) : null,
      canCall ? callFamily({ level: 'emergency', message: familyMessage(call, decision, p), notes: callNotes(call, decision) }, p) : null,
    ]);
    saveCall(id, { ...(pushed ? { red_flag_push: pushed } : {}), ...(called ? { red_flag_alert: called } : {}) });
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
const PROVIDERS = ['elevenlabs', 'ollama', 'typesafe', 'pushover', 'pinecone', 'apify'];
const LEVEL = { emergency: 'Emergency: family told now', alert: 'Family told tonight', review: 'Needs a human read', weekly: 'Weekly report only' };

function callCard(c) {
  const d = c.decision;
  const jev = c.jev?.answers;
  const steps = c.steps ? Object.entries(c.steps).map(([k, v]) => `<span>${esc(k)}: <b>${esc(v.by)}</b>${v.model ? ` (${esc(v.model)})` : ''}${v.note || v.error ? ` <i>${esc(v.note || v.error)}</i>` : ''}</span>`).join(' ') : '';
  return `
    <article>
      <h3>${esc(c.started_at || c.placed_at || c.updated_at)} · ${esc(c.outcome || c.status || '')} ${c.red_flag ? '· <b class="red">RED FLAG</b>' : ''}</h3>
      ${d ? `<p class="decision ${esc(d.level)}"><b>${esc(LEVEL[d.level] || d.level)}</b> · decided by ${esc(d.by)} · ${esc(d.reasons.join('; '))}${c.push ? ` · push ${c.push.sent ? 'sent' : `not sent (${esc(c.push.reason)})`}` : ''}${c.alert ? ` · family ${c.alert.sent ? 'phoned' : `not phoned (${esc(c.alert.reason)})`}` : ''}</p>` : ''}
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

// This week's report as plain Markdown text.
function reportPage(req, res) {
  if (!keyOk(req)) return send(res, 401, PRIVATE, 'text/html; charset=utf-8');
  const p = profile();
  const monday = weekOf(localNow(new Date(), p.timezone || 'UTC').date)[0];
  const saved = readJson(`reports/${monday}.json`);
  send(res, 200, saved?.markdown || 'No report yet this week. It is written on Sunday evening.', 'text/plain; charset=utf-8');
}

// ---------------------------------------------------------------- her medicines
// The family adds, approves and removes medicines here (forms post back to the
// page). Only approved medicines are used on her calls.
const pageUrl = (msg) => `/?k=${encodeURIComponent(runtime.get().status_key)}${msg ? `&msg=${encodeURIComponent(msg)}` : ''}#meds`;
const redirect = (res, to) => { res.writeHead(303, { Location: to }); res.end(); };

async function medsForm(req, res) {
  if (!keyOk(req)) return send(res, 401, PRIVATE, 'text/html; charset=utf-8');
  const form = new URLSearchParams(await readBody(req, 20_000));
  const name = form.get('name') || '';
  const action = form.get('action');
  if (action === 'add') {
    try {
      const med = await draftMedicine({ name, dose: form.get('dose') || '', when: form.get('when') || '' });
      return redirect(res, pageUrl(`${med.name} is waiting for your OK.`));
    } catch (err) { return redirect(res, pageUrl(err.message)); }
  }
  if (!profile().meds.some((m) => m.name === name)) return redirect(res, pageUrl('That medicine is not on her list.'));
  if (action === 'approve') { approveMedicine(name); return redirect(res, pageUrl(`${name} is approved. Supper Call will use it from her next call.`)); }
  if (action === 'remove') { removeMedicine(name); return redirect(res, pageUrl(`${name} was removed.`)); }
  return redirect(res, pageUrl());
}

// A bottle photo, sent by the page as base64 JSON (shrunk in the browser first).
async function medsPhoto(req, res) {
  if (!keyOk(req)) return send(res, 401, { error: 'unauthorized' });
  const body = parseJson(await readBody(req, 8_000_000));
  if (!body?.image) return send(res, 400, { error: 'no photo' });
  try {
    const med = await draftFromPhoto(Buffer.from(body.image, 'base64'));
    return send(res, 200, { ok: true, name: med.name, message: `${med.name} is waiting for your OK.` });
  } catch (err) {
    logEvent('meds.photo_failed', { status: err.status, message: err.message.slice(0, 200) });
    return send(res, err.status === 422 ? 422 : 502, { error: err.status === 422 ? err.message : "Couldn't read the photo right now. Type the name instead." });
  }
}

function medCard(m, key) {
  const watch = watchList(m.name);
  const button = (action, label) => `<form method="post" action="/meds?k=${esc(key)}"><input type="hidden" name="name" value="${esc(m.name)}"><button name="action" value="${action}">${label}</button></form>`;
  const source = [
    m.typed_as && m.typed_as.toLowerCase() !== m.name && `entered as “${esc(m.typed_as)}”`,
    m.read && `read from a bottle photo: “${esc(`${m.read.drug_name} ${m.read.strength}`.trim())}”${m.read.directions ? `, ${esc(m.read.directions)}` : ''}`,
    m.rxcui ? `RxNorm ${esc(m.rxcui)}` : m.typed_as && '<b>RxNorm could not confirm this name. Please check the spelling.</b>',
  ].filter(Boolean).join(' · ');
  return `<div class="med${m.approved === false ? ' draft' : ''}">
    <b>${esc(m.name)}</b> ${esc(m.dose || '')}${m.when ? ` (${esc(m.when)})` : ''} ${source ? `<small>${source}</small>` : ''}
    <div class="watch">${watch.length
      ? `Listens for: ${watch.map((w) => `<details><summary>${esc(w.listens_for)}</summary>“${esc(w.quote)}” <a href="${esc(w.url)}">FDA label</a></details>`).join('')}`
      : "None of Supper Call's food rules apply to this medicine."}</div>
    <div class="buttons">${m.approved === false ? button('approve', 'Approve') : ''}${button('remove', 'Remove')}</div>
  </div>`;
}

function medsSection(p, key, msg) {
  const approved = p.meds.filter((m) => m.approved !== false);
  const drafts = p.meds.filter((m) => m.approved === false);
  return `<h2 id="meds">Her medicines</h2>
${msg ? `<p class="msg">${esc(msg)}</p>` : ''}
${drafts.length ? `<h3>Needs your OK</h3>${drafts.map((m) => medCard(m, key)).join('')}` : ''}
<h3>Approved</h3>
${approved.map((m) => medCard(m, key)).join('') || '<p>None yet. Supper Call only uses medicines you approve.</p>'}
<h3>Add one</h3>
<form method="post" action="/meds?k=${esc(key)}" class="add">
  <input name="name" placeholder="Name on the bottle, e.g. Zocor" required>
  <input name="dose" placeholder="Strength, e.g. 20 mg">
  <input name="when" placeholder="When, e.g. evening">
  <button name="action" value="add">Add for review</button>
</form>
<p><label>Or photograph the bottle: <input type="file" accept="image/*" capture="environment" id="photo"></label> <span id="photo-status"></span></p>
<script>
document.getElementById('photo').onchange = async (e) => {
  const file = e.target.files[0];
  const status = document.getElementById('photo-status');
  if (!file) return;
  status.textContent = 'Reading the label…';
  try {
    const img = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
    const k = new URLSearchParams(location.search).get('k');
    const r = await fetch('/meds/photo?k=' + encodeURIComponent(k), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }) });
    const out = await r.json();
    location.href = '/?k=' + encodeURIComponent(k) + '&msg=' + encodeURIComponent(out.message || out.error) + '#meds';
  } catch (err) { status.textContent = 'That photo could not be read. Type the name instead.'; }
};
</script>`;
}

async function statusPage(req, res) {
  if (!keyOk(req)) return send(res, 401, PRIVATE, 'text/html; charset=utf-8');
  const p = profile();
  const s = readJson('schedule.json', {});
  const conns = await connectorStatus(PROVIDERS).catch(() => ({}));
  const key = runtime.get().status_key;
  const msg = new URL(req.url, 'http://x').searchParams.get('msg');
  const line = p.family_phone && runtime.get().family_agent_id
    ? `When it matters, Supper Call phones ${esc(p.family_name)} at ${esc(`${p.family_phone.slice(0, -4)}••••`)}.`
    : '<b>The family line is not set up yet</b> (add "family_phone" to the profile).';
  const rows = listCalls().slice(0, 10).map(callCard).join('') || '<p>No calls yet.</p>';
  send(res, 200, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Supper Call</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#222}
h1{margin-bottom:0}small{color:#666}article{border-top:1px solid #ddd;padding:.5rem 0}
.facts span,.jev span,.steps span,.conns span{display:inline-block;margin-right:1rem;font-size:.9em}
.steps,.jev{color:#555}.conns .off{color:#999;text-decoration:line-through}
blockquote{margin:.5rem 0;padding:.5rem;border-left:4px solid #c90;background:#fff8e6}
blockquote.alert{border-color:#c33;background:#fdecec}.red{color:#c33}
.decision{padding:.25rem .5rem;border-radius:4px;background:#eef}.decision.emergency,.decision.alert{background:#fdecec}.decision.review{background:#fff8e6}
.med{border:1px solid #ddd;border-radius:6px;padding:.5rem .75rem;margin:.5rem 0}.med.draft{border-color:#c90;background:#fff8e6}
.med small{color:#555;display:block}.watch{font-size:.9em;margin:.25rem 0}.watch details{display:inline-block;margin-right:.75rem}
.buttons form,.buttons{display:inline}.buttons button{margin-right:.5rem}.add input{margin:.2rem .2rem .2rem 0;padding:.3rem}
.msg{background:#e8f5e9;padding:.4rem .6rem;border-radius:4px}</style>
<h1>Supper Call</h1>
<small>Awake since ${esc(startedAt.toISOString())} · ${IS_SPRITE ? 'running on a Fly.io Sprite' : 'running locally'} · ${ruleCount} FDA label rules loaded</small>
<p>Calling ${esc(p.elder_name)} daily at ${esc(p.call_time)} (${esc(p.timezone)})${p.paused ? ' · <b>paused</b>' : ''}${p.phone ? '' : ' · <b>no phone number yet</b>'}. ${line}
${s.last_action ? `<br>Last tick ${esc(s.last_tick)}: ${esc(s.last_action)}.` : ''} <a href="/report?k=${esc(key)}">This week's report</a></p>
<p class="conns">Connectors: ${PROVIDERS.map((x) => `<span class="${conns[x] ? '' : 'off'}">${esc(x)}</span>`).join('')} · On the Sprite: <span class="${await localReady() ? '' : 'off'}">${esc(LOCAL_MODEL)}</span></p>
<h2>Calls</h2>
${rows}
${medsSection(p, key, msg)}`, 'text/html; charset=utf-8');
}

const routes = {
  'GET /': statusPage,
  'GET /report': reportPage,
  'POST /meds': medsForm,
  'POST /meds/photo': medsPhoto,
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
    if (!res.headersSent) send(res, err.status === 413 ? 413 : 500, { error: err.status === 413 ? 'too large' : 'internal error' });
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(config.port, () => console.log(`Supper Call listening on :${config.port} (${IS_SPRITE ? 'sprite' : 'local'})`));
}
