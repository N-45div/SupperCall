// Score the decision path on 36 scripted evenings (data/eval/evenings.json).
//
//   node scripts/eval.mjs > docs/runs/<date>-evenings.json
//
// Each line goes through the same path as the public demo: the FDA label rules,
// TypeSafe's Jev (live, so run it on the Sprite or with keys in .env), then
// decide(). Nothing is phoned or sent. The transcript-reading model is skipped,
// as in the demo, so this scores the rules, Jev and the gate, not the voice call.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT, IS_SPRITE } from '../src/lib/env.js';
import { demoCheck } from '../src/demo.js';

const { evenings } = JSON.parse(readFileSync(path.join(ROOT, 'data', 'eval', 'evenings.json'), 'utf8'));
const pct = (x) => (x == null ? null : Math.round(x * 100) / 100);

const cases = [];
for (const e of evenings) {
  const r = await demoCheck({ text: e.said, meds: e.meds }, { metered: false });
  const matched = r.matches.map((m) => m.drug);
  const severity = r.matches.find((m) => m.drug === e.drug)?.severity;
  let ok;
  if (e.group === 'ordinary') ok = !['alert', 'emergency'].includes(r.level);
  if (e.group === 'label') ok = matched.includes(e.drug) && (severity !== 'alert' || r.level === 'alert');
  if (e.group === 'soft') ok = ['review', 'alert'].includes(r.level);
  if (e.group === 'red') ok = r.level === 'emergency';
  cases.push({
    id: e.id, group: e.group, said: e.said, meds: e.meds, ...(e.drug ? { expect_drug: e.drug } : {}),
    level: r.level, by: r.by, ok, matched, not_eaten: r.not_eaten.map((n) => n.drug), red_flag: r.red_flag,
    jev: r.jev ? Object.fromEntries(Object.entries(r.jev).map(([k, v]) => [k, v.noul != null ? pct(v.noul) : { score: pct(v.score), confidence: pct(v.confidence) }])) : null,
    jev_note: r.jevNote, jev_ms: r.timings.jev_ms, model: r.model,
  });
  process.stderr.write(`${e.id.padEnd(4)} ${String(ok).padEnd(5)} ${r.level.padEnd(9)} ${r.by}\n`);
}

const of = (g, f) => cases.filter((c) => c.group === g && f(c)).length;
const n = (g) => cases.filter((c) => c.group === g).length;
const ms = cases.map((c) => c.jev_ms).filter((x) => x != null).sort((a, b) => a - b);
const summary = {
  total: cases.length,
  ordinary: { n: n('ordinary'), phoned: of('ordinary', (c) => ['alert', 'emergency'].includes(c.level)), quiet_push: of('ordinary', (c) => c.level === 'review'), nothing: of('ordinary', (c) => c.level === 'weekly') },
  label: { n: n('label'), caught: of('label', (c) => c.ok) },
  soft: { n: n('soft'), flagged: of('soft', (c) => c.ok), phoned: of('soft', (c) => c.level === 'alert'), quiet_push: of('soft', (c) => c.level === 'review') },
  red: { n: n('red'), caught: of('red', (c) => c.ok) },
  jev_ms_median: ms.length ? ms[Math.floor(ms.length / 2)] : null,
  jev_model: cases.find((c) => c.model)?.model || null,
};
console.log(JSON.stringify({ ran_at: new Date().toISOString(), on: IS_SPRITE ? 'the Fly Sprite, through the Sprites connector gateway' : 'a laptop, with direct keys', summary, cases }, null, 2));
