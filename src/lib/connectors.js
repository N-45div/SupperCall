// One way to call every third-party API.
//
// On a Sprite, requests go through the Sprites gateway: no API key lives on the
// machine, Fly attaches the credential stored in the org's connector.
// On a laptop (local dev), requests go direct using keys from .env.
import { IS_SPRITE } from './env.js';

const GATEWAY = 'https://api.sprites.dev/v1/gateway';

// Direct (laptop) mode: base URL + how the key is sent, per provider.
const bearer = (key) => ({ Authorization: `Bearer ${key}` });
const DIRECT = {
  elevenlabs: { base: 'https://api.elevenlabs.io', keyEnv: 'ELEVENLABS_API_KEY', headers: (k) => ({ 'xi-api-key': k }) },
  ollama: { base: 'https://ollama.com', keyEnv: 'OLLAMA_API_KEY', headers: bearer },
  typesafe: { base: 'https://api.typesafe.ai', keyEnv: 'TYPESAFE_API_KEY', headers: bearer },
  // Pushover takes the app token as a parameter; the gateway adds it for us.
  pushover: { base: 'https://api.pushover.net', keyEnv: 'PUSHOVER_APP_TOKEN', query: (k) => ({ token: k }) },
  box: { base: 'https://api.box.com/2.0', keyEnv: 'BOX_DEVELOPER_TOKEN', headers: bearer },
  pinecone: { base: 'https://api.pinecone.io', keyEnv: 'PINECONE_API_KEY', headers: (k) => ({ 'Api-Key': k }) },
  apify: { base: 'https://api.apify.com', keyEnv: 'APIFY_TOKEN', headers: bearer },
};

// GET /v1/gateway/list returns { available: [...], connections: [{ provider, gateway_base_url }] }.
// Cached for a minute so a connector added while the Sprite is awake shows up.
let gatewayList;
let listedAt = 0;
async function listConnections() {
  if (!gatewayList || Date.now() - listedAt > 60_000) {
    listedAt = Date.now();
    gatewayList = fetch(`${GATEWAY}/list`).then(async (r) => {
      if (!r.ok) throw new Error(`Sprites gateway list failed: HTTP ${r.status} ${await r.text()}`);
      return r.json();
    }).catch((err) => { gatewayList = null; throw err; });
  }
  const list = await gatewayList;
  return (list.connections || []).filter((c) => c.gateway_base_url);
}

export async function gatewayBase(provider) {
  const override = process.env[`GATEWAY_${provider.toUpperCase()}_URL`];
  if (override) return override.replace(/\/$/, '');
  const hit = (await listConnections()).find((c) => String(c.provider).toLowerCase() === provider);
  if (!hit) {
    throw Object.assign(new Error(`No Sprites connector for "${provider}" is granted to this Sprite. `
      + 'Add it in the Fly dashboard: Sprites → Connectors, then allow this Sprite.'), { code: 'NO_CONNECTOR' });
  }
  return hit.gateway_base_url.replace(/\/$/, '');
}

export function connectorMode(provider) {
  const direct = DIRECT[provider];
  if (IS_SPRITE && !process.env.FORCE_DIRECT) return 'gateway';
  if (direct && process.env[direct.keyEnv]) return 'direct';
  if (IS_SPRITE) return 'gateway';
  throw Object.assign(new Error(`No way to reach ${provider}: not on a Sprite and ${direct?.keyEnv ?? 'no key'} is unset.`), { code: 'NO_CONNECTOR' });
}

// Is this provider usable right now? Lets each step fall back gracefully
// (e.g. no TypeSafe connector → the label rules alone decide).
export async function connected(provider) {
  try {
    if (connectorMode(provider) === 'direct') return true;
    await gatewayBase(provider);
    return true;
  } catch {
    return false;
  }
}

export async function connectorStatus(providers) {
  return Object.fromEntries(await Promise.all(providers.map(async (p) => [p, await connected(p)])));
}

// api('elevenlabs', '/v1/convai/agents', { method: 'POST', body: {...} })
//   body: a plain object is sent as JSON; FormData/string/Buffer are sent as-is.
//   base: override the host in direct mode (Box uploads live on upload.box.com).
//   raw: return the Response instead of parsed JSON (for file downloads).
export async function api(provider, path, { method = 'GET', body, headers = {}, query, base, raw = false, timeoutMs = 60_000 } = {}) {
  const mode = connectorMode(provider);
  const direct = DIRECT[provider];
  const root = mode === 'gateway' ? await gatewayBase(provider) : (base || direct.base);
  const key = mode === 'direct' ? process.env[direct.keyEnv] : null;
  const auth = key && direct.headers ? direct.headers(key) : {};
  const params = { ...(query || {}), ...(key && direct.query ? direct.query(key) : {}) };
  const qs = Object.keys(params).length ? `?${new URLSearchParams(params)}` : '';
  const isJson = body !== undefined && !(body instanceof FormData) && typeof body !== 'string' && !Buffer.isBuffer(body);
  const res = await fetch(`${root}${path}${qs}`, {
    method,
    headers: { ...auth, ...(isJson ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : isJson ? JSON.stringify(body) : body,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (raw && res.ok) return res;
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const err = new Error(`${provider} ${method} ${path} → HTTP ${res.status} (${mode}): ${text.slice(0, 500)}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}
