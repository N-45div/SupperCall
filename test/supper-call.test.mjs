// node --test test/
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Isolated data dir so tests never touch real call records.
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'supper-call-test-'));
process.env.DATA_DIR = dataDir;
process.env.OLLAMA_LOCAL_URL = ''; // never use an Ollama running on this machine
// No API is reachable from these tests: every outside request fails loudly,
// and each post-call step falls back the way it would in production.
const { stubFetch } = await import('./helpers.mjs');
const net = stubFetch();
const TOKEN = 'test-tool-token';
const SECRET = 'test-webhook-secret';
const STATUS_KEY = 'test-status-key';
writeFileSync(path.join(dataDir, 'runtime.json'), JSON.stringify({ tool_token: TOKEN, webhook_secret: SECRET, status_key: STATUS_KEY, agent_id: 'agent_ruth' }));

const { checkFoods, checkIntake } = await import('../src/rules.js');
const { server } = await import('../src/server.js');
const { readJson } = await import('../src/lib/store.js');

const meds = [
  { name: 'simvastatin', approved: true },
  { name: 'glipizide', approved: true },
  { name: 'warfarin', approved: false }, // not approved yet → must be ignored
];

let base;
before(async () => {
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); net.restore(); rmSync(dataDir, { recursive: true, force: true }); });

test('grapefruit triggers the simvastatin label quote', () => {
  const m = checkFoods('Half a grapefruit and some toast', meds);
  assert.equal(m.length, 1);
  assert.equal(m[0].drug, 'simvastatin');
  assert.match(m[0].label_quote, /grapefruit juice/);
  assert.match(m[0].label_url, /^https:\/\/dailymed\.nlm\.nih\.gov/);
});

test('unapproved meds and partial words never match', () => {
  assert.equal(checkFoods('a big spinach salad', meds).length, 0, 'warfarin is not approved yet');
  assert.equal(checkFoods('grapefruitless day', meds).length, 0);
});

test('barely eating triggers the glipizide intake rule', () => {
  const m = checkIntake({ meals_eaten: 1, appetite: 'poor', fluids_cups: 6 }, meds);
  assert.deepEqual(m.map((x) => x.drug), ['glipizide']);
  assert.match(m[0].label_quote, /caloric intake is deficient/);
});

test('check_foods tool requires the shared token', async () => {
  const res = await fetch(`${base}/tools/check-foods`, { method: 'POST', body: '{"foods":"grapefruit"}' });
  assert.equal(res.status, 401);
});

test('check_foods tool returns what the agent may say', async () => {
  const res = await fetch(`${base}/tools/check-foods`, {
    method: 'POST',
    headers: { 'X-Tool-Token': TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ foods: 'grapefruit juice', conversation_id: 'conv_tool' }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.matches[0].drug, 'simvastatin');
  assert.ok(body.matches[0].say);
});

function signed(payload, secret = SECRET) {
  const raw = JSON.stringify(payload);
  const t = Math.floor(Date.now() / 1000);
  const v0 = crypto.createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
  return { raw, header: `t=${t},v0=${v0}` };
}

const postCall = {
  type: 'post_call_transcription',
  event_timestamp: 1764300000,
  data: {
    conversation_id: 'conv_test_1',
    status: 'done',
    transcript: [
      { role: 'agent', message: 'What did you have for lunch, Ruth?', time_in_call_secs: 5 },
      { role: 'user', message: 'Half a grapefruit and toast. Not much appetite.', time_in_call_secs: 9 },
    ],
    metadata: { start_time_unix_secs: 1764300000, call_duration_secs: 142 },
    analysis: {
      transcript_summary: 'Ruth ate one small meal and had grapefruit.',
      data_collection_results: {
        meals_eaten: { data_collection_id: 'meals_eaten', value: 1 },
        foods_mentioned: { data_collection_id: 'foods_mentioned', value: 'grapefruit, toast' },
        fluids_cups: { data_collection_id: 'fluids_cups', value: 5 },
        appetite: { data_collection_id: 'appetite', value: 'poor' },
      },
    },
  },
};

test('webhook with a bad signature is rejected', async () => {
  const { raw } = signed(postCall);
  const { header } = signed(postCall, 'wrong-secret');
  const res = await fetch(`${base}/webhooks/elevenlabs`, { method: 'POST', headers: { 'ElevenLabs-Signature': header }, body: raw });
  assert.equal(res.status, 401);
});

test('signed post-call webhook is recorded with label findings', async () => {
  const { raw, header } = signed(postCall);
  const res = await fetch(`${base}/webhooks/elevenlabs`, { method: 'POST', headers: { 'ElevenLabs-Signature': header }, body: raw });
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 50)); // processing happens after the ack
  const call = readJson('calls/conv_test_1.json');
  assert.equal(call.facts.meals_eaten, 1);
  assert.equal(call.verified, true);
  assert.deepEqual(call.findings.map((f) => f.rule_id).sort(), ['glipizide-low-intake', 'simvastatin-grapefruit']);
  const page = await (await fetch(`${base}/?k=${STATUS_KEY}`)).text();
  assert.match(page, /caloric intake is deficient/);
});

test("the family line's own calls are not recorded as hers", async () => {
  const event = { ...postCall, data: { ...postCall.data, conversation_id: 'conv_family_line', agent_id: 'agent_family' } };
  const { raw, header } = signed(event);
  const res = await fetch(`${base}/webhooks/elevenlabs`, { method: 'POST', headers: { 'ElevenLabs-Signature': header }, body: raw });
  assert.equal(res.status, 200);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(readJson('calls/conv_family_line.json'), null);
});

test('status page is private without the key', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 401);
  assert.doesNotMatch(await res.text(), /grapefruit|caloric/);
});
