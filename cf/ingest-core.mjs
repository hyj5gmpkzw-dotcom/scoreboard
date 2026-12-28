// Shared robot-ingest logic (ported from netlify/functions/ingest.mjs).
// Receives a snapshot from the Bambi robot and merges it into days/<date>.

const norm = s => String(s || '').replace(/[‎‏‪-‮]/g, '').replace(/״/g, '"').replace(/׳/g, "'").replace(/\s+/g, ' ').trim();
const fnv = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); };
const hm2m = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const num = x => { if (x == null || String(x).trim() === '') return null; const n = Number(String(x ?? '').replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : null; };

function matcher(docs) {
  const cfg = docs['config/main'] || {};
  const reps = Object.fromEntries(Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, v]) => [k.slice(5), v]));
  const active = Object.keys(reps).filter(id => reps[id].active !== false);
  return name => {
    const n = norm(name); if (!n) return null;
    const al = cfg.aliases?.[n]; if (al && reps[al]) return al;
    const id = 'r' + fnv(n); if (reps[id]) return id;
    const exact = active.find(k => norm(reps[k].name) === n); if (exact) return exact;
    const first = n.split(' ')[0];
    const byFirst = active.filter(k => norm(reps[k].name).split(' ')[0] === first);
    return byFirst.length === 1 ? byFirst[0] : null;
  };
}

