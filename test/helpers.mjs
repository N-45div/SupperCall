// Test helpers: a fetch stub so tests never reach real APIs, and a temp data dir.
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function tempDataDir(files = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'supper-call-test-'));
  for (const [name, value] of Object.entries(files)) writeFileSync(path.join(dir, name), JSON.stringify(value));
  process.env.DATA_DIR = dir;
  return dir;
}

// Replace global fetch. Local requests (the test server) pass through; every
// other request must match a handler registered with stub.on(substring, reply)
// or the test fails loudly. Later handlers win, so tests can override.
export function stubFetch() {
  const real = globalThis.fetch;
  const handlers = [];
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (['127.0.0.1', 'localhost'].includes(u.hostname)) return real(url, init);
    let body = init.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* keep text */ } }
    const call = { url: u, host: u.host, path: u.pathname, method: init.method || 'GET', body, query: Object.fromEntries(u.searchParams) };
    calls.push(call);
    for (const [match, reply] of [...handlers].reverse()) {
      if (!u.href.includes(match)) continue;
      const out = typeof reply === 'function' ? await reply(call) : reply;
      if (out instanceof Response) return out;
      return new Response(JSON.stringify(out), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error(`Unexpected network call in a test: ${init.method || 'GET'} ${u.href}`);
  };
  return {
    calls,
    on(match, reply) { handlers.push([match, reply]); return this; },
    to(host) { return calls.filter((c) => c.host.includes(host)); },
    reset() { calls.length = 0; handlers.length = 0; },
    restore() { globalThis.fetch = real; },
  };
}
