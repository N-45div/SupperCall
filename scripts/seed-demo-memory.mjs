// Seed the public demo's memory: made-up notes from Ruth's Thanksgiving week,
// saved to their own Pinecone namespace (demo-ruth), never her real one. One
// diet checkpoint per evening, then the week is read back and rolled up into its
// "week so far" note, exactly as the pipeline does after a call.
//
//   node scripts/seed-demo-memory.mjs     (on the Sprite, after a deploy)
//
// Notes hold her day and her own words, never medicine facts, like real ones.
import { saveNotes, updateWeek, DEMO_NS } from '../src/memory.js';
import { DEMO_NOW } from '../src/demo.js';

const P = { elder_name: 'Ruth', timezone: 'America/Los_Angeles' };
const day = (d, h = 18) => new Date(Date.UTC(2026, 10, d, h + 8, 0)).toISOString(); // 6 pm in Oakland
const ate = (n, foods, appetite, mood) => [`Ruth ate ${n} meal${n === 1 ? '' : 's'} (${foods}). Appetite ${appetite}. Mood ${mood}.`, { meals: n, appetite }];
const NOTES = [
  [23, 'summary', 'Ruth went to church and sang in the choir. Edna gave her a lift home, and they had soup together.'],
  [23, 'day', ...ate(3, 'oatmeal, soup with Edna, baked chicken', 'good', 'good')],
  [24, 'concern', 'Ruth said: her knee hurt after kneeling in the garden all morning.'],
  [24, 'day', ...ate(3, 'oatmeal, a tuna sandwich, chicken and rice', 'good', 'good')],
  [25, 'summary', 'Ruth planted garlic for the spring and talked about her tomatoes.'],
  [25, 'concern', 'Ruth said: Joan, her neighbour, is away visiting her sister until Friday.'],
  [25, 'day', ...ate(3, 'toast and an egg, vegetable soup, meatloaf', 'good', 'good')],
  [26, 'summary', 'Ruth baked a pumpkin pie and said Maya and the grandchildren are coming for Thanksgiving.'],
  [26, 'day', ...ate(2, 'a muffin, a big bowl of stew', 'good', 'good')],
  [27, 'summary', 'Thanksgiving: Maya and the grandchildren came for dinner. Ruth said it was the best day in months.'],
  [27, 'day', ...ate(3, 'pancakes, turkey, stuffing and pie', 'good', 'good')],
  [28, 'concern', "Ruth said: it's been quiet since everyone went home."],
  [28, 'fridge', "Ruth's fridge looked half full: leftover turkey, cranberry sauce and pie."],
  [28, 'day', ...ate(2, 'leftover turkey, a slice of pie', 'fair', 'okay')],
  [29, 'day', ...ate(1, 'leftover turkey', 'poor', 'low')],
  [29, 'concern', 'Ruth said: her hearing aid battery keeps running out, so the TV is too quiet.'],
];

// The first seeding used these ids; keeping them means a re-run updates notes in place.
const FIRST = ['23-summary', '24-concern', '24-day', '25-summary', '25-concern', '26-summary', '27-summary', '28-concern', '28-fridge', '29-day', '29-concern'];
const idFor = (d, kind) => { const i = FIRST.indexOf(`${d}-${kind}`); return i >= 0 ? `demo-${d}-${kind}-${i}` : `demo-${d}-${kind}`; };
const notes = NOTES.map(([d, kind, text, fields]) => ({ id: idFor(d, kind), kind, text, ...(fields ? { fields } : {}), source: `demo-call-${d}${kind === 'fridge' ? '-fridge' : ''}`, at: day(d) }));
const saved = await saveNotes(notes, P, DEMO_NS);
console.log(DEMO_NS, saved);
if (saved.by !== 'pinecone') process.exit(1);
await new Promise((r) => setTimeout(r, 12_000)); // let Pinecone index them before reading the week back
const week = await updateWeek({ p: P, now: DEMO_NOW, ns: DEMO_NS });
console.log(week.note || week.error, '\n', week.text);
console.log((week.days || []).map((d) => `${d.weekday} ${d.meals ?? '-'}`).join(' · '));
