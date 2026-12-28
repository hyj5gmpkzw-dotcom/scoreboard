// Johnny – the WhatsApp assistant. Answers ONLY Haim; anything that sends messages to others is previewed and needs "כן".
const TZ = 'Asia/Jerusalem';
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const FEMALE = new Set(['ימית', 'מאי', 'מיכל']);

export const ilNow = () => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  const g = t => f.find(x => x.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour').replace('24', '00')}:${g('minute')}` };
};
const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay();
const heDay = d => `יום ${DAYS[dow(d)]} ${+d.slice(8)}.${+d.slice(5, 7)}`;
const v = (e, f) => e?.[f]?.v == null ? null : Number(e[f].v);
const hm = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const first = n => String(n || '').split(' ')[0];
const g = (name, rep) => (FEMALE.has(first(name)) || rep?.female) ? (m, f) => f : (m) => m;

const heWd = d => ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][dow(d)];
// "מחר", "יום ראשון", "אתמול", "12/12" ... -> YYYY-MM-DD (null if no day was named)
export function parseDay(text, today) {
  const t = text.replace(/(\d)\.(\d)/g, '$1/$2').replace(/[?!.,]/g, ' ');
  if (/מחרתיים/.test(t)) return addD(today, 2);
  if (/מחר/.test(t)) return addD(today, 1);
  if (/שלשום/.test(t)) return addD(today, -2);
  if (/אתמול/.test(t)) return addD(today, -1);
  if (/היום/.test(t)) return today;
  const m = /(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/.exec(t);
  if (m) { let y = m[3] ? +m[3] : +today.slice(0, 4); if (y < 100) y += 2000; return `${y}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`; }
  for (let i = 0; i < 7; i++) if (new RegExp('(יום\\s+)?' + DAYS[i] + '(?![א-ת])').test(t)) { let n = (i - dow(today) + 7) % 7; if (/שעבר|הקודם/.test(t)) n -= 7; return addD(today, n); }
  return null;
}

const repName = (docs, id, m) => docs['reps/' + id]?.name || m?.coordRaw || 'לא משויך';
const mark = m => m.canc ? '❌ בוטל' : m.arr === 1 ? '✅ הגיע' : '⏳ לוודא הגעה';

export function calText(docs, d) {
  const day = docs['days/' + d], L = (day?.cal || []).slice().sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  if (!day?.cal) return `אין לי נתוני יומן ל${heDay(d)} (אני רואה יומן מ־14 יום אחורה עד 14 יום קדימה).`;
  if (!L.length) return `אין פגישות ב${heDay(d)}.`;
  const by = {};
  for (const m of L) (by[m.rep || m.coordRaw] = by[m.rep || m.coordRaw] || []).push(m);
  const act = L.filter(m => !m.canc).length;
  const head = `📅 ${heDay(d)}: ${L.length} פגישות (${act} פעילות${L.length - act ? `, ${L.length - act} בוטלו` : ''})`;
  return [head, ...Object.entries(by).map(([k, ms]) => `\n*${repName(docs, k, ms[0])}* (${ms.length}):\n` + ms.map(m => `${m.time} ${m.client}${m.ph5 ? ' …' + m.ph5 : ''} – ${mark(m)}`).join('\n'))].join('\n');
}

// arrival rate from the calendar: arrived / (arrived + cancelled), last 60 days up to today
function arrivalRate(docs, id, today) {
  let a = 0, c = 0, ta = 0, tc = 0;
  for (let d = addD(today, -60); d <= today; d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) {
    if (m.arr === 1) { ta++; if (m.rep === id) a++; } else if (m.canc) { tc++; if (m.rep === id) c++; }
  }
  if (a + c >= 3) return { r: a / (a + c), own: true };
  return { r: ta + tc ? ta / (ta + tc) : 0.3, own: false };
}
function weekCal(docs, id, from, to) {
  const out = { n: 0, a: 0, c: 0, open: 0, canc: [] };
  for (let d = from; d <= to; d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) if (m.rep === id) {
    const skip = docs['reps/' + id]?.cancSkip || {}; // clients the rep asked to drop from the cancellations list (20.12)
    out.n++; if (m.arr === 1) out.a++; else if (m.canc) { out.c++; if (!skip[m.ph5] && !skip[m.client]) out.canc.push(m); } else out.open++;
  }
  return out;
}
function sumAct(docs, id, from, to) {
  let t = 0, m = 0, a = 0, n = 0, l = null;
  for (let d = from; d <= to; d = addD(d, 1)) { const e = docs['days/' + d]?.entries?.[id]; if (v(e, 'leads') != null) l = (l || 0) + v(e, 'leads'); if (!e || (v(e, 'tasks') == null && v(e, 'meetings') == null)) continue; n++; t += v(e, 'tasks') || 0; m += v(e, 'meetings') || 0; a += v(e, 'arrivals') || 0; }
  return { t, m, a, n, l };
}
function potential(docs, id, name, rep, today, wk) {
  const G = g(name, rep), R = arrivalRate(docs, id, today), L = [];
  if (!wk.c) return L;
  const exp = Math.round(wk.c * R.r * 10) / 10;
  L.push('', `🔁 השבוע ${wk.c > 1 ? `בוטלו לך ${wk.c} פגישות` : 'בוטלה לך פגישה אחת'}:`, ...wk.canc.map(m => `• ${m.client}${m.ph5 ? ' …' + m.ph5 : ''}`), '');
  L.push(`📈 יחס ההגעה ${R.own ? 'שלך' : 'בצוות'} הוא ${Math.round(R.r * 100)}%. אם ${G('תתאם', 'תתאמי')} מחדש את כל הביטולים, לפי היחס הזה ${Math.max(1, Math.round(exp)) > 1 ? `צפויות לך עוד כ־${Math.round(exp)} הגעות` : 'צפויה לך לפחות עוד הגעה אחת'}. ${G('שים', 'שימי')} לב לא לפספס ${wk.c > 1 ? 'אותן' : 'אותה'}!`);
  return L;
}
// month-end arrival forecast: arrivals so far this month (calendar ✅) projected over the remaining Sun–Thu work days
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
function monthForecast(docs, id, today, G) {
  const ms = today.slice(0, 8) + '01', me = addD(new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 1)).toISOString().slice(0, 10), -1);
  let a = 0, done = 0, left = 0;
  for (let d = ms; d <= me; d = addD(d, 1)) {
    if (d <= today) for (const m of docs['days/' + d]?.cal || []) if (m.rep === id && m.arr === 1) a++;
    if (dow(d) > 4) continue;
    if (d <= today) done++; else left++;
  }
  if (!done || !a) return [];
  const rest = a / done * left, f = Math.round(a + rest), f2 = Math.round(a + rest * 1.2), mn = MONTHS[+today.slice(5, 7) - 1];
  return [`📆 תחזית ל${mn}: עד היום ${a} הגעות. בקצב הנוכחי ${G('תסיים', 'תסיימי')} את החודש עם כ־${f} הגעות. אם ${G('תעלה', 'תעלי')} את קצב התיאומים ב־20% – ${G('אתה צפוי', 'את צפויה')} להגיע לכ־${Math.max(f2, f + (rest > 0 ? 1 : 0))} הגעות החודש 🚀`];
}
function usesToChat(docs, id, from, to) { for (let d = from; d <= to; d = addD(d, 1)) if (docs['days/' + d]?.tc?.[id]?.calls) return true; return false; }
const activeReps = docs => Object.entries(docs).filter(([k, x]) => k.startsWith('reps/') && x.active !== false).map(([k, x]) => ({ id: k.slice(5), ...x }));

