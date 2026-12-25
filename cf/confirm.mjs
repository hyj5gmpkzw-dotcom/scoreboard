// Haim 16.12 – arrival confirmations and corrections from coordinators/agents:
// 1. "time + name + מאושר/אישר/✅" = the client confirmed THE EXISTING meeting -> mark "אישר הגעה" (never a task)
// 2. "לא משימה / טעות / לא זה" = refers to Johnny's last action in this chat -> undo it in Bambi, do the right thing, no questions
// 3. truly unclear -> buttons with the rep's upcoming meetings (never a free-text question)
// 4. after a correction -> short message to the rep + a short report to the managers
const CONF = /(✅|☑️|✔️|מאושר|מאושרת|אישר|אישרה|אישור הגעה|מאשר הגעה|מאשרת הגעה)/;
const NEG = /(לא\s+(אישר|אישרה|מאושר|מאושרת|מגיע|מגיעה)|ביטל|ביטלה|לא יגיע|לא תגיע)/;
const CORR = /(^|\s)(לא משימה|זה לא משימה|טעות|לא זה|לא נכון|לא התכוונתי|תבטל את זה|לא ביקשתי משימה)(\s|[.!,]|$)/;
const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const DN = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const when = (d, today) => d === today ? 'היום' : d === addD(today, 1) ? 'מחר' : 'יום ' + DN[new Date(d + 'T12:00:00Z').getUTCDay()];
const norm = x => String(x || '').replace(/[יו'"׳״\-]/g, '').replace(/\s+/g, ' ').trim();
const mine = (m, rep) => m.rep === rep.id || (m.users || []).includes(rep.id);

function upcoming(docs, rep, today, days = 2) {
  const out = [];
  for (let i = 0; i <= days; i++) { const d = addD(today, i); for (const m of docs['days/' + d]?.cal || []) if (!m.canc && mine(m, rep)) out.push({ ...m, date: d }); }
  return out;
}
export function matchLine(line, list) {
  const L = norm(line), t = (line.match(/\b(\d{1,2})[:.](\d{2})\b/) || []);
  const time = t[1] ? `${t[1].padStart(2, '0')}:${t[2]}` : '';
  const byName = list.filter(m => { const w = norm(m.client).split(' ').filter(x => x.length > 1); return w.length && (w.every(x => L.includes(x)) || (w[0].length > 2 && L.includes(w[0]) && (!time || m.time === time))); });
  if (byName.length === 1) return byName[0];
  if (byName.length > 1 && time) { const x = byName.filter(m => m.time === time); if (x.length === 1) return x[0]; }
  if (!byName.length && time) { const x = list.filter(m => m.time === time); if (x.length === 1) return x[0]; }
  return null;
}
// Haim 25.12: every arrival confirmation is documented in the client's Bambi file as a task marked done ("אישר הגעה לג'וני / למתאם – פגישה ביום … בשעה …")
export async function confNote(store, m, by) {
  if (!m || !m.taskId || !m.clientId || await store.get('confnote:' + m.taskId)) return; await store.put('confnote:' + m.taskId, Date.now());
  const D = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][new Date(m.date + 'T12:00:00Z').getUTCDay()], dd = m.date.split('-').reverse().join('.');
  const j = (await store.get('bambi:jobs')) || []; j.push({ id: Date.now().toString(36) + String(m.taskId).slice(-4) + 'cn', status: 'pending', at: new Date().toISOString(), action: 'done-note', clientId: m.clientId, client: m.client, repName: 'חיים', subject: 'אישור הגעה', text: `אישר הגעה ל${by || "ג'וני"} – פגישה ביום ${D} ${dd} בשעה ${m.time}` });
  await store.put('bambi:jobs', j.slice(-200));
}
export async function markConf(store, m, by) {
  try { await confNote(store, m, by); } catch (e) {}
  const k = 'doc:days/' + m.date, day = await store.get(k), x = day?.cal?.find(y => y.taskId === m.taskId);
  if (x) { x.conf = 1; await store.put(k, day); }
  const inv = await store.get('inv:' + m.taskId); if (inv) { inv.conf = inv.conf || Date.now(); await store.put('inv:' + m.taskId, inv); }
  if (m.taskId) await store.put('conf:' + m.taskId, Date.now()); // durable – survives calendar refreshes
}
async function report(env, docs, send, text) {
  const c = docs['config/main'] || {}, ben = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && /^בן ראובני/.test(r.name || ''))?.[1]?.phone;
  for (const p of [...new Set([c.mgrPhone, c.idoPhone, ben].filter(Boolean))]) await send(p, text);
}

