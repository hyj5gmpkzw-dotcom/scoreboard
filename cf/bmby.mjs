// Bambi (BMBY) web service – SOAP v3. Credentials only from Worker secrets (never in the repo).
const NS = { tasks: 'http://www.bmby.com/WebServices/srv/v3/tasks.php', clients: 'http://www.bmby.com/WebServices/srv/v3/' };
const URL = { tasks: 'https://www.bmby.com/WebServices/srv/v3/tasks.php', clients: 'https://www.bmby.com/WebServices/srv/v3/' };
const esc = v => String(v ?? '').replace(/[<&>]/g, c => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' }[c]));
const unesc = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&');

export async function call(env, svc, op, params = {}) {
  const p = { Login: env.BMBY_WS_USER, Password: env.BMBY_WS_PASS, ProjectID: env.BMBY_PROJECT, ...params };
  const inner = Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join('');
  const body = `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:x="${NS[svc]}"><soapenv:Header/><soapenv:Body><x:${op}><Parameters>${inner}</Parameters></x:${op}></soapenv:Body></soapenv:Envelope>`;
  const r = await fetch(URL[svc], { method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: `${NS[svc]}#${op}` }, body });
  const t = await r.text();
  if (!r.ok) throw new Error(`bmby ${op} ${r.status}: ${t.slice(0, 200)}`);
  const f = /<faultstring>([\s\S]*?)<\/faultstring>/.exec(t); if (f) throw new Error(`bmby ${op}: ${unesc(f[1]).slice(0, 200)}`);
  const m = /<(\w+)Return[^>]*>([\s\S]*?)<\/\1Return>/.exec(t) || /<return[^>]*>([\s\S]*?)<\/return>/.exec(t);
  return m ? unesc(m[2] ?? m[1]) : t;
}
// "<tasks><row><a>..</a>..</row>..</tasks>" -> [{a:..}]
export function rows(xml) {
  const out = [];
  for (const r of String(xml).matchAll(/<row>([\s\S]*?)<\/row>/g)) {
    const o = {}; for (const f of r[1].matchAll(/<(\w+)>([\s\S]*?)<\/\1>|<(\w+)\s*\/>/g)) { if (f[3]) { o[f[3]] = ''; continue; } o[f[1]] = f[2].replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1').trim(); }
    out.push(o);
  }
  return out;
}
export async function getAllJson(env, svc, params) {
  const s = await call(env, svc, 'GetAllJson', params); let j; try { j = JSON.parse(s); } catch { return { found: 0, rows: [], raw: s.slice(0, 500) }; }
  return { found: j.FoundRows, last: j.LastUniqID, rows: rows(j.Data || '') };
}

// ---------- local mirror (Durable Object storage), synced incrementally by update time ----------
// bt:<task> {id,type,cl,cn,sub,msg,st,start,user,cu,cd,ud}   bc:<client> {id,n,ph,ph2,em,st,u,un,med,rem,last,cd}
// bd:<YYYY-MM-DD> [appointment ids]   btc:<client> [task ids]   bp:<phone10> client id
const compactT = r => ({ id: r.task_id, type: r.type, cl: r.client_id, cn: r.client_name, sub: r.subject, msg: (r.message || '').slice(0, 400), st: r.status, start: r.start_date, user: r.user_id, cu: r.create_user_id, cd: r.create_date, ud: r.update_date || r.create_date });
const ph10 = p => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('972')) d = '0' + d.slice(3); if (d.startsWith('00')) d = d.slice(1); return d.length >= 9 ? d.slice(-10).replace(/^(?!0)/, '0') : ''; };
const compactC = r => ({ id: r.client_id, n: [r.fname, r.lname].filter(Boolean).join(' ').trim() || r.name, ph: ph10(r.phone_mobile), ph2: ph10(r.phone_home || r.phone_work), em: r.email, st: r.status_translate || r.status, u: r.user_id, un: r.name || r.user_name, multi: r.user_multi_select, med: r.media, rem: (r.remark || '').slice(0, 300), last: r.last_comment_date, cd: r.client_date, stage: r.client_stage });
export { ph10 };

