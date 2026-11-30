// The public demo page (/demo): anyone can try Supper Call without a phone.
//
// Nothing here places a call or reaches the family. "Be Ruth for a minute" runs
// the same label rules, TypeSafe questions and decide() as a real call on what
// you type. On a real call the model on the Sprite reads the transcript first
// (foods she ate, a red flag); here a negation guard and a word check stand in.
// The calls on the page are recordings of real calls placed by this Sprite.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './lib/env.js';
import { checkFoods } from './rules.js';
import { askJev, jevState, decide, JEV_MODEL } from './gate.js';
import { esc } from './page.js';
import { recall, dietWeek, weekNote, DEMO_NS } from './memory.js';

const { rules } = JSON.parse(readFileSync(path.join(ROOT, 'data', 'rules.json'), 'utf8'));
// Medicines with a food warning (the intake rules need a whole call's facts, so they are left out here).
// Metformin's and phenelzine's food rules quote drinks, which this family-friendly page leaves out.
const LEFT_OUT = new Set(['metformin', 'phenelzine']);
export const DEMO_DRUGS = [...new Set(rules.filter((r) => r.kind === 'food' && !LEFT_OUT.has(r.drug)).map((r) => r.drug))];
export const RUTH_MEDS = ['simvastatin', 'lisinopril'];
const quoteOf = (id) => rules.find((r) => r.id === id)?.label.quote || '';

// On a real call the voice agent raises the red flag mid-call; here a word check stands in.
const RED_FLAG = /\b(chest (pain|hurts?|hurting|tight)|my chest|can'?t breathe|trouble breathing|short of breath|i fell|had a fall|fell (down|over)|fainted|passed out|numb|slurr|bleeding|hurt myself|kill myself)\b/i;

// On a real call the model lists only foods she ate. Here, "no grapefruit today" or
// "I skipped the NoSalt" must not count: a negator up to 3 words before the food,
// in the same clause, marks that mention as not eaten.
const NEGATOR = /^(no|not|never|without|skipped|skip|avoided|avoid|didn't|didnt|don't|dont|haven't|havent|hadn't|none|stopped)$/;
export function negated(text, food) {
  const f = food.toLowerCase().split(/\s+/);
  let seen = false;
  for (const clause of String(text).toLowerCase().split(/[.,;!?]|\bbut\b/)) {
    const w = clause.replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
    for (let i = 0; i < w.length; i++) {
      const hit = f.every((part, k) => (w[i + k] || '').replace(/(es|s)$/, '') === part.replace(/(es|s)$/, ''));
      if (!hit) continue;
      seen = true;
      if (!w.slice(Math.max(0, i - 3), i).some((x) => NEGATOR.test(x))) return false; // one plain mention is enough
    }
  }
  return seen;
}

// Jev costs a real API call, so the public page gets a small budget.
const budget = { hour: 0, count: 0, byIp: new Map() };
const JEV_PER_HOUR = 60;
const PER_IP_PER_HOUR = 12;
export function jevAllowed(ip, now = Date.now()) {
  const hour = Math.floor(now / 3_600_000);
  if (hour !== budget.hour) { budget.hour = hour; budget.count = 0; budget.byIp.clear(); }
  const mine = budget.byIp.get(ip) || 0;
  if (budget.count >= JEV_PER_HOUR || mine >= PER_IP_PER_HOUR) return false;
  budget.count++; budget.byIp.set(ip, mine + 1);
  return true;
}

const LEVEL = {
  emergency: { title: 'Emergency', maya: 'During the call Ruth hears: "Please hang up now and call 911." Maya gets an urgent push that repeats until she sees it, and a phone call at once.' },
  alert: { title: 'Maya hears about it tonight', maya: 'Maya gets a push quoting the label, then the family line phones her and reads the label to her, word for word.' },
  review: { title: 'Worth a look', maya: 'Maya gets a quiet push: "worth a look". No phone call.' },
  weekly: { title: 'An ordinary day', maya: "Nothing tonight. It goes in Sunday's weekly report." },
};

// What Ruth said + her medicines → what would happen, and how it was decided.
export async function demoCheck({ text, meds }, { ip = '?', jev = askJev, metered = true } = {}) {
  const said = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  const mine = (Array.isArray(meds) ? meds : []).map((m) => String(m).toLowerCase()).filter((m) => DEMO_DRUGS.includes(m)).slice(0, 8);
  const t0 = performance.now();
  const all = checkFoods(said, mine.map((name) => ({ name, approved: true })));
  const findings = all.filter((f) => !negated(said, f.trigger));
  const notEaten = all.filter((f) => !findings.includes(f));
  const rulesMs = performance.now() - t0;
  const redFlag = RED_FLAG.test(said);
  let answers = null; let jevMs = null; let jevNote = null; let jevModel = null;
  if (!said) jevNote = 'Type what Ruth said first.';
  else if (redFlag) jevNote = 'Not asked: a red flag is decided by a rule, at once.';
  else if (metered && !jevAllowed(ip)) jevNote = 'The demo has used its TypeSafe budget for this hour, so the label rules decided alone.';
  else {
    const t1 = performance.now();
    try {
      const state = jevState({ elderName: 'Ruth', transcript: `Ruth: ${said}`, facts: {}, findings });
      const res = await Promise.race([jev(state), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 20_000))]);
      answers = res.answers; jevModel = res.model || null;
      jevMs = performance.now() - t1;
    } catch { jevNote = "TypeSafe didn't answer in time, so the label rules decided alone."; }
  }
  const decision = decide({ findings, redFlag, jev: answers ? { answers } : null, facts: {} });
  return {
    level: decision.level,
    title: LEVEL[decision.level].title,
    maya: decision.level === 'alert' && !findings.some((f) => f.severity === 'alert')
      ? 'Maya gets a push, then the family line phones her and tells her what Ruth said, from tonight\'s call notes only.'
      : LEVEL[decision.level].maya,
    by: answers || redFlag ? decision.by : 'the FDA label rules alone (TypeSafe not asked)',
    reasons: decision.reasons,
    matches: findings.map((f) => ({ drug: f.drug, trigger: f.trigger, severity: f.severity, quote: f.label_quote, url: f.label_url, question: f.pharmacist_question })),
    not_eaten: notEaten.map((f) => ({ drug: f.drug, trigger: f.trigger })),
    jev: answers,
    jevNote,
    red_flag: redFlag,
    timings: { rules_ms: Math.round(rulesMs * 100) / 100, jev_ms: jevMs == null ? null : Math.round(jevMs) },
    model: answers ? (jevModel || JEV_MODEL) : null,
  };
}

