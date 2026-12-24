// "GET ג'וני" (Haim 23.12): leads Golan puts on the GET status (meetings that were cancelled, sometimes several times) get Johnny's taxi offer.
// Like "ג'וני הופך לסוחר": a morning list for Haim (buttons), one send an hour 09:30–20:00, max 7 a day, a lead gets it once ever.
// Flow: day (today / tomorrow / the day after) -> time (11:00 / 16:00 / other) -> pickup address -> done.
// Bambi: every step = a task marked done; the meeting = an OPEN task on Golan at that day and time. Haim + Golan get every answer.
import * as B from './bmby.mjs';

export const STATUS_RE = /(לא\s*הגיע\s*לפגישה|פגישה\s*לא\s*התקיימה)\s*[-–]?\s*(GET|גט)|(GET|גט)\s*[-–]?\s*ג.{0,2}וני|ג.{0,2}וני\s*[-–]?\s*(GET|גט)/i; // Bambi: "פגישה לא התקיימה GET" (Haim 23.12)
const MAX = 7, FROM = '09:30', UNTIL = '20:00', DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const hm = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const chatOf = ph => { let d = String(ph || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '972' + d.slice(1); return d.length >= 11 ? d + '@c.us' : ''; };
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay(), addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10), dm = d => `${+d.slice(8)}.${+d.slice(5, 7)}`;
const projOf = r => { const v = Object.values(r || {}).map(String).join(' '); return /רעננה|מטרו|כפר\s*סבא/.test(v) ? 'רעננה' : /נטעים|ראשון/.test(v) ? 'נטעים' : ''; };

async function bl(st) { return new Set((await st.get('get:bl')) || []); }
async function addBl(st, ...k) { const s = await bl(st); k.filter(Boolean).forEach(x => s.add(String(x))); await st.put('get:bl', [...s]); }
export const noteJob = async (st, cid, client, text, extra = {}) => { const j = (await st.get('bambi:jobs')) || []; j.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + 'gt', status: 'pending', at: new Date().toISOString(), action: 'done-note', clientId: cid, client, repName: 'חיים', subject: "GET ג׳וני", text, ...extra }); await st.put('bambi:jobs', j.slice(-200)); };

// Bambi's GetAllJson returns max 1000 rows and its FromDate/ToDate filter on the file's last update – so scan the last 45 days in small windows (splitting full ones)
export async function scan(env, from, to, pred) {
  const out = new Map(); const get = async (f, t) => { const raw = String(await B.call(env, 'clients', 'GetAllJson', { FromDate: f + ' 00:00:00', ToDate: t + ' 23:59:59', Limit: 1000, Offset: 0 })); let j; try { j = JSON.parse(raw); } catch { return []; } try { return JSON.parse(j.Data || '[]'); } catch { return B.rows(j.Data || ''); } };
  const run = async (f, t) => { const rs = await get(f, t); if (rs.length >= 1000 && f < t) { const mid = addD(f, Math.floor((Date.parse(t) - Date.parse(f)) / 864e5 / 2)); await run(f, mid); await run(addD(mid, 1), t); return; } for (const r of rs) if (pred(r)) out.set(String(r.client_id), r); };
  for (let f = from; f <= to; f = addD(f, 5)) { const t = addD(f, 4) < to ? addD(f, 4) : to; await run(f, t); }
  return [...out.values()];
}
export async function candidates(env, st, date, fresh = false) {
  const ck = 'get:cand:' + date; if (!fresh) { const c = await st.get(ck); if (c) return c; }
  const rs = await scan(env, addD(date, -45), date, r => STATUS_RE.test(String(r.status_translate || r.status || '')));
  const out = rs.map(r => ({ cid: String(r.client_id), name: [r.fname, r.lname].filter(Boolean).join(' ').trim() || 'לקוח', phone: B.ph10 ? B.ph10(r.phone_mobile || r.phone_home) : String(r.phone_mobile || '').replace(/\D/g, ''), rep: String(r.user_name || r.name || '').trim(), proj: projOf({ p: r.project_title }) || projOf(r) })).filter(x => x.phone);
  await st.put(ck, out); return out;
}

export async function planOffer(env, st, date, time) {
  const b = await bl(st), D = (await st.get('get:day:' + date)) || {}, room = Math.max(0, Math.min(MAX - (D.sent || []).length, Math.floor((hm(UNTIL) - Math.max(hm(time), hm(FROM))) / 60) + 1));
  if (!room) return null; const list = (await candidates(env, st, date)).filter(x => !b.has(x.cid) && !b.has(x.phone)).slice(0, room);
  if (!list.length) return null; // nobody on the status – no message
  return { q: `🚕 *GET ג'וני* – מתכנן לשלוח היום (אחד בכל שעה, עד ${UNTIL}):\n\n${list.map((x, i) => `${i + 1}. ${x.name}${x.proj ? ` · ${x.proj}` : ''}${x.rep ? ` · ${x.rep}` : ''}`).join('\n')}`, kind: 'getj', labels: ['📤 שלח', '✋ לא היום'], data: { date, list } };
}

