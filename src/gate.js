// Should the family hear about tonight's call, and how loudly?
//
// Hard rules are code and always win: a red flag is an emergency, and a food or
// intake warning quoted from her own medicine label is an alert. TypeSafe's Jev
// model judges the soft things rules can't see (she sounded confused, low,
// lonely, unsure about her pills) and returns calibrated probabilities, so we
// only interrupt the family when it is likely to matter.
import { api } from './lib/connectors.js';

export const JEV_MODEL = process.env.TYPESAFE_MODEL || 'jev-latest';

export const QUESTIONS = {
  tell_family_tonight: {
    type: 'noul',
    instructions: 'This is an evening check-in call with an older adult who lives alone. Should her family be told about this call tonight, rather than in the weekly summary?',
    criteria: {
      true: 'She sounded unwell, confused or distressed, ate or drank much less than usual, missed or was unsure about her medicines, or said something worrying.',
      false: 'An ordinary day: she ate and drank about as usual, took her medicines, and nothing she said was worrying.',
    },
  },
  sounded_unwell: { type: 'noul', instructions: 'Did she sound unwell, confused, or distressed at any point in the call?' },
  low_intake: { type: 'noul', instructions: 'Did she eat or drink noticeably less than a normal day?' },
  medicine_trouble: { type: 'noul', instructions: 'Did she say she missed, doubled, or was unsure about any of her medicines today?' },
  lonely: { type: 'noul', instructions: 'Did she say anything suggesting loneliness or that she has not seen or spoken to anyone?' },
  follow_up: {
    type: 'score',
    instructions: 'How soon should her family follow up with her?',
    criteria: ['The weekly summary is enough', 'Within the next few days', 'Tonight'],
  },
};

export function jevState({ elderName, transcript, facts, findings }) {
  const lines = [
    `Call with ${elderName || 'an older adult'}.`,
    `Facts recorded: ${JSON.stringify(facts)}.`,
    findings.length
      ? `Medicine-label warnings triggered: ${findings.map((f) => `${f.drug} (${f.trigger})`).join('; ')}.`
      : 'No medicine-label warnings were triggered.',
    'Transcript:',
    transcript,
  ];
  return lines.join('\n');
}

export async function askJev(state, questions = QUESTIONS) {
  const r = await api('typesafe', '/v1/systemone', {
    method: 'POST',
    body: { model: JEV_MODEL, state, questions },
    timeoutMs: 30_000,
  });
  return { model: r.model, answers: r.answers };
}

export const pct = (p) => `${Math.round(p * 100)}%`;

// Returns { level: 'emergency' | 'alert' | 'review' | 'weekly', by, reasons[] }.
//   emergency → urgent push (repeats until acknowledged) + phone the family now
//   alert     → push + phone the family tonight
//   review    → quiet push: "needs a human read" (no call)
//   weekly    → nothing tonight, it goes in the weekly report
export function decide({ facts = {}, findings = [], redFlag = false, jev = null }) {
  if (redFlag || facts.red_flag) {
    return { level: 'emergency', by: 'red-flag rule', reasons: ['She mentioned an emergency symptom.'] };
  }
  const labelAlerts = findings.filter((f) => f.severity === 'alert');
  const reasons = labelAlerts.map((f) => `${f.drug}: ${f.trigger} (FDA label)`);
  const a = jev?.answers;
  if (a) {
    const flags = ['sounded_unwell', 'low_intake', 'medicine_trouble', 'lonely']
      .filter((k) => (a[k]?.noul ?? 0) >= 0.6)
      .map((k) => `${k.replace(/_/g, ' ')} (${pct(a[k].noul)})`);
    const tonight = a.tell_family_tonight?.noul ?? 0;
    const conf = a.follow_up?.confidence ?? 1;
    if (labelAlerts.length) return { level: 'alert', by: 'FDA label rule', reasons: [...reasons, ...flags], tonight };
    if (tonight >= 0.75 && (a.follow_up?.score ?? 2) >= 1.5) return { level: 'alert', by: 'TypeSafe Jev', reasons: [`tell family tonight (${pct(tonight)})`, ...flags], tonight };
    // Low confidence alone isn't a reason to buzz the family: on a real,
    // ordinary call Jev said 13% with 22% confidence about how soon to follow
    // up. It only tips a call that already leans toward telling them.
    if (tonight >= 0.4 || (conf < 0.5 && tonight >= 0.25)) return { level: 'review', by: 'TypeSafe Jev', reasons: [`unsure: tell family tonight ${pct(tonight)}, confidence ${pct(conf)}`, ...flags], tonight };
    return { level: 'weekly', by: 'TypeSafe Jev', reasons: [`ordinary day (tell tonight ${pct(tonight)})`], tonight };
  }
  // No Jev: label rules decide, and anything soft gets a human read.
  if (labelAlerts.length) return { level: 'alert', by: 'FDA label rule', reasons };
  const soft = [
    facts.meds_taken === 'none' && 'took none of her medicines',
    facts.appetite === 'poor' && 'poor appetite',
    facts.mood === 'low' && 'low mood',
    facts.concerns && `said: ${facts.concerns}`,
  ].filter(Boolean);
  if (soft.length) return { level: 'review', by: 'fallback rules (TypeSafe not connected)', reasons: soft };
  return { level: 'weekly', by: 'fallback rules (TypeSafe not connected)', reasons: ['ordinary day'] };
}
