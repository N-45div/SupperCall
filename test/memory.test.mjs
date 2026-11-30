// Memory across calls (Pinecone): notes saved after a call, follow-ups handed
// to the agent before the next one, and the recall tool during a call.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tempDataDir, stubFetch } from './helpers.mjs';

const dataDir = tempDataDir({
  'profile.json': {
    elder_name: 'Ruth', family_name: 'Maya', emergency_number: '911', timezone: 'America/Los_Angeles', call_time: '17:30',
    phone: '+15550001234', meds: [{ name: 'simvastatin', dose: '20 mg', approved: true }],
  },
  'runtime.json': { agent_id: 'agent_ruth', tool_token: 'tt', phone_number_id: 'pn_x', memory_index: 'supper-call-memory' },
});
Object.assign(process.env, { PINECONE_API_KEY: 'test', ELEVENLABS_API_KEY: 'test', OLLAMA_LOCAL_URL: '' });

const net = stubFetch();
const { notesFromCall, saveNotes, followUps, spokenDate, dayOf } = await import('../src/memory.js');
const { placeCall } = await import('../src/calls.js');
const { readJson } = await import('../src/lib/store.js');
const { server } = await import('../src/server.js');

let base;
before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); net.restore(); rmSync(dataDir, { recursive: true, force: true }); });

// Her local dates, relative to today, so the tests don't age.
const tz = 'America/Los_Angeles';
const daysAgo = (n) => dayOf(new Date(Date.now() - n * 864e5).toISOString(), tz);
const hit = (id, score, text, date, kind = 'concern', source = id.split('-')[0]) => ({ _id: id, _score: score, fields: { text, date, kind, source, day: Number(date.replace(/-/g, '')) } });
const HOST = 'supper-call-memory-x.svc.pinecone.test';

beforeEach(() => {
  net.reset();
  net.on('api.pinecone.io/indexes/supper-call-memory', { host: HOST, status: { ready: true }, embed: { model: 'llama-text-embed-v2' } });
  net.on(`${HOST}/records/namespaces/elder/upsert`, () => new Response(null, { status: 201 }));
  net.on(`${HOST}/records/namespaces/elder/search`, { result: { hits: [
    hit('convA-concern', 0.43, 'Ruth said: my knee hurt after gardening, so I skipped my walk.', daysAgo(5)),
    hit('convB-summary', 0.18, 'Ruth said the soup tasted metallic.', daysAgo(7), 'summary'),
    hit('convNOW-concern', 0.6, 'Ruth said: my knee is sore today.', daysAgo(0)),
  ] } });
  net.on('/v1/convai/twilio/outbound-call', { success: true, conversation_id: 'conv_next' });
});