// Simple, short messages: what happened + what to do next. No percentages.
function forecastNums(docs, id, today) {
  const ms = today.slice(0, 8) + '01', me = addD(new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 1)).toISOString().slice(0, 10), -1);
  let a = 0, done = 0, left = 0;
  for (let d = ms; d <= me; d = addD(d, 1)) {
    if (d <= today) for (const m of docs['days/' + d]?.cal || []) if (m.rep === id && m.arr === 1) a++;
    if (dow(d) > 4) continue;
    if (d <= today) done++; else left++;
  }
  if (!done || !a || !left) return null;
  const rest = a / done * left, f = Math.round(a + rest), f2 = Math.max(Math.round(a + rest * 1.2), f + 1);
  return { f, f2 };
}
function steps(docs, rep, today, wk, opts) {
  const G = g(rep.name, rep), S = [], R = arrivalRate(docs, rep.id, today), back = wk.c ? Math.round(wk.c * R.r) : 0;
  S.push(opts.lowMeet ? `לקבוע כל יום 2–4 פגישות. ${opts.lowMeetTxt}` : 'להמשיך לקבוע כל יום 2–4 פגישות 👍');
  if (wk.c) {
    S.push(`להתקשר לכל מי שביטל ולקבוע מחדש:\n${wk.canc.map(m => `• ${m.client}${m.ph5 ? ' …' + m.ph5 : ''}`).join('\n')}`);
    S.push(back ? `אם ${G('תתאם', 'תתאמי')} אותם שוב – לפי אחוז ההגעה שלך יגיעו מהם עוד ${back === 1 ? 'פגישה אחת' : back + ' פגישות'}.` : `כל פגישה ${G('שתחזיר', 'שתחזירי')} – היא עוד סיכוי להגעה!`);
  }
  if (opts.lowTasks) S.push(`לבקש מבן ראובני או מעידו לחבר ${G('אותך', 'אותך')} לחייגן האוטומטי של ToChat – ככה ${G('תדבר', 'תדברי')} עם הרבה יותר אנשים כל יום.`);
  return { lines: S.map((x, i) => `${i + 1}. ${x}`), back, R };
}
const was = (cur, prev, label) => prev == null ? '' : ` (${label}: ${prev}${cur > prev ? ' ⬆️' : cur < prev ? ' ⬇️' : ''})`;
function headLines(G, o, p, label) {
  p = p || {};
  const L = [];
  if (o.l != null) L.push(`🆕 ${G('קיבלת', 'קיבלת')} ${o.l} ${o.l === 1 ? 'ליד חדש' : 'לידים חדשים'}${was(o.l, p.l, label)}`);
  L.push(`📅 ${G('קבעת', 'קבעת')} ${o.m} ${o.m === 1 ? 'פגישה' : 'פגישות'}${was(o.m, p.m, label)}`);
  if (o.t != null) L.push(`📞 ${G('עשית', 'עשית')} ${o.t} משימות${o.tpd != null ? `, בערך ${Math.round(o.tpd)} ביום` : ''}${was(o.t, p.t, label)}`);
  L.push(`✅ ${o.a} ${o.a === 1 ? 'לקוח הגיע' : 'לקוחות הגיעו'} לפגישה${was(o.a, p.a, label)}`);
  L.push(`❌ ${o.c} ${o.c === 1 ? 'פגישה בוטלה' : 'פגישות בוטלו'}${was(o.c, p.c, label)}`);
  if (o.pct != null) L.push(`📈 אחוז הגעה: ${o.pct}% מהפגישות שלך הגיעו${p.pct != null ? ` (${label}: ${p.pct}%)` : ''}`);
  if (o.rank) L.push(`🏆 מקום ${o.rank} בצוות${p.rank ? ` (${label}: מקום ${p.rank})` : ''}`);
  return L;
}
const pct = (a, c) => a + c ? Math.round(a / (a + c) * 100) : null;
function lastMonthArrivals(docs, id, today) {
  const ms = today.slice(0, 8) + '01', pe = addD(ms, -1), ps = pe.slice(0, 8) + '01';
  let a = 0, wd = 0, have = 0;
  for (let d = ps; d <= pe; d = addD(d, 1)) { const cal = docs['days/' + d]?.cal; if (dow(d) <= 4) { wd++; if (cal) have++; } for (const m of cal || []) if (m.rep === id && m.arr === 1) a++; }
  return wd && have / wd >= 0.8 ? a : null;
}
function rocket(G, F, back, lm) {
  if (!F) return [];
  return ['', `🚀 אם ${G('תעשה', 'תעשי')} את זה – ${G('תגיע', 'תגיעי')} החודש לבערך ${F.f2 + back} הגעות\nבמקום ${F.f}${lm != null ? ` (חודש שעבר: ${lm})` : ''}.`];
}
export function dailyMsgs(docs, d) {
  const day = docs['days/' + d] || {}, ws = addD(d, -dow(d)), out = [];
  for (const rep of activeReps(docs)) {
    const e = day.entries?.[rep.id], m = v(e, 'meetings') ?? 0, t = v(e, 'tasks');
    const cal = (day.cal || []).filter(x => x.rep === rep.id);
    if (t == null && v(e, 'meetings') == null && !cal.length) continue;
    const G = g(rep.name, rep), wk = weekCal(docs, rep.id, ws, d);
    const st = steps(docs, rep, d, wk, { lowMeet: m < 2, lowMeetTxt: `היום ${m === 0 ? 'לא קבעת' : 'קבעת רק ' + m}.` });
    const pd = addD(d, -7); // compare with the same weekday last week (Sunday vs last Sunday…)
    const pday = docs['days/' + pd] || {}, pe = pday.entries?.[rep.id], pcal = (pday.cal || []).filter(x => x.rep === rep.id);
    const a = cal.filter(x => x.arr === 1).length, c = cal.filter(x => x.canc).length, pa = pcal.filter(x => x.arr === 1).length, pc = pcal.filter(x => x.canc).length;
    const L = [`היי ${first(rep.name)} 👋 ככה היה היום:`, ...headLines(G, { l: null, m, t, a, c, pct: pct(a, c) }, { l: null, m: v(pe, 'meetings') ?? 0, t: v(pe, 'tasks'), a: pa, c: pc, pct: pct(pa, pc) }, `${heWd(d)} שעבר`),
      '', '*מה עושים מחר:*', '', ...st.lines, ...rocket(G, forecastNums(docs, rep.id, d), st.back, lastMonthArrivals(docs, rep.id, d)), '', 'בהצלחה מחר! 💪'];
    out.push({ id: rep.id, name: rep.name, phone: rep.phone || '', text: L.join('\n') });
  }
  return out;
}
export function weeklyMsgs(docs, today) {
  const ws = addD(today, -dow(today)), we = addD(ws, 5), reps = activeReps(docs);
  const pws = addD(ws, -7), pwe = addD(ws, -2);
  const rows = reps.map(r => ({ r, s: sumAct(docs, r.id, ws, today), wk: weekCal(docs, r.id, ws, we), ps: sumAct(docs, r.id, pws, pwe), pw: weekCal(docs, r.id, pws, pwe) })).filter(x => x.s.n || x.wk.n);
  const tot = rows.reduce((a, x) => [a[0] + x.s.t, a[1] + x.s.n], [0, 0]), teamTpd = tot[1] ? tot[0] / tot[1] : 0, out = [];
  for (const { r, s, wk, ps, pw } of rows) {
    const prank = ps.n ? 1 + rows.filter(x => x.ps.m > ps.m).length : null;
    const G = g(r.name, r), rank = 1 + rows.filter(x => x.s.m > s.m).length, perDay = s.n ? s.m / s.n : 0, tpd = s.n ? s.t / s.n : null;
    const st = steps(docs, r, today, wk, { lowMeet: perDay < 2, lowMeetTxt: `השבוע ${G('קבעת', 'קבעת')} ${perDay < 1 ? 'פחות מפגישה אחת' : 'בערך פגישה אחת'} ביום – צריך יותר!`, lowTasks: s.n && tpd < teamTpd * 0.8 && !usesToChat(docs, r.id, ws, today) });
    const L = [`היי ${first(r.name)} 👋 ככה היה השבוע שלך:`, ...headLines(G, { l: s.l, m: s.m, t: s.t, tpd, a: wk.a, c: wk.c, pct: pct(wk.a, wk.c), rank }, ps.n ? { l: ps.l, m: ps.m, t: ps.t, a: pw.a, c: pw.c, pct: pct(pw.a, pw.c), rank: prank } : {}, 'שבוע שעבר'),
      '', '*מה עושים בשבוע הבא:*', '', ...st.lines, ...rocket(G, forecastNums(docs, r.id, today), st.back, lastMonthArrivals(docs, r.id, today)), '', 'שבוע טוב! 💪'];
    out.push({ id: r.id, name: r.name, phone: r.phone || '', text: L.join('\n') });
  }
  return out;
}
export function confirmMsgs(docs, d) {
  const L = (docs['days/' + d]?.cal || []).filter(m => !m.canc && m.arr !== 1), by = {};
  for (const m of L) if (m.rep) (by[m.rep] = by[m.rep] || []).push(m);
  return Object.entries(by).map(([id, ms]) => {
    const rep = docs['reps/' + id] || {}, G = g(rep.name, rep);
    return { id, name: rep.name, phone: rep.phone || '', text: [`היי ${first(rep.name)} 👋 יש לך ${ms.length > 1 ? `${ms.length} פגישות` : 'פגישה'} ב${heDay(d)}:`, ...ms.map(m => `• ${m.time} ${m.client}${m.ph5 ? ' …' + m.ph5 : ''}`), '', `${G('תוודא', 'תוודאי')} הגעה עם כל אחד ${G('ותעדכן', 'ותעדכני')} בבמבי. תודה! 🙏`].join('\n') };
  });
}

