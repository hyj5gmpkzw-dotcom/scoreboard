// Johnny helps a coordinator change ONE OF HIS OWN meetings (move time / move day / cancelled).
// Group: a coordinator asks to move/cancel -> Johnny offers help in private.
// Private: step-by-step dialog (numbers only), checks the meeting is really his, confirms, queues a Bambi job.
import { ilNow, parseDay } from './johnny.mjs';
import { understand } from './brain.mjs';

const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const FEMALE = new Set(['ימית', 'מאי', 'מיכל']);
const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay();
const heDay = d => `יום ${DAYS[dow(d)]} ${+d.slice(8)}.${+d.slice(5, 7)}`;
const first = n => String(n || '').split(' ')[0];
const digits = s => String(s || '').replace(/\D/g, '');
const chatOf = ph => { let d = digits(ph); if (d.startsWith('00')) d = d.slice(2); if (d.startsWith('0')) d = '972' + d.slice(1); return d.length >= 11 ? d + '@c.us' : ''; };
const INTENT = /להזיז|להעביר|לדחות|לבטל|ביטל|בוטל|לא מגיע|לא יגיע|לא יוכל להגיע|לשנות (את )?(ה)?שעה|לשנות (את )?(ה)?פגישה|דחיית|הזזת/;
const CONV_TTL = 40 * 60 * 1000;
// cheer when a coordinator reports confirmed meetings (rotates, never the same twice in a row)
const CHEERS = [
  'מעולה 👌🏆\nכנראה שהעסקה מתקרבת',
  'יששש! 🔥\nפגישה מאושרת = חצי עסקה ביד',
  'אלופה/אלוף 💪\nככה בונים יום מכירות',
  'וואו, איזה כיף לשמוע 🤩\nהלקוח בדרך – העסקה בדרך',
  'מושלם ✅\nעוד צעד אחד מהחתימה',
  'זה מה שאני אוהב לראות 🙌\nאישור הגעה = כסף על השולחן',
  'אש 🔥🔥\nממשיכים ככה עד הסגירה',
  'כל הכבוד! 🏅\nפגישה מאושרת היא הפגישה הכי טובה',
  'בום 💥\nמחר יש מכירה באוויר',
  'נהדר 👏\nהקרקע מוכנה – עכשיו רק לסגור 🏆',
];
// Goodbyes: only about TOMORROW (Johnny doesn't know how the day went). [male, female]
const BYES = [
  ['ביי {n}! נפגש מחר 👋', 'ביי {n}! נפגש מחר 👋'],
  ['יאללה {n}, מחר נותנים בראש 🔥', 'יאללה {n}, מחר נותנים בראש 🔥'],
  ['ביי {n} – מחר אתה עושה 700 תיאומים 😎', 'ביי {n} – מחר את עושה 700 תיאומים 😎'],
  ['נתראה מחר {n}! מחר אני רוצה לראות אותך מוביל את הלוח 🏆', 'נתראה מחר {n}! מחר אני רוצה לראות אותך מובילה את הלוח 🏆'],
  ['להתראות {n}, מחר קורעים את זה 💪', 'להתראות {n}, מחר קורעים את זה 💪'],
  ['ביי {n}! מחר בבוקר מתחילים חזק ☀️', 'ביי {n}! מחר בבוקר מתחילות חזק ☀️'],
  ['ערב טוב {n} 🌙 מחר מחכות לך פגישות', 'ערב טוב {n} 🌙 מחר מחכות לך פגישות'],
  ['יאללה {n}, תטען אנרגיות – מחר יום של סגירות 🔋', 'יאללה {n}, תטעני אנרגיות – מחר יום של סגירות 🔋'],
  ['ביי {n} 👋 מחר הלוח שלך', 'ביי {n} 👋 מחר הלוח שלך'],
  ['נפגש מחר {n}! מחר כל שיחה = פגישה 📞', 'נפגש מחר {n}! מחר כל שיחה = פגישה 📞'],
  ['לילה טוב {n} – מחר שוברים שיאים 🚀', 'לילה טוב {n} – מחר שוברות שיאים 🚀'],
  ['ביי {n}! מחר אני סופר לך את התיאומים 😉', 'ביי {n}! מחר אני סופר לך את התיאומים 😉'],
  ['יאללה {n}, מחר מראים לכולם מי הבוס 👑', 'יאללה {n}, מחר מראים לכולם מי הבוסית 👑'],
  ['להתראות {n}! מחר 4 תיאומים לפני הצהריים, סגרנו? 🤝', 'להתראות {n}! מחר 4 תיאומים לפני הצהריים, סגרנו? 🤝'],
  ['ביי {n} – מחר הטוצ׳אט לא יודע מה פגע בו ⚡', 'ביי {n} – מחר הטוצ׳אט לא יודע מה פגע בו ⚡'],
  ['נתראה מחר {n}! מחר אתה בפסגה 🏔️', 'נתראה מחר {n}! מחר את בפסגה 🏔️'],
  ['ערב טוב {n}! מחר ממלאים את היומן עד הסוף 📅', 'ערב טוב {n}! מחר ממלאות את היומן עד הסוף 📅'],
  ['ביי {n} 🙌 מחר יום חדש, תיאומים חדשים', 'ביי {n} 🙌 מחר יום חדש, תיאומים חדשים'],
  ['יאללה {n}, מחר רק פול גז 🏎️', 'יאללה {n}, מחר רק פול גז 🏎️'],
  ['להתראות {n}! מחר אני מצפה לראות את השם שלך ראשון בלוח 🥇', 'להתראות {n}! מחר אני מצפה לראות את השם שלך ראשונה בלוח 🥇'],
];
async function bye(store, chat, name, fem) {
  const k = 'assist:bye:' + chat, last = (await store.get(k)) ?? -1;
  let i = Math.floor(Math.random() * BYES.length); if (i === last) i = (i + 1) % BYES.length; await store.put(k, i);
  return BYES[i][fem ? 1 : 0].replace('{n}', name);
}
let CURQ = '';
// A coordinator says a client confirmed -> mark THAT meeting as confirmed and say exactly what was marked (Haim 15.12: no empty cheers)
async function confirmReply(store, docs, rep, text, today) {
  const src = `${CURQ}\n${text}`, out = [];
  for (let d = today; d <= addDays(today, 7); d = addDays(d, 1)) for (const m of docs['days/' + d]?.cal || []) {
    if (m.canc || !(m.rep === rep.id || (m.users || []).includes(rep.id))) continue;
    const w = String(m.client || '').split(/\s+/).filter(x => x.length > 1);
    const full = w.length && src.includes(w.join(' ')), firstHit = w.length && new RegExp(`(^|[^\\p{L}])${w[0]}([^\\p{L}]|$)`, 'u').test(src);
    if (full || firstHit) out.push({ m, d, score: full ? 2 : 1 });
  }
  const best = out.filter(x => x.score === Math.max(...out.map(y => y.score)));
  const uniq = [...new Map(best.map(x => [x.m.taskId, x])).values()];
  if (uniq.length !== 1) return null;
  const { m, d } = uniq[0], k = 'doc:days/' + d, day = await store.get(k), x = day?.cal?.find(y => y.taskId === m.taskId);
  if (x) { x.conf = 1; await store.put(k, day); }
  const inv = await store.get('inv:' + m.taskId); if (inv) { inv.conf = inv.conf || Date.now(); await store.put('inv:' + m.taskId, inv); }
  const DN = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'], dd = new Date(d + 'T12:00:00Z');
  return `✅ סימנתי שהגעה מאושרת\n\n👤 *${m.client}*\n📅 ${d === today ? 'היום' : d === addDays(today, 1) ? 'מחר' : 'יום ' + DN[dd.getUTCDay()]} ${+d.slice(8, 10)}.${+d.slice(5, 7)} בשעה ${m.time}`;
}
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
async function cheer(store, chat, fem) {
  const k = 'assist:cheer:' + chat, last = (await store.get(k)) ?? -1;
  let i = Math.floor(Math.random() * CHEERS.length); if (i === last) i = (i + 1) % CHEERS.length;
  await store.put(k, i);
  return CHEERS[i].replace('אלופה/אלוף', fem ? 'אלופה' : 'אלוף');
}
// "I set a meeting in ToChat – put the lead on me and open the meeting"
const ASSIGN = /תיאמתי|קבעתי|תאמתי|שים (את )?(ה)?ליד|(תעביר|להעביר|תשים|לשים) (את )?(ה)?(ליד|תיק) (עליי|אליי|על שמי)|על שמי|(תפתח|תקבע|לפתוח|לקבוע) (לו |לה )?(את )?(ה)?פגישה/;
const phoneOf = t => (digits(String(t).replace(/(\d)[\s-]+(?=\d)/g, '$1')).match(/0?5\d{8}|0[2-9]\d{7}/) || [''])[0];
const fmtD = d => `${heDay(d)}`;