const days3 = (date, time) => { const L = []; let d = date, i = 0; if (hm(time) > hm('15:00') || [5, 6].includes(dow(d))) d = addD(d, 1); while (L.length < 3 && i < 10) { if (![5, 6].includes(dow(d))) L.push(d); d = addD(d, 1); i++; } return L; };
const dayLabel = (d, today) => { const k = Math.round((Date.parse(d) - Date.parse(today)) / 864e5); return `${k === 0 ? 'היום' : k === 1 ? 'מחר' : k === 2 ? 'מחרתיים' : 'יום ' + DAYS[dow(d)]} ${dm(d)}`; };

export async function sendNext(env, st, send, notify, date, time) {
  const D = await st.get('get:day:' + date); if (!D || !D.approved || !(D.queue || []).length) return null;
  if ((D.sent || []).length >= MAX || (D.lastAt && Date.now() - D.lastAt < 58 * 60e3)) return null; const t = hm(time); if (t < hm(FROM) || t > hm(UNTIL)) return null;
  const b = await bl(st); let x; while ((x = D.queue.shift())) if (!b.has(x.cid) && !b.has(x.phone)) break; if (!x) { await st.put('get:day:' + date, D); return null; }
  const first = x.name.split(' ')[0], dd = days3(date, time);
  const msg = [`היי ${first} 😊`, `תיאמנו מספר פעמים פגישה לגבי השקעה בקרקע${x.proj ? ` בפרויקט שלנו ב${x.proj}` : ' בפרויקט שלנו'}, ולא הסתדר לך להגיע.`, '',
    'במידה וזה עדיין רלוונטי לך – יש לנו שירות חדש בהסכם עם *GET טקסי* ל־20 נסיעות חודשיות 🚕', 'כדי להקל עליך, נציע לך מונית למשרדים שלנו – הלוך וחזור.', 'זה שירות שאם אנחנו לא מנצלים אותו, במהלך החודש הוא מתאפס – לכן זה לא טרחה בעבורנו.', '',
    '⏳ *נותרו עוד 7 נסיעות*', '', 'אם השירות רלוונטי לך – סמן/י לי כדי שאוכל להסדיר את הנסיעה בתאריך שמסתדר לך 👇', ...dd.map((d, i) => `${i + 1}. 📅 ${dayLabel(d, date)}`)].join('\n');
  await addBl(st, x.cid, x.phone);
  const r = await send(x.phone, '[[brand]]' + msg);
  D.sent = [...(D.sent || []), { ...x, at: Date.now(), ok: !!r?.ok }]; D.lastAt = Date.now(); await st.put('get:day:' + date, D);
  await st.put('get:c:' + chatOf(x.phone), { ...x, step: 'day', days: dd, at: Date.now(), date });
  const log = (await st.get('get:log:' + date)) || []; log.push({ name: x.name, cid: x.cid, at: Date.now(), ans: [] }); await st.put('get:log:' + date, log);
  await noteJob(st, x.cid, x.name, `הצעתי לו GET ג'וני – מונית הלוך וחזור לפגישה במשרד${x.proj ? ` (${x.proj})` : ''}`);
  if (!r?.ok) await notify(`⚠️ GET ג'וני: השליחה ל${x.name} (${x.phone}) נכשלה`);
  return x;
}

const logAns = async (st, s, a) => { const k = 'get:log:' + s.date, L = (await st.get(k)) || [], e = L.find(y => y.cid === s.cid); if (e) { e.ans.push(a); await st.put(k, L); } };

