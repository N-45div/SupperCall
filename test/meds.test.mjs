// Her medicine list on the family page (typed name or bottle photo → draft →
// approval) and the weekly report.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tempDataDir, stubFetch } from './helpers.mjs';

const KEY = 'family-key';
const dataDir = tempDataDir({
  'profile.json': {
    elder_name: 'Ruth', family_name: 'Maya', emergency_number: '911', timezone: 'America/Los_Angeles', call_time: '17:30',
    meds: [{ name: 'lisinopril', dose: '10 mg', approved: true }],
  },
  'runtime.json': { status_key: KEY },
});
Object.assign(process.env, { OLLAMA_API_KEY: 'test', OLLAMA_LOCAL_URL: '' });

const net = stubFetch();
const { draftMedicine, draftFromPhoto, approveMedicine, removeMedicine, whenFromDirections, watchList } = await import('../src/meds.js');
const { checkFoods } = await import('../src/rules.js');
const { buildReport, weekOf } = await import('../src/report.js');
const { profile } = await import('../src/lib/store.js');
const { server } = await import('../src/server.js');

let base;
before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); net.restore(); rmSync(dataDir, { recursive: true, force: true }); });

// "Zocor 20 mg" → RxNorm → simvastatin, as RxNav really answers.
beforeEach(() => {
  net.reset();
  net.on('rxnav.nlm.nih.gov/REST/approximateTerm.json', { approximateGroup: { candidate: [{ rxcui: '563654' }] } });
  net.on('rxnav.nlm.nih.gov/REST/rxcui/563654/related.json', { relatedGroup: { conceptGroup: [{ tty: 'IN', conceptProperties: [{ rxcui: '36567', name: 'simvastatin' }] }] } });
});

