// Johnny helps a coordinator change ONE OF HIS OWN meetings (move time / move day / cancelled).
// Group: a coordinator asks to move/cancel -> Johnny offers help in private.
// Private: step-by-step dialog (numbers only), checks the meeting is really his, confirms, queues a Bambi job.
import { ilNow, parseDay } from './johnny.mjs';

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
  const cfg = docs['config/main'] || {}, { date: today } = ilNow();

  // 1) company group: offer help to the coordinator who asked to move / cancel
  if (chat.endsWith('@g.us')) {
    if (chat !== cfg.waGroup || !INTENT.test(text)) return true;
    const rep = repByChat(docs, sd.sender || '');
    if (!rep) return true;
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
  const save = async x => { await store.put(ck, { ...x, at: Date.now() }); };
  const say = t => send(chat, t);
  const n = (/^\s*(\d)\s*$/.exec(text) || [])[1];

  if (/^(בטל|ביטול|עזוב|תעזוב)$/.test(text.trim())) { await store.delete(ck); await say('ביטלתי, לא נעשה כלום. 👍'); return true; }

  if (!c && (parseTime(text) || /0\d[\d\s-]{7,}/.test(text))) c = { step: 'details' }; // details already in the first message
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
    const d = parseDay(text, today), nums = text.match(/\d{1,2}(?::\d{2})?/g) || [], t = parseTime(text) || (nums.length ? parseTime('בשעה ' + nums[nums.length - 1]) : null);
    if (!d || !t || d < today) { await say(`${G('תכתוב', 'תכתבי')} יום ושעה, למשל: יום שני 10:00`); return true; }
    await save({ ...c, step: 'notes', newDate: d, newTime: t });
    await say('מה לרשום בהערות? (למשל: ביקש להזיז ליום שני כי אבא שלו חולה)');
    return true;
  }
  if (c.step === 'notes') {
    const m = c.meeting, what = c.action === 'time' ? `לשנות את השעה ל־${c.newTime} (באותו יום)` : c.action === 'day' ? `לסמן את הפגישה "בוטל" ולפתוח תיאום חדש ב${heDay(c.newDate)} בשעה ${c.newTime}` : `לסמן את הפגישה "בוטל" ולפתוח משימה "לתאם מחדש" ל${heDay(c.taskDate)} בשעה 10:00 (סטטוס: לתאם מחדש)`;
    await save({ ...c, step: 'confirm', notes: text.slice(0, 400), what });
    await say(`רק לוודא:\n📌 ${meetLine(m)}\n✏️ ${what}\n📝 הערות: ${text.slice(0, 400)}\n\nלבצע? ${G('תענה', 'תעני')} רק במספר:\n1. כן\n2. לא`);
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
  if (j.status === 'done') {
    if (j.chat) await send(j.chat, `בוצע בבמבי ✅\n📌 ${line}\n✏️ ${j.what}\n\nבהצלחה! 💪`);
    for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n✅ ביצעתי בבמבי לבקשת ${j.repName}:\n📌 ${line}\n✏️ ${j.what}\n📝 הערות: ${j.notes || '-'}`);
  } else {
    if (j.chat) await send(j.chat, `לא הצלחתי לבצע את זה אוטומטית 🙏 העברתי לעידו והוא יטפל.\n📌 ${line}`);
    for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n⚠️ לא הצלחתי לבצע בבמבי בקשה של ${j.repName} – צריך לבצע ידנית:\n📌 ${line}\n✏️ ${j.what}\n📝 הערות: ${j.notes || '-'}\n(סיבה: ${String(j.error || '').slice(0, 120)})`);
  }
}