// the client's answers. notify -> Haim + Golan. golan = { name } for the open meeting task. true = handled
export async function reply({ st, chat, text, send, notify, golan, now }) {
  const s = await st.get('get:c:' + chat); if (!s || Date.now() - s.at > 21 * 864e5 || s.step === 'done') return false;
  const t = String(text || '').trim(), who = `*${s.name}* (${s.phone}${s.rep ? ' · ' + s.rep : ''})`, save = () => st.put('get:c:' + chat, { ...s, at: Date.now() });
  if (/לא תודה|לא מעוניי?ן|לא רלוונטי|לא מתאים|^לא\b|להסיר|תסיר/.test(t)) {
    await send(s.phone, 'בשמחה רבה, המשך יום נהדר 🌸'); s.step = 'done'; await save(); await logAns(st, s, 'לא מעוניין');
    await noteJob(st, s.cid, s.name, `ענה לג'וני: לא מעוניין בהצעת GET ג'וני – "${t.slice(0, 120)}"`); await notify(`🚕 GET ג'וני\n🙏 ${who} – לא מעוניין/ת:\n"${t.slice(0, 300)}"`); return true;
  }
  if (s.step === 'day' && /^\s*[1-3]\s*$/.test(t)) {
    const d = s.days[+t - 1]; s.dayPick = d; const late = d === now.date ? hm(now.time) : 0;
    const opts = [...(late < hm('10:00') ? ['🕚 11:00'] : []), ...(late < hm('15:00') ? ['🕓 16:00'] : []), '✍️ שעה אחרת']; s.opts = opts; s.step = 'time'; await save();
    await send(s.phone, `מעולה 🙌 ${dayLabel(d, now.date)} – באיזו שעה נוח לך?\n\n${opts.map((o, i) => `${i + 1}. ${o}`).join('\n')}`); await logAns(st, s, 'בחר ' + dayLabel(d, now.date)); return true;
  }
  if (s.step === 'time' && /^\s*[1-3]\s*$/.test(t)) {
    const o = s.opts[+t - 1]; if (!o) return true;
    if (/אחרת/.test(o)) { s.step = 'other'; await save(); await send(s.phone, 'בשמחה 🙂 כתוב/י לי באיזו שעה נוח לך (למשל 13:30)'); return true; }
    s.time = o.match(/\d\d:\d\d/)[0]; s.step = 'addr'; await save(); await send(s.phone, `סגור – ${dayLabel(s.dayPick, now.date)} בשעה *${s.time}* ✅\n🚕 מאיפה לאסוף אותך? כתוב/י כתובת מלאה (עיר, רחוב ומספר)`); return true;
  }
  if (s.step === 'other') {
    const m = /(\d{1,2})(?:[:.](\d{2}))?/.exec(t), h = m ? +m[1] : 0;
    if (m && h >= 8 && h <= 20) { s.time = `${String(h).padStart(2, '0')}:${m[2] || '00'}`; s.step = 'addr'; await save(); await send(s.phone, `סגור – ${dayLabel(s.dayPick, now.date)} בשעה *${s.time}* ✅\n🚕 מאיפה לאסוף אותך? כתוב/י כתובת מלאה (עיר, רחוב ומספר)`);
      await notify(`🚕 GET ג'וני\n✍️ ${who} ביקש/ה שעה אחרת: ${dayLabel(s.dayPick, now.date)} ${s.time}\n"${t.slice(0, 200)}"`); return true; }
    s.step = 'manual'; await save(); await send(s.phone, 'קיבלתי 🙏 גולן מהצוות שלנו יחזור אליך לתאם את השעה והנסיעה');
    await noteJob(st, s.cid, s.name, `ענה לג'וני (GET): ביקש שעה אחרת – "${t.slice(0, 150)}" – גולן יחזור אליו`); await notify(`🚕 GET ג'וני\n✍️ ${who} ביקש/ה שעה אחרת (${dayLabel(s.dayPick, now.date)}):\n"${t.slice(0, 300)}"\n👉 גולן – לחזור אליו/ה לתאם`); return true;
  }
  if (s.step === 'addr' && t.length >= 4) {
    s.addr = t.slice(0, 200); s.step = 'done'; await save(); const when = `${dayLabel(s.dayPick, now.date)} בשעה ${s.time}`;
    await send(s.phone, `מעולה, סגרנו ✅\n📅 *${when}*\n📍 מגדל H חג׳ג׳ (My Tower), קומה 9, בני ברק\n🚕 איסוף מ: ${s.addr}\n\nגולן מהצוות שלנו ייצור איתך קשר לפני הפגישה לאשר את הנסיעה 🙏`);
    await logAns(st, s, `קבע ${when} · איסוף: ${s.addr}`);
    await noteJob(st, s.cid, s.name, `ענה לג'וני (GET): קבע פגישה ל${when} עם מונית הלוך וחזור – איסוף מ: ${s.addr}`);
    await noteJob(st, s.cid, s.name, `🚕 פגישה – GET ג'וני: להזמין מונית GET הלוך וחזור. איסוף מ: ${s.addr}`, { repName: golan?.name || 'חיים', subject: 'פגישה – GET ג׳וני', open: true, due: { date: s.dayPick, time: s.time } });
    await notify(`🚕 *GET ג'וני – נקבעה פגישה!*\n👤 ${who}\n📅 ${when}\n🚕 איסוף מ: ${s.addr}\n\n✅ נפתחה משימה על גולן ל${when}\n👉 צריך להזמין מונית GET הלוך וחזור`); return true;
  }
  await logAns(st, s, 'כתב: ' + t.slice(0, 80)); await notify(`🚕 GET ג'וני\n💬 ${who} כתב/ה:\n"${t.slice(0, 400)}"`); return true;
}

export async function summary(st, date) {
  const L = (await st.get('get:log:' + date)) || []; if (!L.length) return null;
  return [`🚕 *GET ג'וני – סיכום היום* (נשלח ל־${L.length})`, ...L.map(x => `• ${x.name}: ${x.ans.length ? x.ans.join(' → ') : 'לא ענה עדיין'}`)].join('\n');
}
