// The weekly report: a plain Markdown file in the family's Box folder with each
// day at a glance, every label warning (quoted, with its FDA link), the
// questions to take to her pharmacist, and why each alert was or wasn't sent.
import { listCalls, profile, readJson, writeJson, runtime, logEvent } from './lib/store.js';
import { connected } from './lib/connectors.js';
import { upload, boxFolders } from './box.js';
import { localNow } from './schedule.js';

const DAY = 86_400_000;
const LEVEL = { emergency: 'Emergency: family paged', alert: 'Family told that night', review: 'Flagged for a human read', weekly: 'Weekly report only' };

// Monday–Sunday week containing `date` (YYYY-MM-DD), as a list of dates.
export function weekOf(date) {
  const d = new Date(`${date}T12:00:00Z`);
  const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY);
  return Array.from({ length: 7 }, (_, i) => new Date(monday.getTime() + i * DAY).toISOString().slice(0, 10));
}

const label = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const cell = (v) => (v === null || v === undefined || v === '' || v === 'unknown' ? '–' : String(v).replace(/\|/g, '/'));

export function buildReport(date, { calls = listCalls(), p = profile() } = {}) {
  const tz = p.timezone || 'UTC';
  const days = weekOf(date);
  const callDay = (c) => localNow(new Date(c.started_at || c.placed_at || c.updated_at), tz).date;
  const week = calls.filter((c) => c.outcome && days.includes(callDay(c)));
  const byDay = Object.fromEntries(days.map((d) => [d, week.filter((c) => callDay(c) === d)]));

  const rows = days.map((d) => {
    const done = byDay[d].find((c) => c.outcome === 'completed');
    if (!done) return `| ${label(d)} | ${byDay[d].length ? 'no answer' : 'no call'} | | | | | |`;
    const f = done.facts || {};
    return `| ${label(d)} | ${cell(f.meals_eaten)} | ${f.fluids_cups != null ? `~${f.fluids_cups} cups` : '–'} | ${cell(f.meds_taken)} | ${cell(f.appetite)} | ${cell(f.mood)} | ${done.decision ? LEVEL[done.decision.level] : '–'} |`;
  });

  const findings = new Map();
  for (const c of week) for (const f of c.findings || []) {
    const e = findings.get(f.rule_id) || { ...f, days: new Set() };
    e.days.add(label(callDay(c)).split(',')[0]);
    findings.set(f.rule_id, e);
  }
  const answered = days.filter((d) => byDay[d].some((c) => c.outcome === 'completed')).length;
  const called = days.filter((d) => byDay[d].length).length;
  const decisions = week.filter((c) => c.decision && c.decision.level !== 'weekly');
  const concerns = week.map((c) => c.facts?.concerns).filter((s) => s && s.trim());

  return [
    `# Supper Call: ${p.elder_name}, week of ${label(days[0])}`,
    '',
    `${answered} of ${called} calls answered this week.`,
    '',
    '| Day | Meals | Drinks | Medicines | Appetite | Mood | Alert |',
    '|---|---|---|---|---|---|---|',
    ...rows,
    '',
    '## Medicine label warnings',
    '',
    ...(findings.size
      ? [...findings.values()].map((f) => `- **${f.drug}** and ${f.trigger} (${[...f.days].join(', ')}). Her label says: “${f.label_quote}” [FDA label](${f.label_url})`)
      : ['None this week.']),
    '',
    '## Questions for her pharmacist',
    '',
    ...(findings.size ? [...new Set([...findings.values()].map((f) => f.pharmacist_question))].map((q, i) => `${i + 1}. ${q}`) : ['None this week.']),
    ...(concerns.length ? ['', '## Things she mentioned', '', ...concerns.map((s) => `- ${s}`)] : []),
    '',
    '## Why the family was or wasn\'t told',
    '',
    ...(decisions.length
      ? decisions.map((c) => `- ${label(callDay(c))}: ${LEVEL[c.decision.level]}, decided by ${c.decision.by} (${c.decision.reasons.join('; ')}).`)
      : ['Every answered call this week was an ordinary day.']),
    '',
    '_Supper Call is an automated helper, not medical advice. Medicine facts are quoted word for word from FDA labels on DailyMed. Take questions to her pharmacist or doctor._',
    '',
  ].join('\n');
}

// Write this week's report to Box (and keep a local copy for the status page).
export async function writeReport(date) {
  const md = buildReport(date);
  const name = `Week of ${weekOf(date)[0]}.md`;
  writeJson(`reports/${weekOf(date)[0]}.json`, { name, markdown: md, at: new Date().toISOString() });
  const folders = boxFolders();
  let box = null;
  if (folders && await connected('box')) {
    const file = await upload(name, folders.reports, md, 'text/markdown');
    box = { file_id: file.id, name };
  }
  logEvent('report.written', { name, box: Boolean(box) });
  return { name, box };
}

// Tick hook: once a week, on Sunday evening after the call window opens.
export async function weeklyReportHook({ date, minutes, weekday, profile: p }) {
  const [h, m] = String(p.call_time || '17:30').split(':').map(Number);
  if (weekday !== 'Sun' || minutes < h * 60 + m + 60) return null;
  const week = weekOf(date)[0];
  if (runtime.get().report_week === week) return null;
  const r = await writeReport(date);
  runtime.set({ report_week: week });
  return r;
}