const repByChat = (docs, chat) => Object.entries(docs).filter(([k, x]) => k.startsWith('reps/') && x.active !== false && x.phone && chatOf(x.phone) === chat).map(([k, x]) => ({ id: k.slice(5), ...x }))[0];
const g = rep => (FEMALE.has(first(rep.name)) || rep.female) ? (m, f) => f : (m) => m;

function parseTime(t) {
  const s = String(t).replace(/0\d[\d\s-]{7,}/g, ' ');
  let m = /(\d{1,2})[:.](\d{2})/.exec(s);
  if (m && +m[1] < 24 && +m[2] < 60) return `${String(+m[1]).padStart(2, '0')}:${m[2]}`;
  m = /(?:בשעה|שעה|ב-?|ל-?)\s*(\d{1,2})(?!\d)/.exec(s);
  if (m && +m[1] >= 7 && +m[1] <= 21) return `${String(+m[1]).padStart(2, '0')}:00`;
  return null;
}
// meetings of this rep from today to +21 days that match the coordinator's details
function findMeetings(docs, repId, text, today) {
  const ph = digits(text).match(/0?5\d{8}|0\d{8}/)?.[0] || '', ph5 = ph.slice(-5);
  const time = parseTime(text), day = parseDay(text, today);
  const words = String(text).replace(/[\d:.\-/,]+/g, ' ').split(/\s+/).filter(w => w.length >= 2 && !/^(שם|לקוח|טלפון|שעה|בשעה|פגישה|היום|מחר|יום|ב|של|את)$/.test(w));
  const all = [], other = [];
  for (let d = today; d <= addD(today, 21); d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) {
    if (m.canc) continue;
    const nameHit = words.some(w => String(m.client || '').includes(w)), phHit = ph5 && m.ph5 === ph5;
    if (!nameHit && !phHit) continue;
    if (day && d !== day) continue;
    if (time && m.time !== time) continue;
    (m.rep === repId ? all : other).push({ ...m, date: d });
  }
  return { mine: all, others: other };
}
const meetLine = m => `${m.client}${m.ph5 ? ' …' + m.ph5 : ''} – ${heDay(m.date)} בשעה ${m.time}`;

