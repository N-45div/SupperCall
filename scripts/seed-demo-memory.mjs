// Seed the public demo's memory: made-up notes from Ruth's Thanksgiving week,
// saved to their own Pinecone namespace (demo-ruth), never her real one.
//
//   node scripts/seed-demo-memory.mjs     (on the Sprite, after a deploy)
//
// Notes hold her day and her own words, never medicine facts, like real ones.
import { saveNotes, DEMO_NS } from '../src/memory.js';

const P = { elder_name: 'Ruth', timezone: 'America/Los_Angeles' };
const day = (d, h = 18) => new Date(Date.UTC(2026, 10, d, h + 8, 0)).toISOString(); // 6 pm in Oakland
const NOTES = [
  [23, 'summary', 'Ruth went to church and sang in the choir. Edna gave her a lift home, and they had soup together.'],
  [24, 'concern', 'Ruth said: her knee hurt after kneeling in the garden all morning.'],
  [24, 'day', 'Ruth ate 3 meals (oatmeal, a tuna sandwich, chicken and rice). Appetite good. Mood good.'],
  [25, 'summary', 'Ruth planted garlic for the spring and talked about her tomatoes.'],
  [25, 'concern', 'Ruth said: Joan, her neighbour, is away visiting her sister until Friday.'],
  [26, 'summary', 'Ruth baked a pumpkin pie and said Maya and the grandchildren are coming for Thanksgiving.'],
  [27, 'summary', 'Thanksgiving: Maya and the grandchildren came for dinner. Ruth said it was the best day in months.'],
  [28, 'concern', "Ruth said: it's been quiet since everyone went home."],
  [28, 'fridge', "Ruth's fridge looked half full: leftover turkey, cranberry sauce and pie."],
  [29, 'day', 'Ruth ate 1 meal (leftover turkey). Appetite poor. Mood low.'],
  [29, 'concern', 'Ruth said: her hearing aid battery keeps running out, so the TV is too quiet.'],
];

const notes = NOTES.map(([d, kind, text], i) => ({ id: `demo-${d}-${kind}-${i}`, kind, text, source: `demo-call-${d}${kind === 'fridge' ? '-fridge' : ''}`, at: day(d) }));
const r = await saveNotes(notes, P, DEMO_NS);
console.log(DEMO_NS, r);
if (r.by !== 'pinecone') process.exit(1);
