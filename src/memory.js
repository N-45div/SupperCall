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

// The day's diet as numbers, kept with the "day" note so the week can be read
// back day by day (Pinecone metadata takes no nulls, so unknowns are left out).
export function dietFields(f = {}) {
  const out = {};
  if (typeof f.meals_eaten === 'number') out.meals = f.meals_eaten;
  if (typeof f.fluids_cups === 'number') out.fluids = f.fluids_cups;
  if (f.appetite && f.appetite !== 'unknown') out.appetite = String(f.appetite);
  return out;
}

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
    eaten && { kind: 'day', text: eaten, fields: dietFields(f) },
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
      ...(n.fields || {}), _id: n.id, text: n.text, kind: n.kind, source: n.source, date: n.date || dayOf(n.at, tz), day: dayNum(n.date || dayOf(n.at, tz)),
      ...(Number.isFinite(Date.parse(n.at)) ? { t: Date.parse(n.at) } : {}),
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

async function search(text, { topK, filter, ns = NS, fields = ['text', 'kind', 'date', 'source'] }) {
  const r = await dataApi(`/records/namespaces/${ns}/search`, {
    method: 'POST',
    headers: V,
    body: { query: { inputs: { text }, top_k: topK, ...(filter ? { filter } : {}) }, fields },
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
const WEIGHT = { concern: 1, fridge: 0.8, week: 0.6, day: 0.3, summary: 0.2 };
const worthAsking = (h) => (h.kind === 'week' ? /eating less|appetite poor/i.test(h.text)
  : h.kind !== 'day' || /appetite poor|mood low|ate [01] meal/i.test(h.text));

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

// ---------------------------------------------------------------- her week
// Each evening's "day" note is a checkpoint of her diet. After every call the
// week's checkpoints are read back from Pinecone and rolled up, by code, into one
// "week so far" note, rewritten under the same id each evening. So the memory
// improves as the week fills, and the agent finds it by meaning mid-call
// ("how have I been eating?") and in the follow-ups when she is eating less.
const DAY_MS = 864e5;
export function weekDates(date) {
  const d = new Date(`${date}T12:00:00Z`);
  const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS);
  return Array.from({ length: 7 }, (_, i) => new Date(monday.getTime() + i * DAY_MS).toISOString().slice(0, 10));
}
const utcFmt = (date, opts) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...opts }).format(new Date(`${date}T12:00:00Z`));
const listOf = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// One day's checkpoint. Older notes carry no numbers, so they are read from the
// note's own words ("ate 2 meals … Appetite poor").
export function dayCheckpoint(h) {
  const meals = typeof h.meals === 'number' ? h.meals : Number((/ate (\d+) meal/.exec(h.text || '') || [])[1]);
  return {
    date: h.date,
    weekday: utcFmt(h.date, { weekday: 'short' }),
    meals: Number.isFinite(meals) ? meals : null,
    appetite: h.appetite || (/Appetite (\w+)/.exec(h.text || '') || [])[1] || null,
    fluids: typeof h.fluids === 'number' ? h.fluids : null,
    said: h.text || null,
  };
}

// Her diet this week, Monday to today: one checkpoint per day (the day's last
// call), or an empty day. `include` is tonight's note, which Pinecone may not
// have indexed yet.
export async function dietWeek({ p = profile(), now = new Date(), ns = NS, include = null } = {}) {
  const tz = p.timezone || 'UTC';
  const today = dayOf(now.toISOString(), tz);
  const dates = weekDates(today).filter((d) => d <= today);
  const hits = await search(`what ${p.elder_name || 'she'} ate and drank each day`, {
    topK: 40, ns, filter: { kind: { $eq: 'day' }, day: { $gte: dayNum(dates[0]), $lte: dayNum(today) } },
    fields: ['text', 'kind', 'date', 'source', 'meals', 'appetite', 'fluids', 't'],
  });
  if (include) hits.push({ ...(include.fields || {}), text: include.text, date: dayOf(include.at, tz), t: Date.parse(include.at) });
  const last = new Map();
  for (const h of hits) if (!last.has(h.date) || (h.t || 0) >= (last.get(h.date).t || 0)) last.set(h.date, h);
  return dates.map((d) => (last.has(d) ? dayCheckpoint(last.get(d)) : { date: d, weekday: utcFmt(d, { weekday: 'short' }), meals: null, appetite: null, fluids: null, said: null }));
}

// The week rolled up, by code: meals a day, the average, poor-appetite days,
// and whether the last three days are below or above the rest of the week.
export function weekNote(days, p = profile()) {
  const seen = days.filter((d) => d.meals != null);
  if (!seen.length) return null;
  const avg = (xs) => xs.reduce((s, d) => s + d.meals, 0) / xs.length;
  const poor = days.filter((d) => d.appetite === 'poor').map((d) => d.weekday);
  let trend = '';
  if (seen.length >= 4) {
    const recent = avg(seen.slice(-3)); const earlier = avg(seen.slice(0, -3));
    if (recent - earlier <= -0.75) trend = ` Eating less over the last three days than earlier in the week (${recent.toFixed(1)} against ${earlier.toFixed(1)} meals a day).`;
    else if (recent - earlier >= 0.75) trend = ` Eating more over the last three days (${recent.toFixed(1)} against ${earlier.toFixed(1)} meals a day).`;
    else trend = ' Steady through the week.';
  }
  const monday = weekDates(days[0].date)[0];
  const text = `${p.elder_name || 'Her'}'s week so far (${utcFmt(days[0].date, { month: 'short', day: 'numeric' })} to ${utcFmt(days.at(-1).date, { month: 'short', day: 'numeric' })}), from ${plural(seen.length, 'evening call')}: meals a day ${seen.map((d) => `${d.weekday} ${d.meals}`).join(', ')}; ${avg(seen).toFixed(1)} on average.${poor.length ? ` Appetite poor on ${listOf(poor)}.` : ''}${trend}`;
  return { kind: 'week', id: `week-${monday}`, source: `week-${monday}`, date: days.at(-1).date, text, fields: { meals_avg: Math.round(avg(seen) * 10) / 10, days_seen: seen.length } };
}

// After each call: read the week back and rewrite its checkpoint. Never throws.
export async function updateWeek({ p = profile(), now = new Date(), ns = NS, include = null } = {}) {
  try {
    if (!(await connected('pinecone'))) return { by: 'none', note: 'Pinecone not connected' };
    const days = await dietWeek({ p, now, ns, include });
    const note = weekNote(days, p);
    if (!note) return { by: 'none', note: 'no diet checkpoints this week yet', days };
    await saveNotes([{ ...note, at: now.toISOString() }], p, ns);
    return { by: 'pinecone', note: `week checkpoint rewritten from ${plural(note.fields.days_seen, 'day')}`, text: note.text, days };
  } catch (err) {
    logEvent('memory.week_failed', { status: err.status, message: err.message.slice(0, 200) });
    return { by: 'none', error: `week not updated (${err.status ? `HTTP ${err.status}` : err.message.slice(0, 80)})` };
  }
}

// For doctor: is the index there, and how much does it hold?
export async function memoryStats() {
  const d = await api('pinecone', `/indexes/${INDEX}`, { headers: V });
  const s = await dataApi('/describe_index_stats', { method: 'POST', headers: V, body: {} });
  return { ready: Boolean(d.status?.ready), model: d.embed?.model, notes: s.namespaces?.[NS]?.vectorCount ?? 0 };
}
