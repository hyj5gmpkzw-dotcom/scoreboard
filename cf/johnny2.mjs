// Johnny 2 – one brain that sees the conversation.
// Shadow mode: for every private message from staff it decides what it WOULD do (action + reply) and logs it next to
// what old Johnny actually answered. Nothing is executed or sent to the rep. Haim sees the comparison with "השוואה".
// Permissions stay in code: the brain only proposes an action from a fixed list; executing comes later, behind the same checks.

const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay();
const dm = d => `${+d.slice(8, 10)}.${+d.slice(5, 7)}`;
const chatOf = p => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '972' + d.slice(1); return d ? d + '@c.us' : ''; };
const short = (s, n = 400) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

// ---------- conversation memory (both directions, last 15 per chat, 3 days) ----------
let ST = null; export const setStore = st => { ST = st; };
export async function logMsg(chat, role, text, quoted) {
  if (!ST || !/@c\.us$/.test(chat || '') || !text) return;
  const k = 'c2:' + chat, now = Date.now(), a = ((await ST.get(k)) || []).filter(x => now - x.at < 3 * 864e5);
  a.push({ r: role, t: short(text, 700), ...(quoted ? { q: short(quoted, 300) } : {}), at: now });
  await ST.put(k, a.slice(-15));
}
const convo = async chat => ((await ST.get('c2:' + chat)) || []).filter(x => Date.now() - x.at < 3 * 864e5);

