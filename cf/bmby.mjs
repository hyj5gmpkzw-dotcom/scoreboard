// Bambi (BMBY) web service – live calls only. Nothing is copied into our storage (Haim 17.12).
const NS = { tasks: 'http://www.bmby.com/WebServices/srv/v3/tasks.php', clients: 'http://www.bmby.com/WebServices/srv/v3/' };
const URL = { tasks: 'https://www.bmby.com/WebServices/srv/v3/tasks.php', clients: 'https://www.bmby.com/WebServices/srv/v3/' };
const esc = v => String(v ?? '').replace(/[<&>]/g, c => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' }[c]));
const unesc = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&');
export async function call(env, svc, op, params = {}) {
  const p = { Login: env.BMBY_WS_USER, Password: env.BMBY_WS_PASS, ProjectID: env.BMBY_PROJECT, ...params };
  const inner = Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join('');
  const body = `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:x="${NS[svc]}"><soapenv:Header/><soapenv:Body><x:${op}><Parameters>${inner}</Parameters></x:${op}></soapenv:Body></soapenv:Envelope>`;
  const r = await fetch(URL[svc], { method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: `${NS[svc]}#${op}` }, body });
  const t = await r.text(); if (!r.ok) throw new Error(`bmby ${op} ${r.status}`);
  const f = /<faultstring>([\s\S]*?)<\/faultstring>/.exec(t); if (f) throw new Error(`bmby ${op}: ${unesc(f[1]).slice(0, 200)}`);
  const m = /<(\w+)Return[^>]*>([\s\S]*?)<\/\1Return>/.exec(t); return m ? unesc(m[2]) : unesc(t);
}
export function rows(xml) { const out = []; for (const r of String(xml).matchAll(/<row>([\s\S]*?)<\/row>/g)) { const o = {}; for (const f of r[1].matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)) o[f[1]] = f[2].replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1').trim(); out.push(o); } return out; }
export async function clientTasks(env, clientId) { const s = await call(env, 'tasks', 'GetAllJson', { ClientID: clientId, Limit: 300 }); try { return rows(JSON.parse(s).Data || ''); } catch { return []; } }
export const USER_ID = { 'אייל': '70431', 'בן ראובני': '66295', 'בן בן': '69869', 'גולן': '66296', 'דרור': '70170', 'חיים': '66216', 'יאשה': '66416', 'יבגני': '66351', 'ימית': '66356', 'מאי': '70565', 'מוטי': '67640', 'מיכל': '70273', 'עידו': '69987', 'קובי': '69517', 'שמוליק': '69726' };
export const userIdOf = name => USER_ID[name] || USER_ID[String(name || '').split(' ')[0]] || '66216';
const ilStamp = (ms = Date.now()) => new Date(ms + 2 * 36e5).toISOString().slice(0, 19).replace('T', ' ');
// Documentation only (Haim 17.12): a task with the text, marked "done" right away – so it never pops up as an open task for anyone. Verified in Bambi.
export async function doneNote(env, { clientId, subject, text, userId }) {
  const start = ilStamp(), end = ilStamp(Date.now() + 15 * 60e3), before = new Set((await clientTasks(env, clientId)).map(x => x.task_id));
  const raw = await call(env, 'tasks', 'NewTask', { UniqID: clientId, Type: 'Task', UserID: userId, CreatorUserID: userId, StartDate: start, EndDate: end, Subject: subject, Message: text, Priority: 'normal' });
  const fresh = (await clientTasks(env, clientId)).filter(x => !before.has(x.task_id)).sort((a, b) => +b.task_id - +a.task_id);
  const t = fresh.find(x => (x.message || '').includes(text.slice(0, 25)) || (x.subject || '').includes(subject.slice(0, 15))) || fresh[0];
  if (!t) return { ok: false, error: 'המשימה לא נוצרה', raw: String(raw).slice(0, 200) };
  if (t.status !== 'completed') await call(env, 'tasks', 'SetTaskCompleted', { UniqID: clientId, TaskID: t.task_id, UserID: userId });
  const after = (await clientTasks(env, clientId)).find(x => x.task_id === t.task_id);
  return { ok: after?.status === 'completed', id: t.task_id, status: after?.status, raw: String(raw).slice(0, 200) };
}
// fix: tasks created today by our notes that stayed open -> done
export async function closeOurOpen(env, clientId, sinceStamp, userId) {
  const ts = (await clientTasks(env, clientId)).filter(x => (x.create_date || '') >= sinceStamp && /כתובת לפגישה/.test((x.subject || '') + (x.message || '')));
  const out = [];
  for (const t of ts) { if (t.status === 'new') await call(env, 'tasks', 'SetTaskCompleted', { UniqID: clientId, TaskID: t.task_id, UserID: userId }); out.push(t.task_id); }
  const now = (await clientTasks(env, clientId)).filter(x => out.includes(x.task_id));
  return now.map(x => ({ id: x.task_id, status: x.status, type: x.type }));
}
