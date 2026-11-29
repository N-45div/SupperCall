// The tick. A tiny Fly Machine pings POST /tick every 20 minutes, which wakes
// the sleeping Sprite; this decides whether a call is due, retries a missed call
// once, and tells the family if nobody answered twice. The Machine has no idea
// of her timezone, so the Sprite keeps the clock: it compares local time in her
// timezone with call_time.
import { profile, readJson, writeJson, logEvent } from './lib/store.js';
import { placeCall } from './calls.js';
import { refreshCall } from './pipeline.js';
import { callFamily, noAnswerMessage } from './family.js';
import { push } from './notify.js';

export const RETRY_AFTER_MIN = 20; // wait this long before ringing again
export const WINDOW_MIN = 180; // don't start a first call more than 3 h late
const STALE_MIN = 10; // no webhook after this long → ask ElevenLabs

export function localNow(now, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: parts.weekday };
}

const toMinutes = (hhmm) => { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); };
const clock = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const minutesSince = (now, iso) => (now - new Date(iso)) / 60_000;

let running = null;
export function tick(now = new Date(), hooks = {}) {
  running ??= runTick(now, hooks).finally(() => { running = null; });
  return running;
}

async function runTick(now, hooks) {
  const p = profile();
  const { date, minutes, weekday } = localNow(now, p.timezone || 'UTC');
  let s = readJson('schedule.json', {});
  if (s.date !== date) s = { date, attempts: [] };
  const extras = {};
  for (const [name, fn] of Object.entries(hooks)) { // the weekly report…
    try { extras[name] = await fn({ now, date, minutes, weekday, profile: p }); } catch (err) { extras[name] = { error: err.message.slice(0, 200) }; }
  }
  const done = (action, detail = {}) => {
    Object.assign(s, { last_tick: now.toISOString(), last_action: action });
    writeJson('schedule.json', s);
    logEvent('tick', { date, local_time: clock(minutes), action, ...detail });
    return { action, date, local_time: clock(minutes), call_time: p.call_time, ...detail, ...extras };
  };

  if (p.paused) return done('paused');
  if (!p.phone) return done('no phone number in the profile yet');
  const start = toMinutes(p.call_time || '17:30');
  if (minutes < start) return done('not time yet');

  const last = s.attempts.at(-1);
  if (last) {
    let call = readJson(`calls/${last.conversation_id}.json`);
    if (!call?.processed_at && call?.outcome !== 'missed' && minutesSince(now, last.at) > STALE_MIN) {
      call = (await refreshCall(last.conversation_id).catch(() => null)) || call;
    }
    const outcome = call?.outcome || 'pending';
    if (outcome === 'completed') return done('done for today');
    if (outcome === 'pending') return done('call in progress', { conversation_id: last.conversation_id });
    if (s.attempts.length >= 2) {
      if (!s.no_answer_alert) {
        const [pushed, called] = await Promise.all([
          push({
            level: 'alert',
            title: `${p.elder_name} didn't answer tonight`,
            message: `Supper Call rang ${p.elder_name} twice and got no answer. It may be nothing, but you might want to give her a call.`,
          }),
          callFamily({ level: 'no_answer', message: noAnswerMessage(p) }, p),
        ]);
        Object.assign(s, { no_answer_alert: called, no_answer_push: pushed });
        return done('no answer twice: family told', { alerted: called.sent || pushed.sent });
      }
      return done('no answer twice');
    }
    if (minutesSince(now, last.at) < RETRY_AFTER_MIN) return done('missed: waiting to retry');
  } else if (minutes > start + WINDOW_MIN) {
    return done('too late for tonight\'s call');
  }

  const conversationId = await placeCall(p.phone, { reason: last ? 'retry' : 'scheduled' });
  s.attempts.push({ conversation_id: conversationId, at: now.toISOString() });
  return done(last ? 'retried the call' : 'placed the call', { conversation_id: conversationId });
}
