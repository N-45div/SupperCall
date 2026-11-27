// Ollama Cloud: text extraction from call transcripts, and reading photos.
//
// Cloud models don't support JSON-schema `format`, so we ask for JSON in the
// prompt, validate it ourselves, and retry once with the reason it failed.
import { api } from './lib/connectors.js';

export const TEXT_MODEL = process.env.OLLAMA_TEXT_MODEL || 'gpt-oss:120b';
export const VISION_MODEL = process.env.OLLAMA_VISION_MODEL || 'gemma4:31b';

export async function chat({ model = TEXT_MODEL, system, prompt, images }) {
  const messages = [
    ...(system ? [{ role: 'system', content: system }] : []),
    { role: 'user', content: prompt, ...(images?.length ? { images } : {}) },
  ];
  const r = await api('ollama', '/api/chat', {
    method: 'POST',
    body: { model, stream: false, options: { temperature: 0 }, messages },
    timeoutMs: 120_000,
  });
  return r?.message?.content ?? '';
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
