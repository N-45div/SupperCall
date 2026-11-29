// Placing calls, and turning a finished ElevenLabs conversation into a call
// record. The heavier post-call work (Ollama, TypeSafe, the family call) is in
// pipeline.js and builds on what recordFinishedCall saves here.
import { api } from './lib/connectors.js';
import { profile, runtime, saveCall, logEvent } from './lib/store.js';
import { checkFoods, checkIntake } from './rules.js';
import { dynamicVariables } from './agent.js';
import { followUps } from './memory.js';

// Flatten data_collection_results ({ key: { value, rationale } }) into { key: value }.
export function collected(analysis = {}) {
  const r = analysis.data_collection_results || {};
  const entries = Array.isArray(r) ? r.map((x) => [x.data_collection_id, x]) : Object.entries(r);
  return Object.fromEntries(entries.map(([k, v]) => [k, v && typeof v === 'object' && 'value' in v ? v.value : v]));
}

export function recordFinishedCall(d, extra = {}) {
  const facts = collected(d.analysis);
  const meds = profile().meds;
  const findings = [
    ...checkFoods(facts.foods_mentioned || '', meds),
    ...checkIntake(facts, meds),
  ];
  const call = saveCall(d.conversation_id, {
    status: d.status || 'done',
    started_at: d.metadata?.start_time_unix_secs ? new Date(d.metadata.start_time_unix_secs * 1000).toISOString() : null,
    duration_secs: d.metadata?.call_duration_secs ?? null,
    summary: d.analysis?.transcript_summary || '',
    facts,
    findings,
    transcript: (d.transcript || []).filter((t) => t.message).map((t) => ({ role: t.role, message: t.message, t: t.time_in_call_secs })),
    ...extra,
  });
  logEvent('call.done', { conversation_id: d.conversation_id, facts, findings: findings.map((f) => f.rule_id) });
  return call;
}

// Nobody answered, or voicemail picked up: no words from her, or a very short
// call in which we learned nothing.
export function isMissed(call) {
  if (call.status === 'failed') return true;
  const heard = (call.transcript || []).some((t) => t.role === 'user' && t.message?.trim());
  if (!heard) return true;
  const f = call.facts || {};
  return (call.duration_secs ?? 999) < 40 && !f.foods_mentioned && f.meals_eaten == null;
}

export async function placeCall(to, { reason = 'manual' } = {}) {
  const rt = runtime.get();
  if (!rt.agent_id || !rt.phone_number_id) throw new Error('Run scripts/setup-agent.mjs first.');
  const r = await api('elevenlabs', '/v1/convai/twilio/outbound-call', {
    method: 'POST',
    body: {
      agent_id: rt.agent_id,
      agent_phone_number_id: rt.phone_number_id,
      to_number: to,
      conversation_initiation_client_data: { dynamic_variables: { ...dynamicVariables(profile()), memories: await followUps() } },
    },
  });
  if (!r?.success || !r.conversation_id) throw new Error(`Call not placed: ${r?.message || JSON.stringify(r)}`);
  saveCall(r.conversation_id, { status: 'initiated', outcome: 'pending', placed_at: new Date().toISOString(), reason });
  logEvent('call.placed', { conversation_id: r.conversation_id, reason, to: `${to.slice(0, -4)}••••` });
  return r.conversation_id;
}
