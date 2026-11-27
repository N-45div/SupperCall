// Register API keys from .env as Sprites connectors, granted only to Sprites
// whose name starts with "supper-call". Keys are sent once to Fly and never
// printed; after this the Sprite reaches each API with no key on the machine.
//
//   node scripts/connect.mjs                 every provider whose key is in .env
//   node scripts/connect.mjs ollama typesafe just these
//
// Box signs in with OAuth, so add it in the Fly dashboard instead
// (Sprites → Connectors → Box), with the same "supper-call" name prefix.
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

const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(KEYS);
for (const provider of wanted) {
  const key = process.env[KEYS[provider]];
  if (!KEYS[provider]) { console.log(`- ${provider}: not an API-key connector (Box uses the dashboard)`); continue; }
  if (!key) { console.log(`- ${provider}: skipped, ${KEYS[provider]} is not in .env`); continue; }
  const existing = await sprites('GET', `/v1/oauth/connections?provider=${provider}`);
  if (existing.data?.connections?.length) { console.log(`- ${provider}: already connected`); continue; }
  const r = await sprites('POST', '/v1/oauth/connections/api_key', {
    provider,
    api_key: key,
    access_policy: { allow_all: false, name_prefix: 'supper-call' },
  });
  console.log(r.ok ? `✓ ${provider}: connected` : `✗ ${provider}: HTTP ${r.status} ${JSON.stringify(r.data).slice(0, 200)}`);
}
