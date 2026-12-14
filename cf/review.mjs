// Every other work day (Sun–Thu) at 12:00: go over the files of meetings that took place in the last 14 days.
// Per agent: files with no meeting summary, no follow-up task, an empty task, or an open task whose date passed.
// Each agent gets one message ("בקשה אישית מחיים ובן ראובני 🔒 – טיפול דחוף"), Haim & Ben get a summary.

const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay();
const dm = d => `${+d.slice(8, 10)}.${+d.slice(5, 7)}`;
const first = s => String(s || '').split(' ')[0];
const fem = n => /^(ימית|מאי|מיכל)$/.test(first(n));
const CLOSED = /נחתם חוזה|לא מעוניין|לא רלוונטי|חשוד כמרגל|מרגל|רכש אצלנו/;

// list of meetings to check (from the stored calendar)
export function reviewList(docs, today) {
  const out = [];
  for (let d = addD(today, -14); d < today; d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || [])
    if (m.arr === 1 && m.taskId && m.clientId) out.push({ date: d, time: m.time, client: m.client, taskId: m.taskId, clientId: m.clientId, rep: m.rep, users: m.users || [] });
  return out;
}

// "OPEN 1 13/12/26 בן בן text… 16/12/26 16:00"
function parseRow(r, names) {
  const m = /^(OPEN )?\d+ (\d\d)\/(\d\d)\/(\d\d) (.*?)(?: (\d\d)\/(\d\d)\/(\d\d)(?: (\d\d:\d\d))?)?$/.exec(r); if (!m) return null;
  let body = m[5];
  for (let i = 0; i < 4; i++) { const n = names.find(n => body.startsWith(n)); if (!n) break; body = body.slice(n.length).replace(/^[ ,]+/, ''); }
  return { open: !!m[1], created: `20${m[4]}-${m[3]}-${m[2]}`, due: m[6] ? `20${m[8]}-${m[7]}-${m[6]}` : '', text: body.trim() };
}

export function analyze(docs, results, today) {
  const reps = Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, r]) => ({ id: k.slice(5), ...r }));
  const names = [...reps.map(r => r.name).filter(Boolean), 'בן ראובני', 'עידו תורג׳מן', 'חיים מרקו'].sort((a, b) => b.length - a.length);
  const byName = n => reps.find(r => r.name === n);
  const per = {}; // agent name -> issues
  for (const x of results) {
    if (CLOSED.test(x.status || '')) continue;
    const rows = (x.rows || []).map(r => parseRow(r, names)).filter(Boolean);
    const after = rows.filter(r => r.created >= x.date && !(r.due === x.date && r.text === String(x.message || '').replace(/\s+/g, ' ').trim()));
    const summary = after.some(r => r.text.replace(/[^\u0590-\u05FFa-z]/gi, '').length >= 25 && !/^לתעד בבקשה/.test(r.text));
    const open = rows.filter(r => r.open);
    const overdue = open.filter(r => r.due && r.due < today), empty = open.filter(r => r.text.replace(/[^\u0590-\u05FFa-z]/gi, '').length < 4);
    const issues = [];
    if (!summary) issues.push('אין סיכום פגישה בתיק');
    if (!open.length) issues.push('אין משימת המשך');
    else if (overdue.length) issues.push(`משימת ההמשך פתוחה ותאריכה עבר (${overdue.map(r => dm(r.due)).join(', ')})`);
    if (open.length && empty.length && !overdue.some(r => empty.includes(r))) issues.push('משימת ההמשך ריקה');
    if (overdue.some(r => empty.includes(r))) issues[issues.length - 1] += ' – והיא ריקה';
    if (!issues.length) continue;
    // who handles it: the file's owner if he is on the team, else the agent on the meeting, else the coordinator
    const agentOnMeeting = (x.users || []).filter(u => u !== x.rep).map(u => docs['reps/' + u]?.name).find(Boolean);
    const owner = agentOnMeeting || (x.owners || []).map(o => o.name).find(n => byName(n)) || docs['reps/' + x.rep]?.name;
    if (!owner) continue;
    (per[owner] = per[owner] || []).push({ client: x.client, date: x.date, issues });
  }
  return { per, reps: Object.fromEntries(reps.map(r => [r.name, r])) };
}

export function agentMsg(name, items) {
  const f = fem(name), G = (a, b) => f ? b : a;
  return [`היי ${first(name)} 🚨`, '*בקשה אישית מחיים ובן ראובני 🔒 – טיפול דחוף*', '',
    `עברנו על התיקים של הפגישות מהשבועיים האחרונים. ${items.length === 1 ? 'יש תיק אחד שלך' : `יש ${items.length} תיקים שלך`} שצריך לסדר היום:`, '',
    ...items.map((x, i) => `${i + 1}. *${x.client}* (פגישה ${dm(x.date)}) – ${x.issues.join('; ')}.`), '',
    `אנא ${G('תרשום', 'תרשמי')} סיכום פגישה בכל תיק ${G('ותקבע', 'ותקבעי')} משימת מעקב עם תאריך ותוכן ✍️`, `${G('תעדכן', 'תעדכני')} אותי כאן כשסיימת 🙏`].join('\n');
}

// due: Sun–Thu, 12:00–13:00, every second work day
export async function reviewDue(st, date, time) {
  if (dow(date) > 4 || time < '12:00' || time > '13:00') return false;
  const last = await st.get('review:last'); if (last === date) return false;
  if (last) { let n = 0; for (let d = addD(last, 1); d <= date; d = addD(d, 1)) if (dow(d) <= 4) n++; if (n < 2) return false; }
  return true;
}
