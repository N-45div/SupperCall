// The talking fridge: photo → Ollama → TypeSafe Jev → Apify places → push +
// the fridge phones the family.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tempDataDir, stubFetch } from './helpers.mjs';

const KEY = 'family-key';
const dataDir = tempDataDir({
  'profile.json': {
    elder_name: 'Ruth', family_name: 'Maya', emergency_number: '911', timezone: 'America/Los_Angeles', call_time: '17:30',
    home_area: 'Oakland, CA', family_phone: '+15550009999', pushover_user: 'u-family', meds: [],
  },
  'runtime.json': { status_key: KEY, public_url: 'https://supper.example', phone_number_id: 'pn_x', family_agent_id: 'agent_family', fridge_agent_id: 'agent_fridge' },
});
Object.assign(process.env, {
  OLLAMA_API_KEY: 'test', TYPESAFE_API_KEY: 'test', ELEVENLABS_API_KEY: 'test', PUSHOVER_APP_TOKEN: 'app-token', APIFY_TOKEN: 'test',
  OLLAMA_LOCAL_URL: '', APIFY_POLL_MS: '5',
});

const net = stubFetch();
const { decideFridge, finishCheck, getCheck } = await import('../src/fridge.js');
const { saveCall, writeJson } = await import('../src/lib/store.js');
const { server } = await import('../src/server.js');

let base;
before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); net.restore(); rmSync(dataDir, { recursive: true, force: true }); });

const BARE = { is_fridge: true, items: ['milk', 'ketchup', 'half a lemon'], fresh_food: false, fullness: 'nearly empty' };
const FULL = { is_fridge: true, items: ['milk', 'eggs', 'spinach', 'chicken soup', 'cheese'], fresh_food: true, fullness: 'well stocked' };
const jevSays = (tell) => ({ model: 'jev-1.14.0', answers: { tell_family: { noul: tell }, running_low: { noul: tell }, eating_less: { noul: 0.3 } } });
// What Apify's Google Maps search really returns (trimmed), with a closed place and a repeat.
const PLACES = [
  { title: 'Alameda County Community Food Bank', categoryName: 'Food bank', address: '7900 Edgewater Dr, Oakland, CA 94621', phone: '(510) 635-3663', website: 'http://www.accfb.org/', searchString: 'food bank', openingHours: [{ day: 'Monday', hours: '8:30 AM to 5 PM' }] },
  { title: 'East Oakland Senior Center', categoryName: 'Senior citizen center', address: '9255 Edes Ave, Oakland, CA 94603', phone: '(510) 615-5731', searchString: 'senior lunch program', totalScore: 4.6, reviewsCount: 41, openingHours: [{ day: 'Monday', hours: '9 AM to 5 PM' }] },
  { title: 'Closed Kitchen', categoryName: 'Food bank', address: '1 Main St', searchString: 'food bank', permanentlyClosed: true },
  { title: 'East Oakland Senior Center', categoryName: 'Senior citizen center', address: '9255 Edes Ave, Oakland, CA 94603', searchString: 'food bank' },
];

beforeEach(() => {
  net.reset();
  net.on('api.typesafe.ai/v1/systemone', jevSays(0.86));
  net.on('api.apify.com/v2/actor-tasks?', { data: { items: [{ id: 'task1', name: 'supper-call-senior-meals' }] } });
  net.on('api.apify.com/v2/actor-tasks/task1/runs', { data: { id: 'run1', status: 'RUNNING', defaultDatasetId: 'ds1' } });
  net.on('api.apify.com/v2/actor-runs/run1', { data: { id: 'run1', status: 'SUCCEEDED', defaultDatasetId: 'ds1', usageTotalUsd: 0.02 } });
  net.on('api.apify.com/v2/datasets/ds1/items', PLACES);
  net.on('api.pushover.net/1/messages.json', { status: 1, request: 'req-1' });
  net.on('/v1/convai/twilio/outbound-call', { success: true, conversation_id: 'conv_fridge' });
});

const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const fridgeCalls = () => net.calls.filter((c) => c.path.endsWith('/twilio/outbound-call'));
const spoken = (c) => c.body.conversation_initiation_client_data.dynamic_variables;
async function snap(read) {
  net.on('ollama.com/api/chat', { message: { content: JSON.stringify(read) } });
  const res = await post(`/fridge/photo?k=${KEY}`, { image: Buffer.from('fridge-jpeg').toString('base64') });
  const out = await res.json();
  if (out.id) await finishCheck(out.id);
  return { res, out, check: out.id && getCheck(out.id) };
}