// Returns { reply, pending? }. pending = list of {name, phone, text} waiting for "כן".
export function handle(docs, text, pending) {
  const { date: today, time } = ilNow(), q = text.trim();
  if (pending && /^(כן|שלח|אשר|מאשר|יאללה)/.test(q)) return { send: pending };
  if (pending && /^(לא|בטל|עזוב)/.test(q)) return { reply: 'ביטלתי, לא נשלח כלום.', clear: true };
  const d = parseDay(q, today);
  const preview = (list, what) => {
    const ok = list.filter(x => x.phone), miss = list.filter(x => !x.phone);
    if (!ok.length) return { reply: `אין למי לשלוח ${what}${miss.length ? ` (חסר טלפון: ${miss.map(x => x.name).join(', ')})` : ''}.` };
    return { reply: `אשלח ${what} ל־${ok.length} מתאמים: ${ok.map(x => first(x.name)).join(', ')}${miss.length ? `\n(חסר טלפון: ${miss.map(x => x.name).join(', ')})` : ''}\n\nלדוגמה – ההודעה ל${first(ok[0].name)}:\n\n${ok[0].text}\n\nלשלוח? תענה *כן* או *לא*`, pending: ok };
  };
  if (/וודא|לוודא|אישור הגעה|לאשר הגעה/.test(q) && /(^|\s)(שלח|תשלח)(\s|$)/.test(q)) return preview(confirmMsgs(docs, d || addD(today, 1)), `בקשה לוודא הגעה ל${heDay(d || addD(today, 1))}`);
  if (/סיכום.*שבוע|שבועי/.test(q)) {
    // "last week" on a workday = the week before; on Friday/Saturday the week that just ended
    let wd = today; const dw = new Date(today + 'T12:00:00Z').getUTCDay();
    if (/שעבר|קודם/.test(q) && dw <= 4) { wd = new Date(Date.parse(today + 'T12:00:00Z') - (dw + 3) * 864e5).toISOString().slice(0, 10); }
    return /(^|\s)(שלח|תשלח)(\s|$)/.test(q) ? preview(weeklyMsgs(docs, wd), 'סיכום שבועי') : { reply: weeklyMsgs(docs, wd).map(x => x.text).join('\n\n———\n\n') || 'אין נתונים לשבוע הזה.' };
  }
  if (/סיכום/.test(q)) { const dd = d || today; return /(^|\s)(שלח|תשלח)(\s|$)/.test(q) ? preview(dailyMsgs(docs, dd), `סיכום יום (${heDay(dd)})`) : { reply: dailyMsgs(docs, dd).map(x => x.text).join('\n\n———\n\n') || 'אין נתונים ליום הזה.' }; }
  if (/יומן|פגיש/.test(q)) return { reply: calText(docs, d || today) };
  return null; // let the caller handle board / disconnected / help
}

