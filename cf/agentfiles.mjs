// An agent answers a list Johnny sent him (urgent files 🚨 / meetings that took place) in short free text, one or many clients.
// Johnny turns each answer into Bambi work without asking him anything (Haim 15.12): close old open tasks + new follow-up task
// with his words (no date -> next work day 12:00), or "not interested" -> status "התקיימה פגישה-לא מעוניין".
const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay();
const work = d => { while (dow(d) > 4) d = addD(d, 1); return d; };
const dm = d => `${+d.slice(8, 10)}.${+d.slice(5, 7)}`;

// The list this chat got lately, with Bambi ids (urgent files from the review, or the 09:00 meetings list).
export async function filesFor(store, docs, chat) {
  const out = [], seen = new Set(), now = Date.now();
  const u = await store.get('urgent:' + chat);
  if (u && now - u.at < 4 * 864e5) for (const x of u.items || []) if (x.clientId && !seen.has(x.clientId)) { seen.add(x.clientId); out.push(x); }
  const ag = await store.get('agm:sent:' + chat);
  if (ag && now - ag.at < 4 * 864e5) for (const x of ag.list || []) {
    const m = (docs['days/' + x.date]?.cal || []).find(m => (m.ph5 || m.client) === x.key || m.client === x.client);
    if (m?.clientId && !seen.has(m.clientId)) { seen.add(m.clientId); out.push({ client: m.client, clientId: m.clientId, taskId: m.taskId, date: x.date, agmKey: x.key }); }
  }
  // + every meeting he had in the last 14 days and today (an agent may summarise any client he met – Haim 15.12)
  const repId = await st0rep(store, chat, docs);
  if (repId) for (let d = addD(dayOf(), -14); d <= dayOf(); d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) {
    if (!m.clientId || m.canc || seen.has(m.clientId) || !(m.rep === repId || (m.users || []).includes(repId))) continue;
    seen.add(m.clientId); out.push({ client: m.client, clientId: m.clientId, taskId: m.taskId, date: d });
  }
  return out;
}
const dayOf = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
async function st0rep(store, chat, docs) { // agents only (coordinators' messages are about moving/cancelling – the assist flow)
  const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && ('972' + String(r.phone).replace(/\D/g, '').replace(/^0/, '') + '@c.us') === chat); if (!e) return '';
  const { isAgent } = await import('./johnny.mjs'); return isAgent(e[1]) ? e[0].slice(5) : ''; }

export async function understandFiles(env, list, text, quoted, today) {
  if (!env.ANTHROPIC_API_KEY || !list.length || !text) return null;
  const sys = `סוכן נדל"ן ענה בווטסאפ על רשימת לקוחות שהיו אצלו בפגישה. הוא מבוגר וכותב קצר, עם שגיאות. הבן לאיזה לקוח מהרשימה מתייחסת כל שורה (לפי מספר או שם, גם שם חלקי/שגוי) ומה לעשות.
היום: ${today} (יום ${DAYS[dow(today)]}).
action:
- "followup" – סיכום פגישה / הלקוח עדיין בטיפול / חושב / בודק / ביקש מידע או הצעה / לא ענה / צריך לחזור אליו.
- "not_interested" – הלקוח לא מעוניין / לא רלוונטי / לא יקנה / ירד מזה.
- "none" – אין עדכון אמיתי על הלקוח הזה.
note: סיכום קצר ומקצועי בעברית של מה שהסוכן כתב על הלקוח (בלי כינויי גנאי, בלי להמציא).
date: תאריך המשימה הבאה YYYY-MM-DD. אם נאמר יום/תאריך – אותו. "כמה ימים" = עוד 3 ימים. "שבוע" = עוד 7. "כמה שבועות" = עוד 21. אם לא נאמר – "" (ברירת מחדל בקוד).
time: HH:MM רק אם נאמרה שעה, אחרת "".
החזר JSON בלבד: {"items":[{"n":מספר בשורה ברשימה,"action":"...","note":"...","date":"","time":""}]}. רק לקוחות שהוא כתב עליהם משהו.`;
  const user = `הרשימה:\n${list.map((x, i) => `${i + 1}. ${x.client} (פגישה ${dm(x.date)})`).join('\n')}\n${quoted ? `\nהוא ענה על ההודעה: "${String(quoted).slice(0, 300)}"` : ''}\nההודעה שלו: "${text}"`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 900, system: sys, messages: [{ role: 'user', content: user }] }) });
    if (!r.ok) return null; const j = await r.json(), m = /\{[\s\S]*\}/.exec((j.content || []).map(x => x.text || '').join(''));
    const o = JSON.parse(m[0]);
    return (o.items || []).filter(x => list[x.n - 1] && ['followup', 'not_interested'].includes(x.action)).map(x => {
      let d = /^\d{4}-\d{2}-\d{2}$/.test(x.date || '') && x.date > today ? x.date : addD(today, 1); d = work(d);
      return { ...list[x.n - 1], action: x.action, note: String(x.note || '').slice(0, 400), taskDate: d, taskTime: /^\d{1,2}:\d{2}$/.test(x.time || '') ? x.time.padStart(5, '0') : '12:00' };
    });
  } catch { return null; }
}

// Queue the Bambi work. Returns the short WhatsApp reply for the agent, or null when there was nothing to do.
export async function agentFiles({ env, docs, store, chat, text, quoted, rep, today }) {
  if (!text || text.length < 4) return null;
  const list = await filesFor(store, docs, chat); if (!list.length) return null;
  const items = await understandFiles(env, list, text, quoted, today); if (!items || !items.length) return null;
  const jobs = (await store.get('bambi:jobs')) || [], id = Date.now().toString(36) + 'af';
  jobs.push({ id, status: 'pending', at: new Date().toISOString(), action: 'agent-tasks', chat, agentName: rep.name, agentId: rep.id,
    items: items.map(x => ({ client: x.client, clientId: x.clientId, meetTaskId: x.taskId, note: x.note, taskDate: x.taskDate, taskTime: x.taskTime, notInterested: x.action === 'not_interested' })) });
  await store.put('bambi:jobs', jobs.slice(-200));
  const log = (await store.get('af:log')) || []; log.push({ at: Date.now(), rep: rep.name, text: text.slice(0, 300), items: items.map(x => [x.client, x.action, x.taskDate]) }); await store.put('af:log', log.slice(-100));
  const L = items.map(x => x.action === 'not_interested' ? `• ${x.client} – לא מעוניין ✖️` : `• ${x.client} – משימה ל${DAYS[dow(x.taskDate)]} ${dm(x.taskDate)} ${x.taskTime}`);
  return `👍 רשמתי בבמבי:\n${L.join('\n')}\n(משימות ישנות נסגרות)`;
}