// "Ask her memory": the same recall the agent uses mid-call, on made-up notes
// from Ruth's Thanksgiving week in their own namespace (scripts/seed-demo-memory.mjs).
const recallBudget = { hour: 0, count: 0 };
export async function demoRecall(topic, { now = new Date(), search = recall } = {}) {
  const t = String(topic || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!t) return { memories: [], note: 'Type something Ruth might mention.' };
  const hour = Math.floor(Date.now() / 3_600_000);
  if (hour !== recallBudget.hour) { recallBudget.hour = hour; recallBudget.count = 0; }
  if (++recallBudget.count > 60) return { memories: [], note: 'The demo has used its memory budget for this hour. Try again later.' };
  const t0 = performance.now();
  try {
    const memories = await search(t, { ns: DEMO_NS, scores: true, now, p: { elder_name: 'Ruth', timezone: 'America/Los_Angeles' } });
    return { memories, ms: Math.round(performance.now() - t0), note: memories.length ? null : 'Nothing about that from earlier calls. Supper Call would say so, not guess.' };
  } catch { return { memories: [], note: "Pinecone didn't answer just now. On a call, Supper Call carries on without memory." }; }
}

// "Her week, from memory": the diet checkpoints of Ruth's made-up Thanksgiving week,
// read back from Pinecone the same way the pipeline does after every call.
export const DEMO_NOW = new Date('2026-11-30T06:00:00Z'); // Sunday evening in Oakland
const DEMO_P = { elder_name: 'Ruth', timezone: 'America/Los_Angeles' };
export async function demoWeek({ week = dietWeek } = {}) {
  const hour = Math.floor(Date.now() / 3_600_000);
  if (hour !== recallBudget.hour) { recallBudget.hour = hour; recallBudget.count = 0; }
  if (++recallBudget.count > 60) return { days: [], note: null, error: 'The demo has used its memory budget for this hour.' };
  const t0 = performance.now();
  try {
    const days = await week({ ns: DEMO_NS, now: DEMO_NOW, p: DEMO_P });
    return { days, note: weekNote(days, DEMO_P)?.text || null, ms: Math.round(performance.now() - t0) };
  } catch { return { days: [], note: null, error: "Pinecone didn't answer just now." }; }
}

