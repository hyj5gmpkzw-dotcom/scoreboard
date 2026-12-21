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
  const wc = p => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '972' + d.slice(1); return d + '@c.us'; };
  const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && wc(r.phone) === chat); if (!e) return '';
  const { isAgent } = await import('./johnny.mjs'); return isAgent(e[1]) ? e[0].slice(5) : ''; }

export async function understandFiles(env, list, text, quoted, today, last) {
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
  const li = last ? last.items.map(y => list.findIndex(x => x.clientId === y.clientId) + 1).filter(n => n > 0) : [];
  const ctx = li.length ? `\nההקשר: לפני ${Math.max(1, Math.round((Date.now() - last.at) / 6e4))} דקות הוא כתב על ${li.map(n => `${n}. ${list[n - 1].client}`).join(', ')} ("${String(last.text || '').slice(0, 200)}"), וג'וני ענה שרשם משימה. אם ההודעה החדשה לא מזכירה לקוח אחר (למשל "יום ראשון לחזור אליו", "תשים לשבוע הבא", "בעצם הוא לא מעוניין") – היא המשך/תיקון לאותו לקוח: החזר אותו עם התאריך/הפעולה החדשים.` : '';
  const user = `הרשימה:\n${list.map((x, i) => `${i + 1}. ${x.client} (פגישה ${dm(x.date)})`).join('\n')}\n${quoted ? `\nהוא ענה על ההודעה: "${String(quoted).slice(0, 300)}"` : ''}${ctx}\nההודעה שלו: "${text}"`;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 4000, system: sys, messages: [{ role: 'user', content: user }] }) });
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
  let last = await store.get('af:last:' + chat); if (last && Date.now() - last.at > 6 * 36e5) last = null;
  const items0 = await understandFiles(env, list, text, quoted, today, last); if (!items0 || !items0.length) return null;
  const items = items0.filter(x => named(x.client, text, quoted, last, x.clientId)); if (!items.length) return UNSURE.trim();
  const r0 = await applyItems({ store, chat, rep, items, last, text }); return items.length < items0.length ? r0 + UNSURE : r0;
}

