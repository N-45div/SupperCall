// Register API keys from .env as Sprites connectors, granted only to Sprites
// whose name starts with "supper-call". Keys are sent once to Fly and never
// printed; after this the Sprite reaches each API with no key on the machine.
//
//   node scripts/connect.mjs                 every provider whose key is in .env
//   node scripts/connect.mjs ollama typesafe just these
//   node scripts/connect.mjs --replace elevenlabs   swap in a new key (e.g. another account)
import '../src/lib/env.js';

const KEYS = {
  elevenlabs: 'ELEVENLABS_API_KEY',
  ollama: 'OLLAMA_API_KEY',
  typesafe: 'TYPESAFE_API_KEY',
  pushover: 'PUSHOVER_APP_TOKEN',
  pinecone: 'PINECONE_API_KEY',
  apify: 'APIFY_TOKEN',
};
const token = process.env.SPRITES_TOKEN;
if (!token) { console.error('✗ Set SPRITES_TOKEN in .env (a Sprites org token).'); process.exit(1); }
const sprites = async (method, path, body) => {
  const res = await fetch(`https://api.sprites.dev${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, data: text ? JSON.parse(text) : null };
};

const argv = process.argv.slice(2);
const replace = argv.includes('--replace');
const named = argv.filter((a) => a !== '--replace');
const wanted = named.length ? named : Object.keys(KEYS);
for (const provider of wanted) {
  const key = process.env[KEYS[provider]];
  if (!KEYS[provider]) { console.log(`- ${provider}: not one of ${Object.keys(KEYS).join(', ')}`); continue; }
  if (!key) { console.log(`- ${provider}: skipped, ${KEYS[provider]} is not in .env`); continue; }
  const existing = await sprites('GET', `/v1/oauth/connections?provider=${provider}`);
  const old = existing.data?.connections || [];
  if (old.length && !replace) { console.log(`- ${provider}: already connected (--replace to swap the key)`); continue; }
  for (const c of old) {
    const d = await sprites('DELETE', `/v1/oauth/connections/${c.id}`);
    if (!d.ok) { console.log(`✗ ${provider}: could not remove the old connection (HTTP ${d.status})`); process.exit(1); }
    console.log(`- ${provider}: old connection removed`);
  }
  const r = await sprites('POST', '/v1/oauth/connections/api_key', {
    provider,
    api_key: key,
    access_policy: { allow_all: false, name_prefix: 'supper-call' },
  });
  console.log(r.ok ? `✓ ${provider}: connected` : `✗ ${provider}: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
}
