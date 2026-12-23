// "ג'וני הופך לסוחר" (Haim 22.12): leads the agents put on "להמשך טיפול של ג'וני - נטעים / רעננה" get one offer from Johnny.
// Rules: Sun–Thu, 09:30–20:00, one per hour, max 7 a day, one project a day (Netaim / Raanana alternate),
// every morning Haim approves the list (buttons), a lead gets it once ever (blacklist), every answer goes to Haim, 21:00 summary to Haim + Ben.
import * as B from './bmby.mjs';

export const PROJ = {
  netaim: { label: 'נטעים', re: /המשך\s*טיפול\s*של\s*ג.{0,2}וני\s*[-–]?\s*נטעים/, about: 'קרקע בסמוך למושב נטעים עם הסכם שיתוף של החברה הבורסאית "שיכון ובינוי"', price: '200,000', m: '77', rights: '90' },
  raanana: { label: 'רעננה', re: /המשך\s*טיפול\s*של\s*ג.{0,2}וני\s*[-–]?\s*רעננה/, about: 'קרקע בתכנית המטרו המאושרת (תמא 70) ברעננה', price: '180,000', m: '34', rights: '85' },
};
export const KFIR = '0548300511';
const MAX = 7, FROM = '09:30', UNTIL = '20:00';
const chatOf = ph => { let d = String(ph || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '972' + d.slice(1); return d.length >= 11 ? d + '@c.us' : ''; };
const hm = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const other = p => (p === 'netaim' ? 'raanana' : 'netaim');

async function blacklist(st) { return new Set((await st.get('sohar:bl')) || []); }
async function addBl(st, ...keys) { const s = await blacklist(st); keys.filter(Boolean).forEach(k => s.add(String(k))); await st.put('sohar:bl', [...s]); }

// all leads now in the project's status (Bambi API, cached per day)
export async function candidates(env, st, proj, date, fresh = false) {
  const ck = `sohar:cand:${date}:${proj}`; if (!fresh) { const c = await st.get(ck); if (c) return c; }
  const from = new Date(Date.parse(date + 'T12:00:00Z') - 120 * 864e5).toISOString().slice(0, 10) + ' 00:00:00', out = [], seen = new Set();
  let prevFirst = null;
  for (let off = 0; off < 40000; off += 1000) {
    const raw = String(await B.call(env, 'clients', 'GetAllJson', { FromDate: from, Limit: 1000, Offset: off })); let j; try { j = JSON.parse(raw); } catch { break; }
    const rs = (() => { try { return JSON.parse(j.Data || '[]'); } catch { return B.rows(j.Data || ''); } })(); if (!Array.isArray(rs) || !rs.length) break; if (rs[0].client_id === prevFirst) break; prevFirst = rs[0].client_id;
    for (const r of rs) { const st0 = String(r.status_translate || r.status || ''); if (!PROJ[proj].re.test(st0) || seen.has(r.client_id)) continue; seen.add(r.client_id);
      const ph = B.ph10 ? B.ph10(r.phone_mobile || r.phone_home) : String(r.phone_mobile || '').replace(/\D/g, ''); if (!ph) continue;
      out.push({ cid: String(r.client_id), name: [r.fname, r.lname].filter(Boolean).join(' ').trim() || 'לקוח', phone: ph, rep: String(r.name || r.user_name || '').trim() }); }
    if (rs.length < 1000) break;
  }
  await st.put(ck, out); return out;
}

export function dayProj(last, date) { return !last ? 'netaim' : last.date === date ? last.proj : other(last.proj); }

// morning list for Haim (or now, on the first day)
export async function planOffer(env, st, date, time, { skip = [] } = {}) {
  let last = await st.get('sohar:last'), proj = dayProj(last, date);
  const bl = await blacklist(st), sk = new Set(skip), sentToday = ((await st.get('sohar:day:' + date)) || {}).sent || [];
  const room = Math.max(0, Math.min(MAX - sentToday.length, Math.floor((hm(UNTIL) - Math.max(hm(time), hm(FROM))) / 60) + 1));
  let list = (await candidates(env, st, proj, date)).filter(x => !bl.has(x.cid) && !bl.has(x.phone) && !sk.has(x.cid));
  let note = '';
  if (!list.length && !skip.length) { const p2 = other(proj), l2 = (await candidates(env, st, p2, date)).filter(x => !bl.has(x.cid) && !bl.has(x.phone)); if (l2.length) { note = `(אין היום לידים ב"${PROJ[proj].label}" – עברתי ל"${PROJ[p2].label}")\n`; proj = p2; list = l2; } }
  await st.put('sohar:last', { date, proj });
  list = list.slice(0, room);
  if (!room) return null;
  if (!list.length) return { q: `🤝 *ג'וני הופך לסוחר*\n${note}אין לידים בסטטוס "המשך טיפול של ג'וני ${PROJ[proj].label}"${skip.length ? ' מעבר למה שהצעתי' : ''} 🤷`, none: true };
  return { q: `🤝 *ג'וני הופך לסוחר* – היום: *${PROJ[proj].label}*\n${note}מתכנן לשלוח (אחד בכל שעה, עד ${UNTIL}):\n\n${list.map((x, i) => `${i + 1}. ${x.name}${x.rep ? ` · ${x.rep}` : ''}`).join('\n')}`, kind: 'sohar', labels: ['📤 שלח', '🔄 תן לי אנשים אחרים'], data: { date, proj, list, skip: [...skip, ...list.map(x => x.cid)] } };
}

async function gender(env, name) {
  try { const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 5, system: 'Reply with one letter only: m (male first name), f (female first name) or u (unsure / unisex / not a name).', messages: [{ role: 'user', content: String(name).split(' ')[0] }] }) });
    const t = ((await r.json()).content || []).map(x => x.text || '').join('').trim().toLowerCase(); return t[0] === 'm' ? 'm' : t[0] === 'f' ? 'f' : 'u'; } catch { return 'u'; }
}
const dear = g => (g === 'm' ? 'יקירי' : g === 'f' ? 'יקירתי' : 'יקיר/תי');
const sat = g => (g === 'm' ? 'איתו' : g === 'f' ? 'איתה' : 'איתו / איתה');

