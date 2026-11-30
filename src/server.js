// Supper Call server. Runs on the Sprite as a Service on :8080, so it restarts
// whenever an inbound request (a webhook, a tool call, the tick, the family
// opening their page) wakes the Sprite from sleep.
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, IS_SPRITE } from './lib/env.js';
import { runtime, profile, saveCall, listCalls, logEvent, readJson, writeJson } from './lib/store.js';
import { connected, connectorStatus } from './lib/connectors.js';
import { checkFoods, ruleCount } from './rules.js';
import { localReady, cloudCatalog, LOCAL_MODEL } from './ollama.js';
import { processCall } from './pipeline.js';
import { tick } from './schedule.js';
import { callFamily, callNotes, familyMessage } from './family.js';
import { push, alertFor } from './notify.js';
import { draftMedicine, draftFromPhoto, approveMedicine, removeMedicine } from './meds.js';
import { weeklyReportHook, weekOf } from './report.js';
import { localNow } from './schedule.js';
import { startCheck, finishCheck, getCheck, listChecks, photoPath } from './fridge.js';
import { recall } from './memory.js';
import { renderPage, STAGE } from './page.js';
import { renderDemo, demoCheck, demoRecall, demoWeek, demoFile } from './demo.js';
import { readFileSync, existsSync, statSync, createReadStream } from 'node:fs';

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

