// Her medicine list, kept by the family on the Supper Call page.
//
// A family member types a name or photographs the pill bottle. A photo is read
// by an Ollama vision model; either way the name is checked against RxNorm
// (NLM's drug vocabulary) to get the generic ingredient the label rules use.
// The result is a draft listing what her labels say to watch, and nothing is
// used on a call until a family member approves it.
import { profile, writeJson, logEvent } from './lib/store.js';
import { chatJson } from './ollama.js';
import { rulesFor } from './rules.js';

const BOTTLE_PROMPT = `This is a photo of a prescription or pharmacy medicine label, taken by a family member.
Read only what is printed. Do not guess. Do not copy the patient's name, address or prescription number.
Reply with one JSON object:
{ "is_medicine_label": true or false,
  "drug_name": "the one main medicine name as printed, without strength or form, e.g. Lisinopril", or null,
  "strength": "e.g. 20 mg", or null,
  "directions": "the directions as printed, e.g. Take 1 tablet by mouth every evening", or null,
  "legible": true or false }`;

export function validateBottle(x) {
  if (typeof x.is_medicine_label !== 'boolean' || typeof x.legible !== 'boolean') return 'is_medicine_label and legible must be true or false';
  for (const k of ['drug_name', 'strength', 'directions']) if (x[k] !== null && typeof x[k] !== 'string') return `${k} must be a string or null`;
  return null;
}

export async function readBottle(image) {
  return chatJson({ kind: 'vision', prompt: BOTTLE_PROMPT, images: [image.toString('base64')], validate: validateBottle });
}

// Brand or misspelled name → generic ingredient, via RxNav (free, no key).
export async function toIngredient(name) {
  const rx = async (p) => (await fetch(`https://rxnav.nlm.nih.gov/REST${p}`, { signal: AbortSignal.timeout(15_000) })).json();
  const approx = await rx(`/approximateTerm.json?${new URLSearchParams({ term: name, maxEntries: '1' })}`);
  const rxcui = approx?.approximateGroup?.candidate?.[0]?.rxcui;
  if (!rxcui) return null;
  const related = await rx(`/rxcui/${rxcui}/related.json?tty=IN`);
  const ins = (related?.relatedGroup?.conceptGroup || []).flatMap((g) => g.conceptProperties || []);
  return ins.length === 1 ? { name: ins[0].name.toLowerCase(), rxcui: ins[0].rxcui } : null; // combos need a human
}

export function whenFromDirections(d = '') {
  const s = d.toLowerCase();
  return ['bedtime', 'evening', 'morning', 'breakfast', 'supper', 'dinner', 'twice', 'three times'].find((w) => s.includes(w)) || '';
}

// What Supper Call will listen for on her calls, for one medicine.
const PATTERN = { low_food: 'eating very little', low_fluids: 'drinking very little' };
export const watchList = (name) => rulesFor(name).map((r) => ({
  listens_for: r.kind === 'food' ? r.foods.slice(0, 4).join(', ') : PATTERN[r.pattern] || r.pattern,
  quote: r.label.quote,
  url: r.label.url,
}));

const clean = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const saveMeds = (meds) => writeJson('profile.json', { ...profile(), meds });

export async function draftMedicine({ name, dose = '', when = '', source = 'typed', read = null }) {
  const typed = clean(name);
  if (!typed) throw Object.assign(new Error('Type a medicine name.'), { status: 400 });
  const ingredient = await toIngredient(`${typed} ${clean(dose)}`.trim()).catch(() => null);
  const med = {
    name: ingredient?.name || typed.toLowerCase(),
    dose: clean(dose),
    when: clean(when),
    approved: false,
    source,
    typed_as: typed,
    rxcui: ingredient?.rxcui || null,
    ...(read ? { read } : {}),
    drafted_at: new Date().toISOString(),
  };
  saveMeds([...profile().meds.filter((m) => m.name !== med.name), med]);
  logEvent('meds.drafted', { name: med.name, source, rxnorm: Boolean(ingredient) });
  return med;
}

export async function draftFromPhoto(image) {
  const bottle = await readBottle(image);
  if (!bottle.is_medicine_label || !bottle.legible || !bottle.drug_name) {
    throw Object.assign(new Error("Couldn't read a medicine label in that photo. Try a closer, brighter photo, or type the name."), { status: 422 });
  }
  const read = { drug_name: clean(bottle.drug_name), strength: clean(bottle.strength), directions: clean(bottle.directions, 200) };
  return draftMedicine({ name: bottle.drug_name, dose: bottle.strength || '', when: whenFromDirections(bottle.directions || ''), source: 'photo', read });
}

export function approveMedicine(name) {
  const meds = profile().meds.map((m) => (m.name === name ? { ...m, approved: true, approved_at: new Date().toISOString() } : m));
  saveMeds(meds);
  logEvent('meds.approved', { name });
}

export function removeMedicine(name) {
  saveMeds(profile().meds.filter((m) => m.name !== name));
  logEvent('meds.removed', { name });
}
