// Ollama: text extraction from call transcripts, and reading bottle photos.
//
// Two places it can run. By default an open model running on the Sprite
// itself (free, and her transcripts and photos never leave the machine);
// otherwise Ollama Cloud through the Sprites connector. OLLAMA_PREFER=cloud
// flips the order.
//
// We ask for JSON in the prompt rather than a `format` schema (cloud models
// don't support it), validate it ourselves, and retry once with the reason.
import { api, connected } from './lib/connectors.js';

export const TEXT_MODEL = process.env.OLLAMA_TEXT_MODEL || 'gpt-oss:120b'; // cloud
export const VISION_MODEL = process.env.OLLAMA_VISION_MODEL || 'gemma4:31b'; // cloud
export const LOCAL_MODEL = process.env.OLLAMA_LOCAL_MODEL || 'gemma4:e2b-it-qat'; // text + images, CPU-friendly
const localUrl = () => (process.env.OLLAMA_LOCAL_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, '');

// Is the local model pulled and the server up? Cached for 30 s.
let probe = { url: null, at: 0, ok: false };
export async function localReady() {
  const url = localUrl();
  if (!url) return false;
  if (probe.url === url && Date.now() - probe.at < 30_000) return probe.ok;
  let ok = false;
  try {
    const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(2000) });
    ok = r.ok && Boolean((await r.json()).models?.some((m) => m.name === LOCAL_MODEL));
  } catch { ok = false; }
  probe = { url, at: Date.now(), ok };
  return ok;
}

// Where this request will run: { where: 'sprite' | 'cloud', model }, or null.
export async function ollamaTarget(kind = 'text') {
  const local = (await localReady()) ? { where: 'sprite', model: LOCAL_MODEL } : null;
  const cloud = (await connected('ollama')) ? { where: 'cloud', model: kind === 'vision' ? VISION_MODEL : TEXT_MODEL } : null;
  return process.env.OLLAMA_PREFER === 'cloud' ? cloud || local : local || cloud;
}

// The Ollama connector, checked live for the demo: can the Sprite reach Ollama
// Cloud, and are the two backup models there? Listing models is free; running
// them needs usage credits on the Ollama account. Cached for 10 minutes.
let catalog = { at: 0, value: null };
export async function cloudCatalog() {
  if (catalog.value && Date.now() - catalog.at < 600_000) return catalog.value;
  const t0 = performance.now();
  const r = await api('ollama', '/api/tags', { timeoutMs: 5_000 });
  const names = (r?.models || []).map((m) => m.name);
  catalog = { at: Date.now(), value: { models: names.length, backups: [TEXT_MODEL, VISION_MODEL].filter((m) => names.includes(m)), ms: Math.round(performance.now() - t0) } };
  return catalog.value;
}

export const describeTarget = (t) => (t.where === 'sprite' ? `${t.model} on the Sprite` : t.model);

export async function chat({ kind = 'text', system, prompt, images }) {
  const target = await ollamaTarget(kind);
  if (!target) throw new Error('Ollama is not available: no local model on the Sprite and no Ollama connector.');
  const messages = [
    ...(system ? [{ role: 'system', content: system }] : []),
    { role: 'user', content: prompt, ...(images?.length ? { images } : {}) },
  ];
  if (target.where === 'cloud') {
    const r = await api('ollama', '/api/chat', {
      method: 'POST',
      body: { model: target.model, stream: false, options: { temperature: 0 }, messages },
      timeoutMs: 120_000,
    });
    return r?.message?.content ?? '';
  }
  // On the Sprite's CPU: a modest context keeps memory and time down.
  const res = await fetch(`${localUrl()}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: target.model, stream: false, think: false, keep_alive: '30m', options: { temperature: 0, num_ctx: 8192 }, messages }),
    signal: AbortSignal.timeout(300_000),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`local ollama → HTTP ${res.status}: ${text.slice(0, 300)}`), { status: res.status });
  return JSON.parse(text)?.message?.content ?? '';
}

// The first {...} object in a reply, tolerating ```json fences and chatter.
export function parseJsonReply(text) {
  const s = String(text || '');
  const start = s.indexOf('{');
  if (start < 0) return null;
  let depth = 0; let inStr = false; let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

// validate(obj) returns a problem string, or null when the object is usable.
export async function chatJson({ validate, ...opts }) {
  let reply = await chat(opts);
  let parsed = parseJsonReply(reply);
  let problem = parsed ? validate(parsed) : 'the reply was not a JSON object';
  if (!problem) return parsed;
  reply = await chat({ ...opts, prompt: `${opts.prompt}\n\nYour previous answer was rejected: ${problem}. Reply with only the corrected JSON object.` });
  parsed = parseJsonReply(reply);
  problem = parsed ? validate(parsed) : 'the reply was not a JSON object';
  if (problem) throw new Error(`Ollama returned unusable JSON twice: ${problem}`);
  return parsed;
}
