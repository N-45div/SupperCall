// The public demo page: no key, no calls, made-up Ruth, the real rules and Jev.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tempDataDir, stubFetch } from './helpers.mjs';

const dataDir = tempDataDir({
  'profile.json': {
    elder_name: 'Ruth', family_name: 'Maya', emergency_number: '911', timezone: 'America/Los_Angeles', call_time: '17:30',
    phone: '+15550001111', family_phone: '+15550009999', pushover_user: 'u-family', meds: [{ name: 'simvastatin', approved: true }],
  },
  'runtime.json': { status_key: 'family-key', public_url: 'https://supper.example', phone_number_id: 'pn_x', family_agent_id: 'agent_family' },
});
Object.assign(process.env, { OLLAMA_API_KEY: 'test', TYPESAFE_API_KEY: 'test', ELEVENLABS_API_KEY: 'test', PUSHOVER_APP_TOKEN: 'app-token', APIFY_TOKEN: 'test', OLLAMA_LOCAL_URL: '' });

const net = stubFetch();
const { demoCheck, jevAllowed, demoFile, DEMO_DRUGS } = await import('../src/demo.js');
const { server } = await import('../src/server.js');
let base;
before(async () => { await new Promise((r) => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); net.restore(); rmSync(dataDir, { recursive: true, force: true }); });

const jevSays = (tonight) => async () => ({ answers: { tell_family_tonight: { noul: tonight }, follow_up: { score: tonight > 0.5 ? 2 : 0, confidence: 0.9 } } });

test('grapefruit with simvastatin: the label rule alerts Maya and quotes the FDA label', async () => {
  const r = await demoCheck({ text: 'I had half a grapefruit for lunch.', meds: ['simvastatin'] }, { ip: 'a', jev: jevSays(0.1) });
  assert.equal(r.level, 'alert');
  assert.equal(r.by, 'FDA label rule');
  assert.equal(r.matches[0].drug, 'simvastatin');
  assert.match(r.matches[0].quote, /grapefruit/i);
  assert.match(r.maya, /reads the label/);
});

test('the same food without that medicine is an ordinary day', async () => {
  const r = await demoCheck({ text: 'I had half a grapefruit for lunch.', meds: ['lisinopril'] }, { ip: 'b', jev: jevSays(0.1) });
  assert.equal(r.level, 'weekly');
  assert.equal(r.matches.length, 0);
});

test('soft signs are TypeSafe\'s call, and the message does not mention a label', async () => {
  const r = await demoCheck({ text: "Just toast. I haven't talked to anyone since Sunday.", meds: ['simvastatin'] }, { ip: 'c', jev: jevSays(0.9) });
  assert.equal(r.level, 'alert');
  assert.equal(r.by, 'TypeSafe Jev');
  assert.doesNotMatch(r.maya, /label/);
});

test('a red flag is decided by the rule at once, without asking TypeSafe', async () => {
  let asked = false;
  const r = await demoCheck({ text: 'My chest has been hurting since lunch.', meds: [] }, { ip: 'd', jev: async () => { asked = true; return { answers: {} }; } });
  assert.equal(r.level, 'emergency');
  assert.equal(asked, false);
});

test('when TypeSafe fails, the label rules decide alone and say so', async () => {
  const r = await demoCheck({ text: 'Some spinach.', meds: ['warfarin'] }, { ip: 'e', jev: async () => { throw new Error('down'); } });
  assert.equal(r.level, 'weekly');
  assert.match(r.by, /label rules alone/);
  assert.match(r.jevNote, /TypeSafe/);
});

test('unknown medicines are ignored and the drinking rule is not offered', async () => {
  assert.ok(!DEMO_DRUGS.includes('metformin'));
  assert.ok(!DEMO_DRUGS.includes('phenelzine'));
  const r = await demoCheck({ text: 'grapefruit', meds: ['not-a-drug', 'simvastatin'] }, { ip: 'f', jev: jevSays(0.1) });
  assert.deepEqual(r.matches.map((m) => m.drug), ['simvastatin']);
});

test('TypeSafe budget: 12 an hour per visitor', () => {
  const now = Date.UTC(2026, 10, 30, 3);
  for (let i = 0; i < 12; i++) assert.equal(jevAllowed('same-ip', now), true);
  assert.equal(jevAllowed('same-ip', now), false);
  assert.equal(jevAllowed('same-ip', now + 3_600_000), true);
});

test('only the listed demo files are served', () => {
  assert.ok(demoFile('/demo/ruth-call.mp3'));
  assert.equal(demoFile('/demo/../data/profile.json'), null);
  assert.equal(demoFile('/demo/runtime.json'), null);
});

test('GET /demo needs no key and never shows her phone numbers', async () => {
  net.on('api.sprites.dev', { error: 'not in a sprite' });
  const r = await fetch(`${base}/demo`);
  assert.equal(r.status, 200);
  const html = await r.text();
  assert.match(html, /Be Ruth for a minute/);
  assert.doesNotMatch(html, /\+1555000/);
  assert.doesNotMatch(html, /family-key/);
});

test('POST /demo/check answers JSON and places no call', async () => {
  net.reset();
  net.on('typesafe', { model: 'jev-latest', answers: { tell_family_tonight: { noul: 0.2 }, follow_up: { score: 0, confidence: 0.9 } } });
  const r = await fetch(`${base}/demo/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'NoSalt on my potatoes', meds: ['lisinopril'] }) });
  const j = await r.json();
  assert.equal(j.level, 'alert');
  assert.equal(j.matches[0].drug, 'lisinopril');
  assert.equal(net.to('elevenlabs').length, 0);
  assert.equal(net.to('pushover').length, 0);
});

test('the film supports byte ranges for phones', async () => {
  const r = await fetch(`${base}/demo/film.mp4`, { headers: { Range: 'bytes=0-99' } });
  assert.equal(r.status, 206);
  assert.equal((await r.arrayBuffer()).byteLength, 100);
});

test("the demo page's own script parses (an apostrophe once broke it)", async () => {
  net.on('api.sprites.dev', { error: 'not in a sprite' });
  const html = await (await fetch(`${base}/demo`)).text();
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.doesNotThrow(() => new Function(script)); // compiles only, never runs
  assert.match(html, /Ask her memory/);
});

test('GET /demo/week reads only the made-up demo week', async () => {
  const { demoWeek } = await import('../src/demo.js');
  let asked;
  const out = await demoWeek({ week: async (o) => { asked = o; return [{ date: '2026-11-29', weekday: 'Sun', meals: 1, appetite: 'poor' }]; } });
  assert.equal(asked.ns, 'demo-ruth');
  assert.equal(asked.now.toISOString(), '2026-11-30T06:00:00.000Z');
  assert.match(out.note, /Ruth's week so far/);
});

test('the demo checks the Ollama connector live: Ollama Cloud and the backup models', async () => {
  net.on('api.sprites.dev', { error: 'not in a sprite' });
  net.on('ollama.com/api/tags', { models: [{ name: 'gpt-oss:120b' }, { name: 'gemma4:31b' }, { name: 'glm-5.3' }] });
  const html = await (await fetch(`${base}/demo`)).text();
  assert.match(html, /Ollama connector: <b>reaches Ollama Cloud<\/b>, 3 models/);
  assert.match(html, /backups gpt-oss:120b and gemma4:31b/);
});
