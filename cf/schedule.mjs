// Fixed WhatsApp schedule (Israel time). Runs from the Worker's cron every 15 minutes; each job fires once per day.
import { ilNow, dailyMsgs, weeklyMsgs, mgrWeekly, tomorrowMsgs, groupCalText } from './johnny.mjs';

const hm = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay();
const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// day: 0=Sun … 6=Sat. at: HH:MM. Jobs return a list of {to, text}.
export const JOBS = [
  { id: 'weekly-reps', days: [4], at: '20:30', run: (docs, d) => weeklyMsgs(docs, d).map(x => ({ to: x.phone, text: x.text, name: x.name })) },
  { id: 'weekly-mgrs', days: [4], at: '20:30', run: (docs, d) => { const c = docs['config/main'] || {}, t = mgrWeekly(docs, d); return [c.mgrPhone, c.idoPhone, c.partnerPhone].filter(Boolean).map(to => ({ to, text: t })); } },
  { id: 'daily-reps', days: [0, 1, 2, 3, 4], at: '20:15', run: (docs, d) => dailyMsgs(docs, d).map(x => ({ to: x.phone, text: x.text, name: x.name })) },
  { id: 'tomorrow-reps', days: [0, 1, 2, 3, 4], at: '19:00', run: (docs, d) => tomorrowMsgs(docs, addD(d, 1), { empty: dow(d) <= 3, groupAndIdo: true }) },
  { id: 'sunday-reps-fri', days: [5], at: '11:00', run: (docs, d) => tomorrowMsgs(docs, addD(d, 2), { empty: false, groupAndIdo: true }) },
  { id: 'sunday-reps-sat', days: [6], at: '19:00', run: (docs, d) => tomorrowMsgs(docs, addD(d, 1), { empty: false, groupAndIdo: false }) },
  { id: 'sunday-group', days: [6], at: '19:00', run: (docs, d) => { const g = (docs['config/main'] || {}).waGroup; return g ? [{ to: g, text: groupCalText(docs, addD(d, 1)) + '\n\nשבוע מצוין לכולם! לוודא הגעות למחר ולעדכן בבקשה 🙏' }] : []; } },
];

// store: DO storage; send(to, text) -> {ok}. Returns a log.
export async function runSchedule(docs, store, send) {
  const { date, time } = ilNow(), now = hm(time), log = [];
  if ((docs['config/main'] || {}).waSchedule === false) return ['schedule off'];
  for (const j of JOBS) {
    const t = hm(j.at);
    if (!j.days.includes(dow(date)) || now < t || now > t + 50) continue;
    const key = `sched:${j.id}:${date}`;
    if (await store.get(key)) continue;
    await store.put(key, time); // mark first, so a slow run is never sent twice
    let ok = 0, bad = [];
    for (const m of j.run(docs, date)) { if (!m.to) { bad.push(m.name || '?'); continue; } const r = await send(m.to, m.text); r.ok ? ok++ : bad.push(m.name || m.to); }
    log.push(`${j.id}: ${ok} sent${bad.length ? ', failed: ' + bad.join(', ') : ''}`);
    await store.put(key, { at: time, ok, bad });
  }
  return log;
}