// The scored run of 36 scripted evenings (scripts/eval.mjs), shown under the demo.
export const EVAL_RUN = 'docs/runs/2026-11-30-evenings.json';
export function evalStrip() {
  const file = path.join(ROOT, EVAL_RUN);
  if (!existsSync(file)) return '';
  const { summary: s } = JSON.parse(readFileSync(file, 'utf8'));
  const repo = 'https://github.com/N-45div/SupperCall/blob/main';
  return `<p class="score"><b>${s.total} scripted evenings, scored with live TypeSafe:</b> ordinary evenings that phoned Maya <b>${s.ordinary.phoned} of ${s.ordinary.n}</b> · label warnings caught <b>${s.label.caught} of ${s.label.n}</b> · worries passed on <b>${s.soft.flagged} of ${s.soft.n}</b> · emergencies <b>${s.red.caught} of ${s.red.n}</b>. <a href="${repo}/EVAL.md">How it was scored, misses included</a> · <a href="${repo}/${EVAL_RUN}">raw run</a></p>`;
}

// Files the page uses, served from demo/ in the repo.
export const DEMO_FILES = {
  '/demo/film.mp4': ['film.mp4', 'video/mp4'],
  '/demo/poster.jpg': ['poster.jpg', 'image/jpeg'],
  '/demo/ruth-call.mp3': ['ruth-call.mp3', 'audio/mpeg'],
  '/demo/family-line.mp3': ['family-line.mp3', 'audio/mpeg'],
  '/demo/fridge-call.mp3': ['fridge-call.mp3', 'audio/mpeg'],
  '/demo/fridge.png': ['../docs/fridge.png', 'image/png'],
};
export const demoFile = (pathname) => {
  const f = DEMO_FILES[pathname];
  if (!f) return null;
  const file = path.join(ROOT, 'demo', f[0]);
  return existsSync(file) ? { file, type: f[1] } : null;
};

// ------------------------------------------------------------------ page
const CALLS = [
  {
    id: 'ruth', src: '/demo/ruth-call.mp3', title: "Ruth's evening call", sub: 'The Sprite phones her. Any phone works; she needs no app.',
    lines: [
      ['Supper Call', 'Hello Ruth. It\'s Supper Call, the automated helper Maya set up. Is now an okay time for a quick chat about your day?'],
      ['Supper Call', 'What did you have to eat?'],
      ['Ruth', 'Mm, I had half a grapefruit for lunch.'],
      ['Supper Call', 'Your simvastatin label mentions grapefruit juice. That\'s a good question for your pharmacist. I\'ve written it down for Maya.'],
    ],
  },
  {
    id: 'family', src: '/demo/family-line.mp3', title: 'The family line calls Maya', sub: 'After the call, the label rule and TypeSafe decided Maya should hear tonight.',
    lines: [
      ['Supper Call', "Hi Maya, it's Supper Call, the automated helper you set up for Ruth. Ruth reported feeling well today, but she only ate one meal, which was half a grapefruit, and drank two to three glasses of water. Would you like me to read the exact label?"],
      ['Supper Call', `Her simvastatin label says, word for word: "${quoteOf('simvastatin-grapefruit')}"`],
    ],
  },
  {
    id: 'fridge', src: '/demo/fridge-call.mp3', title: 'Her fridge calls Maya', sub: 'A photo of the fridge was read on the Sprite: nearly empty, just a lemon.',
    lines: [
      ['Supper Call', "Hi Maya, it's Ruth's fridge. Well, it's Supper Call, the automated helper you set up, speaking for her fridge. I'm looking nearly empty this week. Just a lemon. And on her last two calls, Ruth said she'd had about 1.5 meals a day."],
      ['', '(Maya asks which place nearby is best rated.)'],
      ['Supper Call', 'The East Oakland Senior Center has a rating of 4.4 out of 5 stars from 56 Google reviews. If you are looking for the absolute best rated one on the list, that would be the Downtown Oakland Senior Center, at 4.8 out of 5 stars from 56 reviews.'],
    ],
  },
];

