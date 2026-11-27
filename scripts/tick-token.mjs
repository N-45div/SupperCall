// Runs on the Sprite. Makes sure a /tick token exists and prints what the
// scheduled Fly Machine needs, as JSON on stdout. scripts/schedule.mjs reads it
// over `sprite exec` so the token never touches the laptop's disk.
import crypto from 'node:crypto';
import { runtime } from '../src/lib/store.js';

const rt = runtime.get();
if (!rt.public_url) {
  console.error('No public URL saved yet. Run scripts/setup-agent.mjs first.');
  process.exit(1);
}
const tickToken = rt.tick_token || crypto.randomBytes(24).toString('base64url');
if (!rt.tick_token) runtime.set({ tick_token: tickToken });
process.stdout.write(JSON.stringify({ url: `${rt.public_url}/tick`, token: tickToken }));
