// After every call: transcript → Ollama extraction → FDA label rules →
// TypeSafe gate → Pushover and a phone call to the family → memory (Pinecone).
// Each step that can't run (connector not added, provider down) falls back and says so on
// the call record; nothing is lost.
import { api, connected } from './lib/connectors.js';
import { profile, readJson, saveCall, logEvent } from './lib/store.js';
import { recordFinishedCall, isMissed } from './calls.js';
import { extractIntake, mergeFacts, transcriptText } from './extract.js';
import { checkFoods, checkIntake } from './rules.js';
import { askJev, decide, jevState } from './gate.js';
import { callFamily, callNotes, familyMessage, CALL_FOR } from './family.js';
import { push as sendPush, alertFor } from './notify.js';
import { ollamaTarget, describeTarget } from './ollama.js';
import { saveNotes, notesFromCall, updateWeek } from './memory.js';

const timed = async (fn) => { const t = Date.now(); const value = await fn(); return [value, Date.now() - t]; };
const dedupe = (list) => [...new Map(list.map((f) => [f.rule_id, f])).values()];

const inFlight = new Map();

// Idempotent: webhook retries, the polling fallback and the tick may all
// hand us the same call, and the family must only be pinged once.
export function processCall(d, extra = {}) {
  const id = d.conversation_id;
  const done = readJson(`calls/${id}.json`);
  if (done?.processed_at) return Promise.resolve(done);
  if (!inFlight.has(id)) inFlight.set(id, run(d, extra).finally(() => inFlight.delete(id)));
  return inFlight.get(id);
}

async function run(d, extra) {
  const p = profile();
  let call = recordFinishedCall(d, extra);
  const id = call.conversation_id;
  if (isMissed(call)) {
    logEvent('call.missed', { conversation_id: id, duration_secs: call.duration_secs });
    return saveCall(id, { outcome: 'missed', processed_at: new Date().toISOString() });
  }
  const steps = {};

  // 1. Extraction: Ollama (on the Sprite, or the cloud) reads the transcript;
  //    ElevenLabs' fields are the fallback.
  let facts = call.facts;
  const target = await ollamaTarget('text');
  if (target) {
    try {
      let used = target; let hedged = false;
      const onAnswer = (t, info) => { used = t; hedged = info.hedged; };
      const [x, ms] = await timed(() => extractIntake(call.transcript, { elderName: p.elder_name, meds: p.meds, onAnswer }));
      facts = mergeFacts(call.facts, x);
      steps.extract = { by: 'ollama', model: describeTarget(used), ms, ...(hedged ? { note: 'the Sprite\'s model was slow, so Ollama Cloud joined through the connector' } : {}) };
    } catch (err) {
      steps.extract = { by: 'elevenlabs', error: err.message.slice(0, 200) };
    }
  } else steps.extract = { by: 'elevenlabs', note: 'no Ollama on the Sprite and no Ollama connector' };

  // 2. Rules: deterministic, every fact quoted from her own labels.
  const findings = dedupe([
    ...(call.live_matches || []),
    ...checkFoods(facts.foods_mentioned || '', p.meds),
    ...checkIntake(facts, p.meds),
  ]);

  // 3. Gate: TypeSafe Jev judges what the rules can't see.
  let jev = null;
  if (await connected('typesafe')) {
    try {
      const state = jevState({ elderName: p.elder_name, transcript: transcriptText(call.transcript, p.elder_name), facts, findings });
      const [r, ms] = await timed(() => askJev(state));
      jev = r;
      steps.gate = { by: 'typesafe', model: r.model, ms };
    } catch (err) {
      steps.gate = { by: 'fallback', error: err.message.slice(0, 200) };
    }
  } else steps.gate = { by: 'fallback', note: 'TypeSafe connector not added' };
  const decision = decide({ facts, findings, redFlag: Boolean(call.red_flag), jev });

  // 4. Tell the family. Anything that can't wait for the weekly report gets a
  //    push (her label line + a link to the family page); emergencies and
  //    label alerts also ring the family. A red flag was handled mid-call.
  const full = { ...call, facts, findings };
  let push = null;
  let alert = null;
  if (decision.level !== 'weekly') {
    push = decision.level === 'emergency' && call.red_flag_push?.sent
      ? { ...call.red_flag_push, note: 'sent during her call' }
      : await sendPush({ level: decision.level, ...alertFor(full, decision, p) });
  }
  if (CALL_FOR.has(decision.level)) {
    alert = decision.level === 'emergency' && call.red_flag_alert?.sent
      ? { ...call.red_flag_alert, note: 'called during her call' }
      : await callFamily({ level: decision.level, message: familyMessage(full, decision, p), notes: callNotes(full, decision) }, p);
  }
  const told = [push?.sent && 'pushover', alert?.sent && 'family call'].filter(Boolean);
  const missed = [push && !push.sent && `push: ${push.reason}`, alert && !alert.sent && `call: ${alert.reason}`].filter(Boolean);
  steps.notify = decision.level === 'weekly'
    ? { by: 'none', note: 'weekly report' }
    : { by: told.join(' + ') || 'none', ...(missed.length ? { note: missed.join('; ') } : {}) };

  // 5. Remember her day for the next calls (Pinecone). After the family is told,
  //    so memory never delays an alert.
  const notes = notesFromCall({ ...call, facts }, p);
  steps.memory = await saveNotes(notes, p);
  //    Then tonight's diet checkpoint joins the week's, and the week note is rewritten.
  const week = await updateWeek({ p, include: notes.find((n) => n.kind === 'day') });
  if (week.by === 'pinecone') steps.memory = { ...steps.memory, week: week.note };

  call = saveCall(id, { outcome: 'completed', facts, findings, jev, decision, push, alert, steps, processed_at: new Date().toISOString() });
  logEvent('call.processed', { conversation_id: id, level: decision.level, by: decision.by, alerted: Boolean(alert?.sent || push?.sent), findings: findings.map((f) => f.rule_id) });
  return call;
}

// For calls whose webhook never arrived: ask ElevenLabs directly.
// Returns the processed call, or null while the call is still going.
export async function refreshCall(conversationId) {
  const existing = readJson(`calls/${conversationId}.json`);
  if (existing?.processed_at) return existing;
  const c = await api('elevenlabs', `/v1/convai/conversations/${conversationId}`);
  if (c.status === 'failed') {
    return saveCall(conversationId, { status: 'failed', outcome: 'missed', failure_reason: c.metadata?.termination_reason || 'failed', processed_at: new Date().toISOString() });
  }
  if (c.status !== 'done') return null;
  return processCall({ ...c, conversation_id: conversationId }, { via: 'poll' });
}
