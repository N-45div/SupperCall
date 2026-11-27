// Builds data/rules.json: a small, hand-picked set of food–drug and intake–drug
// rules. The *facts* come verbatim from FDA drug labels (openFDA), never from an
// LLM. The LLM is only ever allowed to read these quotes aloud.
//
//   node scripts/build-rules.mjs
//
// Each spec says: which drug (ingredient), what triggers it (foods mentioned on
// the call, or an intake pattern like "barely ate"), and a regex that finds the
// sentence in the label to quote. The script fetches the label, finds the best
// sentence, and records where it came from so a human can check it.

import { writeFile, mkdir } from 'node:fs/promises';

const SPECS = [
  // --- grapefruit -----------------------------------------------------------
  { id: 'simvastatin-grapefruit', drug: 'simvastatin', kind: 'food', severity: 'alert',
    foods: ['grapefruit', 'grapefruit juice'], find: /grapefruit/i,
    say: 'Your simvastatin label mentions grapefruit juice.',
    question: 'Is grapefruit safe with my simvastatin, and how much?' },
  { id: 'lovastatin-grapefruit', drug: 'lovastatin', kind: 'food', severity: 'alert',
    foods: ['grapefruit', 'grapefruit juice'], find: /grapefruit/i,
    say: 'Your lovastatin label mentions grapefruit juice.',
    question: 'Is grapefruit safe with my lovastatin?' },
  { id: 'atorvastatin-grapefruit', drug: 'atorvastatin', kind: 'food', severity: 'note',
    foods: ['grapefruit', 'grapefruit juice'], find: /grapefruit/i,
    say: 'Your atorvastatin label mentions grapefruit juice.',
    question: 'How much grapefruit is OK with my atorvastatin?' },
  { id: 'felodipine-grapefruit', drug: 'felodipine', kind: 'food', severity: 'alert',
    foods: ['grapefruit', 'grapefruit juice'], find: /grapefruit/i,
    say: 'Your felodipine label mentions grapefruit.',
    question: 'Is grapefruit safe with my felodipine?' },
  { id: 'nifedipine-grapefruit', drug: 'nifedipine', kind: 'food', severity: 'alert',
    foods: ['grapefruit', 'grapefruit juice'], find: /grapefruit/i,
    say: 'Your nifedipine label mentions grapefruit.',
    question: 'Is grapefruit safe with my nifedipine?' },

  // --- vitamin K / warfarin --------------------------------------------------
  { id: 'warfarin-vitamin-k', drug: 'warfarin', kind: 'food', severity: 'note',
    foods: ['spinach', 'kale', 'collard greens', 'collards', 'turnip greens', 'broccoli', 'brussels sprouts',
      'green salad', 'lettuce', 'swiss chard', 'mustard greens', 'cabbage', 'green tea', 'cranberry', 'cranberry juice'],
    find: /(vitamin K|leafy|diet|cranberr)/i,
    say: 'Your warfarin label talks about keeping vitamin K foods, like leafy greens, steady from week to week.',
    question: 'I ate a lot more (or less) leafy greens than usual this week. Do I need an INR check?' },

  // --- potassium + ACE inhibitors / ARBs / spironolactone --------------------
  { id: 'lisinopril-potassium', drug: 'lisinopril', kind: 'food', severity: 'alert',
    foods: ['salt substitute', 'nusalt', 'no salt', 'nosalt', 'lite salt', 'potassium supplement'],
    find: /(salt substitute|potassium)/i,
    say: 'Your lisinopril label mentions salt substitutes that contain potassium.',
    question: 'Can I use a potassium salt substitute with my lisinopril?' },
  { id: 'losartan-potassium', drug: 'losartan', kind: 'food', severity: 'alert',
    foods: ['salt substitute', 'nusalt', 'no salt', 'nosalt', 'lite salt', 'potassium supplement'],
    find: /(salt substitute|potassium supplement|potassium-sparing|potassium-containing)/i,
    say: 'Your losartan label mentions potassium and salt substitutes.',
    question: 'Can I use a potassium salt substitute with my losartan?' },
  { id: 'spironolactone-potassium', drug: 'spironolactone', kind: 'food', severity: 'alert',
    foods: ['salt substitute', 'nusalt', 'no salt', 'nosalt', 'lite salt', 'potassium supplement', 'banana', 'bananas'],
    find: /(potassium)/i,
    say: 'Your spironolactone label talks about potassium.',
    question: 'How much potassium-rich food is OK with my spironolactone?' },

  // --- absorption / timing ----------------------------------------------------
  { id: 'levothyroxine-timing', drug: 'levothyroxine', kind: 'food', severity: 'note',
    foods: ['coffee', 'soy', 'soybean', 'walnuts', 'fiber', 'calcium', 'grapefruit juice', 'milk', 'breakfast'],
    find: /(empty stomach|soybean|dietary fiber|walnut|grapefruit|food)/i,
    say: 'Your levothyroxine label says when to take it relative to food.',
    question: 'Am I taking my levothyroxine at the right time around breakfast and coffee?' },
  { id: 'ciprofloxacin-dairy', drug: 'ciprofloxacin', kind: 'food', severity: 'note',
    foods: ['milk', 'yogurt', 'yoghurt', 'cheese', 'dairy', 'calcium-fortified juice', 'calcium'],
    find: /(dairy|milk|yogurt|calcium)/i,
    say: 'Your ciprofloxacin label mentions dairy products.',
    question: 'How far apart should I keep dairy and my ciprofloxacin?' },
  // doxycycline/dairy deliberately omitted: its label says absorption is "not markedly
  // influenced by simultaneous ingestion of food or milk" (folk rule applies to tetracycline).
  { id: 'alendronate-timing', drug: 'alendronate', kind: 'food', severity: 'note',
    foods: ['coffee', 'orange juice', 'juice', 'breakfast', 'mineral water', 'tea'],
    find: /(30 minutes before the first food|plain water the first thing|at least one-half hour)/i,
    say: 'Your alendronate label says to take it with plain water before food.',
    question: 'Am I taking my alendronate the right way before breakfast?' },

  // --- tyramine + MAOIs ----------------------------------------------------------
  { id: 'phenelzine-tyramine', drug: 'phenelzine', kind: 'food', severity: 'alert',
    foods: ['aged cheese', 'cheddar', 'blue cheese', 'salami', 'pepperoni', 'soy sauce', 'sauerkraut', 'tap beer', 'red wine', 'cured meat', 'smoked fish'],
    find: /(tyramine|cheese)/i,
    say: 'Your phenelzine label lists foods high in tyramine, like aged cheese.',
    question: 'Which foods do I need to avoid with my phenelzine?' },

  // --- alcohol ----------------------------------------------------------------------
  { id: 'metformin-alcohol', drug: 'metformin', kind: 'food', severity: 'note',
    foods: ['wine', 'beer', 'whiskey', 'vodka', 'alcohol', 'cocktail', 'sherry', 'brandy'],
    find: /alcohol/i,
    say: 'Your metformin label mentions alcohol.',
    question: 'How much alcohol is OK with my metformin?' },

  // --- intake patterns: "barely ate" / "barely drank" ---------------------------
  { id: 'glipizide-low-intake', drug: 'glipizide', kind: 'intake', pattern: 'low_food', severity: 'alert',
    find: /(caloric intake|skipp|irregular meal|missed meal|delayed meal|insufficient food|not eating)/i,
    say: 'Your glipizide label says low blood sugar is more likely when you do not eat enough.',
    question: 'What should I do with my glipizide on days I barely eat?' },
  { id: 'glimepiride-low-intake', drug: 'glimepiride', kind: 'intake', pattern: 'low_food', severity: 'alert',
    find: /(caloric intake|skipp|irregular meal|missed meal|delayed meal|insufficient food|not eating)/i,
    say: 'Your glimepiride label says low blood sugar is more likely when you do not eat enough.',
    question: 'What should I do with my glimepiride on days I barely eat?' },
  { id: 'glyburide-low-intake', drug: 'glyburide', kind: 'intake', pattern: 'low_food', severity: 'alert',
    find: /(caloric intake|skipp|irregular meal|missed meal|delayed meal|insufficient food|not eating)/i,
    say: 'Your glyburide label says low blood sugar is more likely when you do not eat enough.',
    question: 'What should I do with my glyburide on days I barely eat?' },
  { id: 'furosemide-low-fluids', drug: 'furosemide', kind: 'intake', pattern: 'low_fluids', severity: 'note',
    find: /(dehydration|fluid|electrolyte)/i,
    say: 'Your furosemide label mentions dehydration and fluid loss.',
    question: 'How much should I be drinking each day with my furosemide?' },
  { id: 'hydrochlorothiazide-low-fluids', drug: 'hydrochlorothiazide', kind: 'intake', pattern: 'low_fluids', severity: 'note',
    find: /(dehydration|fluid|electrolyte|volume)/i,
    say: 'Your hydrochlorothiazide label mentions fluid and electrolyte balance.',
    question: 'How much should I be drinking each day with my water pill?' },
  { id: 'lithium-low-fluids', drug: 'lithium', kind: 'intake', pattern: 'low_fluids', severity: 'alert',
    find: /(fluid|sodium|dehydrat|salt)/i,
    say: 'Your lithium label talks about keeping fluids and salt steady.',
    question: 'I have not been drinking or eating much. Is my lithium level OK?' },
];

