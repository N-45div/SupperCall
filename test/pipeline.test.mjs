// Post-call pipeline (Ollama → rules → TypeSafe → family call) and the tick.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { tempDataDir, stubFetch } from './helpers.mjs';

const dataDir = tempDataDir({
  'profile.json': {
    elder_name: 'Ruth', family_name: 'Maya', emergency_number: '911', timezone: 'America/Los_Angeles', call_time: '17:30',
    phone: '+15550001234', family_phone: '+15550009999',
    meds: [{ name: 'simvastatin', dose: '20 mg', approved: true }, { name: 'glipizide', dose: '5 mg', approved: true }],
  },
  'runtime.json': { agent_id: 'agent_x', family_agent_id: 'agent_family', phone_number_id: 'pn_x', public_url: 'https://supper.example', status_key: 'sk' },
});
// Direct mode with fake keys; the stub answers instead of the real APIs.
// No Ollama on this machine unless a test says so.
Object.assign(process.env, { OLLAMA_API_KEY: 'test', TYPESAFE_API_KEY: 'test', ELEVENLABS_API_KEY: 'test', OLLAMA_LOCAL_URL: '' });

const net = stubFetch();
const { parseJsonReply } = await import('../src/ollama.js');
const { decide, QUESTIONS } = await import('../src/gate.js');
const { processCall } = await import('../src/pipeline.js');
const { tick, localNow } = await import('../src/schedule.js');
const { readJson, saveCall, writeJson } = await import('../src/lib/store.js');

after(() => { net.restore(); rmSync(dataDir, { recursive: true, force: true }); });

// Calls placed to the family (the family line agent), not to her.
const familyCalls = () => net.calls.filter((c) => c.path.endsWith('/twilio/outbound-call') && c.body.agent_id === 'agent_family');
const spoken = (c) => c.body.conversation_initiation_client_data.dynamic_variables;

const OLLAMA_REPLY = 'Here is the JSON:\n```json\n' + JSON.stringify({
  meals: [{ meal: 'lunch', foods: ['half a grapefruit', 'toast'] }],
  drinks: ['tea', 'water'], fluids_cups: 3, meals_eaten: 1, meds_taken: 'all', meds_missed: [],
  appetite: 'poor', mood: 'okay', concerns: '', red_flag: false,
}) + '\n```';
const jev = (tonight, score = 1, confidence = 0.8) => ({
  model: 'jev-1.14.0',
  answers: {
    tell_family_tonight: { type: 'noul', noul: tonight },
    sounded_unwell: { type: 'noul', noul: 0.1 },
    low_intake: { type: 'noul', noul: 0.8 },
    medicine_trouble: { type: 'noul', noul: 0.05 },
    lonely: { type: 'noul', noul: 0.2 },
    follow_up: { type: 'score', score, confidence },
  },
});
const conversation = (id, extra = {}) => ({
  conversation_id: id,
  status: 'done',
  transcript: [
    { role: 'agent', message: 'What did you have for lunch, Ruth?', time_in_call_secs: 5 },
    { role: 'user', message: 'Half a grapefruit and toast. Not much appetite.', time_in_call_secs: 9 },
  ],
  metadata: { start_time_unix_secs: 1764300000, call_duration_secs: 142 },
  analysis: {
    transcript_summary: 'Ruth ate one small meal.',
    data_collection_results: { meals_eaten: { value: 1 }, foods_mentioned: { value: 'toast' }, fluids_cups: { value: 5 } },
  },
  ...extra,
});

beforeEach(() => {
  net.reset();
  net.on('ollama.com/api/chat', { message: { role: 'assistant', content: OLLAMA_REPLY } });
  net.on('api.typesafe.ai/v1/systemone', jev(0.9, 1.8));
  net.on('/v1/convai/twilio/outbound-call', { success: true, conversation_id: 'conv_family' });
});

test('model replies with fences and chatter still parse', () => {
  assert.deepEqual(parseJsonReply('Sure! ```json\n{"a": {"b": "}"}}\n``` done'), { a: { b: '}' } });
  assert.equal(parseJsonReply('no json here'), null);
});

