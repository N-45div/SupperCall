// Telling the family: Supper Call phones them from the same Twilio number.
// A second ElevenLabs agent (the "family line") speaks an opening message built
// here in code, then answers questions only from tonight's call notes.
//
// Calls are loud, so they're kept for what matters: an emergency, a warning on
// her own medicine label, Jev being confident it can't wait, or no answer twice.
// Those also get a Pushover notification (notify.js), and so does anything Jev
// is unsure about; the rest waits for the weekly report.
import { api } from './lib/connectors.js';
import { profile, runtime, logEvent } from './lib/store.js';

export const CALL_FOR = new Set(['emergency', 'alert']);

const masked = (n) => `${String(n).slice(0, -4)}••••`;

// Returns { sent, level, conversation_id?, reason? }. Never throws: a failed
// call is recorded on the elder's call and shown on the family page instead.
// line: 'family' (Supper Call's own voice) or 'fridge' (her fridge, fridge.js).
export async function callFamily({ level, message, notes = '', line = 'family' }, p = profile()) {
  const rt = runtime.get();
  const agentId = line === 'fridge' ? rt.fridge_agent_id : rt.family_agent_id;
  if (!p.family_phone) return { sent: false, level, reason: 'no family phone in the profile' };
  if (!agentId || !rt.phone_number_id) return { sent: false, level, reason: `${line} line not set up (scripts/setup-agent.mjs)` };
  try {
    const r = await api('elevenlabs', '/v1/convai/twilio/outbound-call', {
      method: 'POST',
      timeoutMs: 20_000,
      body: {
        agent_id: agentId,
        agent_phone_number_id: rt.phone_number_id,
        to_number: p.family_phone,
        conversation_initiation_client_data: {
          dynamic_variables: {
            family_name: p.family_name,
            elder_name: p.elder_name,
            emergency_number: p.emergency_number,
            message,
            call_notes: notes || 'No other notes.',
          },
        },
      },
    });
    if (!r?.success || !r.conversation_id) throw new Error(r?.message || 'call not placed');
    logEvent('family.called', { level, line, conversation_id: r.conversation_id, to: masked(p.family_phone) });
    return { sent: true, level, conversation_id: r.conversation_id, to: masked(p.family_phone) };
  } catch (err) {
    logEvent('family.call_failed', { level, line, status: err.status, message: err.message.slice(0, 200) });
    return { sent: false, level, reason: `call not placed (${err.status ? `HTTP ${err.status}` : err.message.slice(0, 80)})` };
  }
}

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// One finding, said to the family. Facts come from the rule, never the model.
function findingLine(f, name) {
  if (/-low-intake$/.test(f.rule_id)) return `${name} ate very little today, and her ${f.drug} label has a warning about that.`;
  if (/-low-fluids$/.test(f.rule_id)) return `${name} drank very little today, and her ${f.drug} label has a warning about that.`;
  return `${name} mentioned ${f.trigger}, and her ${f.drug} label has a warning about it.`;
}

// What the family line knows: the only facts it may use when they ask.
export function callNotes(call, decision) {
  const f = call.facts || {};
  const day = [
    f.meals_eaten != null && `Meals eaten: ${f.meals_eaten}.`,
    f.foods_mentioned && `Foods and drinks she mentioned: ${f.foods_mentioned}.`,
    f.fluids_cups != null && `Roughly ${f.fluids_cups} cups to drink.`,
    f.meds_taken && f.meds_taken !== 'unknown' && `Medicines taken: ${f.meds_taken}.`,
    f.appetite && f.appetite !== 'unknown' && `Appetite: ${f.appetite}.`,
    f.mood && f.mood !== 'unknown' && `Mood: ${f.mood}.`,
    f.concerns && `She said: ${f.concerns}`,
  ].filter(Boolean);
  return [
    call.summary && `Summary: ${call.summary}`,
    ...day,
    ...(call.findings || []).map((x) => `Label warning, ${x.drug} and ${x.trigger}. Her ${x.drug} label says, word for word: "${x.label_quote}" Question for her pharmacist: ${x.pharmacist_question}`),
    decision?.reasons?.length && `Why you are being called: ${decision.reasons.join('; ')}.`,
  ].filter(Boolean).join('\n');
}

// The opening the family hears. Short; the details are in the notes.
export function familyMessage(call, decision, p = profile()) {
  const name = p.elder_name;
  const hi = `Hi ${p.family_name}, it's Supper Call, the automated helper you set up for ${name}.`;
  if (decision.level === 'emergency') {
    const said = call.red_flag?.what_she_said || call.facts?.concerns || 'an emergency symptom';
    return `${hi} This is urgent. On tonight's call ${name} said: "${said}". I told her to hang up and call ${p.emergency_number}. Please call her now.`;
  }
  const alerts = (call.findings || []).filter((x) => x.severity === 'alert');
  if (alerts.length) {
    const [first, second] = alerts;
    return [
      hi,
      `On tonight's call, ${findingLine(first, name)}`,
      `A question for her pharmacist: ${first.pharmacist_question}`,
      second && `Also, ${findingLine(second, name)}`,
      'I can read you the label lines, or tell you more about her day. Any questions?',
    ].filter(Boolean).join(' ');
  }
  const f = call.facts || {};
  return [
    hi,
    `Something on tonight's call with ${name} is worth a check-in from you.`,
    f.meals_eaten != null && `She ate ${plural(f.meals_eaten, 'meal')} today.`,
    f.concerns && `She mentioned: ${f.concerns}`,
    'Any questions?',
  ].filter(Boolean).join(' ');
}

export function noAnswerMessage(p = profile()) {
  return `Hi ${p.family_name}, it's Supper Call, the automated helper you set up for ${p.elder_name}. I rang ${p.elder_name} twice tonight and she didn't pick up. It may be nothing, but you might want to give her a call. Goodbye for now.`;
}
