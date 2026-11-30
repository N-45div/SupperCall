// Memory across calls, kept in Pinecone.
//
// After each call a few short notes are saved as records: the call summary,
// anything she said was bothering her, and how she ate. Fridge checks are
// saved too. Pinecone embeds the text itself (llama-text-embed-v2), so search
// is by meaning. Before the next call the agent gets the recent notes worth a
// follow-up, and during a call its recall tool searches them: "my leg is sore"
// finds "her knee hurt after gardening" from last week.
//
// Only her day and her own words go in, never medicine facts: those come from
// the FDA label rules alone. Memory is a nice-to-have, so every function here
// fails quietly and the call goes on without it.
import { api, connected, connectorMode } from './lib/connectors.js';
import { profile, runtime, logEvent } from './lib/store.js';

export const INDEX = process.env.PINECONE_INDEX || 'supper-call-memory';
export const MODEL = 'llama-text-embed-v2';
const NS = process.env.PINECONE_NAMESPACE || 'elder'; // one elder per deployment
export const DEMO_NS = 'demo-ruth'; // made-up notes for the public demo, never her real ones
const V = { 'X-Pinecone-Api-Version': '2025-10' };
const RECALL_MIN = 0.3; // below this a "match" is noise (measured: knee/leg 0.43, soup/leg 0.18)

// ---------------------------------------------------------------- dates
// Her local date, YYYY-MM-DD, and the same as a number for range filters.
export const dayOf = (iso, tz = 'UTC') => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const dayNum = (date) => Number(date.replace(/-/g, ''));
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);

// "Tuesday, November 24 (5 days ago)", said the way the agent would say it.
export function spokenDate(date, today) {
  const ago = daysBetween(date, today);
  const name = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
  if (ago <= 0) return `earlier today (${name})`;
  if (ago === 1) return `yesterday (${name})`;
  return `${name} (${ago} days ago)`;
}

// ---------------------------------------------------------------- notes
const clip = (s, n = 400) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function notesFromCall(call, p = profile()) {
  const f = call.facts || {};
  const at = call.started_at || call.placed_at || call.updated_at || new Date().toISOString();
  const eaten = f.meals_eaten != null && [
    `${p.elder_name} ate ${plural(f.meals_eaten, 'meal')}${f.foods_mentioned ? ` (${clip(f.foods_mentioned, 200)})` : ''}.`,
    f.appetite && f.appetite !== 'unknown' && `Appetite ${f.appetite}.`,
    f.mood && f.mood !== 'unknown' && `Mood ${f.mood}.`,
  ].filter(Boolean).join(' ');
  return [
    call.summary && { kind: 'summary', text: clip(call.summary) },
    f.concerns && { kind: 'concern', text: `${p.elder_name} said: ${clip(f.concerns)}` },
    eaten && { kind: 'day', text: eaten },
  ].filter(Boolean).map((n) => ({ ...n, id: `${call.conversation_id}-${n.kind}`, source: call.conversation_id, at }));
}

export function notesFromFridge(check, p = profile()) {
  const r = check.read;
  return [{
    kind: 'fridge',
    id: check.id,
    source: check.id,
    at: check.at,
    text: `${p.elder_name}'s fridge looked ${r.fullness}${r.items.length ? `: ${r.items.join(', ')}` : ''}.${r.fresh_food ? '' : ' No fresh food.'}`,
  }];
}

// ---------------------------------------------------------------- Pinecone
// The index embeds the "text" field itself. Created on first use (through the
// connector), then remembered in runtime.json.
async function ensureIndex() {
  if (runtime.get().memory_index === INDEX) return;
  const list = await api('pinecone', '/indexes', { headers: V });
  if (!list.indexes?.some((i) => i.name === INDEX)) {
    await api('pinecone', '/indexes/create-for-model', {
      method: 'POST',
      headers: V,
      body: { name: INDEX, cloud: 'aws', region: 'us-east-1', embed: { model: MODEL, field_map: { text: 'text' } } },
    });
    logEvent('memory.index_created', { index: INDEX, model: MODEL });
  }
  for (let i = 0; i < 40; i++) {
    const d = await api('pinecone', `/indexes/${INDEX}`, { headers: V });
    if (d.status?.ready) { runtime.set({ memory_index: INDEX }); return; }
    await new Promise((r) => setTimeout(r, Number(process.env.PINECONE_POLL_MS) || 3000));
  }
  throw new Error(`Pinecone index ${INDEX} is not ready yet`);
}

// Records live on the index's own host. On the Sprite the connector finds it
// from /indexes/<name>/...; on a laptop we look it up once and go direct.
let indexHost = null;
async function dataApi(path, opts) {
  if (connectorMode('pinecone') === 'gateway') return api('pinecone', `/indexes/${INDEX}${path}`, opts);
  indexHost ||= (await api('pinecone', `/indexes/${INDEX}`, { headers: V })).host;
  return api('pinecone', path, { ...opts, base: `https://${indexHost}` });
}

