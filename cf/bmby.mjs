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
export const USER_ID = { 'אייל': '70431', 'בן ראובני': '66295', 'בן בן': '69869', 'גולן': '66296', 'דרור': '70170', 'חיים': '66216', 'יאשה': '66416', 'יבגני': '66351', 'ימית': '66356', 'מאי': '70565', 'מוטי': '67640', 'מיכל': '70273', 'עידו': '69987', 'קובי': '69517', 'שמוליק': '69726', 'טל': '70679', 'רפאל': '70666' };
export const userIdOf = name => USER_ID[name] || USER_ID[String(name || '').split(' ')[0]] || '66216';
const ilStamp = (ms = Date.now()) => new Date(ms + 2 * 36e5).toISOString().slice(0, 19).replace('T', ' ');
// Documentation only (Haim 17.12): a task with the text, marked "done" right away – so it never pops up as an open task for anyone. Verified in Bambi.
export async function taskById(env, id) { const s = await call(env, 'tasks', 'GetAllJson', { TaskID: id, Limit: 5 }); try { return rows(JSON.parse(s).Data || '').find(x => x.task_id === String(id)) || null; } catch { return null; } }
export async function doneNote(env, { clientId, subject, text, userId, phone, name }) {
  const start = ilStamp(), end = ilStamp(Date.now() + 15 * 60e3);
  const raw = await call(env, 'tasks', 'NewTask', { UniqID: clientId, ClientID: clientId, Phone: phone, Name: name, Type: 'Task', UserID: userId, CreatorUserID: userId, StartDate: start, EndDate: end, Subject: subject, Message: text, Priority: 'normal' });
  const id = (/<LastUniqID[^>]*>(\d+)</.exec(raw) || [])[1]; // NewTask answers with the new task's id in LastUniqID
  if (!id) return { ok: false, error: 'no task id', raw: String(raw).slice(0, 200) };
  return completeAndCheck(env, clientId, id, userId);
}
export async function completeAndCheck(env, clientId, id, userId) {
  await call(env, 'tasks', 'SetTaskCompleted', { UniqID: clientId, TaskID: id, UserID: userId });
  const t = await taskById(env, id);
  return { ok: t?.status === 'completed' && t.client_id === String(clientId), id, status: t?.status || 'not found', client: t?.client_id || 'ללא לקוח', type: t?.type };
}
// fix: tasks created today by our notes that stayed open -> done
export async function closeOurOpen(env, clientId, sinceStamp, userId) {
  const ts = (await clientTasks(env, clientId)).filter(x => (x.create_date || '') >= sinceStamp && /כתובת לפגישה/.test((x.subject || '') + (x.message || '')));
  const out = [];
  for (const t of ts) { if (t.status === 'new') await call(env, 'tasks', 'SetTaskCompleted', { UniqID: clientId, TaskID: t.task_id, UserID: userId }); out.push(t.task_id); }
  const now = (await clientTasks(env, clientId)).filter(x => out.includes(x.task_id));
  return now.map(x => ({ id: x.task_id, status: x.status, type: x.type }));
}

// ---------- reads for Johnny 3 ----------
export const ph10 = p => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('972')) d = '0' + d.slice(3); return d.length >= 9 ? d.slice(-10).replace(/^(?!0)/, '0') : ''; };
const compactC = r => r.ClientID ? { id: String(r.ClientID), n: [r.Fname, r.Lname].filter(Boolean).join(' ').trim(), ph: ph10(r.Phone_Mobile), ph2: ph10(r.Phone_Home), owner: String(r.ClientUsers || '').replace(/^(\S+) \1$/, '$1'), ownerId: r.ClientUsersID, cd: r.Date, project: r.Project } : ({ id: r.client_id, n: [r.fname, r.lname].filter(Boolean).join(' ').trim() || r.name, ph: ph10(r.phone_mobile), ph2: ph10(r.phone_home || r.phone_work), st: r.status_translate || r.status, owner: r.name || r.user_name, med: r.media, rem: (r.remark || '').slice(0, 300), last: r.last_comment_date, cd: r.client_date });
const compactT = r => ({ id: r.task_id, type: r.type, cl: r.client_id, sub: r.subject, msg: (r.message || '').slice(0, 300), st: r.status, start: r.start_date, user: r.user_id });
export async function liveClient(env, { phone, id }) {
  const t = await call(env, 'clients', 'GetClient', id ? { client_id: id } : { phone_mobile: ph10(phone) });
  let rs = rows(t); if (!rs.length) { try { const j = JSON.parse(t); rs = Array.isArray(j) ? j : j && j.client_id ? [j] : (j?.Data ? rows(j.Data) : []); } catch {} }
  return rs.map(compactC);
}
export async function liveTasks(env, clientId) { return (await clientTasks(env, clientId)).map(compactT); }
const USERS = Object.fromEntries(Object.entries(USER_ID).map(([n, i]) => [i, n]));
const TYPE = { Appointment: 'פגישה', Task: 'משימה', LID: 'ליד', Comments: 'הערה' };
const dmy = s => s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(2, 4)} ${s.slice(11, 16)}` : '';
export function taskLine(t) { return `${t.st === 'new' ? '[פתוחה] ' : ''}${dmy(t.start)} · ${TYPE[t.type] || t.type} · ${USERS[t.user] || ''} · ${t.st === 'canceled' ? 'בוטל · ' : ''}${(t.msg || t.sub || '').replace(/\s+/g, ' ').slice(0, 140)}`; }

// add a new lead ("הוספת מתעניין"). Never creates a duplicate: returns { exists } when the phone is already in Bambi.
export async function addLead(env, { name, phone }) {
  const ph = ph10(phone); if (!ph) return { error: 'טלפון לא תקין' };
  const ex = await liveClient(env, { phone: ph }); if (ex.length && ex[0].id) return { exists: ex[0] };
  const [fname, ...rest] = String(name || '').trim().split(/\s+/);
  const r = String(await call(env, 'clients', 'Insert', { Data: JSON.stringify({ project_id: +env.BMBY_PROJECT, fname: fname || '', lname: rest.join(' '), phone_mobile: ph, status: 5910 }) }));
  const now = await liveClient(env, { phone: ph }); if (now.length && now[0].id) return { added: now[0] };
  return { error: r.slice(0, 200) };
}
