// The family page: everything the family sees, rendered on the Sprite as one
// HTML page (no build step, no framework). Phone first: the family opens it
// from a Pushover note or snaps a bottle or the fridge from here.
import { watchList } from './meds.js';
import { FULLNESS } from './fridge.js';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------------------------------------------------------------- small helpers
const ICON = {
  bowl: '<path d="M3 11h18a9 9 0 0 1-18 0z"/><path d="M8 7c0-1 1-1 1-2s-1-1-1-2"/><path d="M12 7c0-1 1-1 1-2s-1-1-1-2"/><path d="M16 7c0-1 1-1 1-2s-1-1-1-2"/>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
  pill: '<path d="M10.5 20.5a4.95 4.95 0 0 1-7-7l10-10a4.95 4.95 0 0 1 7 7z"/><line x1="8.5" y1="8.5" x2="15.5" y2="15.5"/>',
  fridge: '<rect x="5" y="2" width="14" height="20" rx="2"/><line x1="5" y1="10" x2="19" y2="10"/><line x1="9" y1="5" x2="9" y2="7"/><line x1="9" y1="13" x2="9" y2="16"/>',
  camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  alert: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  pin: '<path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
  report: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/>',
};
const icon = (name, size = 18) => !ICON[name] ? '' : `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[name]}</svg>`;