const tool = (body, token = 'tt') => fetch(`${base}/tools/recall`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Tool-Token': token }, body: JSON.stringify(body) });

test('a call becomes a few short notes about her day, never medicine facts', () => {
  const call = {
    conversation_id: 'conv1', started_at: '2026-11-25T01:40:00Z', summary: 'Ruth had toast and soup and talked about her garden.',
    facts: { meals_eaten: 2, foods_mentioned: 'toast, soup', appetite: 'fair', mood: 'okay', meds_taken: 'all', concerns: 'My knee hurts after gardening.' },
    findings: [{ drug: 'simvastatin', label_quote: 'Avoid grapefruit juice.' }],
  };
  const notes = notesFromCall(call);
  assert.deepEqual(notes.map((n) => n.id), ['conv1-summary', 'conv1-concern', 'conv1-day']);
  assert.equal(notes[1].text, 'Ruth said: My knee hurts after gardening.');
  assert.equal(notes[2].text, 'Ruth ate 2 meals (toast, soup). Appetite fair. Mood okay.');
  assert.doesNotMatch(JSON.stringify(notes), /simvastatin|grapefruit|meds/i);
});

test('notes are saved to Pinecone with her local date', async () => {
  const step = await saveNotes(notesFromCall({ conversation_id: 'conv1', started_at: '2026-11-25T01:40:00Z', facts: { concerns: 'My knee hurts.' } }));
  assert.deepEqual(step, { by: 'pinecone', note: '1 note saved' });
  const [up] = net.calls.filter((c) => c.path.endsWith('/upsert'));
  assert.equal(up.host, HOST, 'records go to the index host');
  const rec = typeof up.body === 'string' ? JSON.parse(up.body) : up.body; // one NDJSON line is also JSON
  assert.deepEqual([rec._id, rec.date, rec.day, rec.kind], ['conv1-concern', '2026-11-24', 20261124, 'concern'], 'Nov 25 01:40 UTC is Nov 24 evening in Los Angeles');
});

test('the recall tool finds what she said before, by meaning', async () => {
  assert.equal((await tool({ topic: 'knee' }, 'wrong')).status, 401);
  const out = await (await tool({ topic: 'her leg is sore', conversation_id: 'convNOW' })).json();
  assert.deepEqual(out.memories.map((m) => m.said), ['Ruth said: my knee hurt after gardening, so I skipped my walk.'],
    'weak matches and this same call are left out');
  assert.match(out.memories[0].when, /\(5 days ago\)$/);
  const search = net.calls.find((c) => c.path.endsWith('/search'));
  assert.equal(search.body.query.inputs.text, 'her leg is sore');
  assert.equal(readJson('calls/convNOW.json').recalled[0].topic, 'her leg is sore', 'shown on the family page');

  const soup = await (await tool({ topic: 'the soup' })).json();
  assert.ok(soup.memories.some((m) => m.said === 'Ruth said the soup tasted metallic.'), 'a note that says the word counts, even with a low score');

  net.on(`${HOST}/records/namespaces/elder/search`, { result: { hits: [] } });
  assert.match((await (await tool({ topic: 'her cat' })).json()).message, /Nothing about that/);
  net.on(`${HOST}/records/namespaces/elder/search`, () => new Response('{"error":"down"}', { status: 500 }));
  const down = await tool({ topic: 'knee' });
  assert.equal(down.status, 200, 'a memory outage never breaks the call');
  assert.match((await down.json()).message, /isn't available/);
});

test('the next call starts with recent things worth a follow-up', async () => {
  await placeCall('+15550001234');
  const sent = net.calls.find((c) => c.path.endsWith('/twilio/outbound-call')).body.conversation_initiation_client_data.dynamic_variables;
  assert.match(sent.memories, /^earlier today .*: Ruth said: my knee is sore today\. \| .*\(5 days ago\): Ruth said: my knee hurt after gardening/);
  const search = net.calls.find((c) => c.path.endsWith('/search'));
  assert.ok(search.body.query.filter.day.$gte >= Number(daysAgo(15).replace(/-/g, '')), 'only the last two weeks');
});

test('without Pinecone, calls go on with no memory', async () => {
  process.env.PINECONE_API_KEY = '';
  try {
    assert.equal(await followUps(), 'none');
    assert.deepEqual(await saveNotes([{ id: 'x', kind: 'concern', text: 't', at: new Date().toISOString() }]), { by: 'none', note: 'Pinecone not connected' });
    assert.match((await (await tool({ topic: 'knee' })).json()).message, /Nothing about that/);
  } finally { process.env.PINECONE_API_KEY = 'test'; }
  assert.equal(net.to('pinecone').length, 0);
});

test('dates are said the way a person would', () => {
  assert.equal(spokenDate('2026-11-24', '2026-11-29'), 'Tuesday, November 24 (5 days ago)');
  assert.equal(spokenDate('2026-11-28', '2026-11-29'), 'yesterday (Saturday, November 28)');
});

test('the public demo recalls only its own made-up notes, never hers', async () => {
  net.on(`${HOST}/records/namespaces/demo-ruth/search`, { result: { hits: [
    hit('demo-24-concern-1', 0.47, 'Ruth said: her knee hurt after kneeling in the garden all morning.', daysAgo(6), 'concern', 'demo-call-24'),
    hit('demo-25-summary-3', 0.12, 'Ruth planted garlic for the spring.', daysAgo(5), 'summary', 'demo-call-25'),
  ] } });
  const r = await fetch(`${base}/demo/recall`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: 'My leg is sore' }) });
  const out = await r.json();
  assert.equal(r.status, 200, 'no key needed');
  assert.deepEqual(out.memories.map((m) => m.said), ['Ruth said: her knee hurt after kneeling in the garden all morning.']);
  assert.equal(out.memories[0].score, 0.47);
  const searches = net.calls.filter((c) => c.path.endsWith('/search'));
  assert.ok(searches.length && searches.every((c) => c.path.includes('/namespaces/demo-ruth/')), 'only the demo namespace');
});

test('the demo passes what was typed to the search as typed', async () => {
  const { demoRecall } = await import('../src/demo.js');
  let asked;
  await demoRecall('  Her   grandson\'s school  ', { search: async (t) => { asked = t; return []; } });
  assert.equal(asked, "Her grandson's school");
});