const med = (name) => profile().meds.find((m) => m.name === name);
const post = (path, body, type = 'application/x-www-form-urlencoded') =>
  fetch(`${base}${path}`, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': type }, body });

test('directions become a time of day', () => {
  assert.equal(whenFromDirections('Take 1 tablet at bedtime'), 'bedtime');
  assert.equal(whenFromDirections('Take as needed'), '');
});

test('a typed brand name becomes a draft, used on calls only once approved', async () => {
  const m = await draftMedicine({ name: 'Zocor', dose: '20 mg', when: 'evening' });
  assert.deepEqual([m.name, m.rxcui, m.approved, m.typed_as], ['simvastatin', '36567', false, 'Zocor']);
  assert.equal(checkFoods('half a grapefruit', profile().meds).length, 0, 'a draft is never used on a call');
  approveMedicine('simvastatin');
  assert.equal(checkFoods('half a grapefruit', profile().meds)[0].drug, 'simvastatin');
  assert.deepEqual(watchList('glipizide').map((w) => w.listens_for), ['eating very little']);
  removeMedicine('simvastatin');
  assert.equal(med('simvastatin'), undefined);
  assert.equal(med('lisinopril').approved, true, 'other medicines are untouched');
});

test('a bottle photo is read by Ollama, then drafted the same way', async () => {
  const bottle = { is_medicine_label: true, legible: true, drug_name: 'Zocor', strength: '20 mg', directions: 'Take 1 tablet by mouth every evening' };
  net.on('ollama.com/api/chat', { message: { content: JSON.stringify(bottle) } });
  const m = await draftFromPhoto(Buffer.from('fake-jpeg'));
  assert.deepEqual([m.name, m.dose, m.when, m.source, m.approved], ['simvastatin', '20 mg', 'evening', 'photo', false]);
  assert.equal(net.to('ollama')[0].body.messages.at(-1).images[0], Buffer.from('fake-jpeg').toString('base64'));

  net.on('ollama.com/api/chat', { message: { content: JSON.stringify({ ...bottle, legible: false }) } });
  await assert.rejects(draftFromPhoto(Buffer.from('blurry')), /Couldn't read a medicine label/);
  removeMedicine('simvastatin');
});

test('the family page adds, approves and removes medicines', async () => {
  assert.equal((await post('/meds', 'action=add&name=Zocor')).status, 401, 'needs the private key');

  let res = await post(`/meds?k=${KEY}`, 'action=add&name=Zocor&dose=20+mg&when=evening');
  assert.equal(res.status, 303);
  assert.match(decodeURIComponent(res.headers.get('location')), /simvastatin is waiting for your OK/);
  let page = await (await fetch(`${base}/?k=${KEY}`)).text();
  assert.match(page, /Needs your OK/);
  assert.match(page, /entered as “Zocor”/);
  assert.match(page, /<span class="chip">grapefruit, grapefruit juice<\/span>/, 'shows what her label says to watch for');
  assert.match(page, /What her label says/);
  assert.match(page, /value="approve">Approve/);

  res = await post(`/meds?k=${KEY}`, 'action=approve&name=simvastatin');
  assert.equal(res.status, 303);
  assert.equal(med('simvastatin').approved, true);
  page = await (await fetch(`${base}/?k=${KEY}`)).text();
  assert.doesNotMatch(page, /Needs your OK/);

  await post(`/meds?k=${KEY}`, 'action=remove&name=simvastatin');
  assert.equal(med('simvastatin'), undefined);
});

test('settings: the family enters the phone numbers, call time and her area', async () => {
  const save = (body) => post(`/settings?k=${KEY}`, body);
  assert.equal((await post('/settings', 'phone=%2B15550001234&call_time=17%3A30')).status, 401, 'needs the private key');

  let res = await save('phone=%2B1+(555)+000-1234&family_phone=%2B919876543210&call_time=18%3A15&home_area=Oakland%2C+CA');
  assert.equal(res.status, 303);
  assert.match(decodeURIComponent(res.headers.get('location')), /Settings saved\.#settings$/);
  const p = profile();
  assert.deepEqual([p.phone, p.family_phone, p.call_time, p.home_area], ['+15550001234', '+919876543210', '18:15', 'Oakland, CA']);
  assert.equal(p.meds.length, 1, 'the rest of the profile is untouched');

  res = await save('phone=5550001234&call_time=18%3A15');
  assert.match(decodeURIComponent(res.headers.get('location')), /should start with \+ and the country code/);
  assert.equal(profile().phone, '+15550001234', 'a bad number is not saved');

  const page = await (await fetch(`${base}/?k=${KEY}`)).text();
  assert.match(page, /value="\+919876543210"/);
  assert.match(page, /6:15 pm/);
});

test('a photo that cannot be read gets a plain answer', async () => {
  net.on('ollama.com/api/chat', () => new Response('{"error":"Add usage credits"}', { status: 402 }));
  const res = await post(`/meds/photo?k=${KEY}`, JSON.stringify({ image: 'aGVsbG8=' }), 'application/json');
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /Type the name instead/);
});

test('the weekly report shows each day, the label quotes and the pharmacist questions', () => {
  const calls = [
    {
      outcome: 'completed', started_at: '2026-11-24T01:40:00Z', // Mon 17:40 in LA
      facts: { meals_eaten: 1, fluids_cups: 3, meds_taken: 'all', appetite: 'poor', mood: 'okay', concerns: 'Her knee hurts.' },
      findings: [{ rule_id: 'simvastatin-grapefruit', drug: 'simvastatin', trigger: 'grapefruit', label_quote: 'Avoid grapefruit juice.', label_url: 'https://dailymed.example', pharmacist_question: 'Is grapefruit safe with simvastatin?' }],
      decision: { level: 'alert', by: 'FDA label rule', reasons: ['simvastatin: grapefruit (FDA label)'] },
    },
    { outcome: 'missed', placed_at: '2026-11-25T01:30:00Z' },
  ];
  const md = buildReport('2026-11-28', { calls, p: profile() });
  assert.deepEqual(weekOf('2026-11-28')[0], '2026-11-23');
  assert.match(md, /week of Mon, Nov 23/);
  assert.match(md, /1 of 2 calls answered/);
  assert.match(md, /\| Mon, Nov 23 \| 1 \| ~3 cups \| all \| poor \| okay \| Family told that night \|/);
  assert.match(md, /\| Tue, Nov 24 \| no answer \|/);
  assert.match(md, /“Avoid grapefruit juice\.” \[FDA label\]\(https:\/\/dailymed\.example\)/);
  assert.match(md, /1\. Is grapefruit safe with simvastatin\?/);
  assert.match(md, /Her knee hurts/);
  assert.match(md, /not medical advice/);
});