// ---- Manager weekly report (Haim, Ido, Ben) ----
export function mgrWeekly(docs, today) {
  const ws = addD(today, -dow(today)), we = addD(ws, 5), pws = addD(ws, -7), pwe = addD(ws, -2);
  const W = (a, b, id) => { const s = sumAct(docs, id, a, b), c = weekCal(docs, id, a, b); return { l: s.l || 0, m: s.m, t: s.t, n: s.n, a: c.a, c: c.c }; };
  const rows = activeReps(docs).map(r => ({ r, s: W(ws, we, r.id), p: W(pws, pwe, r.id) })).filter(x => x.s.n || x.s.a || x.s.c).sort((x, y) => y.s.m - x.s.m || y.s.a - x.s.a);
  const T = (k, w) => rows.reduce((a, x) => a + x[w][k], 0), arrow = (c, p) => c > p ? ' ⬆️' : c < p ? ' ⬇️' : '';
  const line = (ic, lbl, k) => `${ic} ${lbl}: ${T(k, 's').toLocaleString('en')} (${T(k, 'p').toLocaleString('en')}${arrow(T(k, 's'), T(k, 'p'))})`;
  const pc = (a, c) => a + c ? Math.round(a / (a + c) * 100) : 0;
  const medal = ['🥇', '🥈', '🥉'];
  const L = [`📊 *סיכום שבועי – צוות מתאמים (${+ws.slice(8)}.${+ws.slice(5, 7)}–${+today.slice(8)}.${+today.slice(5, 7)})*`, '', '*הצוות השבוע* (בסוגריים: שבוע שעבר)',
    line('🆕', 'לידים', 'l'), line('📅', 'תיאומים', 'm'), line('📞', 'משימות', 't'), line('✅', 'הגעות', 'a'), line('❌', 'ביטולים', 'c'),
    `📈 אחוז הגעה: ${pc(T('a', 's'), T('c', 's'))}% (${pc(T('a', 'p'), T('c', 'p'))}%)`, '', '*לפי מתאם* – לידים / תיאומים / הגעות / ביטולים',
    ...rows.map((x, i) => `${medal[i] || ''}${medal[i] ? ' ' : ''}${first(x.r.name)}: ${x.s.l} / ${x.s.m}${x.p.n ? ` (${x.p.m})` : ''} / ${x.s.a} / ${x.s.c}`)];
  const good = [], bad = [], todo = [];
  const top = rows[0]; if (top) good.push(`${first(top.r.name)} מוביל עם ${top.s.m} תיאומים ו־${top.s.a} הגעות.`);
  const jump = rows.filter(x => x.p.n && x.s.m >= x.p.m + 3).sort((a, b) => (b.s.m - b.p.m) - (a.s.m - a.p.m))[0]; if (jump) good.push(`${first(jump.r.name)} קפץ מ־${jump.p.m} ל־${jump.s.m} תיאומים.`);
  if (T('c', 's') < T('c', 'p')) good.push(`הביטולים ירדו מ־${T('c', 'p')} ל־${T('c', 's')}.`);
  const onTarget = rows.filter(x => x.s.n && x.s.m / x.s.n >= 2).map(x => first(x.r.name));
  bad.push(`רק ${onTarget.length ? onTarget.join(', ') : 'אף אחד'} ${onTarget.length === 1 ? 'עומד' : 'עומדים'} ביעד של 2 תיאומים ביום.`);
  rows.filter(x => x.s.c >= 3 && x.s.c > x.s.a * 2).forEach(x => bad.push(`${first(x.r.name)}: ${x.s.c} ביטולים מול ${x.s.a === 1 ? 'הגעה אחת' : x.s.a + ' הגעות'} – לבדוק אישורי הגעה.`));
  const avgT = T('t', 's') / Math.max(1, rows.reduce((a, x) => a + x.s.n, 0));
  rows.filter(x => x.s.n && x.s.t / x.s.n > avgT * 1.3 && x.s.m / x.s.n < 1).forEach(x => bad.push(`${first(x.r.name)}: ${x.s.t} משימות ורק ${x.s.m} תיאומים – ${g(x.r.name, x.r)('מדבר הרבה ולא סוגר', 'מדברת הרבה ולא סוגרת')}.`));
  rows.filter(x => x.s.n && x.s.t / x.s.n < avgT * 0.4).forEach(x => bad.push(`${first(x.r.name)}: רק ${x.s.t} משימות בכל השבוע.`));
  rows.filter(x => x.p.n && x.p.m >= 4 && x.s.m <= x.p.m / 2).forEach(x => bad.push(`${first(x.r.name)} ${g(x.r.name, x.r)('ירד', 'ירדה')} מ־${x.p.m} ל־${x.s.m} תיאומים.`));
  const R = (() => { const a = T('a', 's'), c = T('c', 's'); return a + c ? a / (a + c) : 0.3; })();
  if (T('c', 's')) todo.push(`כל מתאם חוזר לביטולים שלו – ${T('c', 's')} ביטולים, בערך ${Math.round(T('c', 's') * R)} הגעות נוספות.`);
  const toChat = rows.filter(x => x.s.n && x.s.t / x.s.n < avgT * 0.8 && !usesToChat(docs, x.r.id, ws, today)).map(x => first(x.r.name));
  if (toChat.length) todo.push(`לחבר את ${toChat.join(', ')} לחייגן האוטומטי של ToChat.`);
  todo.push('לעקוב כל יום שכל מתאם מגיע ל־2 תיאומים לפחות.');
  L.push('', '*מה עבד* 👏', ...good.map(x => '• ' + x), '', '*מה מדאיג* ⚠️', ...bad.map(x => '• ' + x), '', '*מה עושים בשבוע הבא* ✅', ...todo.map((x, i) => `${i + 1}. ${x}`));
  return L.join('\n');
}

// ---- Tomorrow's meetings, per rep ----
export function tomorrowMsgs(docs, d, opts = {}) {
  const cal = docs['days/' + d]?.cal || [], out = [];
  for (const rep of activeReps(docs)) {
    if (!rep.phone) continue;
    const G = g(rep.name, rep), ms = cal.filter(m => m.rep === rep.id && !m.canc).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    if (!ms.length) { if (opts.empty) out.push({ to: rep.phone, name: rep.name, text: `היי ${first(rep.name)}, אין לך פגישות למחר! חבל מאוד. להגיע מחר מוקדם ולמלא יומן!!!` }); continue; }
    const ok = ms.filter(m => m.conf), wait = ms.filter(m => !m.conf); // only the unconfirmed ones need a call (Haim 18.12)
    out.push({ to: rep.phone, name: rep.name, text: [`היי ${first(rep.name)} 👋 הפגישות שלך ב${heDay(d)}:`, '',
      ...ms.map(m => `${m.conf ? '✅' : '⏳'} *${m.time}* · ${m.client}${m.ph5 ? ' …' + m.ph5 : ''}${m.conf ? ' · אישר/ה הגעה' : ' · עוד לא אישר/ה'}`), '',
      wait.length ? `📞 ${G('תוודא', 'תוודאי')} הגעה רק עם ${wait.length === 1 ? 'מי שמסומן' : `${wait.length} המסומנים`} ⏳ ${opts.groupAndIdo ? `${G('ותעדכן', 'ותעדכני')} בקבוצה או את עידו` : `${G('ותעדכן', 'ותעדכני')} אותי כאן`} 🙏`
        : `🎉 כולם כבר אישרו הגעה – אין צורך לעשות כלום 👍`].join('\n') });
  }
  return out;
}
// ---- Full calendar of a day for the company group (like the board's meetings page) ----
export function groupCalText(docs, d) {
  const L = (docs['days/' + d]?.cal || []).filter(m => !m.canc).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  if (!L.length) return `📅 יומן פגישות – ${heDay(d)}\nאין פגישות ביומן.`;
  const ok = L.filter(m => m.conf).length; // Haim 26.12: who confirmed and who didn't – in every list
  return [`📅 *יומן פגישות – ${heDay(d)}* (${L.length} פגישות)`, `✅ אישרו: ${ok} · ⏳ טרם אישרו: ${L.length - ok}`, '', ...L.map(m => `${m.conf ? '✅' : '⏳'} ${m.time} · ${repName(docs, m.rep, m)} · ${m.client}`)].join('\n');
}
// ---- Caption for the daily board picture: top 3 + biggest improvement vs previous work day ----
export function boardCaption(docs, d) {
  const cfg = docs['config/main'] || {}, w = { tasks: 0.1, meetings: 3, arrivals: 10, leads: 0.5, deals: 15, ...(cfg.weights || {}) }, mp = cfg.arrivalsMapping === 'confirmed';
  const tb = { on: cfg.taskBonus?.on !== false, th: cfg.taskBonus?.th ?? 80, pts: cfg.taskBonus?.pts ?? 4 };
  const sc = e => { if (!e) return null; const t = v(e, 'tasks'); if (t == null && v(e, 'meetings') == null) return null; return (t || 0) * w.tasks + (v(e, 'meetings') || 0) * w.meetings + (mp ? (v(e, 'arrivals') || 0) * w.arrivals : 0) - (v(e, 'leads') || 0) * w.leads + (v(e, 'deals') || 0) * w.deals + (tb.on && t >= tb.th ? tb.pts : 0); };
  const pd = addD(d, -7); // same weekday last week
  const reps = activeReps(docs).map(r => ({ n: first(r.name), s: sc(docs['days/' + d]?.entries?.[r.id]), p: sc(docs['days/' + pd]?.entries?.[r.id]) })).filter(x => x.s != null).sort((a, b) => b.s - a.s);
  const medal = ['🥇', '🥈', '🥉'], L = [`🏆 *לוח התוצאות – ${heDay(d)}*`, ...reps.slice(0, 3).map((x, i) => `${medal[i]} ${x.n}`)];
  const imp = reps.filter(x => x.p != null && x.s - x.p > 0).sort((a, b) => (b.s - b.p) - (a.s - a.p))[0];
  if (imp) L.push('', `🚀 השיפור הכי גדול לעומת ${heWd(d)} שעבר: ${imp.n} – כל הכבוד! 👏`);
  return L.join('\n');
}