// Save notes. Returns a step record for the call or check; never throws.
export async function saveNotes(notes, p = profile(), ns = NS) {
  if (!notes.length) return { by: 'none', note: 'nothing to remember' };
  if (!(await connected('pinecone'))) return { by: 'none', note: 'Pinecone not connected' };
  try {
    await ensureIndex();
    const tz = p.timezone || 'UTC';
    const body = notes.map((n) => JSON.stringify({
      _id: n.id, text: n.text, kind: n.kind, source: n.source, date: dayOf(n.at, tz), day: dayNum(dayOf(n.at, tz)),
    })).join('\n');
    await dataApi(`/records/namespaces/${ns}/upsert`, {
      method: 'POST', headers: { ...V, 'Content-Type': 'application/x-ndjson' }, body, timeoutMs: 15_000,
    });
    logEvent('memory.saved', { count: notes.length, kinds: notes.map((n) => n.kind) });
    return { by: 'pinecone', note: `${plural(notes.length, 'note')} saved` };
  } catch (err) {
    logEvent('memory.save_failed', { status: err.status, message: err.message.slice(0, 200) });
    return { by: 'none', error: `memory not saved (${err.status ? `HTTP ${err.status}` : err.message.slice(0, 80)})` };
  }
}

async function search(text, { topK, filter, ns = NS }) {
  const r = await dataApi(`/records/namespaces/${ns}/search`, {
    method: 'POST',
    headers: V,
    body: { query: { inputs: { text }, top_k: topK, ...(filter ? { filter } : {}) }, fields: ['text', 'kind', 'date', 'source'] },
    timeoutMs: 8_000,
  });
  return (r?.result?.hits || []).map((h) => ({ id: h._id, score: h._score, ...h.fields }));
}

// A name like "Joan" scores low against a whole sentence (measured 0.19, the
// same as unrelated topics), so a note that says the topic's own words counts
// as a match too.
const STOP = new Set(['the', 'and', 'her', 'his', 'she', 'him', 'about', 'with', 'that', 'this', 'from', 'have', 'has', 'had',
  'was', 'were', 'for', 'what', 'when', 'you', 'your', 'are', 'not', 'but', 'been', 'some', 'any', 'all', 'very', 'just', 'day', 'today']);
const keyWords = (s) => (String(s).toLowerCase().match(/[a-z]{3,}/g) || []).filter((w) => !STOP.has(w));
const mentions = (text, words) => words.some((w) => new RegExp(`\\b${w}`, 'i').test(text));

// During a call: what did she say about this before? [{ when, said }]
export async function recall(topic, { exclude, p = profile(), now = new Date(), ns = NS, scores = false } = {}) {
  if (!(await connected('pinecone'))) return [];
  const today = dayOf(now.toISOString(), p.timezone || 'UTC');
  const words = keyWords(topic);
  const seen = new Set();
  return (await search(topic, { topK: 8, ns }))
    .filter((h) => h.source !== exclude && (h.score >= RECALL_MIN || (h.score >= 0.1 && mentions(h.text, words))))
    .filter((h) => !seen.has(h.source) && seen.add(h.source)) // one note per call
    .slice(0, 3)
    .map((h) => ({ when: spokenDate(h.date, today), said: h.text, ...(scores ? { score: Math.round(h.score * 100) / 100 } : {}) }));
}

// What's worth asking about again: her own worries first, then a bare fridge,
// then a day she ate little or felt low. An ordinary day isn't a follow-up.
const WEIGHT = { concern: 1, fridge: 0.8, day: 0.3, summary: 0.2 };
const worthAsking = (h) => h.kind !== 'day' || /appetite poor|mood low|ate [01] meal/i.test(h.text);

// Before a call: up to three things from the last two weeks worth asking
// about again, newest first, as one line for the agent. 'none' if nothing.
export async function followUps({ p = profile(), now = new Date() } = {}) {
  try {
    if (!(await connected('pinecone'))) return 'none';
    const today = dayOf(now.toISOString(), p.timezone || 'UTC');
    const since = dayNum(dayOf(new Date(now.getTime() - 14 * 864e5).toISOString(), p.timezone || 'UTC'));
    const hits = await search('worries, aches and pains, feeling low or lonely, not eating, or plans she mentioned that are worth asking about again', {
      topK: 8, filter: { day: { $gte: since } },
    });
    const picked = hits
      .filter(worthAsking)
      .sort((a, b) => ((WEIGHT[b.kind] ?? 0) + b.score) - ((WEIGHT[a.kind] ?? 0) + a.score))
      .slice(0, 3)
      .sort((a, b) => b.day - a.day); // newest first when said
    return picked.length ? picked.map((h) => `${spokenDate(h.date, today)}: ${h.text}`).join(' | ') : 'none';
  } catch (err) {
    logEvent('memory.followups_failed', { status: err.status, message: err.message.slice(0, 200) });
    return 'none';
  }
}

// For doctor: is the index there, and how much does it hold?
export async function memoryStats() {
  const d = await api('pinecone', `/indexes/${INDEX}`, { headers: V });
  const s = await dataApi('/describe_index_stats', { method: 'POST', headers: V, body: {} });
  return { ready: Boolean(d.status?.ready), model: d.embed?.model, notes: s.namespaces?.[NS]?.vectorCount ?? 0 };
}