// returns true when handled
export async function assist({ env, docs, store, send, body, owner }) {
  const sd = body.senderData || {}, chat = sd.chatId || '', md = body.messageData || {};
  const text = String(md.textMessageData?.textMessage || md.extendedTextMessageData?.text || '').trim();
  if (!text) return false;
  CURQ = String(md.quotedMessage?.textMessage || md.quotedMessage?.extendedTextMessage?.text || md.extendedTextMessageData?.quotedMessage?.textMessage || '');
  const cfg = docs['config/main'] || {}, { date: today } = ilNow();

  // 1) company group: offer help to the coordinator who asked to move / cancel
  if (chat.endsWith('@g.us')) {
    if (chat !== cfg.waGroup || !INTENT.test(text)) return true;
    const rep = repByChat(docs, sd.sender || '');
    if (!rep) return true;
    // Haim 20.12: a clear cancellation of the rep's own meeting, written in the group -> just do it (cancel + task to re-set) and update the group
    if (/ביטל|בוטל|מבוטל|לא מגיע|לא יגיע|לא יוכל(ה)? להגיע|שלא מגיע/.test(text) && !/להזיז|להעביר|לדחות|לשנות/.test(text)) {
      const day = parseDay(text, today) || today, tm = parseTime(text);
      const words = text.replace(/[\d:.\-/,]+/g, ' ').split(/\s+/).filter(w => w.length >= 3 && !/^(הפגישה|פגישה|הודיע|הודיעה|שלא|מגיע|מגיעה|ביטל|ביטלה|בוטל|בוטלה|היום|מחר|בשעה|לקוח|הלקוח|של|את)$/.test(w));
      const cand = (docs['days/' + day]?.cal || []).filter(m => (m.rep === rep.id || (m.users || []).includes(rep.id)) && (tm ? m.time === tm : words.some(w => String(m.client || '').includes(w))));
      if (cand.length === 1) {
        const m = cand[0], jobs = (await store.get('bambi:jobs')) || [];
        if (!jobs.some(j => j.action === 'cancel' && String(j.meeting?.taskId) === String(m.taskId) && Date.now() - Date.parse(j.at) < 864e5)) {
          let td = addD(today, 1); while (dow(td) > 4) td = addD(td, 1);
          const q = text.slice(0, 200).replace(/\s+/g, ' ');
          jobs.push({ id: Date.now().toString(36) + 'gc', status: 'pending', at: new Date().toISOString(), rep: rep.id, repName: rep.name, chat: sd.sender || '', groupChat: chat, action: 'cancel', meeting: { ...m, date: day }, taskDate: td, taskTime: '10:30', notes: `הלקוח ביטל (${first(rep.name)} עדכן/ה בקבוצה): "${q}"`, taskNote: `ביטל פגישה – "${q}" – לתאם אותו מחדש`, what: 'ביטול הפגישה + משימה לתאם מחדש', by: 'ג׳וני' });
          await store.put('bambi:jobs', jobs.slice(-200));
          await send(chat, `${first(rep.name)}, מטפל בזה 👍\n❌ מבטל בבמבי את הפגישה של *${m.client}* (${m.time})\n📝 ושם משימה לתאם מחדש\nאעדכן כאן כשבוצע.`, body.idMessage);
        }
        return true;
      }
    }
    const k = 'assist:offer:' + rep.id;
    const last = await store.get(k);
    if (last && Date.now() - last < 30 * 60 * 1000) return true;
    await store.put(k, Date.now());
    await send(chat, `היי ${first(rep.name)}, אולי אני יכול לעזור ${g(rep)('לך', 'לך')} עם זה.\nאנא ${g(rep)('פנה', 'פני')} אליי בפרטי ואטפל 😇`, body.idMessage);
    return true;
  }

  // 2) private chat with a coordinator
  const rep = repByChat(docs, chat);
  if (!rep || chat === owner) return false;
  const G = g(rep), ck = 'assist:conv:' + chat;
  let c = await store.get(ck);
  if (c && Date.now() - c.at > CONV_TTL) c = null;
  if (c && !['details', 'pick', 'action', 'newTime', 'newDay', 'notes', 'confirm', 'assign', 'home_addr'].includes(c.step)) { await store.delete(ck); c = null; }
  const save = async x => { await store.put(ck, { ...x, at: Date.now() }); };
  const say = t => send(chat, t);
  if (!c && (/^\s*לא{2,}\s*!*\s*$/.test(text) || /ביטל|מבוטל|ביטול|לבטל|תבטל|עזוב|לא רלוונטי|לא צריך|לא לקבוע/.test(text))) {
    const jobs = (await store.get('bambi:jobs')) || [];
    const j = jobs.slice().reverse().find(x => x.chat === chat && x.action === 'assign' && x.status === 'done' && Date.now() - (x.doneAt || 0) < 30 * 60e3 && !x.undone);
    if (j) {
      j.undone = true; let t = addD(today, 1); while (dow(t) > 4) t = addD(t, 1);
      jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), rep: rep.id, repName: rep.name, chat, action: 'cancel', meeting: { ...(j.meeting || {}), client: j.client || j.meeting?.client, date: j.newDate, time: j.newTime, phone: j.phone }, taskDate: t, taskTime: '10:00', notes: 'הלקוח ביטל', what: `לבטל את הפגישה שנקבעה ב${fmtD(j.newDate)} ${j.newTime}` });
      await store.put('bambi:jobs', jobs.slice(-200));
      await say(`הבנתי 🙏 הלקוח ביטל – אני מבטל את הפגישה ב${fmtD(j.newDate)} בשעה ${j.newTime} בבמבי ואעדכן ${G('אותך', 'אותך')}.`);
      return true;
    }
  }
  let n = (/^\s*(\d)\s*$/.exec(text) || [])[1];
  if (!n && c?.step === 'confirm' && /^\s*(כן|כן\.?|יאללה|אוקיי|אישור|מאשר|מאשרת)\s*[!.]?\s*$/.test(text)) n = '1';
  if (!n && c?.step === 'confirm' && /^\s*(לא|ביטול)\s*[!.]?\s*$/.test(text)) n = '2';

  if (/^(בטל|ביטול|עזוב|תעזוב)$/.test(text.trim())) { await store.delete(ck); await say('ביטלתי, לא נעשה כלום. 👍'); return true; }

  // "the meeting will be at the client's home" -> status "נקבעה פגישה בבית הלקוח" + address in the meeting
  if (c?.step === 'home_addr') {
    if (text.trim().length < 4) { await say(`${G('שלח', 'שלחי')} כתובת מלאה: רחוב, מספר ועיר 🙏`); return true; }
    const job = { id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), rep: rep.id, repName: rep.name, chat, action: 'home', meeting: c.meeting, address: text.trim().slice(0, 200), what: `פגישה בבית הלקוח – ${text.trim().slice(0, 120)}` };
    const jobs = (await store.get('bambi:jobs')) || []; jobs.push(job); await store.put('bambi:jobs', jobs.slice(-200));
    await store.delete(ck);
    await say(`קיבלתי ✅ מעדכן בבמבי: סטטוס "נקבעה פגישה בבית הלקוח" והכתובת בתוך הפגישה. אעדכן ${G('אותך', 'אותך')} תוך כמה דקות.`);
    return true;
  }
  // "תוסיף כתובת ..." after a meeting at the client's home
  if (!c && /כתובת/.test(text) && text.replace(/.*כתובת\s*:?\s*/, '').trim().length > 5) {
    const jobs = (await store.get('bambi:jobs')) || [];
    const last = jobs.slice().reverse().find(x => x.chat === chat && ['home', 'assign', 'day', 'time'].includes(x.action) && x.status === 'done' && Date.now() - Date.parse(x.at) < 72 * 3600e3);
    if (last) {
      const m = last.action === 'home' ? last.meeting : { client: last.client || last.meeting?.client || '', ph5: (last.phone || '').slice(-5), phone: last.phone || '', date: last.newDate || last.meeting?.date, time: last.newTime || last.meeting?.time };
      const address = text.replace(/.*כתובת\s*:?\s*/, '').trim().slice(0, 200);
      jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), rep: rep.id, repName: rep.name, chat, action: 'home', meeting: m, address, what: `פגישה בבית הלקוח – ${address}` }); await store.put('bambi:jobs', jobs.slice(-200));
      await say(`קיבלתי ✅ מוסיף את הכתובת "${address}" לפגישה עם ${m.client || m.phone} (${heDay(m.date)} ${m.time}) ומעדכן סטטוס בית לקוח.`);
      return true;
    }
  }
  if (!c && /בבית\s*(של\s*)?ה?לקוח|אצל\s*הלקוח\s*בבית|פגישת?\s*בית|בבית\s*שלו|בבית\s*שלה/.test(text)) {
    const jobs = (await store.get('bambi:jobs')) || [];
    const last = jobs.slice().reverse().find(x => x.chat === chat && x.status === 'done' && ['assign', 'day', 'time'].includes(x.action) && Date.now() - Date.parse(x.at) < 48 * 3600e3);
    let m = last ? { client: last.client || last.meeting?.client || '', ph5: (last.phone || '').slice(-5), phone: last.phone || '', date: last.newDate || last.meeting?.date, time: last.newTime || last.meeting?.time } : null;
    if (!m) { const f = findMeetings(docs, rep.id, text, today); if (f.mine.length === 1) m = f.mine[0]; }
    if (!m) { await say(`לאיזו פגישה? ${G('שלח', 'שלחי')} שם לקוח + טלפון + יום ושעה, ואז אבקש את הכתובת 🙏`); return true; }
    await save({ step: 'home_addr', meeting: m });
    await say(`הבנתי – הפגישה עם ${m.client || m.phone} ב${heDay(m.date)} בשעה ${m.time} תהיה בבית הלקוח 🏠\nמה הכתובת של הלקוח? (רחוב, מספר ועיר)`);
    return true;
  }
  // "תתקן את השעה ל-15:00" right after a request: update the job if it was not executed yet
  if (!c && /(תתקן|תשנה|טעות|לא נכון|תעדכן)/.test(text)) {
    const jobs = (await store.get('bambi:jobs')) || [], j = jobs.slice().reverse().find(x => x.chat === chat && ['pending', 'approval'].includes(x.status) && Date.now() - Date.parse(x.at) < 60 * 60e3 && x.newTime);
    if (j) {
      const d2 = parseDay(text, today), tm = /(\d{1,2}):(\d{2})/.exec(text), th = /(?:בשעה|לשעה|שעה|ל-?)\s*(\d{1,2})(?![\d:./])/.exec(text);
      const t2 = tm ? `${tm[1].padStart(2, '0')}:${tm[2]}` : th ? `${th[1].padStart(2, '0')}:00` : null;
      if (d2 || t2) {
        if (d2) j.newDate = d2; if (t2) j.newTime = t2;
        if (j.meeting && j.action === 'assign') { j.meeting.date = j.newDate; j.meeting.time = j.newTime; }
        j.what = j.action === 'assign' ? `לשים את הליד על ${rep.name} ולפתוח פגישה ב${fmtD(j.newDate)} בשעה ${j.newTime}` : j.what;
        await store.put('bambi:jobs', jobs);
        await say(`תיקנתי ✅ הפגישה תיפתח ב${fmtD(j.newDate)} בשעה ${j.newTime}.`);
        if (j.status === 'approval') { const cfg = docs['config/main'] || {}; for (const ph of [cfg.mgrPhone, cfg.idoPhone].filter(Boolean)) await send(chatOf(ph), `✏️ עדכון לבקשה של ${rep.name} (${j.client || j.phone}): השעה תוקנה ל־${fmtD(j.newDate)} בשעה ${j.newTime}. האישור (1/2) עדיין בתוקף.`); }
        return true;
      }
    }
  }
  if (!c && /(^|\s|\.)(ביי|ביייי+|להתראות|לילה טוב|ערב טוב|נתראה|bye|סיימתי להיום)(\s|[.!]|$)/i.test(text) && text.length < 40) { await say(await bye(store, chat, first(rep.name), G('', 'f') === 'f')); return true; }
  // coordinator reports that tomorrow's meetings were confirmed – nothing to do, just cheer
  const CONF = /((?<!לא )מגיע(ה|ים)? מחר|(?<!לא )יגיע|אישר|אישרו|אישרה|מאושר|מאושרת|מאושרים|מאושרות|וידאתי|אימתתי|הגעה מאושרת|כולם מגיעים|מגיעים מחר)/;
  if (!c && CONF.test(text) && !/להזיז|לבטל|ביטל|לא מגיע|לא יגיע|לשנות/.test(text)) { await store.put('assist:conf:' + chat, Date.now()); const cr = await confirmReply(store, docs, rep, text, today); if (cr) { await say(cr); return true; } }
  if (!c && /^\s*(לשניהם|לכולם|כולם|שניהם|גם|כן)\s*[.!]?\s*$/.test(text) && Date.now() - ((await store.get('assist:conf:' + chat)) || 0) < 30 * 60e3) { await say('מעולה 👌🏆'); return true; }
  // The coordinator answers about the client Johnny just wrote to her about (e.g. "📩 מוריס כתב…") – no need to repeat the name.
  const fph = String(chat).replace(/@c\.us$/, '').replace(/^972/, '0'), focus = await store.get('focus:' + fph);
  let fm = null;
  if (focus && Date.now() - focus.at < 3 * 36e5) { const x = (docs['days/' + focus.date]?.cal || []).find(m => m.taskId === focus.taskId); if (x && !x.canc && x.rep === rep.id) fm = { ...x, date: focus.date }; }
  if (fm && !c && /תזיז|להזיז|יזיז|תעביר|להעביר|תדחה|לדחות|ידחה|תשנה|לשנות|תעדכן|לעדכן|יעדכן|במבי|משתדל|ישתדל|לא יכול|לא יוכל|לא מגיע/.test(text) && !/לבטל|תבטל|ביטל|לא מעוניין/.test(text)) {
    const d = parseDay(text, today), t = parseTime(text);
    if (d && t && d >= today) { await save({ meeting: fm, action: 'day', step: 'notes', newDate: d, newTime: t }); await say(`👍 להזיז את ${fm.client} ל${heDay(d)} בשעה ${t}.\nמה לרשום בהערות? (אם אין – ${G('כתוב', 'כתבי')} "בלי")`); return true; }
    await save({ meeting: fm, action: 'day', step: 'newDay' });
    await say(`מדובר ב${fm.client} (${heDay(fm.date)} בשעה ${fm.time}) 👍\nלמתי להזיז? ${G('כתוב', 'כתבי')} יום ושעה (למשל: יום רביעי 11:00)\nאם הלקוח עוד לא יודע – ${G('כתוב', 'כתבי')} "לא ידוע" ואשאיר את הפגישה כמו שהיא עד שיעדכן.`);
    return true;
  }
  if ((!c || c.step === 'details') && !n && env?.ANTHROPIC_API_KEY) {
    const u = await understand(env, text, { today, role: 'מתאם פגישות', name: rep.name });
    if (u && !u.error) {
      if (fm && !u.client && !u.phone && !u.phone_tail && ['move_time', 'move_day', 'cancel'].includes(u.intent)) u.client = fm.client;
      const r = await brainRoute({ u, docs, store, say, rep, G, today, ck, save, chat, text });
      if (r) return true;
    }
  }
  if ((!c && ASSIGN.test(text)) || c?.step === 'assign') return assignStep({ docs, store, say, rep, G, c, text, today, ck, save, chat, n });
  if (!c && (parseTime(text) || /0\d[\d\s-]{7,}/.test(text))) c = { step: 'details' }; // details already in the first message
  if (!c && !INTENT.test(text)) { // never an empty 😊 (Haim 15–16.12): thanks -> short thanks, anything else -> a real answer from his data
    if (/^\s*(לא\s*)?(תודה|תודה רבה|סבבה|אוקי|אוקיי|מעולה|יופי|👍|🙏)[\s!.]*$/.test(text)) { await say('🙏'); return true; }
    try { const { answer } = await import('./brain.mjs'); const L = [];
      for (let d = addDays(today, -14); d <= addDays(today, 14); d = addDays(d, 1)) for (const m of docs['days/' + d]?.cal || []) if (m.rep === rep.id || (m.users || []).includes(rep.id))
        L.push(`${d} ${m.time} | ${m.client} | ${m.canc ? 'בוטל' : m.arr === 1 ? 'הגיע' : m.arr === 0 ? 'לא הגיע' : d < today ? 'לא סומן' : m.conf ? 'אישר הגעה' : 'עוד לא אישר הגעה'}`);
      const a = env?.ANTHROPIC_API_KEY ? await answer(env, `${rep.name} (עובד בצוות, היום ${today}) כותב לג'וני: "${text}". ענה לו ישירות, קצר וגרפי, רק מהנתונים שלו שלמטה. אם זו בקשה לפעולה שאין לך – תגיד בדיוק מה הוא יכול לכתוב לך.`, `הפגישות שלו (14 יום אחורה וקדימה):\n${L.join('\n')}`) : null;
      await say(a || `🤔 לא בטוח שהבנתי\n${G('תכתוב', 'תכתבי')} לי במילים אחרות 🙏`); } catch (e) { await say(`🤔 לא בטוח שהבנתי\n${G('תכתוב', 'תכתבי')} לי במילים אחרות 🙏`); }
    return true; }
  if (!c) {
    await save({ step: 'details' });
    await say(`היי ${first(rep.name)} 👋 בשמחה. ${G('שלח', 'שלחי')} לי בהודעה אחת:\n• שם הלקוח\n• מספר טלפון\n• שעת הפגישה (ואיזה יום, אם זה לא היום)\n\nאפשר לעצור בכל שלב – ${G('תכתוב', 'תכתבי')} "בטל".`);
    return true;
  }

  if (c.step === 'details' || c.step === 'pick') {
    let m = null;
    if (c.step === 'pick' && n && c.options?.[+n - 1]) m = c.options[+n - 1];
    else {
      const f = findMeetings(docs, rep.id, text, today);
      if (!f.mine.length) {
        await say(f.others.length ? 'הפגישה הזו לא רשומה על שמך – אני יכול לעזור רק בפגישות שלך. 🙏' : `לא מצאתי ביומן פגישה שלך עם הפרטים האלה. ${G('בדוק', 'בדקי')} ו${G('שלח', 'שלחי')} שוב: שם לקוח, טלפון ושעה.`);
        return true;
      }
      if (f.mine.length > 1) { await save({ step: 'pick', options: f.mine.slice(0, 6) }); await say(`מצאתי כמה פגישות. ${G('תענה', 'תעני')} רק במספר:\n${f.mine.slice(0, 6).map((x, i) => `${i + 1}. ${meetLine(x)}`).join('\n')}`); return true; }
      m = f.mine[0];
    }
    await save({ step: 'action', meeting: m });
    await say(`מצאתי: ${meetLine(m)}\n\nמה ${G('תרצה', 'תרצי')} לעשות? ${G('תענה', 'תעני')} רק במספר:\n1. לשנות שעה (באותו יום)\n2. להזיז ליום אחר\n3. הפגישה בוטלה`);
    return true;
  }

  if (c.step === 'action') {
    if (!['1', '2', '3'].includes(n)) { await say(`${G('תענה', 'תעני')} רק במספר: 1, 2 או 3 🙏`); return true; }
    if (n === '1') { await save({ ...c, step: 'newTime', action: 'time' }); await say('לאיזו שעה להזיז? (למשל 14:30)'); }
    if (n === '2') { await save({ ...c, step: 'newDay', action: 'day' }); await say('לאיזה יום ובאיזו שעה? (למשל: יום שני 10:00)'); }
    if (n === '3') {
      let t = addD(today, 1); while (dow(t) > 4) t = addD(t, 1);
      await save({ ...c, step: 'notes', action: 'cancel', taskDate: t, taskTime: '10:00' });
      await say(`מה לרשום בהערות? (למשל: הלקוח ביקש לבטל כי הוא בחו"ל)`);
    }
    return true;
  }
  if (c.step === 'newTime') {
    const t = parseTime(text) || parseTime('בשעה ' + text.trim());
    if (!t) { await say('לא הבנתי את השעה. ' + G('תכתוב', 'תכתבי') + ' למשל 14:30'); return true; }
    await save({ ...c, step: 'notes', newDate: c.meeting.date, newTime: t });
    await say('מה לרשום בהערות? (למשל: ביקש להזיז כי הוא בעבודה)');
    return true;
  }
  if (c.step === 'newDay') {
    if (/לא ידוע|לא יודע|לא יודעת|יעדכן|תעדכן|עוד לא|אין עדיין/.test(text) && !parseTime(text)) { await store.delete(ck); await say(`בסדר 👍 השארתי את הפגישה של ${c.meeting?.client || 'הלקוח'} כמו שהיא. כשהוא יעדכן – ${G('כתוב', 'כתבי')} לי "תזיז את ${c.meeting?.client || ''} ל…" ואטפל.`); return true; }
    const d = parseDay(text, today), nums = text.match(/\d{1,2}(?::\d{2})?/g) || [], t = parseTime(text) || (nums.length ? parseTime('בשעה ' + nums[nums.length - 1]) : null);
    if (!d || !t || d < today) { await say(`${G('תכתוב', 'תכתבי')} יום ושעה, למשל: יום שני 10:00`); return true; }
    await save({ ...c, step: 'notes', newDate: d, newTime: t });
    await say('מה לרשום בהערות? (למשל: ביקש להזיז ליום שני כי אבא שלו חולה)');
    return true;
  }
  if (c.step === 'notes') {
    const m = c.meeting, what = c.action === 'time' ? `לשנות את השעה ל־${c.newTime} (באותו יום)` : c.action === 'day' ? `לסמן את הפגישה "בוטל" ולפתוח תיאום חדש ב${heDay(c.newDate)} בשעה ${c.newTime}` : `לסמן את הפגישה "בוטל" ולפתוח משימה "לתאם מחדש" ל${heDay(c.taskDate)} בשעה 10:00 (סטטוס: לתאם מחדש)`;
    const nt = /^\s*(בלי|אין|לא|-)\s*[.!]?\s*$/.test(text) ? '' : text.slice(0, 400);
    await save({ ...c, step: 'confirm', notes: nt, what });
    await say(`רק לוודא:\n📌 ${meetLine(m)}\n✏️ ${what}\n📝 תיאור: ${nt || '—'}\n\nלבצע? ${G('תענה', 'תעני')} רק במספר:\n1. כן\n2. לא`);
    return true;
  }
  if (c.step === 'confirm') {
    if (n === '2') { await store.delete(ck); await say('ביטלתי, לא נעשה כלום. 👍'); return true; }
    if (n !== '1') { await say(`${G('תענה', 'תעני')} רק במספר: 1 = כן, 2 = לא`); return true; }
    const job = { id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), rep: rep.id, repName: rep.name, chat, action: c.action, meeting: c.meeting, newDate: c.newDate || null, newTime: c.newTime || null, taskDate: c.taskDate || null, taskTime: c.taskTime || null, notes: c.notes, what: c.what };
    const jobs = (await store.get('bambi:jobs')) || []; jobs.push(job); await store.put('bambi:jobs', jobs.slice(-200));
    await store.delete(ck);
    await say(`קיבלתי ✅ אני מבצע את זה בבמבי עכשיו, ואעדכן ${G('אותך', 'אותך')} כשזה יסתיים (בדרך כלל תוך כמה דקות).`);
    return true;
  }
  await store.delete(ck);
  return false;
}