export async function confirmFlow({ env, docs, store, chat, text, rep, send, now }) {
  const today = now.date, ck = 'pick:' + chat;
  // 3b. answer to the buttons
  const pick = await store.get(ck);
  if (pick && Date.now() - pick.at < 6 * 36e5 && /^\s*[1-3]\s*$/.test(text)) {
    const m = pick.items[+text.trim() - 1]; await store.delete(ck); if (!m) return null;
    await markConf(store, m, String(rep?.name || '').split(' ')[0] || 'המתאם'); await setLast(store, chat, { kind: 'conf', items: [m] });
    return `✅ סימנתי אישור הגעה\n\n👤 *${m.client}*\n📅 ${when(m.date, today)} ${+m.date.slice(8)}.${+m.date.slice(5, 7)} בשעה ${m.time}`;
  }
  // 2. correction of Johnny's last action
  if (CORR.test(text)) {
    const last = await store.get('lastact:' + chat); if (!last || Date.now() - last.at > 6 * 36e5) return null;
    const undone = [], marked = [];
    if (last.kind === 'tasks') {
      const jobs = (await store.get('bambi:jobs')) || [];
      for (const it of last.items) {
        const pj = jobs.find(j => j.id === it.job && j.status === 'pending');
        if (pj) pj.items = (pj.items || []).filter(i => i.clientId !== it.clientId);
        else if (it.date) jobs.push({ id: Date.now().toString(36) + 'ux' + it.clientId, status: 'pending', at: new Date().toISOString(), action: 'agent-tasks', chat: '', agentName: rep.name, agentId: rep.id,
          items: [{ client: it.client, clientId: it.clientId, meetTaskId: it.meetTaskId, note: `בוטל – ${rep.name} כתב שזו לא הייתה משימה (${String(text).slice(0, 60)})`, closeOnly: true, closeMatch: `${it.date.slice(8, 10)}/${it.date.slice(5, 7)}/${it.date.slice(2, 4)} ${it.time || '12:00'}` }] });
        undone.push(`${it.client} – משימה ל-${+it.date.slice(8)}.${+it.date.slice(5, 7)} ${it.time || ''}`.trim());
      }
      await store.put('bambi:jobs', jobs.slice(-200));
      // the right action: it was an arrival confirmation -> mark the existing meeting
      if (CONF.test(last.text || '') || CONF.test(text)) {
        const list = upcoming(docs, rep, today);
        for (const it of last.items) { const m = list.find(x => String(x.clientId) === String(it.clientId)) || matchLine(it.client, list); if (m) { await markConf(store, m, String(rep?.name || '').split(' ')[0] || 'המתאם'); marked.push(m); } }
      }
      await store.delete('af:last:' + chat);
    } else if (last.kind === 'conf') {
      for (const m of last.items) { const k = 'doc:days/' + m.date, day = await store.get(k), x = day?.cal?.find(y => y.taskId === m.taskId); if (x) { delete x.conf; await store.put(k, day); } undone.push(`${m.client} – אישור הגעה`); }
    }
    await store.delete('lastact:' + chat);
    if (!undone.length) return null;
    const L = ['👌 תיקנתי', '', ...undone.map(u => `✖️ ביטלתי: ${u}`), ...marked.map(m => `✅ סימנתי אישור הגעה: *${m.client}* – ${when(m.date, today)} ${m.time}`)];
    await report(env, docs, send, [`🔧 *תיקון אצל ${rep.name}*`, `💬 "${String(text).slice(0, 80)}"`, ...undone.map(u => `✖️ בוטל: ${u}`), ...marked.map(m => `✅ סומן אישור הגעה: ${m.client} – ${when(m.date, today)} ${m.time}`)].join('\n'));
    return L.join('\n');
  }
  // 1. arrival confirmations (one per line)
  text = String(text).split('\n\n(✅ חיים מרקו אישר')[0]; // 23.12: Haim's approval note ("אישר") is not the client confirming
  if (/[?？]/.test(text) || /(מספר|טלפון|נייד|תיק)\s*(של|ל)/.test(text)) return null; // a question / a phone or file request is never a confirmation (23.12)
  if (!CONF.test(text) || NEG.test(text)) return null;
  const list = upcoming(docs, rep, today), lines = text.split('\n').map(x => x.trim()).filter(Boolean), hit = [], miss = [];
  for (const ln of lines.length ? lines : [text]) { if (!CONF.test(ln) && lines.length > 1) continue; const m = matchLine(ln, list); if (m && !hit.some(h => h.taskId === m.taskId)) hit.push(m); else if (!m) miss.push(ln); }
  if (!hit.length) { // "יש כבר פגישה, רק היא אישרה" – the client is in her last messages (Yamit 17:35: "Katya 9:30")
    const conv = ((await store.get('c2:' + chat)) || []).filter(x => x.r === 'u' && Date.now() - x.at < 60 * 60e3).slice(-5, -1).reverse();
    for (const x of conv) { const m = matchLine(x.t, list); if (m) { hit.push(m); miss.length = 0; break; } }
  }
  if (!hit.length) { // "פגישה מאושרת" right after Johnny named one client ("⏳ פבל טיטוב עדיין לא אישר/ה…") – Yasha 16.12
    const mine = ((await store.get('c2:' + chat)) || []).filter(x => x.r === 'j' && Date.now() - x.at < 60 * 60e3).slice(-3).reverse();
    for (const x of mine) { const ms = [...new Map(String(x.t).split('\n').map(l => matchLine(l.replace(/\d{1,2}[:.]\d{2}/g, ''), list)).filter(Boolean).map(m => [m.taskId, m])).values()];
      if (ms.length === 1) { hit.push(ms[0]); miss.length = 0; break; } if (ms.length > 1) break; }
  }
  if (hit.length) {
    for (const m of hit) await markConf(store, m, String(rep?.name || '').split(' ')[0] || 'המתאם');
    await setLast(store, chat, { kind: 'conf', items: hit, text });
    return [`✅ סימנתי אישור הגעה`, '', ...hit.map(m => `👤 *${m.client}* – ${when(m.date, today)} ${m.time}`), ...(miss.length ? ['', `🤔 לא מצאתי פגישה עבור: ${miss.map(x => `"${x.slice(0, 40)}"`).join(', ')}`] : [])].join('\n');
  }
  // 3. unclear – buttons with the upcoming unconfirmed meetings (only when it really looks like a confirmation: a time or ✅)
  if (!/\d{1,2}[:.]\d{2}|✅|☑️|✔️/.test(text)) return null;
  const cands = list.filter(m => !m.conf).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).slice(0, 3);
  if (!cands.length) return null;
  await store.put(ck, { at: Date.now(), items: cands });
  return [`🤔 איזו פגישה אישרה הגעה?`, '', ...cands.map((m, i) => `${i + 1}. ${m.time} ${m.client.slice(0, 14)}${m.date !== today ? ' (' + when(m.date, today) + ')' : ''}`)].join('\n');
}
export async function setLast(store, chat, o) { await store.put('lastact:' + chat, { at: Date.now(), ...o }); }