const fmt = (iso, tz, opts) => {
  if (!iso) return '';
  try { return new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', ...opts }).format(new Date(iso)); } catch { return String(iso); }
};
const when = (iso, tz) => fmt(iso, tz, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(' AM', ' am').replace(' PM', ' pm');
const clock12 = (hhmm = '') => {
  const [h, m] = String(hhmm).split(':').map(Number);
  if (!Number.isFinite(h)) return hhmm;
  return `${((h + 11) % 12) + 1}:${String(m || 0).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};
const city = (tz = '') => tz.split('/').pop().replace(/_/g, ' ');
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const listOf = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const chip = (text, tone = '') => `<span class="chip ${tone}">${esc(text)}</span>`;

function bars(answers = {}) {
  const rows = Object.entries(answers).map(([k, a]) => {
    const v = a.noul ?? (a.score != null ? a.score / 2 : null);
    if (v == null) return '';
    const pct = Math.round(v * 100);
    const tone = pct >= 60 ? 'hi' : pct >= 35 ? 'mid' : 'lo';
    return `<div class="bar ${tone}"><span>${esc(k.replace(/_/g, ' '))}</span><div class="track"><i style="width:${pct}%"></i></div><b>${a.noul != null ? `${pct}%` : `${a.score.toFixed(1)}/2`}</b></div>`;
  }).join('');
  return rows ? `<div class="bars">${rows}</div>` : '';
}

function steps(s = {}) {
  return Object.entries(s).map(([k, v]) => `<li><b>${esc(k)}</b> ${esc(v.by)}${v.model ? ` · ${esc(v.model)}` : ''}${v.note || v.error ? ` · <i>${esc(v.note || v.error)}</i>` : ''}</li>`).join('');
}

// Who was told, and how. Honest when nothing went out.
function toldLine(c, name, callWord = 'a phone call') {
  const ok = [c.push?.sent && 'Pushover', c.alert?.sent && callWord].filter(Boolean);
  const not = [c.push && !c.push.sent && `no push (${c.push.reason})`, c.alert && !c.alert.sent && `no call (${c.alert.reason})`].filter(Boolean);
  if (!ok.length && !not.length) return '';
  return `<p class="told">${ok.length ? `${icon('check', 15)} ${esc(name)} was told by ${esc(listOf(ok))}.` : ''}${not.length ? ` <span class="muted">${esc(not.join('; '))}</span>` : ''}</p>`;
}

// ---------------------------------------------------------------- calls
const OUTCOME = { completed: ['Answered', 'ok'], missed: ['No answer', 'warn'], failed: ["Call didn't go through", 'bad'] };
const CALL_LEVEL = {
  emergency: ['bad', 'alert', 'Emergency', 'She mentioned an emergency symptom and was told to call for help.'],
  alert: ['bad', 'bell', 'Worth telling the family tonight', ''],
  review: ['warn', 'bell', 'Worth a look', 'TypeSafe was unsure, so the family got a quiet note.'],
  weekly: ['ok', 'check', 'An ordinary day', 'Nothing to tell tonight. It goes in the weekly report.'],
};

function callCard(c, p, open) {
  const at = c.started_at || c.placed_at || c.updated_at;
  const [label, tone] = OUTCOME[c.outcome] || [c.status === 'in-progress' ? 'In progress' : 'Placed', 'muted'];
  const d = c.decision;
  const f = c.facts || {};
  const facts = [
    f.meals_eaten != null && chip(plural(f.meals_eaten, 'meal')),
    f.fluids_cups != null && chip(`~${f.fluids_cups} cups to drink`),
    f.meds_taken && f.meds_taken !== 'unknown' && chip(`medicines: ${f.meds_taken}`, f.meds_taken === 'all' ? '' : 'warn'),
    f.appetite && f.appetite !== 'unknown' && chip(`appetite ${f.appetite}`, f.appetite === 'poor' ? 'warn' : ''),
    f.mood && f.mood !== 'unknown' && chip(`mood ${f.mood}`, f.mood === 'low' ? 'warn' : ''),
  ].filter(Boolean).join('');
  const level = d && CALL_LEVEL[d.level];
  const how = c.jev?.answers || c.steps;
  return `<article class="card call">
    <header class="row"><span class="when">${icon('phone', 16)} ${esc(when(at, p.timezone))}</span>${chip(label, tone)}${c.red_flag ? chip('Red flag', 'bad') : ''}</header>
    ${level ? `<div class="banner ${level[0]}">${icon(level[1])}<div><b>${esc(level[2])}</b><span>${esc(level[3] || d.reasons.join('; '))}</span></div></div>` : ''}
    ${c.summary || c.failure_reason ? `<p>${esc(c.summary || c.failure_reason)}</p>` : ''}
    ${facts ? `<div class="chips">${facts}</div>` : ''}
    ${f.foods_mentioned ? `<p class="muted small">She mentioned: ${esc(f.foods_mentioned)}</p>` : ''}
    ${f.concerns ? `<p class="said">“${esc(f.concerns)}”</p>` : ''}
    ${c.red_flag?.what_she_said ? `<p class="said bad">“${esc(c.red_flag.what_she_said)}”</p>` : ''}
    ${(c.findings || []).map((x) => `<div class="label-quote ${esc(x.severity)}"><div class="row"><b>${esc(x.drug)} + ${esc(x.trigger)}</b><a href="${esc(x.label_url)}" target="_blank" rel="noopener">FDA label</a></div><q>${esc(x.label_quote)}</q>${x.pharmacist_question ? `<p class="small"><b>Ask her pharmacist:</b> ${esc(x.pharmacist_question)}</p>` : ''}</div>`).join('')}
    ${c.recalled?.length ? `<p class="small remembered">${icon('clock', 14)} Remembered from earlier calls: ${c.recalled.map((r) => `<b>${esc(r.topic)}</b> <span class="muted">(${esc(r.memories.map((m) => m.when.replace(/ \(.*\)$/, '')).join(', '))})</span>`).join(' · ')}</p>` : ''}
    ${toldLine(c, p.family_name)}
    ${how ? `<details class="how"${open ? ' open' : ''}><summary>How Supper Call decided${d ? ` · ${esc(d.by)}` : ''}</summary>${d ? `<p class="small muted">${esc(d.reasons.join('; '))}</p>` : ''}${c.jev?.answers ? `<p class="small"><b>TypeSafe Jev</b> ${esc(c.jev.model || '')}</p>${bars(c.jev.answers)}` : ''}${c.steps ? `<ul class="steps">${steps(c.steps)}</ul>` : ''}</details>` : ''}
  </article>`;
}

function callsSection(calls, p, key) {
  const [latest, ...older] = calls;
  return `<section id="calls">
  <h2>${icon('phone')} Her calls <a class="aside" href="/report?k=${esc(key)}">${icon('report', 15)} This week's report</a></h2>
  ${latest ? callCard(latest, p, true) : `<div class="card empty">No calls yet. ${p.phone ? `The first one goes out at ${esc(clock12(p.call_time))} her time.` : `Add ${esc(p.elder_name)}'s phone number in <a href="#settings">Settings</a> and Supper Call starts calling at ${esc(clock12(p.call_time))} her time.`}</div>`}
  ${older.length ? `<details class="more"><summary>Earlier calls (${older.length})</summary>${older.map((c) => callCard(c, p, false)).join('')}</details>` : ''}
</section>`;
}

// ---------------------------------------------------------------- medicines
function medCard(m, key) {
  const watch = watchList(m.name);
  const button = (action, label, cls) => `<form method="post" action="/meds?k=${esc(key)}"><input type="hidden" name="name" value="${esc(m.name)}"><button class="btn ${cls}" name="action" value="${action}">${label}</button></form>`;
  const source = [
    m.typed_as && m.typed_as.toLowerCase() !== m.name && `entered as “${esc(m.typed_as)}”`,
    m.read && `read from a bottle photo: “${esc(`${m.read.drug_name} ${m.read.strength}`.trim())}”${m.read.directions ? `, ${esc(m.read.directions)}` : ''}`,
    m.rxcui ? `RxNorm ${esc(m.rxcui)}` : m.typed_as && '<b class="warn-text">RxNorm could not confirm this name. Please check the spelling.</b>',
  ].filter(Boolean).join(' · ');
  return `<div class="card med${m.approved === false ? ' draft' : ''}">
    <div class="row top"><span class="badge-ico">${icon('pill')}</span>
      <div class="grow"><b class="name">${esc(m.name)}</b> <span class="muted">${esc([m.dose, m.when].filter(Boolean).join(' · '))}</span>${source ? `<div class="small muted">${source}</div>` : ''}</div>
      ${m.approved === false ? chip('Needs your OK', 'warn') : ''}</div>
    ${watch.length
      ? `<div class="listens"><span class="small muted">Listens for</span> ${watch.map((w) => `<span class="chip">${esc(w.listens_for)}</span>`).join('')}</div>
         <details class="quotes"><summary>What her label says</summary>${watch.map((w) => `<q>${esc(w.quote)}</q> <a href="${esc(w.url)}" target="_blank" rel="noopener">FDA label</a>`).join('<br>')}</details>`
      : '<p class="small muted">None of Supper Call\'s food rules apply to this medicine.</p>'}
    <div class="actions">${m.approved === false ? button('approve', 'Approve', '') : ''}${button('remove', 'Remove', 'ghost')}</div>
  </div>`;
}

function medsSection(p, key) {
  const approved = p.meds.filter((m) => m.approved !== false);
  const drafts = p.meds.filter((m) => m.approved === false);
  return `<section id="meds">
  <h2>${icon('pill')} Her medicines</h2>
  <p class="lead">Supper Call checks what ${esc(p.elder_name)} eats against the food warnings on these labels. It only uses medicines you approve.</p>
  ${drafts.length ? `<h3>Needs your OK</h3>${drafts.map((m) => medCard(m, key)).join('')}` : ''}
  ${approved.length ? `<h3>Approved</h3>${approved.map((m) => medCard(m, key)).join('')}` : '<div class="card empty">None approved yet.</div>'}
  <div class="card add">
    <h3>Add a medicine</h3>
    <label class="btn big photo">${icon('camera')} Snap the bottle<input type="file" accept="image/*" capture="environment" id="photo" hidden></label>
    <p class="small muted" id="photo-status">The label is read on the Sprite, then checked against RxNorm.</p>
    <form method="post" action="/meds?k=${esc(key)}" class="grid">
      <input name="name" placeholder="Or type the name, e.g. Zocor" required>
      <input name="dose" placeholder="Strength, e.g. 20 mg">
      <input name="when" placeholder="When, e.g. evening">
      <button class="btn" name="action" value="add">Add for review</button>
    </form>
  </div>
</section>`;
}

// ---------------------------------------------------------------- fridge
export const STAGE = {
  read: 'Photo read.',
  typesafe: 'Asking TypeSafe whether the family should hear about it…',
  apify: 'Finding senior lunch programs and food banks near her with Apify…',
  notify: 'Telling the family…',
  done: 'Done.',
  failed: 'Something went wrong. The details are on the page.',
};
const STAGES = [['read', 'Photo read'], ['typesafe', 'TypeSafe'], ['apify', 'Apify'], ['notify', 'Telling the family']];
const FRIDGE_LEVEL = {
  tell: ['bad', 'bell', 'Running low on food'],
  note: ['warn', 'bell', 'Worth a look'],
  fine: ['ok', 'check', 'Enough food in'],
};

function stepper(c) {
  const at = STAGES.findIndex(([s]) => s === c.stage);
  return `<ol class="stepper" data-check="${esc(c.id)}">${STAGES.map(([s, label], n) => `<li data-stage="${s}" class="${n < at ? 'done' : n === at ? 'now' : ''}">${esc(label)}</li>`).join('')}</ol>
  <p class="small muted" data-stage-text>${esc(STAGE[c.stage] || c.stage)}</p>`;
}

function meter(fullness) {
  const filled = [0, 1, 2, 4][FULLNESS.indexOf(fullness)] ?? 0;
  const tone = filled >= 4 ? 'ok' : filled >= 2 ? 'warn' : 'bad';
  return `<div class="meter ${tone}" title="${esc(fullness)}">${[0, 1, 2, 3].map((n) => `<i class="${n < filled ? 'on' : ''}"></i>`).join('')}</div>`;
}

function placeCard(x) {
  const tel = x.phone.replace(/[^\d+]/g, '');
  return `<div class="place">
    <div class="grow"><b>${esc(x.name)}</b> ${x.kind ? chip(x.kind) : ''}${x.rating ? ` <span class="stars" title="Google Maps rating">★ ${x.rating.toFixed(1)} <span class="muted">(${x.reviews})</span></span>` : ''}
      <div class="small muted">${icon('pin', 13)} ${esc(x.address)}</div>
      ${x.hours.length ? `<div class="small muted">${icon('clock', 13)} ${esc(x.hours.slice(0, 2).join(' · '))}${x.hours.length > 2 ? ' …' : ''}</div>` : ''}</div>
    <div class="place-actions">${tel ? `<a class="btn small" href="tel:${esc(tel)}">${icon('phone', 14)} Call</a>` : ''}${x.website ? `<a class="btn small ghost" href="${esc(x.website)}" target="_blank" rel="noopener">Website</a>` : ''}</div>
  </div>`;
}

function fridgeCard(c, p, key, open) {
  const d = c.decision;
  const level = d && FRIDGE_LEVEL[d.level];
  const places = c.places?.places || [];
  return `<article class="card fridge-check">
    <div class="fridge-top">
      <img src="/fridge/photo?k=${esc(key)}&id=${esc(c.id)}" alt="Her fridge on ${esc(when(c.at, p.timezone))}" loading="lazy">
      <div class="grow">
        <div class="when">${icon('fridge', 16)} ${esc(when(c.at, p.timezone))}</div>
        <div class="fullness">${meter(c.read.fullness)}<b>Looks ${esc(c.read.fullness)}</b>${c.read.fresh_food ? '' : chip('no fresh food', 'warn')}</div>
        <div class="chips">${c.read.items.map((x) => chip(x)).join('') || '<span class="muted">Nothing seen</span>'}</div>
      </div>
    </div>
    ${c.done ? '' : stepper(c)}
    ${level ? `<div class="banner ${level[0]}">${icon(level[1])}<div><b>${esc(level[2])}</b><span>${esc(d.reasons.join('; '))}</span></div></div>` : ''}
    ${places.length ? `<h4>Near her <span class="muted small">Apify · Google Maps search near ${esc(c.places.area)} · call to check what they offer</span></h4><div class="places">${places.map(placeCard).join('')}</div>` : ''}
    ${toldLine(c, p.family_name, 'a call from her fridge')}
    ${c.jev?.answers || c.steps ? `<details class="how"${open ? ' open' : ''}><summary>How Supper Call decided${d ? ` · ${esc(d.by)}` : ''}</summary>${c.jev?.answers ? `<p class="small"><b>TypeSafe Jev</b> ${esc(c.jev.model || '')}</p>${bars(c.jev.answers)}` : ''}<ul class="steps">${steps(c.steps)}</ul></details>` : ''}
  </article>`;
}

function fridgeSection(checks, p, key, local) {
  const [latest, ...older] = checks;
  return `<section id="fridge">
  <h2>${icon('fridge')} Her fridge</h2>
  <p class="lead">Snap the inside of ${esc(p.elder_name)}'s fridge now and then. ${local ? 'The photo is read here on the Sprite and never leaves it. ' : ''}If she looks low on food, her fridge phones you with senior lunch programs and food banks near ${p.home_area ? esc(p.home_area) : 'her'}.</p>
  <div class="card add">
    <label class="btn big photo">${icon('camera')} Snap her fridge<input type="file" accept="image/*" capture="environment" id="fridge-photo" hidden></label>
    <p class="small muted" id="fridge-status">${p.home_area ? '' : 'Add her area in <a href="#settings">Settings</a> so the fridge can find places near her.'}</p>
  </div>
  ${latest ? fridgeCard(latest, p, key, true) : ''}
  ${older.length ? `<details class="more"><summary>Earlier photos (${older.length})</summary>${older.slice(0, 5).map((c) => fridgeCard(c, p, key, false)).join('')}</details>` : ''}
</section>`;
}

// ---------------------------------------------------------------- overview + settings
function overview({ p, rt, calls, conns }) {
  const tz = p.timezone || 'UTC';
  const week = calls.filter((c) => Date.parse(c.started_at || c.placed_at || c.updated_at) > Date.now() - 7 * 864e5);
  const answered = week.filter((c) => c.outcome === 'completed').length;
  const last = calls[0];
  const todo = [
    !p.phone && `${p.elder_name}'s phone number`,
    !p.family_phone && 'Your phone number, for the family line and the fridge',
    !rt.family_agent_id && 'the family line (scripts/setup-agent.mjs)',
    !(p.pushover_user && conns.pushover) && 'Pushover, for notes on your phone',
    !p.home_area && 'her area, for lunch programs near her',
  ].filter(Boolean);
  return `<section id="today">
  <div class="card hero">
    <div class="stat"><span class="label">${icon('clock', 14)} Evening call</span><b>${esc(clock12(p.call_time))}</b><span class="muted small">every day, ${esc(city(tz))} time · now ${esc(fmt(new Date().toISOString(), tz, { hour: 'numeric', minute: '2-digit' }).toLowerCase())} there</span></div>
    <div class="stat"><span class="label">${icon('phone', 14)} Last call</span><b>${last ? esc(OUTCOME[last.outcome]?.[0] || 'Placed') : 'None yet'}</b><span class="muted small">${last ? esc(when(last.started_at || last.placed_at || last.updated_at, tz)) : ''}</span></div>
    <div class="stat"><span class="label">${icon('check', 14)} This week</span><b>${answered} of ${week.length}</b><span class="muted small">calls answered</span></div>
  </div>
  ${p.paused ? '<div class="banner warn">Calls are paused.</div>' : ''}
  ${todo.length ? `<div class="card setup"><b>${icon('gear', 16)} Finish setting up</b><ul>${todo.map((t) => `<li>${esc(t)}</li>`).join('')}</ul><a class="btn small" href="#settings">Open settings</a></div>` : ''}
</section>`;
}

function settingsSection(p, key) {
  return `<section id="settings">
  <h2>${icon('gear')} Settings</h2>
  <form method="post" action="/settings?k=${esc(key)}" class="card settings">
    <label>${esc(p.elder_name)}'s phone<input type="tel" name="phone" value="${esc(p.phone || '')}" placeholder="+1 555 123 4567" autocomplete="off"></label>
    <label>Your phone (${esc(p.family_name)})<input type="tel" name="family_phone" value="${esc(p.family_phone || '')}" placeholder="+1 555 765 4321" autocomplete="off"></label>
    <label>Evening call time<input type="time" name="call_time" value="${esc(p.call_time || '17:30')}" required></label>
    <label>Her area, for lunch programs<input name="home_area" value="${esc(p.home_area || '')}" placeholder="e.g. Oakland, CA"></label>
    <p class="small muted">Supper Call rings ${esc(p.elder_name)} every day at this time (${esc(city(p.timezone))} time). It rings you only when something matters. Numbers start with + and the country code.</p>
    <button class="btn">Save settings</button>
  </form>
</section>`;
}

const NAMES = { elevenlabs: 'ElevenLabs', ollama: 'Ollama Cloud', typesafe: 'TypeSafe', pushover: 'Pushover', pinecone: 'Pinecone', apify: 'Apify' };
function hood({ conns, local, localModel, isSprite, startedAt, ruleCount, s, p }) {
  return `<footer class="card hood">
  <b>Under the hood</b>
  <div class="pills">
    <span class="pill ${isSprite ? 'on' : ''}"><i></i>Fly.io Sprite</span>
    <span class="pill ${local ? 'on' : ''}"><i></i>Ollama ${esc(localModel)} on the Sprite</span>
    ${Object.keys(NAMES).map((x) => `<span class="pill ${conns[x] ? 'on' : ''}"><i></i>${esc(NAMES[x])}</span>`).join('')}
  </div>
  <p class="small muted">${isSprite ? 'Running on a Fly.io Sprite' : 'Running locally'}, awake since ${esc(when(startedAt.toISOString(), p.timezone))} · ${ruleCount} food rules quoted from FDA labels${s.last_tick ? ` · last check-in ${esc(when(s.last_tick, p.timezone))}: ${esc(s.last_action)}` : ''}.</p>
</footer>`;
}

// ---------------------------------------------------------------- page
const CSS = `
:root{--bg:#faf6f0;--card:#fff;--ink:#2b2420;--muted:#776b62;--line:#ece3d8;--accent:#c2562b;--accent-soft:#fbe9e0;
--ok:#2f7d4f;--ok-soft:#e7f4eb;--warn:#93600f;--warn-soft:#fdf2d8;--bad:#b42318;--bad-soft:#fdeceb;
--shadow:0 1px 2px rgba(43,36,32,.05),0 6px 20px rgba(43,36,32,.05);color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#1b1816;--card:#262220;--ink:#f3ede7;--muted:#ab9f95;--line:#3a3330;--accent:#e9845a;--accent-soft:#3a271e;
--ok:#7ed3a0;--ok-soft:#1d3226;--warn:#f1b955;--warn-soft:#382d17;--bad:#f4968d;--bad-soft:#3c2220;--shadow:none}}
*{box-sizing:border-box}html{scroll-behavior:smooth;scroll-padding-top:64px}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
a{color:var(--accent)}.i{vertical-align:-3px;flex:none}
.wrap{max-width:760px;margin:0 auto;padding:0 16px 56px}
.masthead{display:flex;gap:14px;align-items:center;padding:28px 0 6px}
.logo{width:50px;height:50px;border-radius:15px;background:var(--accent);color:#fff;display:grid;place-items:center;flex:none;box-shadow:var(--shadow)}
h1{font:700 30px/1.1 ui-serif,Georgia,"Times New Roman",serif;margin:0;letter-spacing:-.01em}
.sub{color:var(--muted);margin:2px 0 0}
nav.tabs{position:sticky;top:0;z-index:5;display:flex;gap:6px;overflow-x:auto;padding:10px 0;margin:8px 0 0;background:var(--bg);border-bottom:1px solid var(--line);scrollbar-width:none}
nav.tabs a{flex:none;text-decoration:none;color:var(--ink);background:var(--card);border:1px solid var(--line);border-radius:999px;padding:6px 14px;font-size:14px}
nav.tabs a:hover{border-color:var(--accent);color:var(--accent)}
section{margin-top:30px}
h2{font:700 22px/1.2 ui-serif,Georgia,serif;margin:0 0 10px;display:flex;align-items:center;gap:8px}
h2 .aside{margin-left:auto;font:500 14px system-ui,sans-serif;text-decoration:none;display:flex;gap:4px;align-items:center}
h3{font-size:15px;margin:18px 0 8px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em}
.card h3{margin-top:0}
h4{margin:14px 0 8px;font-size:15px}
.lead{color:var(--muted);margin:0 0 14px}
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:16px 18px;box-shadow:var(--shadow);margin-bottom:12px}
.card.empty{color:var(--muted)}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.row.top{align-items:flex-start;flex-wrap:nowrap}.grow{flex:1;min-width:0}
p:empty{display:none}.muted{color:var(--muted)}.small{font-size:14px}.warn-text{color:var(--warn)}
.chips{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}
.chip{display:inline-block;font-size:13px;padding:3px 10px;border-radius:999px;background:var(--bg);border:1px solid var(--line);white-space:nowrap}
.chip.ok{background:var(--ok-soft);color:var(--ok);border-color:transparent}.chip.warn{background:var(--warn-soft);color:var(--warn);border-color:transparent}
.chip.bad{background:var(--bad-soft);color:var(--bad);border-color:transparent}.chip.muted{color:var(--muted)}
.when{font-weight:600;display:flex;gap:6px;align-items:center}
.call header{margin-bottom:10px}.call header .when{margin-right:auto}
.banner{display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:12px;margin:10px 0}
.banner div{display:flex;flex-direction:column}.banner span{font-size:14px;opacity:.9}
.banner.ok{background:var(--ok-soft);color:var(--ok)}.banner.warn{background:var(--warn-soft);color:var(--warn)}.banner.bad{background:var(--bad-soft);color:var(--bad)}
.said{border-left:3px solid var(--line);padding-left:10px;font-style:italic;margin:8px 0}.said.bad{border-color:var(--bad)}
.label-quote{border-radius:12px;padding:10px 12px;margin:10px 0;background:var(--warn-soft)}.label-quote.alert{background:var(--bad-soft)}
.label-quote .row{justify-content:space-between}.label-quote q{display:block;margin-top:4px;font-family:ui-serif,Georgia,serif}.label-quote p{margin:6px 0 0}
.remembered{color:var(--muted);margin:10px 0 0}.told{display:flex;gap:6px;align-items:center;flex-wrap:wrap;color:var(--ok);font-size:14px;margin:10px 0 0}
details.how,details.quotes{margin-top:10px;font-size:14px}details summary{cursor:pointer;color:var(--muted)}
details.more>summary{margin:6px 0 12px}
.steps{margin:8px 0 0;padding-left:18px;color:var(--muted)}
.bars{display:grid;gap:6px;margin:6px 0}
.bar{display:grid;grid-template-columns:150px 1fr 48px;gap:10px;align-items:center;font-size:13px}
.track{height:8px;border-radius:99px;background:var(--bg);overflow:hidden;border:1px solid var(--line)}.track i{display:block;height:100%;border-radius:99px;background:var(--ok)}
.bar.mid .track i{background:var(--warn)}.bar.hi .track i{background:var(--bad)}.bar b{text-align:right}
.badge-ico{width:36px;height:36px;border-radius:11px;background:var(--accent-soft);color:var(--accent);display:grid;place-items:center;flex:none}
.med .name{font-size:17px}.med.draft{border-color:var(--warn);background:linear-gradient(var(--warn-soft),var(--card) 70%)}
.listens{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:10px}
.quotes q{font-family:ui-serif,Georgia,serif}
.actions{display:flex;gap:8px;margin-top:12px}.actions form{margin:0}
.btn{display:inline-flex;gap:6px;align-items:center;justify-content:center;font:600 15px system-ui,sans-serif;padding:9px 16px;border-radius:12px;border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer;text-decoration:none}
.btn:hover{filter:brightness(1.05)}.btn.ghost{background:transparent;color:var(--ink);border-color:var(--line)}
.btn.small{padding:6px 12px;font-size:14px;border-radius:10px}.btn.big{width:100%;padding:14px;font-size:17px;border-radius:14px}
.add .grid,.settings{display:grid;gap:10px}
.add .grid{grid-template-columns:2fr 1fr 1fr auto;margin-top:12px}
input{font:inherit;padding:10px 12px;border-radius:10px;border:1px solid var(--line);background:var(--bg);color:var(--ink);width:100%}
input:focus{outline:2px solid var(--accent);outline-offset:1px}
.settings label{display:grid;gap:4px;font-weight:600;font-size:14px}
.hero{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.stat{display:flex;flex-direction:column;gap:2px}.stat b{font:700 24px/1.2 ui-serif,Georgia,serif}
.label{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);display:flex;gap:4px;align-items:center}
.setup{border-color:var(--warn);background:var(--warn-soft);color:var(--warn)}.setup ul{margin:6px 0 10px;padding-left:20px}
.fridge-top{display:flex;gap:14px}.fridge-top img{width:150px;height:150px;object-fit:cover;border-radius:14px;flex:none;background:var(--bg)}
.fullness{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0 0}
.meter{display:flex;gap:3px}.meter i{width:16px;height:10px;border-radius:3px;background:var(--line)}
.meter.bad i.on{background:var(--bad)}.meter.warn i.on{background:var(--warn)}.meter.ok i.on{background:var(--ok)}
.places{display:grid;gap:8px}
.stars{font-size:13px;font-weight:600;color:#b7791f;white-space:nowrap}
.place{display:flex;gap:10px;align-items:center;padding:10px 12px;border:1px solid var(--line);border-radius:12px}
.place-actions{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
.stepper{list-style:none;display:flex;gap:6px;padding:0;margin:14px 0 4px;counter-reset:s}
.stepper li{flex:1;font-size:13px;padding:8px 6px;border-radius:10px;background:var(--bg);border:1px solid var(--line);text-align:center;color:var(--muted)}
.stepper li.done{background:var(--ok-soft);color:var(--ok);border-color:transparent}
.stepper li.now{background:var(--accent-soft);color:var(--accent);border-color:var(--accent);animation:pulse 1.4s ease-in-out infinite}
@keyframes pulse{50%{opacity:.55}}
.toast{position:sticky;top:58px;z-index:6;margin-top:12px;padding:10px 14px;border-radius:12px;background:var(--ok-soft);color:var(--ok);font-weight:600;box-shadow:var(--shadow)}
.hood{margin-top:36px}.pills{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}
.pill{font-size:13px;padding:4px 10px;border-radius:999px;border:1px solid var(--line);color:var(--muted);display:inline-flex;gap:6px;align-items:center}
.pill i{width:8px;height:8px;border-radius:50%;background:var(--line)}.pill.on{color:var(--ink)}.pill.on i{background:var(--ok)}
@media (max-width:600px){.hero{grid-template-columns:1fr 1fr}.hero .stat:first-child{grid-column:1/-1}
.add .grid{grid-template-columns:1fr 1fr}.add .grid input[name=name],.add .grid button{grid-column:1/-1}
.fridge-top img{width:104px;height:104px}.bar{grid-template-columns:110px 1fr 42px}.place{align-items:flex-start;flex-direction:column}
.place-actions{justify-content:flex-start}h1{font-size:26px}}
`;

// Both photo inputs shrink the picture in the browser before sending it; the
// fridge then follows the check's steps until it is done.
const SCRIPT = `
const k = new URLSearchParams(location.search).get('k');
const go = (msg, hash) => { location.href = '/?k=' + encodeURIComponent(k) + (msg ? '&msg=' + encodeURIComponent(msg) : '') + hash; };
async function sendPhoto(path, file) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * scale), height: Math.round(img.height * scale) });
  canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
  const image = canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  const r = await fetch(path + '?k=' + encodeURIComponent(k), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }) });
  return r.json();
}
document.getElementById('photo').onchange = async (e) => {
  const status = document.getElementById('photo-status');
  if (!e.target.files[0]) return;
  status.textContent = 'Reading the label…';
  try { const out = await sendPhoto('/meds/photo', e.target.files[0]); go(out.message || out.error, '#meds'); }
  catch { status.textContent = 'That photo could not be read. Type the name instead.'; }
};
document.getElementById('fridge-photo').onchange = async (e) => {
  const status = document.getElementById('fridge-status');
  if (!e.target.files[0]) return;
  status.textContent = 'Looking in her fridge…';
  try {
    const out = await sendPhoto('/fridge/photo', e.target.files[0]);
    if (!out.ok) { status.textContent = out.error; return; }
    go(out.message, '#fridge');
  } catch { status.textContent = 'That photo could not be read. Please try again.'; }
};
const steps = document.querySelector('.stepper[data-check]');
if (steps) (async () => {
  const order = [...steps.children].map((li) => li.dataset.stage);
  const text = document.querySelector('[data-stage-text]');
  for (;;) {
    const s = await (await fetch('/fridge/status?k=' + encodeURIComponent(k) + '&id=' + encodeURIComponent(steps.dataset.check))).json();
    if (s.done || s.error) return go('', '#fridge');
    const at = order.indexOf(s.stage);
    [...steps.children].forEach((li, n) => { li.className = n < at ? 'done' : n === at ? 'now' : ''; });
    if (text) text.textContent = s.message;
    await new Promise((r) => setTimeout(r, 2000));
  }
})();
const toast = document.querySelector('.toast');
if (toast) setTimeout(() => toast.remove(), 6000);
`;

export function renderPage(v) {
  const { p, key, msg, calls, checks, local } = v;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#c2562b"><title>Supper Call · ${esc(p.elder_name)}</title>
<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='#c2562b' stroke-width='2' stroke-linecap='round'>${ICON.bowl}</svg>`)}">
<style>${CSS}</style></head><body><div class="wrap">
<header class="masthead"><div class="logo">${icon('bowl', 28)}</div><div><h1>Supper Call</h1><p class="sub">${esc(p.elder_name)}'s evening check-ins, for ${esc(p.family_name)}</p></div></header>
<nav class="tabs"><a href="#today">Today</a><a href="#calls">Calls</a><a href="#meds">Medicines</a><a href="#fridge">Fridge</a><a href="#settings">Settings</a></nav>
${msg ? `<div class="toast" role="status">${esc(msg)}</div>` : ''}
${overview(v)}
${callsSection(calls, p, key)}
${medsSection(p, key)}
${fridgeSection(checks, p, key, local)}
${settingsSection(p, key)}
${hood(v)}
</div><script>${SCRIPT}</script></body></html>`;
}
