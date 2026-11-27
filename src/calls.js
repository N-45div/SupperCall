// Turning a finished ElevenLabs conversation into a call record with findings.
// Used by the post-call webhook and by the polling fallback in scripts/call.mjs.
import { profile, saveCall, logEvent } from './lib/store.js';
import { checkFoods, checkIntake } from './rules.js';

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
