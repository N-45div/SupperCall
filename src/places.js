// Senior lunch programs and food banks near her, found by Apify.
//
// The Apify connector runs saved Actor tasks, not Actors directly, so
// scripts/setup-apify.mjs saves a Google Maps search task once. Here the
// Sprite runs that task for her area, waits for it, and reads the results.
// They are kept for a week per area, so a second fridge photo costs nothing.
import { api } from './lib/connectors.js';
import { readJson, writeJson, runtime, logEvent } from './lib/store.js';

export const APIFY_TASK = 'supper-call-senior-meals';
export const SEARCHES = ['senior lunch program', 'food bank'];
const WEEK = 7 * 24 * 3600 * 1000;
const DONE = new Set(['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The saved task's id, looked up by name (listing tasks is allowed through
// the connector; creating them is not).
async function taskId() {
  const known = runtime.get().apify_task_id;
  if (known) return known;
  const tasks = (await api('apify', '/v2/actor-tasks', { query: { limit: '100' } }))?.data?.items || [];
  const hit = tasks.find((t) => t.name === APIFY_TASK);
  if (!hit) throw new Error(`no Apify task "${APIFY_TASK}" yet (run scripts/setup-apify.mjs once)`);
  runtime.set({ apify_task_id: hit.id });
  return hit.id;
}

export function toPlace(i) {
  return {
    name: i.title,
    kind: i.categoryName || '',
    address: i.address || [i.street, i.city].filter(Boolean).join(', '),
    phone: i.phone || '',
    website: i.website || '',
    maps_url: i.url || '',
    hours: (i.openingHours || []).map((h) => `${h.day} ${h.hours}`),
    found_by: i.searchString || '',
    rating: typeof i.totalScore === 'number' && i.totalScore > 0 ? i.totalScore : null,
    reviews: Number(i.reviewsCount) || 0,
  };
}

// "rated 4.6 out of 5 from 212 Google reviews", or '' when Google has no stars.
export const ratingText = (x) => (x.rating
  ? `rated ${x.rating.toFixed(1)} out of 5 from ${x.reviews} Google review${x.reviews === 1 ? '' : 's'}`
  : '');

// The best-rated place, counting only ratings with a few reviews behind them.
export function bestRated(places, minReviews = 5) {
  return places.filter((x) => x.rating && x.reviews >= minReviews)
    .sort((a, b) => b.rating - a.rating || b.reviews - a.reviews)[0] || null;
}

// Lunch programs first, then food banks; open places only, no repeats.
export function rankPlaces(items) {
  const seen = new Set();
  const order = (i) => { const n = SEARCHES.indexOf(i.searchString); return n < 0 ? SEARCHES.length : n; };
  return items
    .filter((i) => i.title && !i.permanentlyClosed && !i.temporarilyClosed)
    .filter((i) => !seen.has(i.title) && seen.add(i.title))
    .map((i, n) => ({ i, n }))
    .sort((a, b) => order(a.i) - order(b.i) || a.n - b.n)
    .slice(0, 4)
    .map(({ i }) => toPlace(i));
}

// Returns { area, at, places[], run_id, usd, cached? }. Throws if Apify can't help.
export async function findMeals(area, { pollMs = Number(process.env.APIFY_POLL_MS) || 4000, maxWaitMs = 150_000 } = {}) {
  if (!area) throw new Error('no "home_area" in the profile');
  const key = area.trim().toLowerCase();
  const cache = readJson('places.json', {});
  if (cache[key]?.places?.length && Date.now() - Date.parse(cache[key].at) < WEEK) return { ...cache[key], cached: true };

  const id = await taskId();
  let run = (await api('apify', `/v2/actor-tasks/${id}/runs`, {
    method: 'POST',
    query: { timeout: '150', maxItems: '6' },
    body: { searchStringsArray: SEARCHES, locationQuery: area, maxCrawledPlacesPerSearch: 3, language: 'en', skipClosedPlaces: true },
  })).data;
  const started = Date.now();
  while (!DONE.has(run.status)) {
    if (Date.now() - started > maxWaitMs) throw new Error(`Apify run still ${run.status} after ${Math.round(maxWaitMs / 1000)} s`);
    await sleep(pollMs);
    run = (await api('apify', `/v2/actor-runs/${run.id}`)).data;
  }
  if (run.status !== 'SUCCEEDED') throw new Error(`Apify run ${run.status}`);
  const items = await api('apify', `/v2/datasets/${run.defaultDatasetId}/items`, { query: { clean: '1', format: 'json' } });
  const out = { area, at: new Date().toISOString(), run_id: run.id, usd: run.usageTotalUsd ?? null, places: rankPlaces(items || []) };
  writeJson('places.json', { ...cache, [key]: out });
  logEvent('places.found', { area, count: out.places.length, run_id: run.id, usd: out.usd });
  return out;
}
