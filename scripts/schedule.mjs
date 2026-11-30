// Create (or update) the tiny Fly Machine that wakes the Sprite.
//
//   npm run schedule                 uses FLY_API_TOKEN from .env and the org in .sprite
//   options: --org <slug> --region iad --app <name>
//
// The Machine pings POST /tick every 20 minutes and the Sprite decides whether
// a call is due in her timezone, so the Sprite sleeps the rest of the time.
// Not a Fly "scheduled" Machine: those can't run at a clock time and flyd stops
// them after 5 minutes, which is too coarse for "retry in 20 minutes".
// A 256 MB shared-cpu Machine running curl costs about $2 a month.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from '../src/lib/env.js';
import { runtime } from '../src/lib/store.js';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean)
  .map((p) => { const [k, ...v] = p.trim().split(/\s+/); return [k, v.join(' ') || true]; }));
const die = (msg) => { console.error(`✗ ${msg}`); process.exit(1); };

const flyToken = process.env.FLY_API_TOKEN || die('Set FLY_API_TOKEN in .env (a Fly org token).');
const auth = /^FlyV1 /.test(flyToken) ? flyToken : `Bearer ${flyToken}`;
const spriteFile = path.join(ROOT, '.sprite');
const org = args.org || (existsSync(spriteFile) && JSON.parse(readFileSync(spriteFile, 'utf8')).organization) || die('Pass --org <fly org slug>.');

// 1. Ask the Sprite for its tick URL and token (created there if missing).
const exe = process.platform === 'win32' ? 'sprite.exe' : 'sprite';
const sprite = [process.env.SPRITE_BIN, path.join(os.homedir(), 'bin', exe), path.join(os.homedir(), '.local', 'bin', exe)]
  .find((p) => p && existsSync(p)) || 'sprite';
const r = spawnSync(sprite, ['exec', '--', 'bash', '-c', 'cd /home/sprite/supper-call && node scripts/tick-token.mjs'], { encoding: 'utf8' });
if (r.status !== 0) die(`Could not read the tick token from the Sprite: ${r.stderr || r.error}`);
const tick = JSON.parse(r.stdout.trim().split('\n').pop());

// 2. Fly Machines API (direct from the laptop; no Machines connector is needed).
async function fly(method, p, body) {
  const res = await fetch(`https://api.machines.dev/v1${p}`, {
    method,
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (res.status === 404 && method === 'GET') return null;
  if (!res.ok) die(`Fly ${method} ${p} → HTTP ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

const appName = args.app || runtime.get().tick_app || `supper-call-tick-${crypto.randomBytes(3).toString('hex')}`;
if (!(await fly('GET', `/apps/${appName}`))) {
  await fly('POST', '/apps', { app_name: appName, org_slug: org });
  console.log(`• created Fly app ${appName} in ${org}`);
}
runtime.set({ tick_app: appName });

const LOOP = 'while true; do curl -sS -m 120 -X POST -H "X-Tick-Token: $TICK_TOKEN" "$TICK_URL"; echo; sleep 1200; done';
const config = {
  image: 'curlimages/curl:8.11.1',
  env: { TICK_URL: tick.url, TICK_TOKEN: tick.token },
  init: { exec: ['/bin/sh', '-c', LOOP] },
  auto_destroy: false,
  restart: { policy: 'always' },
  guest: { cpu_kind: 'shared', cpus: 1, memory_mb: 256 },
};

let existing = (await fly('GET', `/apps/${appName}/machines`) || []).find((m) => m.name === 'tick');
if (existing?.config?.schedule) {
  // An old scheduled Machine can't be turned into an always-on one in place.
  await fly('DELETE', `/apps/${appName}/machines/${existing.id}?force=true`);
  console.log(`• removed the old scheduled Machine ${existing.id}`);
  existing = null;
}
const machine = existing
  ? await fly('POST', `/apps/${appName}/machines/${existing.id}`, { config })
  : await fly('POST', `/apps/${appName}/machines`, { name: 'tick', region: args.region || 'iad', config });
console.log(`• ${existing ? 'updated' : 'created'} tick Machine ${machine.id} (${machine.state}) in ${machine.region}`);
// An update leaves a stopped Machine stopped, and then nothing wakes the Sprite.
if (['stopped', 'created'].includes(machine.state)) {
  await fly('POST', `/apps/${appName}/machines/${machine.id}/start`);
  console.log('• started it');
}
console.log(`✓ The Sprite will be woken every 20 minutes at ${new URL(tick.url).host}/tick`);