// Johnny 2 first (sees the last 15 messages): file updates are executed here; a focused question is sent as is. null -> old flow.
export async function agentViaJ2({ env, docs, store, chat, text, quoted, rep, today, now }) {
  const J2 = await import('./johnny2.mjs');
  const { isAgent } = await import('./johnny.mjs'); if (!isAgent(rep)) return null;
  let d = await J2.decide(env, docs, { ...rep, agent: true }, chat, text, quoted, now);
  if (!d || d.error) d = await J2.decide(env, docs, { ...rep, agent: true }, chat, text, quoted, now); // one retry
  const lg = (await store.get('j2:agent')) || []; lg.push({ at: Date.now(), rep: rep.name, text: text.slice(0, 200), d: d && { a: d.action, args: d.args, r: d.reply, c: d.confidence, e: d.error } }); await store.put('j2:agent', lg.slice(-60));
  if (!d || d.error || (d.confidence ?? 1) < 0.6) return null;
  { const ph = await J2.phoneLookup(d, docs, rep, chat, now, store); if (ph) return ph.reply; const mc = await J2.myClients(d, docs, rep, now, store, chat); if (mc) return mc.reply; const ot = await J2.openTasksJob(d, rep, chat, now, store); if (ot) return ot.reply; }
  if (d.action === 'move_meeting' || d.action === 'cancel_meeting') { // a future meeting of his: the old checked flow (notes -> confirm) does the Bambi part
    const t = await J2.takeOver({ ...d, conf: d.confidence }, docs, rep, today);
    if (t) { if (t.conv) await store.put('assist:conv:' + chat, { ...t.conv, at: Date.now() }); return t.reply; }
  }
  if (['ask', 'none', 'escalate'].includes(d.action) && d.reply) return d.reply;
  const list = await filesFor(store, docs, chat), items = [];
  let last = await store.get('af:last:' + chat); if (last && Date.now() - last.at > 6 * 36e5) last = null;
  const undo = [...(d.action === 'undo_update' ? [d.args?.taskId] : []), ...(d.args?.undo || [])].filter(Boolean);
  const undone = [], restoring = []; let unsure = 0;
  if (undo.length) { // close the follow-up task Johnny opened by mistake (+ forget it)
    const jobs = (await store.get('bambi:jobs')) || [];
    for (const tid of undo) { const f = list.find(y => String(y.taskId) === String(tid)); if (!f) continue;
      const prev = last?.items.find(y => y.clientId === f.clientId);
      const pj = prev && jobs.find(j => j.id === prev.job && j.status === 'pending'); if (pj) { pj.items = pj.items.filter(i => i.clientId !== f.clientId); undone.push(f.client); }
      else if (prev) { jobs.push({ id: Date.now().toString(36) + 'rs' + f.clientId, status: 'pending', at: new Date().toISOString(), action: 'agent-tasks', chat, agentName: rep.name, agentId: rep.id, items: [{ client: f.client, clientId: f.clientId, meetTaskId: f.taskId, restore: true }] }); restoring.push(f.client); }
      else if (!pj) jobs.push({ id: Date.now().toString(36) + 'un' + f.clientId, status: 'pending', at: new Date().toISOString(), action: 'agent-tasks', chat, agentName: rep.name, agentId: rep.id,
        items: [{ client: f.client, clientId: f.clientId, meetTaskId: f.taskId, note: `בוטל – ${rep.name} כתב שהעדכון הקודם נרשם בטעות על הלקוח הזה`, closeOnly: true, closeDue: prev?.taskDate ? [prev.taskDate] : [] }] });
      if (!undone.includes(f.client) && !restoring.includes(f.client)) undone.push(f.client);
      if (last) last.items = last.items.filter(y => y.clientId !== f.clientId); }
    await store.put('bambi:jobs', jobs); if (last) await store.put('af:last:' + chat, last);
  }
  const UND = () => [undone.length ? `👌 ביטלתי את העדכון על *${undone.join(', ')}* – לא נרשם כלום בבמבי` : '', restoring.length ? `↩️ מחזיר את *${restoring.join(', ')}* למצב הקודם בבמבי (סטטוס + משימות) ⏳` : ''].filter(Boolean).join('\n');
  if (d.action !== 'file_update') return (undone.length || restoring.length) ? `${UND()}\n\nעל איזה לקוח הסיכום? תכתוב לי את השם המלא 🙏` : null;
  for (const x of d.args?.items || []) {
    let f = list.find(y => String(y.taskId) === String(x.taskId));
    if (!f) for (const [k, dd] of Object.entries(docs)) { if (!k.startsWith('days/')) continue; const m = (dd.cal || []).find(y => y.taskId === String(x.taskId) && (y.rep === rep.id || (y.users || []).includes(rep.id))); if (m?.clientId) { f = { client: m.client, clientId: m.clientId, taskId: m.taskId, date: k.slice(5) }; break; } }
    if (!f || !['followup', 'not_interested'].includes(x.kind)) continue;
    if (!named(f.client, text, quoted, last, f.clientId)) { unsure++; continue; }
    let dd = /^\d{4}-\d{2}-\d{2}$/.test(x.date || '') && x.date >= today ? x.date : work(addD(today, 1)); // 'היום' is allowed (16.12)
    items.push({ ...f, action: x.kind, note: String(x.note || text).slice(0, 400), taskDate: dd, taskTime: /^\d{1,2}:\d{2}$/.test(x.time || '') ? x.time.padStart(5, '0') : '12:00' });
  }
  if (!items.length) return (undone.length || restoring.length) ? UND() + (unsure ? UNSURE : '') : unsure ? UNSURE.trim() : `🤔 לא מצאתי אצלך את הפגישה הזו\nעל איזה לקוח מדובר? תכתוב לי את השם המלא 🙏`; // never let an old flow claim 'רשמתי' without doing it
  const r = await applyItems({ store, chat, rep, items, last, text });
  return ((undone.length || restoring.length) ? r + '\n\n' + UND() : r) + (unsure ? UNSURE : '');
}