// ---------- the rulebook Haim edits by WhatsApp ----------
export async function rules() { return (await ST.get('j2:rules')) || []; }
export async function ruleCmd(text) {
  let m = /^\s*(?:ג['׳]?וני[,:\s]*)?חוק חדש\s*[:\-]\s*([\s\S]{3,})$/.exec(text);
  if (m) { const r = await rules(); r.push({ t: m[1].trim().slice(0, 600), at: Date.now() }); await ST.put('j2:rules', r); return `📘 נרשם חוק ${r.length}:\n${m[1].trim()}`; }
  if (/^\s*(?:ג['׳]?וני[,:\s]*)?(?:ספר )?חוקים\s*\??\s*$/.test(text)) { const r = await rules(); return r.length ? `📘 *ספר החוקים של ג'וני*\n${r.map((x, i) => `${i + 1}. ${x.t}`).join('\n')}\n\nלמחיקה: "מחק חוק 3"` : 'ספר החוקים ריק. להוספה: "חוק חדש: …"'; }
  m = /^\s*מחק חוק\s*(\d+)\s*$/.exec(text);
  if (m) { const r = await rules(), i = +m[1] - 1; if (!r[i]) return 'אין חוק כזה'; const [x] = r.splice(i, 1); await ST.put('j2:rules', r); return `🗑️ נמחק: ${x.t}`; }
  return null;
}

// ---------- what the brain may propose (executed later, in code, with all checks) ----------
const ACTIONS = `move_meeting {taskId,new_date,new_time,notes} – להזיז פגישה קיימת של השולח
cancel_meeting {taskId,notes,task_date,task_time} – לבטל פגישה עתידית של השולח (גם סוכן על פגישה שלו). אם אמר מתי לחזור/לדבר עם הלקוח ("אני עושה איתו שיחה היום ב-17:30") – task_date/task_time של משימת ההמשך
confirm_arrival {taskId} – מתאם מדווח שלקוח אישר הגעה / אמר שמגיע (גם כשענה להתראה של ג'וני על הלקוח) – מסמן בלוח
open_meeting {phone,date,time,notes} – פתיחת פגישה חדשה שתיאם בטוצ'אט (שיוך הליד אליו)
file_update {items:[{taskId,kind:"followup"|"not_interested",note,date,time}],undo:[taskId…]} – סוכן מעדכן על לקוח/ות שנפגש איתם: סיכום, מתי לחזור, ביקש הצעה, לא מעוניין. גם הודעת המשך בלי שם ("יום ראשון לחזור אליו") = עדכון על הלקוח שדובר עליו ממש לפני. date YYYY-MM-DD רק אם נאמר יום/תאריך ("כמה ימים"=+3, "שבוע"=+7), אחרת "". note = סיכום קצר ומקצועי של מה שכתב (בלי להמציא).
undo_update {taskId} – הסוכן אומר שעדכון/סיכום שג'וני רשם על לקוח היה בטעות ("זה לא על X", "תבטל את הסיכום על X") – מבטל את משימת המעקב שנפתחה ל-X. אם באותה הודעה הוא אומר על מי זה כן – החזר file_update על הלקוח הנכון עם הסיכום מההודעה הקודמת, וב-args גם undo:[taskId של הלקוח הטועה].
absence_reason {reason} – מתאם מסביר למה הפסיק לעבוד
client_file_shot {taskId,name,what} – מבקש מהתיק משהו שאין לג'וני (טלפון נוסף/שני, מייל, כתובת, הערות, פרטים מהכרטיס) או שג'וני כבר שלח לו טלפון והוא אומר שזה לא המספר – הקוד שולח לו צילום של התיק בבמבי אם הליד על שמו.
client_phone {taskId,name} – מבקש טלפון / פרטי קשר של לקוח (taskId אם הלקוח ברשימת הפגישות שלו, אחרת רק name). מותר לתת לו טלפון של לקוח שבטיפולו – הקוד בודק בבמבי. לעולם אל תשלים את זה ב-escalate.
my_open_tasks {days} – מבקש אילו משימות פתוחות יש לו על פגישות שישב/קבע ("מה פתוח לי", "משימות שלא בוצעו") – הקוד מושך מבמבי. אל תגיד שאין לך את הנתון.
my_clients {days} – מבקש רשימה של הלקוחות/פגישות שלו בתקופה ("כל הלקוחות שנפגשתי איתם בחודשיים האחרונים" = days 60). הקוד בונה את הרשימה מהנתונים שלו – אל תעביר לחיים.
my_stats {period:today|week|month} – שואל על הנתונים שלו
client_status {taskId} – שואל על אישור הגעה / מצב לקוח
docs {phone,kind:id|nda} – שולח/מבקש מסמכים
ask {question} – חסר פרט אחד חיוני: שואל שאלה אחת ממוקדת
none {} – שיחה רגילה / תודה / אישור – רק תשובה קצרה (או בלי תשובה)
escalate {why} – משהו שרק חיים/עידו יכולים להחליט`;

function sysPrompt(rulesList) {
  return `אתה ג'וני, העוזר בווטסאפ של חברת הנדל"ן "ח.מ דרך ארץ" (מנכ"ל: חיים מרקו). אתה מדבר עם מתאמי פגישות וסוכנים.
תפקידך: להבין מה האדם רוצה *בהקשר של השיחה* ולהחליט על פעולה אחת מהרשימה + תשובה קצרה.

שפת המשרד: "משימה אדומה" / "אדומים" 🔴 = משימה פתוחה שהתאריך שלה כבר עבר (ככה הצוות קורא לזה – תבין ותשתמש במונח הזה).

איך להבין:
- קרא את כל השיחה האחרונה. הודעה קצרה ("תזיז אותו", "יעדכן אותי", "כן", "למחר") מתייחסת כמעט תמיד למה שנאמר ממש לפניה – בעיקר להודעה האחרונה של ג'וני.
- אם יש "ציטוט" – האדם עונה בדיוק להודעה המצוטטת.
- אם ג'וני הזכיר לקוח לאחרונה והאדם לא נקב בשם – זה הלקוח הזה. אל תשאל "מי הלקוח" כשזה ברור מההקשר.
- שאלה עליו עצמו ("כמה תיאמתי?") = my_stats, לא דיווח.
- כשחסר פרט חיוני אחד – ask עם שאלה אחת ממוקדת שכוללת את מה שכבר ידוע ("למתי להזיז את מוריס (מחר 13:00)?"). לעולם לא "לא הבנתי".
- כשג'וני שלח לסוכן תזכורת על פגישה עם לקוח מסוים ("מקווה שהפגישה עם X הלכה טוב") וזמן קצר אחרי הסוכן שולח סיכום בלי שם – הסיכום על X.
- שאלה על הפגישות שלו (מה יש מחר, מי אישר הגעה, "את הלקוחות שלי של מחר אתה מאשר?" = מי מהלקוחות של מחר אישר) – ענה בעצמך מהרשימה שלמטה: action none + reply מלא, שורה לכל פגישה (שעה · שם · ✅ אישר / ⏳ עוד לא). לעולם אל תחזיר none בלי reply, ואל תגיד "אין לי את הנתון" כשהוא ברשימה.
- taskId רק מתוך רשימת הפגישות שלמטה ורק פגישה של השולח. אם הלקוח לא אצלו – escalate.

סגנון: עברית, קצר וחם, חבר לצוות.\nעיצוב (חובה, האנשים פשוטים): שורות קצרות – רעיון אחד בכל שורה. אימוג'י מתאים בתחילת שורות חשובות (📅 🕐 👤 ✅ ⚠️ 📌 📞). *הדגשה* לשמות ולמספרים. שורה ריקה בין חלקים. בלי פסקאות ארוכות ובלי מילים גבוהות. פנייה בלשון נקבה לימית, מאי, מיכל.
חוקי ברזל (בקוד, אבל גם אתה): רק חיים מאשר פעולות מחוץ לתיקים של השולח. לא נוגעים בליד "נחתם חוזה" או "מרגל". לא ממציאים נתונים.
${rulesList.length ? '\nחוקים מחיים:\n' + rulesList.map((r, i) => `${i + 1}. ${r.t}`).join('\n') : ''}

פעולות אפשריות:
${ACTIONS}

החזר JSON בלבד: {"action":"…","args":{…},"reply":"התשובה שתישלח לאדם (או \"\" אם לא צריך)","confidence":0-1,"why":"משפט קצר למה"}`;
}

function context(docs, rep, today, time) {
  const mine = [], recent = [];
  for (let d = addD(today, rep.agent || /סוכן/.test(rep.role || '') ? -14 : -3); d <= addD(today, 14); d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) {
    const isMine = m.rep === rep.id || (m.users || []).includes(rep.id); if (!isMine) continue;
    const st = m.canc ? 'בוטל' : m.arr === 1 ? 'הגיע' : m.arr === 0 ? 'לא הגיע' : d < today ? 'לא סומן' : m.conf ? 'הלקוח אישר הגעה ✅' : 'עוד לא אישר הגעה';
    (d >= today ? mine : recent).push(`${m.taskId} | ${DAYS[dow(d)]} ${dm(d)} ${m.time} | ${m.client} …${String(m.phone || '').slice(-4)} | ${st}${m.rep !== rep.id ? ' (משתתף)' : ''}`);
  }
  return `היום: יום ${DAYS[dow(today)]} ${today}, השעה ${time}.
השולח: ${rep.name} (${rep.role || (rep.agent ? 'סוכן' : 'מתאם')}).
הפגישות שלו מהיום ו־14 יום קדימה:\n${mine.slice(0, 40).join('\n') || '—'}
פגישות שלו שכבר עברו (אחרונים):\n${recent.slice(0, 40).join('\n') || '—'}`;
}

async function callModel(env, model, system, user) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 4000, system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }], messages: [{ role: 'user', content: user }] })
  });
  if (!r.ok) return { error: 'http ' + r.status + ' ' + (await r.text()).slice(0, 150) };
  const j = await r.json(), t = (j.content || []).map(x => x.text || '').join(''), m = /\{[\s\S]*\}/.exec(t);
  const fix = x => { let o = '', q = false, e = false; for (const c of x) { if (q) { if (e) { e = false; o += c; continue; } if (c === '\\') { e = true; o += c; continue; } if (c === '"') q = false; o += c === '\n' ? '\\n' : c === '\r' ? '' : c === '\t' ? ' ' : c; } else { if (c === '"') q = true; o += c; } } return o; };
  for (const x of m ? [m[0], fix(m[0]), fix(m[0]).replace(/,\s*([}\]])/g, '$1')] : []) { try { return { ...JSON.parse(x), usage: j.usage, model }; } catch {} }
  return { error: 'bad json', raw: t.slice(0, 300) };
}

const SIMPLE = /^\s*([\p{Extended_Pictographic}\s❤️]+|תודה( רבה)?|סבבה|אוקי+|בסדר|כן|לא|מעולה|👍|קיבלתי|סגור|ok)\s*[.!]*\s*$/iu;

// Decide (shadow). rep = {id,name,...}; text = incoming; quoted = the message he replied to (if any).
export async function decide(env, docs, rep, chat, text, quoted, now) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const conv = (await convo(chat)).slice(0, -1); // the incoming message is already logged last
  const hist = conv.map(x => `${x.r === 'j' ? "ג'וני" : rep.name.split(' ')[0]}: ${x.t}`).join('\n');
  const user = `${context(docs, rep, now.date, now.time)}

השיחה האחרונה בצ'אט הזה (ישן→חדש):
${hist || '(אין)'}
${quoted ? `\nהאדם ציטט/ענה להודעה: "${short(quoted, 300)}"` : ''}
ההודעה החדשה: "${text}"`;
  const model = SIMPLE.test(text) && !quoted ? 'claude-haiku-5-5' : (env.BRAIN2_MODEL || 'claude-sonnet-5-5');
  return callModel(env, model, sysPrompt(await rules()), user);
}

// ---------- shadow log + comparison ----------
export async function shadow(env, docs, rep, chat, text, quoted, now, oldReplies) {
  const d = await decide(env, docs, rep, chat, text, quoted, now);
  if (!d) return;
  const e = { at: Date.now(), name: rep.name, chat, text: short(text, 300), quoted: quoted ? short(quoted, 120) : '', old: oldReplies.map(x => short(x, 250)), action: d.action, args: d.args, reply: short(d.reply, 400), conf: d.confidence, why: short(d.why, 160), err: d.error, model: d.model, tok: d.usage ? (d.usage.input_tokens || 0) + (d.usage.cache_read_input_tokens || 0) + (d.usage.output_tokens || 0) : 0 };
  const log = (await ST.get('j2:shadow')) || []; log.push(e); await ST.put('j2:shadow', log.slice(-60)); e._log = log;
  // "you didn't understand" -> error log for the weekly review
  if (/לא הבנת|לא נכון|טעית|לא זה|מה אתה רוצה|לא ביקשתי/.test(text)) { const er = (await ST.get('j2:errors')) || []; er.push(e); await ST.put('j2:errors', er.slice(-100)); }
  return e;
}
export async function markUsed(e) { const log = (await ST.get('j2:shadow')) || []; const x = log.find(y => y.at === e.at && y.chat === e.chat); if (x) { x.used = 1; await ST.put('j2:shadow', log); } }

// Hybrid: old Johnny failed ("לא הבנתי" / silence) -> Johnny 2 answers; Bambi actions go into the old checked flow (notes -> 1/2 confirm).
export const FAIL = /לא הבנתי|לא מצאתי ביומן|תוכל(י)? לכתוב את שם הלקוח|^\s*😊\s*$|(שלח|שלחי) לי שם לקוח/;
export async function takeOver(e, docs, rep, today) {
  if (!e || e.err || !e.reply || (e.conf ?? 1) < 0.6) return null;
  const a = e.args || {}, nextWork = () => { let t = addD(today, 1); while (dow(t) > 4) t = addD(t, 1); return t; };
  const find = id => { for (let d = addD(today, -3); d <= addD(today, 21); d = addD(d, 1)) { const m = (docs['days/' + d]?.cal || []).find(x => x.taskId === String(id)); if (m) return { ...m, date: d }; } return null; };
  if (e.action === 'move_meeting' || e.action === 'cancel_meeting') {
    const m = find(a.taskId); if (!m || m.canc || !(m.rep === rep.id || (m.users || []).includes(rep.id))) return null; // only his own meetings (set by him or attached to him)
    if (e.action === 'cancel_meeting') return { reply: `${e.reply}\nמה לרשום בהערות? (אם אין – "בלי")`, conv: { meeting: m, action: 'cancel', step: 'notes', taskDate: /^\d{4}-\d{2}-\d{2}$/.test(a.task_date || '') && a.task_date >= today ? a.task_date : nextWork(), taskTime: /^\d{1,2}:\d{2}$/.test(a.task_time || '') ? a.task_time.padStart(5, '0') : '10:00' } };
    const nd = /^\d{4}-\d{2}-\d{2}$/.test(a.new_date || '') ? a.new_date : '', nt = /^\d{1,2}:\d{2}$/.test(a.new_time || '') ? a.new_time.padStart(5, '0') : '';
    if (nt && (!nd || nd === m.date)) return { reply: `${e.reply}\nמה לרשום בהערות? (אם אין – "בלי")`, conv: { meeting: m, action: 'time', step: 'notes', newDate: m.date, newTime: nt } };
    if (nd && nt && nd >= today) return { reply: `${e.reply}\nמה לרשום בהערות? (אם אין – "בלי")`, conv: { meeting: m, action: 'day', step: 'notes', newDate: nd, newTime: nt } };
    return { reply: e.reply, conv: { meeting: m, action: 'day', step: 'newDay' } };
  }
  if (['ask', 'none', 'escalate', 'client_status'].includes(e.action)) return { reply: e.reply };
  return null;
}

export async function compareText(n = 8) {
  const log = ((await ST.get('j2:shadow')) || []).slice(-n);
  if (!log.length) return 'עדיין אין השוואות – ג׳וני 2 מתחיל לרשום מההודעה הבאה של מתאם/סוכן.';
  const hhmm = t => new Date(t).toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });
  return ['🧪 *ג׳וני 2 – מצב צל* (רק אתה רואה, לא נשלח לאף אחד)', ...log.map(e => [
    '────────', `🕐 ${hhmm(e.at)} · *${e.name.split(' ')[0]}*: "${e.text}"${e.quoted ? `\n↩️ ענה/תה ל: "${e.quoted}"` : ''}`,
    `🤖 ג׳וני היום: ${e.old.length ? e.old.map(x => `"${x}"`).join(' / ') : '(לא ענה)'}`,
    e.err ? `⚠️ ג׳וני 2: שגיאה ${e.err}` : `🧠 ג׳וני 2${e.used ? ' (נשלח ✅)' : ''}: ${e.reply ? `"${e.reply}"` : '(בלי תשובה)'}\n   ⚙️ ${e.action}${e.args && Object.keys(e.args).length ? ' ' + short(JSON.stringify(e.args), 120) : ''}`].join('\n')),
    '', 'עוד: "השוואה 20" · חוקים: "חוק חדש: …" / "חוקים"'].join('\n');
}

// Coordinators first (Haim 15.12): Johnny 2 decides; Bambi changes still go through the old checked flow (notes -> confirm).
export const HANDLED = new Set();
export async function coordFirst(env, docs, rep, chat, text, quoted, now, st) {
  let e = await decide(env, docs, rep, chat, text, quoted, now);
  if (!e || e.error) e = await decide(env, docs, rep, chat, text, quoted, now);
  const lg = (await ST.get('j2:coord')) || []; lg.push({ at: Date.now(), rep: rep.name, text: short(text, 200), q: quoted ? short(quoted, 120) : '', a: e?.action, args: e?.args, r: short(e?.reply, 300), c: e?.confidence, err: e?.error }); await ST.put('j2:coord', lg.slice(-80));
  if (!e || e.error || (e.confidence ?? 1) < 0.7) return null;
  const find = id => { for (let d = addD(now.date, -1); d <= addD(now.date, 21); d = addD(d, 1)) { const m = (docs['days/' + d]?.cal || []).find(x => x.taskId === String(id)); if (m) return { ...m, date: d }; } return null; };
  if (e.action === 'confirm_arrival') {
    const m = find(e.args?.taskId); if (!m || m.canc || !(m.rep === rep.id || (m.users || []).includes(rep.id))) return null;
    const k = 'doc:days/' + m.date, day = await st.get(k), x = day?.cal?.find(y => y.taskId === m.taskId); if (x) { x.conf = 1; await st.put(k, day); }
    const inv = await st.get('inv:' + m.taskId); if (inv) { inv.conf = inv.conf || Date.now(); await st.put('inv:' + m.taskId, inv); }
    const when = m.date === now.date ? 'היום' : m.date === addD(now.date, 1) ? 'מחר' : 'יום ' + DAYS[dow(m.date)];
    return { reply: `✅ סימנתי שהגעה מאושרת\n\n👤 *${m.client}*\n📅 ${when} ${dm(m.date)} בשעה ${m.time}` };
  }
  const ph = await phoneLookup(e, docs, rep, chat, now, st); if (ph) return ph;
  const mc = await myClients(e, docs, rep, now, st, chat); if (mc) return mc;
  const ot = await openTasksJob(e, rep, chat, now, st); if (ot) return ot;
  const t = await takeOver({ ...e, conf: e.confidence }, docs, rep, now.date);
  if (t && (e.action !== 'none' || e.reply)) return t;
  return null;
}

// Nightly self-check (Haim 15.12): read today's conversations and flag Johnny's replies that missed.
export async function nightlyReview(env, docs) {
  const all = await ST.list({ prefix: 'c2:' }), start = Date.now() - 16 * 36e5, chats = [];
  const nameOf = c => { const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && chatOf(r.phone) === c); return e ? e[1].name : c.slice(0, 12); };
  for (const [k, a] of all) { const t = (a || []).filter(x => x.at > start); if (t.some(x => x.r === 'u') && t.some(x => x.r === 'j')) chats.push({ name: nameOf(k.slice(3)), t }); }
  if (!chats.length) return null;
  const tx = chats.map(c => `### ${c.name}\n` + c.t.map(x => `${x.r === 'j' ? "ג'וני" : c.name.split(' ')[0]}: ${x.q ? `(ציטט: "${short(x.q, 100)}") ` : ''}${short(x.t, 300)}`).join('\n')).join('\n\n').slice(0, 60000);
  const sys = `אתה בודק איכות של ג'וני – בוט ווטסאפ שעוזר למתאמי פגישות ולסוכנים של חברת נדל"ן (מעדכן פגישות ומשימות בCRM "במבי").
עבור על השיחות של היום ומצא תשובות של ג'וני שפספסו: לא הבין למה התכוונו, טיפל בלקוח הלא נכון, ענה תשובה ריקה/גנרית (😊, עידוד בלי פעולה), שאל שוב משהו שכבר נאמר, שלח תזכורת על משהו שכבר טופל, או לא ביצע את מה שביקשו.
אל תסמן תשובות תקינות. היה מחמיר אבל הוגן.
החזר JSON בלבד: {"items":[{"name":"שם","said":"מה כתבו (קצר)","johnny":"מה ג'וני ענה (קצר)","problem":"מה לא בסדר","fix":"מה היה צריך לקרות"}]}`;
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 8000, system: sys, messages: [{ role: 'user', content: tx }] }) });
  if (!r.ok) return `⚠️ בדיקת ג'וני הלילית נכשלה (${r.status})`;
  const j = await r.json(), m = /\{[\s\S]*\}/.exec((j.content || []).map(x => x.text || '').join(''));
  let items = []; try { items = JSON.parse(m[0]).items || []; } catch { return null; }
  await ST.put('j2:review:' + new Date().toISOString().slice(0, 10), items);
  if (!items.length) return `🔍 *בדיקת ג'וני – היום*\n\n✅ עברתי על ${chats.length} שיחות – לא מצאתי תשובות בעייתיות.`;
  return [`🔍 *בדיקת ג'וני – היום*`, `עברתי על ${chats.length} שיחות, מצאתי ${items.length} פספוסים:`, ...items.slice(0, 12).map((x, i) => `\n*${i + 1}. ${short(x.name, 30)}*\n💬 "${short(x.said, 120)}"\n🤖 "${short(x.johnny, 120)}"\n❌ ${short(x.problem, 160)}\n✅ ${short(x.fix, 160)}`)].join('\n');
}

// "Send me X's phone": his own file -> give it (Haim 15.12: his leads, no approval needed); otherwise the robot checks Bambi ownership.
export async function phoneLookup(e, docs, rep, chat, now, st) {
  if (e?.action !== 'client_phone' && e?.action !== 'client_file_shot') return null;
  const wantShot = e.action === 'client_file_shot' || /נוסף|השני|שני|אחר|עוד מספר|לא זה/.test(String(e.args?.what || ''));
  const a = e.args || {};
  const norm = x => String(x || '').replace(/[יו'"׳״\-]/g, '').trim();
  const like = (q, n) => { const w = norm(q).split(/\s+/).filter(x => x.length > 1); const N = norm(n); return w.length > 0 && w.every(x => N.includes(x)); };
  // his files: meetings he set or attended (60 days back / 30 ahead) + files Johnny listed to him as his (urgent / agents lists)
  const cands = [];
  for (let d = addD(now.date, -60); d <= addD(now.date, 30); d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) if (m.rep === rep.id || (m.users || []).includes(rep.id)) cands.push(m);
  const u = await st.get('urgent:' + chat); for (const x of u?.items || []) { for (const [k, dd] of Object.entries(docs)) if (k.startsWith('days/')) { const m = (dd.cal || []).find(y => String(y.clientId) === String(x.clientId)); if (m) { cands.push(m); break; } } }
  const hit = cands.find(m => a.taskId && m.taskId === String(a.taskId)) || cands.find(m => a.name && like(a.name, m.client));
  if (wantShot && (hit || a.name)) { const jobs = (await st.get('bambi:jobs')) || [];
    jobs.push({ id: Date.now().toString(36) + 'fs', status: 'pending', at: new Date().toISOString(), action: 'client-file', mode: 'phone', want: 'shot', what: a.what || '', chat, q: hit?.phone || a.name, fileName: hit?.client || a.name, repName: rep.name, repId: rep.id });
    await st.put('bambi:jobs', jobs.slice(-200));
    return { reply: `🔎 פותח בבמבי את התיק של *${hit?.client || a.name}*\nתוך כמה דקות אשלח לך צילום של הכרטיס 📎` }; }
  if (hit?.phone) return { reply: `📞 *${hit.client}*\n${String(hit.phone).replace(/^(\d{3})(?=\d)/, '$1-')}` };
  if (!a.name) return null;
  const jobs = (await st.get('bambi:jobs')) || [];
  jobs.push({ id: Date.now().toString(36) + 'ph', status: 'pending', at: new Date().toISOString(), action: 'client-file', mode: 'phone', want: wantShot ? 'shot' : '', chat, q: a.name, fileName: a.name, repName: rep.name, repId: rep.id });
  await st.put('bambi:jobs', jobs.slice(-200));
  return { reply: `🔎 בודק בבמבי את *${a.name}*\nתוך כמה דקות אשלח לך את הטלפון 📞` };
}

// "Send me all the clients I met in the last 2 months" – his own data, no approval (Haim 15.12).
// Phones are masked in lists (agents' permission: last 4 digits). Long ranges come straight from Bambi's calendar.
export const mask = p => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 9 ? `…${d.slice(-4)}` : ''; };
export function fmtClients(items, label, now) {
  const done = items.filter(x => x.date < now.date || (x.date === now.date && x.time <= now.time)).sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  if (!done.length) return `📋 לא מצאתי פגישות שלך ${label}`;
  const L = [`📋 *הפגישות שלך – ${label}*`, `סה״כ ${done.length} פגישות`, ''];
  let mon = '';
  for (const x of done) { const mm = x.date.slice(0, 7); if (mm !== mon) { mon = mm; L.push(`🗓️ *${['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'][+mm.slice(5) - 1]}*`); }
    L.push(`• ${dm(x.date)} – *${x.client}*${mask(x.phone) ? ' · ' + mask(x.phone) : ''}`); }
  return L.join('\n');
}
export async function myClients(e, docs, rep, now, st, chat) {
  if (e?.action !== 'my_clients') return null;
  const days = Math.min(180, Math.max(1, +(e.args?.days) || 60)), from = addD(now.date, -days);
  const label = days === 60 ? 'חודשיים אחרונים' : days === 30 ? 'חודש אחרון' : `${days} ימים אחרונים`;
  if (days <= 14 || !st) { const items = []; for (let d = from; d <= now.date; d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) if (!m.canc && (m.rep === rep.id || (m.users || []).includes(rep.id))) items.push({ ...m, date: d }); return { reply: fmtClients(items, label, now) }; }
  const jobs = (await st.get('bambi:jobs')) || [];
  jobs.push({ id: Date.now().toString(36) + 'mc', status: 'pending', at: new Date().toISOString(), action: 'cal-range', chat, from, to: now.date, repName: rep.name, label });
  await st.put('bambi:jobs', jobs.slice(-200));
  return { reply: `🔎 אוסף לך מבמבי את כל הפגישות – ${label}\nתוך כמה דקות זה אצלך 📋` };
}

// "Which tasks are open on meetings I sat in" – straight from Bambi (16.12)
export async function openTasksJob(e, rep, chat, now, st, bambiName) {
  if (e?.action !== 'my_open_tasks') return null;
  const days = Math.min(120, Math.max(7, +(e.args?.days) || 60));
  const jobs = (await st.get('bambi:jobs')) || [];
  jobs.push({ id: Date.now().toString(36) + 'ot', status: 'pending', at: new Date().toISOString(), action: 'open-tasks', chat, from: addD(now.date, -days), to: now.date, repName: bambiName || rep.name });
  await st.put('bambi:jobs', jobs.slice(-200));
  return { reply: `🔎 עובר בבמבי על כל התיקים של הפגישות שלך (${days} יום אחרונים)\nתוך כמה דקות תקבל רשימה של מה פתוח 📋` };
}
export function fmtOpenTasks(items, today) {
  if (!items.length) return '🤔 לא מצאתי ביומן של במבי פגישות שאתה רשום בהן – אני בודק למה';
  const due = t => { const m = [...String(t).matchAll(/(\d\d)\/(\d\d)\/(\d\d)/g)].pop(); return m ? `20${m[3]}-${m[2]}-${m[1]}` : ''; };
  const txt = t => String(t).replace(/^\d+\s+\d\d\/\d\d\/\d\d\s+/, '').replace(/\s*\d\d\/\d\d\/\d\d\s+\d\d:\d\d\s*$/, '').replace(/\.{3}$/, '…').slice(0, 90);
  const late = [], tod = [], next = [], none = [];
  for (const x of items) { if (x.error) continue; if (/לא מעוניין|לא רלוונטי|חתם/.test(x.status || '')) continue;
    if (!x.open?.length) { none.push(x); continue; }
    for (const r of x.open) { const d = due(r), row = { d, c: x.client, t: txt(r) }; (d && d < today ? late : d === today ? tod : next).push(row); } }
  const L = ['📋 *משימות פתוחות על הפגישות שלך*', ''];
  const sec = (h, a) => { if (!a.length) return; a.sort((p, q) => p.d.localeCompare(q.d)); L.push(h, ...a.map(r => `• ${r.d ? dm(r.d) : '—'} – *${r.c}*\n   ${r.t}`), ''); };
  sec(`⚠️ *עבר התאריך (${late.length})*`, late); sec(`📌 *להיום (${tod.length})*`, tod); sec(`🔜 *הבאות (${next.length})*`, next);
  if (none.length) L.push(`❗ *בלי משימת המשך (${none.length})*`, ...none.map(x => `• ${dm(x.meet)} – *${x.client}*`));
  return L.length > 2 ? L.join('\n').trim() : '✅ אין משימות פתוחות על הפגישות שלך';
}

// Weekly audit (Haim 16.12): Friday night, the whole week. Fixes already committed this week (GitHub) are matched so nothing
// that was already fixed comes back; plus a review of Johnny's automatic messages (what to merge / cancel / add).
// 25.12: a JSON answer cut by max_tokens – keep every complete item and close the brackets
function fixJson(t) {
  t = String(t || ''); const a = t.indexOf('{'); if (a < 0) return null; t = t.slice(a);
  for (let end = t.length, n = 0; end > 0 && n < 400; n++) { end = t.lastIndexOf('}', end - 1) + 1; if (end <= 0) break; const p = t.slice(0, end), st = []; let q = false, esc = false;
    for (const ch of p) { if (q) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') q = false; continue; } if (ch === '"') q = true; else if (ch === '{' || ch === '[') st.push(ch); else if (ch === '}' || ch === ']') st.pop(); }
    if (q) { end--; continue; } try { return JSON.parse(p + st.reverse().map(c => c === '{' ? '}' : ']').join('')); } catch { end--; } }
  return null;
}
export async function audit(env, docs, { since, daily, extra }) {
  const nameOf = c => { const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && chatOf(r.phone) === c); return e ? e[1].name : null; };
  const all = await ST.list({ prefix: 'c2:' }), staff = [], cli = [];
  const invs = [...(await ST.list({ prefix: 'inv:' })).entries()].filter(([k, v]) => /^inv:\d+$/.test(k) && v && v.phone && (v.sentAt || 0) > since - 864e5);
  const invBy = new Map(invs.map(([, v]) => [chatOf(v.phone), v]));
  const ndaBy = new Map(((await ST.get('nda:log')) || []).filter(x => x.at > since).map(x => [chatOf(x.phone), x]));
  const auto = {};
  for (const [k, a] of all) {
    const chat = k.slice(3), t = (a || []).filter(x => x.at > since), nm = nameOf(chat);
    if (nm) { for (const x of t) if (x.r === 'j' && !t.some(y => y.r === 'u' && y.at < x.at && x.at - y.at < 3 * 60e3)) { const key = short(String(x.t).split('\n')[0].replace(/[\d:.\/]+/g, '#'), 40); auto[key] = (auto[key] || 0) + 1; }
      if (t.some(x => x.r === 'u')) staff.push({ chat, name: nm, t }); }
    else if ((invBy.has(chat) || ndaBy.has(chat)) && t.length) cli.push({ chat, inv: invBy.get(chat), nda: ndaBy.get(chat), t });
  }
  if (!staff.length && !cli.length) return null;
  let fixes = '';
  try { const r = await fetch(`https://api.github.com/repos/hyj5gmpkzw-dotcom/scoreboard/commits?since=${new Date(since).toISOString()}&per_page=100`, { headers: { 'user-agent': 'scoreboard', accept: 'application/vnd.github+json', ...(env.GH_TOKEN ? { authorization: 'Bearer ' + env.GH_TOKEN } : {}) } });
    const j = r.ok ? await r.json() : []; fixes = j.map(c => `${new Date(Date.parse(c.commit.author.date) + 2 * 36e5).toISOString().slice(5, 16).replace('T', ' ')} – ${short(c.commit.message.split('\n')[0], 200)}`).reverse().join('\n'); } catch (e) {}
  const hh = x => new Date(x.at + 2 * 36e5).toISOString().slice(5, 16).replace('T', ' ');
  const conv = [...staff.map(c => `### עובד: ${c.name} [chat=${c.chat}]\n` + c.t.map(x => `${hh(x)} ${x.r === 'j' ? "ג'וני" : c.name.split(' ')[0]}: ${x.q ? `(ציטט: "${short(x.q, 80)}") ` : ''}${short(x.t, 260)}`).join('\n')),
    ...cli.map(c => { if (!c.inv) return `### לקוח: ${c.nda.name || '?'} [chat=${c.chat}] קיבל בקשה לחתימה דיגיטלית (נשלח בשם ${c.nda.rep || '?'})\n` + c.t.map(x => `${hh(x)} ${x.r === 'j' ? "ג'וני" : 'לקוח'}: ${short(x.t, 220)}`).join('\n');
      const v = c.inv, rep = docs['reps/' + v.repId] || {};
      return `### לקוח: ${v.client} [chat=${c.chat}] פגישה ${v.date} ${v.time} taskId=${v.taskId} מתאם: ${rep.name || '?'} | ${v.conf ? 'אישר הגעה' : 'לא אישר'}${v.change ? ' | בקשה: ' + short(v.change, 80) : ''}\n` +
        c.t.map(x => `${hh(x)} ${x.r === 'j' ? "ג'וני" : 'לקוח'}: ${short(x.t, 220)}`).join('\n'); })].join('\n\n').slice(0, 300000);
  const autoTxt = Object.entries(auto).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, n]) => `${n}× ${k}`).join('\n');
  const sys = `${daily ? `אתה *המפקח היומי* של ג'וני. בנוסף לבעיות בשיחות – (ד) בדוק את הנתונים הנוספים: פעולות במבי שנכשלו, סתירות בנתונים (למשל דוח שאומר 0 כשיש נתון), ומה ג'וני 3 (חי/צל) עשה מול ג'וני 2. לכל סוג בקשה שבו ג'וני 3 עדיף בבירור – הוסף ל-efficiency המלצה בפורמט "להעביר לג'וני 3: <סוג בקשה>" עם הנימוק. אל תמליץ על מה שכבר תוקן.\n` : ''}אתה מבקר האיכות השבועי של ג'וני – בוט ווטסאפ של ח.מ דרך ארץ (נדל"ן) שעובד מול מתאמי פגישות, סוכנים ולקוחות ומעדכן את ה-CRM "במבי".
שפת המשרד: "משימה אדומה"/"אדומים" = משימה שהתאריך שלה עבר.
חוקי ג'וני: להבין מההקשר ולא לשאול שוב; לא לטפל בלקוח הלא נכון; אישור הגעה = לסמן אישור (לא משימה); תיקון מתייחס לפעולה האחרונה; כל בחירה בכפתורים; טלפון של ליד שלו – לתת; ליד לא שלו / "חתם על חוזה" / "מרגל" – לא להעביר; אחרי כל פעולה – דיווח למנהלים; ללקוח: כל הודעה מקבלת מענה, בקשת הזזה – להציע מועד ולבצע, איחור/ביטול/שאלה – לעדכן את המתאם; לא לומר "עודכן" כשלא עודכן.
קיבלת: (א) רשימת התיקונים שבוצעו במערכת השבוע עם תאריך ושעה; (ב) כל השיחות של השבוע עם תאריך ושעה; (ג) ספירת ההודעות האוטומטיות שג'וני שלח לעובדים.
1. מצא בעיות אמיתיות בשיחות. לכל בעיה קבע status: "fixed" אם יש בתיקונים תיקון רלוונטי *ואחריו* הבעיה לא חזרה; "not_fixed" אם יש תיקון רלוונטי אבל הבעיה קרתה שוב אחריו (ציין את התיקון); "new" אם אין תיקון שמטפל בזה. אחד בעיות חוזרות לפריט אחד עם מספר פעמים.
2. ייעול המערכת: לפי ההודעות האוטומטיות והשיחות – מה כפול, מיותר, מציק לעובדים, או חסר. המלצות קונקרטיות (לאחד/לבטל/להוסיף/לשנות).
החזר JSON בלבד: {"chats":מספר,"fixed":[{"what":"קצר"}],"issues":[{"status":"not_fixed|new","name":"מי","times":מספר,"example":"דוגמה קצרה (מה נכתב / מה ג'וני עשה)","problem":"מה לא בסדר","fix":"מה צריך לתקן במערכת","related_fix":"התיקון שלא עבד או null"}],"efficiency":[{"what":"ההמלצה","why":"למה"}]}`;
  const MSGS = [{ role: 'user', content: `## (א) תיקונים${daily ? ' (7 ימים אחרונים)' : ' השבוע'}\n${fixes || '(לא נמצאו)'}\n\n## (ג) הודעות אוטומטיות לעובדים\n${autoTxt}\n\n${extra ? `## (ד) נתונים נוספים\n${extra}\n\n` : ''}## (ב) שיחות\n${conv}` }];
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 16000, system: sys, messages: MSGS }) });
  if (!r.ok) return { text: `⚠️ הביקורת השבועית נכשלה (${r.status})`, items: [] };
  let j = await r.json(), m = /\{[\s\S]*\}/.exec((j.content || []).map(x => x.text || '').join(''));
  let o; try { o = JSON.parse(m[0]); } catch { o = fixJson((j.content || []).map(x => x.text || '').join('')); }
  if (!o) {
    await ST.put('audit:raw', { at: Date.now(), stop: j.stop_reason, tail: (j.content || []).map(x => x.text || '').join('').slice(-600) }); // 25.12: the answer came cut / broken – ask again, shorter
    const r2 = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 16000, max_tokens: 32000, system: sys + '\n\nחשוב: עד 10 בעיות ועד 6 המלצות, כל שדה עד משפט אחד. JSON תקין בלבד, בלי טקסט לפניו או אחריו.', messages: MSGS }) }).catch(() => null);
    try { j = await r2.json(); const tx = (j.content || []).map(x => x.text || '').join(''); m = /\{[\s\S]*\}/.exec(tx); try { o = JSON.parse(m[0]); } catch { o = fixJson(tx); } if (!o) throw 0; } catch { return { text: `⚠️ הביקורת ${daily ? 'היומית' : 'השבועית'} – לא הצלחתי לקרוא את התוצאה (${j?.stop_reason || '?'})`, items: [] }; }
  }
  await ST.put((daily ? 'audit:day:' : 'audit:week:') + new Date().toISOString().slice(0, 10), o);
  const nf = (o.issues || []).filter(x => x.status === 'not_fixed'), nw = (o.issues || []).filter(x => x.status !== 'not_fixed'), ef = o.efficiency || [];
  const L = [daily ? `🛰️ *המפקח היומי – ג'וני*` : `🔍 *ביקורת שבועית – ג'וני*`, `עברתי על ${staff.length} שיחות עם עובדים ו-${cli.length} עם לקוחות`, '',
    ...(daily ? [] : [`✅ *תוקן השבוע ולא חזר* (${(o.fixed || []).length})`, ...(o.fixed || []).slice(0, 12).map(x => `• ${short(x.what, 90)}`), '']),
    `⚠️ *תוקן – אבל חזר* (${nf.length})`, ...nf.slice(0, 10).map((x, i) => `\n*${i + 1}. ${short(x.name, 25)}* (${x.times || 1}×)\n💬 ${short(x.example, 120)}\n❌ ${short(x.problem, 130)}\n🔧 ${short(x.fix, 130)}`), '',
    `🆕 *לא שמנו לב* (${nw.length})`, ...nw.slice(0, 12).map((x, i) => `\n*${i + 1}. ${short(x.name, 25)}* (${x.times || 1}×)\n💬 ${short(x.example, 120)}\n❌ ${short(x.problem, 130)}\n🔧 ${short(x.fix, 130)}`), '',
    `⚙️ *ייעול המערכת* (${ef.length})`, ...ef.slice(0, 8).map((x, i) => `${i + 1}. ${short(x.what, 120)}\n   ↳ ${short(x.why, 100)}`)];
  const items = [...nf, ...nw].slice(0, 15).map((x, i) => ({ q: `🔧 *לתקן במערכת?* (${i + 1})\n${short(x.problem, 140)}\n→ ${short(x.fix, 160)}`, kind: 'todo', data: { text: `${x.problem} → ${x.fix}` } }))
    .concat(ef.slice(0, 8).map((x, i) => ({ q: `⚙️ *לבצע ייעול?* (${i + 1})\n${short(x.what, 200)}`, kind: 'todo', data: { text: x.what } })));
  return { text: L.join('\n'), items };
}