test('the gate: hard rules win, Jev decides the soft cases', () => {
  const alert = { drug: 'simvastatin', trigger: 'grapefruit', severity: 'alert' };
  assert.equal(decide({ redFlag: true }).level, 'emergency');
  assert.equal(decide({ findings: [alert], jev: jev(0.1, 0) }).level, 'alert', 'a label alert is never downgraded');
  assert.equal(decide({ jev: jev(0.9, 1.8) }).by, 'TypeSafe Jev');
  assert.equal(decide({ jev: jev(0.9, 1.8) }).level, 'alert');
  assert.equal(decide({ jev: jev(0.5, 1) }).level, 'review');
  assert.equal(decide({ jev: jev(0.1, 0.2, 0.3) }).level, 'review', 'low confidence → a human reads it');
  assert.equal(decide({ jev: jev(0.1, 0.2) }).level, 'weekly');
  assert.equal(decide({ facts: { appetite: 'poor' } }).level, 'review', 'no Jev: soft signals get a human read');
  assert.equal(decide({}).level, 'weekly');
});

// Shapes from TypeSafe's OpenAPI schema (a string criteria on a yes/no
// question is rejected with HTTP 422).
test('Jev questions match the TypeSafe schema', () => {
  for (const [id, q] of Object.entries(QUESTIONS)) {
    assert.ok(typeof q.instructions === 'string' && q.instructions, `${id} needs instructions`);
    if (q.type === 'noul' && q.criteria !== undefined) {
      assert.deepEqual(Object.keys(q.criteria).sort(), ['false', 'true'], `${id}: noul criteria is {true, false}`);
    }
    if (q.type === 'score') assert.ok(Array.isArray(q.criteria) && q.criteria.length <= 10, `${id}: score criteria is a list`);
    if (q.type === 'choice') assert.ok(q.criteria && !Array.isArray(q.criteria) && typeof q.criteria === 'object', `${id}: choice criteria is a map`);
  }
});

