// Save the Apify task the talking fridge runs: a Google Maps search
// (compass/crawler-google-places) for senior lunch programs and food banks.
//
//   node scripts/setup-apify.mjs        (on your laptop, with APIFY_TOKEN in .env)
//
// Run it once, from the laptop: the Sprites connector can run saved tasks and
// read their results, but it can't create tasks. The Sprite finds the task by
// name and sends her area with each run (src/places.js). Safe to re-run.
import { api, connectorMode } from '../src/lib/connectors.js';
import { APIFY_TASK, SEARCHES } from '../src/places.js';

const task = {
  actId: 'compass~crawler-google-places',
  name: APIFY_TASK,
  title: 'Supper Call: senior meals near her',
  // A small, cheap run: a few places per search, a 1 GB machine, 3 minutes at most.
  options: { memoryMbytes: 1024, timeoutSecs: 180 },
  input: { searchStringsArray: SEARCHES, locationQuery: 'Oakland, CA', maxCrawledPlacesPerSearch: 3, language: 'en', skipClosedPlaces: true },
};

if (connectorMode('apify') !== 'direct') {
  console.error('✗ Run this on your laptop with APIFY_TOKEN in .env: the Sprites connector cannot create tasks.');
  process.exit(1);
}
const existing = (await api('apify', '/v2/actor-tasks', { query: { limit: '100' } })).data.items.find((t) => t.name === APIFY_TASK);
if (existing) {
  await api('apify', `/v2/actor-tasks/${existing.id}`, { method: 'PUT', body: task });
  console.log(`✓ updated Apify task ${APIFY_TASK} (${existing.id})`);
} else {
  const created = (await api('apify', '/v2/actor-tasks', { method: 'POST', body: task })).data;
  console.log(`✓ created Apify task ${APIFY_TASK} (${created.id})`);
}