// After the robot ran a job in Bambi: tell the coordinator and the managers (Haim, Ido, Ben).
export async function jobResult(docs, j, send) {
  const cfg = docs['config/main'] || {}, rep = docs['reps/' + j.rep] || { name: j.repName }, G = g(rep);
  const mgrs = [['חיים', cfg.mgrPhone], ['עידו', cfg.idoPhone], ['בן', cfg.partnerPhone]].filter(x => x[1]);
  const line = meetLine(j.meeting);
  if (j.action === 'home') {
    const cl = `${j.meeting?.client || ''} ${j.meeting?.phone || ''}`.trim();
    if (j.status === 'done') { if (j.chat) await send(j.chat, `עודכן בבמבי ✅\n🏠 פגישה בבית הלקוח – ${heDay(j.meeting.date)} בשעה ${j.meeting.time}\n📍 ${j.address}\nסטטוס: נקבעה פגישה בבית הלקוח`); for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n🏠 לבקשת ${j.repName}: הפגישה עם ${cl} (${heDay(j.meeting.date)} ${j.meeting.time}) תהיה בבית הלקוח – ${j.address}. עדכנתי סטטוס וכתובת בבמבי.`); }
    else { if (j.chat) await send(j.chat, 'לא הצלחתי לעדכן את זה בבמבי 🙏 העברתי לעידו.'); for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n⚠️ ${j.repName}: פגישה בבית הלקוח (${cl}, ${j.address}) – לא הצלחתי לעדכן בבמבי, צריך ידנית.`); }
    return;
  }
  if (j.action === 'assign') {
    if (j.contract) mgrs.splice(0, mgrs.length, ...mgrs.filter(m => m[0] === 'חיים'));
    const when = `${fmtD(j.newDate)} בשעה ${j.newTime}`, cl = `${j.client || ''} ${j.phone}`.trim();
    if (j.status === 'done') {
      const msg = j.case === 'own' ? `התיק של ${cl} כבר היה על שמך 🙂\nקבעתי לך פגישה ב${when} ✅\nמפה והלאה – המשך טיפול שלך 💪` : `העברתי את התיק של ${cl} על שמך ✅\nופתחתי פגישה ב${when}.\nמפה והלאה – המשך טיפול שלך 💪`;
      if (j.chat) await send(j.chat, msg);
      for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n✅ לבקשת ${j.repName}: ${j.case === 'own' ? 'התיק כבר היה על שמו – ' : `העברתי את התיק מ${j.prevOwner || '?'} אליו${j.approvedBy ? ' (אושר ע״י ' + j.approvedBy + ')' : ''} – `}פתחתי פגישה ב${when}\n👤 ${cl}`);
    } else if (j.spy) {
      if (j.chat) await send(j.chat, `הליד ${cl} חשוד כמרגל 🚫 אין אישור להעברה.\n${G('פנה', 'פני')} למישהו מההנהלה לבדיקה.`);
      for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n🚫 ${j.repName} ביקש${/^(ימית|מאי|מיכל)/.test(j.repName) ? 'ה' : ''} להעביר אליו את הליד ${cl} – הליד בסטטוס "חשוד כמרגל", לא העברתי.`);
    } else if (j.status === 'rejected') {
      if (j.chat) await send(j.chat, `לגבי הלקוח ${cl}: לא אושר להעביר את התיק אליך. ${G('דבר', 'דברי')} עם עידו 🙏`);
    } else {
      if (j.chat) await send(j.chat, j.notFound ? `לא מצאתי בבמבי לקוח עם הטלפון ${j.phone} 🤔 העברתי לעידו.` : `לא הצלחתי לבצע את זה אוטומטית 🙏 העברתי לעידו והוא יטפל.`);
      for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n⚠️ בקשה של ${j.repName} – צריך לבצע ידנית:\n${j.what}\n👤 ${cl}\n(סיבה: ${j.notFound ? 'הלקוח לא נמצא בבמבי' : String(j.error || '').split('\n')[0].replace(/\u001b\[[0-9;]*m/g, '').slice(0, 90)})`);
    }
    return;
  }
  if (j.status === 'done') {
    if (j.chat) await send(j.chat, `בוצע בבמבי ✅\n📌 ${line}\n✏️ ${j.what}\n\nבהצלחה! 💪`);
    if (j.groupChat) await send(j.groupChat, `✅ *בוצע בבמבי*\n❌ הפגישה של *${j.meeting?.client || ''}* (${j.meeting?.time || ''}) בוטלה\n📝 נפתחה משימה לתאם מחדש ל־${String(j.taskDate || '').split('-').reverse().slice(0, 2).join('.')} ${j.taskTime || ''} (${j.repName})`);
    for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n✅ ביצעתי בבמבי ${/הלקוח ביטל/.test(j.by || '') ? `(הלקוח ביטל בווטסאפ, מתאם/ת: ${j.repName})` : `לבקשת ${j.repName}`}:\n📌 ${line}\n✏️ ${j.what || (j.action === 'cancel' ? `סימנתי "בוטל", פתחתי שיחה לתיאום מחדש ל־${String(j.taskDate || '').split('-').reverse().slice(0, 2).join('.')} ${j.taskTime || ''} וסטטוס "לתאם מחדש"` : '')}\n📝 הערות: ${j.notes || '-'}`);
  } else {
    if (j.chat) await send(j.chat, `לא הצלחתי לבצע את זה אוטומטית 🙏 העברתי לעידו והוא יטפל.\n📌 ${line}`);
    for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n⚠️ לא הצלחתי לבצע בבמבי בקשה של ${j.repName} – צריך לבצע ידנית:\n📌 ${line}\n✏️ ${j.what}\n📝 הערות: ${j.notes || '-'}\n(סיבה: ${String(j.error || '').split('\n')[0].replace(/\u001b\[[0-9;]*m/g, '').slice(0, 90)})`);
  }
}

async function assignStep({ docs, store, say, rep, G, c, text, today, ck, save, chat, n }) {
  c = c && c.step === 'assign' ? c : { step: 'assign' };
  if ((c.askDesc || c.confirm) && n !== '1' && /ביטל|מבוטל|ביטול|לבטל|תבטל|עזוב|לא רלוונטי|לא צריך|לא לקבוע/.test(text)) { await store.delete(ck); await say(`הבנתי – הלקוח ביטל, לא קבעתי כלום 👍`); return true; }
  if (c.confirm) {
    if (n === '2') { await store.delete(ck); await say('ביטלתי, לא נעשה כלום. 👍'); return true; }
    if (n !== '1') { const d2 = parseDay(text, today), t2 = (/(\d{1,2}):(\d{2})/.exec(text) || [])[0] || ((/(?:בשעה|לשעה|שעה)\s*(\d{1,2})(?!\d)/.exec(text) || [])[1] ? String(+(/(?:בשעה|לשעה|שעה)\s*(\d{1,2})/.exec(text))[1]).padStart(2, '0') + ':00' : null);
      if (d2 || t2) { c = { ...c, newDate: d2 || c.newDate, newTime: t2 ? t2.padStart(5, '0') : c.newTime }; await save({ ...c, confirm: true }); await say(`תיקנתי 👍\n📞 לקוח: ${c.phone}\n📅 פגישה: ${fmtD(c.newDate)} בשעה ${c.newTime}\n📝 תיאור: ${c.notes || '—'}\n\nלבצע? ${G('תענה', 'תעני')} רק במספר:\n1. כן\n2. לא`); return true; }
      await say(`${G('תענה', 'תעני')} רק במספר: 1 = כן, 2 = לא (או ${G('כתוב', 'כתבי')} שעה/יום לתיקון)`); return true; }
    const day = docs['days/' + today] || {}, tc = day.tc?.[rep.id], tcToday = !!(tc && (+tc.calls || 0) > 0) || !!day.tcActive?.[rep.id];
    const what = `לשים את הליד על ${rep.name} ולפתוח פגישה ב${fmtD(c.newDate)} בשעה ${c.newTime}`;
    const job = { id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), rep: rep.id, repName: rep.name, chat, action: 'assign', phone: c.phone, newDate: c.newDate, newTime: c.newTime, tcToday, notes: c.notes, what, meeting: { client: 'טלפון ' + c.phone, ph5: '', date: c.newDate, time: c.newTime } };
    const jobs = (await store.get('bambi:jobs')) || []; jobs.push(job); await store.put('bambi:jobs', jobs.slice(-200));
    await store.delete(ck);
    await say(`קיבלתי ✅ אני בודק את התיק בבמבי ואעדכן ${G('אותך', 'אותך')} תוך כמה דקות.`);
    return true;
  }
  const ph = phoneOf(text), d = parseDay(text, today), t = (() => { const clean0 = String(text).replace(/0\d[\d\s-]{7,}/g, ' ').replace(/\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/g, ' ').replace(/\b\d{1,2}\/\d{1,2}\b/g, ' '); const m = /(\d{1,2}):(\d{2})/.exec(clean0) || (/\b(\d{1,2})\.(\d{2})\b/.test(clean0) && !/יום|תאריך/.test(text) ? /(\d{1,2})\.(\d{2})/.exec(clean0) : null); if (m && +m[1] < 24) return `${String(+m[1]).padStart(2, '0')}:${m[2]}`; const h = /(?:בשעה|שעה|לשעה|ב-?)\s*(\d{1,2})(?![\d.\/])/.exec(clean0); return h && +h[1] >= 7 && +h[1] <= 21 ? `${String(+h[1]).padStart(2, '0')}:00` : null; })();
  if (c.askDesc) { c = { ...c, askDesc: false, notes: /^\s*(בלי|אין|לא|-)\s*[.!]?\s*$/.test(text) ? '' : text.slice(0, 400) }; }
  else c = { ...c, phone: ph || c.phone, newDate: d || c.newDate, newTime: t || c.newTime };
  const miss = [!c.phone && 'מספר הטלפון של הלקוח', !c.newDate && 'באיזה יום הפגישה', !c.newTime && 'באיזו שעה'].filter(Boolean);
  if (miss.length) { await save(c); await say(`${G('שלח', 'שלחי')} לי בבקשה:\n${miss.map(x => '• ' + x).join('\n')}`); return true; }
  if (c.newDate < today) { await save({ ...c, newDate: null }); await say('התאריך כבר עבר. באיזה יום הפגישה?'); return true; }
  if (c.notes === undefined) { await save({ ...c, askDesc: true }); await say(`מה לרשום בתיאור של הפגישה? (למשל: מתעניין בנטעים, יגיע עם אשתו)\nאם אין מה להוסיף – ${G('כתוב', 'כתבי')} "בלי"`); return true; }
  await save({ ...c, confirm: true });
  await say(`רק לוודא:\n📞 לקוח: ${c.phone}\n📅 פגישה: ${fmtD(c.newDate)} בשעה ${c.newTime}\n👤 על השם שלך\n📝 תיאור: ${c.notes || '—'}\n\nלבצע? ${G('תענה', 'תעני')} רק במספר:\n1. כן\n2. לא`);
  return true;
}

// The robot looked at the client file: it needs a manager's OK. Text for Haim / Ido (sent with the screenshot).
export function approvalText(j) {
  const L = [`🔐 *צריך אישור* – ${j.repName} מבקש${/^(ימית|מאי|מיכל)/.test(j.repName) ? 'ת' : ''}:`, `👤 לקוח: ${j.client || ''} ${j.phone}`, `📅 פגישה: ${fmtD(j.newDate)} בשעה ${j.newTime}`, `📂 התיק כרגע אצל: ${j.prevOwner || '?'}`];
  if (j.contract) L.splice(1, 0, '🔒 *הליד בסטטוס "נחתם חוזה"* – מוקפא עד האישור שלך');
  if (j.openTasks?.length) L.push(`⚠️ יש בתיק ${j.openTasks.length} משימות פתוחות:`, ...j.openTasks.slice(0, 5).map(x => `• ${x}`));
  if (!j.tcToday) L.push('ℹ️ המתאם לא עבד היום בטוצ\'אט');
  L.push('', `להעביר את התיק ${/^(ימית|מאי|מיכל)/.test(j.repName) ? 'אליה' : 'אליו'} ולפתוח את הפגישה? תענה רק במספר:`, '1. כן', '2. לא');
  return L.join('\n');
}

// Route what the brain understood into the same safe steps (ownership checks, confirm 1/2, queue).
async function brainRoute({ u, docs, store, say, rep, G, today, ck, save, chat, text }) {
  if (u.intent === 'assign') {
    const c = { step: 'assign', phone: u.phone || '', newDate: u.new_date || u.date || null, newTime: u.new_time || u.time || null, notes: u.notes || undefined };
    return assignStep({ docs, store, say, rep, G, c, text: '', today, ck, save, chat, n: null });
  }
  if (u.intent === 'docs') {
    const { startDocs } = await import('./docs.mjs');
    await startDocs(store, chat, { phone: u.phone || u.phone_tail, client: u.client, expect: u.docs || [] });
    await say(`בשמחה 👍 ${G('שלח', 'שלחי')} לי עכשיו את ${(u.docs || []).length ? u.docs.map(k => k === 'id' ? 'תעודת הזהות' : 'הסכם הסודיות').join(' ואת ') : 'המסמכים'}${u.phone || u.phone_tail ? '' : `, ואת מספר הטלפון של הלקוח`}.`);
    return true;
  }
  if (u.intent === 'confirmed') { await store.put('assist:conf:' + chat, Date.now()); const cr = await confirmReply(store, docs, rep, text, today); await say(cr || `👍 איזה לקוח אישר הגעה?\n${G('כתוב', 'כתבי')} לי את השם ואסמן בלוח`); return true; }
  if (!['move_time', 'move_day', 'cancel'].includes(u.intent)) {
    if (u.reply && (u.intent === 'greeting' || u.intent === 'other')) { const help = /מה אתה (יודע|יכול)|עזרה|איך אתה עוזר|help/.test(text); await say(u.reply + (help ? `\nאני יכול לעזור לך להזיז / לבטל פגישה שלך, לפתוח פגישה שתיאמת בטוצ'אט, או להעלות מסמכים ללקוח.` : '')); return true; }
    return false;
  }
  // find the meeting in this coordinator's calendar
  const ph5 = (u.phone || u.phone_tail).slice(-5), words = String(u.client || '').split(/\s+/).filter(w => w.length >= 2);
  const mine = [], others = [];
  for (let d = today; d <= addD(today, 21); d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) {
    if (m.canc) continue;
    const hit = (words.length && words.every(w => String(m.client || '').includes(w))) || (ph5 && m.ph5 && m.ph5.endsWith(ph5.slice(-Math.min(5, ph5.length))));
    if (!hit || (u.date && d !== u.date) || (u.time && m.time !== u.time)) continue;
    (m.rep === rep.id ? mine : others).push({ ...m, date: d });
  }
  if (!mine.length) {
    await say(others.length ? 'הפגישה הזו לא רשומה על שמך – אני יכול לעזור רק בפגישות שלך. 🙏' : `לא מצאתי ביומן שלך פגישה כזו 🤔 ${G('שלח', 'שלחי')} לי שם לקוח + טלפון + שעת הפגישה.`);
    if (!others.length) await save({ step: 'details' });
    return true;
  }
  if (mine.length > 1) { await save({ step: 'pick', options: mine.slice(0, 6) }); await say(`מצאתי כמה פגישות. ${G('תענה', 'תעני')} רק במספר:\n${mine.slice(0, 6).map((x, i) => `${i + 1}. ${meetLine(x)}`).join('\n')}`); return true; }
  const m = mine[0], action = u.intent === 'move_time' ? 'time' : u.intent === 'move_day' ? 'day' : 'cancel';
  let c = { meeting: m, action };
  if (action === 'time') { if (!u.new_time) { await save({ ...c, step: 'newTime' }); await say(`מצאתי: ${meetLine(m)}\nלאיזו שעה להזיז?`); return true; } c = { ...c, newDate: m.date, newTime: u.new_time }; }
  if (action === 'day') { if (!u.new_date || !u.new_time || u.new_date < today) { await save({ ...c, step: 'newDay' }); await say(`מצאתי: ${meetLine(m)}\nלאיזה יום ובאיזו שעה להזיז?`); return true; } c = { ...c, newDate: u.new_date, newTime: u.new_time }; }
  if (action === 'cancel') { let t = addD(today, 1); while (dow(t) > 4) t = addD(t, 1); c = { ...c, taskDate: t, taskTime: '10:00' }; }
  const what = action === 'time' ? `לשנות את השעה ל־${c.newTime} (באותו יום)` : action === 'day' ? `לסמן את הפגישה "בוטל" ולפתוח תיאום חדש ב${heDay(c.newDate)} בשעה ${c.newTime}` : `לסמן את הפגישה "בוטל" ולפתוח משימה "לתאם מחדש" ל${heDay(c.taskDate)} בשעה 10:00 (סטטוס: לתאם מחדש)`;
  if (!u.notes) { await save({ ...c, step: 'notes' }); await say(`מצאתי: ${meetLine(m)}\n\nמה לרשום בתיאור? (למשל: הלקוח ביקש להזיז כי הוא בעבודה)\nאם אין מה להוסיף – ${G('כתוב', 'כתבי')} "בלי"`); return true; }
  const notes = u.notes;
  await save({ ...c, step: 'confirm', notes, what });
  await say(`רק לוודא:\n📌 ${meetLine(m)}\n✏️ ${what}\n📝 הערות: ${notes}\n\nלבצע? ${G('תענה', 'תעני')} רק במספר:\n1. כן\n2. לא`);
  return true;
}