// never write on a client the agent did not name: a word of the client's name must appear in his message / the quoted message (or it is the client he just wrote about) – Yasha 21.12: "שלום מכלוף" was written on "טל"
const named = (client, text, quoted, last, clientId) => { const hay = ` ${String(text || '')} ${String(quoted || '')} `.replace(/[^\u0590-\u05FFa-zA-Z0-9]+/g, ' '); return String(client || '').split(/\s+/).filter(w => w.length >= 2).some(w => hay.includes(` ${w} `) || hay.includes(` ל${w} `) || hay.includes(` ו${w} `) || hay.includes(` של${w} `)) || !!(last && last.items.some(y => y.clientId === clientId) && !/[\u0590-\u05FF]{2,} [\u0590-\u05FF]{2,}.*\n/.test(String(text || ''))); };
const UNSURE = '\n\n🤔 חלק מההודעה לא הצלחתי לשייך בוודאות ללקוח ברשימה שלך – *לא נגעתי בו*.\nעל מי מדובר? תכתוב לי שם מלא 🙏';
async function applyItems({ store, chat, rep, items, last, text }) {
  const jobs = (await store.get('bambi:jobs')) || [], id = Date.now().toString(36) + 'af', fresh = [], L = [];
  for (const x of items) {
    const prev = last && last.items.find(y => y.clientId === x.clientId);
    if (prev) { // a follow-up/correction to what he just wrote about this client -> change that task, don't open another (Haim 15.12, Roni case)
      const pj = jobs.find(j => j.id === prev.job && j.status === 'pending'), pi = pj && pj.items.find(i => i.clientId === x.clientId);
      if (pi) { pi.taskDate = x.taskDate; pi.taskTime = x.taskTime; pi.notInterested = x.action === 'not_interested'; pi.note = `${pi.note} | ${x.note}`.slice(0, 500); }
      else if (x.action === 'not_interested') fresh.push(x);
      else jobs.push({ id: id + 'm' + x.clientId, status: 'pending', at: new Date().toISOString(), action: 'move-task', clientId: x.clientId, match: prev.taskDate ? `${prev.taskDate.slice(8, 10)}/${prev.taskDate.slice(5, 7)}/${prev.taskDate.slice(2, 4)}` : 'מעקב', taskDateOld: prev.taskDate || '', taskDate: x.taskDate, taskTime: x.taskTime, label: `משימת המעקב של ${x.client} (${rep.name})` });
      L.push(x.action === 'not_interested' ? `✖️ *${x.client}* – לא מעוניין\n📝 הערה: ${String(x.note || '').slice(0, 160)}` : `🔄 *${x.client}* – העברתי את המשימה ל${DAYS[dow(x.taskDate)]} ${dm(x.taskDate)} ${x.taskTime}`);
    } else { fresh.push(x); L.push(x.action === 'not_interested' ? `✖️ *${x.client}* – לא מעוניין\n📝 הערה: ${String(x.note || '').slice(0, 160)}` : `📌 *${x.client}* – משימה ל${DAYS[dow(x.taskDate)]} ${dm(x.taskDate)} ${x.taskTime}`); }
  }
  if (fresh.length) jobs.push({ id, status: 'pending', at: new Date().toISOString(), action: 'agent-tasks', chat, agentName: rep.name, agentId: rep.id,
    items: fresh.map(x => ({ client: x.client, clientId: x.clientId, meetTaskId: x.taskId, note: x.note, taskDate: x.taskDate, taskTime: x.taskTime, notInterested: x.action === 'not_interested' })) });
  await store.put('bambi:jobs', jobs.slice(-200));
  const keep = (last ? last.items.filter(y => !items.some(x => x.clientId === y.clientId)) : []);
  await store.put('af:last:' + chat, { at: Date.now(), text: text.slice(0, 300), items: [...keep, ...items.map(x => ({ client: x.client, clientId: x.clientId, taskDate: x.taskDate, job: (!fresh.includes(x) && last?.items.find(y => y.clientId === x.clientId)?.job) || id }))] });
  const log = (await store.get('af:log')) || []; log.push({ at: Date.now(), rep: rep.name, text: text.slice(0, 300), items: items.map(x => [x.client, x.action, x.taskDate]) }); await store.put('af:log', log.slice(-100));
  await store.put('lastact:' + chat, { at: Date.now(), kind: 'tasks', text: String(text || '').slice(0, 300), items: items.filter(x => x.action !== 'not_interested').map(x => ({ client: x.client, clientId: x.clientId, meetTaskId: x.taskId, date: x.taskDate, time: x.taskTime, job: id })) }); // for "לא משימה / טעות" (16.12)
  return `👍 מעדכן בבמבי ⏳\n\n${L.join('\n')}`;
}
