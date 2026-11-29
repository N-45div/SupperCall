// Pushover: the family's phone buzzes whenever the gate says tonight's call
// can't wait for the weekly report, with her label line and a link to the
// family page. The loud cases also get a phone call (family.js).
// Through the Sprites connector the app token is added by Fly; we send only the
// family's user key, which lives in the private profile on the Sprite.
import { api, connected } from './lib/connectors.js';
import { profile, runtime, logEvent } from './lib/store.js';

const PRIORITY = { emergency: 2, alert: 0, review: -1, info: 0 };
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

export function statusLink() {
  const { public_url: url, status_key: k } = runtime.get();
  return url && k ? `${url}/?k=${k}` : undefined;
}

// Returns { sent, level, request?, receipt?, reason? }. Never throws: a failed
// push is recorded on the call and shown on the status page instead.
export async function push({ level, title, message, url = statusLink(), urlTitle = 'Open Supper Call' }) {
  const user = profile().pushover_user;
  if (!user) return { sent: false, level, reason: 'no Pushover user key in the profile' };
  if (!(await connected('pushover'))) return { sent: false, level, reason: 'Pushover connector not added' };
  const body = {
    user,
    title: clip(title, 250),
    message: clip(message, 1024),
    html: 1,
    priority: PRIORITY[level] ?? 0,
    ...(level === 'emergency' ? { retry: 60, expire: 1800, sound: 'siren' } : {}),
    ...(url ? { url: clip(url, 512), url_title: clip(urlTitle, 100) } : {}),
  };
  try {
    const r = await api('pushover', '/1/messages.json', { method: 'POST', body, timeoutMs: 15_000 });
    logEvent('push.sent', { level, title: body.title });
    return { sent: true, level, request: r.request, ...(r.receipt ? { receipt: r.receipt } : {}) };
  } catch (err) {
    // Pushover blocks IPs that repeat rejected requests, so never retry blindly.
    logEvent('push.failed', { level, status: err.status, message: err.message.slice(0, 200) });
    return { sent: false, level, reason: `Pushover HTTP ${err.status ?? '?'}` };
  }
}

// The words on the family's lock screen.
export function alertFor(call, decision, p = profile()) {
  const name = p.elder_name;
  const f = call.facts || {};
  const day = [
    f.meals_eaten != null && `${f.meals_eaten} meal${f.meals_eaten === 1 ? '' : 's'}`,
    f.fluids_cups != null && `~${f.fluids_cups} cups to drink`,
    f.meds_taken && f.meds_taken !== 'unknown' && `meds: ${f.meds_taken}`,
    f.appetite && f.appetite !== 'unknown' && `appetite ${f.appetite}`,
  ].filter(Boolean).join(' · ');
  const alerts = (call.findings || []).filter((x) => x.severity === 'alert');

  if (decision.level === 'emergency') {
    const said = call.red_flag?.what_she_said || f.concerns || 'an emergency symptom';
    return {
      title: `${name} may need help now`,
      message: `On tonight's call ${esc(name)} said: <i>“${esc(said)}”</i>. Supper Call told her to hang up and call ${esc(p.emergency_number)}. Please call her now.`,
    };
  }
  if (decision.level === 'alert' && alerts.length) {
    const first = alerts[0];
    const title = `${name}: ${first.trigger} with ${first.drug}`;
    const body = alerts.map((x) => `<b>${esc(x.drug)}</b> + ${esc(x.trigger)}. Her label says: <i>“${esc(x.label_quote)}”</i>\nAsk the pharmacist: ${esc(x.pharmacist_question)}`).join('\n\n');
    return { title, message: `${body}\n\n${esc(day)}` };
  }
  const why = decision.reasons.join('; ');
  return {
    title: decision.level === 'review' ? `${name}: tonight's call needs a human read` : `${name}: worth a call tonight`,
    message: `${esc(call.summary || '')}\n\n${esc(day)}\n<i>Why: ${esc(why)}</i>`,
  };
}
