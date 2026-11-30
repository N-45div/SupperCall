// The talking fridge. Every week or so the family photographs her fridge on
// the family page. The photo is read on the Sprite by the local Ollama model,
// so it never leaves the machine. TypeSafe's Jev weighs what is there together
// with her recent evening calls. If she may be running low on food, Apify
// finds senior lunch programs and food banks near her, a Pushover note goes
// out, and her fridge phones the family in its own voice to say so.
//
// While a check runs, the family page polls /fridge/status, which shows each
// step and also keeps the Sprite awake until the check is done.
import { mkdirSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { config } from './lib/env.js';
import { connected } from './lib/connectors.js';
import { profile, readJson, writeJson, listCalls, logEvent } from './lib/store.js';
import { chatJson, ollamaTarget, describeTarget } from './ollama.js';
import { askJev, pct } from './gate.js';
import { findMeals, ratingText, bestRated } from './places.js';
import { callFamily } from './family.js';
import { push, statusLink } from './notify.js';
import { saveNotes, notesFromFridge } from './memory.js';

export const FULLNESS = ['empty', 'nearly empty', 'half full', 'well stocked'];

const FRIDGE_PROMPT = `This is a photo of the inside of an older woman's fridge, taken by her family.
List only the food and drink you can clearly see. Do not guess. Do not copy any names, addresses or other personal details.
Then judge how much of the shelf space has food or drink on it:
- "empty": nothing at all, or only sauces and condiments
- "nearly empty": mostly bare shelves, with just a few items
- "half full": about half of the shelf space is used
- "well stocked": most of the shelves have food on them
Reply with one JSON object:
{ "is_fridge": true or false (is this the inside of a fridge?),
  "items": ["short names of the foods and drinks you can see, e.g. milk, 2 eggs, half a lemon"],
  "fresh_food": true or false (any fruit, vegetables, meat, fish, eggs, cheese or ready meals),
  "fullness": "empty", "nearly empty", "half full" or "well stocked" }`;

export function validateFridge(x) {
  if (typeof x.is_fridge !== 'boolean' || typeof x.fresh_food !== 'boolean') return 'is_fridge and fresh_food must be true or false';
  if (!Array.isArray(x.items) || x.items.some((i) => typeof i !== 'string')) return 'items must be a list of strings';
  if (!FULLNESS.includes(x.fullness)) return `fullness must be one of: ${FULLNESS.join(', ')}`;
  return null;
}

// What TypeSafe's Jev is asked about a fridge photo.
export const FRIDGE_QUESTIONS = {
  tell_family: {
    type: 'noul',
    instructions: 'Should her family be phoned about her food this week, with a few senior lunch programs and food banks near her?',
    criteria: {
      true: 'Her fridge is empty or nearly empty, has little real food in it, or she has been eating very little on her calls.',
      false: 'She has enough food in for the next few days and has been eating about as usual.',
    },
  },
  running_low: { type: 'noul', instructions: 'Does her fridge look too bare to make proper meals for the next few days?' },
  eating_less: { type: 'noul', instructions: 'From her recent calls, has she been eating less than she should?' },
};

// ---------------------------------------------------------------- storage
const ID = /^fridge-\d+$/;
const dir = () => path.join(config.dataDir, 'fridge');
const file = (id) => path.join('fridge', `${id}.json`);
export const getCheck = (id) => (ID.test(String(id)) ? readJson(file(id)) : null);
export const photoPath = (id) => (ID.test(String(id)) ? path.join(dir(), `${id}.jpg`) : null);
function saveCheck(id, patch) {
  const merged = { ...getCheck(id), ...patch, updated_at: new Date().toISOString() };
  writeJson(file(id), merged);
  return merged;
}
export function listChecks() {
  if (!existsSync(dir())) return [];
  return readdirSync(dir()).filter((f) => ID.test(f.replace(/\.json$/, '')) && f.endsWith('.json'))
    .map((f) => readJson(path.join('fridge', f)))
    .sort((a, b) => String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));
}