test('a call goes through Ollama, the label rules, Jev and one family call', async () => {
  const call = await processCall(conversation('conv_p1'));
  assert.equal(call.outcome, 'completed');
  assert.equal(call.steps.extract.by, 'ollama');
  assert.equal(call.steps.gate.by, 'typesafe');
  assert.equal(call.facts.fluids_cups, 3, 'Ollama fills in what it heard');
  assert.match(call.facts.foods_mentioned, /grapefruit/, 'foods from both sources are checked');
  assert.deepEqual(call.findings.map((f) => f.rule_id).sort(), ['glipizide-low-intake', 'simvastatin-grapefruit']);
  assert.equal(call.decision.level, 'alert');
  assert.equal(call.decision.by, 'FDA label rule');
  assert.equal(call.alert.sent, true);
  assert.equal(call.alert.conversation_id, 'conv_family');
  assert.equal(call.steps.notify.by, 'family call');

  const [f] = familyCalls();
  assert.equal(f.body.to_number, '+15550009999');
  assert.equal(f.body.agent_phone_number_id, 'pn_x');
  assert.match(spoken(f).message, /^Hi Maya, it's Supper Call/);
  assert.match(spoken(f).message, /Ruth mentioned grapefruit, and her simvastatin label has a warning about it/);
  assert.match(spoken(f).call_notes, /grapefruit juice/, 'the family line can quote her own label');
  assert.match(spoken(f).call_notes, /Question for her pharmacist/);

  const typesafe = net.to('typesafe')[0].body;
  assert.ok(typesafe.questions.tell_family_tonight && typesafe.questions.follow_up);
  assert.match(typesafe.state, /simvastatin \(grapefruit/);

  await processCall(conversation('conv_p1'));
  assert.equal(familyCalls().length, 1, 'a re-delivered webhook does not call the family twice');
});

test('the model on the Sprite is used first, and nothing goes to the cloud', async () => {
  process.env.OLLAMA_LOCAL_URL = 'http://ollama.sprite.test:11434';
  try {
    net.on('ollama.sprite.test:11434/api/tags', { models: [{ name: 'gemma4:e2b-it-qat' }] });
    net.on('ollama.sprite.test:11434/api/chat', { message: { role: 'assistant', content: OLLAMA_REPLY } });
    const call = await processCall(conversation('conv_local'));
    assert.equal(call.steps.extract.by, 'ollama');
    assert.equal(call.steps.extract.model, 'gemma4:e2b-it-qat on the Sprite');
    assert.equal(call.facts.fluids_cups, 3);
    const [chat] = net.to('ollama.sprite.test').filter((c) => c.path === '/api/chat');
    assert.equal(chat.body.model, 'gemma4:e2b-it-qat');
    assert.equal(net.to('ollama.com').length, 0, 'her transcript stays on the Sprite');
  } finally {
    process.env.OLLAMA_LOCAL_URL = '';
  }
});

test('bad model output falls back to the ElevenLabs fields', async () => {
  net.on('ollama.com/api/chat', { message: { content: 'I cannot help with that.' } });
  net.on('api.typesafe.ai/v1/systemone', jev(0.1, 0.1));
  const call = await processCall(conversation('conv_p2', {
    transcript: [{ role: 'user', message: 'I had soup and tea, feeling fine.' }],
    analysis: { data_collection_results: { meals_eaten: { value: 3 }, foods_mentioned: { value: 'soup, tea' }, fluids_cups: { value: 6 } } },
  }));
  assert.equal(net.to('ollama').length, 2, 'one retry');
  assert.equal(call.steps.extract.by, 'elevenlabs');
  assert.match(call.steps.extract.error, /unusable JSON/);
  assert.equal(call.decision.level, 'weekly');
  assert.equal(familyCalls().length, 0, 'an ordinary day does not ring anyone');
});

test('an unsure call is flagged on the family page, not phoned', async () => {
  net.on('api.typesafe.ai/v1/systemone', jev(0.5, 1));
  net.on('ollama.com/api/chat', { message: { content: 'nope' } });
  const call = await processCall(conversation('conv_p4', {
    transcript: [{ role: 'user', message: 'I had soup and tea. Nobody has visited in a while.' }],
    analysis: { data_collection_results: { meals_eaten: { value: 3 }, foods_mentioned: { value: 'soup, tea' }, fluids_cups: { value: 6 } } },
  }));
  assert.equal(call.decision.level, 'review');
  assert.equal(call.alert, null);
  assert.equal(call.steps.notify.note, 'flagged on the family page');
  assert.equal(familyCalls().length, 0);
});

test('nobody answered: the call is marked missed and nothing is sent', async () => {
  const call = await processCall(conversation('conv_p3', { transcript: [{ role: 'agent', message: 'Hello Ruth?' }], metadata: { call_duration_secs: 12 } }));
  assert.equal(call.outcome, 'missed');
  assert.equal(net.to('ollama').length + familyCalls().length, 0);
});

// 17:35 in Los Angeles on Sat Nov 28 2026 (PST, UTC−8).
const at = (hhmm) => new Date(`2026-11-29T${String(Number(hhmm.slice(0, 2)) + 8 - 24).padStart(2, '0')}:${hhmm.slice(3)}:00Z`);

test('local time comes from her timezone', () => {
  assert.deepEqual(localNow(at('17:35'), 'America/Los_Angeles'), { date: '2026-11-28', minutes: 17 * 60 + 35, weekday: 'Sat' });
});

test('the tick calls once, retries a missed call, then tells the family', async () => {
  writeJson('schedule.json', {});
  let n = 0;
  net.on('/v1/convai/twilio/outbound-call', (c) => ({ success: true, conversation_id: c.body.agent_id === 'agent_family' ? 'conv_family' : `conv_t${++n}` }));
  const minutesAfter = (m) => new Date(at('17:35').getTime() + m * 60_000);

  assert.equal((await tick(at('16:00'))).action, 'not time yet');
  assert.equal((await tick(at('17:35'))).action, 'placed the call');
  assert.equal(net.to('elevenlabs')[0].body.conversation_initiation_client_data.dynamic_variables.elder_name, 'Ruth');
  assert.equal((await tick(minutesAfter(5))).action, 'call in progress');

  saveCall('conv_t1', { outcome: 'missed', processed_at: 'x' });
  assert.equal((await tick(minutesAfter(10))).action, 'missed: waiting to retry');
  assert.equal((await tick(minutesAfter(21))).action, 'retried the call');
  saveCall('conv_t2', { outcome: 'missed', processed_at: 'x' });
  const told = await tick(minutesAfter(45));
  assert.equal(told.action, 'no answer twice: family told');
  assert.match(spoken(familyCalls()[0]).message, /I rang Ruth twice tonight and she didn't pick up/);
  assert.equal((await tick(minutesAfter(65))).action, 'no answer twice');
  assert.equal(familyCalls().length, 1);
  assert.equal(n, 2, 'never more than two calls a day');
});

test('a call whose webhook never came is picked up by the next tick', async () => {
  writeJson('schedule.json', { date: '2026-11-28', attempts: [{ conversation_id: 'conv_w1', at: at('17:35').toISOString() }] });
  saveCall('conv_w1', { status: 'initiated', outcome: 'pending' });
  net.on('/v1/convai/conversations/conv_w1', conversation('conv_w1'));
  const r = await tick(new Date(at('17:35').getTime() + 15 * 60_000));
  assert.equal(r.action, 'done for today');
  assert.equal(readJson('calls/conv_w1.json').via, 'poll');
});
