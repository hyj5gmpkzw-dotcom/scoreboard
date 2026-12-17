// One "נפלו בין הכיסאות" report (Haim 16.12): every other work day (from Thu 17.12, no Fri/Sat).
// Meetings that took place with a file not in order (agents) + leads with no future task / 🔴 red tasks (everyone holding leads).
// Managers (Haim, Ido, Ben Reuveni) get headlines; agents get both parts; coordinators get only their leads.
import { isAgent } from './johnny.mjs';
const dm = d => `${d.slice(8, 10)}.${d.slice(5, 7)}`;
const first = n => String(n || '').trim().split(/\s+/)[0];
const fem = n => /^(ימית|מאי|מיכל)$/.test(first(n));
const norm = s => String(s || '').replace(/["'׳״]/g, '').replace(/\s+/g, ' ').trim();
const MGR = /^(בן ראובני|עידו|חיים|אייל|יבגני)/;
const taskD = t => { const m = /(\d{1,2})\/(\d{1,2})/.exec(t || ''); return m ? `${m[1].padStart(2, '0')}.${m[2].padStart(2, '0')}` : ''; };
const ph5 = p => String(p || '').replace(/\D/g, '').slice(-7);

export function repOf(docs, holder) {
  const reps = Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.name).map(([k, r]) => ({ id: k.slice(5), ...r })); // inactive too, so "בן ראובני" never falls to "בן בן" (17.12)
  const h = norm(String(holder || '').split(',')[0]); if (!h) return null; // "בן ראובני, קובי ולך" -> the first holder
  const ex = reps.find(r => norm(r.name) === h); if (ex) return ex;
  if (h.includes(' ')) return null; // a full name that is not a rep – never guess by first name
  const c = reps.filter(r => first(r.name) === h); return c.length === 1 ? c[0] : null;
}
const leadLine = (x, i) => `${i + 1}. *${x.name}* · ${x.status || '—'}${x.red ? ` · 🔴 משימה אדומה${taskD(x.task) ? ' ' + taskD(x.task) : ''}` : ' · אין משימה'}`;
export function leadsMsg(name, leads, alone = true) {
  const G = (a, b) => fem(name) ? b : a, red = leads.filter(x => x.red).length;
  return [...(alone ? [`היי ${first(name)} 👋`, ''] : []), `📇 *לידים שנפלו בין הכיסאות – ${leads.length}*`, red ? `(מתוכם 🔴 ${red} משימות אדומות)` : '', '',
    ...leads.slice(0, 25).map(leadLine), ...(leads.length > 25 ? [`…ועוד ${leads.length - 25}`] : []), '',
    `📌 ${G('תקבע', 'תקבעי')} לכל ליד משימה עתידית בבמבי (או ${G('תכתוב', 'תכתבי')} לי כאן ואני אעדכן) 🙏`].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
}
export function meetMsg(name, items, alone = true) {
  const G = (a, b) => fem(name) ? b : a;
  return [...(alone ? [`היי ${first(name)} 👋`, '🔒 *בקשה אישית מחיים ובן ראובני*', ''] : []), `🗂️ *תיקי פגישות לא מסודרים – ${items.length}*`, '',
    ...items.flatMap((x, i) => [`${i + 1}. *${x.client}* · פגישה ${dm(x.date)}`, `      ⚠️ ${x.issues.join(' · ')}`]), '',
    `✍️ ${G('תכתוב', 'תכתבי')} לי כאן בקצרה מה קורה עם כל לקוח (אפשר גם הקלטה 🎙️) – ואני אעדכן בבמבי`].join('\n');
}

export function compose(docs, per, fallen, today) {
  const list = fallen?.list || [], byRep = new Map(), unknown = {};
  for (const x of list) { const r = repOf(docs, x.user); if (r && !MGR.test(r.name)) { if (!byRep.has(r.id)) byRep.set(r.id, { rep: r, leads: [] }); byRep.get(r.id).leads.push(x); } else unknown[x.user || 'ללא'] = (unknown[x.user || 'ללא'] || 0) + 1; }
  // "גם וגם": a client from a meeting file that is not in order who is also a lead with no future task
  const meetCl = Object.values(per || {}).flat(), both = [];
  for (const m of meetCl) { const hit = list.find(l => (m.clientId && l.cid && String(l.cid) === String(m.clientId)) || norm(l.name) === norm(m.client)); if (hit && !both.some(b => b.client === m.client)) both.push({ ...m, lead: hit }); }
  const out = [];
  const agentsSeen = new Set();
  for (const [name, items] of Object.entries(per || {})) { const r = Object.entries(docs).find(([k, v]) => k.startsWith('reps/') && v.name === name); if (!r || !r[1].phone) continue;
    const leads = byRep.get(r[0].slice(5))?.leads || []; agentsSeen.add(r[0].slice(5));
    out.push({ phone: r[1].phone, name, items, text: [`היי ${first(name)} 👋`, '🔒 *בקשה אישית מחיים ובן ראובני*', '🪑 *נפלו בין הכיסאות*', '', meetMsg(name, items, false), ...(leads.length ? ['', '━━━━━━━━━━', '', leadsMsg(name, leads, false)] : []), '', '🙏 תודה!'].join('\n') }); }
  for (const [id, { rep, leads }] of byRep) { if (agentsSeen.has(id) || !rep.phone) continue;
    out.push({ phone: rep.phone, name: rep.name, items: [], text: isAgent(rep) ? [`היי ${first(rep.name)} 👋`, '🪑 *נפלו בין הכיסאות*', '', leadsMsg(rep.name, leads, false)].join('\n') : leadsMsg(rep.name, leads) }); }
  // managers – headlines
  const badMeet = meetCl.length, red = list.filter(x => x.red).length;
  const st = (fallen?.byStatus || []).slice(0, 6).map(([s, n]) => `${n} ${s}`).join(' · ');
  const holders = [...byRep.values()].sort((a, b) => b.leads.length - a.leads.length).map(({ rep, leads }) => {
    const c = {}; for (const l of leads) c[l.status || 'ללא'] = (c[l.status || 'ללא'] || 0) + 1; const r = leads.filter(l => l.red).length;
    return `• ${first(rep.name)}${rep.name.split(' ').length > 1 && first(rep.name) === 'בן' ? ' ' + rep.name.split(' ')[1] : ''} – ${leads.length} (${Object.entries(c).sort((a, b) => b[1] - a[1]).map(([s, n]) => `${n} ${s}`).join(', ')})${r ? ` · 🔴${r}` : ''}`; });
  const mgr = [`🪑 *נפלו בין הכיסאות – ${dm(today)}*`, '',
    `🗂️ *פגישות שהתקיימו – תיק לא מסודר: ${badMeet}*`, ...Object.entries(per || {}).map(([n, it]) => `• ${first(n)}${first(n) === 'בן' ? ' ' + (n.split(' ')[1] || '') : ''} – ${it.length}`), '',
    `📇 *לידים בלי משימה עתידית: ${fallen ? fallen.noFuture : '—'}*${red ? ` (🔴 ${red} אדומות)` : ''}`, st ? `לפי סטטוס: ${st}` : '', '', '*מי מחזיק:*', ...holders,
    ...Object.entries(unknown).map(([u, n]) => `• ${u} – ${n}`), '',
    `🔁 *גם וגם: ${both.length}*${both.length ? ' ← הכי דחוף' : ''}`, ...both.slice(0, 8).map(b => `• ${b.client} – פגישה ${dm(b.date)} → ${b.lead.user || '?'}, ${b.lead.status || ''}${b.lead.red ? ' 🔴' : ''}`), '',
    `📤 נשלח אישית ל: ${out.map(o => first(o.name) + (first(o.name) === 'בן' ? ' ' + (o.name.split(' ')[1] || '') : '')).join(', ') || '—'}`].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
  return { mgr, out };
}