// What did she say about this on earlier calls? Searched by meaning in Pinecone.
async function recallTool(req, res) {
  if (!toolAuthorized(req)) return send(res, 401, { error: 'unauthorized' });
  const body = parseJson(await readBody(req)) || {};
  const topic = String(body.topic || '').slice(0, 200).trim();
  if (!topic) return send(res, 400, { error: 'topic required' });
  let memories = [];
  try {
    memories = await recall(topic, { exclude: body.conversation_id });
  } catch (err) {
    logEvent('tool.recall_failed', { status: err.status, message: err.message.slice(0, 200) });
    return send(res, 200, { memories: [], message: "Memory isn't available right now. Carry on without it." });
  }
  logEvent('tool.recall', { conversation_id: body.conversation_id, topic, found: memories.length });
  if (body.conversation_id && memories.length) {
    const prev = readJson(`calls/${body.conversation_id}.json`);
    saveCall(body.conversation_id, { recalled: [...(prev?.recalled || []), { topic, memories }] });
  }
  return send(res, 200, memories.length
    ? { memories }
    : { memories: [], message: 'Nothing about that from earlier calls.' });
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

// ---------------------------------------------------------------- family page
// The page shows health information, so it needs the private key that
// setup-agent prints (…/?k=<status_key>). Without it: a bare "I'm awake".
// The HTML itself is built in page.js.
const PROVIDERS = ['elevenlabs', 'ollama', 'typesafe', 'pushover', 'pinecone', 'apify'];
const PRIVATE = '<!doctype html><meta charset="utf-8"><title>Supper Call</title><p>Supper Call is awake. This page is private.</p>';
const keyOk = (req) => {
  const key = runtime.get().status_key;
  return Boolean(key) && safeEqual(new URL(req.url, 'http://x').searchParams.get('k') || '', key);
};

async function statusPage(req, res) {
  if (!keyOk(req)) return send(res, 401, PRIVATE, 'text/html; charset=utf-8');
  send(res, 200, renderPage({
    p: profile(),
    rt: runtime.get(),
    key: runtime.get().status_key,
    msg: new URL(req.url, 'http://x').searchParams.get('msg'),
    calls: listCalls().slice(0, 10),
    checks: listChecks(),
    conns: await connectorStatus(PROVIDERS).catch(() => ({})),
    local: await localReady(),
    localModel: LOCAL_MODEL,
    s: readJson('schedule.json', {}),
    isSprite: IS_SPRITE,
    startedAt,
    ruleCount,
  }), 'text/html; charset=utf-8');
}

// This week's report as plain Markdown text.
function reportPage(req, res) {
  if (!keyOk(req)) return send(res, 401, PRIVATE, 'text/html; charset=utf-8');
  const p = profile();
  const monday = weekOf(localNow(new Date(), p.timezone || 'UTC').date)[0];
  const saved = readJson(`reports/${monday}.json`);
  send(res, 200, saved?.markdown || 'No report yet this week. It is written on Sunday evening.', 'text/plain; charset=utf-8');
}

// Forms post back here and land on the right part of the page with a message.
const pageUrl = (msg, hash = '#meds') => `/?k=${encodeURIComponent(runtime.get().status_key)}${msg ? `&msg=${encodeURIComponent(msg)}` : ''}${hash}`;
const redirect = (res, to) => { res.writeHead(303, { Location: to }); res.end(); };

// ---------------------------------------------------------------- settings
// Phone numbers, call time and her area, edited by the family on the page.
const PHONE = /^\+[1-9]\d{7,14}$/;
async function settingsForm(req, res) {
  if (!keyOk(req)) return send(res, 401, PRIVATE, 'text/html; charset=utf-8');
  const form = new URLSearchParams(await readBody(req, 5_000));
  const p = profile();
  const patch = {};
  const problems = [];
  for (const [field, who] of [['phone', `${p.elder_name}'s phone`], ['family_phone', 'Your phone']]) {
    const v = (form.get(field) || '').replace(/[\s().-]/g, '');
    if (v && !PHONE.test(v)) problems.push(`${who} should start with + and the country code, e.g. +1 555 123 4567.`);
    else patch[field] = v;
  }
  const time = form.get('call_time') || '';
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) patch.call_time = time;
  else problems.push('Pick a call time.');
  patch.home_area = (form.get('home_area') || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (problems.length) return redirect(res, pageUrl(problems.join(' '), '#settings'));
  writeJson('profile.json', { ...profile(), ...patch });
  logEvent('settings.saved', { fields: Object.keys(patch).filter((k) => patch[k] !== p[k]) });
  return redirect(res, pageUrl('Settings saved.', '#settings'));
}

// ---------------------------------------------------------------- her medicines
// The family adds, approves and removes medicines here. Only approved
// medicines are used on her calls.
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

// ---------------------------------------------------------------- her fridge
// A fridge photo is read while the family waits (a few seconds on the Sprite);
// TypeSafe, Apify and the call run after, and the page polls /fridge/status.
async function fridgePhoto(req, res) {
  if (!keyOk(req)) return send(res, 401, { error: 'unauthorized' });
  const body = parseJson(await readBody(req, 8_000_000));
  if (!body?.image) return send(res, 400, { error: 'no photo' });
  let check;
  try {
    check = await startCheck(Buffer.from(body.image, 'base64'));
  } catch (err) {
    logEvent('fridge.photo_failed', { status: err.status, message: err.message.slice(0, 200) });
    return send(res, err.status === 422 ? 422 : 502, { error: err.status === 422 ? err.message : "Couldn't read the photo right now. Please try again in a minute." });
  }
  send(res, 200, { ok: true, id: check.id, stage: check.stage, message: `Her fridge looks ${check.read.fullness}.` });
  finishCheck(check.id);
}

async function fridgeStatus(req, res) {
  if (!keyOk(req)) return send(res, 401, { error: 'unauthorized' });
  const check = getCheck(new URL(req.url, 'http://x').searchParams.get('id'));
  if (!check) return send(res, 404, { error: 'no such check' });
  if (!check.done) finishCheck(check.id); // joins the run, or resumes one the Sprite slept through
  return send(res, 200, { id: check.id, stage: check.stage, done: Boolean(check.done), level: check.decision?.level ?? null, message: STAGE[check.stage] || check.stage });
}

function fridgeImage(req, res) {
  if (!keyOk(req)) return send(res, 401, { error: 'unauthorized' });
  const file = photoPath(new URL(req.url, 'http://x').searchParams.get('id'));
  if (!file || !existsSync(file)) return send(res, 404, { error: 'not found' });
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' });
  res.end(readFileSync(file));
}

// ---------------------------------------------------------------- public demo
// /demo needs no key: it shows made-up Ruth, recordings of real calls and a
// label check anyone can run. It never phones anyone or reads her real data.
async function demoPage(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(renderDemo({
    conns: await connectorStatus(PROVIDERS).catch(() => ({})),
    local: await localReady().catch(() => false),
    localModel: LOCAL_MODEL,
    ollamaCloud: await cloudCatalog().catch(() => null),
    callCount: listCalls().length,
    checkCount: listChecks().length,
    ruleCount,
    startedAt,
    isSprite: IS_SPRITE,
  }));
}

async function demoCheckRoute(req, res) {
  const body = parseJson(await readBody(req, 5_000));
  if (!body) return send(res, 400, { error: 'bad json' });
  const ip = String(req.headers['fly-client-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?').split(',')[0].trim();
  const out = await demoCheck({ text: body.text, meds: body.meds }, { ip });
  logEvent('demo.check', { level: out.level, matches: out.matches.map((m) => m.drug), jev: Boolean(out.jev) });
  return send(res, 200, out);
}

async function demoRecallRoute(req, res) {
  const body = parseJson(await readBody(req, 2_000));
  if (!body) return send(res, 400, { error: 'bad json' });
  const out = await demoRecall(body.topic);
  logEvent('demo.recall', { found: out.memories.length });
  return send(res, 200, out);
}

// The film and recordings, with byte ranges so phones can play and seek.
function demoAsset(req, res, asset) {
  const { size } = statSync(asset.file);
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  const headers = { 'Content-Type': asset.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600' };
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return createReadStream(asset.file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': size });
  if (req.method === 'HEAD') return res.end();
  return createReadStream(asset.file).pipe(res);
}

const routes = {
  'GET /': statusPage,
  'GET /demo': demoPage,
  'POST /demo/check': demoCheckRoute,
  'POST /demo/recall': demoRecallRoute,
  'GET /demo/week': async (req, res) => send(res, 200, await demoWeek()),
  'GET /report': reportPage,
  'POST /settings': settingsForm,
  'POST /meds': medsForm,
  'POST /meds/photo': medsPhoto,
  'POST /fridge/photo': fridgePhoto,
  'GET /fridge/status': fridgeStatus,
  'GET /fridge/photo': fridgeImage,
  'GET /healthz': (req, res) => send(res, 200, { ok: true, awake_since: startedAt.toISOString(), sprite: IS_SPRITE }),
  'POST /tools/check-foods': checkFoodsTool,
  'POST /tools/red-flag': redFlagTool,
  'POST /tools/recall': recallTool,
  'POST /webhooks/elevenlabs': elevenLabsWebhook,
  'POST /tick': tickRoute,
};

export const server = http.createServer(async (req, res) => {
  const pathname = new URL(req.url, 'http://x').pathname;
  const route = routes[`${req.method} ${pathname}`];
  try {
    if (route) return await route(req, res);
    const asset = (req.method === 'GET' || req.method === 'HEAD') && demoFile(pathname);
    if (asset) return demoAsset(req, res, asset);
    send(res, 404, { error: 'not found' });
  } catch (err) {
    logEvent('error', { path: new URL(req.url, 'http://x').pathname, message: err.message });
    if (!res.headersSent) send(res, err.status === 413 ? 413 : 500, { error: err.status === 413 ? 'too large' : 'internal error' });
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  server.listen(config.port, () => console.log(`Supper Call listening on :${config.port} (${IS_SPRITE ? 'sprite' : 'local'})`));
}
