// Place a Supper Call now.
//
//   node scripts/call.mjs --to +91XXXXXXXXXX            call and wait for the result
//   node scripts/call.mjs --to +91XXXXXXXXXX --no-wait  just place the call
//
// Waiting polls the conversation until ElevenLabs finishes its analysis, so a
// result is recorded even if the post-call webhook can't reach this machine.
import { api, connectorMode } from '../src/lib/connectors.js';
import { runtime, profile, saveCall, readJson } from '../src/lib/store.js';
import { dynamicVariables } from '../src/agent.js';
import { recordFinishedCall } from '../src/calls.js';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean)
  .map((p) => { const [k, ...v] = p.trim().split(/\s+/); return [k, v.join(' ') || true]; }));
const die = (msg) => { console.error(`✗ ${msg}`); process.exit(1); };

const rt = runtime.get();
if (!rt.agent_id || !rt.phone_number_id) die('Run scripts/setup-agent.mjs first.');
const to = String(args.to || profile().phone || '').replace(/[^\d+]/g, '');
if (!/^\+\d{8,15}$/.test(to)) die('Pass --to in international format, e.g. +919812345678');

const vars = dynamicVariables(profile());
console.log(`• ElevenLabs via ${connectorMode('elevenlabs')}; calling ${to.slice(0, -4)}•••• from ${rt.from_number}`);
const r = await api('elevenlabs', '/v1/convai/twilio/outbound-call', {
  method: 'POST',
  body: {
    agent_id: rt.agent_id,
    agent_phone_number_id: rt.phone_number_id,
    to_number: to,
    conversation_initiation_client_data: { dynamic_variables: vars },
  },
});
if (!r?.success) die(`Call not placed: ${r?.message || JSON.stringify(r)}`);
saveCall(r.conversation_id, { status: 'initiated', placed_at: new Date().toISOString() });
console.log(`• ringing… conversation ${r.conversation_id}`);
if (args['no-wait']) process.exit(0);

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
let last = '';
for (let i = 0; i < 150; i++) { // up to ~12 minutes
  await sleep(5000);
  const c = await api('elevenlabs', `/v1/convai/conversations/${r.conversation_id}`);
  if (c.status !== last) { console.log(`  status: ${c.status}`); last = c.status; }
  if (c.status === 'failed') die(`Call failed: ${JSON.stringify(c.metadata?.error || c.metadata?.termination_reason || '')}`);
  if (c.status === 'done') {
    const existing = readJson(`calls/${r.conversation_id}.json`);
    const call = existing?.summary ? existing : recordFinishedCall(c, { via: 'poll' });
    console.log(`\n✓ ${call.duration_secs ?? '?'}s call. ${call.summary}`);
    console.log('  facts:', JSON.stringify(call.facts));
    for (const f of call.findings) console.log(`  ${f.severity.toUpperCase()} ${f.drug} (${f.trigger}): "${f.label_quote}"`);
    if (!call.findings.length) console.log('  no label warnings triggered');
    process.exit(0);
  }
}
die('Timed out waiting for the call to finish.');
