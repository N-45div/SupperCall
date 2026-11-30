// Transcript → structured intake (meals, fluids, medicines, mood), via Ollama.
// ElevenLabs' own post-call data collection is the fallback when Ollama isn't
// connected or fails, so a call is never lost for want of a model.
import { chatJson } from './ollama.js';

const SYSTEM = `You read transcripts of an evening check-in phone call with an older adult.
Record only what she actually said. Never guess, never add medical advice.
Use null (or "unknown") when she did not say. Reply with one JSON object and nothing else.`;

const SHAPE = `{
  "meals": [{ "meal": "breakfast" | "lunch" | "supper" | "snack", "foods": ["each food, in her words"] }],
  "drinks": ["each drink she had, in her words"],
  "fluids_cups": number or null,
  "meals_eaten": 0, 1, 2, 3 or null,
  "meds_taken": "all" | "some" | "none" | "unknown",
  "meds_missed": ["names of medicines she said she missed or wasn't sure about"],
  "appetite": "good" | "fair" | "poor" | "unknown",
  "mood": "good" | "okay" | "low" | "unknown",
  "concerns": "one short sentence about anything worrying she said, or an empty string",
  "red_flag": true or false
}`;

const RULES = `- meals_eaten counts breakfast, lunch and supper only; snacks do not count.
- fluids_cups: add up every drink (water, tea, coffee, juice, soup does not count). A glass or mug is one cup.
- red_flag is true only if she mentioned chest pain, trouble breathing, a fall, sudden weakness or numbness, new confusion, fainting, heavy bleeding, or wanting to harm herself.`;

const oneOf = (v, list) => list.includes(v);
const isStrList = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');

export function validateIntake(x) {
  if (!Array.isArray(x.meals) || !x.meals.every((m) => m && oneOf(m.meal, ['breakfast', 'lunch', 'supper', 'snack']) && isStrList(m.foods))) return 'meals must be a list of {meal, foods[]}';
  if (!isStrList(x.drinks)) return 'drinks must be a list of strings';
  if (x.fluids_cups !== null && !(typeof x.fluids_cups === 'number' && x.fluids_cups >= 0 && x.fluids_cups < 40)) return 'fluids_cups must be a number or null';
  if (x.meals_eaten !== null && !oneOf(x.meals_eaten, [0, 1, 2, 3])) return 'meals_eaten must be 0-3 or null';
  if (!oneOf(x.meds_taken, ['all', 'some', 'none', 'unknown'])) return 'meds_taken has an invalid value';
  if (!isStrList(x.meds_missed)) return 'meds_missed must be a list of strings';
  if (!oneOf(x.appetite, ['good', 'fair', 'poor', 'unknown'])) return 'appetite has an invalid value';
  if (!oneOf(x.mood, ['good', 'okay', 'low', 'unknown'])) return 'mood has an invalid value';
  if (typeof x.concerns !== 'string') return 'concerns must be a string';
  if (typeof x.red_flag !== 'boolean') return 'red_flag must be true or false';
  return null;
}

export const transcriptText = (turns, elderName = 'Her') =>
  (turns || []).filter((t) => t.message).map((t) => `${t.role === 'agent' ? 'Helper' : elderName}: ${t.message}`).join('\n');

export async function extractIntake(transcript, { elderName, meds = [], onAnswer } = {}) {
  const text = transcriptText(transcript, elderName);
  const intake = await chatJson({
    kind: 'text',
    onAnswer,
    system: SYSTEM,
    prompt: `Her medicines: ${meds.map((m) => m.name).join(', ') || 'unknown'}.\n\nTranscript:\n${text}\n\nReturn JSON in exactly this shape:\n${SHAPE}\n\n${RULES}`,
    validate: validateIntake,
  });
  const foods = [...intake.meals.flatMap((m) => m.foods), ...intake.drinks];
  return { ...intake, foods_mentioned: foods.join(', ') };
}

// Combine ElevenLabs' fields with Ollama's: Ollama wins where it knows, foods
// are the union of both (a food either one heard still gets checked), and a red
// flag from either source stands.
export function mergeFacts(base = {}, extra = {}) {
  const out = { ...base };
  for (const [k, v] of Object.entries(extra)) {
    if (v === null || v === undefined || v === 'unknown' || v === '') continue;
    out[k] = v;
  }
  const seen = new Set();
  out.foods_mentioned = [base.foods_mentioned, extra.foods_mentioned]
    .flatMap((s) => String(s || '').split(','))
    .map((s) => s.trim())
    .filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()))
    .join(', ');
  out.red_flag = Boolean(base.red_flag) || Boolean(extra.red_flag);
  return out;
}