// Meetings of a day grouped by coordinator, for the managers' report.
export function mgrCalList(docs, d) {
  const L = (docs['days/' + d]?.cal || []).filter(m => !m.canc).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  if (!L.length) return `📅 אין פגישות ב${heDay(d)}.`;
  const by = {};
  for (const m of L) (by[m.rep || m.coordRaw] = by[m.rep || m.coordRaw] || []).push(m);
  const ok = L.filter(m => m.conf).length; // Haim 25.12: show what is confirmed and what isn't
  return [`📅 *הפגישות ב${heDay(d)}* (${L.length})`, `✅ אושרו: ${ok} · ⏳ טרם אושרו: ${L.length - ok}`, ...Object.entries(by).map(([k, ms]) => `\n*${repName(docs, k, ms[0])}* (${ms.length} · ✅ ${ms.filter(m => m.conf).length}):\n` + ms.map(m => `${m.conf ? '✅' : '⏳'} ${m.time} ${m.client}`).join('\n'))].join('\n');
}

// Compact numbers for free questions ("what is our month forecast?"): month to date per coordinator + team.
export function dataSnapshot(docs, today) {
  const ms = today.slice(0, 8) + '01', me = addD(new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7), 1)).toISOString().slice(0, 10), -1);
  let done = 0, left = 0; for (let d = ms; d <= me; d = addD(d, 1)) { if (dow(d) > 4) continue; d <= today ? done++ : left++; }
  const reps = activeReps(docs).map(r => {
    const o = { name: r.name, meetings_in_month: 0, arrived: 0, canceled: 0, future_scheduled: 0, tasks_month: 0, leads_month: 0 };
    for (let d = ms; d <= me; d = addD(d, 1)) {
      for (const m of docs['days/' + d]?.cal || []) if (m.rep === r.id) { o.meetings_in_month++; if (m.arr === 1) o.arrived++; if (m.canc) o.canceled++; if (d > today && !m.canc) o.future_scheduled++; }
      const e = docs['days/' + d]?.entries?.[r.id]; if (e && d <= today) { const v = x => +(x && typeof x === 'object' ? x.v : x) || 0; o.tasks_month += v(e.tasks); o.leads_month += v(e.leads); o.meetings_set_month = (o.meetings_set_month || 0) + v(e.meetings); }
    }
    const f = forecastNums(docs, r.id, today); o.arrivals_forecast_month_end = f ? f.f : o.arrived;
    return o;
  }).filter(o => o.meetings_in_month || o.tasks_month);
  const sum = k => reps.reduce((a, o) => a + (o[k] || 0), 0);
  return { today, month: today.slice(0, 7), workdays_done: done, workdays_left: left,
    team: { meetings_in_month: sum('meetings_in_month'), arrived: sum('arrived'), canceled: sum('canceled'), future_scheduled: sum('future_scheduled'), arrivals_forecast_month_end: sum('arrivals_forecast_month_end'), tasks_month: sum('tasks_month'), leads_month: sum('leads_month'), meetings_set_month: sum('meetings_set_month') },
    campaigns_this_month: docs['campaigns/' + today.slice(0, 7)] || null,
    campaigns_last_month: (() => { const t = new Date(today + 'T12:00:00Z'); t.setUTCMonth(t.getUTCMonth() - 1); return docs['campaigns/' + t.toISOString().slice(0, 7)] || null; })(),
    reps, ...snapshotExtra(docs, today), note: 'upcoming_14_days = meetings already in the calendar per day (total + per coordinator, not canceled); last_30_days / last_month per coordinator: set = meetings they booked, arrived, canceled (by meeting date); today = what each coordinator did today so far; arrivals_forecast = arrivals so far projected by pace over remaining Sun–Thu workdays; meetings_in_month = meetings dated this month (including future/canceled); meetings_set_month = meetings the coordinators SET (booked) so far this month; campaigns_* = Bambi conversion-ratio report per campaign (media): leads, relevant, meetingsSet, meetingsDone (=arrived), canceled, opportunities, deals' };
}

// Campaign block for the weekly managers' report (Haim + Ben Reuveni only): month to date from Bambi's conversion-ratio report.
export function campaignBlock(docs, today) {
  const c = docs['campaigns/' + today.slice(0, 7)]; if (!c || !c.rows?.length) return '';
  const rows = c.rows.filter(r => (+r.leads || 0) >= 5).sort((a, b) => (+b.leads || 0) - (+a.leads || 0)).slice(0, 8);
  const pct = (a, b) => b ? Math.round(a / b * 100) + '%' : '-';
  const L = ['', `📣 *קמפיינים – ${MONTHS[+today.slice(5, 7) - 1]} עד היום* (לידים · רלוונטיים · תואמו · בוצעו)`];
  for (const r of rows) L.push(`• ${r.media}: ${r.leads} · ${pct(r.relevant, r.leads)} · ${r.meetingsSet || 0} · ${r.meetingsDone || 0}${r.deals ? ` · 💰 ${r.deals} עסקאות` : ''}`);
  const tot = k => c.rows.reduce((a, r) => a + (+r[k] || 0), 0);
  L.push(`סה"כ: ${tot('leads')} לידים · ${tot('meetingsSet')} תואמו · ${tot('meetingsDone')} בוצעו`);
  const best = rows.filter(r => r.leads >= 30).map(r => ({ r, x: (r.meetingsDone || 0) / r.leads })).sort((a, b) => b.x - a.x)[0];
  const idle = rows.filter(r => r.relevant >= 20 && !(r.meetingsSet > 0));
  if (best && best.r.meetingsDone) L.push(`🏆 הכי יעיל: ${best.r.media} – פגישה שבוצעה על כל ${Math.round(1 / best.x)} לידים`);
  for (const r of idle) L.push(`⚠️ ${r.media}: ${r.relevant} לידים רלוונטיים ועדיין אף פגישה`);
  return L.join('\n');
}

