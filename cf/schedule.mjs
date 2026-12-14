// Fixed WhatsApp schedule (Israel time). Runs from the Worker's cron every 15 minutes; each job fires once per day.
import { ilNow, dailyMsgs, weeklyMsgs, mgrWeekly, tomorrowMsgs, groupCalText, mgrCalList, campaignBlock, newLeadsText, leadsByRep } from './johnny.mjs';

const hm = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay();
const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

// day: 0=Sun … 6=Sat. at: HH:MM. Jobs return a list of {to, text}.
export const JOBS = [
  { id: 'weekly-reps', days: [4], at: '20:30', report: () => 'שלחתי לכל המתאמים באופן אישי את הסיכום השבועי שלהם.', run: (docs, d) => weeklyMsgs(docs, d).map(x => ({ to: x.phone, text: x.text, name: x.name })) },
  { id: 'weekly-mgrs', days: [4], at: '20:30', run: (docs, d) => { const c = docs['config/main'] || {}, t = mgrWeekly(docs, d), camp = campaignBlock(docs, d); return [[c.mgrPhone, 1], [c.idoPhone, 0], [c.partnerPhone, 1]].filter(x => x[0]).map(([to, withCamp]) => ({ to, text: withCamp && camp ? t + '\n' + camp : t })); } }, // campaigns: Haim + Ben Reuveni only
  { id: 'leads-haim', days: [0, 1, 2, 3, 4], at: '20:15', run: (docs, d) => { const c = docs['config/main'] || {}; return c.mgrPhone ? [{ to: c.mgrPhone, text: leadsByRep(docs, d) }] : []; } },
  { id: 'daily-reps', days: [0, 1, 2, 3, 4], at: '20:15', report: () => 'שלחתי לכל המתאמים באופן אישי את הסיכום היומי שלהם.', run: (docs, d) => dailyMsgs(docs, d).map(x => ({ to: x.phone, text: x.text, name: x.name })) },
  { id: 'tomorrow-reps', days: [0, 1, 2, 3, 4], at: '19:00', report: (docs, d) => 'שלחתי בוואטסאפ לכל המתאמים באופן אישי את הפגישות שלהם למחר לוידוא הגעה.\n\n' + mgrCalList(docs, addD(d, 1)), run: (docs, d) => tomorrowMsgs(docs, addD(d, 1), { empty: dow(d) <= 3, groupAndIdo: true }) },
  { id: 'sunday-reps-fri', days: [5], at: '11:00', hello: 'כמעט שבת שלום', report: (docs, d) => 'שלחתי בוואטסאפ לכל המתאמים באופן אישי את הפגישות שלהם ליום ראשון לוידוא הגעה. אני מתזכר אותם גם בשבת בשעה 19:00.\n\n' + mgrCalList(docs, addD(d, 2)), run: (docs, d) => tomorrowMsgs(docs, addD(d, 2), { empty: false, groupAndIdo: true }) },
  { id: 'sunday-reps-sat', days: [6], at: '19:00', hello: 'שבוע טוב', report: (docs, d) => 'תזכרתי שוב את כל המתאמים באופן אישי לוודא הגעה לפגישות של מחר, וגם שלחתי לקבוצה את היומן המלא.\n\n' + mgrCalList(docs, addD(d, 1)), run: (docs, d) => tomorrowMsgs(docs, addD(d, 1), { empty: false, groupAndIdo: false }) },
  { id: 'sunday-group', days: [6], at: '19:00', run: (docs, d) => { const g = (docs['config/main'] || {}).waGroup; return g ? [{ to: g, text: groupCalText(docs, addD(d, 1)) + '\n\nשבוע מצוין לכולם! לוודא הגעות למחר ולעדכן בבקשה 🙏' }] : []; } },
];

// One-time changes by date: job id -> new time, or null to skip that day.
const ONE_OFF = {
  '2026-12-12': { 'sunday-reps-sat': '18:00', 'sunday-group': null, // Haim: 18:00 this Saturday, coordinators only (Ido already sent the group)
    'report:sunday-reps-sat': 'תזכרתי שוב את כל המתאמים באופן אישי לוודא הגעה לפגישות של מחר (לקבוצה לא שלחתי – עידו כבר שלח).' },
};

// store: DO storage; send(to, text) -> {ok}. Returns a log.
export async function runSchedule(docs, store, send) {
  const { date, time } = ilNow(), now = hm(time), log = [];
  if ((docs['config/main'] || {}).waSchedule === false) return ['schedule off'];
  // One-time (Fri 11.12, from 12:30): make sure Sunday reminders went out, then report to the managers.
  if (date === '2026-12-11' && now >= hm('12:30') && !(await store.get('sched:onetime-mgr-sun:2026-12-11'))) {
    await store.put('sched:onetime-mgr-sun:2026-12-11', time);
    const j = JOBS.find(x => x.id === 'sunday-reps-fri'), k = 'sched:sunday-reps-fri:2026-12-11';
    let st = await store.get(k), bad = [];
    if (!st || typeof st !== 'object') {
      let ok = 0;
      for (const m of j.run(docs, date)) { if (!m.to) { bad.push(m.name || '?'); continue; } const r = await send(m.to, m.text); r.ok ? ok++ : bad.push(m.name || m.to); }
      st = { at: time, ok, bad }; await store.put(k, st);
    } else bad = st.bad || [];
    await reportToManagers(docs, send, j.hello, j.report(docs, date) + (bad.length ? `\n\n⚠️ לא נשלח ל: ${bad.join(', ')}` : ''));
    log.push('onetime manager report sent');
  }
  for (const j of JOBS) {
    const ov = ONE_OFF[date] && j.id in ONE_OFF[date] ? ONE_OFF[date][j.id] : undefined;
    if (ov === null) continue; // skipped this date
    const t = hm(ov || j.at);
    if (!j.days.includes(dow(date)) || now < t || now > t + 50) continue;
    const key = `sched:${j.id}:${date}`;
    if (await store.get(key)) continue;
    await store.put(key, time); // mark first, so a slow run is never sent twice
    let ok = 0, bad = [];
    for (const m of j.run(docs, date)) { if (!m.to) { bad.push(m.name || '?'); continue; } const r = await send(m.to, m.text); r.ok ? ok++ : bad.push(m.name || m.to); }
    log.push(`${j.id}: ${ok} sent${bad.length ? ', failed: ' + bad.join(', ') : ''}`);
    await store.put(key, { at: time, ok, bad });
    if (j.report) await reportToManagers(docs, send, j.hello, (ONE_OFF[date]?.['report:' + j.id] || j.report(docs, date)) + (bad.length ? `\n\n⚠️ לא נשלח ל: ${bad.join(', ')}` : ''));
  }
  return log;
}

// After every automatic action: a short report to the managers (Haim, Ido, Ben Reuveni).
export async function reportToManagers(docs, send, hello, body) {
  const c = docs['config/main'] || {};
  for (const [name, ph] of [['חיים', c.mgrPhone], ['עידו', c.idoPhone], ['בן', c.partnerPhone]]) if (ph) await send(ph, `היי ${name}${hello ? ' ' + hello : ''} 👋\n${body}`);
}