// Merges one robot snapshot into db.docs. Returns { status, body, changed: [doc paths written] }.
export function applyIngest(db, b) {
  if (b && b.status) { // robot heartbeat / error report, readable at /api/db -> config/robot
    db.docs['config/robot'] = { at: new Date().toISOString(), status: String(b.status).slice(0, 40), msg: String(b.msg || '').slice(0, 2000), host: String(b.host || '').slice(0, 60) };
    return { status: 200, body: { ok: true }, changed: ['config/robot'] };
  }
  if (!b || !/^\d{4}-\d{2}-\d{2}$/.test(b.date || '') || !/^\d{1,2}:\d{2}$/.test(b.time || '')) return { status: 400, body: { error: 'bad payload' }, changed: [] };
  const idOf = matcher(db.docs);
  const key = 'days/' + b.date;
  const day = db.docs[key] || { entries: {} };
  day.entries = day.entries || {};
  const asOf = b.date + 'T' + b.time.padStart(5, '0');
  const unmatched = new Set();
  const setF = (id, name, f, v) => {
    if (v == null) return;
    const e = day.entries[id] = day.entries[id] || { name };
    if (e[f]?.src === 'manual') return; // a manual fix wins over the robot
    if (f === 'meetings' && day.apiMtg && day.apiMtg[id] > v) v = day.apiMtg[id]; // 28.12: Bambi's activity report lags – the live API count of meetings created today is the floor
    e[f] = { v, asOf, src: 'bmby' };
  };

  // manual ToChat corrections: 13.12 May worked on Dror's ToChat user by mistake -> 40 calls moved from Dror to May
  const TC_ADJ = { '2026-12-13': { 'דרור': -40, 'מאי': 40 } };
  const tcAdj = name => (TC_ADJ[b.date] || {})[norm(name).split(' ')[0]] || 0;
  const tcCalls = name => { const id = idOf(name); const t = Array.isArray(b.tochat) ? b.tochat.find(x => idOf(x.name) === id) : day.tc?.[id]; const w = Number(db.docs["config/main"]?.tcWeight ?? 0.3); const adj = tcAdj(name); if (!t && adj) return Math.round(Math.max(0, adj) * w); return t ? Math.round(Math.max(0, (num(t.calls) || 0) + adj) * w) : 0; }; // each ToChat call = 30% of a task (config/main.tcWeight) // if ToChat wasn't read this run, keep today's last known calls
  for (const r of b.activity || []) {
    // Golan only: count tasks he CREATED ("משימות שיצרתי"/נוצרו) instead of tasks done (Haim, 13.12)
    if (/^גולן/.test(norm(r.name)) && r.tasksCreated != null && String(r.tasksCreated).trim() !== '') r.tasksDone = r.tasksCreated;
    const bt = r.tasksDone != null && String(r.tasksDone).trim() !== '' ? num(r.tasksDone) : null; // Bambi alone (the board shows it apart from ToChat – Haim 22.12)
    if (r.tasksDone != null && String(r.tasksDone).trim() !== '') r.tasksDone = (num(r.tasksDone) || 0) + tcCalls(r.name);
    const id = idOf(r.name); if (!id) { unmatched.add(norm(r.name)); continue; }
    setF(id, norm(r.name), 'tasks', num(r.tasksDone));
    if (bt != null) setF(id, norm(r.name), 'btasks', bt);
    setF(id, norm(r.name), 'meetings', num(r.meetingsCreated));
    setF(id, norm(r.name), 'arrivals', num(r.meetingsDone));
    if (r.leads != null) setF(id, norm(r.name), 'leads', num(r.leads));
    const t = num(r.tasksDone);
    if (t != null) {
      day.pulse = day.pulse || {};
      const p = day.pulse[id] = day.pulse[id] || [];
      const m = hm2m(b.time);
      if (p.length && p[p.length - 1][0] === m) p[p.length - 1][1] = t; else p.push([m, t]);
      if (p.length > 300) p.splice(0, p.length - 300);
    }
  }
  // ToChat dialer: calls count as tasks (added to Bambi's), and "active" there means the rep is working.
  if (Array.isArray(b.tochat)) {
    day.tc = day.tc || {};
    day.tcActive = day.tcActive || {};
    for (const r of b.tochat) {
      const id = idOf(r.name); if (!id) { unmatched.add(norm(r.name)); continue; }
      const prev = day.tc[id]; day.tc[id] = { calls: num(r.calls), handled: num(r.handled), closings: num(r.closings), status: String(r.status || ''), at: b.time };
      // working in ToChat (Haim 22.12 – Michal was in calls and Johnny said she wasn't connected): any live status, or the call counter moved since the last read
      const st = String(r.status || '').trim(), live = /^פעיל/.test(st) || (!/^(כבוי|מנותק|לא מחובר)/.test(st) && /בשיחה|שיחה|מתקשר|מחייג|חיוג|מטפל|זמינ|ממתינ|מצלצל|תיעוד|סיכום/.test(st)); // ToChat status = '<session> <call state>': 'פעיל (10 דקות) לא פעיל' is connected between calls (22.12)
      const moved = prev && (num(r.calls) || 0) > (+prev.calls || 0);
      day.tcSeen = day.tcSeen || {}; if (st) { const L = day.tcSeen[id] = day.tcSeen[id] || []; if (!L.includes(st.replace(/\(\d+ ?דק(ות|')?\)/g, '').trim())) L.push(st.replace(/\(\d+ ?דק(ות|')?\)/g, '').trim()); if (L.length > 30) L.shift(); } // the raw statuses seen today – to learn new ones
      if (moved) { day.tcMove = day.tcMove || {}; day.tcMove[id] = b.time; }
      if (live || moved) day.tcActive[id] = b.time; else if (!(day.tcMove?.[id] && hm2m(b.time) - hm2m(day.tcMove[id]) <= 15)) delete day.tcActive[id];
    }
  }
  if (b.tochatError) day.tcError = { at: b.time, msg: String(b.tochatError).slice(0, 300) };
  if (b.login) {
    day.login = day.login || {};
    for (const r of b.login) {
      const id = idOf(r.name); if (!id) { unmatched.add(norm(r.name)); continue; }
      day.login[id] = { first: r.first || '', last: r.last || '', work: r.work || '' };
      const w = hm2m(r.work);
      if (w != null && w > 0) setF(id, norm(r.name), 'hours', Math.round(w / 60 * 100) / 100);
    }
  }
  if (Array.isArray(b.cal)) {
    const old = Object.fromEntries((day.cal || []).map(m => [[norm(m.client), m.time || ''].join('|'), m]));
    day.cal = b.cal.map(m => {
      const rep = idOf(m.coord) || '';
      const o = old[[norm(m.client), m.time || ''].join('|')] || {};
      const x = { rep, coordRaw: norm(m.coord), client: norm(m.client), ph5: String(m.phone || '').replace(/\D/g, '').slice(-5), time: m.time || '', type: norm(m.type), src: 'bmby' };
      if (m.mark === 'V') x.arr = 1;
      else if (m.mark === 'X') { x.canc = true; x.arr = 0; }
      if (o.conf != null) x.conf = o.conf;
      return x;
    });
    day.calTime = b.time;
  }
  // End of day: everyone who logged in today has left Bambi (10+ min) and isn't active in ToChat.
  {
    const now = hm2m(b.time), lg = day.login || {}, ids = Object.keys(lg).filter(id => lg[id].first);
    const working = ids.filter(id => { const l = hm2m(lg[id].last); return (l == null || now - l <= 10) || day.tcActive?.[id]; });
    if (ids.length && !working.length && now >= 15 * 60) { if (!day.eod) day.eod = { at: b.time }; }
    else if (working.length && day.eod && !day.eodSent) delete day.eod;
  }
  // Whole calendar range (past + future days) from the print report: one source of truth for V / X.
  const extra = [];
  if (b.calRange && Array.isArray(b.calRange.items) && /^\d{4}-\d{2}-\d{2}$/.test(b.calRange.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(b.calRange.to || '')) {
    const by = {};
    for (const m of b.calRange.items) (by[m.date] = by[m.date] || []).push(m);
    for (let d = b.calRange.from; d <= b.calRange.to; d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) {
      const k = 'days/' + d, doc = d === b.date ? day : (db.docs[k] || { entries: {} });
      const old = Object.fromEntries((doc.cal || []).map(m => [[norm(m.client), m.time || ''].join('|'), m])), oldT = Object.fromEntries((doc.cal || []).filter(m => m.taskId).map(m => [String(m.taskId), m]));
      doc.cal = (by[d] || []).sort((x, y) => (x.time || '').localeCompare(y.time || '')).map(m => {
        const o = (m.taskId && oldT[String(m.taskId)]) || old[[norm(m.client), m.time || ''].join('|')] || {}; // keep a confirmation by taskId too (22.12: confirmations vanished)
        const x = { rep: idOf(m.coord) || '', coordRaw: norm(m.coord), client: norm(m.client), ph5: String(m.phone || '').replace(/\D/g, '').slice(-5), time: m.time || '', type: '', src: 'bmby', created: m.created || '', taskId: m.taskId || '', clientId: m.clientId || '' };
        x.phone = String(m.phone || '').replace(/\D/g, ''); if (m.loc) x.loc = m.loc; if (m.desc) x.desc = m.desc; if (m.home) x.home = 1; if (m.zoom) x.zoom = 1;
        if (Array.isArray(m.users)) x.users = [...new Set(m.users.map(u => idOf(u)).filter(Boolean))]; // everyone on the meeting (agents too)
        if (m.status === 'completed') x.arr = 1; else if (m.status === 'canceled') { x.canc = true; x.arr = 0; }
        if (o.conf != null) x.conf = o.conf;
        return x;
      });
      doc.calTime = b.time; doc.date = d;
      if (d !== b.date) { db.docs[k] = doc; extra.push(k); }
    }
  }
  day.robotUnmatched = [...unmatched];
  day.date = b.date; day.updatedAt = Date.now(); day.updatedTime = b.time; day.robotAt = b.time;
  db.docs[key] = day;
  if (b.leadsList && b.leadsList.date && Array.isArray(b.leadsList.rows)) { db.docs['leadslist/' + b.leadsList.date] = { at: asOf, rows: b.leadsList.rows.slice(0, 400) }; extra.push('leadslist/' + b.leadsList.date); }
  if (b.newLeads && typeof b.newLeads === 'object') { db.docs['newleads/prev'] = db.docs['newleads/latest'] || null; db.docs['newleads/latest'] = { at: asOf, total: +b.newLeads.total || 0, listed: +b.newLeads.listed || 0, bySource: (b.newLeads.bySource || []).slice(0, 40), byUser: (b.newLeads.byUser || []).slice(0, 40), off: (b.newLeads.off || []).slice(0, 100), cids: (b.newLeads.cids || []).slice(0, 500), fixed: (b.newLeads.fixed || []).slice(0, 100) }; extra.push('newleads/latest', 'newleads/prev'); }
  for (const c of Array.isArray(b.campaigns) ? b.campaigns : []) { // Bambi "יחסי המרה" report, per month
    if (!/^\d{4}-\d{2}$/.test(c.month || '') || !Array.isArray(c.rows)) continue;
    db.docs['campaigns/' + c.month] = { at: asOf, range: String(c.range || '').slice(0, 40), rows: c.rows.slice(0, 80) }; extra.push('campaigns/' + c.month);
  }
  return { status: 200, body: { ok: true, unmatched: [...unmatched], eod: !!day.eod }, changed: [key, ...extra] };
}