test('a bare fridge: Ollama reads it, Jev says tell, Apify finds places, a push and the fridge phones', async () => {
  saveCall('conv_ruth', { started_at: new Date().toISOString(), facts: { meals_eaten: 1, appetite: 'poor', foods_mentioned: 'toast' } });
  const { res, out, check } = await snap(BARE);
  assert.equal(res.status, 200);
  assert.match(out.message, /looks nearly empty/);
  assert.equal(net.to('ollama')[0].body.messages.at(-1).images[0], Buffer.from('fridge-jpeg').toString('base64'));

  const [jev] = net.to('typesafe');
  assert.deepEqual(Object.keys(jev.body.questions), ['tell_family', 'running_low', 'eating_less']);
  assert.match(jev.body.state, /Seen in the fridge: milk, ketchup, half a lemon/);
  assert.match(jev.body.state, /1 meal; appetite poor/, 'Jev also sees her recent calls');

  const run = net.calls.find((c) => c.path === '/v2/actor-tasks/task1/runs');
  assert.equal(run.body.locationQuery, 'Oakland, CA');
  assert.deepEqual(run.body.searchStringsArray, ['senior lunch program', 'food bank']);
  assert.deepEqual(check.places.places.map((x) => x.name), ['East Oakland Senior Center', 'Alameda County Community Food Bank'],
    'lunch programs first, no closed places, no repeats');

  const [pushed] = net.to('pushover');
  assert.equal(pushed.body.title, "Ruth's fridge looks nearly empty");
  assert.equal(pushed.body.priority, 0);
  assert.match(pushed.body.message, /East Oakland Senior Center, 9255 Edes Ave/);
  assert.equal(pushed.body.url, 'https://supper.example/?k=family-key#fridge');

  const [call] = fridgeCalls();
  assert.equal(call.body.agent_id, 'agent_fridge', 'the fridge line, not the family line');
  assert.equal(call.body.to_number, '+15550009999');
  const said = spoken(call);
  assert.match(said.message, /^Hi Maya, it's Ruth's fridge\. Well, it's Supper Call, the automated helper you set up/);
  assert.match(said.message, /I'm looking nearly empty this week: just milk, ketchup and half a lemon\./);
  assert.match(said.message, /about 1 meal a day/);
  assert.match(said.message, /There's East Oakland Senior Center near her, a senior citizen center, at 9255 Edes Ave/);
  assert.match(said.message, /1 more place, with phone numbers, on the Supper Call page/);
  assert.match(said.call_notes, /phone \(510\) 615-5731/);
  assert.match(said.call_notes, /call them to check/);
  assert.match(said.call_notes, /East Oakland Senior Center .*9255 Edes Ave.*rated 4\.6 out of 5 from 41 Google reviews/);
  assert.match(said.call_notes, /Best rated on Google of these: East Oakland Senior Center/);

  assert.equal(check.decision.level, 'tell');
  assert.equal(check.steps.notify.by, 'pushover + fridge call');

  const page = await (await fetch(`${base}/?k=${KEY}`)).text();
  assert.match(page, /Running low on food/);
  assert.match(page, /Maya was told by Pushover and a call from her fridge\./);
  assert.match(page, /East Oakland Senior Center/);
  assert.match(page, /tel:5106155731/);
  assert.match(page, /★ 4\.6 <span class="muted">\(41\)/);
  const img = await fetch(`${base}/fridge/photo?k=${KEY}&id=${check.id}`);
  assert.equal(img.headers.get('content-type'), 'image/jpeg');
  assert.equal(Buffer.from(await img.arrayBuffer()).toString(), 'fridge-jpeg');
  assert.equal((await fetch(`${base}/fridge/photo?id=${check.id}`)).status, 401, 'the photo is private too');

  const status = await (await fetch(`${base}/fridge/status?k=${KEY}&id=${check.id}`)).json();
  assert.deepEqual([status.done, status.level], [true, 'tell']);

  net.calls.length = 0;
  await snap(BARE);
  assert.equal(net.to('apify').length, 0, "a second photo this week reuses this week's places");
  assert.equal(fridgeCalls().length, 1);
});

test('a well-stocked fridge sends nothing and runs no search', async () => {
  net.on('api.typesafe.ai/v1/systemone', jevSays(0.08));
  const { check } = await snap(FULL);
  assert.equal(check.decision.level, 'fine');
  assert.equal(net.to('apify').length + net.to('pushover').length + fridgeCalls().length, 0);
  assert.equal(check.steps.notify.note, 'nothing to tell');
});

test('if Apify fails, the fridge still phones, without places', async () => {
  writeJson('places.json', {});
  net.on('api.apify.com/v2/actor-tasks/task1/runs', () => new Response('{"error":"boom"}', { status: 500 }));
  const { check } = await snap(BARE);
  assert.equal(check.steps.places.by, 'none');
  assert.match(spoken(fridgeCalls()[0]).message, /couldn't look up lunch programs near her just now/);
  assert.equal(net.to('pushover').length, 1);
});

test('a photo that is not a fridge gets a plain answer, and the page needs the key', async () => {
  const { res, out } = await snap({ is_fridge: false, items: [], fresh_food: false, fullness: 'empty' });
  assert.equal(res.status, 422);
  assert.match(out.error, /doesn't look like the inside of a fridge/);
  assert.equal(net.to('typesafe').length, 0);
  assert.equal((await post('/fridge/photo', { image: 'aGk=' })).status, 401);
});

test("two items can't be half full, whatever the model says", async () => {
  const { check } = await snap({ is_fridge: true, items: ['bottle of wine', 'can of beer'], fresh_food: false, fullness: 'half full' });
  assert.equal(check.read.fullness, 'nearly empty');
});

test('without TypeSafe, simple rules decide', () => {
  assert.equal(decideFridge({ read: { fullness: 'empty', fresh_food: false } }).level, 'tell');
  assert.equal(decideFridge({ read: { fullness: 'half full', fresh_food: false } }).level, 'note');
  assert.equal(decideFridge({ read: { fullness: 'half full', fresh_food: true } }).level, 'fine');
  assert.equal(decideFridge({ read: BARE, jev: jevSays(0.45) }).level, 'note', 'an unsure Jev gets a quiet note');
});
