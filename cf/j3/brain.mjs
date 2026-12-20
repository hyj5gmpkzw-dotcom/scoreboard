// Johnny 3 – one brain with tools, Haim's rules book, live Bambi (web service). Shadow mode: actions are recorded, never executed (17.12).
import RULES from './rules.mjs';
import * as B from '../bmby.mjs';

const TOOLS = [
  { name: 'bambi_client', description: 'פרטי לקוח מבמבי (שם, טלפונים, סטטוס, מטפל, מקור, הערות). לפי טלפון או מספר לקוח.', input_schema: { type: 'object', properties: { phone: { type: 'string' }, client_id: { type: 'string' } } } },
  { name: 'bambi_tasks', description: 'כל המשימות והפגישות בתיק לקוח (פתוחות קודם, 🔴 = אדומה).', input_schema: { type: 'object', properties: { client_id: { type: 'string' } }, required: ['client_id'] } },
  { name: 'meetings', description: 'פגישות ביומן החברה בטווח תאריכים. rep = שם עובד (ברירת מחדל: השולח). מחזיר taskId, clientId, שעה, לקוח, טלפון, אישור הגעה, בוטל.', input_schema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, rep: { type: 'string' }, client: { type: 'string', description: 'חיפוש לפי שם לקוח (חלקי)' } } } },
  { name: 'act', description: 'פעולה במערכת (במצב צל – נרשמת בלבד). kinds: confirm_arrival{taskId}, close_task{taskId}, cancel_task{taskId}, new_task{client_id,date,time,text}, move_meeting{taskId,date,time,notes}, cancel_meeting{taskId,notes}, send_nda{phone,name}, give_phone{client_id}, transfer_lead{client_id,to}', input_schema: { type: 'object', properties: { kind: { type: 'string' }, args: { type: 'object' }, why: { type: 'string' } }, required: ['kind', 'args'] } },
  { name: 'notify', description: 'הודעה לחיים / עידו / מנהלים / מתאם. חובה אחרי כל פעולה ובכל "מעביר לחיים".', input_schema: { type: 'object', properties: { to: { type: 'string', enum: ['haim', 'ido', 'managers', 'coordinator'] }, text: { type: 'string' } }, required: ['to', 'text'] } },
  { name: 'reply', description: 'התשובה הסופית לשולח. buttons = עד 3 כפתורים (עד 20 תווים) כשיש בחירה. חובה לסיים בזה.', input_schema: { type: 'object', properties: { text: { type: 'string' }, buttons: { type: 'array', items: { type: 'string' } } }, required: ['text'] } }
];

function fmtMeet(m, d) { return `${d} ${m.time} · ${m.client} · ${m.phone || ''} · taskId ${m.taskId} · clientId ${m.clientId || ''}${m.conf ? ' · ✅ אישר' : ''}${m.canc ? ' · בוטל' : ''}${m.arr === 1 ? ' · הגיע' : ''}`; }
const wf = t => String(t).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, ''); // no broken emoji halves (they made the request invalid JSON)
const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);

export async function run(env, { docs, sender, chat, text, quoted, history, now, oldReply }) {
  const reps = Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, r]) => ({ id: k.slice(5), ...r }));
  const repByName = n => reps.find(r => r.name === n) || reps.find(r => String(r.name || '').split(' ')[0] === String(n || '').split(' ')[0]);
  const log = [];
  const tool = async (name, a) => {
    try {
      if (name === 'bambi_client') { const cs = await B.liveClient(env, { phone: a.phone, id: a.client_id }); return cs.length ? cs.slice(0, 3) : 'לא נמצא בבמבי'; }
      if (name === 'bambi_tasks') { const ts = (await B.liveTasks(env, a.client_id)).sort((x, y) => String(y.start).localeCompare(String(x.start))); const nowS = now.date + ' ' + now.time;
        return [...ts.filter(t => t.st === 'new'), ...ts.filter(t => t.st !== 'new')].slice(0, 30).map(t => (t.st === 'new' && t.start < nowS ? '🔴 ' : '') + B.taskLine(t) + ` · taskId ${t.id}`); }
      if (name === 'meetings') { const from = a.from || now.date, to = a.to || addD(from, 14), r = a.rep ? repByName(a.rep) : sender.rep, out = [];
        for (let d = from; d <= to && out.length < 80; d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) { if (r && !(m.rep === r.id || (m.users || []).includes(r.id))) continue; if (a.client && !String(m.client || '').includes(a.client)) continue; out.push(fmtMeet(m, d)); }
        return out.length ? out : 'אין פגישות בטווח'; }
      if (name === 'act' || name === 'notify') { log.push({ tool: name, ...a }); return 'נרשם (מצב צל)'; }
    } catch (e) { return 'שגיאה: ' + String(e.message || e).slice(0, 150); }
    return 'כלי לא מוכר';
  };
  const who = sender.rep ? `${sender.rep.name} (${sender.role})` : sender.owner ? 'חיים מרקו (מנכ"ל – הסמכות היחידה)' : sender.client ? `לקוח: ${sender.client.client} – פגישה ${sender.client.date} ${sender.client.time} אצל ${sender.client.repName || ''}${sender.client.conf ? ' (אישר הגעה)' : ''} taskId ${sender.client.taskId}` : `מספר לא מוכר ${chat}`;
  const sys = `${RULES}\n\n---\nהיום ${now.date} (${['ראשון','שני','שלישי','רביעי','חמישי','שישי','שבת'][new Date(now.date + 'T12:00:00Z').getUTCDay()]}) ${now.time}.\nהשולח: ${who}\n${sender.rep ? `הפגישות של השולח (היום–עוד 7 ימים):\n${(await tool('meetings', { from: now.date, to: addD(now.date, 7) })).toString().replace(/,/g, '\n')}` : ''}\n\nעבוד עם הכלים, ובסוף קרא ל-reply (פעם אחת). אל תמציא נתונים – שלוף.`;
  const msgs = [{ role: 'user', content: wf(`היסטוריה (אחרונות):\n${history || '(אין)'}\n\nההודעה החדשה${quoted ? ` (ציטט: "${quoted}")` : ''}:\n${text}`) }];
  let reply = null;
  for (let i = 0; i < 6 && !reply; i++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.J3_MODEL || 'claude-sonnet-5-5', max_tokens: 4000, system: wf(sys), tools: TOOLS, messages: msgs }) });
    if (!r.ok) return { error: 'api ' + r.status + ' ' + (await r.text()).slice(0, 200), log };
    const j = await r.json(); msgs.push({ role: 'assistant', content: j.content });
    const uses = (j.content || []).filter(c => c.type === 'tool_use'); if (!uses.length) { reply = { text: (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n') }; break; }
    const results = [];
    for (const u of uses) { if (u.name === 'reply') { reply = u.input; results.push({ type: 'tool_result', tool_use_id: u.id, content: 'נשלח' }); continue; }
      const out = await tool(u.name, u.input || {}); if (!/^(act|notify)$/.test(u.name)) log.push({ tool: u.name, in: u.input, out: typeof out === 'string' ? out.slice(0, 200) : `${(out || []).length} rows` }); results.push({ type: 'tool_result', tool_use_id: u.id, content: wf(typeof out === 'string' ? out : JSON.stringify(out, null, 0)).slice(0, 6000).replace(/[\uD800-\uDBFF]$/, '') }); }
    msgs.push({ role: 'user', content: results });
  }
  return { reply, log };
}