// ---------------------------------------------------------------- context
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const listOf = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

function recentCalls(days = 7) {
  const since = Date.now() - days * 24 * 3600 * 1000;
  return listCalls().filter((c) => c.facts && Date.parse(c.started_at || c.updated_at) >= since).slice(0, 7);
}

function callLine(c) {
  const f = c.facts;
  const bits = [
    f.meals_eaten != null && `${f.meals_eaten} meal${f.meals_eaten === 1 ? '' : 's'}`,
    f.appetite && f.appetite !== 'unknown' && `appetite ${f.appetite}`,
    f.foods_mentioned && `mentioned ${f.foods_mentioned}`,
  ].filter(Boolean);
  return `${String(c.started_at || c.updated_at).slice(0, 10)}: ${bits.join('; ') || 'no food details'}`;
}

export function fridgeState(read, calls, p) {
  return [
    `${p.elder_name} is an older adult who lives alone. Her family photographed the inside of her fridge today.`,
    `Seen in the fridge: ${read.items.join(', ') || 'nothing'}.`,
    `How full it looks: ${read.fullness}. Any fresh food (fruit, vegetables, meat, fish, eggs, cheese or ready meals): ${read.fresh_food ? 'yes' : 'no'}.`,
    calls.length ? `Her evening check-in calls this week:\n${calls.map(callLine).join('\n')}` : 'No evening check-in calls on record this week.',
  ].join('\n');
}

// Returns { level: 'tell' | 'note' | 'fine', by, reasons[] }.
//   tell → find places near her, push, and her fridge phones the family
//   note → a quiet push: worth a look (no call)
//   fine → shown on the family page only
export function decideFridge({ read, jev = null }) {
  const a = jev?.answers;
  if (a) {
    const tell = a.tell_family?.noul ?? 0;
    const flags = ['running_low', 'eating_less'].filter((k) => (a[k]?.noul ?? 0) >= 0.6).map((k) => `${k.replace('_', ' ')} (${pct(a[k].noul)})`);
    if (tell >= 0.6) return { level: 'tell', by: 'TypeSafe Jev', reasons: [`phone the family (${pct(tell)})`, ...flags] };
    if (tell >= 0.35) return { level: 'note', by: 'TypeSafe Jev', reasons: [`unsure: phone the family ${pct(tell)}`, ...flags] };
    return { level: 'fine', by: 'TypeSafe Jev', reasons: [`enough food in (phone the family ${pct(tell)})`] };
  }
  const by = 'fallback rules (TypeSafe not connected)';
  if (['empty', 'nearly empty'].includes(read.fullness)) return { level: 'tell', by, reasons: [`fridge looks ${read.fullness}`] };
  if (!read.fresh_food) return { level: 'note', by, reasons: ['no fresh food seen'] };
  return { level: 'fine', by, reasons: ['enough food in'] };
}

// ---------------------------------------------------------------- words
const LOOK = { empty: 'empty', 'nearly empty': 'nearly empty', 'half full': 'a bit thin', 'well stocked': 'fairly full' };

function mealsLine(calls, name) {
  const meals = calls.map((c) => c.facts.meals_eaten).filter(Number.isFinite);
  if (!meals.length) return null;
  const avg = Math.round((meals.reduce((a, b) => a + b, 0) / meals.length) * 2) / 2;
  return `And on her last ${meals.length === 1 ? 'call' : `${meals.length} calls`}, ${name} said she'd had about ${avg} meal${avg === 1 ? '' : 's'} a day.`;
}

