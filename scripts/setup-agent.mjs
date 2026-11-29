// Create or update the Supper Call voice agent, its two mid-call tools, the
// family line and the talking fridge that phone the family, and the post-call
// webhook. Safe to re-run: it updates what already exists.
//
//   node scripts/setup-agent.mjs --url https://<sprite-url>
//   options: --phone +1XXXXXXXXXX   which imported Twilio number to call from
//            --llm gemini-2.5-flash  --voice <voice_id>
//
// On a Sprite this goes through the ElevenLabs connector (no key on the
// machine). On a laptop it uses ELEVENLABS_API_KEY from .env.
import crypto from 'node:crypto';
import { api, connectorMode } from '../src/lib/connectors.js';
import { runtime } from '../src/lib/store.js';
import { agentConfig, familyAgentConfig, fridgeAgentConfig, tools } from '../src/agent.js';

const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean)
  .map((p) => { const [k, ...v] = p.trim().split(/\s+/); return [k, v.join(' ') || true]; }));
const die = (msg) => { console.error(`✗ ${msg}`); process.exit(1); };

const url = String(args.url || process.env.PUBLIC_URL || '').replace(/\/$/, '');
if (!/^https:\/\//.test(url)) die('Pass --url https://<public URL of this server> (the Sprite URL).');

const rt = runtime.get();
const toolToken = rt.tool_token || crypto.randomBytes(24).toString('base64url');
const statusKey = rt.status_key || crypto.randomBytes(18).toString('base64url');
console.log(`• ElevenLabs via ${connectorMode('elevenlabs')}`);

// 1. Tools (standalone resources, referenced by id from the agent)
const toolIds = { ...(rt.tool_ids || {}) };
for (const [key, tool_config] of Object.entries(tools(url, toolToken))) {
  if (toolIds[key]) {
    await api('elevenlabs', `/v1/convai/tools/${toolIds[key]}`, { method: 'PATCH', body: { tool_config } });
    console.log(`• updated tool ${key}`);
  } else {
    toolIds[key] = (await api('elevenlabs', '/v1/convai/tools', { method: 'POST', body: { tool_config } })).id;
    console.log(`• created tool ${key} (${toolIds[key]})`);
  }
}
runtime.set({ tool_ids: toolIds, tool_token: toolToken, status_key: statusKey, public_url: url });

// 2. Agent
const cfg = agentConfig({ toolIds: Object.values(toolIds), llm: args.llm, voiceId: args.voice });
let agentId = rt.agent_id;
if (agentId) {
  await api('elevenlabs', `/v1/convai/agents/${agentId}`, { method: 'PATCH', body: cfg });
  console.log(`• updated agent ${agentId}`);
} else {
  agentId = (await api('elevenlabs', '/v1/convai/agents/create', { method: 'POST', body: cfg })).agent_id;
  console.log(`• created agent ${agentId}`);
}
runtime.set({ agent_id: agentId });

// 2b. The family line: the agent that phones the family (no tools, no webhook)
const familyCfg = familyAgentConfig({ llm: args.llm, voiceId: args.voice });
let familyId = rt.family_agent_id;
if (familyId) {
  await api('elevenlabs', `/v1/convai/agents/${familyId}`, { method: 'PATCH', body: familyCfg });
  console.log(`• updated family line ${familyId}`);
} else {
  familyId = (await api('elevenlabs', '/v1/convai/agents/create', { method: 'POST', body: familyCfg })).agent_id;
  console.log(`• created family line ${familyId}`);
}
runtime.set({ family_agent_id: familyId });

// 2c. The talking fridge: same idea, its own voice (fridge.js)
const fridgeCfg = fridgeAgentConfig({ llm: args.llm });
let fridgeId = rt.fridge_agent_id;
if (fridgeId) {
  await api('elevenlabs', `/v1/convai/agents/${fridgeId}`, { method: 'PATCH', body: fridgeCfg });
  console.log(`• updated fridge ${fridgeId}`);
} else {
  fridgeId = (await api('elevenlabs', '/v1/convai/agents/create', { method: 'POST', body: fridgeCfg })).agent_id;
  console.log(`• created fridge ${fridgeId}`);
}
runtime.set({ fridge_agent_id: fridgeId });

// 3. Phone number to call from (must already be imported into ElevenLabs)
const numbers = await api('elevenlabs', '/v1/convai/phone-numbers');
const number = numbers.find((n) => (args.phone ? n.phone_number === args.phone : n.provider === 'twilio'));
if (!number) die('No Twilio number found in ElevenLabs. Import one under Agents → Phone Numbers.');
runtime.set({ phone_number_id: number.phone_number_id, from_number: number.phone_number });
console.log(`• calling from ${number.phone_number}`);

// 4. Post-call webhook (best effort; scripts/call.mjs also polls as a fallback)
const hookUrl = `${url}/webhooks/elevenlabs`;
let { webhook_id: webhookId } = runtime.get();
if (!webhookId || runtime.get().webhook_url !== hookUrl) {
  try {
    const r = await api('elevenlabs', '/v1/workspace/webhooks', {
      method: 'POST',
      body: { settings: { auth_type: 'hmac', name: `supper-call ${new URL(url).host}`, webhook_url: hookUrl } },
    });
    webhookId = r.webhook_id || r.id;
    const secret = r.webhook_secret || r.secret || r.settings?.webhook_secret;
    runtime.set({ webhook_id: webhookId, webhook_url: hookUrl, ...(secret ? { webhook_secret: secret } : {}) });
    console.log(`• created webhook ${webhookId}${secret ? ' (signing secret saved)' : ' (no secret returned: signatures not checked)'}`);
  } catch (err) {
    console.warn(`! could not create the webhook automatically (${err.status ?? err.message}).`);
    console.warn(`  Add it by hand: ElevenLabs → Settings → Webhooks → ${hookUrl}`);
  }
}
if (webhookId) {
  await api('elevenlabs', `/v1/convai/agents/${agentId}`, {
    method: 'PATCH',
    body: { platform_settings: { workspace_overrides: { webhooks: {
      post_call_webhook_id: webhookId, events: ['transcript', 'call_initiation_failure'],
    } } } },
  });
  console.log('• agent sends post-call webhooks to the Sprite');
}

console.log(`\n✓ Ready. Private status page: ${url}/?k=${statusKey}`);
console.log('  Place a test call with: node scripts/call.mjs --to +<your number>');
