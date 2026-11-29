// Place a Supper Call now.
//
//   node scripts/call.mjs --to +91XXXXXXXXXX            call and wait for the result
//   node scripts/call.mjs --to +91XXXXXXXXXX --no-wait  just place the call
//
// Waiting polls the conversation until ElevenLabs finishes its analysis, so a
// result is recorded even if the post-call webhook can't reach this machine.
// When the webhook does arrive, the server processes the call and this script
// just prints what it decided.
import { connectorMode } from '../src/lib/connectors.js';
import { runtime, profile, readJson } from '../src/lib/store.js';
import { placeCall } from '../src/calls.js';
import { refreshCall } from '../src/pipeline.js';
import { api } from '../src/lib/connectors.js';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean)
  .map((p) => { const [k, ...v] = p.trim().split(/\s+/); return [k, v.join(' ') || true]; }));
const die = (msg) => { console.error(`✗ ${msg}`); process.exit(1); };

const to = String(args.to || profile().phone || '').replace(/[^\d+]/g, '');
if (!/^\+\d{8,15}$/.test(to)) die('Pass --to in international format, e.g. +919812345678');

console.log(`• ElevenLabs via ${connectorMode('elevenlabs')}; calling ${to.slice(0, -4)}•••• from ${runtime.get().from_number}`);
const id = await placeCall(to, { reason: 'manual' }).catch((err) => die(err.message));
console.log(`• ringing… conversation ${id}`);
if (args['no-wait']) process.exit(0);

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
let last = '';
let doneAt = 0;
for (let i = 0; i < 160; i++) { // up to ~13 minutes
  await sleep(5000);
  const saved = readJson(`calls/${id}.json`);
  if (saved?.processed_at) { print(saved); process.exit(0); }
  const c = await api('elevenlabs', `/v1/convai/conversations/${id}`);
  if (c.status !== last) { console.log(`  status: ${c.status}`); last = c.status; }
  if (c.status === 'failed') die(`Call failed: ${JSON.stringify(c.metadata?.termination_reason || c.metadata?.error || '')}`);
  // Give the webhook 30 s to arrive and be processed by the server first.
  if (c.status === 'done' && (doneAt ||= Date.now()) && Date.now() - doneAt > 30_000) {
    print(await refreshCall(id));
    process.exit(0);
  }
}
die('Timed out waiting for the call to finish.');

function print(call) {
  console.log(`\n✓ ${call.duration_secs ?? '?'}s call (${call.outcome}, recorded via ${call.verified ? 'signed webhook' : call.via || 'poll'}). ${call.summary || ''}`);
  console.log('  facts:', JSON.stringify(call.facts));
  for (const f of call.findings || []) console.log(`  ${f.severity.toUpperCase()} ${f.drug} (${f.trigger}): "${f.label_quote}"`);
  if (!call.findings?.length) console.log('  no label warnings triggered');
  if (call.decision) console.log(`  decision: ${call.decision.level} by ${call.decision.by}: ${call.decision.reasons.join('; ')}`);
  if (call.push) console.log(`  push: ${call.push.sent ? 'sent' : `not sent (${call.push.reason})`}`);
  if (call.alert) console.log(`  family: ${call.alert.sent ? `phoned (${call.alert.conversation_id})` : `not phoned (${call.alert.reason})`}`);
  if (call.steps) console.log('  steps:', JSON.stringify(call.steps));
}