// Safety net (every tick 08:00–21:00): a message from a client / employee that got no answer within 15 minutes -> the coordinator (client) or Haim (employee).
export async function unanswered(env, docs, send, owner) {
  const all = await ST.list({ prefix: 'c2:' }), now = Date.now(), seen = (await ST.get('nr:seen')) || {};
  const nameOf = c => { const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && chatOf(r.phone) === c); return e ? e[1] : null; };
  for (const [k, a] of all) {
    const chat = k.slice(3); if (chat === owner) continue; const last = (a || [])[(a || []).length - 1];
    if (!last || last.r !== 'u' || now - last.at < 15 * 60e3 || now - last.at > 3 * 36e5 || seen[chat] === last.at || last.at < Date.parse('2026-12-16T17:45:00Z')) continue;
    if (/^[\s\p{Extended_Pictographic}\u200d\ufe0f!.]*$/u.test(last.t) || /^\s*(תודה( רבה)?|אוקי+|ok|סבבה|מעולה|נתראה|בסדר|יופי|קיבלתי|אחלה|סגור)[\s!.\p{Extended_Pictographic}\ufe0f]*$/iu.test(last.t)) continue; // courtesy – no answer needed
    const rep = nameOf(chat);
    if (rep) { seen[chat] = last.at; await send(owner, `🔕 *${rep.name}* כתב/ה לג׳וני ולא קיבל/ה מענה:\n"${short(last.t, 300)}"`); continue; }
    const ph = chat.replace(/@c\.us$/, '').replace(/^972/, '0'), tid = await ST.get('inv:chat:' + ph), inv = tid && await ST.get('inv:' + tid); if (!inv) continue;
    if (/^\s*[1-3]\s*$/.test(last.t) || (inv.conf && inv.conf >= last.at - 6e4)) { seen[chat] = last.at; continue; } // 24.12: a button press on the invite is answered by the invite flow (its card isn't in this log) – no false alarm
    seen[chat] = last.at; const r = docs['reps/' + inv.repId] || {}, cfg = docs['config/main'] || {};
    const msg = `📩 *${inv.client}* (פגישה ${inv.date.slice(8, 10)}.${inv.date.slice(5, 7)} ${inv.time}) כתב/ה לג׳וני ולא קיבל/ה מענה:\n"${short(last.t, 300)}"\nלחזור אליו/ה בבקשה 🙏`;
    for (const p of [...new Set([r.phone, ...(inv.agents || []).map(id => docs['reps/' + id]?.phone), cfg.mgrPhone])].filter(Boolean)) await send(p, msg);
  }
  for (const [c, t] of Object.entries(seen)) if (now - t > 864e5) delete seen[c];
  await ST.put('nr:seen', seen);
}

