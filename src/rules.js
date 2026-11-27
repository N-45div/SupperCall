// Deterministic food–drug checks. No LLM in here: the agent may only read back
// what this returns, and every fact is a verbatim FDA label quote.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/env.js';

const { rules } = JSON.parse(readFileSync(path.join(ROOT, 'data', 'rules.json'), 'utf8'));

const norm = (s) => ` ${String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;

// "grapefruit" matches "half a grapefruit" and "grapefruits", not "grapefruitless".
function mentions(text, food) {
  const t = norm(text);
  const f = norm(food).trim();
  return t.includes(` ${f} `) || t.includes(` ${f}s `) || t.includes(` ${f}es `);
}

const activeMeds = (meds) =>
  new Set(meds.filter((m) => m.approved !== false).map((m) => m.name.toLowerCase().trim()));

function toMatch(rule, trigger) {
  return {
    rule_id: rule.id,
    drug: rule.drug,
    severity: rule.severity, // "alert" → family is told; "note" → goes in the weekly report
    trigger,
    say: rule.say,
    label_quote: rule.label.quote,
    label_url: rule.label.url,
    pharmacist_question: rule.question,
  };
}

// Foods she mentioned on the call, checked against her approved meds.
export function checkFoods(text, meds) {
  const mine = activeMeds(meds);
  const out = [];
  for (const rule of rules) {
    if (rule.kind !== 'food' || !mine.has(rule.drug)) continue;
    const food = rule.foods.find((f) => mentions(text, f));
    if (food) out.push(toMatch(rule, food));
  }
  return out;
}

// Intake patterns from the post-call summary: barely ate / barely drank.
export function checkIntake({ meals_eaten, fluids_cups, appetite } = {}, meds) {
  const mine = activeMeds(meds);
  const lowFood = (typeof meals_eaten === 'number' && meals_eaten <= 1) || appetite === 'poor';
  const lowFluids = typeof fluids_cups === 'number' && fluids_cups < 4;
  const out = [];
  for (const rule of rules) {
    if (rule.kind !== 'intake' || !mine.has(rule.drug)) continue;
    if (rule.pattern === 'low_food' && lowFood) out.push(toMatch(rule, `ate ${meals_eaten ?? '?'} meal(s), appetite ${appetite ?? '?'}`));
    if (rule.pattern === 'low_fluids' && lowFluids) out.push(toMatch(rule, `about ${fluids_cups} cups of fluid`));
  }
  return out;
}

// Every rule for one medicine (by generic name), for the draft cards in Box.
export const rulesFor = (drug) => rules.filter((r) => r.drug === String(drug).toLowerCase().trim());

export const ruleCount = rules.length;