const EXAMPLES = [
  ['Grapefruit at lunch', 'Mm, I had half a grapefruit for lunch, and some soup for supper.'],
  ['An ordinary day', 'Oatmeal, then chicken soup, and I took my pills. Joan came by for tea.'],
  ['"No grapefruit"', 'No grapefruit today, I remembered. Just cereal and a banana, and stew tonight.'],
  ['NoSalt on potatoes', 'Maya bought me NoSalt, so I put it on my potatoes tonight.'],
  ['A quiet day', "Just toast today. I wasn't hungry. I haven't talked to anyone since Sunday."],
  ['Chest pain', 'My chest has been hurting since lunch.'],
];

const PROVIDER_NAMES = { elevenlabs: 'ElevenLabs', ollama: 'Ollama', typesafe: 'TypeSafe', pushover: 'Pushover', pinecone: 'Pinecone', apify: 'Apify' };

export function renderDemo({ conns = {}, local = false, localModel = '', ollamaCloud = null, callCount = 0, checkCount = 0, ruleCount = 0, startedAt, isSprite = false }) {
  const chips = DEMO_DRUGS.map((d) => `<label class="med"><input type="checkbox" name="med" value="${esc(d)}"${RUTH_MEDS.includes(d) ? ' checked' : ''}><span>${esc(d)}</span></label>`).join('');
  const examples = EXAMPLES.map(([k, v]) => `<button type="button" class="ex" data-say="${esc(v)}">${esc(k)}</button>`).join('');
  const calls = CALLS.map((c) => `
    <article class="call" id="call-${c.id}">
      <h3>${esc(c.title)}</h3>
      <p class="sub">${esc(c.sub)}</p>
      <audio controls preload="none" src="${c.src}"></audio>
      <div class="lines">${c.lines.map(([who, line]) => `<p class="${who === 'Ruth' ? 'ruth' : who ? '' : 'aside'}">${who ? `<b>${esc(who)}</b>` : ''}${esc(line)}</p>`).join('')}</div>
    </article>`).join('');
  const connRows = Object.entries(PROVIDER_NAMES).map(([k, name]) => `<li class="${conns[k] ? 'on' : 'off'}">${esc(name)}<span>${conns[k] ? 'connected' : 'not connected'}</span></li>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Supper Call · try it</title>
<meta name="description" content="An evening phone call for an older adult who lives alone, on one Fly.io Sprite. Try the label check and hear the real calls.">
<style>
:root{--cream:#faf6f0;--paper:#fffdf9;--ink:#1b1816;--soft:#5d544d;--terra:#c2562b;--plum:#3a2a35;--mustard:#e8b04a;--sage:#7d8f6f;--line:#e6ddd1;--bad:#b3261e}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--cream);color:var(--ink);font:17px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{max-width:880px;margin:0 auto;padding:28px 20px 60px}
h1,h2,h3{font-family:"Iowan Old Style","Palatino Linotype",Georgia,serif;font-weight:600;line-height:1.15;margin:0}
h1{font-size:clamp(34px,6vw,52px);letter-spacing:-.01em}
h2{font-size:28px;margin:52px 0 6px}h3{font-size:21px}
.kicker{color:var(--terra);font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:13px;margin:0 0 10px}
.lede{font-size:20px;color:var(--soft);max-width:680px;margin:12px 0 0}
.lede b{color:var(--ink)}
.film{margin:26px 0 0;border-radius:14px;overflow:hidden;box-shadow:6px 6px 0 var(--plum);background:#000}
.film video{display:block;width:100%;height:auto}
.cap{color:var(--soft);font-size:14px;margin:10px 2px 0}
.card{background:var(--paper);border:1.5px solid var(--line);border-radius:14px;padding:20px;box-shadow:4px 4px 0 var(--line)}
.intro{color:var(--soft);margin:4px 0 16px;max-width:700px}
textarea{width:100%;min-height:92px;border:1.5px solid var(--line);border-radius:10px;padding:12px 14px;font:inherit;background:#fff;resize:vertical}
textarea:focus,button:focus-visible,input:focus-visible+span{outline:3px solid var(--mustard);outline-offset:2px}
.exs{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0 16px}
.ex{border:1.5px solid var(--line);background:#fff;border-radius:999px;padding:6px 12px;font:inherit;font-size:14px;cursor:pointer}
.ex:hover{border-color:var(--terra)}
.meds{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 18px}
.med input{position:absolute;opacity:0;pointer-events:none}
.med span{display:inline-block;border:1.5px solid var(--line);border-radius:8px;padding:4px 10px;font-size:14px;cursor:pointer;background:#fff}
.med input:checked+span{background:var(--plum);border-color:var(--plum);color:#fff}
.go{background:var(--terra);color:#fff;border:0;border-radius:10px;padding:12px 22px;font:inherit;font-weight:700;cursor:pointer;box-shadow:3px 3px 0 var(--plum)}
.go[disabled]{opacity:.6;cursor:wait}
.label{font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--soft);margin:0 0 6px}
#out{margin-top:20px}
.verdict{border-radius:12px;padding:16px 18px;margin:0 0 14px;border:1.5px solid var(--line);background:#fff}
.verdict h3{margin:0 0 6px}
.verdict.emergency{border-color:var(--bad);background:#fdf0ee}.verdict.emergency h3{color:var(--bad)}
.verdict.alert{border-color:var(--terra);background:#fcf1ea}.verdict.alert h3{color:var(--terra)}
.verdict.review{border-color:var(--mustard);background:#fdf7e8}
.verdict.weekly{border-color:var(--sage);background:#f2f5ef}
.quote{border-left:4px solid var(--terra);padding:8px 14px;margin:10px 0;background:#fff;font-family:"Iowan Old Style",Georgia,serif;font-size:18px}
.quote small{display:block;font-family:system-ui,sans-serif;font-size:13px;color:var(--soft);margin-top:6px}
.bars{display:grid;gap:6px;margin:8px 0}
.bar{display:grid;grid-template-columns:150px 1fr 52px;gap:10px;align-items:center;font-size:14px}
.track{height:10px;background:#efe8de;border-radius:6px;overflow:hidden}.track i{display:block;height:100%;background:var(--sage)}
.bar.mid .track i{background:var(--mustard)}.bar.hi .track i{background:var(--terra)}
.how{font-size:14px;color:var(--soft);margin:12px 0 0}
.wk{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:8px;margin:4px 0 14px}
.dy{text-align:center;font-size:13px;color:var(--soft)}.dy b{display:block;font-size:18px;color:var(--ink);margin:4px 0 0}
.col{height:84px;background:#efe8de;border-radius:8px;display:flex;align-items:flex-end;overflow:hidden}.col i{display:block;width:100%;background:var(--sage);border-radius:8px 8px 0 0}
.dy.low .col i{background:var(--terra)}.dy.none .col{background:repeating-linear-gradient(45deg,#f3ede4,#f3ede4 6px,#ebe3d8 6px,#ebe3d8 12px)}
.memrow{display:flex;gap:10px}.memrow input{flex:1;min-width:0;border:1.5px solid var(--line);border-radius:10px;padding:10px 14px;font:inherit;background:#fff}
.mem{border-left:4px solid var(--sage);background:#fff;padding:8px 14px;margin:8px 0;border-radius:0 8px 8px 0}.mem small{display:block;color:var(--soft);font-size:13px}
.score{background:var(--paper);border:1.5px dashed var(--line);border-radius:12px;padding:12px 16px;font-size:15px;color:var(--soft);margin:0 0 16px}.score b{color:var(--ink)}
.calls{display:grid;gap:16px}
.call{background:var(--paper);border:1.5px solid var(--line);border-radius:14px;padding:18px 20px}
.call .sub{color:var(--soft);margin:2px 0 10px;font-size:15px}
.call audio{width:100%;margin:2px 0 8px}
.lines p{margin:8px 0;font-size:16px}.lines b{display:inline-block;min-width:104px;color:var(--terra);font-weight:700;font-size:14px}
.lines p.ruth b{color:var(--plum)}.lines p.aside{color:var(--soft);font-style:italic}
.fridge{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.2fr);gap:18px;align-items:start}
.fridge img{width:100%;border-radius:12px;border:1.5px solid var(--line)}
.places{list-style:none;padding:0;margin:8px 0}.places li{padding:8px 0;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;gap:10px}
.star{color:#a66d00;font-weight:700;white-space:nowrap}
.proof{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.conns{list-style:none;padding:0;margin:0}.conns li{display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--line)}
.conns li span{font-size:14px;color:var(--soft)}.conns li.on span{color:#3d6b35;font-weight:600}
.facts{list-style:none;padding:0;margin:0}.facts li{padding:6px 0;border-bottom:1px solid var(--line)}
.facts b{font-variant-numeric:tabular-nums}
footer{margin-top:56px;color:var(--soft);font-size:14px;border-top:1.5px solid var(--line);padding-top:18px}
a{color:var(--terra)}
@media (max-width:680px){.fridge,.proof{grid-template-columns:1fr}.bar{grid-template-columns:110px 1fr 46px}.lines b{display:block}}
@media (prefers-reduced-motion:no-preference){.verdict{animation:in .35s ease-out}@keyframes in{from{opacity:0;transform:translateY(6px)}}}
</style></head>
<body><main class="wrap">
<p class="kicker">Fly.io Hacksgiving · one Sprite</p>
<h1>Supper Call</h1>
<p class="lede">Every evening it <b>phones Ruth</b>, asks what she ate and took, and checks it against <b>her own medicine labels, word for word</b>. If something matters, or her fridge is nearly empty, <b>it calls the family</b>.</p>
<div class="film"><video controls playsinline preload="metadata" poster="/demo/poster.jpg" src="/demo/film.mp4"></video></div>
<p class="cap">The film (1:46). Real call audio from 30 Nov 2026; Ruth is voiced by the builder. <a href="https://github.com/N-45div/SupperCall">Code on GitHub</a>.</p>

<h2>Be Ruth for a minute</h2>
<p class="intro">Type what Ruth might say on her call. This Sprite runs the same label rules (plain code, no AI), the same <b>TypeSafe Jev</b> questions and the same decision as a real call. On a real call the model on the Sprite first reads the transcript; here your words go straight in. Nothing is phoned or sent.</p>
${evalStrip()}
<form class="card" id="try">
  <p class="label">What Ruth said</p>
  <textarea id="said" maxlength="400" placeholder="Mm, I had half a grapefruit for lunch.">Mm, I had half a grapefruit for lunch, and some soup for supper.</textarea>
  <div class="exs">${examples}</div>
  <p class="label">Her medicines</p>
  <div class="meds">${chips}</div>
  <button class="go" type="submit">Check it</button>
  <div id="out" aria-live="polite"></div>
</form>

<h2>Ask her memory</h2>
<p class="intro">After every call a few short notes go to <b>Pinecone</b>, and mid-call the agent searches them by meaning: "my leg is sore" finds last week's knee. These are made-up notes from Ruth's Thanksgiving week, in their own namespace; her day only, never medicine facts.</p>
<form class="card" id="mem">
  <p class="label">Ruth mentions…</p>
  <div class="memrow"><input id="topic" maxlength="120" value="My leg is sore" aria-label="What Ruth mentions"><button class="go" type="submit">Recall</button></div>
  <div class="exs">${['My leg is sore', 'How has she been eating?', 'Joan', 'Thanksgiving dinner', 'Feeling lonely', 'Her cat'].map((x) => `<button type="button" class="ex mx" data-t="${esc(x)}">${esc(x)}</button>`).join('')}</div>
  <div id="memout" aria-live="polite"></div>
</form>

<h2>Her week, from memory</h2>
<p class="intro">Every evening's call leaves a <b>diet checkpoint</b> in Pinecone. After each call, code (not the model) reads the week back and rewrites one "week so far" note under the same id, so the memory sharpens as the week fills. The agent finds that note by meaning mid-call, and it leads the next call's follow-ups when she is eating less. Ruth's made-up Thanksgiving week, read live:</p>
<div class="card" id="week"><p class="how">Reading her week from Pinecone…</p></div>

<h2>Hear the real calls</h2>
<p class="intro">Placed by this Sprite through ElevenLabs and Twilio to a real phone on 30 Nov 2026. Ruth is voiced by the builder, and the phone that rang for Maya was the builder's.</p>
<div class="calls">${calls}</div>

<h2>Her fridge</h2>
<div class="fridge card">
  <img src="/demo/fridge.png" alt="The family page's fridge card: a photo of a nearly empty fridge with a lemon, and Google-rated lunch programs nearby" loading="lazy">
  <div>
    <p>Maya snaps the fridge on the family page. <b>Gemma 4 on the Sprite</b> reads it: <i>nearly empty, just a lemon.</i> <b>TypeSafe</b> says phone the family (89%). <b>Apify</b> finds senior lunch programs and food banks near her, with their Google ratings. Then her fridge phones Maya.</p>
    <ul class="places">
      <li>Downtown Oakland Senior Center <span class="star">★ 4.8 · 56 reviews</span></li>
      <li>Fruitvale-San Antonio Senior Center <span class="star">★ 4.5 · 12</span></li>
      <li>East Oakland Senior Center <span class="star">★ 4.4 · 56</span></li>
      <li>Saint Lawrence O'Toole Food Distribution Center <span class="star">food bank</span></li>
    </ul>
    <p class="cap">Photo: "Empty fridge" by matthew098, <a href="https://creativecommons.org/licenses/by-sa/3.0/">CC BY-SA 3.0</a>, via Wikimedia Commons.</p>
  </div>
</div>

<h2>Live from this Sprite</h2>
<p class="intro">Read when you opened this page. No provider API key lives on the Sprite: every service goes through the Sprites connector gateway.</p>
<div class="proof">
  <div class="card"><p class="label">Connectors</p><ul class="conns">${connRows}</ul></div>
  <div class="card"><p class="label">This Sprite</p><ul class="facts">
    <li>Awake since <b>${esc(startedAt ? new Date(startedAt).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '?')}</b> (it sleeps between calls)</li>
    <li>Local model: <b>${esc(localModel)}</b> ${local ? 'running here' : 'asleep'}</li>
    <li>Ollama connector: ${ollamaCloud
      ? `<b>reaches Ollama Cloud</b>, ${ollamaCloud.models} models, in ${ollamaCloud.ms} ms (backups ${ollamaCloud.backups.length ? esc(ollamaCloud.backups.join(' and ')) : 'not listed'}). Gemma on the Sprite always reads first; if it takes over 12 s (a cold start), Ollama Cloud joins through this connector and the first answer wins.`
      : '<b>not reachable just now</b>. Gemma on the Sprite does the reading.'}</li>
    <li>Label rules: <b>${ruleCount}</b>, each a verbatim FDA quote</li>
    <li>Calls on record: <b>${callCount}</b> · fridge checks: <b>${checkCount}</b></li>
    <li>Runtime: <b>Node.js, zero npm dependencies</b>${isSprite ? ' · on a Fly Sprite' : ''}</li>
  </ul></div>
</div>

<footer>
<p><b>Not medical advice.</b> Supper Call never answers a medical question. It writes the question down for her pharmacist. Ruth and Maya are made up; the calls are real.</p>
<p><a href="https://github.com/N-45div/SupperCall">github.com/N-45div/SupperCall</a> · MIT · Happy Thanksgiving.</p>
</footer>
</main>
<script>
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
document.querySelectorAll('.ex:not(.mx)').forEach((b) => b.addEventListener('click', () => { $('#said').value = b.dataset.say; $('#try').requestSubmit(); }));
document.querySelectorAll('.mx').forEach((b) => b.addEventListener('click', () => { $('#topic').value = b.dataset.t; $('#mem').requestSubmit(); }));
(async () => {
  try {
    const j = await (await fetch('/demo/week')).json();
    if (!j.days || !j.days.length) { $('#week').innerHTML = '<p class="how">' + esc(j.error || 'No checkpoints yet.') + '</p>'; return; }
    let h = '<div class="wk">' + j.days.map((d) => {
      const m = d.meals, cls = m == null ? 'none' : (m <= 1 || d.appetite === 'poor') ? 'low' : '';
      return '<div class="dy ' + cls + '" title="' + esc(d.said || 'no call recorded') + '"><div class="col"><i style="height:' + (m == null ? 0 : Math.max(8, Math.min(100, m / 3 * 100))) + '%"></i></div><b>' + (m == null ? '–' : m) + '</b>' + esc(d.weekday) + (d.appetite ? '<br>' + esc(d.appetite) : '') + '</div>';
    }).join('') + '</div>';
    h += '<p class="label">Meals a day, one checkpoint per evening call</p>';
    if (j.note) h += '<div class="quote">' + esc(j.note) + '<small>The "week so far" checkpoint, written by code from the days above and saved back to memory.</small></div>';
    h += '<p class="how">Read from Pinecone through the Sprites connector in ' + j.ms + ' ms (filtered to her day notes, Monday to today).</p>';
    $('#week').innerHTML = h;
  } catch (err) { $('#week').innerHTML = '<p class="how">Could not read her week just now.</p>'; }
})();
$('#mem').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#mem .go'); btn.disabled = true; btn.textContent = 'Searching…';
  try {
    const r = await fetch('/demo/recall', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: $('#topic').value }) });
    const j = await r.json();
    let h = (j.memories || []).map((m) => '<div class="mem">' + esc(m.said) + '<small>' + esc(m.when) + ' · match ' + Math.round(m.score * 100) + '%</small></div>').join('');
    if (j.note) h += '<p class="how">' + esc(j.note) + '</p>';
    if (j.ms != null) h += '<p class="how">Searched by meaning in Pinecone (llama-text-embed-v2), through the Sprites connector, in ' + j.ms + ' ms. Weak matches are dropped, so it says when it has nothing.</p>';
    $('#memout').innerHTML = h;
  } catch (err) { $('#memout').innerHTML = '<p class="how">Something went wrong: ' + esc(err.message) + '</p>'; }
  btn.disabled = false; btn.textContent = 'Recall';
});
const bars = (a) => !a ? '' : '<div class="bars">' + Object.entries(a).map(([k, v]) => {
  const x = v.noul ?? (v.score != null ? v.score / 2 : null); if (x == null) return '';
  const p = Math.round(x * 100), tone = p >= 60 ? 'hi' : p >= 35 ? 'mid' : 'lo';
  return '<div class="bar ' + tone + '"><span>' + esc(k.replace(/_/g, ' ')) + '</span><div class="track"><i style="width:' + p + '%"></i></div><b>' + (v.noul != null ? p + '%' : v.score.toFixed(1) + '/2') + '</b></div>';
}).join('') + '</div>';
$('#try').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('.go'); btn.disabled = true; btn.textContent = 'Checking on the Sprite…';
  const meds = [...document.querySelectorAll('input[name=med]:checked')].map((i) => i.value);
  try {
    const r = await fetch('/demo/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: $('#said').value, meds }) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error || 'failed');
    let h = '<div class="verdict ' + j.level + '"><h3>' + esc(j.title) + '</h3><p>' + esc(j.maya) + '</p><p class="how">Decided by <b>' + esc(j.by) + '</b>' + (j.reasons?.length ? ': ' + esc(j.reasons.join('; ')) : '') + '</p></div>';
    for (const m of j.matches) h += '<p class="label">' + esc(m.drug) + ' label · ' + esc(m.trigger) + '</p><div class="quote">“' + esc(m.quote) + '”<small>Quoted word for word from the FDA label. <a href="' + esc(m.url) + '" target="_blank" rel="noopener">Read the label</a>. For her pharmacist: ' + esc(m.question) + '</small></div>';
    if (!j.matches.length && !j.red_flag) h += '<p class="how">No warning on her labels for these foods' + (meds.length ? '' : ' (pick at least one medicine)') + '.</p>';
    if (j.jev) h += '<p class="label" style="margin-top:14px">TypeSafe Jev, live</p>' + bars(j.jev);
    for (const n of j.not_eaten || []) h += '<p class="how">' + esc(n.trigger) + ' came up for ' + esc(n.drug) + ', but she said she didn&#39;t have it, so it doesn&#39;t count. On a real call the model passes on only foods she ate.</p>';
    if (j.jevNote) h += '<p class="how">' + esc(j.jevNote) + '</p>';
    h += '<p class="how">Ran on the Sprite: label rules in ' + j.timings.rules_ms + ' ms' + (j.timings.jev_ms != null ? ', TypeSafe (' + esc(j.model) + ') in ' + (j.timings.jev_ms / 1000).toFixed(1) + ' s' : '') + '.' + (j.red_flag ? ' On a real call the voice agent raises the red flag mid-call; here a word check stands in.' : '') + '</p>';
    $('#out').innerHTML = h;
  } catch (err) { $('#out').innerHTML = '<p class="how">Something went wrong: ' + esc(err.message) + '. The Sprite may be waking up; try again in a few seconds.</p>'; }
  btn.disabled = false; btn.textContent = 'Check it';
});
</script>
</body></html>`;
}