async function addIdx(st, map) { // map: key -> Set(ids)
  const keys = [...map.keys()];
  for (let i = 0; i < keys.length; i += 120) {
    const ks = keys.slice(i, i + 120), cur = await st.get(ks), put = {};
    for (const k of ks) { const s = new Set(cur.get(k) || []); for (const id of map.get(k)) s.add(id); put[k] = [...s]; }
    await st.put(put);
  }
}
const nowIL = () => { const d = new Date(Date.now() + 2 * 36e5); return d.toISOString().slice(0, 19).replace('T', ' '); };

// one sync step for svc ('tasks'|'clients'); returns {n, done}
async function step(env, st, svc, since0) {
  const key = 'bx:' + svc, s = (await st.get(key)) || { cur: since0, off: 0 };
  if (!s.runStart) s.runStart = nowIL();
  const r = await getAllJson(env, svc, { FromDate: s.cur, ToDate: '2030-01-01 00:00:00', Limit: 1000, Offset: s.off });
  const put = {}, idx = new Map(), add = (k, id) => { if (!idx.has(k)) idx.set(k, new Set()); idx.get(k).add(id); };
  for (const row of r.rows) {
    if (svc === 'tasks') { const t = compactT(row); if (!t.id) continue; put['bt:' + t.id] = t; if (t.cl) add('btc:' + t.cl, t.id); if (t.type === 'Appointment' && t.start) add('bd:' + t.start.slice(0, 10), t.id); }
    else { const c = compactC(row); if (!c.id) continue; put['bc:' + c.id] = c; if (c.ph) put['bp:' + c.ph] = c.id; if (c.ph2) put['bp:' + c.ph2] = c.id; }
  }
  const ks = Object.keys(put); for (let i = 0; i < ks.length; i += 120) await st.put(Object.fromEntries(ks.slice(i, i + 120).map(k => [k, put[k]])));
  await addIdx(st, idx);
  const done = r.rows.length < 1000;
  if (done) { // next run: everything updated since this run started (10 min overlap)
    const back = new Date(Date.parse(s.runStart.replace(' ', 'T') + 'Z') - 10 * 60e3).toISOString().slice(0, 19).replace('T', ' ');
    await st.put(key, { cur: back, off: 0, at: Date.now(), last: r.rows.length, total: (s.total || 0) + r.rows.length });
  } else await st.put(key, { ...s, off: s.off + 1000, total: (s.total || 0) + r.rows.length, at: Date.now() });
  return { n: r.rows.length, done };
}
export async function sync(env, st, maxCalls = 8) {
  if (!env.BMBY_WS_USER) return { skip: 'no secrets' };
  const out = { tasks: 0, clients: 0 }; let calls = 0;
  for (const svc of ['tasks', 'clients']) {
    for (;;) { if (calls++ >= maxCalls) return { ...out, more: true }; const r = await step(env, st, svc, '2026-09-01 00:00:00'); out[svc] += r.n; if (r.done) break; }
  }
  return out;
}

// ---------- reads from the mirror ----------
export async function getMany(st, keys) { const out = new Map(); for (let i = 0; i < keys.length; i += 120) for (const [k, v] of await st.get(keys.slice(i, i + 120))) out.set(k, v); return out; }
export async function dayMeetings(st, date) {
  const ids = (await st.get('bd:' + date)) || []; if (!ids.length) return [];
  const m = await getMany(st, ids.map(i => 'bt:' + i)), out = [];
  for (const t of m.values()) if (t && t.type === 'Appointment' && t.start?.slice(0, 10) === date) out.push(t);
  const cl = await getMany(st, [...new Set(out.map(t => 'bc:' + t.cl))]);
  return out.map(t => { const c = cl.get('bc:' + t.cl) || {}; return { taskId: t.id, clientId: t.cl, client: c.n || t.cn, time: t.start.slice(11, 16), user: t.user, status: t.st, phone: c.ph, cstatus: c.st, sub: t.sub }; }).sort((a, b) => a.time.localeCompare(b.time));
}
export async function clientByPhone(env, st, phone) {
  const p = ph10(phone); if (!p) return null;
  const id = await st.get('bp:' + p); if (id) { const c = await st.get('bc:' + id); if (c) return c; }
  const t = await call(env, 'clients', 'GetClient', { phone_mobile: p }); const r = rows(t)[0] || (() => { try { const j = JSON.parse(t); return Array.isArray(j) ? j[0] : j; } catch { return null; } })();
  return r && r.client_id ? compactC(r) : null;
}
export async function clientTasks(env, st, clientId, live = true) {
  if (live) { const r = await getAllJson(env, 'tasks', { ClientID: clientId, Limit: 200 }); const ts = r.rows.map(compactT); if (ts.length) await st.put(Object.fromEntries(ts.slice(0, 120).map(t => ['bt:' + t.id, t]))); return ts; }
  const ids = (await st.get('btc:' + clientId)) || []; return [...(await getMany(st, ids.map(i => 'bt:' + i))).values()].filter(Boolean);
}
export async function client(env, st, id, live = false) {
  if (!live) { const c = await st.get('bc:' + id); if (c) return c; }
  const t = await call(env, 'clients', 'GetClient', { client_id: id }); const r = rows(t)[0]; return r ? compactC(r) : null;
}

