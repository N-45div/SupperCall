// Config and environment. Zero dependencies on purpose: the Sprite runs this
// with plain `node`, no install step.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Minimal .env loader. Values already in the environment win.
function loadEnv(file) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    const [, key, value] = m;
    if (process.env[key] === undefined) process.env[key] = value.replace(/^(['"])(.*)\1$/, '$2');
  }
}
// Never under `node --test`: tests set fake keys themselves and must not reach real APIs.
if (!process.env.NODE_TEST_CONTEXT) loadEnv(path.join(ROOT, '.env'));

// Every Sprite has a management socket at /.sprite/api.sock.
export const IS_SPRITE = existsSync('/.sprite');

export const config = {
  port: Number(process.env.PORT || 8080),
  dataDir: process.env.DATA_DIR || path.join(ROOT, 'data'),
};
