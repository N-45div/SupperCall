// Tiny JSON-file store on the Sprite's persistent disk. One elder, one family:
// a database would be overkill, and files survive sleep and checkpoints.
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, readdirSync, appendFileSync } from 'node:fs';
import path from 'node:path';
import { config, ROOT } from './env.js';

const dir = (...p) => path.join(config.dataDir, ...p);
mkdirSync(dir('calls'), { recursive: true });

export function readJson(file, fallback = null) {
  const p = dir(file);
  if (!existsSync(p)) return fallback;
  return JSON.parse(readFileSync(p, 'utf8'));
}

export function writeJson(file, value) {
  const p = dir(file);
  mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, p); // atomic on the same filesystem
}

// Runtime state written by setup scripts: agent id, tool ids, tool token, etc.
export const runtime = {
  get: () => readJson('runtime.json', {}),
  set: (patch) => writeJson('runtime.json', { ...readJson('runtime.json', {}), ...patch }),
};

// The elder's profile. Private (git-ignored); seeded from the example on first run.
export function profile() {
  const p = readJson('profile.json');
  if (p) return p;
  const example = JSON.parse(readFileSync(path.join(ROOT, 'data', 'profile.example.json'), 'utf8'));
  writeJson('profile.json', example);
  return example;
}

export function saveCall(conversationId, patch) {
  const file = path.join('calls', `${conversationId}.json`);
  const merged = { ...readJson(file, { conversation_id: conversationId }), ...patch, updated_at: new Date().toISOString() };
  writeJson(file, merged);
  return merged;
}

export function listCalls() {
  return readdirSync(dir('calls'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => readJson(path.join('calls', f)))
    .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

export function logEvent(type, detail = {}) {
  const line = JSON.stringify({ at: new Date().toISOString(), type, ...detail });
  appendFileSync(dir('events.log'), `${line}\n`);
  console.log(`[${type}]`, JSON.stringify(detail).slice(0, 300));
}
