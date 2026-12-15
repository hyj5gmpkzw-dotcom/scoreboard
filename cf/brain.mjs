// Johnny's "brain": Claude reads one free-text WhatsApp message and returns what the person wants, as JSON.
// It only extracts. Every permission / ownership / contract / spy rule stays in code.
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];

export async function understand(env, text, ctx) {
  const a = await understand1(env, text, ctx);
  return a === null && env.ANTHROPIC_API_KEY && text && text.length >= 4 && !/^\s*\d\s*$/.test(text) ? understand1(env, text, ctx) : a;
}
async function understand1(env, text, { today, role, name }) {
  if (!env.ANTHROPIC_API_KEY || !text || text.length < 4 || /^\s*\d\s*$/.test(text)) return null;
  const dow = DAYS[new Date(today + 'T12:00:00Z').getUTCDay()];
  const sys = `אתה ג'וני, העוזר של חברת נדל"ן "דרך ארץ". קרא הודעת ווצאפ אחת והחזר JSON בלבד, בלי טקסט נוסף.
היום: ${today} (יום ${dow}). השולח: ${name} (${role}).
שדות:
intent: אחד מ- move_time (שינוי שעה באותו יום), move_day (העברת פגישה ליום אחר), cancel (פגישה בוטלה), assign (תיאם פגישה בטוצ'אט וביקש לשים את הליד עליו/לפתוח פגישה), docs (שולח/יעלה מסמכים: ת"ז, הסכם סודיות), board (מצב הלוח/הצוות), disconnected (מי מנותק), calendar (יומן פגישות של יום), daily_summary, weekly_summary, confirmed (המתאם מדווח שהלקוחות אישרו הגעה / הפגישות מאושרות – אין מה לעשות), new_leads (כמה לידים חדשים/לא מטופלים/כתר פתוח יש עכשיו), question (שאלה על נתונים/מספרים/תחזית/ביצועים של הצוות או של מתאם), greeting, other
client: שם הלקוח אם נאמר, אחרת ""
phone: טלפון מלא של הלקוח (ספרות בלבד) אם נאמר, אחרת ""
phone_tail: ספרות אחרונות של הטלפון אם נאמרו רק חלק, אחרת ""
date: תאריך הפגישה הקיימת YYYY-MM-DD אם נאמר (המר "מחר", "יום שני" וכו' לתאריך הקרוב), אחרת ""
time: שעת הפגישה הקיימת HH:MM אם נאמרה ("ב13" = 13:00), אחרת ""
new_date: תאריך חדש YYYY-MM-DD (להעברה/לתיאום חדש), אחרת ""
new_time: שעה חדשה HH:MM, אחרת ""
docs: מערך של "id" (תעודת זהות) ו/או "nda" (הסכם סודיות) לפי הסדר שנאמר, אחרת []
notes: סיבה/הערה בקצרה אם נאמרה, אחרת ""
reply: רק ל-greeting/other: תשובה קצרה, חמה ואנושית בעברית (משפט אחד, אפשר אימוג'י), בסגנון של חבר לצוות מכירות – בלי להציע עזרה ובלי רשימות, אחרת ""`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.BRAIN_MODEL || 'claude-haiku-5-5', max_tokens: 4000, system: sys, messages: [{ role: 'user', content: text.slice(0, 1500) }] })
    });
    if (!r.ok) return { error: 'http ' + r.status + ' ' + (await r.text()).slice(0, 200) };
    const j = await r.json(), t = (j.content || []).map(x => x.text || '').join('');
    const m = /\{[\s\S]*\}/.exec(t); if (!m) return null;
    let o; try { o = JSON.parse(m[0]); } catch { return null; }
    for (const k of ['date', 'new_date']) if (o[k] && !/^\d{4}-\d{2}-\d{2}$/.test(o[k])) o[k] = '';
    for (const k of ['time', 'new_time']) if (o[k]) { const x = /^(\d{1,2}):(\d{2})$/.exec(o[k]); o[k] = x ? `${x[1].padStart(2, '0')}:${x[2]}` : ''; }
    o.phone = String(o.phone || '').replace(/\D/g, ''); o.phone_tail = String(o.phone_tail || '').replace(/\D/g, '');
    return o;
  } catch (e) { return { error: String(e).slice(0, 200) }; }
}

// Answer a question about the team's numbers from a data snapshot (numbers come from the system, not invented).
export async function answer(env, question, snapshot) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const sys = `אתה ג'וני, העוזר של חיים מרקו (מנכ"ל דרך ארץ). ענה בעברית, קצר וברור לווצאפ (עד 8 שורות), רק לפי הנתונים ב-JSON. אם הנתון לא קיים – אמור שאין לך אותו. בלי להמציא. מספרים עגולים.\nעיצוב (חובה, האנשים פשוטים): שורות קצרות – רעיון אחד בכל שורה. אימוג'י מתאים בתחילת שורות חשובות (📅 🕐 👤 ✅ ⚠️ 📌 📞). *הדגשה* לשמות ולמספרים. שורה ריקה בין חלקים. בלי פסקאות ארוכות ובלי מילים גבוהות.`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 4000, system: sys, messages: [{ role: 'user', content: `נתונים:\n${JSON.stringify(snapshot)}\n\nשאלה: ${question}` }] }) });
    if (!r.ok) return null;
    const j = await r.json(); return (j.content || []).map(x => x.text || '').join('').trim() || null;
  } catch { return null; }
}