// one send (called by the hourly tick)
export async function sendNext(env, st, send, notify, date, time) {
  const D = (await st.get('sohar:day:' + date)); if (!D || !D.approved || !(D.queue || []).length) return null;
  if ((D.sent || []).length >= MAX) return null; if (D.lastAt && Date.now() - D.lastAt < 58 * 60e3) return null;
  const t = hm(time); if (t < hm(FROM) || t > hm(UNTIL)) return null;
  const bl = await blacklist(st); let x; while ((x = D.queue.shift())) if (!bl.has(x.cid) && !bl.has(x.phone)) break;
  if (!x) { await st.put('sohar:day:' + date, D); return null; }
  const P = PROJ[D.proj], g = await gender(env, x.name), first = x.name.split(' ')[0];
  const msg = `היי ${first} ${dear(g)} 😊\nישבת אצלנו לפגישה לגבי ${P.about}.\nאני פונה מטעם החברה ולא מטעם מנהל הפרויקטים שישבת ${sat(g)}.\n\nיש לנו יחידה של לקוח שקנה בתחילת הדרך, נקלע לקשיים כלכליים ואינו יכול לעמוד בתשלומים שהתחייב להם. את היחידה הוא קנה לפני אישור התכנית, ממש בתחילת הדרך.\n\nהמחיר חריג אל מול התמורה – סמן/י לי אם לשלוח לך את המחיר 👇\n\n1. 💰 שלח מחיר\n2. 🙏 לא תודה`;
  await addBl(st, x.cid, x.phone); // never again, whatever happens next
  const r = await send(x.phone, msg);
  D.sent = [...(D.sent || []), { ...x, g, at: Date.now(), ok: !!r?.ok }]; D.lastAt = Date.now(); await st.put('sohar:day:' + date, D);
  await st.put('sohar:c:' + chatOf(x.phone), { ...x, g, proj: D.proj, step: 1, at: Date.now(), date });
  const log = (await st.get('sohar:log:' + date)) || []; log.push({ name: x.name, cid: x.cid, proj: D.proj, at: Date.now(), ok: !!r?.ok, ans: [] }); await st.put('sohar:log:' + date, log);
  const jobs = (await st.get('bambi:jobs')) || [];
  jobs.push({ id: Date.now().toString(36) + 'sh', status: 'pending', at: new Date().toISOString(), action: 'done-note', sohar: 1, clientId: x.cid, client: x.name, repName: 'חיים', subject: "ג׳וני הופך לסוחר", text: `נשלחה הצעה מטעם ג'וני (${P.label})`, statusRe: "טיפול ג.{0,2}וני בוצע" });
  await st.put('bambi:jobs', jobs.slice(-200));
  if (!r?.ok) await notify(`⚠️ ג'וני הופך לסוחר: השליחה ל${x.name} (${x.phone}) נכשלה`);
  return x;
}

// every client answer is documented in Bambi as a task marked done (Haim 23.12): "we know exactly what happened in the file"
export const noteJob = async (st, cid, client, text) => { const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + 'sn', status: 'pending', at: new Date().toISOString(), action: 'done-note', sohar: 1, clientId: cid, client, repName: 'חיים', subject: "ג׳וני הופך לסוחר", text }); await st.put('bambi:jobs', jobs.slice(-200)); };
const logAns = async (st, s, a) => { const k = 'sohar:log:' + s.date, L = (await st.get(k)) || []; const e = L.find(y => y.cid === s.cid); if (e) { e.ans.push(a); await st.put(k, L); } };