export async function lastUser(chat) { const a = (await ST.get('c2:' + chat)) || []; for (let i = a.length - 1; i >= 0; i--) if (a[i].r === 'u') return a[i]; return null; }
export async function miniDocs() { const o = { 'config/main': (await ST.get('doc:config/main')) || {} }; for (const [k, v] of await ST.list({ prefix: 'doc:reps/' })) o[k.slice(4)] = v; return o; }
export async function offerPush(chat, item) { // Haim 21.12 "לא העביר לי שום בקשה": a stale/unanswered queue used to swallow new requests. Now: stale (>36h) dropped, the new one goes FIRST and is always sent, so the buttons Haim taps answer the message he just got
  const of0 = (await ST.get('offer:' + chat)) || { items: [] }, of = { items: Date.now() - (of0.at || 0) < 36 * 36e5 ? (of0.items || []) : [] }; item.id ||= Date.now().toString(36) + Math.random().toString(36).slice(2, 6); of.items.unshift(item); of.at = Date.now(); await ST.put('offer:' + chat, of); return of; }
// A meeting of this rep, named in Johnny's own message, still waiting for the client's answer -> buttons "אישרה / ביטלה" (Haim 19.12)
export async function waitingMeeting(chat, message) {
  const reps = await miniDocs(), repE = Object.entries(reps).find(([k, v]) => k.startsWith('reps/') && v.phone && ('972' + String(v.phone).replace(/\D/g, '').replace(/^0/, '') + '@c.us') === chat); if (!repE) return null;
  const id = repE[0].slice(5), now = new Date(Date.now() + 2 * 36e5), list = [];
  for (let i = 0; i < 8; i++) { const d = new Date(now.getTime() + i * 864e5).toISOString().slice(0, 10), day = await ST.get('doc:days/' + d);
    for (const m of day?.cal || []) if ((m.rep === id || (m.users || []).includes(id)) && !m.canc && !m.conf) list.push({ ...m, date: d }); }
  const { matchLine } = await import('./confirm.mjs'); const names = [...String(message).matchAll(/\*([^*\n]{2,40})\*/g)].map(x => x[1]);
  for (const n of names) { const m = matchLine(n, list); if (m) return { m, fem: /^(ימית|מאי|מיכל)/.test(repE[1].name || '') }; }
  return null;
}
export async function setKV(k, v) { await ST.put(k, v); }
export async function getKV(k) { return ST ? ST.get(k) : null; }
export const hasStore = () => !!ST;