// Label sections, most patient-friendly first.
const SECTIONS = [
  'information_for_patients', 'spl_patient_package_insert', 'patient_medication_information',
  'drug_interactions', 'warnings_and_cautions', 'precautions', 'warnings',
  'dosage_and_administration', 'clinical_pharmacology',
];

const clean = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function sentences(text) {
  // Split on sentence ends while keeping things like "(2.5)" attached.
  return clean(text)
    .split(/(?<=[.!?])\s+(?=[A-Z])|\s+[—•]\s+/)
    .map((s) => stripHeading(s.trim()))
    .filter(Boolean);
}

// Labels glue section headings onto the first sentence ("17 PATIENT COUNSELING
// INFORMATION Patients who…", "Hyperkalemia Tell patients…"). Strip them.
const HEADINGS = ['Information for Patients', 'Hyperkalemia', 'Pregnancy', 'Dietary Supplements',
  'Grapefruit Juice:', 'Foods and Beverages To Avoid', 'Drug Interactions', 'Dosing Instructions',
  'Potassium Supplements'];
function stripHeading(s) {
  let out = s.replace(/^\d+(\.\d+)*\s+(?:[A-Z][A-Z&/,-]*\s+)+(?=[A-Z][a-z])/, '');
  for (const h of HEADINGS) if (out.startsWith(h + ' ')) out = out.slice(h.length + 1);
  return out.trim();
}