// A coordinator answered the morning cancellations list. Which clients are: not interested / already rebooked / not on them.
// list = [{client}], returns { not_interested:[i], rebooked:[i], not_mine:[i] } (indexes into list) or null.
export async function cancReply(env, list, text) {
  if (!env.ANTHROPIC_API_KEY || !text) return null;
  const sys = `מתאם פגישות קיבל רשימת לקוחות שביטלו פגישה וענה עליה. החזר JSON בלבד:
{"not_interested":[מספרים],"rebooked":[מספרים],"not_mine":[מספרים]}
not_interested = ניסה/דיבר והלקוח לא מעוניין, לא עונה, או "השאר/כולם לא מעוניינים".
rebooked = תיאם/קבע מחדש.
not_mine = המתאם טוען שהלקוח לא שלו / לא קבע לו את הפגישה / לא היה עליו.
"השאר" = כל מי שלא הוזכר בשמו. מספרים = מספרי השורות ברשימה. לקוח שלא ברור מה איתו – אל תכלול.`;
  const L = list.map((m, i) => `${i + 1}. ${m.client}`).join('\n');
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.BRAIN_MODEL || 'claude-haiku-5-5', max_tokens: 4000, system: sys, messages: [{ role: 'user', content: `הרשימה:\n${L}\n\nתשובת המתאם: ${text.slice(0, 800)}` }] }) });
    if (!r.ok) return null;
    const j = await r.json(), t = (j.content || []).map(x => x.text || '').join(''), m = /\{[\s\S]*\}/.exec(t); if (!m) return null;
    const o = JSON.parse(m[0]), fix = a => [...new Set((Array.isArray(a) ? a : []).map(n => +n - 1).filter(n => n >= 0 && n < list.length))];
    return { not_interested: fix(o.not_interested), rebooked: fix(o.rebooked), not_mine: fix(o.not_mine) };
  } catch { return null; }
}

// Agent answered the "meetings that took place" list: which are no longer relevant, and a short note per meeting.
export async function agentReply(env, list, text) {
  if (!env.ANTHROPIC_API_KEY || !text) return null;
  const sys = `סוכן נדל"ן קיבל רשימה ממוספרת של פגישות שהתקיימו וענה מה קורה עם כל לקוח. החזר JSON בלבד:
{"irrelevant":[{"n":מספר,"reason":"סיבה קצרה"}],"updates":[{"n":מספר,"note":"עדכון קצר"}]}
irrelevant = לקוח שהסוכן אומר שלא רלוונטי / ירד / לא מעוניין / סגור שלילית. updates = כל עדכון אחר (בתהליך, חוזה, לחזור אליו וכו'). "השאר/כולם" = כל מי שלא הוזכר. אל תמציא.`;
  const L = list.map((m, i) => `${i + 1}. ${m.client}`).join('\n');
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.BRAIN_MODEL || 'claude-haiku-5-5', max_tokens: 4000, system: sys, messages: [{ role: 'user', content: `הרשימה:\n${L}\n\nתשובת הסוכן: ${text.slice(0, 1500)}` }] }) });
    if (!r.ok) return null;
    const j = await r.json(), t = (j.content || []).map(x => x.text || '').join(''), m = /\{[\s\S]*\}/.exec(t); if (!m) return null;
    const o = JSON.parse(m[0]), ok = x => x && +x.n >= 1 && +x.n <= list.length;
    return { irrelevant: (o.irrelevant || []).filter(ok).map(x => ({ i: +x.n - 1, reason: String(x.reason || '').slice(0, 120) })), updates: (o.updates || []).filter(ok).map(x => ({ i: +x.n - 1, note: String(x.note || '').slice(0, 160) })) };
  } catch { return null; }
}

// Haim's "תיק לקוח": a short, graphic status picture of one Bambi file (15.12)
export async function clientSummary(env, f, docs) {
  if (!env.ANTHROPIC_API_KEY) return null;
  const meets = []; for (const [k, d] of Object.entries(docs)) if (k.startsWith('days/')) for (const m of d.cal || []) if (String(m.clientId) === String(f.id)) meets.push(`${k.slice(5)} ${m.time} · ${m.client} · ${m.canc ? 'בוטל' : m.arr === 1 ? 'הגיע' : m.arr === 0 ? 'לא הגיע' : m.conf ? 'אישר הגעה' : 'פתוחה'}`);
  const sys = `אתה ג'וני, העוזר של חיים מרקו (מנכ"ל חברת נדל"ן). כתוב לו תמונת מצב קצרה וברורה על לקוח מתוך התיק שלו בCRM "במבי".
מבנה (וואטסאפ, שורות קצרות, אימוג'י בתחילת שורה, כוכביות להדגשה):
📁 *שם הלקוח* · טלפון
📊 סטטוס · 👥 מי מטפל
🗓️ היסטוריה – 3-6 שורות קצרות של מה שקרה (פגישות, סיכומים, מה הלקוח אמר), מהחדש לישן
📌 מה פתוח עכשיו – המשימות הפתוחות (תאריך + מי + מה)
⚠️ אם יש משהו שנפל בין הכיסאות (משימה שעבר תאריכה, אין משימת המשך, פגישה שלא סומנה) – שורה אחת
בלי להמציא. בלי משפטי פתיחה וסיום.`;
  const user = `סטטוס: ${f.status}\nמטפלים: ${f.owners.join(', ')}\nפגישות בלוח שלנו:\n${meets.join('\n') || '—'}\nמשימות (מהחדש לישן):\n${f.tasks.join('\n')}\n\nטקסט העמוד:\n${f.page}`;
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 4000, system: sys, messages: [{ role: 'user', content: user }] }) });
  if (!r.ok) return null; const j = await r.json(), t = (j.content || []).map(x => x.text || '').join('').trim();
  globalThis.__cfLast = { stop: j.stop_reason, usage: j.usage, t: t.slice(0, 1500) };
  return t.split('\n').filter(x => x.trim()).length >= 4 ? t : null;
}
