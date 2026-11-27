// Pill-bottle photos in Box → draft medicine cards → family approval.
//
// A photo is read by an Ollama vision model, the name is checked against
// RxNorm (NLM's drug vocabulary) to get the generic ingredient, and a draft card
// lands in "Needs your OK" listing what her labels say to watch. Nothing is
// used on a call until a family member moves the card to "Approved medicines".
import { readJson, writeJson, runtime, profile, logEvent } from './lib/store.js';
import { chatJson, VISION_MODEL } from './ollama.js';
import { listFolder, download, upload, boxFolders } from './box.js';
import { rulesFor } from './rules.js';

const IMAGE = /\.(jpe?g|png|heic|webp)$/i;

const BOTTLE_PROMPT = `This is a photo of a prescription or pharmacy medicine label, taken by a family member.
Read only what is printed. Do not guess. Do not copy the patient's name, address or prescription number.
Reply with one JSON object:
{ "is_medicine_label": true or false,
  "drug_name": "the medicine name as printed, e.g. Simvastatin or Zocor", or null,
  "strength": "e.g. 20 mg", or null,
  "directions": "the directions as printed, e.g. Take 1 tablet by mouth every evening", or null,
  "legible": true or false }`;

export function validateBottle(x) {
  if (typeof x.is_medicine_label !== 'boolean' || typeof x.legible !== 'boolean') return 'is_medicine_label and legible must be true or false';
  for (const k of ['drug_name', 'strength', 'directions']) if (x[k] !== null && typeof x[k] !== 'string') return `${k} must be a string or null`;
  return null;
}

export async function readBottle(image) {
  return chatJson({ model: VISION_MODEL, prompt: BOTTLE_PROMPT, images: [image.toString('base64')], validate: validateBottle });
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

export function draftCard({ photo, bottle, ingredient }) {
  const name = ingredient?.name || bottle.drug_name?.toLowerCase() || 'unknown';
  const watch = rulesFor(name);
  return [
    `Medicine: ${name}`,
    `Strength: ${bottle.strength || ''}`,
    `When: ${whenFromDirections(bottle.directions || '')}`,
    '',
    `Read from the photo "${photo}": ${bottle.drug_name || '?'} ${bottle.strength || ''}. Directions: ${bottle.directions || 'not legible'}.`,
    ingredient ? `RxNorm says this is ${ingredient.name} (RxCUI ${ingredient.rxcui}).` : 'RxNorm could not confirm this name. Please check it.',
    '',
    watch.length ? 'Supper Call will watch for these on her calls, quoting her FDA label:' : 'None of Supper Call\'s food rules apply to this medicine.',
    ...watch.map((r) => `- ${r.kind === 'food' ? r.foods.slice(0, 4).join(', ') : r.pattern.replace('_', ' ')}: "${r.label.quote}" (${r.label.url})`),
    '',
    'To turn this on, move this file to "3. Approved medicines".',
    'If anything above is wrong, fix the Medicine, Strength and When lines first.',
  ].join('\n');
}

export function parseCard(text) {
  const line = (k) => (String(text).match(new RegExp(`^${k}:[ \\t]*(.*)$`, 'mi'))?.[1] || '').trim();
  const name = line('Medicine').toLowerCase();
  return name && name !== 'unknown' ? { name, dose: line('Strength'), when: line('When'), approved: true, source: 'box' } : null;
}

// New photos → draft cards. Returns what was done, for the tick log.
async function draftNewPhotos(folders, state) {
  const drafted = [];
  for (const f of await listFolder(folders.photos)) {
    if (f.type !== 'file' || !IMAGE.test(f.name) || state.seen[f.id]) continue;
    state.seen[f.id] = true; // one attempt per photo, even if it fails
    try {
      const bottle = await readBottle(await download(f.id));
      if (!bottle.is_medicine_label || !bottle.legible || !bottle.drug_name) {
        drafted.push({ photo: f.name, skipped: 'not a legible medicine label' });
        continue;
      }
      const ingredient = await toIngredient(`${bottle.drug_name} ${bottle.strength || ''}`.trim()).catch(() => null);
      const card = draftCard({ photo: f.name, bottle, ingredient });
      const title = `${ingredient?.name || bottle.drug_name.toLowerCase()} ${bottle.strength || ''}`.trim();
      await upload(`${title}.txt`, folders.drafts, card);
      drafted.push({ photo: f.name, draft: title });
      logEvent('box.drafted', { photo: f.name, draft: title });
    } catch (err) {
      drafted.push({ photo: f.name, error: err.message.slice(0, 160) });
    }
  }
  return drafted;
}

// Cards in "Approved medicines" become her medicine list.
async function syncApproved(folders, state) {
  const cards = (await listFolder(folders.approved)).filter((f) => f.type === 'file' && /\.txt$/i.test(f.name));
  if (!cards.length && !state.ever_approved) return null; // Box not in use yet: keep the profile's list
  const meds = [];
  for (const f of cards) {
    const cached = state.cards[f.id];
    const med = cached?.modified_at === f.modified_at ? cached.med : parseCard((await download(f.id)).toString('utf8'));
    state.cards[f.id] = { modified_at: f.modified_at, med };
    if (med) meds.push({ ...med, box_file_id: f.id });
  }
  state.ever_approved = true;
  const p = profile();
  const before = JSON.stringify(p.meds.map((m) => m.name).sort());
  writeJson('profile.json', { ...p, meds });
  const after = JSON.stringify(meds.map((m) => m.name).sort());
  if (before !== after) logEvent('box.meds_updated', { meds: meds.map((m) => m.name) });
  return meds.map((m) => m.name);
}

export async function syncBox() {
  const folders = boxFolders();
  if (!folders) return { skipped: 'Box folders not set up (node scripts/box.mjs setup)' };
  const state = { seen: {}, cards: {}, ...readJson('box-state.json', {}) };
  try {
    const drafted = await draftNewPhotos(folders, state);
    const approved = await syncApproved(folders, state);
    return { drafted, approved };
  } finally {
    writeJson('box-state.json', state);
    runtime.set({ box: { ...runtime.get().box, last_sync: new Date().toISOString() } });
  }
}