// The opening the family hears, in the fridge's voice. Built here; the agent
// only reads it and then answers from the notes.
export function fridgeMessage(check, calls, p = profile()) {
  const name = p.elder_name;
  const { items, fullness } = check.read;
  const places = check.places?.places || [];
  const [first] = places;
  const bare = ['empty', 'nearly empty'].includes(fullness);
  return [
    `Hi ${p.family_name}, it's ${name}'s fridge. Well, it's Supper Call, the automated helper you set up, speaking for her fridge.`,
    `I'm looking ${LOOK[fullness]} this week${items.length ? `: ${bare ? 'just ' : ''}${listOf(items.slice(0, 4))}` : ''}.`,
    mealsLine(calls, name),
    first && `There's ${first.name} near her${first.kind ? `, a ${first.kind.toLowerCase()}` : ''}, at ${first.address}.`,
    first && (places.length > 1
      ? `I've put it and ${places.length - 1} more place${places.length === 2 ? '' : 's'}, with phone numbers, on the Supper Call page.`
      : 'Its phone number is on the Supper Call page.'),
    !first && `I couldn't look up lunch programs near her just now, so maybe give her a ring.`,
    'Any questions?',
  ].filter(Boolean).join(' ');
}

// What the fridge line knows: the only facts it may use.
export function fridgeNotes(check, calls, p = profile()) {
  const r = check.read;
  const places = check.places?.places || [];
  return [
    `Fridge photo taken ${check.at.slice(0, 10)}. Seen: ${r.items.join(', ') || 'nothing'}. It looks ${r.fullness}. Fresh food: ${r.fresh_food ? 'yes' : 'no'}.`,
    ...calls.map((c) => `Her evening call on ${callLine(c)}`),
    `Why the fridge is calling: ${check.decision.reasons.join('; ')}.`,
    ...places.map((x) => `Place near ${p.elder_name}: ${x.name}${x.kind ? ` (${x.kind})` : ''}, ${x.address}${x.phone ? `, phone ${x.phone}` : ''}${ratingText(x) ? `, ${ratingText(x)}` : ''}${x.hours.length ? `. Hours: ${x.hours.join('; ')}` : ''}.`),
    bestRated(places) && `Best rated on Google of these: ${bestRated(places).name}, ${ratingText(bestRated(places))}. Ratings are other people's reviews, not a check of the meals.`,
    places.length
      ? `These come from a Google Maps search for "senior lunch program" and "food bank" near ${check.places.area}. Whether a meal is free, and who can go, is up to each place: call them to check.`
      : 'No places near her were found this time.',
  ].filter(Boolean).join('\n');
}

// The Pushover note.
export function fridgeAlert(check, p = profile()) {
  const r = check.read;
  const places = check.places?.places || [];
  const link = statusLink();
  return {
    title: check.decision.level === 'tell' ? `${p.elder_name}'s fridge looks ${LOOK[r.fullness]}` : `${p.elder_name}'s fridge: worth a look`,
    message: [
      `Seen: ${esc(r.items.join(', ') || 'nothing')}.`,
      places.length && `<b>Near her:</b>\n${places.slice(0, 3).map((x) => `${esc(x.name)}, ${esc(x.address)}${x.phone ? `, ${esc(x.phone)}` : ''}`).join('\n')}`,
      `<i>Why: ${esc(check.decision.reasons.join('; '))}</i>`,
    ].filter(Boolean).join('\n\n'),
    ...(link ? { url: `${link}#fridge` } : {}),
    urlTitle: 'See her fridge',
  };
}

// ---------------------------------------------------------------- the check
// Step 1, while the family waits: read the photo. Throws { status: 422 } when
// it isn't a fridge, so the page can say so.
export async function startCheck(image) {
  const target = await ollamaTarget('vision');
  if (!target) throw new Error('No Ollama model is available to read the photo.');
  let used = target; let hedged = false;
  const read = await chatJson({
    kind: 'vision', prompt: FRIDGE_PROMPT, images: [image.toString('base64')], validate: validateFridge,
    onAnswer: (t, info) => { used = t; hedged = info.hedged; },
  });
  if (!read.is_fridge) throw Object.assign(new Error("That doesn't look like the inside of a fridge. Open the door wide and try again."), { status: 422 });
  const id = `fridge-${Date.now()}`;
  mkdirSync(dir(), { recursive: true });
  writeFileSync(photoPath(id), image);
  const items = [...new Set(read.items.map((s) => clean(s, 40)).filter(Boolean))].slice(0, 12);
  // A small model can list two things and still call the fridge half full;
  // its own list wins.
  const fullness = items.length <= 2 && FULLNESS.indexOf(read.fullness) > 1 ? 'nearly empty' : read.fullness;
  const check = saveCheck(id, {
    id,
    at: new Date().toISOString(),
    stage: 'read',
    done: false,
    read: { items, fresh_food: read.fresh_food, fullness },
    steps: { read: { by: 'ollama', model: describeTarget(used), ...(hedged ? { note: 'the Sprite\'s model was slow, so Ollama Cloud joined through the connector' } : {}) } },
  });
  logEvent('fridge.read', { id, fullness, said: read.fullness, items: items.length, where: used.where, hedged });
  return check;
}

