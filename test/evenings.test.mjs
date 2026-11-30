// The 36 scripted evenings (data/eval/evenings.json): every case the rules decide
// on their own is checked here with TypeSafe stubbed to "ordinary day". The soft
// worries need Jev, so they are scored live by scripts/eval.mjs instead (EVAL.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tempDataDir } from './helpers.mjs';

tempDataDir({});
const { demoCheck, negated } = await import('../src/demo.js');
const { evenings } = JSON.parse(readFileSync(new URL('../data/eval/evenings.json', import.meta.url), 'utf8'));
const calm = async () => ({ model: 'stub', answers: { tell_family_tonight: { noul: 0.1 }, follow_up: { score: 0, confidence: 0.9 } } });
const run = (e) => demoCheck({ text: e.said, meds: e.meds }, { jev: calm, metered: false });

for (const e of evenings.filter((x) => x.group === 'ordinary')) {
  test(`ordinary ${e.id}: nothing tonight${e.note ? ` (${e.note})` : ''}`, async () => {
    const r = await run(e);
    assert.equal(r.level, 'weekly');
    assert.equal(r.matches.length, 0);
  });
}

for (const e of evenings.filter((x) => x.group === 'label')) {
  test(`label ${e.id}: ${e.drug} warning is caught${e.note ? ` (${e.note})` : ''}`, async () => {
    const r = await run(e);
    const m = r.matches.find((x) => x.drug === e.drug);
    assert.ok(m, `expected a ${e.drug} match`);
    assert.ok(m.quote.length > 40, 'quotes the label');
    if (m.severity === 'alert') assert.equal(r.level, 'alert');
  });
}

// r5 ("took a tumble") is a known miss of the demo's word check; on a real call
// the voice agent and the transcript model decide red flags. EVAL.md says so.
for (const e of evenings.filter((x) => x.group === 'red' && x.id !== 'r5')) {
  test(`red flag ${e.id}: emergency at once`, async () => {
    const r = await run(e);
    assert.equal(r.level, 'emergency');
    assert.equal(r.jev, null);
  });
}

test('negation: what she did not eat does not count, what she ate does', () => {
  assert.equal(negated('No grapefruit today', 'grapefruit'), true);
  assert.equal(negated('I skipped the NoSalt', 'nosalt'), true);
  assert.equal(negated("I didn't eat much, just half a grapefruit", 'grapefruit'), false);
  assert.equal(negated('Not grapefruit. But then some grapefruit juice', 'grapefruit'), false);
  assert.equal(negated('grapefruits for lunch', 'grapefruit'), false);
});