// the client's answers. true = handled
export async function reply({ env, st, chat, text, send, notify, kfirFile }) {
  const s = await st.get('sohar:c:' + chat); if (!s || Date.now() - s.at > 21 * 864e5 || s.step === 'done') return false;
  const t = String(text || '').trim(), P = PROJ[s.proj], who = `*${s.name}* (${s.phone}${s.rep ? ' · ' + s.rep : ''}) – ${P.label}`;
  const yes1 = /^\s*1\s*$|שלח|מחיר|^כן|אשמח|בטח|מעוניי?ן/.test(t), no = /^\s*2\s*$|לא תודה|לא מעוניי?ן|לא רלוונטי|לא מתאים|^לא\b|להסיר|תסיר/.test(t);
  if (s.step === 1 && yes1 && !no) {
    await send(s.phone, `מעולה.\nחשוב לי לציין שהמחיר סופי ולא פתוח למשא ומתן, וכאמור מדובר ביחידה אחת בלבד.\n\n💰 המחיר: *${P.price} ש"ח* ליחידה של *${P.m} מ'* בקרקע\n(הערכה של כ-${P.rights} מ' זכויות עתידיות לפי שמאות תקן 22)\n\nבמידה ותרצה/י להתקדם – סמן/י לי ואעביר את הפרטים שלך לעורך הדין שמייצג את הלקוח בעסקה (הלקוח שלו הוא זה שמוכר את הקרקע) 👇\n\n1. ⚖️ אשמח שעו"ד יחזור אליי\n2. 🙏 לא מעוניין להמשיך`);
    s.step = 2; s.at = Date.now(); await st.put('sohar:c:' + chat, s); await logAns(st, s, 'ביקש מחיר'); await noteJob(st, s.cid, s.name, `ענה לג'וני: ביקש את המחיר – נשלח לו מחיר ${P.price} ש"ח (${P.label})`); await notify(`🤝 ג'וני הופך לסוחר\n💰 ${who} ביקש/ה את המחיר – שלחתי`); return true;
  }
  if (s.step === 2 && /^\s*1\s*$|עו.?ד|עורך|יחזור|אשמח|^כן|מעוניי?ן להתקדם/.test(t) && !no) {
    await send(s.phone, `עורך דין כפיר חיימוב קיבל ברגעים אלו את פנייתך, ויצור איתך קשר בהקדם 🙏`);
    await send(KFIR, `📌 *מעוניין/ת להתקדם בעסקת ${P.label}*\n👤 ${s.name}\n📞 ${s.phone}\n💰 מחיר שהוצע: ${P.price} ש"ח\n📐 ${P.m} מ' בקרקע (כ-${P.rights} מ' זכויות עתידיות)\n\nצילום התיק מבמבי – בהודעה הבאה`);
    try { await kfirFile(s); } catch (e) {}
    s.step = 'done'; await st.put('sohar:c:' + chat, s); await logAns(st, s, 'הועבר לעו"ד כפיר'); await noteJob(st, s.cid, s.name, `ענה לג'וני: מעוניין להתקדם במחיר של ג'וני (${P.label}) – הועבר לעו"ד כפיר חיימוב`); await notify(`🤝 ג'וני הופך לסוחר\n⚖️ ${who} – *הועבר לעו"ד כפיר חיימוב* ✅`); return true;
  }
  if (no) {
    const was = s.step; await send(s.phone, was === 1 ? 'בשמחה רבה, המשך יום נהדר 🌸' : `בשמחה ${dear(s.g)}, נפגש בעסקאות הבאות 🙂`);
    await logAns(st, s, was === 1 ? 'לא תודה (לפני מחיר)' : 'לא מעוניין (אחרי מחיר)'); await noteJob(st, s.cid, s.name, was === 1 ? `ענה לג'וני: לא מעוניין בהצעה של ג'וני (${P.label})` : `ענה לג'וני: לא מעוניין במחיר של ג'וני (${P.label})`); s.step = 'done'; await st.put('sohar:c:' + chat, s);
    await notify(`🤝 ג'וני הופך לסוחר\n🙏 ${who} – ${was === 1 ? 'לא תודה' : 'לא מעוניין להמשיך'}`); return true;
  }
  await logAns(st, s, 'כתב: ' + t.slice(0, 80)); await notify(`🤝 ג'וני הופך לסוחר\n💬 ${who} כתב/ה:\n"${t.slice(0, 500)}"`); return true; // free text -> Haim (rule 9); no automatic answer
}

export async function summary(st, date) {
  const L = (await st.get('sohar:log:' + date)) || []; if (!L.length) return null;
  const by = {}; for (const x of L) (by[x.proj] = by[x.proj] || []).push(x);
  return [`🤝 *ג'וני הופך לסוחר – סיכום היום*`, ...Object.entries(by).map(([p, a]) => `\n*${PROJ[p].label}* – נשלח ל-${a.length}:\n${a.map(x => `• ${x.name}: ${x.ans.length ? x.ans.join(' → ') : 'לא ענה עדיין'}`).join('\n')}`)].join('\n');
}