// ---------- live (no mirror – the DO free tier allows only 100k writes a day) ----------
export const USERS = { '70431': 'אייל', '66295': 'בן ראובני', '69869': 'בן בן', '66296': 'גולן', '70170': 'דרור', '66216': 'חיים', '66416': 'יאשה', '66351': 'יבגני', '66356': 'ימית', '70565': 'מאי', '67640': 'מוטי', '70273': 'מיכל', '69987': 'עידו', '69517': 'קובי', '69726': 'שמוליק' };
export async function liveClient(env, { phone, id }) {
  const t = await call(env, 'clients', 'GetClient', id ? { client_id: id } : { phone_mobile: ph10(phone) });
  let rs = rows(t); if (!rs.length) { try { const j = JSON.parse(t); rs = Array.isArray(j) ? j : j && j.client_id ? [j] : (j?.Data ? rows(j.Data) : []); } catch {} }
  if (!rs.length && phone && !id) { const t2 = await call(env, 'clients', 'GetClient', { phone_home: ph10(phone) }); rs = rows(t2); }
  return rs.map(compactC);
}
export async function liveTasks(env, clientId) { const r = await getAllJson(env, 'tasks', { ClientID: clientId, Limit: 300 }); return r.rows.map(compactT); }
const dmy = s => s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(2, 4)} ${s.slice(11, 16)}` : '';
const TYPE = { Appointment: 'פגישה', Task: 'משימה', LID: 'ליד', Comments: 'הערה', Call: 'שיחה' };
export function taskLine(t) { return `${t.st === 'new' ? '[פתוחה] ' : ''}${dmy(t.start)} · ${TYPE[t.type] || t.type} · ${USERS[t.user] || t.user || ''} · ${t.st === 'canceled' ? 'בוטל · ' : ''}${(t.msg || t.sub || '').replace(/\s+/g, ' ').slice(0, 160)}`; }
// robot-shaped results, so the existing handlers format them
export async function jobClientCheck(env, j) {
  const cs = await liveClient(env, { phone: j.q }); return { ok: true, hits: cs.slice(0, 8).map(c => ({ id: c.id, name: c.n, phone: c.ph || c.ph2 })), via: 'api' };
}
export async function jobClientFile(env, j) {
  const cs = await liveClient(env, { phone: j.q }); if (!cs.length) return { ok: true, notFound: true, via: 'api' };
  const c = cs[0], ts = (await liveTasks(env, c.id)).sort((a, b) => String(b.start).localeCompare(String(a.start)));
  const tasks = [...ts.filter(t => t.st === 'new'), ...ts.filter(t => t.st !== 'new')].slice(0, 25).map(taskLine);
  const page = [`שם: ${c.n}`, `טלפון: ${c.ph}${c.ph2 ? ' / ' + c.ph2 : ''}`, c.em ? `מייל: ${c.em}` : '', `סטטוס: ${c.st}`, `מטפל: ${c.un || USERS[c.u] || ''}`, c.med ? `מקור: ${c.med}` : '', c.cd ? `נכנס: ${c.cd}` : '', c.rem ? `הערות: ${c.rem}` : '', '', ...tasks].filter(x => x !== '').join('\n');
  return { ok: true, file: { id: c.id, name: c.n, status: c.st, owners: [c.un || USERS[c.u] || ''].filter(Boolean), tasks, page }, via: 'api' };
}