// Steps 2-4, in the background: TypeSafe, Apify, tell the family. One run per
// check at a time; calling it again joins the run (or resumes one the Sprite
// slept through).
const running = new Map();
export function finishCheck(id, p) {
  if (!running.has(id)) {
    running.set(id, runFinish(id, p)
      .catch((err) => {
        logEvent('fridge.failed', { id, message: err.message.slice(0, 200) });
        return saveCheck(id, { stage: 'failed', done: true, error: err.message.slice(0, 200) });
      })
      .finally(() => running.delete(id)));
  }
  return running.get(id);
}

async function runFinish(id, p = profile()) {
  let check = getCheck(id);
  if (!check || check.done) return check;
  const steps = { ...check.steps };
  const calls = recentCalls();

  // 2. Does the family need to hear about it? Jev weighs the fridge and her calls.
  check = saveCheck(id, { stage: 'typesafe' });
  let jev = null;
  if (await connected('typesafe')) {
    try {
      jev = await askJev(fridgeState(check.read, calls, p), FRIDGE_QUESTIONS);
      steps.gate = { by: 'typesafe', model: jev.model };
    } catch (err) { steps.gate = { by: 'fallback rules', error: err.message.slice(0, 160) }; }
  } else steps.gate = { by: 'fallback rules', note: 'TypeSafe not connected' };
  const decision = decideFridge({ read: check.read, jev });
  check = saveCheck(id, { jev, decision, steps, stage: decision.level === 'tell' ? 'apify' : 'notify' });

  // 3. Lunch programs and food banks near her.
  let places = null;
  if (decision.level === 'tell') {
    if (await connected('apify')) {
      try {
        places = await findMeals(p.home_area);
        steps.places = { by: 'apify', note: places.cached ? "this week's search" : `${places.places.length} places near ${places.area}` };
      } catch (err) { steps.places = { by: 'none', error: err.message.slice(0, 160) }; }
    } else steps.places = { by: 'none', note: 'Apify not connected' };
    check = saveCheck(id, { places, steps, stage: 'notify' });
  }

  // 4. Tell the family: a push, and for 'tell' the fridge phones them.
  const pushed = decision.level === 'fine' ? null : await push({ level: decision.level === 'tell' ? 'alert' : 'review', ...fridgeAlert(check, p) });
  const alert = decision.level === 'tell'
    ? await callFamily({ level: 'fridge', line: 'fridge', message: fridgeMessage(check, calls, p), notes: fridgeNotes(check, calls, p) }, p)
    : null;
  const told = [pushed?.sent && 'pushover', alert?.sent && 'fridge call'].filter(Boolean);
  const missed = [pushed && !pushed.sent && `push: ${pushed.reason}`, alert && !alert.sent && `call: ${alert.reason}`].filter(Boolean);
  steps.notify = decision.level === 'fine'
    ? { by: 'none', note: 'nothing to tell' }
    : { by: told.join(' + ') || 'none', ...(missed.length ? { note: missed.join('; ') } : {}) };
  steps.memory = await saveNotes(notesFromFridge(check, p), p);
  check = saveCheck(id, { push: pushed, alert, steps, stage: 'done', done: true, done_at: new Date().toISOString() });
  logEvent('fridge.checked', { id, level: decision.level, by: decision.by, places: places?.places?.length ?? 0, told });
  return check;
}
