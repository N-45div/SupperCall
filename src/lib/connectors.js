// One way to call every third-party API.
//
// On a Sprite, requests go through the Sprites gateway: no API key lives on the
// machine, Fly attaches the credential stored in the org's connector.
// On a laptop (local dev), requests go direct using keys from .env.
import { IS_SPRITE } from './env.js';

const GATEWAY = 'https://api.sprites.dev/v1/gateway';

// Direct (laptop) mode: base URL + how the key is sent, per provider.
const DIRECT = {
  elevenlabs: {
    base: 'https://api.elevenlabs.io',
    keyEnv: 'ELEVENLABS_API_KEY',
    headers: (key) => ({ 'xi-api-key': key }),
  },
};

let gatewayList; // cached promise of GET /v1/gateway/list

// The list response schema isn't documented, so search it loosely for an entry
// that names the provider and carries a gateway_base_url.
function findEntries(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => findEntries(n, out));
  else if (node && typeof node === 'object') {
    if (node.gateway_base_url) out.push(node);
    Object.values(node).forEach((v) => typeof v === 'object' && findEntries(v, out));
  }
  return out;
}

export async function gatewayBase(provider) {
  const override = process.env[`GATEWAY_${provider.toUpperCase()}_URL`];
  if (override) return override.replace(/\/$/, '');
  gatewayList ??= fetch(`${GATEWAY}/list`).then(async (r) => {
    if (!r.ok) throw new Error(`Sprites gateway list failed: HTTP ${r.status} ${await r.text()}`);
    return r.json();
  });
  const entries = findEntries(await gatewayList);
  const hit = entries.find((e) =>
    ['provider', 'provider_id', 'slug', 'name', 'type', 'id']
      .some((k) => String(e[k] ?? '').toLowerCase().replace(/[^a-z0-9]/g, '') === provider.toLowerCase())
  ) ?? entries.find((e) => e.gateway_base_url.toLowerCase().includes(`/gateway/${provider.toLowerCase()}`));
  if (!hit) {
    throw new Error(`No Sprites connector for "${provider}" is granted to this Sprite. `
      + 'Add it in the Fly dashboard: Sprites → Connectors, then allow this Sprite.');
  }
  return hit.gateway_base_url.replace(/\/$/, '');
}

export function connectorMode(provider) {
  const direct = DIRECT[provider];
  const hasKey = direct && process.env[direct.keyEnv];
  if (IS_SPRITE && !process.env.FORCE_DIRECT) return 'gateway';
  if (hasKey) return 'direct';
  if (IS_SPRITE) return 'gateway';
  throw new Error(`No way to reach ${provider}: not on a Sprite and ${direct?.keyEnv ?? 'no key'} is unset.`);
}

// api('elevenlabs', '/v1/convai/agents', { method: 'POST', body: {...} })
export async function api(provider, path, { method = 'GET', body, headers = {}, query } = {}) {
  const mode = connectorMode(provider);
  const base = mode === 'gateway' ? await gatewayBase(provider) : DIRECT[provider].base;
  const auth = mode === 'direct' ? DIRECT[provider].headers(process.env[DIRECT[provider].keyEnv]) : {};
  const qs = query ? `?${new URLSearchParams(query)}` : '';
  const res = await fetch(`${base}${path}${qs}`, {
    method,
    headers: { ...auth, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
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