function score(sentence, sectionIdx) {
  // Prefer patient sections, then short-ish, readable sentences without citations.
  let s = sectionIdx * 10;
  if (sentence.length > 320) s += 25;
  if (sentence.length < 40) s += 30;
  if (/\[see|\(\s*\d+(\.\d+)?\s*\)|Table \d/i.test(sentence)) s += 15;
  if (/^\d+(\.\d+)?\s/.test(sentence)) s += 10;
  if (/^[a-z]/.test(sentence)) s += 8;
  return s;
}

async function getJson(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': 'supper-call/0.1 (hackathon)' } });
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
  }
  return null;
}

async function rxcuiFor(name) {
  const j = await getJson(`https://rxnav.nlm.nih.gov/REST/rxcui.json?name=${encodeURIComponent(name)}&search=2`);
  return j?.idGroup?.rxnormId?.[0] ?? null;
}

async function bestQuote(spec) {
  const q = `openfda.generic_name:"${spec.drug}"+AND+_exists_:information_for_patients`;
  let j = await getJson(`https://api.fda.gov/drug/label.json?search=${q}&limit=5`);
  if (!j) j = await getJson(`https://api.fda.gov/drug/label.json?search=openfda.generic_name:"${spec.drug}"&limit=5`);
  if (!j?.results?.length) return null;

  let best = null;
  for (const label of j.results) {
    // Skip combination products (e.g. "losartan and hydrochlorothiazide").
    const generic = (label.openfda?.generic_name?.[0] || '').toLowerCase();
    if (generic && generic !== spec.drug && generic.includes(' and ')) continue;
    SECTIONS.forEach((section, idx) => {
      const raw = label[section]?.[0];
      if (!raw) return;
      for (const sent of sentences(raw)) {
        if (!spec.find.test(sent)) continue;
        const sc = score(sent, idx);
        if (!best || sc < best.score) {
          best = { score: sc, quote: sent, section, set_id: label.set_id, effective_time: label.effective_time };
        }
      }
    });
  }
  return best;
}

const rules = [];
const misses = [];
for (const spec of SPECS) {
  const [quote, rxcui] = await Promise.all([bestQuote(spec), rxcuiFor(spec.drug)]);
  if (!quote) { misses.push(spec.id); console.warn(`MISS  ${spec.id}: no matching label sentence`); continue; }
  const { find, ...rest } = spec;
  rules.push({
    ...rest,
    rxcui,
    label: {
      quote: quote.quote,
      section: quote.section,
      set_id: quote.set_id,
      effective_time: quote.effective_time,
      url: `https://dailymed.nlm.nih.gov/dailymed/lookup.cfm?setid=${quote.set_id}`,
    },
  });
  console.log(`OK    ${spec.id.padEnd(32)} [${quote.section}] ${quote.quote.slice(0, 110)}…`);
  await new Promise((r) => setTimeout(r, 250)); // be polite to openFDA
}

await mkdir(new URL('../data/', import.meta.url), { recursive: true });
await writeFile(new URL('../data/rules.json', import.meta.url), JSON.stringify({
  generated_at: new Date().toISOString(),
  source: 'openFDA drug label API (api.fda.gov/drug/label.json); quotes are verbatim label text',
  disclaimer: 'Quotes are for prompting a conversation with a pharmacist or doctor. They are not medical advice.',
  rules,
}, null, 2));
console.log(`\nWrote ${rules.length} rules to data/rules.json${misses.length ? ` (missed: ${misses.join(', ')})` : ''}`);
