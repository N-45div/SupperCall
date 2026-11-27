// Ship the latest pushed commit to the Sprite and restart the service.
//
//   npm run deploy
//
// Uses the Sprite selected for this folder (`sprite use <name>` writes .sprite).
// The Sprite pulls from GitHub, so push your commits first.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const exe = process.platform === 'win32' ? 'sprite.exe' : 'sprite';
const sprite = [process.env.SPRITE_BIN, path.join(os.homedir(), 'bin', exe), path.join(os.homedir(), '.local', 'bin', exe)]
  .find((p) => p && existsSync(p)) || 'sprite';

const status = spawnSync('git', ['status', '-sb'], { encoding: 'utf8' }).stdout || '';
if (/\[ahead \d+/.test(status)) {
  console.error('✗ You have commits that are not on GitHub yet. Run `git push` first.');
  process.exit(1);
}

const remote = [
  'set -e',
  'cd /home/sprite/supper-call',
  'git pull --ff-only -q',
  'echo "deployed: $(git log --oneline -1)"',
  'sprite-env services restart supper-call >/dev/null',
  'for i in 1 2 3 4 5 6 7 8 9 10; do curl -sf localhost:8080/healthz && exit 0; sleep 1; done',
  'echo "service did not come back; see /.sprite/logs/services/supper-call.log" >&2; exit 1',
].join('\n');

const r = spawnSync(sprite, ['exec', '--', 'bash', '-c', remote], { stdio: 'inherit' });
process.exit(r.status ?? 1);