// "How many new leads (open blue crown) are there?" – from the robot's last read of the saved query "חדשים 2026".
export function newLeadsText(docs, today, forHaim) {
  const n = docs['newleads/latest']; if (!n) return 'עוד אין לי נתון על לידים חדשים.';
  const when = n.at ? `${n.at.slice(8, 10)}.${n.at.slice(5, 7)} ${n.at.slice(11, 16)}` : '';
  const L = [`🆕 *לידים חדשים שלא טופלו (כתר פתוח): ${n.total}*`, `(נבדק בבמבי ${when}${today && n.at && n.at.slice(0, 10) !== today ? ' – לא מהיום' : ''})`, '', '*לפי מקור הגעה:*'];
  for (const [s, c] of n.bySource || []) L.push(`• ${s} – ${c}`);
  if (n.listed && n.total > n.listed) L.push(`(הפירוט לפי מקור מתוך ${n.listed} הראשונים)`);
  if ((n.byUser || []).length) { L.push('', '*אצל מי:*'); for (const [u, c] of n.byUser) L.push(`• ${u} – ${c}`); }
  if (forHaim && (n.off || []).length) {
    L.push('', `⚠️ *${n.off.length} מהם לא על בן ראובני או לא בסטטוס "חדש":*`, ...n.off.slice(0, 15).map(x => `• ${x.name || x.cid} – ${x.status || '?'} – ${x.user || '?'}`));
    if (n.off.length > 15) L.push(`ועוד ${n.off.length - 15}...`);
    L.push('', 'לתקן? כתוב לי "תתקן לידים חדשים"');
  }
  return L.join('\n');
}

// Scheduled new-leads check (every 2h Sun–Thu from 08:30): message for Haim / Ben / Ido.
export function newLeadsAlert(docs) {
  const n = docs['newleads/latest'], p = docs['newleads/prev']; if (!n) return null;
  const firstToday = !p || !p.at || p.at.slice(0, 10) !== n.at.slice(0, 10);
  const seen = new Set(p?.cids || []), fresh = (n.cids || []).filter(c => !seen.has(c)).length;
  const ok = (n.fixed || []).filter(x => x.ok), bad = (n.fixed || []).filter(x => !x.ok);
  if (!firstToday && !fresh && !ok.length && !bad.length) return null;
  const short = s => String(s).replace(/^מתחם תחנת\s*/, '').replace(/[״"]/g, '');
  const L = [`🆕 יש ${n.total} לידים חדשים${!firstToday && fresh ? ` (${fresh} נכנסו מאז הבדיקה הקודמת)` : ''}`];
  for (const [src, c] of n.bySource || []) L.push(`${c} ${short(src)}`);
  if (ok.length) L.push('', `🔧 העברתי ${ok.length} לידים לבן ראובני ושיניתי לסטטוס "חדש"`);
  const tech = e => /frame|Target|browser|Protocol|Timeout|waitFor|newPage|closed|undefined|Invalid/i.test(e || ''); // 28.12: no robot error text to Haim
  if (bad.length) L.push(`⚠️ לא שיניתי עדיין ${bad.length}: ${bad.map(x => `${x.name}${x.error && !tech(x.error) ? ' (' + x.error.replace(/^לא נגעתי – /, '') + ')' : ''}`).join(', ')}${bad.some(x => tech(x.error)) ? '\n(במבי לא הגיב בזמן – אנסה שוב אוטומטית בבדיקה הבאה)' : ''}`);
  return L.join('\n');
}

// "נפלו בין הכיסאות": leads with no future task, by status and by the user holding them.
export function fallenText(f) {
  if (!f) return 'אין לי נתון.';
  const L = [`🪑 *נפלו בין הכיסאות – ${f.noFuture} לידים בלי משימה עתידית* (מתוך ${f.total} בשאילתה)`, '', '*לפי סטטוס:*'];
  for (const [st, c] of f.byStatus || []) L.push(`• ${st} – ${c}`);
  L.push('', '*מי מחזיק אותם:*');
  for (const [u, c] of f.byUser || []) {
    const det = Object.entries((f.byUserStatus || {})[u] || {}).sort((a, b) => b[1] - a[1]).map(([st, n]) => `${n} ${st}`).join(', ');
    L.push(`• ${u} – ${c}${det ? ` (${det})` : ''}`);
  }
  if (f.overdue) L.push('', `(${f.overdue} מהם עם 🔴 משימה אדומה – ולכן גם בלי משימה עתידית)`);
  if (f.read && f.total && f.read < f.total) L.push(`(נקראו ${f.read} מתוך ${f.total})`);
  return L.join('\n');
}

// Morning message when a coordinator first logs in: their cancellations from the last 14 days + rebook potential.
export function cancMorningText(docs, repId, today, skip) { return (cancMorning(docs, repId, today, skip) || {}).text || null; }
export function cancMorning(docs, repId, today, skip) {
  const rep = docs['reps/' + repId]; if (!rep) return null;
  const first = String(rep.name || '').split(' ')[0], f = /^(ימית|מאי|מיכל)$/.test(first) || rep.female, G = (m, w) => f ? w : m;
  const later = new Set(); // clients that already have a new (not canceled) meeting
  for (let d = today; d <= addD(today, 30); d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) if (m.rep === repId && !m.canc) later.add(m.ph5 || m.client);
  const seen = new Set(), list = [];
  for (let d = addD(today, -1); d >= addD(today, -14); d = addD(d, -1)) for (const m of docs['days/' + d]?.cal || []) {
    if (m.rep !== repId || !m.canc) continue; const k = m.ph5 || m.client; if (seen.has(k) || later.has(k) || (skip && skip[k]) || rep.cancSkip?.[m.ph5] || rep.cancSkip?.[m.client]) continue; seen.add(k); list.push({ ...m, date: d });
  }
  if (!list.length) return null;
  // arrival rate: last 30 days, meetings that already happened (arrived / (arrived + canceled + no-show))
  let arr = 0, past = 0, R = 0; const ms = today.slice(0, 8) + '01';
  for (let d = addD(today, -30); d < today; d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) if (m.rep === repId) { past++; if (m.arr === 1) arr++; }
  for (let d = ms; d < today; d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) if (m.rep === repId && m.arr === 1) R++;
  const rate = past ? arr / past : 0, Y = Math.max(1, Math.round(list.length * rate));
  const L = [`בוקר טוב ${first} ☀️`, `אלה הביטולים שלך מהשבועיים האחרונים (${list.length}):`];
  for (const m of list.slice(0, 15)) L.push(`• ${m.client} …${m.ph5 || ''} (${m.date.slice(8, 10)}.${m.date.slice(5, 7)})`);
  L.push('', `📈 יחס ההגעה שלך הוא ${Math.round(rate * 100)}%`, `אם ${G('תתקשר', 'תתקשרי')} לתאם מחדש את כולם – כנראה יגיעו לך עוד ${Y} כבר השבוע!`, `${G('אתה עומד', 'את עומדת')} על ${R} הגעות החודש – אם ${G('תתאם', 'תתאמי')} את אלו ${G('תוסיף', 'תוסיפי')} לך בקלות עוד ${Y} 🚀`, '', `${G('תזכור', 'תזכרי')} שאת הלידים האלה הכי קל לתאם!`, 'זה רק שיחת תזכורת קצרה ובוםם💣 תיאום!', `${G('תעשה', 'תעשי')} את זה עכשיו, דבר ראשון על הבוקר 💪`);
  return { text: L.join('\n'), list: list.slice(0, 15).map(m => ({ key: m.ph5 || m.client, client: m.client, ph5: m.ph5 || '' })) };
}

// Coordinator answered the cancellations list: closing line ("עבודה טובה!" + one of 20 pump-ups).
export function cancCheer(fem) {
  const G = (m, w) => fem ? w : m;
  const L = [
    `צריך ${G('להפעיל', 'להפעיל')} מנועים ⛽️🚀 ולתאם עוד!`,
    `עכשיו גז על הדוושה ⛽️ – יאללה לתיאום הבא! 🚀`,
    `ממשיכים לחייג – הפגישה הבאה מחכה ${G('לך', 'לך')} 📞🔥`,
    `${G('תדליק', 'תדליקי')} טורבו 🏎️ ותביא${G('', 'י')} עוד תיאום היום!`,
    `כל שיחה מקרבת לפגישה הבאה – יאללה קדימה! 💪📞`,
    `הלוח מחכה לתיאום הבא שלך 📊🚀`,
    `${G('שים', 'שימי')} את הביטולים מאחור ו${G('תתמקד', 'תתמקדי')} בחדשים – הולכים על עוד! 🎯`,
    `אנרגיות למעלה ⚡ – עוד תיאום ואת${G('ה', '')} בטופ!`,
    `${G('יאללה אלוף', 'יאללה אלופה')} 🏆 – ממשיכים לתאם!`,
    `מנוע חם 🔥 – עכשיו רק להוסיף עוד פגישות ליומן 📅`,
    `טנק מלא ⛽️, מסלול פנוי 🛫 – ממריאים לתיאום הבא!`,
    `${G('תן', 'תני')} בראש 💥 – היום זה יום של תיאומים!`,
    `הטלפון הוא הנשק שלך 📞 – עוד כמה שיחות ובום 💣 תיאום!`,
    `לא עוצרים עכשיו – ${G('תחייג', 'תחייגי')} לליד הבא 🚀`,
    `כל "לא" מקרב ל"כן" הבא 💪 – קדימה!`,
    `${G('תלחץ', 'תלחצי')} על הגז ⛽️ – יש עוד זמן לתאם היום!`,
    `הקצב שלך קובע את התוצאה 🏁 – ממשיכים!`,
    `עוד תיאום אחד וזה כבר יום מעולה 🌟`,
    `סוללה מלאה 🔋 – יאללה לשיחה הבאה!`,
    `${G('תראה', 'תראי')} להם מה זה מתאם${G('', 'ת')} של דרך ארץ 🚀🔥`,
  ];
  return 'עבודה טובה! 👏\n' + L[Math.floor(Math.random() * L.length)];
}

// Agents (ימית, שמוליק, יאשה, בן בן): 09:00 list of meetings that took place (V) in the last 14 days, by meeting date.
export const isAgent = rep => { const n = String(rep?.name || '').trim().replace(/\s+/g, ' '), f = n.split(' ')[0]; return ['ימית', 'שמוליק', 'יאשה'].includes(f) || n === 'בן בן'; };
export function agentMeetings(docs, repId, today, skip) {
  const rep = docs['reps/' + repId]; if (!rep) return null;
  const first = String(rep.name || '').split(' ')[0], f = /^(ימית|מאי|מיכל)$/.test(first) || rep.female, G = (m, w) => f ? w : m;
  const seen = new Set(), list = [];
  for (let d = addD(today, -14); d < today; d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) {
    if (!(m.users || []).includes(repId) || m.arr !== 1) continue; const k = m.ph5 || m.client; // the agent is attached to the meeting (old calendar filtered by נציג) if (seen.has(k) || (skip && (skip[k] || skip[m.taskId]))) continue; seen.add(k);
    list.push({ key: k, client: m.client, ph5: m.ph5 || '', date: d, time: m.time || '', coord: (docs['reps/' + m.rep]?.name || m.coordRaw || '').split(' ')[0] });
  }
  if (!list.length) return null;
  return { text: agentText(rep, list.slice(0, 30)), list: list.slice(0, 30), fem: !!f };
}
export function agentText(rep, L, hello) {
  const first = String(rep.name || '').split(' ')[0], f = /^(ימית|מאי|מיכל)$/.test(first) || rep.female, G = (m, w) => f ? w : m;
  const T = [`${hello || 'בוקר טוב'} ${first} ☀️`, `אלה הפגישות שהתקיימו אצלך בשבועיים האחרונים (${L.length}):`, ''];
  L.forEach((m, i) => T.push(`${i + 1}. ${m.client}${m.ph5 ? ' …' + m.ph5 : ''} (${m.date.slice(8, 10)}.${m.date.slice(5, 7)})${m.coord ? ' – ' + m.coord : ''}`));
  T.push('', `${G('תכתוב', 'תכתבי')} לי בקצרה מה קורה עם כל אחד (לפי המספר) 🙏`, `פגישה שכבר לא רלוונטית – ${G('תכתוב', 'תכתבי')} "לא רלוונטי" ואוריד אותה מהרשימה.`);
  return T.join('\n');
}

function snapshotExtra(docs, today) {
  const reps = activeReps(docs), nm = id => (reps.find(r => r.id === id) || {}).name || id, v = x => +(x && typeof x === 'object' ? x.v : x) || 0;
  const upcoming = [];
  for (let d = today; d <= addD(today, 14); d = addD(d, 1)) { const by = {}; let n = 0; for (const m of docs['days/' + d]?.cal || []) if (!m.canc) { n++; by[first(nm(m.rep))] = (by[first(nm(m.rep))] || 0) + 1; } if (n) upcoming.push({ date: d, day: ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש'][dow(d)], total: n, by }); }
  const range = (a, b) => reps.map(r => { const o = { name: r.name, set: 0, arrived: 0, canceled: 0, tasks: 0 }; for (let d = a; d <= b; d = addD(d, 1)) { const e = docs['days/' + d]?.entries?.[r.id]; if (e) { o.set += v(e.meetings); o.tasks += v(e.tasks); } for (const m of docs['days/' + d]?.cal || []) if (m.rep === r.id) { if (m.arr === 1) o.arrived++; if (m.canc) o.canceled++; } } return o; }).filter(o => o.set || o.arrived || o.canceled || o.tasks);
  const lmS = (() => { const t = new Date(today.slice(0, 7) + '-01T12:00:00Z'); t.setUTCMonth(t.getUTCMonth() - 1); return t.toISOString().slice(0, 10); })(), lmE = addD(today.slice(0, 7) + '-01', -1);
  const todayRows = reps.map(r => { const e = docs['days/' + today]?.entries?.[r.id]; return e ? { name: r.name, set: v(e.meetings), tasks: v(e.tasks), leads: v(e.leads) } : null; }).filter(Boolean);
  return { upcoming_14_days: upcoming, last_30_days: range(addD(today, -30), today), last_month: range(lmS, lmE), today_by_rep: todayRows };
}

// 13:00 anomalies: a coordinator who usually books meetings has 0 by now although he works; cancellations spike.
export function anomalies(docs, today) {
  const v = x => +(x && typeof x === 'object' ? x.v : x) || 0, L = [];
  for (const r of activeReps(docs)) {
    if (isAgent(r)) continue;
    const days = []; for (let d = addD(today, -1), n = 0; n < 40 && days.length < 15; d = addD(d, -1), n++) { if (dow(d) > 4) continue; const e = docs['days/' + d]?.entries?.[r.id]; if (e && v(e.tasks) >= 10) days.push(v(e.meetings)); }
    if (days.length < 5) continue;
    const avg = days.reduce((a, b) => a + b, 0) / days.length, e = docs['days/' + today]?.entries?.[r.id], set = e ? v(e.meetings) : 0, tasks = e ? v(e.tasks) : 0;
    if (avg >= 1.5 && set === 0 && tasks >= 15) L.push(`• ${first(r.name)}: 0 תיאומים עד עכשיו (${tasks} משימות). בממוצע ${avg.toFixed(1)} תיאומים ביום`);
  }
  // cancellations on today's + tomorrow's meetings vs usual
  const canc = d => (docs['days/' + d]?.cal || []).filter(m => m.canc).length, tot = d => (docs['days/' + d]?.cal || []).length;
  const past = []; for (let d = addD(today, -1), n = 0; past.length < 15 && n < 40; d = addD(d, -1), n++) if (dow(d) <= 4 && tot(d) >= 3) past.push(canc(d) / tot(d));
  if (past.length >= 5 && tot(today) >= 4) { const avg = past.reduce((a, b) => a + b, 0) / past.length, now = canc(today) / tot(today); if (now >= Math.max(0.35, avg * 1.6)) L.push(`• ביטולים היום: ${canc(today)} מתוך ${tot(today)} פגישות (${Math.round(now * 100)}%). בדרך כלל ${Math.round(avg * 100)}%`); }
  return L.length ? `⚠️ *חריגות עד 13:00*\n${L.join('\n')}` : null;
}

// Leads that came in today, by the CURRENT handler of the file (Bambi: total "לידים - התקבלו" -> נציג מטפל). vs same weekday last week.
export function leadsByRep(docs, d) {
  const p = addD(d, -7), wd = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][dow(p)], L = docs['leadslist/' + d], P = docs['leadslist/' + p];
  const head = `🆕 *לידים שנכנסו היום – אצל מי הם עכשיו* (${+d.slice(8)}.${+d.slice(5, 7)})`;
  if (!L?.rows?.length) return `${head}
עוד אין רשימה מבמבי להיום – הרובוט מושך אותה בכל סבב.`;
  const nm = s => String(s || '—').replace(/\s+/g, ' ').trim(), short = s => { const w = nm(s).split(' '); return w[0] === w[1] && w[0] !== 'בן' ? w[0] : nm(s); };
  const by = {}; for (const r of L.rows) { const k = nm(r.rep); const o = by[k] = by[k] || { n: 0, st: {} }; o.n++; const t = nm(r.status) || '—'; o.st[t] = (o.st[t] || 0) + 1; }
  const prev = {}; for (const r of P?.rows || []) prev[nm(r.rep)] = (prev[nm(r.rep)] || 0) + 1;
  const rows = Object.entries(by).sort((a, b) => b[1].n - a[1].n);
  const asOf = L.at ? ` · נכון ל־${String(L.at).slice(11, 16)}` : '';
  const wk = L.rows.filter(r => r.w).length, isSun = dow(d) === 0, isThu = dow(d) === 4;
  return [head, `סה"כ: *${L.rows.length}*${P?.rows ? ` (יום ${wd} שעבר: ${P.rows.length})` : ''}${asOf}`,
    ...(isSun ? [`(כולל סוף השבוע: ${wk} לידים מחמישי 19:00 עד היום 09:00)`] : isThu ? ['(עד 19:00 – מה שנכנס אחרי נספר ליום ראשון)'] : []), '',
    ...rows.flatMap(([k, o]) => [`▫️ *${short(k)}: ${o.n}*${prev[k] != null ? ` (${prev[k]})` : ''}`, '      ' + Object.entries(o.st).sort((a, b) => b[1] - a[1]).map(([t, c]) => `${t} ${c}`).join(' · ')]),
    ...(by['בן ראובני'] ? ['', `ℹ️ ${by['בן ראובני'].n} עדיין על בן ראובני = לא חולקו למתאם`] : [])].join('\n');
}

// Haim 21.12 "כמה לידים נכנסו החודש": sum of the daily lists (each lead counted once: Sunday's list holds the weekend) by current handler; vs the same days last month
export function leadsRange(docs, from, to, title) {
  const nm = s => String(s || '—').replace(/\s+/g, ' ').trim(), short = s => { const w = nm(s).split(' '); return w[0] === w[1] && w[0] !== 'בן' ? w[0] : nm(s); };
  const sum = (a, b) => { const by = {}; let n = 0, days = 0, miss = []; for (let d = a; d <= b; d = addD(d, 1)) { const L = docs['leadslist/' + d]; if (!L?.rows) { if (dow(d) <= 4) miss.push(d); continue; } days++; for (const r of L.rows) { n++; const k = nm(r.rep); by[k] = (by[k] || 0) + 1; } } return { by, n, days, miss }; };
  const cur = sum(from, to), back = x => { const t = new Date(x + 'T12:00:00Z'); t.setUTCMonth(t.getUTCMonth() - 1); return t.toISOString().slice(0, 10); }, prev = sum(back(from), back(to));
  const f = x => `${+x.slice(8)}.${+x.slice(5, 7)}`;
  return [`📥 *${title}* (${f(from)}–${f(to)})`, '', `סה"כ: *${cur.n} לידים*`, prev.days ? `📅 באותם ימים בחודש שעבר: ${prev.n} ${cur.n > prev.n ? '⬆️' : cur.n < prev.n ? '⬇️' : ''}` : '', '',
    '👤 *אצל מי הם עכשיו:*', ...Object.entries(cur.by).sort((a, b) => b[1] - a[1]).map(([k, c]) => `▫️ ${short(k)}: *${c}*`),
    ...(cur.miss.length ? ['', `⚠️ חסרה רשימה מבמבי ל-${cur.miss.length} ימי עבודה (${cur.miss.map(f).join(', ')}) – הם לא בספירה`] : [])].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
}
