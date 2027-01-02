// Cloudflare Worker for the scoreboard: serves ./public and the /api endpoints.
// Data lives in one Durable Object (SQLite-backed, free plan), one storage key per document ("doc:<path>").
import { DurableObject } from 'cloudflare:workers';
import { applyIngest } from './ingest-core.mjs';
import * as J2 from './johnny2.mjs';
const mobileOf = c => String(c).replace(/@c\.us$/, '').replace(/^972/, '0');
const OUTCAP = new Map(); // Johnny 2 shadow: what old Johnny sent to the chat being handled
import { handle as johnny, boardCaption } from './johnny.mjs';
import { runSchedule } from './schedule.mjs';
import { assist, jobResult, approvalText } from './assist.mjs';
import { docsFlow, docsResult, startDocs } from './docs.mjs';
import { understand, answer } from './brain.mjs';

const okPath = p => typeof p === 'string' && /^(config|reps|days)\/[^/]+$/.test(p);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function tokenFor(env, c) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode((env.TOKEN_SECRET || 'scoreboard') + ':' + c), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('admin'));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const isAdmin = async (req, env) => !!env.ADMIN_CODE && req.headers.get('x-auth') === await tokenFor(env, env.ADMIN_CODE);

// ---- WhatsApp via Green API (secrets GREEN_ID, GREEN_TOKEN; optional GREEN_URL) ----
const mgrTargets = (docs, list) => { const g = (docs['config/main'] || {}).mgrGroup; return g ? [g] : [...new Set(list.filter(Boolean))]; }; // management messages go to the managers' group when set
const MGR_INTRO = 'היי 👋 מעכשיו לא אטריד אתכם בפרטי בנושא העדרויות.\nאודיע כאן על כל יציאה מהמערכת וחזרה לעבודה (בימים א׳–ה׳, 08:30–18:30),\nוב־18:30 אעדכן סיכום: כמה זמן נעדר כל עובד בסה״כ.\n– ג׳וני 🤖';
const waChat = to => { to = String(to || '').trim(); if (/@[cg]\.us$/.test(to)) return to; let d = to.replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2); if (d.startsWith('0')) d = '972' + d.slice(1); return d.length >= 11 ? d + '@c.us' : ''; };
// "…\n1. כן\n2. לא" -> header + body + up to 3 big reply buttons (ids "1".."3", so every existing flow keeps working)
// The robot's key: the Cloudflare secret, or a second key Haim makes from WhatsApp for a new robot computer (16.12, home PC down)
async function robotOk(k, env, db) { if (!k) return false; if (env.ROBOT_TOKEN && k === env.ROBOT_TOKEN) return true; const t2 = await db.robotKey2(); return !!t2 && k === t2; }
// Haim 27.12: Shmulik is blocked from Johnny (both directions) today until 19:00 Israel time; opens by itself (Yasha and Ben Ben released 10:18)
const fmtDayW = d => `יום ${['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][new Date(d + 'T12:00:00Z').getUTCDay()]} ${d.slice(8, 10)}.${d.slice(5, 7)}`;
const BLOCK_UNTIL = Date.parse('2026-12-27T19:00:00+02:00'), BLOCK_MSG = 'בהוראת חיים אתם חסומים למערכת במבי וגוני עד מחר🔒\nהמשך יום טוב.';
const isBlockedRep = r => { const n = String(r?.name || '').trim().replace(/\s+/g, ' '); return n.split(' ')[0] === 'שמוליק'; };
const blockedIn = (docs, chatId) => Date.now() < BLOCK_UNTIL && Object.entries(docs || {}).some(([k, r]) => k.startsWith('reps/') && r?.phone && waChat(r.phone) === chatId && isBlockedRep(r));
async function blockedOut(chatId) { if (Date.now() >= BLOCK_UNTIL || !J2.hasStore()) return false; try { return blockedIn(await J2.miniDocs(), chatId); } catch (e) { return false; } }
const offerId = it => (it.id ||= Date.now().toString(36) + Math.random().toString(36).slice(2, 6), it.id);
async function sendOffer(env, chat, it) { // Haim 21.12: every approval carries its own buttons (ok_<id> / no_<id>) – a tap can never run a different request
  if (await blockedOut(waChat(chat))) return { ok: false, error: 'blocked' };
  const id = offerId(it), ap = it.kind === 'approve';
  try { const r = await fetch(`${greenBase(env)}/sendInteractiveButtonsReply/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chatId: waChat(chat), body: String(it.q).slice(0, 1000), footer: 'לחץ על אחת האפשרויות 👇', buttons: [{ buttonId: 'ok_' + id, buttonText: it.labels?.[0] || (ap ? '✅ מאושר' : '✅ כן') }, { buttonId: 'no_' + id, buttonText: it.labels?.[1] || (ap ? '❌ לא מאושר' : '❌ לא') }] }) });
    const j = await r.json().catch(() => ({})); if (r.ok && j.idMessage) return { ok: true }; } catch (e) {}
  return waSend0(env, chat, offerText(it));
}
const offerText = it => it.labels ? `${it.q}\n\n1. ${it.labels[0]}\n2. ${it.labels[1]}` : it.kind === 'approve' ? `${it.q}\n\n1. ✅ מאושר\n2. ❌ לא מאושר` : `${it.q}\n\n1. כן\n2. לא`;
async function runOffer(env, store, docs, chat, it) {
  if (it.kind === 'ndaresend') return ndaSend(env, store, { ...it.data, chat: it.data.chat || chat });
  if (it.kind === 'phonegrant') { const d = it.data; await store.put('bambi:jobs', [...((await store.get('bambi:jobs')) || []), { id: Date.now().toString(36) + 'pg', status: 'pending', at: new Date().toISOString(), action: 'client-file', mode: 'phone', grant: true, chat: d.chat, q: d.name, fileName: d.name, repName: d.repName }].slice(-200));
    return waSend(env, chat, `👍 שולח ל${String(d.repName).split(' ')[0]} את הטלפון של *${d.name}* (תוך כמה דקות)`); }
  if (it.kind === 'getj') { const d = it.data, D = (await store.get('get:day:' + d.date)) || { sent: [] }; Object.assign(D, { approved: true, queue: d.list }); await store.put('get:day:' + d.date, D);
    return waSend(env, chat, `👍 GET ג'וני מתחיל – אחד בכל שעה (${d.list.length} היום). אתה וגולן תקבלו עדכון על כל תגובה 🚕`); }
  if (it.kind === 'sohar') { const d = it.data, D = (await store.get('sohar:day:' + d.date)) || { sent: [] }; Object.assign(D, { proj: d.proj, approved: true, queue: d.list }); await store.put('sohar:day:' + d.date, D);
    return waSend(env, chat, `👍 מתחיל – אחד בכל שעה (${d.list.length} היום) ומעדכן אותך על כל תגובה 🤝`); }
  const d = it.data || {};
  if (it.kind === 'remind') { const r = (await store.get('reminders')) || []; r.push({ at: d.at, chat, text: d.text }); await store.put('reminders', r); return waSend(env, chat, d.ok || '⏰ סגור, אזכיר לך'); }
  if (it.kind === 'msg') return waSend(env, chat, d.text);
  if (it.kind === 'approve') { // Haim pressed "מאושר" on an employee's request -> it runs as that employee's request, approved (19.12)
    { const pm = /(?:מספר|טלפון|נייד)\s+של\s+(.+?)\s*[?.!]*$/.exec(String(d.text || '').trim()); if (pm) { // approved phone request -> the robot sends the phone from Bambi to the employee (23.12)
      await store.put('bambi:jobs', [...((await store.get('bambi:jobs')) || []), { id: Date.now().toString(36) + 'pa', status: 'pending', at: new Date().toISOString(), action: 'client-file', mode: 'phone', grant: true, chat: d.repChat, q: pm[1], fileName: pm[1], repName: d.repName || d.repFirst }].slice(-200));
      await waSend(env, d.repChat, `✅ חיים אישר – שולח לך את הטלפון של *${pm[1]}* (תוך כמה דקות) 📞`); return waSend(env, chat, `👍 שולח ל${d.repFirst} את הטלפון של *${pm[1]}* (תוך כמה דקות)`); } }
    await waSend(env, d.repChat, `✅ חיים אישר את הבקשה שלך:\n"${String(d.text).slice(0, 300)}"\nמטפל בזה עכשיו ⏳`);
    await waSend(env, chat, `👍 מבצע את הבקשה של ${d.repFirst} באישורך – ${d.repFirst} מקבל/ת עדכון`);
    const sb = { typeWebhook: 'incomingMessageReceived', idMessage: 'appr-' + Date.now(), timestamp: Math.floor(Date.now() / 1000), senderData: { chatId: d.repChat, sender: d.repChat, senderName: d.repName }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: `${d.text}\n\n(✅ חיים מרקו אישר את הבקשה הזו – לבצע עכשיו בבמבי, בלי לשאול שוב)` } } };
    return waIncoming(env, docs, sb, store);
  }
  if (it.kind === 'todo') { const t = (await store.get('audit:todo')) || []; t.push({ id: Date.now().toString(36), at: Date.now(), text: d.text, st: 'open' }); await store.put('audit:todo', t.slice(-100)); return waSend(env, chat, '📝 אושר – המפקח יתקן את זה הלילה (22:30) ויעדכן אותך מה בוצע 🛠️'); }
  if (it.kind === 'fix') { // daily audit fix Haim approved
    const out = [];
    if (d.task) { const dd = d.date && docs['days/' + d.date]; const m = (dd?.cal || []).find(x => x.taskId === String(d.task)); if (m) { const { markConf } = await import('./confirm.mjs'); await markConf(store, { ...m, date: d.date }); out.push(`✅ סימנתי אישור הגעה – ${m.client}`); } }
    if (d.to && d.text) { const r = await waSend(env, d.to, d.text); out.push(r?.ok ? '📤 נשלח' : '⚠️ השליחה נכשלה'); }
    return waSend(env, chat, out.join('\n') || '👍 בוצע');
  }
  if (it.kind === 'nda') { // same path as the NDA command: Bambi check first (robot), then the signing link
    const o = { phone: d.phone, name: d.name, gush: '', chelka: '', repId: d.repId, repName: d.repName, chat }, tail = d.phone.slice(-9); let hit = null;
    for (const [k, dd] of Object.entries(docs)) { if (!k.startsWith('days/')) continue; for (const m of dd.cal || []) if (m.clientId && String(m.phone || '').replace(/\D/g, '').endsWith(tail)) { hit = { clientId: m.clientId, name: m.client }; break; } if (hit) break; }
    if (hit) return ndaSend(env, store, { ...o, target: hit });
    const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'cc', status: 'pending', at: new Date().toISOString(), action: 'client-check', q: d.phone, chat, purpose: 'first' }); await store.put('bambi:jobs', jobs.slice(-200));
    await store.put('ndap:' + chat, { ...o, step: 'checking', at: Date.now() });
    return waSend(env, chat, `🔎 בודק בבמבי את ${d.name} לפני שליחת ההסכם… (עד כמה דקות)`);
  }
}
const first0 = n => String(n || '').trim().split(/\s+/)[0];
const addDaysIL = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
function toButtons(message) {
  const L = message.split('\n'); let i = L.length; while (i > 0 && !L[i - 1].trim()) i--;
  const opts = []; while (i > 0 && /^\s*[1-3]\s*[.)\-–]\s*\S/.test(L[i - 1])) { opts.unshift(L[i - 1]); i--; }
  if (opts.length < 2 || opts.length > 3) return null;
  const ids = opts.map(o => +/^\s*([1-3])/.exec(o)[1]); if (ids.some((x, k) => x !== k + 1)) return null;
  let head = L.slice(0, i); while (head.length && (!head[head.length - 1].trim() || /תענה רק במספר|תעני רק במספר|ענה רק במספר|(?:^|\s)(?:בחר|בחרי|לבחירה)\s*:?\s*$/.test(head[head.length - 1]))) { if (/תענה|תעני|ענה|בחר/.test(head[head.length - 1])) head[head.length - 1] = head[head.length - 1].replace(/\s*תענ[הי] רק במספר:?|\s*ענה רק במספר:?/, ''); if (!head[head.length - 1].trim()) head.pop(); else break; }
  const labels = opts.map(o => o.replace(/^\s*[1-3]\s*[.)\-–]\s*/, '').replace(/\*/g, '').trim());
  const icon = t => /^(כן|מאשר|לאשר|אשר)/.test(t) ? '✅ ' : /^(לא|ביטול|בטל)/.test(t) ? '❌ ' : '';
  for (let k = 0; k < labels.length; k++) { if (labels[k] === 'כן') labels[k] = 'כן, מאשר'; if (labels[k] === 'לא') labels[k] = 'לא, עצור'; }
  const btn = labels.map((t, k) => { let x = (/^\p{Extended_Pictographic}/u.test(t) ? '' : icon(t)) + t; if ([...x].length > 25) x = [...x].slice(0, 24).join('') + '…'; return { buttonId: String(k + 1), buttonText: x }; });
  let header = ''; if (head.length > 1 && [...head[0]].length <= 60 && !/\d{6,}/.test(head[0])) header = head.shift().replace(/\*/g, '').trim();
  const body = head.join('\n').trim() || header || 'בחר 👇'; if (!head.join('').trim()) header = '';
  return { ...(header ? { header } : {}), body, footer: 'לחץ על אחת האפשרויות 👇', buttons: btn };
}
const BRAND = '[[brand]]', BRAND_IMG = 'https://scoreboard.haimarko-live.workers.dev/brand/derechertz.jpg';
// Johnny promised "I'm passing it to Haim / Ido / the managers" -> it really goes there (Ben Ben 17.12: "לא העברת לי")
const PROMISE = /(מעביר|אעביר|העברתי|מעבירה)\s+(את\s+)?(ה?בקשה\s+|זה\s+|ה?שאלה\s+)?(ל|אל\s+)(חיים|עידו|מנהלים|ההנהלה|בן ראובני)|בדקתי עם (עידו|חיים)|אבדוק עם (עידו|חיים)|אני צריך לבדוק עם (עידו|חיים)/;
async function waSend(env, to, message, quotedMessageId) {
  const r = await waSend0(env, to, message, quotedMessageId);
  try {
    const chatId = waChat(to);
    if (r?.ok && typeof message === 'string' && chatId !== OWNER && chatId.endsWith('@c.us') && PROMISE.test(message)) {
      const db = await J2.miniDocs(), cfg = db['config/main'] || {}, mg = [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone].filter(Boolean).map(waChat);
      if (!mg.includes(chatId)) {
        const rep = Object.entries(db).find(([k, v]) => k.startsWith('reps/') && v.phone && waChat(v.phone) === chatId)?.[1], u = await J2.lastUser(chatId);
        const t = `📨 *${rep?.name || chatId.replace('@c.us', '')}* ביקש/ה:\n"${String(u?.t || '').slice(0, 500)}"\n\n🤖 ג'וני ענה לו/ה שזה מועבר אליכם – מחכה להחלטה שלכם 🙏\n(אפשר לענות לי כאן מה לעשות)`;
        const item = { q: t.replace(/\n\n🤖[\s\S]*$/, '\n\n🤖 ג\'וני ענה לו/ה שזה מחכה לאישור שלך'), kind: 'approve', data: { repChat: chatId, repName: rep?.name || '', repFirst: String(rep?.name || '').split(' ')[0], text: String(u?.t || '').slice(0, 800) } };
        await J2.offerPush(OWNER, item); await sendOffer(env, OWNER, item); // buttons: מאושר / לא מאושר (19.12)
        if (/עידו/.test(message) && cfg.idoPhone) await waSend0(env, cfg.idoPhone, t);
      }
    }
    if (r?.ok && typeof message === 'string' && chatId !== OWNER && chatId.endsWith('@c.us') && !/\n\s*1\.\s/.test(message) && /(כשה(יא|וא) (תענה|יענה|תאשר|יאשר|יחזיר|תחזיר)|מחכה לעדכון|עוד לא אישר|תכתוב לי ואסמן|תכתבי לי ואסמן|תעדכן אותי כש|תעדכני אותי כש)/.test(message)) {
      const w = await J2.waitingMeeting(chatId, message);
      if (w) { const { m } = w, ask = `👇 כש${w.fem ? 'תדברי' : 'תדבר'} עם *${m.client}* (${m.date.slice(8, 10)}.${m.date.slice(5, 7)} ${m.time}) – ${w.fem ? 'לחצי' : 'לחץ'}:\n\n1. ✅ אישר/ה הגעה\n2. ❌ ביטל/ה`;
        await J2.setKV('mst:' + chatId, { m, at: Date.now() }); await waSend0(env, to, ask); }
    }
  } catch (e) {}
  return r;
}
// WhatsApp disappearing messages (Haim 23.12): staff chats 7 days, clients 90 days (an invite sent weeks ahead must stay until the meeting). Haim's own chat never (his GIF is forwarded from it).
async function ephem(env, chatId, force) {
  if (chatId === OWNER || !chatId.endsWith('@c.us')) return; if (!J2.hasStore()) return;
  const docs = await J2.miniDocs(), c = docs['config/main'] || {}, staff = [c.mgrPhone, c.idoPhone, c.partnerPhone, ...Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([, r]) => r.phone)].filter(Boolean).map(waChat).includes(chatId);
  const want = staff ? 604800 : 7776000, k = 'eph:' + chatId; const had = await J2.getKV(k); if (!force && (had === want || (had && had.t && Date.now() - had.t < (had.s === 429 ? 6e5 : 864e5)))) return;
  const r = await fetch(`${greenBase(env)}/setDisappearingChat/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId, ephemeralExpiration: want }) });
  const j = await r.json().catch(() => ({})); await J2.setKV(k, r.ok ? want : { t: Date.now(), s: r.status }); if (!r.ok) await J2.setKV('eph:err', { at: Date.now(), chatId: chatId.slice(-6), s: r.status, j: JSON.stringify(j).slice(0, 200) }); return { ok: r.ok, j };
}
async function waSend0(env, to, message, quotedMessageId) {
  if (typeof message === 'string') message = message.replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'); // names from Bambi come HTML-escaped (ג&#039;ורג')
  if (typeof message === 'string' && !message.includes('\n') && message.length > 110 && !/https?:/.test(message)) message = message.replace(/([.!?…])\s+(?=\S)/g, '$1\n').replace(/\s+–\s+/g, '\n– '); // Haim 15.12: no walls of text
  if (!env.GREEN_ID || !env.GREEN_TOKEN) return { ok: false, error: 'WhatsApp not configured' };
  let chatId = waChat(to); if (!chatId) return { ok: false, error: 'bad number' };
  try { const ra = J2.hasStore() ? (await J2.getKV('reassign:chat')) || {} : {}, x = ra[chatId]; if (x && x.to) { chatId = x.to; if (typeof message === 'string' && !message.startsWith('[[brand]]')) message = `🔁 *במקום ${x.from}:*\n` + message; } } catch (e) {} // Haim 24.12: what was addressed to one employee goes to the one who took over
  try { if (J2.hasStore() && ((await J2.getKV('mute:chats')) || []).includes(chatId)) return { ok: false, error: 'muted' }; } catch (e) {} // Haim: Johnny no longer writes to this chat
  let coName = 'ח.מ דרך ארץ', coImg = BRAND_IMG; // לפקדה ישראל (Haim 27.12): its own logo / name on client messages
  if (typeof message === 'string' && message.startsWith('[[lefkada')) { coName = 'לפקדה ישראל'; coImg = BRAND_IMG.replace('derechertz', 'lefkada'); message = message.startsWith('[[lefkada]]') ? BRAND + message.slice(11) : message.slice(12); }
  if (message !== BLOCK_MSG && await blockedOut(chatId)) return { ok: false, error: 'blocked' };
  try { await ephem(env, chatId); } catch (e) {}
  if (OUTCAP.has(chatId) && typeof message === 'string' && J2.FAIL.test(message)) { OUTCAP.get(chatId).held.push(message); return { ok: true, id: 'held' }; }
  const base = (env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, '');
  if (typeof message === 'string' && message.startsWith(BRAND)) { // client-facing invite / signing request: the Derech Eretz image on top (Haim 16.12)
    message = message.slice(BRAND.length); const bt = toButtons(message);
    const ri = await fetch(`${base}/waInstance${env.GREEN_ID}/sendFileByUrl/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chatId, urlFile: coImg, fileName: coImg.split('/').pop(), ...(bt || message.length > 1000 ? {} : { caption: message }) }) });
    const ji = await ri.json().catch(() => ({}));
    if (ri.ok && ji.idMessage && !bt && message.length <= 1000) { if (chatId.endsWith('@c.us')) { try { await J2.logMsg(chatId, 'j', message); } catch (e) {} } return { ok: true, id: ji.idMessage }; }
    // with buttons (or a long text) the image goes first and the message right under it
  }
  let waze = null; if (typeof message === 'string' && /https:\/\/waze\.com\/ul\/\S+/.test(message) && chatId.endsWith('@c.us')) { // 23.12: always as a navigation button (also the confirmed-client reminder, which has no other buttons)
    waze = message.match(/https:\/\/waze\.com\/ul\/\S+/)[0];
    const r0 = await waSend(env, to, message.replace(/\n?.*Waze.*\n?https:\/\/waze\.com\/ul\/\S+/, '').replace(/\n🚗 \n/, '\n').replace(/\n{3,}/g, '\n\n'), quotedMessageId);
    await fetch(`${base}/waInstance${env.GREEN_ID}/sendInteractiveButtons/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chatId, body: '🚗 ניווט לחניון בר כוכבא 2, בני ברק', footer: coName, buttons: [{ type: 'url', buttonId: '1', buttonText: '🚗 פתח ב-Waze', url: waze }] }) })
      .then(r => r.ok ? r.json() : null).then(j => j?.idMessage ? 1 : fetch(`${base}/waInstance${env.GREEN_ID}/sendMessage/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId, message: '🚗 ניווט ב-Waze לחניון:\n' + waze }) })).catch(() => {});
    return r0;
  }
  if (typeof message === 'string' && !quotedMessageId) { const bt = toButtons(message); if (bt) {
    const rb = await fetch(`${base}/waInstance${env.GREEN_ID}/sendInteractiveButtonsReply/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId, ...bt }) });
    const jb = await rb.json().catch(() => ({}));
    if (rb.ok && jb.idMessage) { if (chatId.endsWith('@c.us')) { try { await J2.logMsg(chatId, 'j', message); if (OUTCAP.has(chatId)) OUTCAP.get(chatId).out.push(message); } catch (e) {} } return { ok: true, id: jb.idMessage, buttons: true }; } } }
  const r = await fetch(`${base}/waInstance${env.GREEN_ID}/sendMessage/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(quotedMessageId ? { chatId, message, quotedMessageId } : { chatId, message }) });
  const j = await r.json().catch(() => ({}));
  if (r.ok && j.idMessage && typeof message === 'string' && chatId.endsWith('@c.us')) { try { await J2.logMsg(chatId, 'j', message); if (OUTCAP.has(chatId)) OUTCAP.get(chatId).out.push(message); } catch (e) {} }
  return r.ok && j.idMessage ? { ok: true, id: j.idMessage } : { ok: false, error: j.message || ('HTTP ' + r.status) };
}
const greenBase = env => `${(env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, '')}/waInstance${env.GREEN_ID}`;
async function waSendFile(env, to, bytes, fileName, caption) {
  const chatId = waChat(to); if (!chatId || !env.GREEN_ID) return { ok: false, error: 'not configured' };
  if (await blockedOut(chatId)) return { ok: false, error: 'blocked' };
  const fd = new FormData(); fd.append('chatId', chatId); fd.append('fileName', fileName); if (caption) fd.append('caption', caption);
  fd.append('file', new Blob([bytes], { type: /\.jpe?g$/.test(fileName) ? 'image/jpeg' : 'image/png' }), fileName);
  const r = await fetch(`${greenBase(env)}/sendFileByUpload/${env.GREEN_TOKEN}`, { method: 'POST', body: fd });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.idMessage ? { ok: true } : { ok: false, error: j.message || 'HTTP ' + r.status };
}
const hm = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };


// ---- Johnny answers on WhatsApp — only to Haim. Messages from anyone else are never acted on; Haim gets a copy. ----
const OWNER = '972528284022@c.us';
const ilNow = () => { const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()); const g = t => f.find(x => x.type === t).value; return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour').replace('24', '00')}:${g('minute')}` }; };
const val = (e, f) => e?.[f]?.v == null ? null : Number(e[f].v);
// View-only team leads (default: Yamit): get disconnect alerts and may ask for calendar / stats, never send.
const viewers = docs => { const names = (docs['config/main'] || {}).viewerNames || ['ימית']; return Object.entries(docs).filter(([k, x]) => k.startsWith('reps/') && x.phone && x.active !== false && names.includes(String(x.name || '').split(' ')[0])).map(([k, x]) => ({ id: k.slice(5), name: x.name, phone: x.phone, chat: waChat(x.phone) })); };
// New reps (Haim 22.12): reps with a phone who never had a day on the board and never got Johnny's intro – no names or phones in code, all from the reps docs.
const newReps = async (docs, s) => { const out = []; for (const [k, r] of Object.entries(docs)) { if (!k.startsWith('reps/') || !r.phone || r.active === false) continue; const id = k.slice(5);
  if (await s.get('intro:rep:' + id)) continue; const hist = Object.entries(docs).some(([d, x]) => d.startsWith('days/') && d < 'days/' + ilNow().date && x.entries && x.entries[id]); if (!hist) out.push({ id, name: r.name || '', phone: r.phone }); } return out; };
const repIntro = first => [`היי ${first} 👋 ברוכים הבאים לדרך ארץ! 🎉`, '', `אני *ג'וני* 🤖 – העוזר הדיגיטלי של המשרד. חיים מרקו בנה אותי כדי שתוכלו להתמקד במה שאתם הכי טובים בו: *לתאם פגישות* 💪`, '',
  '*⚙️ מה אני עושה במהלך היום:*', '📲 שולח ללקוחות זימון ומוודא הגעה – ומעדכן אותך מי אישר ומי לא', '🔄 לקוח רוצה להזיז פגישה? מתאם איתו, מעדכן את במבי, אותך ואת הקבוצה', '📊 מעדכן את לוח התוצאות ומעלה אותו לקבוצה כל שעתיים', '📅 בסוף היום מעלה לקבוצה את יומן הפגישות של מחר', '✍️ שולח הסכמי סודיות לחתימה ומתייק אותם בבמבי', '',
  '*🙋 איך אני יכול לעזור לך:*', '▫️ "מה היומן שלי מחר?"', '▫️ "כמה תיאומים יש לי היום?"', '▫️ "מה המשימות הפתוחות שלי?"', '▫️ פגישה התבטלה או צריך להזיז? תכתבו לי ואטפל', '', 'פשוט שולחים לי הודעה כאן 👇', 'בהצלחה – אתם תותחים! 🚀'].join('\n');
function repDayText(docs, id, date) {
  const d = docs['days/' + date] || {}, e = (d.entries || {})[id], first = String(docs['reps/' + id]?.name || '').split(' ')[0], dd = date.slice(8, 10) + '.' + date.slice(5, 7);
  if (!e) return `📊 *הסיכום היומי שלך – ${dd}*\n\nהיום עוד לא נקלטו אצלי נתונים שלך – מחר בבוקר תופיע/י בלוח התוצאות עם כל המספרים 💪`;
  const bt = val(e, 'btasks') ?? 0, tc = d.tc?.[id]?.calls || 0, m = val(e, 'meetings') || 0, a = val(e, 'arrivals') || 0, ld = val(e, 'leads'), lg = d.login?.[id];
  const rank = Object.entries(d.entries || {}).filter(([r]) => (docs['reps/' + r] || {}).active !== false).map(([r, x]) => [r, val(x, 'meetings') || 0, val(x, 'tasks') || 0]).sort((x, y) => y[1] - x[1] || y[2] - x[2]).findIndex(x => x[0] === id) + 1;
  let nx = date; do { nx = new Date(Date.parse(nx + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10); } while ([5, 6].includes(new Date(nx + 'T12:00:00Z').getUTCDay()));
  const tom = (docs['days/' + nx]?.cal || []).filter(c => c.rep === id && !c.canc).length;
  return [`📊 *הסיכום היומי שלך – ${dd}*`, '', `✅ תיאומים: *${m}*`, `📋 משימות במבי: *${bt}*`, `📞 שיחות טוצ׳אט: *${tc}*`, a ? `🤝 הגעות: *${a}*` : '', ld != null ? `🆕 לידים חדשים: *${ld}*` : '', lg?.first ? `🕘 שעות: ${lg.first}–${lg.last || '?'}` : '', rank ? `🏆 מקום ${rank} בלוח היום` : '', tom ? `📅 מחר ביומן: ${tom} פגישות שקבעת` : '', '', m ? `כל הכבוד ${first}! 👏 מחר ממשיכים 🚀` : `יום ראשון זה תמיד התחלה – מחר ממשיכים 🚀`].filter(x => x !== '').join('\n').replace(/\n(?=\n[^\n]*$)/, '\n');
}
function boardText(docs, date, time) {
  const day = docs['days/' + date]; if (!day) return `אין עדיין נתונים להיום (${date}).`;
  const cfg = docs['config/main'] || {}, off = +(cfg.paceOff || 10), now = hm(time);
  const rows = Object.entries(day.entries || {}).filter(([id]) => (docs['reps/' + id] || {}).active !== false).map(([id, e]) => {
    const lg = day.login?.[id], last = hm(lg?.last), tc = hm(day.tcActive?.[id]);
    const st = !lg?.first && !day.tcActive?.[id] ? 'לא התחבר' : (last != null && now - last > off && !(tc != null && now - tc <= off)) ? `🔴 מנותק מ־${lg.last}` : '🟢';
    return { name: docs['reps/' + id]?.name || e.name, t: val(e, 'tasks') || 0, m: val(e, 'meetings') || 0, a: val(e, 'arrivals') || 0, st };
  }).filter(r => r.st !== 'לא התחבר' || r.t || r.m).sort((x, y) => y.m - x.m || y.t - x.t);
  const T = f => rows.reduce((s, r) => s + r[f], 0);
  return [`📊 לוח תוצאות – ${time} (עדכון אחרון ${day.updatedTime || '—'})`, `צוות: ${T('m')} תיאומים · ${T('a')} הגעות · ${T('t')} משימות`, '',
    ...rows.map((r, i) => `${i + 1}. ${r.name} – ${r.m} תיאומים · ${r.t} משימות${r.a ? ` · ${r.a} הגעות` : ''} ${r.st}`)].join('\n');
}
function calText(docs, date) {
  const L = (docs['days/' + date]?.cal || []).slice().sort((a, b) => (a.time || '').localeCompare(b.time || ''));
  if (!L.length) return 'אין פגישות ביומן להיום.';
  const nm = id => docs['reps/' + id]?.name || '';
  return ['📅 פגישות היום', ...L.map(m => `${m.time} ${m.client} (${nm(m.rep) || m.coordRaw}) – ${m.canc ? '❌ בוטל' : m.arr === 1 ? '✅ הגיע' : '⏳ לוודא הגעה'}`)].join('\n');
}
// Send our NDA signing link. o.target = Bambi client to file into; o.mode 'wa' = deliver the signed copy to the sender on WhatsApp.
async function ndaSend(env, store, o) {
  const E = await import('./esign.mjs'), rec = await E.createSign(store, o);
  const link = `${(await store.get('sign:base')) || 'https://scoreboard.haimarko-live.workers.dev'}/s/${rec.token}`, nm = o.name || '';
  const r = await waSend(env, o.phone, `${BRAND}היי${nm ? ' ' + nm.split(' ')[0] : ''} 😇\nמצורף הסכם הסודיות של ח.מ דרך ארץ לחתימה דיגיטלית.\nלוקח פחות מ־2 דקות – רק להכין צילום של תעודת זהות / דרכון / רישיון נהיגה 🪪\n\n${link}\n\n⏳ הקישור בתוקף לשעה.\nתודה! 🙏`);
  await store.delete('ndap:' + o.chat);
  if (r.ok) { const lg = (await store.get('nda:log')) || []; lg.push({ at: Date.now(), phone: o.phone, name: nm, rep: o.repName || '', token: rec.token }); await store.put('nda:log', lg.slice(-200)); }
  if (!r.ok) return waSend(env, o.chat, '❌ לא הצלחתי לשלוח ללקוח בווטסאפ: ' + (r.error || ''));
  const where = o.mode === 'wa' ? 'ההסכם החתום + צילום התעודה יישלחו אליך לכאן בווטסאפ' : `אעלה לתיק בבמבי${o.target?.name ? ' של ' + o.target.name : ''} את ההסכם החתום + צילום התעודה`;
  return waSend(env, o.chat, `✍️ שלחתי ל${nm || o.phone} הסכם סודיות לחתימה בווטסאפ${o.gush ? ` (גוש ${o.gush}${o.chelka ? ' חלקה ' + o.chelka : ''})` : ''}.\nהקישור בתוקף לשעה. כשיחתום – ${where} ✅`);
}
const NDA_OPTIONS = p => { const d = String(p).replace(/\D/g, ''), f = d.length === 10 ? d.slice(0, 3) + '-' + d.slice(3) : d; return `לא מצאתי בבמבי לקוח עם המספר ${f} 🤔\nמה לעשות?\n\n1️⃣ *טעות במספר* – תבדוק ותשלח לי שוב\n\n2️⃣ *לתייק אצל לקוח אחר* – זה קרוב או שותף של לקוח שכבר קיים בבמבי (אבא, אח, חבר…). אשאל אותך מי, ואתייק אצלו\n\n3️⃣ *לשלוח בלי במבי* – אשלח ללקוח את ההסכם, ואחרי שיחתום אשלח לך לכאן את ההסכם החתום ואת צילום תעודת הזהות\n\nתענה רק במספר: 1, 2 או 3`; };
async function ndaChoice(env, store, chat, text) {
  const p = await store.get('ndap:' + chat); if (!p || Date.now() - p.at > 864e5 || /^checking/.test(p.step)) return false;
  const n = (String(text).trim().match(/^[1-9]/) || [])[0];
  if (p.step === 'choose') {
    if (n === '1') { await store.delete('ndap:' + chat); await waSend(env, chat, '👍 תבדוק את המספר ותשלח לי שוב את הפקודה (תשלח הסכם סודיות ל…)'); return true; }
    if (n === '2') { await store.put('ndap:' + chat, { ...p, step: 'relate', at: Date.now() }); await waSend(env, chat, 'מה השם המלא או הטלפון של הלקוח שקיים בבמבי (שאליו לתייק את ההסכם)?'); return true; }
    if (n === '3') { await ndaSend(env, store, { ...p, mode: 'wa' }); return true; }
    await waSend(env, chat, 'תענה במספר: 1 / 2 / 3 🙏'); return true;
  }
  if (p.step === 'relate') {
    if (/^(ביטול|בטל|עזוב)/.test(text)) { await store.delete('ndap:' + chat); await waSend(env, chat, '👍 ביטלתי.'); return true; }
    const q = String(text).trim().slice(0, 40), jobs = (await store.get('bambi:jobs')) || [];
    jobs.push({ id: Date.now().toString(36) + 'cr', status: 'pending', at: new Date().toISOString(), action: 'client-check', q, chat, purpose: 'relate' }); await store.put('bambi:jobs', jobs.slice(-200));
    await store.put('ndap:' + chat, { ...p, step: 'checking-rel', at: Date.now() }); await waSend(env, chat, `🔎 מחפש בבמבי את "${q}"…`); return true;
  }
  if (p.step === 'pick') {
    const c = (p.cands || [])[+n - 1]; if (!c) { await waSend(env, chat, `תענה במספר מהרשימה (1–${(p.cands || []).length}) 🙏`); return true; }
    await store.put('ndap:' + chat, { ...p, step: 'confirm', cand: c, at: Date.now() }); await waSend(env, chat, `להעלות את ההסכם לתיק של *${c.name}*${c.phone ? ' (' + c.phone + ')' : ''}?\n1. כן\n2. לא`); return true;
  }
  if (p.step === 'confirm') {
    if (n === '1') { await ndaSend(env, store, { ...p, target: { clientId: p.cand.id, name: p.cand.name } }); return true; }
    if (n === '2') { await store.put('ndap:' + chat, { ...p, step: 'choose', at: Date.now() }); await waSend(env, chat, NDA_OPTIONS(p.phone)); return true; }
    await waSend(env, chat, 'תענה במספר: 1 = כן, 2 = לא'); return true;
  }
  return false;
}
async function waIncoming(env, docs, body, store, approveFn) {
  if (body?.typeWebhook !== 'incomingMessageReceived') return;
  const chat = body.senderData?.chatId || '', md = body.messageData || {};
  if (chat.endsWith('@g.us') && /העדרויות/.test(body.senderData?.chatName || '')) {
    const cfg = docs['config/main'] || {};
    if (cfg.mgrGroup !== chat) { await store.put('doc:config/main', { ...cfg, mgrGroup: chat }); await store.put('mgrintro:v2', Date.now()); await waSend(env, chat, MGR_INTRO); }
    return;
  }
  if (chat.endsWith('@g.us') && chat === (docs['config/main'] || {}).mgrGroup) return;
  let text = String(md.textMessageData?.textMessage || md.extendedTextMessageData?.text || '').trim();
  if (chat === OWNER && /(תוסיף|להוסיף|הוסף|תפתח|לפתוח)[^\n]{0,25}(מתעניין|לקוח|ליד)/.test(text) && /0?5\d[\d\s-]{7,}|972/.test(text)) { // Haim 20.12: add a new lead to Bambi (Haim only)
    const B = await import('./bmby.mjs'); const t = text.replace(/[\u2066-\u2069\u200e\u200f]/g, ''); const ph = B.ph10((t.replace(/(\d)[\s-]+(?=\d)/g, '$1').match(/(?:\+?972|0)5\d{8}/) || [''])[0]);
    const name = ((/שם\s*:?\s*([^\n\d+]{2,40})/.exec(t) || [])[1] || t.replace(/\+?[\d\s-]{9,}/g, ' ').replace(/תוסיף|להוסיף|הוסף|תפתח|לפתוח|את|ה?לקוח|ה?מתעניין|ה?ליד|חדש|כ|בבמבי|לבמבי|טלפון|שם|הזה|:/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!ph || !name) return waSend(env, chat, '🤔 חסר לי שם או טלפון.\nדוגמה: *תוסיף מתעניין חן רד 0547677787*');
    try { const r = await B.addLead(env, { name, phone: ph });
      if (r.exists) return waSend(env, chat, `ℹ️ *הלקוח כבר קיים בבמבי* – לא פתחתי כפול\n👤 ${r.exists.n || name}\n📞 ${ph}\n🧑‍💼 על שם: *${r.exists.owner || '-'}*\n📅 נפתח: ${String(r.exists.cd || '').split('-').reverse().join('.')}`);
      if (r.added) return waSend(env, chat, `✅ *נוסף מתעניין חדש לבמבי*\n👤 ${r.added.n || name}\n📞 ${ph}\n🧑‍💼 על שם: *${r.added.owner || '-'}*`);
      return waSend(env, chat, `⚠️ לא הצלחתי להוסיף את ${name} (${ph}) לבמבי:\n${r.error}`);
    } catch (e) { return waSend(env, chat, `⚠️ לא הצלחתי להוסיף את ${name} לבמבי: ${String(e.message || e).slice(0, 150)}`); }
  }
  if (chat === OWNER && text) { // Haim answers a forwarded request ("📨 X ביקש/ה: ...") with "תעשה מה שהיא אמרה" -> it runs as that employee's request, approved (19.12)
    const qt = String(md.quotedMessage?.textMessage || md.quotedMessage?.extendedTextMessage?.text || md.extendedTextMessageData?.quotedMessage?.textMessage || '');
    const fm = /📨\s*\*?([^*\n]+?)\*?\s+ביקש\/ה:\s*\n?"([\s\S]+?)"\s*(\n|$)/.exec(qt);
    if (fm && /תעשה|תבצע|בצע|מאשר|אשר|כן|סבבה|יאללה|קדימה|לבצע|אוקי|ok/i.test(text) && !/^\s*(לא|אל ת)/.test(text)) {
      const rp = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.name && r.phone && (r.name === fm[1].trim() || r.name.startsWith(fm[1].trim().split(' ')[0])))?.[1];
      if (rp) {
        await waSend(env, OWNER, `👍 מבצע את הבקשה של ${fm[1].trim().split(' ')[0]} באישורך – ${fm[1].trim().split(' ')[0]} תקבל/יקבל עדכון כשזה בוצע`);
        const rc = waChat(rp.phone);
        await waSend(env, rc, `✅ חיים אישר את הבקשה שלך:\n"${fm[2].slice(0, 300)}"\nמטפל בזה עכשיו ⏳`);
        const sb = { ...body, idMessage: 'appr-' + (body.idMessage || Date.now()), senderData: { ...body.senderData, chatId: rc, sender: rc, senderName: rp.name }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: `${fm[2]}\n\n(✅ חיים מרקו אישר את הבקשה הזו – לבצע עכשיו בבמבי, בלי לשאול שוב)` } } };
        return waIncoming(env, docs, sb, store, approveFn);
      }
    }
  }
  if (chat === OWNER && text) {
    const ok = /(?:מפתח|key)\s*(?:תמלול|openai)?\s*[:\-]\s*(sk-[\w\-]{20,})/i.exec(text);
    if (ok && /תמלול|openai/i.test(text)) { await store.put('openai', { key: ok[1], at: Date.now() }); return waSend(env, OWNER, '🔐 שמרתי את מפתח התמלול (רק בזיכרון המאובטח שלי).\nמעכשיו אפשר לשלוח לי הודעות קוליות 🎙️\nכדאי למחוק עכשיו את ההודעה עם המפתח מהצ\'אט 🙏'); }
    const rc = await J2.ruleCmd(text); if (rc) return waSend(env, OWNER, rc);
    if (/^\s*מפתח רובוט( חדש)?\s*$/.test(text)) { // a key for a new robot computer – only Haim gets it
      const k = [...crypto.getRandomValues(new Uint8Array(18))].map(b => b.toString(16).padStart(2, '0')).join('');
      await store.put('robot:key2', k); return waSend(env, OWNER, `🔑 מפתח לרובוט החדש:\n\n${k}\n\nהקלד אותו במחשב החדש כשההתקנה מבקשת, ואז מחק את ההודעה הזו 🗑️`); }
    { const gm = /^\s*(?:תן|תשלח|שלח)\s*ל(\S+(?:\s+\S+)?) את (?:הטלפון|הנייד|המספר|התיק|תיק הלקוח|הגישה)(?: של| ל)? (.+?)\s*$/.exec(text), wantFile = /את (התיק|תיק הלקוח|הגישה)/.test(text); // Haim gives an employee a client's phone / file (25.12: also "התיק", full names like "בן ראובני")
      if (gm && gm[1] === 'י') { // "תן לי את הטלפון של X" – Haim wants it himself (23.12: was read as a rep named "י")
        await store.put('bambi:jobs', [...((await store.get('bambi:jobs')) || []), { id: Date.now().toString(36) + 'pm', status: 'pending', at: new Date().toISOString(), action: 'client-file', mode: 'phone', grant: true, chat: OWNER, q: gm[2], fileName: gm[2], repName: 'חיים' }].slice(-200));
        return waSend(env, OWNER, `🔎 מחפש בבמבי את הטלפון של *${gm[2]}* (תוך כמה דקות)`); }
      if (gm) { const c0 = docs['config/main'] || {}, mg = /^בן ראובני$|^ראובני$/.test(gm[1]) ? c0.partnerPhone : /^עידו/.test(gm[1]) ? c0.idoPhone : null; // managers live in the config, not in the reps
        if (mg) { await store.put('bambi:jobs', [...((await store.get('bambi:jobs')) || []), { id: Date.now().toString(36) + 'pm', status: 'pending', at: new Date().toISOString(), action: 'client-file', ...(wantFile ? {} : { mode: 'phone' }), grant: true, chat: waChat(mg), q: gm[2], fileName: gm[2], repName: gm[1] }].slice(-200));
          return waSend(env, OWNER, `👍 שולח ל${gm[1]} את ${wantFile ? 'התיק' : 'הטלפון'} של *${gm[2]}* (תוך כמה דקות)`); } }
      if (gm && gm[1].includes(' ') && !Object.values(docs).some(r => r && r.phone && r.name === gm[1])) { const w = gm[1].split(' '); gm[1] = w[0]; gm[2] = w.slice(1).join(' ') + ' ' + gm[2]; } // "לבן את" vs "לבן ראובני את"
      if (gm) { const cands = Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.phone && (r.name === gm[1] || String(r.name || '').split(' ')[0] === gm[1])), e = cands.find(([, r]) => r.name === gm[1]) || (cands.length === 1 ? cands[0] : null);
        if (!e && cands.length > 1) return waSend(env, OWNER, `יש כמה בשם ${gm[1]}: ${cands.map(([, r]) => r.name).join(' / ')} – כתוב את השם המלא, למשל: תן ל${cands[0][1].name} את התיק של ${gm[2]}`);
        if (!e) return waSend(env, OWNER, `לא מצאתי נציג בשם ${gm[1]}`);
        await store.put('bambi:jobs', [...((await store.get('bambi:jobs')) || []), { id: Date.now().toString(36) + 'pg', status: 'pending', at: new Date().toISOString(), action: 'client-file', ...(wantFile ? {} : { mode: 'phone' }), grant: true, chat: waChat(e[1].phone), q: gm[2], fileName: gm[2], repName: e[1].name, repId: e[0].slice(5) }].slice(-200));
        return waSend(env, OWNER, `👍 שולח ל${e[1].name} את ${wantFile ? 'התיק' : 'הטלפון'} של *${gm[2]}* (תוך כמה דקות)`); } }
    if (/משימות.{0,20}פתוחות|פתוחות.{0,25}(פגישות|משימות)|משימות.{0,30}לא בוצעו/.test(text)) { // Haim's own open follow-ups (16.12)
      const r = await J2.openTasksJob({ action: 'my_open_tasks', args: {} }, { name: 'חיים מרקו' }, OWNER, ilNow(), store, 'חיים מרקו'); return waSend(env, OWNER, r.reply); }
    { // Haim only: client file / status picture from Bambi (15.12)
      const fm = /(תיק לקוח|התיק של|תיק של|תמונת מצב|פרטים על|פרטים עליו|פרטים עליה|מה המצב עם|מה קורה עם)/.test(text) ? text : '';
      if (fm) { const ph = (text.match(/0\d[\d\s-]{7,11}\d/) || [''])[0].replace(/\D/g, '');
        let nm = text.split('\n').map(x => x.trim()).filter(x => x && !/תיק לקוח|תמונת מצב|פרטים|מה המצב|מה קורה|בוא נבדוק|לדוגמא|לדוגמה|תשלח|תן לי|^[\d\s-]+$/.test(x))[0] || '';
        if (!nm) nm = ((/(?:של|על|עם)\s+([^\n?!.,0-9]{2,40})/.exec(text) || [])[1] || '').trim(); // one line: "תן לי את התיק לקוח של רונית פרץ" (22.12)
        const q = ph || nm.replace(/^(של|על)\s+/, '');
        if (q) { await store.put('bambi:jobs', [...((await store.get('bambi:jobs')) || []), { id: Date.now().toString(36) + 'cf', status: 'pending', at: new Date().toISOString(), action: 'client-file', chat: OWNER, q, fileName: nm }].slice(-200));
          return waSend(env, OWNER, `🔎 פותח בבמבי את התיק של *${nm || ph}*${nm && ph ? ` (${ph})` : ''}\nתוך כמה דקות תקבל תמונת מצב + צילום של התיק 📁`); } } }
    if (/^\s*(דוח|בדיקת|בדוק)\s*(ה)?תיקים|דוח מעקבים|דוח פגישות סוכנים/.test(text)) { const { date } = ilNow(), list = [], from = new Date(Date.parse(date + 'T12:00:00Z') - 14 * 864e5).toISOString().slice(0, 10);
      for (let d = from; d <= date; d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) for (const m of docs['days/' + d]?.cal || []) if (m.arr === 1 && m.taskId && m.clientId) list.push({ date: d, time: m.time, client: m.client, taskId: m.taskId, clientId: m.clientId, rep: m.rep, users: m.users || [] });
      const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'sr', status: 'pending', at: new Date().toISOString(), action: 'meeting-review', chat: OWNER, report: 1, from, to: date, list }); await store.put('bambi:jobs', jobs.slice(-200)); const n = list.length; return waSend(env, OWNER, `🔎 בודק ${n} תיקי פגישות שהתקיימו ב־14 הימים האחרונים – לכל אחד: סגור / יש משימת המשך / חסר ⏳\nהדוח יגיע אליך בלבד (בלי הודעות לסוכנים), בדרך כלל תוך 10–20 דקות.`); }
    if (/לידים/.test(text) && /החודש|בחודש|חודשי|השבוע|בשבוע/.test(text) && !/כתר/.test(text)) { const { leadsRange } = await import('./johnny.mjs'); const t = ilNow().date, wk = /שבוע/.test(text), from = wk ? (() => { let d = t; while (new Date(d + 'T12:00:00Z').getUTCDay() !== 0) d = new Date(Date.parse(d + 'T12:00:00Z') - 864e5).toISOString().slice(0, 10); return d; })() : t.slice(0, 8) + '01'; return waSend(env, OWNER, leadsRange(docs, from, t, wk ? 'לידים שנכנסו השבוע' : 'לידים שנכנסו החודש')); } // Haim 21.12
    if (/כמה לידים|לידים (היום|לכל מתאם|לפי מתאם|שקיבל)|דוח לידים/.test(text) && !/חדשים|כתר/.test(text)) { const { leadsByRep } = await import('./johnny.mjs'); return waSend(env, OWNER, leadsByRep(docs, ilNow().date)); }
    const cm = /^\s*(?:השוואה|צל|ג['׳]?וני 2)\s*(\d+)?\s*$/.exec(text); if (cm) { const t = await J2.compareText(Math.min(30, +(cm[1] || 8))); for (let i = 0; i < t.length; i += 3800) await waSend(env, OWNER, t.slice(i, i + 3800)); return; }
  }
  if (!chat.endsWith('@g.us') && chat !== OWNER) { // a client answering his meeting invite
    const cfg = docs['config/main'] || {}, staff = new Set([cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone, ...Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([, r]) => r.phone)].filter(Boolean).map(waChat));
    if (!staff.has(chat) && text) { const G = await import('./getjohnny.mjs'), gl = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && String(r.name || '').startsWith('גולן'))?.[1]; // GET ג'וני (Haim 23.12)
      if (await G.reply({ st: store, chat, text, send: (to, t) => waSend(env, to, t), notify: async t => { await waSend(env, OWNER, t); if (gl) await waSend(env, gl.phone, t); }, golan: gl, now: ilNow() })) return; }
    if (!staff.has(chat) && text) { const S = await import('./sohar.mjs'); // ג'וני הופך לסוחר – answers of the offer leads
      if (await S.reply({ env, st: store, chat, text, send: (to, t) => waSend(env, to, t), notify: t => waSend(env, OWNER, t),
        kfirFile: async c => { const j = (await store.get('bambi:jobs')) || []; j.push({ id: Date.now().toString(36) + 'kf', status: 'pending', at: new Date().toISOString(), action: 'client-file', chat: waChat(S.KFIR), q: c.phone, fileName: c.name }); await store.put('bambi:jobs', j.slice(-200)); } })) return; }
    if (!staff.has(chat) && text) { // client: "the signing link doesn't open" -> project manager sends a new one (Haim 15.12)
      const E = await import('./esign.mjs'), rec = await E.linkTrouble(store, chat, text);
      if (rec) {
        // Haim 22.12: the client asks for a new link -> the client hears it went to the management / the requester; the requester (agent / Haim) gets yes/no buttons
        await waSend(env, chat, 'העברתי את הבקשה שלך להנהלה / למבקש המסמך בעבורך ✍️\nכשיאשר לי – אעביר לך לינק חדש לחתימה 🙏');
        const cl = rec.signers?.[0]?.name || rec.name || '', to = rec.chat || OWNER;
        const item = { q: `✍️ הלקוח ${cl ? `*${cl}* ` : ''}(${rec.sentTo || rec.phone}) פספס את הלינק לחתימת הסכם סודיות\n💬 "${text.slice(0, 160)}"\n\nהאם לשלוח לו שוב?`, kind: 'ndaresend', data: { phone: rec.sentTo || rec.phone, name: rec.name || '', chat: rec.chat || OWNER, repId: rec.repId || '', repName: rec.repName || '', mode: rec.mode, target: rec.target || null, gush: rec.gush || '', chelka: rec.chelka || '', blank: !!rec.blank } };
        await J2.offerPush(to, item); await sendOffer(env, to, item);
        return;
      }
    }
    if (!staff.has(chat)) { const { clientReply } = await import('./invites.mjs'); if (await clientReply({ env, docs, st: store, send: (to, t) => waSend(env, to, t), chat, text: text || md.extendedTextMessageData?.text || '', md, waGroup: cfg.waGroup })) return; }
  }
  if (chat.endsWith('@c.us') && text && !/סוד(י)?ות/.test(text) && await ndaChoice(env, store, chat, text)) return;
  if (text && /סוד(י)?ות/.test(text)) text = text.replace(/\+?972[\s-]*/g, '0').replace(/\b0(0\d)/g, '$1');
  { const ms = await store.get('mst:' + chat); // "אישר/ה הגעה / ביטל/ה" buttons on a meeting waiting for the client (19.12)
    if (ms && Date.now() - ms.at < 3 * 864e5 && /^\s*(1|2)[\s!.]*$/.test(text)) {
      await store.delete('mst:' + chat); const m = ms.m;
      if (/^\s*1/.test(text)) { const { markConf } = await import('./confirm.mjs'); await markConf(store, m, String(Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat)?.[1]?.name || '').split(' ')[0] || 'המתאם'); return waSend(env, chat, `✅ סימנתי – *${m.client}* אישר/ה הגעה (${m.date.slice(8, 10)}.${m.date.slice(5, 7)} ${m.time}) 👍`); }
      text = `${m.client} ביטל/ה את הפגישה של ${m.date.split('-').reverse().slice(0, 2).join('.')} בשעה ${m.time}`; // -> the normal cancel flow (asks before doing it)
    }
  }
  { const of = await store.get('offer:' + chat); // a yes/no question Johnny asked (buttons) – handled before anything else (16.12 catch-up)
    const mm = /^\s*(ok|no)_([a-z0-9]+)\s*$/.exec(text || ''), typed = /^\s*(1|2|כן|לא)[\s!.]*$/.test(text || '');
    if (mm && !(of?.items || []).some(x => x.id === mm[2])) { await waSend0(env, chat, 'ℹ️ הבקשה הזו כבר טופלה – לא עשיתי כלום'); return; }
    if (of && of.items?.length && (mm || (typed && Date.now() - of.at < 36 * 36e5))) {
      if (!mm && of.items.length > 1) { await waSend0(env, chat, `👇 יש ${of.items.length} בקשות פתוחות – שולח לך את האחרונה שוב עם כפתורים`); await sendOffer(env, chat, of.items[of.items.length - 1]); return; } // Haim 21.12 / 26.12: always give him a button
      const idx = mm ? of.items.findIndex(x => x.id === mm[2]) : 0, yes = mm ? mm[1] === 'ok' : /^\s*(1|כן)/.test(text), it = of.items.splice(idx, 1)[0];
      if (yes) await runOffer(env, store, docs, chat, it); else if (it.kind === 'getj') await waSend(env, chat, '👍 GET ג\'וני – לא שולח היום'); else if (it.kind === 'sohar') { const S = await import('./sohar.mjs'), { time } = ilNow(), n = await S.planOffer(env, store, it.data.date, time, { skip: it.data.skip }); if (n && !n.none) { await J2.offerPush(chat, n); await sendOffer(env, chat, n); } else await waSend(env, chat, n?.q || 'אין אנשים נוספים להיום'); } else { await waSend(env, chat, '👍 בסדר, לא נוגע בזה'); if (it.kind === 'approve' && it.data?.repChat) await waSend(env, it.data.repChat, `ℹ️ חיים לא אישר את הבקשה:\n"${String(it.data.text).slice(0, 200)}"`); }
      if (of.items.length) { of.at = Date.now(); await store.put('offer:' + chat, of); } else await store.delete('offer:' + chat); // no automatic re-send of old requests (Haim 21.12: stale ones surfaced and ran)
      return;
    } }
  if (chat !== OWNER && chat.endsWith('@c.us') && text) { // arrival confirmations + corrections ("לא משימה") – before any other flow (Haim 16.12)
    const rpC = Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat).map(([k, r]) => ({ ...r, id: k.slice(5) }))[0];
    if (rpC) { try { const { confirmFlow } = await import('./confirm.mjs');
      const r = await confirmFlow({ env, docs, store, chat, text, rep: rpC, send: (to, t) => waSend(env, to, t), now: ilNow() }); if (r) return waSend(env, chat, r);
    } catch (e) { await store.put('confirm:err', String(e && e.stack || e).slice(0, 300)); } }
  }
  let ndaMeet = null; // "send her an NDA" without a phone: take it from his/her meeting with that client (Haim 16.12, May / Tamara Liberman)
  if (chat.endsWith('@c.us') && text && /סוד(י)?ות/.test(text) && /שלח|תשלח|לשלוח|תישלח/.test(text) && !/0\d[\d\s-]{7,}/.test(text)) {
    const rE = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat);
    const norm = x => String(x || '').replace(/[יו'"׳״\-]/g, ''), T = norm(text), today = ilNow().date, cands = [];
    for (const [k, d] of Object.entries(docs)) { if (!k.startsWith('days/') || k.slice(5) < addDaysIL(today, -7) || k.slice(5) > addDaysIL(today, 45)) continue;
      for (const m of d.cal || []) { if (!m.phone || m.canc) continue; if (rE && chat !== OWNER && !(m.rep === rE[0].slice(5) || (m.users || []).includes(rE[0].slice(5)))) continue;
        const w = norm(m.client).split(/\s+/).filter(x => x.length > 1); if (w.length && w.every(x => T.includes(x))) cands.push({ ...m, date: k.slice(5) }); } }
    const u = [...new Map(cands.map(m => [m.clientId || m.phone, m])).values()];
    if (u.length === 1) { ndaMeet = u[0]; text = `${text}\n${u[0].phone}`; }
    else { // the phone was already given a few messages ago (May 16.12) -> use that message; never guess a name
      const conv = ((await store.get('c2:' + chat)) || []).filter(x => x.r === 'u' && Date.now() - x.at < 40 * 60e3 && /0\d[\d\s-]{7,}/.test(x.t)).pop();
      if (conv && !u.length) text = conv.t.includes('סוד') ? conv.t : `${conv.t}\nשלח הסכם סודיות`;
      else if (rE || chat === OWNER) return waSend(env, chat, u.length > 1 ? `🤔 יש כמה לקוחות שמתאימים – ${u.map(m => `*${m.client}*`).join(' / ')}\nתשלח/י לי את הטלפון של מי שצריך` : `📞 תשלח/י לי את הטלפון והשם של הלקוח – ואשלח מיד את הסכם הסודיות ✍️`); }
  }
  const ndaCmd = chat.endsWith('@c.us') && text && /סוד(י)?ות/.test(text) && /שלח|תשלח|לשלוח|תישלח/.test(text) && /0\d[\d\s-]{7,}/.test(text);
  if (ndaCmd) await store.delete('docs:conv:' + chat); // the NDA command wins over a pending documents conversation
  if (!ndaCmd && await docsFlow({ docs, store, send: (to, t) => waSend(env, to, t), body, owner: OWNER })) return;
  if (/^\s*[12]\s*$/.test(text) && !chat.endsWith('@g.us') && approveFn && await approveFn(chat, text.trim(), chat === OWNER ? 'חיים' : chat === waChat((docs['config/main'] || {}).idoPhone) ? 'עידו' : (body.senderData?.senderName || 'מנהל'))) return;
  if (chat !== OWNER && text && !chat.endsWith('@g.us')) { // מצב מלחמה: a coordinator answering "עובד/ת מחר?" (button or a plain כן / לא)
    const av = await store.get('war:availQ:' + chat), yes = /^avail_yes$|^\s*(✅\s*)?כן\s*[.!🙏]*\s*$/.test(text), no = /^avail_no$|^\s*(❌\s*)?לא\s*[.!🙏]*\s*$/.test(text);
    if (av && Date.now() - av.at < 14 * 36e5 && (yes || no)) { const k = 'war:avail:' + av.day, A = (await store.get(k)) || {}; A[av.id] = { ans: yes ? 'yes' : 'no', at: Date.now() }; await store.put(k, A); await store.delete('war:availQ:' + chat);
      return waSend(env, chat, yes ? 'מעולה, תודה! 🙏 רשמתי שמחר את/ה זמין/ה לעבודה 💪' : 'תודה שעדכנת 🙏 רשמתי. שמרו על עצמכם ❤️'); }
  }
  if (chat !== OWNER && text && !chat.endsWith('@g.us')) { // a rep answering "why did you stop working?"
    const ask = await store.get('offask:' + chat);
    const notAnswer = ndaCmd || /0\d[\d\s-]{7,}/.test(text) || /סודיות|הסכם|מסמך|תעודת|ת"ז|תשלח|תישלח|שלח לי|תעביר|תבדוק|תפתח|לפתוח|\?|כמה|איך|מתי|למה אתה|אתה שולח|לשלוח|זימון|תיאומים|פגישות|פגישה|סיכום|לקוח|במבי|משימה|להזיז|לבטל|לקבוע|תקבע|תזיז|תבטל/.test(text) || text.length > 120;
    if (ask && Date.now() - ask.at < 3 * 3600e3 && !notAnswer) {
      await store.delete('offask:' + chat);
      const cfg = docs['config/main'] || {};
      for (const ph of mgrTargets(docs, [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone])) await waSend(env, ph, `📩 ${ask.name} ענה למה הפסיק לעבוד (במבי כבוי מ־${ask.since}):\n"${text.slice(0, 500)}"`);
      return waSend(env, chat, 'תודה, העברתי למנהלים 👍');
    }
  }
  { // Yamit (view only): calendar of everyone, board, disconnected, daily/weekly/monthly stats
    const v = viewers(docs).find(x => x.chat === chat);
    const VIEW = /יומן|לוח|מנותק|סיכום|ממוצע|סטטיסטיק|נתונים|מי מוביל|תחזית|כמה (פגישות|תיאומים|הגעות|משימות|לידים)|ביצועים|דירוג/;
    if (v && text && VIEW.test(text) && !/להזיז|לבטל|ביטל|תיאמתי|קבעתי|מעלה|כתובת|רלוונט/.test(text) && !/^\s*\d{1,2}\s*[.)\-:]/m.test(text) && !md.quotedMessage) {
      if (/תשלח|שלח ל/.test(text)) return waSend(env, chat, 'יש לך הרשאת צפייה בלבד 🙂 שליחה למתאמים – רק דרך חיים.');
      const { date, time } = ilNow(), q = text.replace(/[?!.]/g, '');
      let a = null;
      if (/סיכום|יומן/.test(q)) { const r = johnny(docs, text, null); a = r?.reply || null; }
      if (!a && /מנותק/.test(q)) { const b = boardText(docs, date, time).split('\n').filter(l => l.includes('מנותק')); a = b.length ? '🔴 מנותקים עכשיו:\n' + b.join('\n') : 'אף אחד לא מנותק כרגע 👍'; }
      if (!a && /^\s*(לוח|מצב|מי מוביל)/.test(q)) a = boardText(docs, date, time);
      if (!a && env.ANTHROPIC_API_KEY) { const { dataSnapshot } = await import('./johnny.mjs'); a = await answer(env, text, dataSnapshot(docs, date)); }
      if (!a) a = boardText(docs, date, time);
      for (let i = 0; i < a.length; i += 3800) await waSend(env, chat, a.slice(i, i + 3800));
      return;
    }
  }
  if (ndaCmd) {
    const { isAgent } = await import('./johnny.mjs');
    const repE = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat);
    const ownMeet = (() => { if (!repE) return false; const ph = (text.match(/0\d[\d\s-]{7,}/) || [''])[0].replace(/\D/g, '').slice(-9), id = repE[0].slice(5);
      for (const [k, d] of Object.entries(docs)) if (k.startsWith('days/')) for (const m of d.cal || []) if (String(m.phone || '').replace(/\D/g, '').endsWith(ph) && (m.rep === id || (m.users || []).includes(id))) return true; return false; })();
    const okUser = chat === OWNER || (repE && (isAgent(repE[1]) || /^גולן/.test(repE[1].name || '') || ownMeet)); // coordinators too, for their own meeting's client (16.12)
    if (okUser) {
      const phone = text.match(/0\d[\d\s-]{7,}/)[0].replace(/\D/g, ''), email = (text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/) || [])[0] || '';
      const name = ndaMeet ? ndaMeet.client : text.replace(/(^|\s)על\s+(ה?פרויקט\s+|פרוייקט\s+)?[א-ת"׳']+/g, ' ').replace(/0\d[\d\s-]{7,}/, ' ').replace(email, ' ').replace(/(^|\s)(תשלח|שלח|לשלוח|הסכם|ההסכם|סודיות|סודות|ל|ללקוח|לקוח|בבקשה|את|שם|השם|טלפון)(?=\s|$)/g, ' ').replace(/[:,+]/g, ' ').replace(/(^|\s)ל(?=[א-ת])/, m => /סוד(י)?ות\s+ל[א-ת]/.test(text) ? m.slice(0, -1) : m).replace(/\s+/g, ' ').trim().slice(0, 40);
      if (!/חתימה ירוקה|2sign/i.test(text)) { // default: our own signing page
        const gush = (text.match(/גוש\s*:?\s*(\d+)/) || [])[1] || '', chelka = (text.match(/חלקה\s*:?\s*(\d+)/) || [])[1] || '';
        const nm = name.replace(/גוש\s*:?\s*\d+|חלקה\s*:?\s*\d+/g, ' ').replace(/\s+/g, ' ').trim();
        const o = { phone, name: nm, gush, chelka, repId: repE ? repE[0].slice(5) : 'owner', repName: repE ? repE[1].name : 'חיים', chat };
        // is the client in Bambi? fast: a meeting in our calendar with this phone; else ask the robot (Haim 15.12)
        const tail = phone.slice(-9); let hit = null;
        for (const [k, d] of Object.entries(docs)) { if (!k.startsWith('days/')) continue; for (const m of d.cal || []) if (m.clientId && String(m.phone || '').replace(/\D/g, '').endsWith(tail)) { hit = { clientId: m.clientId, name: m.client }; break; } if (hit) break; }
        if (hit) return ndaSend(env, store, { ...o, target: hit });
        const jid = Date.now().toString(36) + 'cc', jobs = (await store.get('bambi:jobs')) || [];
        jobs.push({ id: jid, status: 'pending', at: new Date().toISOString(), action: 'client-check', q: phone, chat, purpose: 'first' }); await store.put('bambi:jobs', jobs.slice(-200));
        await store.put('ndap:' + chat, { ...o, step: 'checking', at: Date.now() });
        return waSend(env, chat, `🔎 בודק בבמבי שהלקוח ${nm || phone} קיים לפני שליחת ההסכם… (עד כמה דקות)`);
      }
      const T = await import('./twosign.mjs');
      try {
        const r = await T.sendNda(store, { phone, name, email, requester: repE ? repE[1].name : 'חיים' });
        if (!r.ok) return waSend(env, chat, '❌ לא הצלחתי לשלוח את ההסכם: ' + r.error);
        await store.put('nda:' + r.guid, { phone, name, email, chat, repId: repE ? repE[0].slice(5) : 'owner', repName: repE ? repE[1].name : 'חיים', at: Date.now() });
        await waSend(env, phone, `היי${name ? ' ' + name.split(' ')[0] : ''} 😇\nמצורף הסכם הסודיות של ח.מ דרך ארץ לחתימה דיגיטלית (לוקח פחות מדקה):\n${r.link}\nתודה! 🙏`);
        return waSend(env, chat, `✍️ שלחתי ל${name || phone} הסכם סודיות לחתימה (SMS + וואטסאפ).\nכשיחתום – אעלה את ההסכם החתום לתיק בבמבי ואעדכן אותך ✅`);
      } catch (e) { return waSend(env, chat, '❌ חתימה ירוקה: ' + e.message); }
    }
    if (!okUser && repE) { // not allowed to send on their own -> say so clearly and hand Haim a one-line approval (no silent fall-through, 16.12)
      const ph = text.match(/0\d[\d\s-]{7,}/)[0].replace(/\D/g, ''), nm0 = text.replace(/0\d[\d\s-]{7,}/g, ' ').replace(/[^\u0590-\u05FF\s]/g, ' ').replace(/(^|\s)(היי|לשלוח|תשלח|שלח|בבקשה|לווצאפ|לוואטסאפ|של|הסכם|סודיות|על|פרויקט|ל)(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
      await waSend(env, OWNER, `🔐 *${repE[1].name}* מבקש/ת לשלוח הסכם סודיות\n👤 ${nm0 || '—'} · ${ph}\n\nלאשר? שלח לי:\nתשלח הסכם סודיות ל${nm0 || ''} ${ph}`);
      return waSend(env, chat, `🔒 אין לך הרשאה לשלוח הסכם סודיות\n\nהעברתי את הבקשה לחיים (${nm0 ? nm0 + ' · ' : ''}${ph}) – אם יאשר, ההסכם יישלח ללקוח ואעדכן אותך 🙏`);
    }
  }
  if (chat !== OWNER && chat.endsWith('@c.us') && text) { // a rep asking about himself
    const repE = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat);
    if (repE) {
      const [rk, rp] = repE, rid = rk.slice(5), f = /^(ימית|מאי|מיכל)/.test(rp.name || ''), G = (a, b) => f ? b : a;
      if (/(אתה|ג.וני).*(שולח|שלחת)|לא לשלוח|צריך לשלוח|(לשלוח|שולח).*(זימון|ללקוח)|זימון.*(ללקוח|אני)/.test(text) && !/להזיז|לבטל/.test(text)) {
        const live = (await store.get('inv:mode')) === 'live';
        return waSend(env, chat, live ? `כן 🙂 מעכשיו אני שולח ללקוח זימון בוואטסאפ (ובמייל אם יש בתיק) אחרי כל פגישה ${G('שאתה קובע', 'שאת קובעת')}, ותזכורת ערב לפני.\nאין צורך לשלוח בעצמך – אני מעדכן ${G('אותך', 'אותך')} כשהלקוח מאשר או מבטל 👍` : `עדיין לא – בינתיים ${G('תמשיך', 'תמשיכי')} לשלוח ללקוח כרגיל. אעדכן כשאתחיל לשלוח בעצמי 🙂`);
      }
      { // the rep says the count is wrong -> ask for the clients' names, then check each one in the calendar
        const dsp = await store.get('dispute:' + chat), st0 = await store.get('statsAsk:' + chat);
        if (dsp && Date.now() - dsp < 3600e3) {
          await store.delete('dispute:' + chat);
          const { date } = ilNow(), names = text.split(/[\n,،]+|\s+ו(?=[א-ת])/).map(x => x.replace(/[^\u0590-\u05FFa-zA-Z' ]/g, ' ').replace(/\s+/g, ' ').trim()).filter(x => x.length >= 2).slice(0, 8);
          const all = []; for (const [k, dd] of Object.entries(docs)) if (k.startsWith('days/') && k.slice(5) >= date.slice(0, 8) + '01') for (const m of dd.cal || []) all.push({ ...m, day: k.slice(5) });
          const fmt = d => `${d.slice(8, 10)}.${d.slice(5, 7)}`, nm = id => String(docs['reps/' + id]?.name || '').split(' ')[0] || '?', L = [];
          for (const n of names) {
            const words = n.split(' ').filter(w => w.length >= 2), hits = all.filter(m => words.every(w => String(m.client || '').includes(w)));
            const h = hits.sort((a, b) => (b.created || '').localeCompare(a.created || ''))[0];
            if (!h) L.push(`❌ *${n}* – לא מצאתי פגישה ביומן. אולי נשמרה כמשימה ולא כפגישה, או נקבעה רחוק מ־2 שבועות קדימה.`);
            else if (h.rep !== rid) L.push(`⚠️ *${n}* – יש פגישה ב־${fmt(h.day)} ${h.time}, אבל היא רשומה על *${nm(h.rep)}* ולא עליך – לכן לא נספרה לך.`);
            else if (h.created && h.created !== date) L.push(`ℹ️ *${n}* – הפגישה (${fmt(h.day)} ${h.time}) נקבעה ב־${fmt(h.created)}, לא היום – היא נספרה ביום שבו קבעת אותה.`);
            else if (h.canc) L.push(`⚠️ *${n}* – הפגישה ב־${fmt(h.day)} ${h.time} מסומנת כמבוטלת.`);
            else L.push(`✅ *${n}* – פגישה ב־${fmt(h.day)} ${h.time}, נקבעה היום ונספרה לך.`);
          }
          const msg = `🔎 בדקתי ביומן:\n${L.join('\n') || 'לא הבנתי את השמות – תכתוב שם מלא של כל לקוח בשורה נפרדת 🙏'}\n\n(הנתונים מבמבי מתעדכנים כל 5 דקות)`;
          const c = docs['config/main'] || {}; if (c.mgrPhone && L.length) await waSend(env, c.mgrPhone, `🔎 ${rp.name} טען/ה שהספירה שלו/ה לא נכונה. בדקתי:\n${L.join('\n')}`);
          return waSend(env, chat, msg);
        }
        if (st0 && Date.now() - st0 < 3600e3 && (/\d\s*תיאומ|לא נכון|טעות|לא מדויק|יותר|עשיתי\s*\d|תיאמתי\s*\d/.test(text)) && !/כמה/.test(text)) {
          await store.put('dispute:' + chat, Date.now());
          return waSend(env, chat, `אוקיי, בוא${G('', 'י')} נבדוק 🔎\nתכתוב לי את השמות של הלקוחות שתיאמת היום (כל אחד בשורה), ואבדוק כל אחד ביומן.`);
        }
      }
      if (/כמה\s*(תיאומים|פגישות|הגעות|משימות)|על כמה|מה המצב שלי|כמה (יש לי|עשיתי|קבעתי)/.test(text)) {
        await store.put('statsAsk:' + chat, Date.now());
        const { date } = ilNow(), ms = date.slice(0, 8) + '01', num = x => +(x && typeof x === 'object' ? x.v : x) || 0;
        let mMonth = 0, tMonth = 0, arr = 0; for (let d = ms; d <= date; d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) { const dd = docs['days/' + d]; const e = dd?.entries?.[rid]; if (e) { mMonth += num(e.meetings); tMonth += num(e.tasks); } arr += (dd?.cal || []).filter(m => m.rep === rid && m.arr === 1).length; }
        const e0 = docs['days/' + date]?.entries?.[rid], future = Object.keys(docs).filter(k => k.startsWith('days/') && k.slice(5) > date).reduce((a, k) => a + (docs[k].cal || []).filter(m => m.rep === rid && !m.canc).length, 0);
        return waSend(env, chat, `היי ${String(rp.name).split(' ')[0]} 📊\n*היום:* ${num(e0?.meetings)} תיאומים · ${num(e0?.tasks)} משימות\n*החודש:* ${mMonth} תיאומים · ${arr} הגעות · ${tMonth} משימות\n*פגישות עתידיות ביומן:* ${future}\n${G('יאללה, ממשיכים', 'יאללה, ממשיכות')} 💪`);
      }
    }
  }
  if (chat.endsWith('@c.us') && text && /חתמ|חתם|נחתם/.test(text) && text.length < 40) { // "signed" -> check the pending NDAs of this chat now
    const T = await import('./twosign.mjs'), open = [];
    for (const [k, t] of await store.list({ prefix: 'nda:' })) if (t && !t.done && t.chat === chat && Date.now() - t.at < 7 * 864e5) open.push([k.slice(4), t]);
    if (open.length) {
      const ok = []; for (const [g, t] of open) { try { if (await T.onSigned(store, g)) ok.push(t.name || t.phone); } catch (e) {} }
      return waSend(env, chat, ok.length ? `✅ ראיתי את החתימה (${ok.join(', ')}). מוריד את ההסכם החתום ומעלה לתיק בבמבי – אעדכן כשזה בפנים 📎` : 'עוד לא רואה חתימה במערכת של חתימה ירוקה 🤔 אבדוק שוב בעוד כמה דקות ואעדכן.');
    }
  }
  if (text && chat !== OWNER && /נפלו\s*בין\s*הכיסאות|לידים\s*שנפלו|(ה)?אדומ(ים|ות)\s*(שלי)?|משימות\s*אדומות|תיקי\s*(ה)?פגישות|תיקים\s*(לא\s*מסודרים|שלי)/.test(text) && text.length < 60) { // on request only (Haim 16.12)
    const cfg = docs['config/main'] || {}, repE = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat);
    if (repE && ![cfg.idoPhone, cfg.partnerPhone].map(waChat).includes(chat)) {
      const F = await import('./fallen.mjs'), { isAgent } = await import('./johnny.mjs'), rep = { id: repE[0].slice(5), ...repE[1] }, agent = isAgent(rep);
      const wantMeet = /תיק/.test(text), out = [];
      if (wantMeet) { if (!agent) return waSend(env, chat, '🔒 בדיקת תיקי פגישות היא לסוכנים בלבד. אפשר לבקש "לידים שנפלו" או "אדומים" 🙏');
        const c = await store.get('combo:last'), items = c?.per?.[rep.name] || [];
        out.push(items.length ? F.meetMsg(rep.name, items) + `\n\n(לפי הבדיקה מ-${c.date.slice(8, 10)}.${c.date.slice(5, 7)})` : '✅ אין לך תיקי פגישות לא מסודרים בבדיקה האחרונה'); }
      else { const f = await store.get('doc:fallen/latest'), leads = (f?.list || []).filter(x => F.repOf(docs, x.user)?.id === rep.id);
        const want = /אדומ/.test(text) ? leads.filter(x => x.red) : leads;
        out.push(!f ? 'עוד אין לי נתון – הבדיקה הבאה ברשימה 🙏' : want.length ? F.leadsMsg(rep.name, want) + `\n\n(לפי במבי ${String(f.at || '').slice(8, 10)}.${String(f.at || '').slice(5, 7)} ${String(f.at || '').slice(11, 16)})` : (/אדומ/.test(text) ? '✅ אין לך משימות אדומות' : '✅ אין לך לידים שנפלו בין הכיסאות')); }
      for (const t of out) await waSend(env, chat, t); return;
    }
  }
  if (chat !== OWNER && chat.endsWith('@c.us') && text && /(תוריד|תורידי|להוריד|תמחק|תמחקי)\s+(את\s+)?([^\n]{2,40}?)\s*(מהרשימה|מהביטולים|מרשימת הביטולים|מהרשימות|$)/.test(text) && text.length < 120) { // "תוריד את מוריס מהרשימה" -> off the cancellations lists (20.12)
    const repE = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat);
    if (repE) { const id = repE[0].slice(5), want = /(תוריד|תורידי|להוריד|תמחק|תמחקי)\s+(את\s+)?([^\n]{2,40}?)\s*(מהרשימה|מהביטולים|מרשימת הביטולים|מהרשימות|$)/.exec(text)[3].replace(/[.,!]/g, '').trim();
      const hits = []; for (let d = addDaysIL(ilNow().date, -21); d <= ilNow().date; d = addDaysIL(d, 1)) for (const m of docs['days/' + d]?.cal || []) if (m.rep === id && m.canc && String(m.client || '').includes(want.split(' ')[0]) && !hits.some(h => h.client === m.client)) hits.push(m);
      if (hits.length) { const rep = { ...repE[1] }; rep.cancSkip = { ...(rep.cancSkip || {}) }; for (const h of hits) { if (h.ph5) rep.cancSkip[h.ph5] = ilNow().date; rep.cancSkip[h.client] = ilNow().date; }
        await store.put('doc:reps/' + id, rep); const fem = /^(ימית|מאי|מיכל)/.test(rep.name || '');
        return waSend(env, chat, `👍 הורדתי את *${hits.map(h => h.client).join(', ')}* מרשימת הביטולים שלך – ${fem ? 'לא תראי' : 'לא תראה'} ${hits.length > 1 ? 'אותם' : 'אותו/ה'} יותר בהודעות הבוקר והערב`); } }
  }
  if (chat !== OWNER && chat.endsWith('@c.us') && text) { // Shmulik answers "want reminders here?" (15.12)
    const of = await store.get('shm:offer:' + chat);
    if (of && Date.now() - of.at < 3 * 864e5 && /^\s*(כן|בטח|אשמח|יאללה|ברור|אוקי|בסדר|תזכיר|👍)/.test(text)) {
      await store.delete('shm:offer:' + chat); await store.put('shm:remind:' + chat, { at: Date.now() });
      return waSend(env, chat, ['מעולה 👍 אלה המעקבים שלך על פגישות שהתקיימו:', '', '📌 *היום 15.12 12:00* – דניאל טולדו, אריה אוזבנד', '📌 *רביעי 16.12 12:00* – הרב מאיר ויעקב', '📌 *חמישי 17.12 12:00* – מרדכי צרפתי, מיקי גליה, אמציה חוטר', '📌 *5.1 12:00* – שי מועלם', '', 'אחרי כל שיחה – תכתוב או תקליט לי בקצרה מה הלקוח אמר, ואני אעדכן בבמבי ואקבע את המעקב הבא 🙏'].join('\n'));
    }
  }
  if (chat !== OWNER && chat.endsWith('@c.us') && text && !/\?\s*$/.test(text)) { // agent's short answers about his files -> Bambi work, no questions asked (15.12)
    const rp = Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat).map(([k, r]) => ({ ...r, id: k.slice(5) }))[0];
    if (rp) { try { const { agentFiles, agentViaJ2 } = await import('./agentfiles.mjs'); const q = String(md.quotedMessage?.textMessage || md.quotedMessage?.extendedTextMessage?.text || '');
      const cv = await store.get('assist:conv:' + chat); if (cv && Date.now() - (cv.at || 0) < 40 * 60e3) throw 'conv'; // a checked flow is waiting for his answer (notes / confirm)
      let j2 = null; try { j2 = await agentViaJ2({ env, docs, store, chat, text, quoted: q, rep: rp, today: ilNow().date, now: ilNow() }); } catch (e) { await store.put('af:j2err', String(e && e.stack || e).slice(0, 400)); }
      if (j2) { await store.delete('agpost:chat:' + mobileOf(chat)); return waSend(env, chat, j2); } // Johnny 2 (reads the conversation) first – 16.12 fix: it was running after the old flow
      const a = await agentFiles({ env, docs, store, chat, text, quoted: q, rep: rp, today: ilNow().date }); if (a) return waSend(env, chat, a); } catch (e) { if (e !== 'conv') await store.put('af:err', String(e && e.stack || e).slice(0, 300)); } }
  }
  if (chat !== OWNER && chat.endsWith('@c.us') && text && /סיימתי|סידרתי|עדכנתי|טיפלתי|בוצע|טופל/.test(text)) { // agent done with the urgent files (14.12)
    const u = await store.get('urgent:' + chat);
    if (u && Date.now() - u.at < 3 * 864e5) { await store.delete('urgent:' + chat); const c = docs['config/main'] || {};
      for (const ph of [c.mgrPhone, c.partnerPhone].filter(Boolean)) await waSend(env, ph, `✅ ${u.name} כתב/ה שסיים/ה לטפל בתיקים הדחופים (${u.clients.join(', ')}).\nכתוב לי "תבדוק תיקים דחופים" ואעבור על התיקים שוב.`);
      return waSend(env, chat, 'תודה רבה 🙏 עדכנתי את חיים ובן.'); }
  }
  if (chat !== OWNER && chat.endsWith('@c.us') && text && !md.quotedMessage && !/^\s*(לא|זה לא|תבטל|בטל)\b/.test(text)) { const { agentSummary } = await import('./invites.mjs'); if (await agentSummary({ docs, st: store, send: (to, t) => waSend(env, to, t), chat, text })) return; }
  if (chat !== OWNER && chat.endsWith('@c.us') && text) { // agent answers the 09:00 "meetings that took place" list
    const ag = await store.get('agm:sent:' + chat), qt = String(md.quotedMessage?.textMessage || '');
    if (ag && ag.list?.length && Date.now() - ag.at < 30 * 3600e3 && (/שהתקיימו אצלך/.test(qt) || /רלוונט/.test(text) || /^\s*\d{1,2}\s*[.)\-:]/m.test(text))) {
      const { agentReply } = await import('./brain.mjs'), r = await agentReply(env, ag.list, text);
      if (r) {
        const rep = docs['reps/' + ag.repId] || {}, first = String(rep.name || '').split(' ')[0], fem = /^(ימית|מאי|מיכל)$/.test(first) || rep.female;
        const skip = (await store.get('agm:skip:' + ag.repId)) || {}, notes = (await store.get('agm:notes:' + ag.repId)) || {};
        const mg = (await store.get('doc:mgmt/irrelevant')) || { list: [] }, cfg = docs['config/main'] || {}, out = [];
        for (const x of r.irrelevant) { const m = ag.list[x.i]; skip[m.key] = ilNow().date; mg.list.push({ at: ilNow().date, agent: rep.name, client: m.client, ph5: m.ph5, meeting: m.date, reason: x.reason }); out.push(`• ${m.client}${m.ph5 ? ' …' + m.ph5 : ''} (פגישה ${m.date.slice(8, 10)}.${m.date.slice(5, 7)})${x.reason ? ' – ' + x.reason : ''}`); }
        for (const x of r.updates) notes[ag.list[x.i].key] = { at: ilNow().date, note: x.note };
        await store.put('agm:skip:' + ag.repId, skip); await store.put('agm:notes:' + ag.repId, notes); mg.list = mg.list.slice(-300); await store.put('doc:mgmt/irrelevant', mg);
        if (out.length) for (const ph of [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone].filter(Boolean)) await waSend(env, ph, `🗂️ רשימת הנהלה – ${rep.name} ${fem ? 'סימנה' : 'סימן'} כלא רלוונטי:\n${out.join('\n')}`);
        return waSend(env, chat, `תודה ${first} 🙏 עדכנתי.${out.length ? `\nהורדתי מהרשימה: ${r.irrelevant.map(x => ag.list[x.i].client).join(', ')}` : ''}${r.updates.length ? `\nרשמתי עדכון ל־${r.updates.length} פגישות.` : ''}\nעבודה טובה! 💪`);
      }
    }
  }
  if (chat !== OWNER && chat.endsWith('@c.us') && text) { // reply to the morning cancellations list
    const cs = await store.get('canc:sent:' + chat), qt = String(md.quotedMessage?.textMessage || md.quotedMessage?.caption || '');
    const looks = /הביטולים שלך/.test(qt) || /מעוניינ|ניסיתי|לא (היה |היו )?(עלי|אצלי|שלי)|לא קבעתי|לא אני|תיאמתי|קבעתי|לא עונ/.test(text);
    if (cs && cs.list?.length && Date.now() - cs.at < 30 * 3600e3 && looks && !/^\s*(תודה|סבבה|אוקיי|ok|👍)\s*$/i.test(text)) {
      const { cancReply } = await import('./brain.mjs'), { cancCheer } = await import('./johnny.mjs');
      const r = await cancReply(env, cs.list, text);
      if (r) {
        const rep = docs['reps/' + cs.repId] || {}, first = String(rep.name || '').split(' ')[0], fem = /^(ימית|מאי|מיכל)$/.test(first) || rep.female;
        const skip = (await store.get('canc:skip:' + cs.repId)) || {}, done = [...r.not_interested, ...r.rebooked, ...r.not_mine];
        for (const i of done) skip[cs.list[i].key] = cs.date || true;
        await store.put('canc:skip:' + cs.repId, skip);
        const L = [`תודה ${first} 🙏${done.length ? ` עדכנתי – לא אשלח לך שוב את ${done.length === cs.list.length ? 'הביטולים האלה' : done.map(i => cs.list[i].client).join(', ')}.` : ''}`];
        if (r.not_mine.length) L.push(`לגבי ${r.not_mine.map(i => cs.list[i].client).join(', ')} – כרגע אין לי יכולת לעזור לך עם לידים שלא ${fem ? 'עלייך, את מוזמנת' : 'עליך, אתה מוזמן'} לפנות לעידו לסיוע 🙏`);
        L.push('', cancCheer(fem));
        return waSend(env, chat, L.join('\n'));
      }
    }
  }
  if (chat !== OWNER && chat.endsWith('@c.us') && text) { // coordinators: Johnny 2 (reads the conversation) decides first – 15.12
    const rp = Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat).map(([k, r]) => ({ ...r, id: k.slice(5) }))[0];
    const cv = rp && await store.get('assist:conv:' + chat), busy = cv && Date.now() - cv.at < 40 * 60e3;
    if (rp && !busy && env.ANTHROPIC_API_KEY) { const { isAgent } = await import('./johnny.mjs');
      if (!isAgent(rp)) { try { const q = String(md.quotedMessage?.textMessage || md.quotedMessage?.extendedTextMessage?.text || '');
        const t = await J2.coordFirst(env, docs, rp, chat, text, q, ilNow(), store);
        if (t) { if (t.conv) await store.put('assist:conv:' + chat, { ...t.conv, at: Date.now() }); J2.HANDLED.add(chat); return waSend(env, chat, t.reply); }
      } catch (e) { await store.put('j2:lastErr', String(e && e.stack || e).slice(0, 400)); } } }
  }
  if (chat !== OWNER && await assist({ env, docs, store, send: (to, t, q) => waSend(env, to, t, q), body, owner: OWNER })) return;
  if (chat === OWNER && text) { // Haim only: fix new leads -> Ben Reuveni + status "חדש"
    const fx = await store.get('nlfix:' + chat);
    if (fx && Date.now() - fx.at < 60 * 60e3 && /^\s*(1|2|כן|לא)\s*$/.test(text)) {
      await store.delete('nlfix:' + chat);
      if (/^\s*(2|לא)\s*$/.test(text)) return waSend(env, chat, '👍 לא שיניתי כלום.');
      const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'newleads-fix', chat, list: fx.list }); await store.put('bambi:jobs', jobs.slice(-200));
      return waSend(env, chat, `מתקן ${fx.list.length} לידים בבמבי ⏳ אעדכן כשאסיים.`);
    }
    if (/(תתקן|תסדר|תעביר|לתקן|לסדר).*(לידים|ליד)\s*(ה)?חדשים|(לידים|ליד)\s*(ה)?חדשים.*(לבן|על בן|בן ראובני)/.test(text)) {
      const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'newleads', fix: true, chat }); await store.put('bambi:jobs', jobs.slice(-200));
      return waSend(env, chat, 'בודק בבמבי אילו לידים חדשים לא על בן ראובני / לא בסטטוס "חדש" ⏳');
    }
  }
  { // "כמה לידים חדשים?" – Haim, Ben Reuveni, Ido: ask the robot to read Bambi now
    const cfg = docs['config/main'] || {}, mgrs = [OWNER, waChat(cfg.partnerPhone), waChat(cfg.idoPhone)];
    // Haim: quick picture of the fallen leads (last notes), then act per number: "חדש 1,3" / "מרגל 2" / "לבן 4"
    if (chat === OWNER && text && /נפלו\s*בין\s*הכיסאות|בלי\s*משימה\s*עתידית/.test(text) && /תמונת\s*מצב|פירוט|משימות\s*אחרונות|הערות/.test(text)) {
      const st = (text.match(/סטטוס\s+(.+)$/) || [])[1] || (/\bחדש\b/.test(text.replace(/תמונת מצב/, '')) ? 'חדש' : '');
      const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'fallen-notes', chat, statusFilter: st.trim() }); await store.put('bambi:jobs', jobs.slice(-200));
      return waSend(env, chat, `נכנס לתיקים של הלידים שנפלו בין הכיסאות${st ? ` (סטטוס ${st})` : ''} וקורא את המשימות האחרונות ⏳ (כמה דקות)`);
    }
    if (chat === OWNER && text) {
      const sel = await store.get('fallen:sel:' + chat);
      const pend = await store.get('fallen:act:' + chat);
      if (pend && /^\s*(1|2|כן|לא)\s*$/.test(text)) {
        await store.delete('fallen:act:' + chat);
        if (/^\s*(2|לא)\s*$/.test(text)) return waSend(env, chat, '👍 לא שיניתי כלום.');
        const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'fallen-act', acts: pend.acts, chat }); await store.put('bambi:jobs', jobs.slice(-200));
        return waSend(env, chat, `מבצע בבמבי ${pend.acts.length} פעולות ⏳ אעדכן כשאסיים.`);
      }
      if (sel && Date.now() - sel.at < 6 * 3600e3 && /^\s*(חדש|חידוש|מרגל|לבן|העבר|תעביר)/.test(text)) {
        const acts = [], words = { 'חדש': 'renew', 'חידוש': 'renew', 'מרגל': 'spy', 'לבן': 'ben', 'העבר': 'ben', 'תעביר': 'ben' }, label = { renew: 'חידוש (כתר פעיל + מחיקת משימה אחרונה + לבן ראובני)', spy: 'סטטוס חשוד כמרגל', ben: 'העברה לבן ראובני' };
        for (const part of text.split(/\n|;/)) { const m = /^\s*(חדש|חידוש|מרגל|לבן|העבר|תעביר)[^\d]*([\d,\s\-–]+)/.exec(part); if (!m) continue;
          const nums = []; for (const t of m[2].split(/[,\s]+/).filter(Boolean)) { const r = /^(\d+)[\-–](\d+)$/.exec(t); if (r) for (let i = +r[1]; i <= +r[2]; i++) nums.push(i); else nums.push(+t); }
          for (const k of nums) { const it = sel.items[k - 1]; if (it) acts.push({ n: k, cid: it.cid, name: it.name, act: words[m[1]] }); } }
        if (!acts.length) return waSend(env, chat, 'לא הבנתי אילו מספרים. דוגמה: "חדש 1,3" / "מרגל 2" / "לבן 4-6"');
        await store.put('fallen:act:' + chat, { acts, at: Date.now() });
        return waSend(env, chat, `רק לוודא:\n${acts.map(a => `${a.n}. ${a.name} – ${label[a.act]}`).join('\n')}\n\nלבצע? תענה רק במספר:\n1. כן\n2. לא`);
      }
    }
    if (text && mgrs.includes(chat) && /(מאושר|אישרו|אישר|אישורי\s*הגעה|אישור\s*הגעה|לא אישרו|ממתינ)/.test(text) && /פגיש/.test(text)) { // Haim / Ben / Ido: which meetings are confirmed (Haim 22.12: Ben is a manager)
      const { date } = ilNow(), tm = /מחר/.test(text); let d = date; if (tm) { d = new Date(Date.parse(date + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10); while (new Date(d + 'T12:00:00Z').getUTCDay() > 4 && new Date(d + 'T12:00:00Z').getUTCDay() !== 6) d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10); }
      const cal = (docs['days/' + d]?.cal || []).filter(m => !m.canc).sort((a, b) => String(a.time).localeCompare(String(b.time)));
      const dn = `${['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][new Date(d + 'T12:00:00Z').getUTCDay()]} ${+d.slice(8)}.${+d.slice(5, 7)}`;
      if (!cal.length) return waSend(env, chat, `📅 אין פגישות פעילות ביומן ל${tm ? 'מחר' : 'היום'} (${dn})`);
      const cf = {}; for (const m of cal) if (m.taskId) { const inv = await store.get('inv:' + m.taskId); cf[m.taskId] = !!(m.conf || inv?.conf || await store.get('conf:' + m.taskId)); }
      const rn = id => String(docs['reps/' + id]?.name || '').split(' ')[0] || '—', isC = m => m.conf || cf[m.taskId], ok = cal.filter(isC), wait = cal.filter(m => !isC(m));
      const line = m => `${m.time} *${m.client}* · ${rn(m.rep)}`;
      return waSend(env, chat, [`📅 *פגישות ${tm ? 'מחר' : 'היום'} – ${dn}*`, `סה״כ ${cal.length} · ✅ ${ok.length} אישרו · ⏳ ${wait.length} ממתינים`, '', ...(ok.length ? ['✅ *אישרו הגעה:*', ...ok.map(line), ''] : []), ...(wait.length ? ['⏳ *עוד לא אישרו:*', ...wait.map(line)] : [])].join('\n').trim());
    }
    if (text && mgrs.includes(chat) && /נפלו\s*בין\s*הכיסאות|בלי\s*משימה\s*עתידית/.test(text)) {
      const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'fallen', chat }); await store.put('bambi:jobs', jobs.slice(-200));
      return waSend(env, chat, 'בודק בבמבי את "נפלו בין הכיסאות" – לידים בלי משימה עתידית ⏳ (כדקה)');
    }
    if (text && mgrs.includes(chat) && /לידים\s*חדשים|כתר|לא\s*מטופלים|ליד(ים)?\s*פתוחים/.test(text) && !/סיכום/.test(text)) {
      const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'newleads', chat }); await store.put('bambi:jobs', jobs.slice(-200));
      return waSend(env, chat, 'בודק בבמבי כמה לידים חדשים יש עכשיו ⏳ (כחצי דקה)');
    }
  }
  if (chat !== OWNER && text && env.ANTHROPIC_API_KEY && chat === waChat((docs['config/main'] || {}).partnerPhone)) { // Ben Reuveni may ask about the numbers
    const u = await understand(env, text, { today: ilNow().date, role: 'שותף', name: 'בן ראובני' });
    if (u?.intent === 'question') { const { dataSnapshot } = await import('./johnny.mjs'); const a = await answer(env, text, dataSnapshot(docs, ilNow().date)); if (a) return waSend(env, chat, a); }
  }
  if (chat !== OWNER) { // not Haim and not a coordinator: no action, just let Haim know
    if (!chat.endsWith('@g.us') && text) { // 31.12 Haim: a client of ours (got an invite) writes free text -> his coordinator + the group + a note in Bambi, and the client hears it was passed on
      const ph0 = chat.replace('@c.us', '').replace(/^972/, '0'), tid0 = await store.get('inv:chat:' + ph0), inv0 = tid0 && await store.get('inv:' + tid0);
      if (inv0) { const I = await import('./invites.mjs'), cfg0 = docs['config/main'] || {}, rep0 = docs['reps/' + inv0.repId] || {}, rf = String(rep0.name || 'המתאם').split(' ')[0], when0 = `${inv0.date.slice(8, 10)}.${inv0.date.slice(5, 7)} ${inv0.time}`;
        const msg0 = `📩 *חמ דרך ארץ עדכונים:* ${inv0.client} (${rf}, פגישה ${when0}) כתב/ה לג׳וני:\n"${text.slice(0, 400)}"\n\n📞 ${rf} – לחזור אליו/ה בבקשה 🙏`;
        await I.toParties(docs, inv0, (to, t) => waSend(env, to, t), msg0); if (cfg0.waGroup) await waSend(env, cfg0.waGroup, msg0);
        if (inv0.clientId) { const { noteJob } = await import('./getjohnny.mjs'); await noteJob(store, inv0.clientId, inv0.client, `הלקוח כתב לג'וני (פגישה ${when0}): "${text.slice(0, 300)}" – הועבר ל${rf} לחזרה`, { subject: 'הודעה מהלקוח לג׳וני', repName: rep0.name || 'חיים' }); }
        await waSend(env, chat, `תודה ${inv0.first || ''} 🙏 העברתי את ההודעה ל${rf}, ${/^(ימית|מאי|מיכל|טל)$/.test(rf) ? 'היא תחזור' : 'הוא יחזור'} אליך.`.replace('  ', ' '));
        await waSend(env, OWNER, `📩 ${inv0.client} כתב/ה לג׳וני – העברתי ל${rf}, לקבוצה ותיעדתי בבמבי:\n"${text.slice(0, 300)}"`); return; }
      await waSend(env, OWNER, `📩 הודעה לג׳וני מ־${body.senderData?.senderName || ''} (${chat.replace('@c.us', '')}):\n${text.slice(0, 500)}\n\nלא ביצעתי כלום – אני מקבל הוראות רק ממך.`); }
    return;
  }
  const { date, time } = ilNow();
  if (/^\s*(הפעל|הצג|כבה)\s+מצב\s+מלחמה\s*$|^\s*שלח הודעת מלחמה ללקוחות של מחר\s*$|^\s*נוסח מרחב מוגן\s*:/.test(text)) { // מצב מלחמה – Haim's commands only (02.01.2027)
    const W = await import('./war.mjs'), cfgW = docs['config/main'] || {}, on = await W.isOn(store), nx = W.nextWork(ilNow().date), calN = (docs['days/' + nx]?.cal || []).filter(m => !m.canc);
    if (/^\s*נוסח מרחב מוגן\s*:/.test(text)) { const t = text.replace(/^\s*נוסח מרחב מוגן\s*:\s*/, '').trim(); if (t.length < 10) return waSend(env, OWNER, 'הנוסח קצר מדי 🙏'); await store.put('war:shelter', t); return waSend(env, OWNER, `✅ נוסח המרחב המוגן עודכן:\n🛡️ ${t}`); }
    if (/הפעל/.test(text)) { if (on) return waSend(env, OWNER, 'מצב מלחמה כבר פעיל 🛡️'); await store.put('war:on', { at: Date.now() });
      const staff = (await store.get('war:staffSent')) ? 'כבר נשלחה קודם' : 'תישלח לקבוצה ב־19:00';
      let rem = 0; for (const m of calN) { const i = await store.get('inv:' + m.taskId); if (i?.reminded && i.date === nx) rem++; }
      return waSend(env, OWNER, ['🛡️ *מצב מלחמה הופעל*', '', `👥 הודעה לצוות: ${staff}`, '📩 זימונים חדשים, תזכורות ערב ווידוא בוקר – בנוסחי מצב מלחמה', '⏸️ הושהו: התראות "אין פעולה בבמבי" ובדיקת התחברות בבוקר', '📊 דוח להנהלה כל יום ב־20:00',
        '', rem ? `⚠️ ${rem} מתוך ${calN.length} הלקוחות של ${fmtDayW(nx)} כבר קיבלו את התזכורת הרגילה. לשלוח להם גם את הודעת מצב המלחמה? כתוב: *שלח הודעת מלחמה ללקוחות של מחר*` : `הלקוחות של ${fmtDayW(nx)} יקבלו את הודעת מצב המלחמה בערב ב־19:00.`].join('\n')); }
    if (/כבה/.test(text)) { if (!on) return waSend(env, OWNER, 'מצב מלחמה לא פעיל.'); await store.delete('war:on'); await store.delete('war:staffSent');
      return waSend(env, OWNER, '✅ *מצב מלחמה כובה* – חזרו הנוסחים, התזכורות וההתראות הרגילים. המשימות וההיסטוריה נשמרו.'); }
    if (/שלח הודעת מלחמה/.test(text)) { if (!on) return waSend(env, OWNER, 'קודם צריך להפעיל מצב מלחמה 🙏'); const sh = await W.shelter(store), sent = [], skip = [];
      for (const m of calN) { const i = await store.get('inv:' + m.taskId); if (!i || i.mode !== 'live' || !i.phone || i.kind !== 'office' || i.brand === 'lefkada') { skip.push(m.client); continue; } if (i.warBlast || i.postponed) continue;
        i.warBlast = Date.now(); i.reminded = i.reminded || Date.now(); await store.put('inv:' + m.taskId, i); const I2 = await import('./invites.mjs'), r = await waSend(env, i.phone, W.blastText(i, sh, I2.coordOf(docs['reps/' + i.repId] || {}))); (r?.ok === false ? skip : sent).push(`${m.time} ${m.client}`); }
      return waSend(env, OWNER, [`📩 *הודעת מצב מלחמה – ${fmtDayW(nx)}*`, `נשלחה ל־${sent.length}:`, ...sent.map(x => '• ' + x), ...(skip.length ? ['', `לא נשלחה (${skip.length}): ${skip.join(', ')}`] : [])].join('\n')); }
    const L = (await store.get('war:log')) || [];
    return waSend(env, OWNER, [`🛡️ *מצב מלחמה: ${on ? 'פעיל ✅' : 'כבוי'}*`, `🛡️ מרחב מוגן: ${await W.shelter(store)}`, '', on ? await W.report(docs, store, ilNow().date) : '', '', `סה״כ מאז ההפעלה: ${L.filter(x => x.k === 'pp').length} דחיות, ${L.filter(x => x.k === 'call').length} בקשות שיחה`].join('\n').trim());
  }
  if (/הפעל.*פגישות (ה)?סוכנים/.test(text)) { await store.put('agm:ready', Date.now()); return waSend(env, OWNER, '✅ הופעל: מחר ב־9:00 הסוכנים יקבלו את רשימת הפגישות שלהם.'); }
  if (/עצור.*פגישות (ה)?סוכנים/.test(text)) { await store.delete('agm:ready'); return waSend(env, OWNER, '⏸️ עצרתי את רשימת הפגישות לסוכנים.'); }
  if (/פגישות (ה)?סוכנים|דוגמ.*סוכנים/.test(text)) { // preview of the 09:00 agents' lists, to Haim only
    const { isAgent, agentMeetings } = await import('./johnny.mjs'), out = [];
    for (const [k, r] of Object.entries(docs)) if (k.startsWith('reps/') && (r.active !== false || r.reassignTo) && isAgent(r)) { const a = agentMeetings(docs, k.slice(5), date, ({ ...((await store.get('rv:ok')) || {}), ...((await store.get('agm:skip:' + k.slice(5))) || {}) })); out.push(a ? `👤 *${r.name}*\n${a.text}` : `👤 *${r.name}* – אין פגישות שסומנו V בשבועיים האחרונים`); }
    for (const t of out) await waSend(env, OWNER, t);
    return;
  }
  if (/חתימה ירוקה/.test(text) && /בדיק|תבניות|טסט/.test(text)) {
    const T = await import('./twosign.mjs');
    try { const c = (await store.get('2sign')) || {}; if (!c.cbKey) { c.cbKey = crypto.randomUUID().replace(/-/g, '').slice(0, 20); await store.put('2sign', c); }
      const r = await T.findTemplates(store, (/תבניות\s+(.+)/.exec(text) || [])[1] || 'סודיות');
      const list = String(r.txt || '').slice(0, 1500);
      return waSend(env, OWNER, `✅ התחברתי לחתימה ירוקה.\nחיפוש תבנית "סודיות": ${r.status}\n${list}\n\nכתובת ה־CALLBACK לאחר חיתום (להדביק בהגדרות API):\nhttps://scoreboard.haimarko-live.workers.dev/api/2sign-cb?k=${c.cbKey}`); }
    catch (e) { return waSend(env, OWNER, '❌ חתימה ירוקה: ' + e.message); }
  }
  if (/תבנית\s*(ה)?סודיות\s*(\d+)/.test(text)) { const id = /תבנית\s*(ה)?סודיות\s*(\d+)/.exec(text)[2]; const c = (await store.get('2sign')) || {}; c.ndaTemplateId = id; await store.put('2sign', c); return waSend(env, OWNER, `✅ תבנית הסכם הסודיות: ${id}`); }
  { // 2sign password (Haim, when the client-secret login is not enabled) – stored only in Johnny's storage
    const m = /(?:2sign|חתימה ירוקה)/i.test(text) && /(?:סיסמה|סיסמא|password)/i.test(text) ? /[:\-]\s*[("'“\[]?(\S{4,}?)[)"'”\]]?\s*$/.exec(text.trim()) : null;
    if (m && chat === OWNER) { const cur = (await store.get('2sign')) || {}; await store.put('2sign', { ...cur, email: cur.email || 'Haimarko.live@gmail.com', password: m[1], at: Date.now() }); await store.delete('2sign:tok');
      return waSend(env, OWNER, '🔐 שמרתי. עכשיו *תמחק את ההודעה עם הסיסמה* מהצ\'אט 🙏\nואז תכתוב לי: חתימה ירוקה בדיקה'); }
  }
  { // 2sign (חתימה ירוקה) API secret from Haim – stored in Johnny's storage only
    const m = /(?:2sign|חתימה ירוקה)[^\n]*?(?:מפתח|secret|key)[^\w-]*([\w\-+/=]{16,})/i.exec(text);
    if (m) { const cur = (await store.get('2sign')) || {}; await store.put('2sign', { ...cur, clientId: cur.clientId || '14f54e8a-1054-43bb-a9a7-856da60932c6', secret: m[1], at: Date.now() });
      return waSend(env, OWNER, '🔐 שמרתי את המפתח של חתימה ירוקה (לא בקוד ולא בשום מקום אחר).\nכדאי למחוק עכשיו את ההודעה עם המפתח מהצ\'אט 🙏'); }
  }
  if (/(תבדוק|בדיקת|בדוק).*(תיקים|תיקי)/.test(text)) {
    const toAgents = /לסוכנים|תשלח|ותשלח/.test(text), { date } = ilNow(), from = new Date(Date.parse(date + 'T12:00:00Z') - 14 * 864e5).toISOString().slice(0, 10); // report only, unless Haim says "…ותשלח לסוכנים" (15.12)
    { const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'meeting-review', chat: OWNER, ...(toAgents ? {} : { report: 1, from, to: date }), list: (await import('./review.mjs')).reviewList(docs, date) }); await store.put('bambi:jobs', jobs.slice(-200)); }
    return waSend(env, OWNER, toAgents ? 'עובר על כל תיקי הפגישות של 14 הימים האחרונים ⏳ כל סוכן עם תיק לא מסודר יקבל בקשה דחופה, ואתה ובן תקבלו סיכום.' : 'עובר על כל תיקי הפגישות של 14 הימים האחרונים ⏳ הדוח יגיע *רק אליך* (בלי הודעות לסוכנים). לשליחה לסוכנים: "תבדוק תיקים ותשלח לסוכנים".');
  }
  if (/זימון/.test(text) && /בדיק|טסט|נסה/.test(text) && /[\w.+-]+@[\w-]+\.[\w.]+/.test(text)) {
    const { gasCall } = await import('./invites.mjs'), email = text.match(/[\w.+-]+@[\w-]+\.[\w.]+/)[0];
    const r = await gasCall(store, { action: 'invite', email, start: new Date(Date.now() + 864e5).toISOString(), title: 'בדיקה – זימון מג׳וני (אפשר למחוק)', description: 'בדיקת חיבור המייל של ג׳וני.' });
    return waSend(env, OWNER, r.ok ? `✅ נשלח זימון בדיקה מ־info@hmde.co.il אל ${email}` : `❌ זה לא עבד: ${r.error || ''}`);
  }
  if (/וידוא/.test(text) && /עצור|בטל/.test(text)) { await store.put('vfy:stop', 1); return waSend(env, OWNER, '⏸️ וידוא ההגעה של 17:30 בוטל.'); }
  if (/זימונים/.test(text) && /הפעל|עצור|טסט|מצב/.test(text)) {
    const m = /הפעל/.test(text) ? 'live' : /עצור/.test(text) ? 'off' : /טסט/.test(text) ? 'test' : null;
    if (m) await store.put('inv:mode', m);
    const cur = m || (await store.get('inv:mode')) || 'test';
    return waSend(env, OWNER, { live: '✅ זימונים ללקוחות – פעיל. כל פגישה חדשה במשרד מקבלת זימון בוואטסאפ + תזכורת ב־19:00 ערב לפני.', off: '⏸️ זימונים ללקוחות – כבוי.', test: '🧪 זימונים – מצב טסט: כל זימון מגיע רק אליך לבדיקה.' }[cur]);
  }
  if (/בן ראובני בלבד|רק בן ראובני|שני סוכנים|2 סוכנים/.test(text)) {
    const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'owners-sweep', chat: OWNER }); await store.put('bambi:jobs', jobs.slice(-200));
    return waSend(env, OWNER, 'עובר על כל הלידים בדוח "חדשים 2026" ומשאיר בכל תיק רק את בן ראובני ⏳ (כמה דקות)');
  }
  if (/רשימת (ה)?הנהלה|לא רלוונטיים/.test(text)) {
    const mg = (await store.get('doc:mgmt/irrelevant')) || { list: [] }, L = mg.list.slice(-40);
    return waSend(env, OWNER, L.length ? '🗂️ רשימת הנהלה – פגישות שהסוכנים סימנו כלא רלוונטיות:\n' + L.map(x => `• ${x.client}${x.ph5 ? ' …' + x.ph5 : ''} – ${String(x.agent || '').split(' ')[0]} (פגישה ${x.meeting.slice(8, 10)}.${x.meeting.slice(5, 7)})${x.reason ? ' – ' + x.reason : ''}`).join('\n') : 'הרשימה ריקה כרגע 👍');
  }
  if (/הודעת (ה)?חיסורים/.test(text) && /שלח|תשלח/.test(text)) {
    const list = repList(docs).map(([, r]) => ({ name: r.name, phone: r.phone, text: ABSENCE_MSG }));
    await store.put('wa:pending', { at: Date.now(), list });
    return waSend(env, OWNER, `אשלח את הודעת החיסורים ל־${list.length} מתאמים: ${list.map(x => String(x.name).split(' ')[0]).join(', ')}\nלשלוח? כתוב *כן*`);
  }
  if (/^\s*(מאושר|מאשר|אושר|אישור)\s*[.!]?\s*$/.test(text) && !(await store.get('approve:' + chat)) && !(await store.get('wa:pending'))) return waSend(env, OWNER, 'אין כרגע בקשה שמחכה לאישור שלך 👍\nבקשה שצריכה אישור מגיעה עם "1. כן / 2. לא" – ואז עונים 1.');
  if (env.ANTHROPIC_API_KEY && text && !/^(כן|לא|\d)$/.test(text.trim()) && !(await store.get('wa:pending'))) { // Haim in free text
    const u = await understand(env, text, { today: date, role: 'מנכ"ל', name: 'חיים' });
    if (u && !u.error) {
      if (u.intent === 'docs') { await startDocs(store, chat, { phone: u.phone || u.phone_tail, client: u.client, expect: u.docs || [] }); return waSend(env, OWNER, `בשמחה 👍 שלח לי את ${(u.docs || []).length ? u.docs.map(k => k === 'id' ? 'תעודת הזהות' : 'הסכם הסודיות').join(' ואת ') : 'המסמכים'}${u.phone || u.phone_tail ? '' : ' ואת מספר הטלפון של הלקוח'}.`); }
      if (u.intent === 'question') { const { dataSnapshot } = await import('./johnny.mjs'); const a = await answer(env, text, dataSnapshot(docs, date)); if (a) return waSend(env, OWNER, a); }
      if (u.intent === 'board') { if (!/קבוצה/.test(text)) text = 'לוח'; } else if (u.intent === 'disconnected') text = 'מנותקים';
      else if (u.intent === 'weekly_summary' && !/סיכום.*שבוע|שבועי/.test(text)) text = 'סיכום שבועי ' + text;
      else if (u.intent === 'daily_summary' && !/סיכום/.test(text)) text = 'סיכום יומי ' + text;
      else if ((u.intent === 'greeting' || u.intent === 'other') && u.reply && !/לוח|מנותק|יומן|סיכום|תשלח|שלח|קבוצה/.test(text)) return waSend(env, OWNER, u.reply);
    } else if (u?.error) await store.put('wa:lastErr', { at: new Date().toISOString(), err: 'brain ' + u.error });
  }
  const q = text.replace(/[?!.]/g, '');
  let a;
  { // "שלח (את הלוח) בקבוצה": screenshot of the TV board to the group (robot takes it now)
    const grp = /(שלח|תשלח|לשלוח).*(בקבוצה|לקבוצה)/.test(text), wantBoard = /לוח/.test(text);
    const lastBoard = Date.now() - ((await store.get('owner:lastBoard')) || 0) < 15 * 60e3, ask = await store.get('owner:grpAsk');
    if ((grp && (wantBoard || lastBoard)) || (ask && Date.now() - ask < 10 * 60e3 && wantBoard)) {
      await store.delete('owner:grpAsk');
      const cfg = docs['config/main'] || {};
      if (cfg.boardShotAdhoc) { // robot screenshot (needs the updated robot on the home PC)
        const jobs = (await store.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'boardshot', chat: OWNER }); await store.put('bambi:jobs', jobs.slice(-200));
        return waSend(env, OWNER, 'מצלם את הלוח ושולח לקבוצה 📊 (כחצי דקה)');
      }
      if (!cfg.waGroup) return waSend(env, OWNER, 'לא מוגדרת קבוצה 🙏');
      const r = await waSend(env, cfg.waGroup, boardText(docs, ilNow().date, ilNow().time) + '\n\nיאללה צוות, ממשיכים לדחוף! 💪');
      return waSend(env, OWNER, r.ok ? '✅ שלחתי את הלוח לקבוצה.' : 'לא הצלחתי לשלוח לקבוצה 🙏');
    }
    if (grp) { await store.put('owner:grpAsk', Date.now()); return waSend(env, OWNER, 'מה לשלוח לקבוצה? למשל "את הלוח" 🙂'); }
  }
  const pend = await store.get('wa:pending');
  const pending = pend && Date.now() - pend.at < 20 * 60 * 1000 ? pend.list : null;
  const cfgM = docs['config/main'] || {}, isMgr = chat === OWNER || [cfgM.mgrPhone, cfgM.idoPhone, cfgM.partnerPhone].filter(Boolean).map(waChat).includes(chat);
  const res = isMgr ? johnny(docs, text, pending) : null; // 27.12: sending summaries to all coordinators is for Haim / managers only (Yamit's meeting summary was read as "send a daily summary")
  if (res?.send) {
    await store.delete('wa:pending'); let ok = 0; const bad = [];
    for (const x of res.send) { const r = await waSend(env, x.phone, x.text); r.ok ? ok++ : bad.push(x.name); }
    return waSend(env, OWNER, `✅ נשלחו ${ok} הודעות.${bad.length ? ' לא נשלח ל: ' + bad.join(', ') : ''}`);
  }
  if (res?.clear) await store.delete('wa:pending');
  if (res?.pending) await store.put('wa:pending', { at: Date.now(), list: res.pending });
  if (res?.reply) { for (let i = 0; i < res.reply.length; i += 3800) await waSend(env, OWNER, res.reply.slice(i, i + 3800)); return; }
  if (/לוח|מצב|סטטוס|תוצאות|מי מוביל/.test(q)) { a = boardText(docs, date, time); await store.put('owner:lastBoard', Date.now()); }
  else if (/מנותק/.test(q)) { const b = boardText(docs, date, time).split('\n').filter(l => l.includes('מנותק')); a = b.length ? '🔴 מנותקים עכשיו:\n' + b.join('\n') : 'אף אחד לא מנותק כרגע 👍'; }
  else {
    if (env.ANTHROPIC_API_KEY && /\?|כמה|מי |מה |איך|מתי|למה|איזה/.test(text)) { const { dataSnapshot } = await import('./johnny.mjs'); const x = await answer(env, text, dataSnapshot(docs, date)); if (x) return waSend(env, OWNER, x); }
    a = ['📋 *מה אני יודע לעשות*', '',
      '*📊 נתונים*', '▫️ *לוח* – מצב הצוות עכשיו', '▫️ *מנותקים* – מי לא עובד כרגע', '▫️ *כמה לידים היום* – לידים לכל מתאם', '▫️ *יומן מחר* / *יומן 15.12* – הפגישות של יום', '▫️ *השוואה* – ג׳וני 2 מול ג׳וני הישן', '',
      '*📤 שליחה למתאמים*  _(יוצא רק אחרי שתאשר "כן")_', '▫️ *תשלח למתאמים לוודא הגעה למחר*', '▫️ *תשלח סיכום יומי*', '▫️ *תשלח סיכום שבועי*', '',
      '*⚙️ הגדרות*', '▫️ *חוקים* / *חוק חדש: …*', '▫️ *הפעל זימונים* / *עצור זימונים*', '',
      '💬 אפשר גם לשאול חופשי, למשל:', '_"מי הכי טוב החודש בהגעות?"_'].join('\n');
  }
  await waSend(env, OWNER, a);
}

export class Store extends DurableObject {
  constructor(ctx, env) { super(ctx, env); J2.setStore(ctx.storage); }
  async all() {
    const m = await this.ctx.storage.list({ prefix: 'doc:' });
    const docs = {};
    for (const [k, v] of m) docs[k.slice(4)] = v;
    return docs;
  }
  async read() { return this.all(); }
  async ndaRes() { return this.ctx.storage.get('ndaYamit:res'); }
  async ndaYamit2112() { // Haim 10:13: send Yamit an NDA with an open form; when she signs – the signed copy back to her on WhatsApp
    const st = this.ctx.storage; if (await st.get('once:ndaYamit2112c')) return; await st.put('once:ndaYamit2112c', 1); // Haim asked again 10:32
    if (Date.now() > Date.parse('2026-12-21T16:00:00Z')) return;
    const chat = '972559955589@c.us', E = await import('./esign.mjs'), rec = await E.createSign(st, { phone: '0559955589', name: '', chat, mode: 'wa', repName: 'חיים' });
    const link = `${(await st.get('sign:base')) || 'https://scoreboard.haimarko-live.workers.dev'}/s/${rec.token}`;
    const r = await waSend0(this.env, chat, `${BRAND}היי ימית 😇\nמצורף הסכם הסודיות של ח.מ דרך ארץ לחתימה דיגיטלית.\nלוקח פחות מ־2 דקות – רק להכין צילום של תעודת זהות / דרכון / רישיון נהיגה 🪪\n\n${link}\n\n⏳ הקישור בתוקף לשעה.\nאחרי החתימה ההסכם החתום יגיע אלייך לכאן בווטסאפ ✅`);
    const r2 = await waSend0(this.env, OWNER, r.ok ? '✍️ שלחתי לימית הסכם סודיות לחתימה (קישור פתוח, בתוקף לשעה).\nכשתחתום – ההסכם החתום + צילום התעודה יגיעו אליה בווטסאפ ✅' : '❌ לא הצלחתי לשלוח לימית את ההסכם: ' + (r.error || ''));
    await st.put('ndaYamit:res', { at: new Date().toISOString(), yamit: r, haim: r2, prev: await st.get('once:ndaYamit2112') || null });
  }
  async fix2112b() { // Haim 09:28: an old queued item (Dror "עובד מחובר") ran on his tap -> clear the old queue, re-send only Yamit's request with its own buttons
    const st = this.ctx.storage; if (await st.get('once:fix2112b')) return; await st.put('once:fix2112b', 1);
    if (Date.now() > Date.parse('2026-12-21T16:00:00Z')) return;
    await st.delete('offer:' + OWNER); await st.put('once:yamitNeta2112', 1);
    const chat = '972559955589@c.us', t = 'תבדוק אם נטע נעמי 0523454066 אישרה את הפגישה. הליד על שם מאי – אני מנהלת המכירות שצריכה להיפגש איתה';
    const item = { q: `📨 *ימית* ביקשה (08:22):\n"${t}"\n\n🤖 הליד על שם מאי – מחכה לאישור שלך`, kind: 'approve', data: { repChat: chat, repName: 'ימית', repFirst: 'ימית', text: t } };
    await J2.offerPush(OWNER, item); await sendOffer(this.env, OWNER, item);
  }
  async yamitNeta2112() { // Haim 21.12 09:05: Johnny 3 told Yamit "העברתי לחיים" but nothing arrived -> send it now with buttons
    const st = this.ctx.storage; if (await st.get('once:yamitNeta2112')) return; await st.put('once:yamitNeta2112', 1);
    if (Date.now() > Date.parse('2026-12-21T16:00:00Z')) return;
    const chat = '972559955589@c.us', t = 'תבדוק אם נטע נעמי 0523454066 אישרה את הפגישה. הליד על שם מאי – אני מנהלת המכירות שצריכה להיפגש איתה';
    const item = { q: `📨 *ימית* ביקשה (08:22):\n"${t}"\n\n🤖 הליד על שם מאי – ג'וני ענה לה שזה מחכה לאישור שלך\n(סליחה, הבקשה נתקעה ולא הגיעה אליך)`, kind: 'approve', data: { repChat: chat, repName: 'ימית', repFirst: 'ימית', text: t } };
    await J2.offerPush(OWNER, item); await sendOffer(this.env, OWNER, item);
  }
  async yamitRon1712() { // Haim 19:17 "לשלוח סודיות ולהעלות סודיות": Yamit's requests from the outage for רון גולן 054-3325388
    const st = this.ctx.storage; if (await st.get('once:yamitRon1712')) return; await st.put('once:yamitRon1712', 1);
    const chat = '972559955589@c.us', r = await fetch(`${greenBase(this.env)}/lastIncomingMessages/${this.env.GREEN_TOKEN}?minutes=300`); const j = await r.json().catch(() => []);
    const from = Date.parse('2026-12-17T16:15:00Z') / 1000, to = Date.parse('2026-12-17T16:25:00Z') / 1000;
    const media = (Array.isArray(j) ? j : []).filter(m => m.chatId === chat && m.timestamp >= from && m.timestamp <= to && m.downloadUrl).sort((a, b) => a.timestamp - b.timestamp);
    const files = media.map(m => ({ url: m.downloadUrl, name: m.fileName || '', mime: m.mimeType || '', desc: /pdf/i.test(m.mimeType || m.fileName || '') ? 'הסכם סודיות חתום' : 'צילום תעודת זהות' }));
    if (files.length) { const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'yr', status: 'pending', at: new Date().toISOString(), action: 'docs', rep: 'r1bvnxjz', repName: 'ימית ימית', chat,
      phone: '0543325388', client: 'רון גולן', clientId: '1135106167', clientName: 'רון גולן', files, what: `להעלות לתיק הלקוח: ${files.map(f => f.desc).join(' + ')}`, meeting: { client: 'רון גולן', ph5: '', date: '', time: '' } }); await st.put('bambi:jobs', jobs.slice(-200)); }
    await waSend(this.env, chat, `היי ימית 👋\nהייתה תקלה במערכת מ-16:25 עד 19:05 – סליחה 🙏\nחיים ביקש שאטפל עכשיו ב*רון גולן* 054-3325388:\n${files.length ? `📎 מעלה לתיק בבמבי: ${files.map(f => f.desc).join(' + ')} (${files.length} קבצים) ⏳` : '⚠️ לא מצאתי את הקבצים ששלחת ב-18:19 – אפשר לשלוח שוב? 🙏'}`);
    await ndaSend(this.env, st, { phone: '0543325388', name: 'רון גולן', chat, repId: 'r1bvnxjz', repName: 'ימית ימית', target: { clientId: '1135106167', name: 'רון גולן' } });
    await waSend(this.env, OWNER, `✅ רון גולן (ימית): נשלח לו הסכם סודיות דיגיטלי, ו-${files.length} קבצים (ההסכם הסרוק + ת״ז) בדרך לתיק בבמבי. אעדכן כשזה עולה.`);
  }
  async yamitRonDocs2() { // Haim 19:43: upload Yamit's documents (scanned NDA + ID photos, 18:19) to רון גולן's Bambi file – second try
    const st = this.ctx.storage; if (await st.get('once:yamitRonDocs3')) return; await st.put('once:yamitRonDocs3', 1); // 3rd: only the 2nd ID photo (it got 429 from Bambi)
    const chat = '972559955589@c.us', r = await fetch(`${greenBase(this.env)}/lastIncomingMessages/${this.env.GREEN_TOKEN}?minutes=300`); const j = await r.json().catch(() => []);
    const from = Date.parse('2026-12-17T16:15:00Z') / 1000, to = Date.parse('2026-12-17T16:25:00Z') / 1000;
    const media = (Array.isArray(j) ? j : []).filter(m => m.chatId === chat && m.timestamp >= from && m.timestamp <= to && m.downloadUrl).sort((a, b) => a.timestamp - b.timestamp);
    const files = media.map(m => ({ url: m.downloadUrl, name: m.fileName || '', mime: m.mimeType || '', desc: /pdf/i.test(m.mimeType || m.fileName || '') ? 'הסכם סודיות חתום' : 'צילום תעודת זהות' })).slice(2, 3);
    await st.put('yamitRonDocs2:n', { n: media.length, types: media.map(m => m.typeMessage + ':' + (m.mimeType || '')) });
    if (!files.length) return waSend(this.env, OWNER, '⚠️ לא מצאתי אצל וואטסאפ את הקבצים של ימית מ-18:19 (אולי פג התוקף). צריך שימית תשלח אותם שוב 🙏');
    const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'y2', status: 'pending', at: new Date().toISOString(), action: 'docs', rep: 'r1bvnxjz', repName: 'ימית ימית', chat,
      phone: '0543325388', client: 'רון גולן', clientId: '1135106167', clientName: 'רון גולן', files, what: `להעלות לתיק הלקוח: ${files.map(f => f.desc).join(' + ')}`, meeting: { client: 'רון גולן', ph5: '', date: '', time: '' } }); await st.put('bambi:jobs', jobs.slice(-200));
  }
  async netaAddr1712() { // 19:49 נטע נעמי sent her address and Johnny answered with the office address – correct it, tell May + managers
    const st = this.ctx.storage; if (await st.get('once:netaAddr1712')) return; await st.put('once:netaAddr1712', 1);
    const addr = 'מניה שוחט 11 דירה 1 ראשון לציון', tid = await st.get('inv:chat:0523454066'), inv = tid && await st.get('inv:' + tid), docs = await this.all(), cfg = docs['config/main'] || {};
    if (inv) { inv.address = addr; await st.put('inv:' + tid, inv); }
    await waSend(this.env, '0523454066', 'סליחה על ההודעה הקודמת 🙏\nקיבלתי את הכתובת שלך ✅\nעדכנתי את המתאמת של הפגישה 😇');
    const rep = inv && docs['reps/' + inv.repId], msg = `📍 *חמ דרך ארץ עדכונים:* ${inv?.client || 'נטע נעמי'} (${String(rep?.name || 'מאי').split(' ')[0]}${inv ? `, ${inv.date.slice(8, 10)}.${inv.date.slice(5, 7)} ${inv.time}` : ''}) שלחה כתובת לפגישה:\n"${addr}"\n\nלעדכן בבמבי שהפגישה בבית הלקוח (מיקום + סטטוס) 🙏`;
    for (const ph of [rep?.phone || '0506904454', cfg.mgrPhone, cfg.idoPhone].filter(Boolean)) await waSend(this.env, ph, msg);
  }
  async netaNote1712() { // Haim 20:30: document נטע נעמי's address in her Bambi file as a task marked done
    const st = this.ctx.storage; if (await st.get('once:netaNote1712')) return; await st.put('once:netaNote1712', 1);
    const tid = await st.get('inv:chat:0523454066'), inv = tid && await st.get('inv:' + tid), docs = await this.all();
    if (!inv?.clientId) return waSend(this.env, OWNER, '⚠️ נטע נעמי: לא מצאתי את מספר הלקוח שלה בבמבי – לא תיעדתי את הכתובת');
    const B = await import('./bmby.mjs'), rep = docs['reps/' + inv.repId] || {};
    let r; try { r = await B.doneNote(this.env, { clientId: inv.clientId, userId: B.userIdOf(rep.name), subject: 'כתובת לפגישה (מהלקוח בווטסאפ)', text: `הלקוחה שלחה כתובת לפגישה ${inv.date.slice(8, 10)}.${inv.date.slice(5, 7)} ${inv.time}: מניה שוחט 11 דירה 1 ראשון לציון` }); } catch (e) { r = { ok: false, error: String(e.message || e).slice(0, 150) }; }
    await st.put('netaNote:r', r);
    await waSend(this.env, OWNER, r.ok ? `✅ נטע נעמי: נוספה בתיק בבמבי משימה עם הכתובת, וסומנה "בוצע" (משימה ${r.id}) – לא תקפוץ לאף אחד.` : `⚠️ נטע נעמי: לא הצלחתי לתעד את הכתובת בבמבי (${r.error || r.status || ''}). צריך ידנית 🙏`);
  }
  async netaNote2() { // fix the failed note for נטע נעמי: close any half-made task, then a clean note; the result goes only to Haim
    const st = this.ctx.storage; if (await st.get('once:netaNote2')) return; await st.put('once:netaNote2', 1);
    const tid = await st.get('inv:chat:0523454066'), inv = tid && await st.get('inv:' + tid), docs = await this.all(), B = await import('./bmby.mjs');
    if (!inv?.clientId) return waSend(this.env, OWNER, '⚠️ נטע נעמי: אין לי את מספר הלקוח שלה בבמבי');
    const uid = B.userIdOf((docs['reps/' + inv.repId] || {}).name), prev = await st.get('netaNote:r');
    let fixed = []; try { fixed = await B.closeOurOpen(this.env, inv.clientId, '2026-12-17 20:00', uid); } catch (e) { fixed = [{ error: String(e.message || e).slice(0, 120) }]; }
    let r = { ok: false }; if (!fixed.some(x => x.status === 'completed')) { try { r = await B.doneNote(this.env, { clientId: inv.clientId, userId: uid, subject: 'כתובת לפגישה (מהלקוח בווטסאפ)', text: `הלקוחה שלחה כתובת לפגישה ${inv.date.slice(8, 10)}.${inv.date.slice(5, 7)} ${inv.time}: מניה שוחט 11 דירה 1 ראשון לציון` }); } catch (e) { r = { ok: false, error: String(e.message || e).slice(0, 150) }; } }
    const ok = fixed.some(x => x.status === 'completed') || r.ok;
    await waSend(this.env, OWNER, ok ? `✅ נטע נעמי: המשימה עם הכתובת בתיק בבמבי ומסומנת "בוצע" – לא תקפוץ לאף אחד.` : `⚠️ נטע נעמי – עדיין לא הצליח.\nבפעם הקודמת: ${JSON.stringify(prev || {}).slice(0, 200)}\nעכשיו: ${JSON.stringify({ fixed, r }).slice(0, 400)}`);
  }
  async netaNote3() { // the two tasks Bambi did create (198836657, 198836836): mark done + verify by task id; result to Haim only
    const st = this.ctx.storage; if (await st.get('once:netaNote3')) return; await st.put('once:netaNote3', 1);
    const tid = await st.get('inv:chat:0523454066'), inv = tid && await st.get('inv:' + tid), docs = await this.all(), B = await import('./bmby.mjs');
    const uid = B.userIdOf((docs['reps/' + (inv?.repId || '')] || {}).name), out = [];
    for (const id of ['198836657', '198836836']) { try { out.push(await B.completeAndCheck(this.env, inv?.clientId, id, uid)); } catch (e) { out.push({ id, error: String(e.message || e).slice(0, 120) }); } }
    const good = out.every(x => x.ok && x.clientOk);
    await waSend(this.env, OWNER, good ? `✅ נטע נעמי: במבי יצר 2 משימות עם הכתובת (פעמיים, בגלל הניסיונות) – שתיהן בתיק שלה ומסומנות "בוצע", לא יקפצו לאף אחד.\nהבעיה הייתה שלא קראתי נכון את מספר המשימה מהתשובה של במבי – תוקן.` : `⚠️ נטע נעמי: ${JSON.stringify(out).slice(0, 600)}`);
  }
  async netaNote4() { // the 2 tasks were made without a client (UniqID alone did not attach them) – try again with phone + name, check it sits in her file
    const st = this.ctx.storage; if (await st.get('once:netaNote4')) return; await st.put('once:netaNote4', 1);
    const tid = await st.get('inv:chat:0523454066'), inv = tid && await st.get('inv:' + tid), docs = await this.all(), B = await import('./bmby.mjs');
    let r; try { r = await B.doneNote(this.env, { clientId: inv.clientId, phone: inv.phone, name: inv.client, userId: B.userIdOf((docs['reps/' + inv.repId] || {}).name), subject: 'כתובת לפגישה (מהלקוח בווטסאפ)', text: `הלקוחה שלחה כתובת לפגישה ${inv.date.slice(8, 10)}.${inv.date.slice(5, 7)} ${inv.time}: מניה שוחט 11 דירה 1 ראשון לציון` }); } catch (e) { r = { ok: false, error: String(e.message || e).slice(0, 150) }; }
    await waSend(this.env, OWNER, r.ok ? '✅ נטע נעמי: המשימה עם הכתובת נמצאת עכשיו בתיק שלה ומסומנת "בוצע".\n(2 המשימות מהניסיונות הקודמים נוצרו בלי לקוח ומסומנות "בוצע" – לא מפריעות לאף אחד)' : `⚠️ נטע נעמי (ניסיון 4): ${JSON.stringify(r).slice(0, 400)}`);
  }
  async netaNote5() { // via the robot: task with the address in נטע נעמי's file, saved as done
    const st = this.ctx.storage; if (await st.get('once:netaNote5')) return; await st.put('once:netaNote5', 1);
    const tid = await st.get('inv:chat:0523454066'), inv = tid && await st.get('inv:' + tid), docs = await this.all(); if (!inv?.clientId) return;
    const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'dn', status: 'pending', at: new Date().toISOString(), action: 'done-note', report: true, clientId: inv.clientId, client: inv.client, repName: (docs['reps/' + inv.repId] || {}).name || '', subject: 'כתובת לפגישה (מהלקוח בווטסאפ)', text: `הלקוחה שלחה כתובת לפגישה ${inv.date.slice(8, 10)}.${inv.date.slice(5, 7)} ${inv.time}: מניה שוחט 11 דירה 1 ראשון לציון` }); await st.put('bambi:jobs', jobs.slice(-200));
  }
  async cardSample1912() { // Haim's design: show him the new invite + the confirmation card
    const st = this.ctx.storage; if (await st.get('once:cardSample1912')) return; await st.put('once:cardSample1912', 1);
    const I = await import('./invites.mjs'), rep = { name: 'ימית ימית', phone: '0559955589' }, m = { first: 'דוד', client: 'דוד', date: '2026-12-20', time: '14:00', kind: '', taskId: '000000001' };
    await waSend(this.env, OWNER, '🧪 *דוגמה 1 – הזימון החדש* (לא נשלח ללקוח) 👇'); await waSend(this.env, OWNER, '[[brand]]' + I.inviteText(m, rep, '2026-12-19'));
    await waSend(this.env, OWNER, '🧪 *דוגמה 2 – מה הלקוח מקבל אחרי שלחץ "מאשר הגעה"* 👇'); const ok = await I.confirmCard(this.env, '0528284022', m);
    if (!ok) await waSend(this.env, OWNER, '⚠️ הכרטיס עם הכפתורים המעורבים לא נשלח (וואטסאפ דחה) – אבדוק חלופה');
  }
  async morisSkip2012() { // Haim: Michal asked to drop מוריס אלמלם from her cancellations list
    const st = this.ctx.storage; if (await st.get('once:morisSkip2012')) return; await st.put('once:morisSkip2012', 1);
    const rep = await st.get('doc:reps/rlkka2v'); if (!rep) return; rep.cancSkip = { ...(rep.cancSkip || {}), '88491': '2026-12-20', 'מוריס אלמלם': '2026-12-20' }; await st.put('doc:reps/rlkka2v', rep);
    await waSend(this.env, waChat(rep.phone), '👍 הורדתי את *מוריס אלמלם* מרשימת הביטולים שלך – לא תראי אותו יותר בהודעות הבוקר והערב.\n(בפעם הבאה אפשר פשוט לכתוב לי "תוריד את X מהרשימה")');
  }
  async gifBtn2012() { // Haim 11:04: step 2 = the GIF + only an "אני מגיע" button – sample to Haim
    const st = this.ctx.storage; if (await st.get('once:gifBtn2012')) return; await st.put('once:gifBtn2012', 1);
    const I = await import('./invites.mjs'); await waSend(this.env, OWNER, '🧪 *שלב 2* – כך זה יגיע ללקוח שלא ענה 3 שעות (GIF + כפתור בלבד) 👇');
    await I.sendMedia(this.env, '0528284022', I.STEP_GIF[2], 'step2.gif'); await new Promise(r => setTimeout(r, 2500)); await I.sendOneButton(this.env, '0528284022', '✅ אני מגיע/ה');
  }
  async gifBtn2b() { // Haim 11:30: image alone, then text + button in one bubble – sample
    const st = this.ctx.storage; if (await st.get('once:gifBtn2b')) return; await st.put('once:gifBtn2b', 1);
    const I = await import('./invites.mjs'); await waSend(this.env, OWNER, '🧪 *שלב 2 – גרסה חדשה* 👇');
    await I.sendMedia(this.env, '0528284022', I.STEP_GIF[2], 'step2.mp4'); await new Promise(r => setTimeout(r, 2500)); await I.sendOneButton(this.env, '0528284022', '✅ אני מגיע/ה', '*ממתינים לאישור שלך* 🙏');
  }
  async gifTest2012() { // show Haim how the step-2 GIF arrives on WhatsApp (GIF file and MP4)
    const st = this.ctx.storage; if (await st.get('once:gifTest2012')) return; await st.put('once:gifTest2012', 1);
    const I = await import('./invites.mjs');
    await waSend(this.env, OWNER, '🧪 כך הלקוח יקבל את ה-GIF של שלב 2 (בלי טקסט) 👇');
    await I.sendMedia(this.env, '0528284022', I.STEP_GIF[2], 'step2.gif');
    await waSend(this.env, OWNER, '🧪 ואותו דבר כווידאו (אם ה-GIF הגיע כתמונה עומדת) 👇');
    await I.sendMedia(this.env, '0528284022', 'https://scoreboard.haimarko-live.workers.dev/brand/step2-waiting.mp4', 'step2.mp4');
  }
  async missedDigest() { // 17.12: the messages that reached Johnny during the outage (16:25–19:06) -> Haim only, on WhatsApp
    const s = this.ctx.storage; if (await s.get('once:missed1712')) return; await s.put('once:missed1712', 1);
    const r = await fetch(`${greenBase(this.env)}/lastIncomingMessages/${this.env.GREEN_TOKEN}?minutes=300`); const j = await r.json().catch(() => []);
    const from = Date.parse('2026-12-17T14:25:00Z') / 1000, to = Date.parse('2026-12-17T17:07:00Z') / 1000, docs = await this.all();
    const nameOf = c => Object.values(docs).find(v => v && v.phone && waChat(v.phone) === c)?.name;
    const ms = (Array.isArray(j) ? j : []).filter(m => m.timestamp >= from && m.timestamp <= to && String(m.chatId || '').endsWith('@c.us')).reverse();
    await s.put('missed:1712', ms.map(m => ({ t: m.timestamp, chat: m.chatId, type: m.typeMessage, text: String(m.textMessage || m.extendedTextMessage?.text || m.caption || '').slice(0, 500), id: m.idMessage })));
    const L = [`📭 *הודעות שהגיעו לג׳וני בזמן התקלה (16:25–19:06): ${ms.length}*`, ''];
    for (const m of ms) { const c = m.chatId, nm = nameOf(c) || m.senderName || c.replace('@c.us', '').replace(/^972/, '0'); const t = String(m.textMessage || m.extendedTextMessage?.text || m.caption || `[${m.typeMessage}]`).replace(/\s+/g, ' ').slice(0, 200);
      L.push(`• ${new Date((m.timestamp + 7200) * 1000).toISOString().slice(11, 16)} *${nm}*: ${t}`); }
    if (!ms.length) L.push('לא הגיעה אף הודעה 👍');
    const t = L.join('\n'); for (let i = 0; i < t.length; i += 3800) await waSend(this.env, OWNER, t.slice(i, i + 3800));
  }
  async seenGc() { // old one-key-per-message dedupe marks (until 23.12): delete gently, 120 per tick
    const s = this.ctx.storage; if (await s.get('gc:seen:done')) return; const m = await s.list({ prefix: 'wa:seen:', limit: 120 }); if (!m.size) { await s.put('gc:seen:done', Date.now()); return; } await s.delete([...m.keys()]);
  }
  async tipsMorning() { // Haim 22.12: on 23.12 at 08:00 – the "לעזרת חבר" reminder + menu to the new coordinators
    const s = this.ctx.storage, n = ilNow(); if (n.date !== '2026-12-23' || n.time < '08:00' || n.time > '09:30' || await s.get('sched:tipsintro:' + n.date)) return; await s.put('sched:tipsintro:' + n.date, Date.now());
    const docs = await this.all(), T = await import('./tips.mjs'), want = ['מאי', 'מיכל', 'טל', 'רפאל'], sent = [], miss = [];
    const intro = 'בוקר טוב ☀️ אני פה להזכיר לכם שאם אתם צריכים עזרה במהלך היום / שיחה –\nפשוט תרשמו: *ג\'וני לעזרת חבר* או *עזרה* (בקיצור 😬)\nויפתח לכם התפריט הזה, שתפקידו לתת לכם כלים להעביר את החודשים הראשונים שלכם בחברה 💪\n\nאתם תמיד מוזמנים לפנות לחברים בצוות ולמנהלים –\nאבל אני הכי פנוי ושולף הכי מהר בבני ברק 😎';
    for (const f of want) { const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && r.active !== false && String(r.name || '').split(' ')[0] === f); if (!e) { miss.push(f); continue; }
      const ch = waChat(e[1].phone); await waSend0(this.env, ch, intro); await waSend0(this.env, ch, T.MENU); await s.put('tips:' + ch, { at: Date.now(), step: 'menu' }); sent.push(f); }
    for (const to of mgrTargets(docs, [OWNER])) await waSend(this.env, to, `✅ שלחתי ל${sent.join(', ')} את התזכורת + תפריט "ג'וני לעזרת חבר" 🤓${miss.length ? `\n⚠️ לא נמצא טלפון ל: ${miss.join(', ')}` : ''}`);
  }
  async remParse(text) { // -> { at: 'YYYY-MM-DD HH:MM' (Israel), text } or null
    if (!this.env.ANTHROPIC_API_KEY) return null; const n = ilNow(), wd = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][new Date(n.date + 'T12:00:00Z').getUTCDay()];
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': this.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 200, system: `עכשיו ${n.date} ${n.time} (יום ${wd}, שעון ישראל). מישהו מבקש תזכורת. החזר רק JSON: {"at":"YYYY-MM-DD HH:MM","text":"<על מה להזכיר, קצר, בלשונו>"}. "יום ראשון" = יום ראשון הקרוב שאחרי היום. אם אין בהודעה יום ושעה ברורים – {"at":null}.`, messages: [{ role: 'user', content: text }] }) });
    if (!r.ok) return null; const j = await r.json(), m = /\{[\s\S]*\}/.exec((j.content || []).map(x => x.text || '').join('')); if (!m) return null; const o = JSON.parse(m[0]);
    return o.at && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(o.at) && o.at > n.date + ' ' + n.time ? o : null;
  }
  async remindIn(b, force) { // a reminder for yourself: staff, managers and Kfir (the lawyer)
    if (!force && b?.typeWebhook !== 'incomingMessageReceived') return false;
    const s = this.ctx.storage, chat = b.senderData?.chatId || '', md = b.messageData || {}, text = String(md.textMessageData?.textMessage || md.extendedTextMessageData?.text || '').trim();
    if (!/תזכורת|תזכיר\s*לי/.test(text) || !chat.endsWith('@c.us')) return false;
    const docs = await this.all(), c = docs['config/main'] || {}, S = await import('./sohar.mjs');
    const ok = chat === OWNER || chat === waChat(S.KFIR) || [c.idoPhone, c.partnerPhone, c.mgrPhone, ...Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.active !== false).map(([, r]) => r.phone)].filter(Boolean).map(waChat).includes(chat); if (!ok) return false;
    const o = await this.remParse(text); if (!o) return false;
    const L = (await s.get('rem:list')) || []; L.push({ id: Date.now().toString(36), chat, at: o.at, text: o.text, made: Date.now() }); await s.put('rem:list', L.slice(-200));
    const [d, t] = o.at.split(' '), wd = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][new Date(d + 'T12:00:00Z').getUTCDay()];
    await waSend0(this.env, chat, `⏰ קבעתי תזכורת 👍\n📅 יום ${wd} ${d.slice(8)}.${d.slice(5, 7)} בשעה ${t}\n📝 ${o.text}`);
    const who = chat === waChat(S.KFIR) ? 'עו"ד כפיר' : (Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat)?.[1]?.name || 'מנהל');
    if (chat !== OWNER) await waSend(this.env, OWNER, `⏰ ${who} ביקש תזכורת – קבעתי ליום ${wd} ${d.slice(8)}.${d.slice(5, 7)} ב־${t}:\n${o.text}`);
    return true;
  }
  async remTick() { const s = this.ctx.storage, n = ilNow(), now = n.date + ' ' + n.time, L = (await s.get('rem:list')) || [], due = L.filter(x => !x.sent && x.at <= now); if (!due.length) return;
    for (const x of due) { await waSend0(this.env, x.chat, `⏰ *תזכורת*\n${x.text}`); x.sent = Date.now(); } await s.put('rem:list', L.filter(x => !x.sent || Date.now() - x.sent < 7 * 864e5)); }
  async tips(b) { // "ג'וני לעזרת חבר": call tips for coordinators – menu / sections / objections / "לקוח: …" coaching / questions to Haim & Yamit
    if (b?.typeWebhook !== 'incomingMessageReceived') return false;
    const s = this.ctx.storage, chat = b.senderData?.chatId || '', md = b.messageData || {}; if (!chat.endsWith('@c.us')) return false;
    const text = String(md.textMessageData?.textMessage || md.extendedTextMessageData?.text || '').trim(); if (!text) return false;
    const docs = await this.all(), c = docs['config/main'] || {}, T = await import('./tips.mjs');
    const repE = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat), mgr = [c.idoPhone, c.partnerPhone, c.mgrPhone].filter(Boolean).map(waChat).includes(chat);
    const vw = viewers(docs), answerer = chat === OWNER || vw.some(v => v.chat === chat);
    if (!repE && !mgr && chat !== OWNER) return false;
    const me = repE?.[1]?.name || (chat === OWNER ? 'חיים' : 'מנהל'), first = me.split(' ')[0];
    const btn = async (body, B) => { try { const r = await fetch(`${greenBase(this.env)}/sendInteractiveButtonsReply/${this.env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId: chat, body, footer: 'ג\'וני לעזרת חבר 🤓', buttons: B.map(([id, t]) => ({ buttonId: id, buttonText: t })) }) }); const j = await r.json().catch(() => ({})); if (r.ok && j.idMessage) return; } catch (e) {} await waSend0(this.env, chat, body + '\n\n🔙 לחזרה לתפריט כתבו: *תפריט*'); };
    const more = () => btn('עוד משהו? 👇', [['tip_menu', '🔙 תפריט'], ['tip_obj', '🛡️ התנגדויות']]);
    const sec = async t => { const B = [['tip_menu', '🔙 חזרה לתפריט'], ['tip_obj', '🛡️ התנגדויות']]; if (t.length <= 1000) await btn(t, B); else { await waSend0(this.env, chat, t); await btn('👇', B); } }; // Haim 23.12: the back button sits right under every answer
    const qa = (await s.get('tips:qa')) || [], st = await s.get('tips:' + chat), lastJ = (((await s.get('c2:' + chat)) || []).filter(x => x.r === 'j').pop() || {}).at || 0;
    const fresh = st && (Date.now() - st.at < 20 * 6e4 || (Date.now() - st.at < 12 * 36e5 && lastJ <= st.at + 5000)); // 23.12: Rafael answered "1" 37 min after the menu and another engine improvised a script – the menu holds until Johnny says something else
    const setSt = step => s.put('tips:' + chat, { at: Date.now(), step });
    // Haim / Yamit answer a question: "תשובה 7: ..."
    const am = answerer && text.match(/^תשובה\s*#?(\d+)\s*[:\-–]?\s*([\s\S]{2,})$/);
    if (am) { const Q = (await s.get('tips:q')) || [], q = Q.find(x => x.n === +am[1]); if (!q) { await waSend0(this.env, chat, `לא מצאתי שאלה מספר ${am[1]} 🤔`); return true; }
      const by = chat === OWNER ? 'חיים' : (vw.find(v => v.chat === chat)?.name || '').split(' ')[0];
      q.a = am[2].trim(); q.by = by; await s.put('tips:q', Q); qa.push({ q: q.q, a: q.a, by, at: Date.now() }); await s.put('tips:qa', qa.slice(-60));
      await waSend0(this.env, q.chat, `💡 *${by} ענה/תה לשאלה שלך:*\n\n❓ ${q.q}\n\n💬 ${q.a}\n\n_נוסף לרשימת ההתנגדויות בתפריט 🛡️_`);
      await waSend0(this.env, chat, `✅ התשובה נשלחה ל${q.name} ונוספה לשאלות ותשובות (סעיף 4 בתפריט, מספר ${T.OBJ.length + qa.length}).`); return true; }
    if (T.TRIGGER.test(text) || text === 'tip_menu' || (/^תפריט$/.test(text) || /(תסריט|פתיח|התנגדו|מה (להגיד|לענות|אומרים|עונים)|איך (לענות|להתמודד|לפתוח|לשכנע))/.test(text) && text.length < 120 && !/^לקוח\s*[:：]/.test(text))) { await setSt('menu'); await waSend0(this.env, chat, T.MENU); return true; }
    if (/^לקוח\s*[:：]/.test(text)) { const said = text.replace(/^לקוח\s*[:：]\s*/, ''); if (said.length < 2) { await waSend0(this.env, chat, 'כתבו לי מה הלקוח אמר, למשל:\n*לקוח: אין לי זמן לפגישות*'); return true; }
      const a = await T.coach(this.env, said, qa); if (a) { await sec(a); await setSt('menu'); return true; }
      { const n = ((await s.get('tips:qn')) || 0) + 1, Q = (await s.get('tips:q')) || []; await s.put('tips:qn', n); Q.push({ n, q: said.slice(0, 800), chat, name: first, at: Date.now() }); await s.put('tips:q', Q.slice(-100));
        const msg = `❓ *שאלה #${n} מ${me}* (ג'וני לעזרת חבר 🤓)\nלקוח אמר: "${said.slice(0, 800)}"\nאין לזה תשובה מאושרת ברשימה.\n\n✍️ לתשובה כתבו לי:\n*תשובה ${n}: ...*`;
        for (const to of [OWNER, ...vw.map(v => v.chat)].filter((x, i, a) => x !== chat && a.indexOf(x) === i)) await waSend0(this.env, to, msg);
        await waSend0(this.env, chat, `אין לי תשובה מאושרת לזה – ואני לא ממציא 🙏\nהעברתי לחיים ולימית (#${n}), התשובה תגיע אליך כאן.\nבינתיים: "זו שאלה מצוינת – בדיוק בשביל זה יש פגישה עם מנהל הפרויקט, מתי נוח לך?"`); return true; } }
    if (text === 'tip_net' || text === 'tip_raa') { await sec(T.SEC[text === 'tip_net' ? 'netaim' : 'raanana']); await setSt('menu'); return true; }
    if (text === 'tip_obj') { await setSt('obj'); await waSend0(this.env, chat, T.objList(qa)); return true; }
    if (!fresh) return false;
    if (st.step === 'ask') { if (/^(ביטול|בטל|לא משנה)$/.test(text)) { await s.delete('tips:' + chat); await waSend0(this.env, chat, 'בוטל 👍'); return true; }
      const n = ((await s.get('tips:qn')) || 0) + 1, Q = (await s.get('tips:q')) || []; await s.put('tips:qn', n); Q.push({ n, q: text.slice(0, 800), chat, name: first, at: Date.now() }); await s.put('tips:q', Q.slice(-100)); await s.delete('tips:' + chat);
      const msg = `❓ *שאלה #${n} מ${me}* (ג'וני לעזרת חבר 🤓)\n\n"${text.slice(0, 800)}"\n\n✍️ לתשובה כתבו לי:\n*תשובה ${n}: ...*\nהתשובה תישלח ל${first} ותתווסף לשאלות ותשובות.`;
      for (const to of [OWNER, ...vw.map(v => v.chat)].filter((x, i, a) => x !== chat && a.indexOf(x) === i)) await waSend0(this.env, to, msg);
      await waSend0(this.env, chat, `✅ העברתי את השאלה לחיים ולימית (#${n}).\nכשיענו – התשובה תגיע אליך כאן 🙏`); return true; }
    const num = /^(🔟|10)$/.test(text) ? 10 : /^[1-9]$|^[1-9]️⃣$/.test(text) ? +text[0] : (/^\d{1,2}$/.test(text) ? +text : 0); if (!num) return false;
    if (st.step === 'obj') { const a = T.objAns(qa, num); if (!a) return false; await sec(a); await setSt('obj'); return true; }
    if (num === 2) { await setSt('menu'); await btn('📍 *העסקה בנקודות* – איזה פרויקט?', [['tip_net', 'נטעים – ראשון לציון'], ['tip_raa', 'רעננה – כפ"ס הירוקה']]); return true; }
    if (num === 4) { await setSt('obj'); await waSend0(this.env, chat, T.objList(qa)); return true; }
    if (num === 10) { await setSt('ask'); await waSend0(this.env, chat, '✍️ *שאלה לחיים / ימית*\nכתבו לי את השאלה בהודעה אחת – אני מעביר אותה, והתשובה תגיע אליך כאן ותתווסף לשאלות ותשובות.\n(לביטול: "ביטול")'); return true; }
    if (T.SEC[num]) { await sec(T.SEC[num]); await setSt('menu'); return true; }
    return false;
  }
  async qPick(b) {
    if (b?.typeWebhook !== 'incomingMessageReceived') return null;
    const s = this.ctx.storage, chat = b.senderData?.chatId || '', md = b.messageData || {}; if (!chat.endsWith('@c.us') || chat === OWNER || !this.env.ANTHROPIC_API_KEY) return null;
    const text = String(md.textMessageData?.textMessage || md.extendedTextMessageData?.text || '').trim(); if (!text) return null;
    const docs = await this.all(), c = docs['config/main'] || {};
    const rep = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat)?.[1];
    const mgr = [c.idoPhone, c.partnerPhone, c.mgrPhone].filter(Boolean).map(waChat).includes(chat); if (!rep && !mgr) return null;
    const pend = await s.get('qpick:' + chat);
    if (pend && Date.now() - pend.at < 3 * 36e5 && /^\s*[1-3]\s*$/.test(text)) { const o = pend.opts[+text - 1]; if (!o) return null; await s.delete('qpick:' + chat);
      return { ...b, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: o.ask } } }; }
    if (pend) await s.delete('qpick:' + chat);
    if (/^\s*[1-3]\s*$/.test(text) || text.length < 6 || md.quotedMessage || md.extendedTextMessageData?.quotedMessage) return null; // a button of another flow / an answer to a quoted message
    if (await s.get('offask:' + chat)) return null; // an answer to Johnny's 'why did you stop' – not a question (Michal 22.12)
    const lastJ = ((await s.get('c2:' + chat)) || []).filter(x => x.r === 'j').pop(); if (lastJ && Date.now() - lastJ.at < 20 * 60e3 && !/^\s*(מה|מי|איזה|איזו|אילו|כמה|מתי|איפה|האם|תעדכן|תעדכני|תגיד|תגידי|תראה|תראי|תבדוק|תבדקי|תן לי|תני לי)\s/.test(text)) return null; // a reply / complaint about Johnny's last message
    const isQ = /^\s*(מה|מי|איזה|איזו|אילו|כמה|למה|מתי|איפה|האם|יש |תעדכן|תעדכני|תגיד|תגידי|תראה|תראי|תבדוק|תבדקי|תן לי|תני לי|אפשר לדעת)/.test(text) && !/סוד(י)?ות|0\d[\d\s-]{7,}/.test(text);
    if (!isQ) return null;
    const name = rep?.name || (waChat(c.partnerPhone) === chat ? 'בן ראובני' : waChat(c.idoPhone) === chat ? 'עידו' : 'מנהל');
    const sys = `אתה ג'וני, עוזר וואטסאפ של משרד נדל"ן (ח.מ דרך ארץ). ${name} שאל שאלה. אל תענה עליה. הצע 2–3 פירושים שונים ומעשיים למה שהוא כנראה רוצה, מהסביר ביותר.
לכל פירוש: label = כפתור קצר עד 20 תווים בעברית, עם אייקון בהתחלה. ask = הבקשה המלאה והחד-משמעית בגוף ראשון כאילו הוא כתב אותה (כולל שמות/תאריכים מההודעה).
מונחים: "מאושרות" = לקוחות שאישרו הגעה לפגישה. "אדומות" = משימות שעבר מועדן. היום ${ilNow().date}.
החזר JSON בלבד: {"opts":[{"label":"","ask":""}]}`;
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': this.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' }, body: JSON.stringify({ model: this.env.BRAIN2_MODEL || 'claude-sonnet-5-5', max_tokens: 800, system: sys, messages: [{ role: 'user', content: text.slice(0, 600) }] }) });
    if (!r.ok) return null; const j = await r.json(), m = /\{[\s\S]*\}/.exec((j.content || []).map(x => x.text || '').join('')); if (!m) return null;
    const opts = (JSON.parse(m[0]).opts || []).filter(o => o.label && o.ask).slice(0, 3); if (opts.length < 2) return null;
    await s.put('qpick:' + chat, { at: Date.now(), q: text.slice(0, 300), opts });
    await waSend(this.env, chat, `🤔 רק לוודא שהבנתי – מה התכוונת?\n\n${opts.map((o, i) => `${i + 1}. ${String(o.label).slice(0, 24)}`).join('\n')}`);
    return 'asked';
  }
  async j3Live(rep, chat, text0, quoted, docs) { // Johnny 3 LIVE for the pilot reps (Haim 20.12: מאי + ימית). false -> today's Johnny handles the message
    const s = this.ctx.storage, cfg = (await s.get('j3:cfg')) || {}; if (!(cfg.live || []).includes(rep.id) || !this.env.ANTHROPIC_API_KEY || !text0) return false;
    let text = text0; const pb = await s.get('j3:btn:' + chat);
    if (/^\s*[123]\s*$/.test(text)) { if (pb && Date.now() - pb.at < 6 * 36e5 && pb.b[+text - 1]) { text = pb.b[+text - 1]; await s.delete('j3:btn:' + chat); } else return false; } // a button of today's Johnny
    else if (/^\s*(כן|לא)[\s.!]*$/.test(text) && !pb) return false;
    if (/סוד(י)?ות/.test(text)) return false; // NDA flow stays with today's Johnny (permissions + signing flow)
    const cv = await s.get('assist:conv:' + chat); if (cv && Date.now() - (cv.at || 0) < 40 * 60e3) return false; // in the middle of a flow of today's Johnny
    const oa = await s.get('offask:' + chat); if (oa && Date.now() - oa.at < 3 * 36e5) return false;
    const dc = await s.get('docs:conv:' + chat); if (dc && Date.now() - (dc.at || 0) < 60 * 60e3) return false;
    const now = ilNow(), dayK = 'j3:n:' + now.date, n = (await s.get(dayK)) || 0; if (n >= (cfg.max || 150)) return false; await s.put(dayK, n + 1);
    const { isAgent } = await import('./johnny.mjs'), B = await import('./bmby.mjs'), env = this.env, first = String(rep.name || '').split(' ')[0];
    const c2 = (await s.get('c2:' + chat)) || [];
    const hist = c2.slice(-16, -1).map(x => `${new Date(x.at + 2 * 36e5).toISOString().slice(11, 16)} ${x.r === 'j' ? "ג'וני" : 'הוא'}: ${String(x.t).slice(0, 300)}`).join('\n');
    const findM = id => { for (const [k, d] of Object.entries(docs)) if (k.startsWith('days/')) { const m = (d.cal || []).find(x => String(x.taskId) === String(id)); if (m) return { ...m, date: k.slice(5) }; } return null; };
    const own = m => m.rep === rep.id || (m.users || []).includes(rep.id);
    const NOT_OWN = 'אסור: הפגישה/הליד לא על שם העובד. אל תבצע. ענה לעובד: "אני צריך לבדוק עם עידו או חיים כי הליד לא עליך. מאשר איתם את זה ומעדכן אותך" וקרא ל-notify haim.';
    let toldHaim = false, acted = false;
    const queue = async job => { const jobs = (await s.get('bambi:jobs')) || []; if (jobs.some(j => j.action === job.action && String(j.meeting?.taskId) === String(job.meeting.taskId) && j.status === 'pending')) return false; jobs.push({ id: Date.now().toString(36) + 'j3', status: 'pending', at: new Date().toISOString(), rep: rep.id, repName: rep.name, chat, by: "ג׳וני", ...job }); await s.put('bambi:jobs', jobs.slice(-200)); return true; };
    const exec = async (name, a) => {
      if (name === 'old_johnny') { const sb = { typeWebhook: 'incomingMessageReceived', idMessage: 'j3-' + Date.now(), timestamp: Math.floor(Date.now() / 1000), senderData: { chatId: chat, sender: chat, senderName: rep.name }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: String(a.text || text).slice(0, 800) } } }; await waIncoming(env, docs, sb, s, (c, x, w) => this.approve(c, x, w)); acted = true; return 'הועבר – המנוע הישן עונה לעובד ישירות.'; }
      if (name === 'notify') { const cfgm = docs['config/main'] || {};
        if (a.to === 'haim') { if (toldHaim) return 'כבר הועבר לחיים'; toldHaim = true; const item = { q: `📨 *${rep.name}* ביקש/ה:\n"${text.slice(0, 500)}"\n\n🤖 ${String(a.text || '').slice(0, 400)}`, kind: 'approve', data: { repChat: chat, repName: rep.name, repFirst: first, text: text.slice(0, 800) } }; await J2.offerPush(OWNER, item); await sendOffer(env, OWNER, item); return 'הועבר לחיים עם כפתורי מאושר / לא מאושר'; }
        if (a.to === 'ido') { if (cfgm.idoPhone) await waSend0(env, cfgm.idoPhone, `📨 *${rep.name}*: ${String(a.text || '').slice(0, 600)}`); return 'נשלח לעידו'; }
        if (a.to === 'managers') { for (const ph of mgrTargets(docs, [cfgm.mgrPhone, cfgm.idoPhone, cfgm.partnerPhone])) await waSend0(env, ph, `🤖 ג'וני 3 · ${rep.name}:\n${String(a.text || '').slice(0, 600)}`); return 'נשלח למנהלים'; }
        return 'לא רלוונטי לשולח הזה'; }
      const k = a.kind, x = a.args || {};
      if (['confirm_arrival', 'cancel_meeting', 'move_meeting'].includes(k)) {
        const m = findM(x.taskId); if (!m) return 'לא נמצאה פגישה עם taskId כזה ביומן. שלוף שוב עם meetings.'; if (!own(m)) return NOT_OWN;
        if (k === 'confirm_arrival') { const { markConf } = await import('./confirm.mjs'); await markConf(s, m); acted = true; return `סומן אישור הגעה ל-${m.client} (${m.date} ${m.time}) ✅`; }
        if (m.date < now.date) return 'הפגישה כבר עברה – לא מבטלים/מזיזים פגישה מהעבר.';
        if (k === 'cancel_meeting') { let td = new Date(Date.parse(now.date + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10); while (new Date(td + 'T12:00:00Z').getUTCDay() > 4) td = new Date(Date.parse(td + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
          const ok = await queue({ action: 'cancel', meeting: m, taskDate: td, taskTime: '10:30', notes: String(x.notes || 'הלקוח ביטל').slice(0, 300), taskNote: `ביטל פגישה – ${String(x.notes || '').slice(0, 200)} – לתאם אותו מחדש`, what: 'ביטול הפגישה + משימה לתאם מחדש' }); acted = true;
          return ok ? `נשלח לרובוט: ביטול הפגישה של ${m.client} (${m.date} ${m.time}) + משימה לתאם מחדש ל-${td} 10:30. כתוב לעובד שאתה מבצע ושתעדכן כשבוצע.` : 'כבר יש ביטול בביצוע לפגישה הזו.'; }
        if (!/^\d{4}-\d\d-\d\d$/.test(x.date || '') || !/^\d{1,2}:\d\d$/.test(x.time || '')) return 'חסר date (YYYY-MM-DD) או time (HH:MM) תקינים.'; if (x.date < now.date) return 'אי אפשר להזיז לתאריך שעבר.';
        const nt = String(x.time).padStart(5, '0'), same = x.date === m.date; if (same && nt === m.time) return 'זה כבר המועד של הפגישה.';
        const ok = await queue({ action: same ? 'time' : 'day', meeting: m, newDate: x.date, newTime: nt, notes: String(x.notes || '').slice(0, 300), what: `להזיז את הפגישה ל-${x.date.split('-').reverse().join('.')} ${nt}` }); acted = true;
        return ok ? `נשלח לרובוט: הזזת הפגישה של ${m.client} מ-${m.date} ${m.time} ל-${x.date} ${nt}. כתוב לעובד שאתה מבצע ושתעדכן כשבוצע.` : 'כבר יש הזזה בביצוע לפגישה הזו.'; }
      if (k === 'give_phone') { const uid = B.USER_ID[rep.name] || B.USER_ID[first]; const c = (await B.liveClient(env, { id: x.client_id }))[0]; if (!c || !c.id) return 'הלקוח לא נמצא בבמבי.'; if (!uid || String(c.ownerId) !== String(uid)) return NOT_OWN; return `טלפון של ${c.n}: ${c.ph || c.ph2 || 'אין טלפון בתיק'}`; }
      return 'אין ביצוע ישיר ל-kind הזה. השתמש ב-old_johnny עם ניסוח מלא של הבקשה.';
    };
    const J3 = await import('./j3/brain.mjs'); const r = await J3.run(env, { docs, sender: { rep, role: isAgent(rep) ? 'סוכן' : 'מתאם פגישות' }, chat, text, quoted, history: hist, now, exec });
    const item = { at: Date.now(), live: 1, who: rep.name, text: text.slice(0, 400), old: '', j3: r.reply ? { t: String(r.reply.text || '').slice(0, 800), b: r.reply.buttons } : null, acts: (r.log || []).filter(x => /^(act|notify|old_johnny)$/.test(x.tool)).map(x => x.tool === 'act' ? `⚙️ ${x.kind} ${JSON.stringify(x.args || {}).slice(0, 100)} → ${x.res || ''}` : x.tool === 'notify' ? `📣 ל${x.to}: ${String(x.text).slice(0, 120)}` : `↪️ לג'וני הישן: ${String(x.text).slice(0, 120)}`), err: r.error };
    const list = (await s.get('j3:shadow')) || []; list.push(item); await s.put('j3:shadow', list.slice(-300));
    if (r.handed) return true;
    const rt = String(r.reply?.text || '').trim();
    if (r.error || !rt) { if (acted || toldHaim) { await waSend0(env, chat, toldHaim ? 'העברתי לחיים לאישור 🙏 אעדכן אותך' : '👍 מטפל בזה, אעדכן'); return true; } return false; }
    const bs = (r.reply.buttons || []).map(x => String(x).slice(0, 25)).filter(Boolean).slice(0, 3);
    if (bs.length >= 2) { await s.put('j3:btn:' + chat, { at: Date.now(), b: bs }); await (toldHaim ? waSend0 : waSend)(env, chat, `${rt}\n\n${bs.map((x, i) => `${i + 1}. ${x}`).join('\n')}`); }
    else { await s.delete('j3:btn:' + chat); await (toldHaim ? waSend0 : waSend)(env, chat, rt); }
    return true;
  }
  async j3Shadow(chat, text, quoted, b) { // Johnny 3 in shadow mode: answers only into a log; Haim gets a digest (17.12)
    if (!text || b?.typeWebhook !== 'incomingMessageReceived' || !chat.endsWith('@c.us') || !this.env.ANTHROPIC_API_KEY) return;
    const s = this.ctx.storage, cfg0 = (await s.get('j3:cfg')) || {}; if (cfg0.off) return;
    const now = ilNow(), day = 'j3:n:' + now.date, n = (await s.get(day)) || 0; if (n >= (cfg0.max || 150)) return; await s.put(day, n + 1);
    const docs = await this.all(), reps = Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.phone).map(([k, r]) => ({ id: k.slice(5), ...r }));
    const rep = reps.find(r => waChat(r.phone) === chat), { isAgent } = await import('./johnny.mjs');
    let sender = { };
    if (chat === OWNER) sender.owner = true;
    else if (rep) sender = { rep, role: isAgent(rep) ? 'סוכן' : 'מתאם פגישות' };
    else { const ph = chat.replace('@c.us', '').replace(/^972/, '0'), tid = await s.get('inv:chat:' + ph), inv = tid && await s.get('inv:' + tid); if (!inv) return; sender = { client: { ...inv, repName: docs['reps/' + inv.repId]?.name } }; }
    const c2 = (await s.get('c2:' + chat)) || [], at0 = Date.now() - 2000;
    const hist = c2.filter(x => x.at < at0).slice(-15).map(x => `${new Date(x.at + 2 * 36e5).toISOString().slice(11, 16)} ${x.r === 'j' ? "ג'וני" : 'הוא'}: ${String(x.t).slice(0, 300)}`).join('\n');
    await new Promise(r => setTimeout(r, 8000)); // let today's Johnny answer first (for the comparison)
    const old = ((await s.get('c2:' + chat)) || []).filter(x => x.r === 'j' && x.at >= at0).map(x => x.t).join('\n—\n');
    const J3 = await import('./j3/brain.mjs'); let r;
    try { r = await J3.run(this.env, { docs, sender, chat, text, quoted, history: hist, now }); } catch (e) { r = { error: String(e.message || e).slice(0, 200) }; }
    const item = { at: Date.now(), who: rep?.name || (sender.owner ? 'חיים' : sender.client ? 'לקוח: ' + sender.client.client : chat), text: text.slice(0, 400), old: String(old).slice(0, 600), j3: r.reply ? { t: String(r.reply.text || '').slice(0, 800), b: r.reply.buttons } : null, acts: (r.log || []).filter(x => x.tool === 'act' || x.tool === 'notify').map(x => x.tool === 'act' ? `⚙️ ${x.kind} ${JSON.stringify(x.args || {}).slice(0, 120)}` : `📣 ל${x.to}: ${String(x.text).slice(0, 120)}`), err: r.error };
    const list = (await s.get('j3:shadow')) || []; list.push(item); await s.put('j3:shadow', list.slice(-300));
  }
  async warTick() { // מצב מלחמה: 19:00 staff message (once), 19:30 "עובד/ת מחר?" to the coordinators, 07:30 who works today -> Haim
    const s = this.ctx.storage; if (!(await s.get('war:on'))) return; const { date, time } = ilNow(), W = await import('./war.mjs'), docs = await this.all(), c = docs['config/main'] || {};
    if (time >= '19:00' && time <= '21:00' && !(await s.get('war:staffSent')) && c.waGroup) { await s.put('war:staffSent', Date.now()); await waSend(this.env, c.waGroup, W.STAFF); }
    const tom = new Date(Date.parse(date + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10), tWork = new Date(tom + 'T12:00:00Z').getUTCDay() <= 4;
    if (tWork && time >= '19:30' && time <= '21:00' && !(await s.get('war:askd:' + tom))) { await s.put('war:askd:' + tom, 1); const { isAgent } = await import('./johnny.mjs'), sent = [];
      for (const [k, r] of Object.entries(docs)) { if (!k.startsWith('reps/') || r.active === false || r.left || !r.phone || isAgent(r) || r.noAlert || /בן ראובני|עידו|חיים מרקו|יבגני|אייל/.test(r.name || '')) continue;
        const first = String(r.name || '').split(' ')[0], fem = /^(ימית|מאי|מיכל|טל|עינב|ענבר)$/.test(first) || r.female, chat = waChat(r.phone);
        const body = `היי ${first} 👋\nכדי שנדע להיערך למחר, נשמח לדעת אם ${fem ? 'את מעוניינת' : 'אתה מעוניין'} לקבל עבודה מחר?`;
        let ok = false; try { const rr = await fetch(`${greenBase(this.env)}/sendInteractiveButtonsReply/${this.env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId: chat, body, footer: 'לחצו על אחת האפשרויות 👇', buttons: [{ buttonId: 'avail_yes', buttonText: '✅ כן' }, { buttonId: 'avail_no', buttonText: '❌ לא' }] }) }); const j = await rr.json().catch(() => ({})); ok = rr.ok && !!j.idMessage; } catch (e) {}
        if (!ok) await waSend0(this.env, chat, body + '\n\nכתבו: כן / לא');
        await s.put('war:availQ:' + chat, { id: k.slice(5), day: tom, at: Date.now() }); sent.push(first); }
      await s.put('war:askList:' + tom, sent); }
    if (new Date(date + 'T12:00:00Z').getUTCDay() <= 4 && time >= '07:30' && time <= '09:00' && !(await s.get('war:morn:' + date))) { await s.put('war:morn:' + date, 1);
      const A = (await s.get('war:avail:' + date)) || {}, asked = (await s.get('war:askList:' + date)) || [], nm = id => String(docs['reps/' + id]?.name || id).split(' ')[0];
      const yes = Object.entries(A).filter(([, v]) => v.ans === 'yes').map(([id]) => nm(id)), no = Object.entries(A).filter(([, v]) => v.ans === 'no').map(([id]) => nm(id)), none = asked.filter(n => !yes.includes(n) && !no.includes(n));
      await waSend(this.env, OWNER, [`🛡️ *מי עובד היום* (${date.slice(8, 10)}.${date.slice(5, 7)})`, '', `✅ עובדים (${yes.length}): ${yes.join(', ') || '—'}`, `❌ לא עובדים (${no.length}): ${no.join(', ') || '—'}`, `⏳ לא ענו (${none.length}): ${none.join(', ') || '—'}`].join('\n')); }
  }
  async warReport() { // מצב מלחמה: 20:00 Sun–Thu (and Saturday evening, before Sunday) to management
    const s = this.ctx.storage, { date, time } = ilNow(), d = new Date(date + 'T12:00:00Z').getUTCDay(); if (!(await s.get('war:on')) || d === 5 || time < '20:00' || time > '21:00' || await s.get('war:rep:' + date)) return; await s.put('war:rep:' + date, 1);
    const docs = await this.all(), W = await import('./war.mjs'), t = await W.report(docs, s, date), c = docs['config/main'] || {};
    for (const to of [...new Set([OWNER, ...mgrTargets(docs, [c.mgrPhone, c.idoPhone, c.partnerPhone])])]) await waSend(this.env, to, t);
  }
  async j3Digest() { // every 2 hours 10:00–20:00 Sun–Thu: what Johnny 3 would have answered
    return; // 28.12 Haim: noise – no more shadow digests
    const { date, time } = ilNow(), s = this.ctx.storage; if (new Date(date + 'T12:00:00Z').getUTCDay() > 4 || time < '10:00' || time > '20:30') return;
    const slot = date + ':' + Math.floor(+time.slice(0, 2) / 2); if (await s.get('j3:dg:' + slot)) return;
    const last = (await s.get('j3:dgAt')) || Date.now() - 2 * 36e5, items = ((await s.get('j3:shadow')) || []).filter(x => x.at > last); if (!items.length) return;
    await s.put('j3:dg:' + slot, 1); await s.put('j3:dgAt', Date.now());
    const t = [`🧪 *ג'וני 3 – מצב צל* (${items.length} הודעות)`, 'מה ג׳וני 3 *היה* עונה – לא נשלח לאף אחד', ...items.map(x => `\n━━━━━━━━\n👤 *${x.who}* (${new Date(x.at + 2 * 36e5).toISOString().slice(11, 16)}):\n"${x.text}"\n\n🤖 *היום:* ${x.live ? '— 🟢 *חי:* ג׳וני 3 ענה בפועל' : (x.old || '(לא ענה)')}\n\n🆕 *ג׳וני 3:* ${x.err ? '⚠️ ' + x.err : (x.j3?.t || '(לא ענה)') + (x.j3?.b?.length ? `\n[${x.j3.b.join(' | ')}]` : '')}${x.acts.length ? '\n' + x.acts.join('\n') : ''}`)].join('\n');
    for (let i = 0; i < t.length; i += 3800) await waSend(this.env, OWNER, t.slice(i, i + 3800));
  }
  async icsFor(taskId) { const inv = await this.ctx.storage.get('inv:' + taskId); if (!inv?.date || !inv.time) return null; const { ics } = await import('./invites.mjs'); return ics(inv); }
  async waIn(b) {
    const s = this.ctx.storage, log = (await s.get('wa:lastIn')) || [];
    { const md = b?.messageData || {}, pick = o => { if (!o || typeof o !== 'object') return null; for (const [k, v] of Object.entries(o)) { if (/^(selectedId|selectedButtonId|selectedRowId)$/.test(k) && v != null && v !== '') return String(v); if (v && typeof v === 'object' && k !== 'quotedMessage') { const x = pick(v); if (x) return x; } } return null; };
      if (/button|Button|interactive/i.test(md.typeMessage || '')) { const id = pick(md); await s.put('wa:lastBtn', { at: Date.now(), md });
        if (id) b = { ...b, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: id } } }; } }
    log.push({ at: new Date().toISOString(), t: b?.typeWebhook, chat: b?.senderData?.chatId, type: b?.messageData?.typeMessage, keys: Object.keys(b?.messageData || {}) }); await s.put('wa:lastIn', log.slice(-15));
    // Green re-sends old notifications after a redeploy / outage: ignore duplicates and anything older than 3 minutes
    const id = b?.idMessage, ts = +b?.timestamp || 0;
    if (b?.typeWebhook === 'incomingMessageReceived') {
      if (ts && Date.now() / 1000 - ts > 180) return;
      if (id) { const L = (await s.get('wa:seenL')) || []; if (L.includes(id) || await s.get('wa:seen:' + id)) return; L.push(id); await s.put('wa:seenL', L.slice(-400)); } // one rolling key (23.12) – no more key per message
    }
    if (b?.typeWebhook === 'incomingMessageReceived' && Date.now() < BLOCK_UNTIL) { // blocked agents: private -> the fixed answer, nothing is done; group -> ignored
      const c0 = b.senderData?.chatId || '', who = c0.endsWith('@g.us') ? b.senderData?.sender || '' : c0;
      if (blockedIn(await this.all(), who)) { if (c0.endsWith('@c.us') && b.messageData?.typeMessage !== 'reactionMessage') await waSend0(this.env, c0, BLOCK_MSG); return; }
    }
    // Voice notes from staff -> text (OpenAI transcription), then handled exactly like a typed message
    if (b?.typeWebhook === 'incomingMessageReceived' && b?.messageData?.typeMessage === 'audioMessage' && b?.senderData?.chatId?.endsWith('@c.us')) {
      const chat0 = b.senderData.chatId, d0 = await this.all(), c0 = d0['config/main'] || {};
      const staff = chat0 === OWNER || [c0.mgrPhone, c0.idoPhone, c0.partnerPhone, ...Object.entries(d0).filter(([k]) => k.startsWith('reps/')).map(([, r]) => r.phone)].filter(Boolean).map(waChat).includes(chat0);
      const key = (await s.get('openai'))?.key;
      if (staff && !key) { await waSend(this.env, chat0, 'קיבלתי הקלטה 🎙️ אבל עוד אין לי חיבור לתמלול – ' + (chat0 === OWNER ? 'שלח לי "מפתח תמלול: sk-…"' : 'כרגע אנא כתוב/כתבי לי בטקסט 🙏')); return; }
      if (staff) {
        const url = b.messageData.fileMessageData?.downloadUrl; let txt = '';
        try {
          const a = await fetch(url); const blob = await a.blob(), fd = new FormData();
          fd.append('file', new File([blob], 'voice.ogg', { type: b.messageData.fileMessageData?.mimeType || 'audio/ogg' })); fd.append('model', 'gpt-4o-transcribe'); fd.append('language', 'he');
          fd.append('prompt', 'הודעה קולית של מתאם פגישות בחברת נדל"ן: תיאום, פגישה, להזיז, לבטל, במבי, טוצ\'אט, לקוח, משימה, מחר, יום ראשון');
          const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + key }, body: fd });
          const j = await r.json().catch(() => ({})); txt = String(j.text || '').trim(); if (!r.ok) await s.put('voice:lastErr', JSON.stringify(j).slice(0, 300));
        } catch (e) { await s.put('voice:lastErr', String(e).slice(0, 300)); }
        if (!txt) { await waSend(this.env, chat0, 'לא הצלחתי לשמוע את ההקלטה 🙏 אפשר לכתוב לי?'); return; }
        await waSend(this.env, chat0, `🎙️ שמעתי: "${txt.slice(0, 400)}"`);
        b = { ...b, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: txt } } };
      }
    }
    try { // a coordinator asks for an invite in the name of לפקדה ישראל (Haim 27.12)
      const c1 = b?.senderData?.chatId || '', m1 = b?.messageData || {}, t1 = String(m1.textMessageData?.textMessage || m1.extendedTextMessageData?.text || '').trim();
      if (b?.typeWebhook === 'incomingMessageReceived' && c1.endsWith('@c.us') && c1 !== OWNER && t1) { const d1 = await this.all(), e1 = Object.entries(d1).find(([k, r]) => k.startsWith('reps/') && r.phone && r.active !== false && waChat(r.phone) === c1);
        if (e1 && await (await import('./lefkada.mjs')).ask({ docs: d1, st: s, send: (to, t) => waSend(this.env, to, t), rep: { ...e1[1], id: e1[0].slice(5) }, chat: c1, text: t1, now: ilNow() })) { await J2.logMsg(c1, 'u', t1); return; } }
    } catch (e) { await s.put('lf:err', String(e && e.stack || e).slice(0, 400)); }
    // Haim 22.12: a QUESTION from an employee / manager is not answered at once – Johnny first offers 2–3 readings as buttons; the chosen one is answered
    try { if (await this.remindIn(b)) return; } catch (e) { await s.put('rem:err', String(e && e.stack || e).slice(0, 400)); } // staff / Kfir: "תשלח לי ביום X בשעה Y תזכורת…" (Haim 23.12)
    try { if (await this.tips(b)) return; } catch (e) { await s.put('tips:err', String(e && e.stack || e).slice(0, 400)); } // ג'וני לעזרת חבר 🤓 (Haim 22.12)
    try { const r0 = await this.qPick(b); if (r0 === 'asked') return; if (r0) b = r0; } catch (e) { await s.put('qpick:err', String(e && e.stack || e).slice(0, 400)); }
    // Johnny 2 shadow: remember the conversation, then decide in parallel to old Johnny (logged only)
    try { await this.ndaYamit2112(); } catch (e) {}
    try { await this.fix2112b(); } catch (e) {} // runs once, before the message is handled (no race)
    const docs0 = await this.all(), chat = b?.senderData?.chatId || '', md = b?.messageData || {};
    const txt = String(md.textMessageData?.textMessage || md.extendedTextMessageData?.text || '').trim();
    const q = md.quotedMessage ? String(md.quotedMessage.textMessage || md.quotedMessage.extendedTextMessage?.text || md.quotedMessage.caption || md.quotedMessage.text || '') : '';
    const rep2 = b?.typeWebhook === 'incomingMessageReceived' && chat.endsWith('@c.us') && chat !== OWNER && txt ? Object.entries(docs0).filter(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === chat).map(([k, r]) => ({ ...r, id: k.slice(5) }))[0] : null;
    if (b?.typeWebhook === 'incomingMessageReceived' && chat.endsWith('@c.us') && txt) { try { await J2.logMsg(chat, 'u', txt, q); } catch (e) {} }
    if (rep2) { let done = false; try { done = await this.j3Live(rep2, chat, txt, q, docs0); } catch (er) { await s.put('j3:liveErr', { at: new Date().toISOString(), err: String(er && er.stack || er).slice(0, 500) }); } if (done) return; }
    if (rep2) OUTCAP.set(chat, { out: [], held: [] });
    try { return await waIncoming(this.env, docs0, b, s, (c, a, w) => this.approve(c, a, w)); }
    catch (e) { await s.put('wa:lastErr', { at: new Date().toISOString(), err: String(e && e.stack || e).slice(0, 800) }); throw e; }
    finally {
      try { this.ctx.waitUntil(this.j3Shadow(chat, txt, q, b).catch(() => {})); } catch (e) {}
      if (rep2) {
        const cap = OUTCAP.get(chat) || { out: [], held: [] }; OUTCAP.delete(chat);
        if (J2.HANDLED.has(chat)) { J2.HANDLED.delete(chat); for (const m of cap.held) await waSend(this.env, chat, m); return; }
        let e = null; try { e = await J2.shadow(this.env, docs0, rep2, chat, txt, q, ilNow(), [...cap.out, ...cap.held]); } catch (er) { await s.put('j2:lastErr', String(er && er.stack || er).slice(0, 400)); }
        // hybrid: old Johnny failed (held "לא הבנתי") or stayed silent -> Johnny 2 answers
        let used = false;
        if (cap.held.length || !cap.out.length) {
          try {
            const t = await J2.takeOver(e, docs0, rep2, ilNow().date);
            if (t && (cap.held.length || !['none'].includes(e.action))) {
              if (t.conv) await s.put('assist:conv:' + chat, { ...t.conv, at: Date.now() });
              await waSend(this.env, chat, t.reply); await J2.markUsed(e); used = true;
            }
          } catch (er) { await s.put('j2:lastErr', String(er && er.stack || er).slice(0, 400)); }
        }
        if (!used) for (const m of cap.held) await waSend(this.env, chat, m);
      }
    }
  }
  async queueJob(j) { const st = this.ctx.storage, jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'aj', status: 'pending', at: new Date().toISOString(), ...j }); await st.put('bambi:jobs', jobs.slice(-200)); }
  async getKV(k) { if (!/^(wa:lastBtn|cf:last|j2:coord|j2:review:[\d-]+|j2:revErr|j2:agent|af:log|af:err|af:j2err|j2:lastErr|(af:last|c2):\d+@c\.us)$/.test(k || '')) return { ok: false }; return { v: await this.ctx.storage.get(k) }; }
  async setKV(p) { if (!/^(robot:file|gas|2sign|inv:mode|(urgent|dispute|statsAsk):\d+@c\.us)$/.test(p.key || '')) return { ok: false }; await this.ctx.storage.put(p.key, p.value); return { ok: true }; }
  async gasTest(email) { const { gasCall } = await import('./invites.mjs'); return gasCall(this.ctx.storage, { action: 'invite', email, start: new Date(Date.now() + 864e5).toISOString(), title: 'בדיקה – זימון מג׳וני (אפשר למחוק)', description: 'בדיקת חיבור המייל של ג׳וני.' }); }
  async setConv(p) { await this.ctx.storage.put('assist:conv:' + p.chat, { ...p.value, at: Date.now() }); return { ok: true }; }
  async jobPatch(p) { // admin: fix a job that was not executed yet (e.g. a wrong time)
    const s = this.ctx.storage, jobs = (await s.get('bambi:jobs')) || [];
    const j = jobs.slice().reverse().find(x => (p.id ? x.id === p.id : x.chat === p.chat) && ['pending', 'approval'].includes(x.status));
    if (!j) return { ok: false, jobs: jobs.slice(-5).map(x => ({ id: x.id, chat: x.chat, status: x.status, action: x.action, newDate: x.newDate, newTime: x.newTime })) };
    Object.assign(j, p.set || {}); if (j.meeting && j.action === 'assign') { j.meeting.date = j.newDate; j.meeting.time = j.newTime; }
    if (j.action === 'assign') j.what = j.what.replace(/בשעה \d{1,2}:\d{2}/, 'בשעה ' + j.newTime);
    await s.put('bambi:jobs', jobs); return { ok: true, job: { id: j.id, status: j.status, newDate: j.newDate, newTime: j.newTime, what: j.what } };
  }
  // First Bambi login of the day (Sun–Thu, before 14:00): each coordinator gets their last-2-weeks cancellations to rebook.
  async morningCanc(docs, day, date, time) {
    const d = new Date(date + 'T12:00:00Z').getUTCDay(); if (d > 4 || String(time || '') > '14:00') return;
    const cfg = docs['config/main'] || {}; if (cfg.morningCanc === false || date < (cfg.morningCancFrom || '2026-12-14')) return;
    const { cancMorning } = await import('./johnny.mjs');
    const skip = cfg.noAlert || ['יבגני', 'אייל', 'בן ראובני', 'עידו', 'חיים מרקו'];
    for (const [id, lg] of Object.entries(day.login || {})) {
      if (!lg.first) continue;
      const k = `mc:${date}:${id}`; if (await this.ctx.storage.get(k)) continue;
      const rep = docs['reps/' + id] || {}, first = String(rep.name || '').split(' ')[0];
      await this.ctx.storage.put(k, time || '1');
      if (!rep.phone || rep.active === false || skip.some(n => n.includes(' ') ? String(rep.name || '').includes(n) : first === n)) continue;
      const c = cancMorning(docs, id, date, (await this.ctx.storage.get('canc:skip:' + id)) || {});
      if (c) { await waSend(this.env, rep.phone, c.text); await this.ctx.storage.put('canc:sent:' + waChat(rep.phone), { at: Date.now(), repId: id, date, list: c.list }); }
    }
  }
  // One-time (Haim, Sun 13.12): cancellations message to everyone now, Moti half an hour later.
  async oneOffCanc() {
    const { date, time } = ilNow(); if (date !== '2026-12-13') return;
    const docs = await this.all(), { cancMorningText } = await import('./johnny.mjs'), skip = ['יבגני', 'אייל', 'בן ראובני', 'עידו', 'חיים מרקו'];
    const reps = Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.phone && r.active !== false && !skip.some(n => n.includes(' ') ? String(r.name || '').includes(n) : String(r.name || '').split(' ')[0] === n));
    const go = async (filter, key) => { if (await this.ctx.storage.get(key)) return; await this.ctx.storage.put(key, time); const sent = [];
      for (const [k, r] of reps.filter(filter)) { const t = cancMorningText(docs, k.slice(5), date); if (t) { await waSend(this.env, r.phone, t); sent.push(r.name); } }
      const c = docs['config/main'] || {}; if (c.mgrPhone) await waSend(this.env, c.mgrPhone, `✅ שלחתי את הודעת הביטולים ל: ${sent.join(', ') || 'אף אחד (אין ביטולים)'}`); };
    const moti = ([, r]) => String(r.name || '').startsWith('מוטי');
    await go(x => !moti(x), 'oneoff:mc:2026-12-13:all');
    if (time >= '10:45') await go(moti, 'oneoff:mc:2026-12-13:moti');
  }
  async cancSeed() {
    const { date } = ilNow(), st = this.ctx.storage; if (date !== '2026-12-13' || await st.get('oneoff:cancseed')) return;
    await st.put('oneoff:cancseed', 1);
    const docs = await this.all(), { cancMorning, cancCheer } = await import('./johnny.mjs');
    for (const [k, r] of repList(docs)) {
      const id = k.slice(5), c = cancMorning(docs, id, date); if (!c) continue;
      if (String(r.name || '').split(' ')[0] === 'מיכל') { // she already answered at 15:03: all tried / not interested, Yigal Biton not hers
        const skip = {}; for (const m of c.list) skip[m.key] = date; await st.put('canc:skip:' + id, skip);
        await waSend(this.env, r.phone, `תודה מיכל 🙏 עדכנתי – לא אשלח לך שוב את הביטולים האלה.\nלגבי יגאל ביטון – כרגע אין לי יכולת לעזור לך עם לידים שלא עלייך, את מוזמנת לפנות לעידו לסיוע 🙏\n\n${cancCheer(true)}`);
      } else await st.put('canc:sent:' + waChat(r.phone), { at: Date.now(), repId: id, date, list: c.list });
    }
  }
  async undoOdelya() { // 13.12: Michal wrote "היא ביטלה" as the description, the meeting got booked – cancel it
    const { date } = ilNow(), st = this.ctx.storage; if (date !== '2026-12-13' || await st.get('oneoff:odelya')) return;
    await st.put('oneoff:odelya', 1);
    const docs = await this.all(), jobs = (await st.get('bambi:jobs')) || [];
    const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && String(r.name || '').split(' ')[0] === 'מיכל'); if (!e) return;
    const [k, r] = e, chat = waChat(r.phone);
    if (!jobs.some(j => j.action === 'cancel' && /0507451515|Odelya/i.test(JSON.stringify(j.meeting || {})))) jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), rep: k.slice(5), repName: r.name, chat, action: 'cancel', meeting: { client: 'Odelya Bahari', date: '2026-12-14', time: '11:30', phone: '0507451515' }, taskDate: '2026-12-14', taskTime: '10:00', notes: 'הלקוחה ביטלה', what: 'לבטל את הפגישה של Odelya Bahari ביום שני 14.12 ב־11:30' });
    await st.put('bambi:jobs', jobs.slice(-200));
    await waSend(this.env, r.phone, 'מיכל, סליחה – הבנתי לא נכון 🙏 חשבתי ש"היא ביטלה" זה התיאור לפגישה.\nאני מבטל עכשיו בבמבי את הפגישה של Odelya Bahari (יום שני 14.12, 11:30) ואעדכן אותך.');
  }
  async agentsOneOff() { // 13.12 evening, from Haim's calendar screenshots (without signed / not-interested)
    const { date } = ilNow(), st = this.ctx.storage; if (date !== '2026-12-13' || await st.get('oneoff:agm:2026-12-13')) return;
    await st.put('oneoff:agm:2026-12-13', 1);
    const M = (client, ph5, d, coord) => ({ key: ph5, client, ph5, date: d, time: '', coord });
    const LISTS = {
      'ימית': [M('גיא כץ', '24414', '2026-11-29', 'קובי'), M('שוקי חוטה', '60334', '2026-12-02', 'דרור'), M('יוסי דניאל', '12560', '2026-12-04', 'גולן'), M('חני וקנין ברזילי', '40714', '2026-12-08', 'ימית'), M('שמעון ואביבה שמר', '94051', '2026-12-09', 'קובי'), M('חיים גבסו', '35560', '2026-12-10', 'גולן')],
      'בן בן': [M('אבי ומשה סופר', '18383', '2026-12-02', 'גולן'), M('שוקי אבואב', '73838', '2026-12-06', 'גולן'), M('גבריאל מוטי (אלון החתן)', '45233', '2026-12-06', 'גולן'), M('שי קרליה', '79154', '2026-12-07', 'גולן')],
      'שמוליק': [M('דניאל סולדן', '46963', '2026-11-30', 'גולן'), M('שי מועלם', '76387', '2026-12-01', 'קובי'), M('מרדכי צרפתי', '10083', '2026-12-02', 'גולן'), M('הרב מאיר ויעקב', '72993', '2026-12-02', 'מוטי'), M('יצחק טפר', '27113', '2026-12-03', 'גולן'), M('מקי גליה', '09507', '2026-12-09', 'קובי'), M('אריה אתגר', '49882', '2026-12-10', 'שמוליק'), M('אמציה חוטר', '51010', '2026-12-10', 'שמוליק')],
      'יאשה': [M('אלי אשכנזי', '77207', '2026-11-29', 'יאשה'), M('יאיר פולק', '56797', '2026-12-01', 'מיכל'), M('גלעד', '88999', '2026-12-01', 'יאשה'), M('אורלי', '85844', '2026-12-02', 'מיכל'), M('גלן הגץ', '89724', '2026-12-02', 'מיכל'), M('אילן אגמון', '05050', '2026-12-03', 'יאשה'), M('רענן סלע', '00345', '2026-12-06', 'קובי'), M('יהודה רז', '48421', '2026-12-07', 'דרור'), M('דרור צור', '43026', '2026-12-09', 'גולן')],
    };
    const docs = await this.all(), { agentText } = await import('./johnny.mjs'), sent = [], miss = [];
    for (const [who, list] of Object.entries(LISTS)) {
      const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && r.active !== false && (who.includes(' ') ? String(r.name || '').trim().replace(/\s+/g, ' ') === who : String(r.name || '').split(' ')[0] === who));
      if (!e) { miss.push(who); continue; }
      const [k, r] = e, x = await waSend(this.env, r.phone, agentText(r, list, 'ערב טוב'));
      if (x.ok) { sent.push(`${who} (${list.length})`); await st.put('agm:sent:' + waChat(r.phone), { at: Date.now(), repId: k.slice(5), date, list }); } else miss.push(who);
    }
    const c = docs['config/main'] || {}; if (c.mgrPhone) await waSend(this.env, c.mgrPhone, `✅ נשלח דוח הפגישות שהתקיימו ל: ${sent.join(', ') || 'אף אחד'}${miss.length ? `\n⚠️ לא נשלח ל: ${miss.join(', ')}` : ''}`);
  }
  async fallenDaily() { // Sun–Thu 09:15: "נפלו בין הכיסאות" to Haim and Ido
    return; // merged into the combined report (reviewTick) – Haim 16.12
    const { date, time } = ilNow(), st = this.ctx.storage, dow = new Date(date + 'T12:00:00Z').getUTCDay();
    if (dow > 4 || time < '09:15' || time > '12:00' || await st.get('fallen:daily:' + date)) return;
    await st.put('fallen:daily:' + date, time);
    const c = (await this.all())['config/main'] || {}; if (!c.mgrPhone) return;
    const jobs = (await st.get('bambi:jobs')) || [];
    jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'fallen', chat: waChat(c.mgrPhone), alsoTo: c.idoPhone ? [waChat(c.idoPhone)] : [] });
    await st.put('bambi:jobs', jobs.slice(-200));
  }
  async reviewTick() { // every other work day 12:00 – files of meetings that took place
    const st = this.ctx.storage, { date, time } = ilNow(), R = await import('./review.mjs');
    if (!(await st.get('once:combo1612'))) { await st.put('once:combo1612', 1); await st.put('review:last', '2026-12-15'); } // Haim 16.12: combined report from Thu 17.12, every other work day
    if (!(await R.reviewDue(st, date, time))) return;
    await st.put('review:last', date); await this.queueCombo(date);
  }
  async queueCombo(date, test) { // the combined "נפלו בין הכיסאות": meeting files + fallen leads; composed when both results are in
    const st = this.ctx.storage, R = await import('./review.mjs'), list = R.reviewList(await this.all(), date), mgr = waChat(((await this.all())['config/main'] || {}).mgrPhone);
    date = test ? 'test-' + date : date; await st.put('combo:' + date, { at: Date.now(), test: !!test });
    const jobs = (await st.get('bambi:jobs')) || [], id = Date.now().toString(36);
    jobs.push({ id: id + 'cf', status: 'pending', at: new Date().toISOString(), action: 'fallen', chat: mgr, combo: date });
    jobs.push({ id: id + 'cr', status: 'pending', at: new Date().toISOString(), action: 'meeting-review', chat: mgr, list, combo: date });
    await st.put('bambi:jobs', jobs.slice(-200));
  }
  async comboPart(date, part, val) {
    const st = this.ctx.storage, c = (await st.get('combo:' + date)) || {}; c[part] = val; await st.put('combo:' + date, c);
    if (!('per' in c) || !('fallen' in c) || c.sent) return; c.sent = Date.now(); await st.put('combo:' + date, c); if (!c.test) await st.put('combo:last', { date, per: c.per, at: Date.now() });
    const docs = await this.all(), cfg = docs['config/main'] || {}, F = await import('./fallen.mjs'), { mgr, out } = F.compose(docs, c.per || {}, c.fallen, date.replace('test-', ''));
    if (c.test) { await waSend(this.env, OWNER, '🧪 *טסט – הדוח המאוחד עם נתוני אמת מבמבי* (לא נשלח לאף אחד חוץ ממך)\n\n👇 *מה שאתה, עידו ובן ראובני תקבלו:*'); for (let i = 0; i < mgr.length; i += 3800) await waSend(this.env, OWNER, mgr.slice(i, i + 3800));
      const ex = [out.find(o => o.items.length), out.find(o => !o.items.length)].filter(Boolean);
      for (const o of ex) await waSend(this.env, OWNER, `🧪 *דוגמה – מה ש${first0(o.name)} ${o.items.length ? '(סוכן)' : '(מתאם)'} יקבל:*\n\n` + o.text.slice(0, 3500));
      return; }
    for (const o of out) { const r = await waSend(this.env, o.phone, o.text); if (r?.ok && o.items.length) await st.put('urgent:' + waChat(o.phone), { name: first0(o.name), clients: o.items.map(i => i.client), items: o.items.map(i => ({ client: i.client, clientId: i.clientId, taskId: i.taskId, date: i.date, issues: i.issues })), at: Date.now() }); }
    for (const ph of [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone].filter(Boolean)) for (let i = 0; i < mgr.length; i += 3800) await waSend(this.env, ph, mgr.slice(i, i + 3800));
  }
  async queueReview(chat) {
    const st = this.ctx.storage, R = await import('./review.mjs'), list = R.reviewList(await this.all(), ilNow().date);
    const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'meeting-review', chat, list }); await st.put('bambi:jobs', jobs.slice(-200));
    return list.length;
  }
  async twosignTest() { const st = this.ctx.storage; await st.delete('2sign:tok'); const c = (await st.get('2sign')) || {}; const out = [];
    for (const b of [{ GrantType: 'client', ClientId: c.clientId, ClientSecret: c.secret, RememberMe: false }, { GrantType: 'client', ClientId: c.clientId, ClientSecret: c.secret }]) { const r = await fetch('https://api.2sign.co.il/api/Account/LoginApi', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); out.push(r.status + ' ' + (await r.text()).slice(0, 400)); }
    return { secretTail: String(c.secret || '').slice(-4), out }; }
  async setSignBase(b) { await this.ctx.storage.put('sign:base', b); }
  async signGet(t) { return this.ctx.storage.get('sg:' + t); }
  async signImg(t, n) { return this.ctx.storage.get(`sgimg:${t}:${n}`); }
  async signSubmit(t, b, meta, origin) {
    const st = this.ctx.storage, E = await import('./esign.mjs'), r = await E.submitSign(st, t, b, meta);
    if (!r.ok || r.already) return { ok: r.ok, error: r.error };
    const rec = r.rec, docs = await this.all(), c = docs['config/main'] || {}, who = rec.signers.map(s => s.name).join(' ו');
    const pub = `${(await st.get('sign:base')) || origin}/s/${rec.token}`, base = `${origin}/s/${rec.token}`, files = [{ pdfFrom: `${base}/doc?k=${rec.k}`, name: 'nda-signed.pdf', mime: 'application/pdf', desc: 'הסכם סודיות חתום' }, ...rec.signers.map((s, i) => ({ url: `${base}/id${i + 1}.jpg?k=${rec.k}`, name: `id${i + 1}.jpg`, mime: 'image/jpeg', desc: 'צילום תעודה מזהה' + (rec.signers.length > 1 ? ' – ' + s.name : '') }))];
    const jobs = (await st.get('bambi:jobs')) || [];
    if (rec.mode === 'wa') { // option 3: no Bambi – the signed PDF + ID photos go to the sender on WhatsApp
      jobs.push({ id: Date.now().toString(36) + 'pw', status: 'pending', at: new Date().toISOString(), action: 'pdf-wa', pdfFrom: `${base}/doc?k=${rec.k}`, chat: rec.chat, name: `הסכם-סודיות-${rec.signers[0].name.replace(/\s+/g, '-')}.pdf`, caption: `📄 הסכם סודיות חתום – ${who}` });
      for (const [i, s2] of rec.signers.entries()) { const d = await st.get(`sgimg:${rec.token}:${i + 1}`); if (d && rec.chat) await waSendFile(this.env, rec.chat, Uint8Array.from(atob(d.split(',')[1]), ch => ch.charCodeAt(0)), `תעודה-${i + 1}.jpg`, `🪪 תעודה מזהה – ${s2.name}`).catch(() => {}); }
    } else
    jobs.push({ id: Date.now().toString(36) + 'sg', status: 'pending', at: new Date().toISOString(), action: 'docs', ...(rec.target?.clientId ? { clientId: rec.target.clientId, clientName: rec.target.name } : {}),
 rep: rec.repId || 'owner', repName: rec.repName || 'חיים', chat: rec.chat, phone: rec.phone, client: rec.signers[0].name, files, what: 'להעלות לתיק הלקוח: הסכם סודיות חתום + צילום תעודה מזהה', meeting: { client: rec.signers[0].name, ph5: '', date: '', time: '' } });
    await st.put('bambi:jobs', jobs.slice(-200));
    await waSend(this.env, rec.sentTo || rec.phone, `תודה ${rec.signers[0].name.split(' ')[0]}! ✅ הסכם הסודיות נחתם בהצלחה.\nלעותק החתום:\n${pub}/doc?k=${rec.k}`).catch(() => {});
    const msg = `✍️ *${who}* חתם/ה על הסכם הסודיות ✅ (${rec.signers.length > 1 ? 'שני חותמים, ' : ''}עם צילום תעודה מזהה)\n📄 ${pub}/doc?k=${rec.k}\n${rec.mode === 'wa' ? 'שולח את ההסכם החתום + התעודה בווטסאפ.' : `מעלה עכשיו לתיק בבמבי${rec.target?.name ? ' של ' + rec.target.name : ''} ואעדכן.`}`;
    const to = new Set([rec.chat, c.mgrPhone && waChat(c.mgrPhone)].filter(Boolean)); for (const x of to) await waSend(this.env, x, msg).catch(() => {});
    return { ok: true };
  }
  async twosignCb(k, form) { // 2Sign callback after signing
    const st = this.ctx.storage, c = (await st.get('2sign')) || {}; if (!c.cbKey || k !== c.cbKey) return { ok: false };
    const guid = form.taskGuid || form.TaskGuid; if (!guid) return { ok: false };
    const T = await import('./twosign.mjs'); await st.put('2sign:lastCb', { at: Date.now(), form }); return { ok: await T.onSigned(st, guid) };
  }
  async twosignTick() { // fallback: check open NDAs
    const st = this.ctx.storage, T = await import('./twosign.mjs');
    for (const [k, t] of await st.list({ prefix: 'nda:' })) if (t && !t.done && Date.now() - t.at < 30 * 864e5) { try { await T.onSigned(st, k.slice(4)); } catch (e) {} }
  }
  async sweepOnce() { const st = this.ctx.storage; if (ilNow().date !== '2026-12-14' || await st.get('oneoff:sweep')) return; await st.put('oneoff:sweep', 1);
    const c = (await this.all())['config/main'] || {}; if (!c.mgrPhone) return;
    const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'owners-sweep', chat: waChat(c.mgrPhone) }); await st.put('bambi:jobs', jobs.slice(-200)); }
  async agentsMorning() {
    const { date, time } = ilNow(), st = this.ctx.storage, dow = new Date(date + 'T12:00:00Z').getUTCDay();
    if (dow > 4 || time < '09:00' || time > '11:00') return;
    if (!(await st.get('agm:ready'))) return; // paused until the robot reads the old calendar filtered by each agent
    const docs = await this.all(), { isAgent, agentMeetings } = await import('./johnny.mjs');
    for (const [k, r] of Object.entries(docs)) {
      if (!k.startsWith('reps/') || !r.phone || (r.active === false && !r.reassignTo) || !isAgent(r)) continue;
      const id = k.slice(5), key = `agm:${date}:${id}`; if (await st.get(key)) continue; await st.put(key, time);
      const a = agentMeetings(docs, id, date, { ...((await st.get('rv:ok')) || {}), ...((await st.get('agm:skip:' + id)) || {}) }); if (!a) continue;
      await waSend(this.env, r.phone, a.text); await st.put('agm:sent:' + waChat(r.phone), { at: Date.now(), repId: id, date, list: a.list });
    }
  }
  async shmulikMsg() { // 15.12 08:30 – Haim: tell Shmulik what Johnny did with his answers + offer reminders
    const { date, time } = ilNow(), st = this.ctx.storage; if (date !== '2026-12-15' || time < '08:30' || time > '12:00' || await st.get('oneoff:shm')) return; await st.put('oneoff:shm', 1);
    const ph = (await this.all())['reps/rbxz52f']?.phone; if (!ph) return;
    const t = ['היי שמוליק 👋', 'עברתי שדרוג משמעותי ביכולת שלי לעזור לך, לסגור פינות בבמבי ולהבין מה אתה כותב או מקליט לי 🎙️', '', 'זה מה שעשיתי עם התשובות ששלחת לי אתמול:',
      '✅ דניאל טולדו – סגרתי משימה ישנה, פתחתי מעקב להיום 12:00', '✅ שי מועלם – מעקב ל־5.1 12:00', '✅ מרדכי צרפתי – מעקב לחמישי 17.12 12:00', '✅ הרב מאיר ויעקב – מעקב לרביעי 16.12 12:00',
      '✅ מיקי גליה – מעקב לחמישי 17.12 12:00', '✅ אריה אוזבנד – סגרתי משימה ישנה, מעקב להיום 12:00', '✅ אמציה חוטר – מעקב לחמישי 17.12 12:00', '✖️ עופר רם – סימנתי "התקיימה פגישה - לא מעוניין"', '',
      'שים לב לא להגיע שוב לפער כזה במערכת 🙏', 'מעכשיו פשוט תכתוב או תקליט לי בקצרה מה קורה עם כל לקוח – ואני אעדכן בבמבי.', '', 'רוצה שאזכיר לך גם כאן את המשימות והמעקבים שיש לך על פגישות שהתקיימו?'].join('\n');
    const r = await waSend(this.env, ph, t); if (r.ok) await st.put('shm:offer:' + waChat(ph), { at: Date.now() });
    const c = (await this.all())['config/main'] || {}; if (c.mgrPhone) await waSend(this.env, c.mgrPhone, r.ok ? '✅ שלחתי לשמוליק את העדכון על 8 התיקים + הצעה לתזכורות.' : '❌ לא הצלחתי לשלוח לשמוליק: ' + (r.error || ''));
  }
  async mayNdaOnce() { // one-off 16.12 (Haim: "tell her she has no permission")
    const s = this.ctx.storage; if (await s.get('once:mayNda')) return; await s.put('once:mayNda', Date.now());
    if (Date.now() > Date.parse('2026-12-16T12:00:00Z')) return;
    await waSend(this.env, '972506904454@c.us', 'מאי, סליחה על הבלבול קודם 🙏\n\n🔒 אין לך הרשאה לשלוח הסכם סודיות\n\nהעברתי את הבקשה לחיים (נטע נעמי · 052-3454066) – אם יאשר, ההסכם יישלח אליה ואעדכן אותך');
  }
  async uaLog(x) { const s = this.ctx.storage, L = (await s.get('ua:log')) || []; L.push(x); await s.put('ua:log', L.slice(-40)); }
  async apiMeetTick() { // 28.12: meetings set today, live from Bambi's API (activity report lags) – the board never shows less than this
    const { date, time } = ilNow(); if ([5, 6].includes(new Date(date + 'T12:00:00Z').getUTCDay()) || time < '08:30' || time > '21:30') return;
    const s = this.ctx.storage, last = (await s.get('apimtg:at')) || 0; if (Date.now() - last < 14 * 60e3) return; await s.put('apimtg:at', Date.now());
    const B = await import('./bmby.mjs'), by = {}, seen = new Set(), [hh] = time.split(':');
    for (let h = 0; h <= +hh; h += 2) { const raw = String(await B.call(this.env, 'tasks', 'GetAllJson', { FromDate: `${date} ${String(h).padStart(2, '0')}:00:00`, ToDate: `${date} ${String(h + 1).padStart(2, '0')}:59:59`, Limit: 1000, Offset: 0 })); let rs = []; try { const j = JSON.parse(raw); try { rs = JSON.parse(j.Data || '[]'); } catch { rs = B.rows(j.Data || ''); } } catch {}
      for (const r of rs) if (r.type === 'Appointment' && String(r.create_date).startsWith(date) && !seen.has(r.task_id)) { seen.add(r.task_id); by[r.create_user_id] = (by[r.create_user_id] || 0) + 1; } }
    const docs = await this.all(), names = Object.fromEntries(Object.entries(B.USER_ID).map(([n, id]) => [id, n])), api = {};
    for (const [uid, n] of Object.entries(by)) { const nm = names[uid]; if (!nm) continue; const r = Object.entries(docs).find(([k, x]) => k.startsWith('reps/') && (x.name === nm || String(x.name || '').split(' ')[0] === nm)); if (r) api[r[0].slice(5)] = n; }
    const k = 'doc:days/' + date, day = await s.get(k); if (!day) return; day.apiMtg = api; let ch = 0; day.entries = day.entries || {};
    for (const [id, n] of Object.entries(api)) { const e = day.entries[id] = day.entries[id] || { name: docs['reps/' + id]?.name }; if ((e.meetings?.v || 0) < n && e.meetings?.src !== 'manual') { e.meetings = { v: n, asOf: date + 'T' + time, src: 'api' }; ch++; } }
    await s.put(k, day); return ch;
  }
  async getTick() { // GET ג'וני (Haim 23.12) – same rhythm as ג'וני הופך לסוחר
    const st = this.ctx.storage, { date, time } = ilNow(); if (!(await st.get('get:on')) || [5, 6].includes(new Date(date + 'T12:00:00Z').getUTCDay())) return; const G = await import('./getjohnny.mjs'); // off until Haim approves
    const docs = await this.all(), gl = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && String(r.name || '').startsWith('גולן'))?.[1], both = async t => { await waSend(this.env, OWNER, t); if (gl) await waSend(this.env, gl.phone, t); };
    if (time >= '09:05' && time < '19:30' && !(await st.get('get:offered:' + date))) { await st.put('get:offered:' + date, 1); const o = await G.planOffer(this.env, st, date, time); if (o) { await J2.offerPush(OWNER, o); await sendOffer(this.env, OWNER, o); } }
    try { await G.sendNext(this.env, st, (to, t) => waSend(this.env, to, t), both, date, time); } catch (e) { await st.put('get:err', String(e && e.stack || e).slice(0, 400)); }
    if (time >= '21:00' && time < '21:45' && !(await st.get('get:sum:' + date))) { await st.put('get:sum:' + date, 1); const t = await G.summary(st, date); if (t) await both(t); }
  }
  async soharTick() { // ג'וני הופך לסוחר (Haim 22.12)
    const { date, time } = ilNow(), st = this.ctx.storage, wd = new Date(date + 'T12:00:00Z').getUTCDay(); if (wd > 4) return;
    const S = await import('./sohar.mjs');
    if (time >= '09:00' && time < '19:30' && !(await st.get('sohar:offered:' + date))) { await st.put('sohar:offered:' + date, 1);
      const o = await S.planOffer(this.env, st, date, time); if (o) { if (o.none) await waSend(this.env, OWNER, o.q); else { await J2.offerPush(OWNER, o); await sendOffer(this.env, OWNER, o); } } }
    try { await S.sendNext(this.env, st, (to, t) => waSend(this.env, to, t), t => waSend(this.env, OWNER, t), date, time); } catch (e) { await st.put('sohar:err', String(e && e.stack || e).slice(0, 400)); }
    if (time >= '21:00' && time < '21:45' && !(await st.get('sohar:sum:' + date))) { await st.put('sohar:sum:' + date, 1); const t = await S.summary(st, date); if (t) { const c = (await this.all())['config/main'] || {}; for (const to of [OWNER, c.partnerPhone].filter(Boolean)) await waSend(this.env, to, t); } }
  }
  async tvPing(q) { const s = this.ctx.storage, L = (await s.get('tv:ping')) || []; L.push(q); await s.put('tv:ping', L.slice(-60)); }
  async peek(what, since) {
    const s = this.ctx.storage, t0 = since ? Date.parse(since) : Date.now() - 8 * 36e5, docs = await this.all();
    const nameOf = c => { const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === c); return e ? e[1].name + ' [' + e[0].slice(5) + ']' : c; };
    if (what === 'conv') { const out = {}; for (const [k, a] of await s.list({ prefix: 'c2:' })) { const t = (a || []).filter(x => x.at >= t0); if (t.some(x => x.r === 'u')) out[nameOf(k.slice(3))] = t.map(x => `${new Date(x.at + 2 * 36e5).toISOString().slice(11, 16)} ${x.r === 'u' ? '👤' : '🤖'} ${x.q ? '[ציטט: ' + String(x.q).slice(0, 80) + '] ' : ''}${String(x.t).slice(0, 400)}`); } return out; }
    if (what === 'robotfile') return { last: await s.get('robot:file') };
    if (what === 'job1') { const j = ((await s.get('bambi:jobs')) || []).find(x => x.id === since); return j && { id: j.id, a: j.action, s: j.status, e: j.error, due: j.due, open: j.open, at: j.at, subj: j.subject, cid: !!j.clientId }; }
    if (what === 'jobs') return ((await s.get('bambi:jobs')) || []).filter(j => Date.parse(j.at) >= t0).map(j => ({ id: j.id, a: j.action, s: j.status, e: j.error, found: j.found, by: j.by, up: j.up && j.up.map(u => [u.i, u.status, u.error]), at: j.at, who: j.repName || j.agentName || j.chat, c: j.meeting?.client || j.q || (j.items || []).map(i => i.client).join(','), td: j.taskDate }));
    if (what === 'requeueold') { if (await s.get('once:rqold')) return { already: true }; await s.put('once:rqold', 1); const J = (await s.get('bambi:jobs')) || [], out = []; for (const j of J) if (j.status === 'failed' && Date.parse(j.at) > Date.parse('2026-12-28T00:00:00Z') && (String(j.by || '').startsWith('OLD') || /Invalid time value/.test(j.error || ''))) { j.status = 'pending'; delete j.error; out.push(j.action + ':' + (j.client || '')); } await s.put('bambi:jobs', J); return { out }; }
    if (what === 'welcome') { const [name, ph] = String(since || '').split('|').map(x => x.trim()); if (!name || !/^0\d{9}$/.test(ph || '')) return { error: 'name|0XXXXXXXXX' }; // 31.12: Haim's new coordinator – welcome message (name/phone from Haim, not in code)
      if (await s.get('once:welcome:' + ph)) return { already: true }; await s.put('once:welcome:' + ph, 1); const r = await waSend(this.env, waChat(ph), repIntro(name.split(' ')[0]));
      const cfg = docs['config/main'] || {}; for (const to of mgrTargets(docs, [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone])) await waSend(this.env, to, `👋 שלחתי הודעת ברוך הבא ל${name} (מתאם חדש), בהוראת חיים.`); return { sent: r }; }
    if (what === 'fwdclient') { const ph0 = String(since || '').trim(); if (!/^0\d{9}$/.test(ph0)) return { error: 'phone' }; if (await s.get('once:fwd:' + ph0)) return { already: true }; // 31.12: forward a client's message that was left with Haim only
      const chat = '972' + ph0.slice(1) + '@c.us', tid0 = await s.get('inv:chat:' + ph0), inv0 = tid0 && await s.get('inv:' + tid0); if (!inv0) return { noinv: 1 };
      const last = ((await s.get('c2:' + chat)) || []).filter(x => x.r === 'u').pop(); if (!last) return { nomsg: 1 }; await s.put('once:fwd:' + ph0, 1); const text = String(last.t);
      const I = await import('./invites.mjs'), cfg0 = docs['config/main'] || {}, rep0 = docs['reps/' + inv0.repId] || {}, rf = String(rep0.name || 'המתאם').split(' ')[0], when0 = `${inv0.date.slice(8, 10)}.${inv0.date.slice(5, 7)} ${inv0.time}`;
      const msg0 = `📩 *חמ דרך ארץ עדכונים:* ${inv0.client} (${rf}, פגישה ${when0}) כתב/ה לג׳וני:\n"${text.slice(0, 400)}"\n\n📞 ${rf} – לחזור אליו/ה בבקשה 🙏`;
      await I.toParties(docs, inv0, (to, t) => waSend(this.env, to, t), msg0); if (cfg0.waGroup) await waSend(this.env, cfg0.waGroup, msg0);
      if (inv0.clientId) { const { noteJob } = await import('./getjohnny.mjs'); await noteJob(s, inv0.clientId, inv0.client, `הלקוח כתב לג'וני (פגישה ${when0}): "${text.slice(0, 300)}" – הועבר ל${rf} לחזרה`, { subject: 'הודעה מהלקוח לג׳וני', repName: rep0.name || 'חיים' }); }
      return { ok: inv0.client, rep: rf, group: !!cfg0.waGroup, bambi: !!inv0.clientId }; }
    if (what === 'warpreview') { // 02.01: all the war-mode messages to Haim, as the client / staff will see them (nothing to anyone else)
      const W = await import('./war.mjs'), I = await import('./invites.mjs'), sh = await W.shelter(s), d = '2027-01-03', m = (docs['days/' + d]?.cal || [])[0] || { time: '11:00', rep: 'r1wuv1cv' }, rep = docs['reps/' + m.rep] || {};
      const inv = { first: 'ישראל', date: d, time: m.time, kind: 'office' }, T = (t) => waSend(this.env, OWNER, t);
      await T('🧪 *תצוגה מקדימה – מצב מלחמה*\nכך ייראו ההודעות. שום דבר לא נשלח ללקוחות או לצוות. השם "ישראל" לדוגמה.');
      await T('1️⃣ *הודעה מיוחדת ללקוחות של מחר* 👇'); await T(W.blastText(inv, sh, I.coordOf(rep)));
      await T('2️⃣ *זימון אחרי תיאום פגישה חדשה* 👇'); await T(W.inviteText(inv, I.placeOf(inv), I.coordOf(rep), sh));
      await T('3️⃣ *וידוא הגעה בערב שלפני* 👇'); await T(W.eveningText(inv, sh, I.coordOf(rep)));
      await T('4️⃣ *וידוא הגעה בבוקר הפגישה (08:00)* 👇'); await T(W.morningText(inv, I.coordOf(rep)));
      await T('5️⃣ *תשובה ללקוח שלחץ "אעדיף לדחות"* 👇'); await T(W.POSTPONE_ACK);
      await T('6️⃣ *תשובה ללקוח שלחץ "אשמח לשיחה"* 👇'); await T('קיבלתי 🙏\nהמתאם יחזור אליך בהקדם 📞');
      await T('7️⃣ *הודעה לצוות בקבוצה* 👇'); await T(W.STAFF);
      await T('8️⃣ *דוח להנהלה ב־20:00 (עם נתוני מחר, לדוגמה)* 👇'); await T(await W.report(docs, s, '2027-01-02'));
      return { ok: 1 }; }
    if (what === 'waron') { if (await s.get('war:on')) return { already: true }; await s.put('war:on', { at: Date.now(), by: 'haim-chat' }); return { on: true }; }
    if (what === 'warstate') { return { on: await s.get('war:on'), staff: await s.get('war:staffSent'), err: await s.get('war:err'), shelter: await s.get('war:shelter') }; }
    if (what === 'invtom') { const d = since || '2027-01-03', out = []; for (const m of (docs['days/' + d]?.cal || [])) { const i = await s.get('inv:' + m.taskId); out.push([m.time, m.client, i ? { mode: i.mode, kind: i.kind, rem: i.reminded ? new Date(i.reminded + 2 * 36e5).toISOString().slice(11, 16) : 0, war: i.warBlast ? 1 : 0, conf: !!i.conf, pp: !!i.postponed } : null]); } return { now: ilNow(), out }; }
    if (what === 'requeuefail') { const k = 'once:rqf:' + since; if (!since || await s.get(k)) return { already: true }; await s.put(k, 1); const J = (await s.get('bambi:jobs')) || [], out = []; for (const j of J) if (j.status === 'failed' && j.at >= since && /Cannot read properties/.test(j.error || '')) { j.status = 'pending'; delete j.error; out.push(j.action + ':' + (j.client || '')); } await s.put('bambi:jobs', J); return { out }; }
    if (what === 'offx') { const d = docs['days/' + ilNow().date] || {}, nm = id => docs['reps/' + id]?.name || id; return { robotAt: d.robotAt, updated: d.updatedTime, login: Object.fromEntries(Object.entries(d.login || {}).map(([k, v]) => [nm(k), v])), tc: Object.fromEntries(Object.entries(d.tcActive || {}).map(([k, v]) => [nm(k), v])), off: Object.fromEntries(Object.entries(d.offAlert || {}).map(([k, v]) => [nm(k), v])), hist: await s.get('login:hist') }; }
    if (what === 'today') { const d = docs['days/' + (since && /^\d{4}-\d\d-\d\d$/.test(since) ? since : ilNow().date)] || {}; return { keys: Object.keys(d), updatedTime: d.updatedTime, robotAt: d.robotAt, tcAt: d.tcAt, login: d.login && Object.keys(d.login).length, e: Object.fromEntries(Object.entries(d.entries || {}).map(([k, v]) => [v.name || k, Object.fromEntries(Object.entries(v).filter(([x]) => x !== 'name').map(([x, y]) => [x, (y && y.v) + '@' + (y && y.asOf)]))])), ingestLog: (await s.get('ingest:last')) || null }; }
    if (what === 'gif3') { const I = await import('./invites.mjs'); await waSend(this.env, OWNER, '🧪 *שלב 2 – ניסיון GIF זז (סטיקר)* 👇'); const ok = await I.sendMedia(this.env, '0528284022', 'https://scoreboard.haimarko-live.workers.dev/brand/step2-waiting.webp', 'step2.webp'); await new Promise(r => setTimeout(r, 1200)); await I.sendOneButton(this.env, '0528284022', '✅ אני מגיע/ה', '*ממתינים לאישור שלך* 🙏'); return { ok }; }
    if (what === 'gif4') { // forward Haim's own real GIF (sent from his app with the GIF toggle) back to him + button
      const r = await fetch(`${greenBase(this.env)}/lastIncomingMessages/${this.env.GREEN_TOKEN}?minutes=240`); const ms = (await r.json().catch(() => [])) || [];
      const mine = ms.filter(m => m.chatId === OWNER && /video|image|sticker|document/i.test(m.typeMessage || '')).sort((a, b) => b.timestamp - a.timestamp);
      if (!mine.length) return { found: false, types: ms.filter(m => m.chatId === OWNER).slice(0, 8).map(m => m.typeMessage) };
      const m = mine[0]; await s.put('gif:step2msg', { id: m.idMessage, from: OWNER, type: m.typeMessage, at: m.timestamp });
      const f = await fetch(`${greenBase(this.env)}/forwardMessages/${this.env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId: OWNER, chatIdFrom: OWNER, messages: [m.idMessage] }) });
      const I = await import('./invites.mjs'); await new Promise(r => setTimeout(r, 2500)); await I.sendOneButton(this.env, '0528284022', '✅ אני מגיע/ה', '*ממתינים לאישור שלך* 🙏');
      return { found: true, type: m.typeMessage, n: mine.length, fwd: f.status, body: (await f.text()).slice(0, 150) };
    }
    if (what === 'kobi2012') { // Haim 13:46: Kobi wrote in the group that Eyal (17:45) is not coming -> cancel + task to re-set, update the group
      if (await s.get('once:kobi2012')) return { already: true }; await s.put('once:kobi2012', 1);
      const m = (docs['days/2026-12-20']?.cal || []).find(x => String(x.taskId) === '198821983'); if (!m) return { found: false };
      const rep = docs['reps/r1p0h5zq'] || {}, cfg = docs['config/main'] || {}, jobs = (await s.get('bambi:jobs')) || [];
      jobs.push({ id: Date.now().toString(36) + 'gc', status: 'pending', at: new Date().toISOString(), rep: 'r1p0h5zq', repName: rep.name || 'קובי', chat: rep.phone ? '972' + String(rep.phone).replace(/\D/g, '').replace(/^0/, '') + '@c.us' : '', groupChat: cfg.waGroup, action: 'cancel', meeting: { ...m, date: '2026-12-20' }, taskDate: '2026-12-21', taskTime: '10:30', notes: 'הלקוח הודיע שלא מגיע (קובי עדכן בקבוצה)', taskNote: 'ביטל פגישה – הודיע שלא מגיע – לתאם אותו מחדש', what: 'ביטול הפגישה + משימה לתאם מחדש', by: 'ג׳וני' });
      await s.put('bambi:jobs', jobs.slice(-200));
      if (cfg.waGroup) await waSend(this.env, cfg.waGroup, `קובי, מטפל בזה 👍\n❌ מבטל בבמבי את הפגישה של *${m.client}* (${m.time})\n📝 ושם משימה לתאם מחדש\nאעדכן כאן כשבוצע.`);
      return { queued: true, client: m.client, group: !!cfg.waGroup };
    }
    if (what === 'chenfile') { if (await s.get('once:chenfile')) return { already: true }; await s.put('once:chenfile', 1); await s.put('bambi:jobs', [...((await s.get('bambi:jobs')) || []), { id: Date.now().toString(36) + 'cf', status: 'pending', at: new Date().toISOString(), action: 'client-file', chat: OWNER, q: '0547677787', fileName: 'חן' }].slice(-200)); return { queued: true }; }
    if (what === 'j3pilot') { const c = (await s.get('j3:cfg')) || {}; c.live = ['r1j6q2em', 'r1bvnxjz']; await s.put('j3:cfg', c); return { live: c.live.map(id => docs['reps/' + id]?.name), key: !!this.env.ANTHROPIC_API_KEY }; }
    if (what === 'j3off') { const c = (await s.get('j3:cfg')) || {}; c.live = []; c.off = true; await s.put('j3:cfg', c); return { live: [] }; }
    if (what === 'j3live') { return { cfg: await s.get('j3:cfg'), err: await s.get('j3:liveErr'), last: ((await s.get('j3:shadow')) || []).filter(x => x.live).slice(-8) }; }
    if (what === 'job1') { const j = ((await s.get('bambi:jobs')) || []).filter(x => /יאשה/.test(x.agentName || '') && Date.parse(x.at) > Date.now() - 6 * 36e5); return j.map(x => ({ id: x.id, s: x.status, items: (x.items || []).map(i => ({ c: i.client, cid: i.clientId || i.cid, ni: i.notInterested, co: i.closeOnly, closed: i.closed, steps: i.steps, err: i.error })) })); }
    if (what === 'talfix') { if (await s.get('once:talfix')) return { already: true }; const jobs = (await s.get('bambi:jobs')) || []; const src = jobs.find(x => x.id === 'mxx2yyenaf'), it = (src?.items || []).find(i => i.client === 'טל'); const cid = it && (it.clientId || it.cid); if (!cid) return { found: false };
      await s.put('once:talfix', 1); const keep = jobs.filter(x => !(x.status === 'pending' && x.action === 'agent-tasks' && (x.items || []).some(i => i.closeOnly && String(i.clientId) === String(cid))));
      keep.push({ id: Date.now().toString(36) + 'tf', status: 'pending', at: new Date().toISOString(), action: 'agent-tasks', chat: '', agentName: 'יאשה', agentId: 'r6gjq7b', items: [{ client: 'טל', clientId: cid, note: 'הסטטוס שונה בטעות ל"לא מעוניין" ע״י ג׳וני (21.12) – הוחזר. יאשה, לוודא סטטוס נכון ולהמשיך טיפול', taskDate: '2026-12-22', taskTime: '12:00', setStatusRe: 'המשך טיפול' }] });
      await s.put('bambi:jobs', keep.slice(-200)); return { queued: true, cid: !!cid, removedUndo: jobs.length - keep.length + 1 }; }
    if (what === 'apileads') { const B = await import('./bmby.mjs'), d = ilNow().date, t0 = Date.now(); const out = { d };
      try { const raw = String(await B.call(this.env, 'clients', 'GetAllJson', { FromDate: d + ' 00:00:00', Limit: 1000 })); out.ms = Date.now() - t0; let j; try { j = JSON.parse(raw); } catch { out.raw = raw.slice(0, 600); return out; }
        const rs = B.rows ? B.rows(j.Data || '') : JSON.parse(j.Data || '[]'); out.updated = rs.length; out.keys = Object.keys(rs[0] || {}).join(','); out.sample = rs[0];
        const born = rs.filter(r => String(r.client_date || r.Date || r.create_date || '').startsWith(d)); out.bornToday = born.length; out.born = born.slice(0, 40).map(r => [r.client_id, [r.fname, r.lname].filter(Boolean).join(' '), r.client_date || r.Date, r.status, r.user_id || r.users, r.source || r.media]);
      } catch (e) { out.err = String(e.message || e).slice(0, 300); } return out; }
    if (what === 'tipstest') { if (await s.get('once:tipstest')) return { already: true }; await s.put('once:tipstest', 1); const r = await this.tips({ typeWebhook: 'incomingMessageReceived', senderData: { chatId: OWNER }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: 'טיפים לשיחה' } } }); return { r, err: await s.get('tips:err') }; }
    if (what === 'ephstaff') { const docs2 = await this.all(), c = docs2['config/main'] || {}, L = [...new Set([c.mgrPhone, c.idoPhone, c.partnerPhone, ...Object.entries(docs2).filter(([k, r]) => k.startsWith('reps/') && r.active !== false).map(([, r]) => r.phone)].filter(Boolean).map(waChat))].filter(x => x !== OWNER), out = []; for (const ch of L) { if ((await J2.getKV('eph:' + ch)) === 604800) { out.push(true); continue; } await new Promise(z => setTimeout(z, 4000)); const r = await ephem(this.env, ch, true); out.push(r && r.ok); } return { n: L.length, ok: out.filter(Boolean).length, err: await s.get('eph:err'), seenLeft: (await s.list({ prefix: 'wa:seen:', limit: 1000 })).size }; }
    if (what === 'rafael1') { if (await s.get('once:rafael1')) return { already: true }; await s.put('once:rafael1', 1); const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && String(r.name || '').startsWith('רפאל')); if (!e) return { none: 1 }; const ch = waChat(e[1].phone), T = await import('./tips.mjs'); await waSend0(this.env, ch, 'רפאל, טעות שלי 🙏 ההודעה הקודמת לא הייתה התסריט של החברה – תתעלם ממנה.\nזה הפתיח הנכון 👇'); await waSend0(this.env, ch, T.SEC[1]); await s.put('tips:' + ch, { at: Date.now(), step: 'menu' }); return { ok: 1 }; }
    if (what === 'rafael2') { if (await s.get('once:rafael2')) return { already: true }; await s.put('once:rafael2', 1); const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && String(r.name || '').startsWith('רפאל')); const r = await fetch(`${greenBase(this.env)}/sendInteractiveButtonsReply/${this.env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId: waChat(e[1].phone), body: '👇', footer: 'ג\'וני לעזרת חבר 🤓', buttons: [{ buttonId: 'tip_menu', buttonText: '🔙 חזרה לתפריט' }, { buttonId: 'tip_obj', buttonText: '🛡️ התנגדויות' }] }) }); return { s: r.status }; }
    if (what === 'tipsmgr') { if (await s.get('once:tipsmgr')) return { already: true }; await s.put('once:tipsmgr', 1); const c = docs['config/main'] || {}, T = await import('./tips.mjs'), out = [];
      const base = n => [`בוקר טוב ${n} ☀️`, '', '🆕 *פיצ\'ר חדש: ג\'וני לעזרת חבר* 🤓', 'כלי לליווי המתאמים *במהלך שיחה* עם לקוח – לפי התסריט והתשובות של חיים בלבד.', '',
        '*👥 איך המתאם משתמש:*', '▫️ כותב לי *עזרה* / *ג\'וני לעזרת חבר* / *טיפים לשיחה* – ונפתח לו התפריט (מצורף למטה 👇)', '▫️ בוחר מספר: פתיח לליד קר, העסקה בנקודות (נטעים / רעננה), שאלות מכווינות, התנגדויות, תכנית עסקית, מימון, ביטחונות ועוד', '▫️ כותב *לקוח: ...* (מה שהלקוח אמר) – ומקבל את התשובה המאושרת מהרשימה, מילה במילה', '',
        '🔒 *אני לא ממציא:* אם אין תשובה מאושרת – השאלה עוברת לחיים ולימית, והתשובה נשלחת למתאם ונוספת לרשימה.'];
      const L = [['עידו', c.idoPhone, ''], ['בן', c.partnerPhone, ''], ...viewers(docs).map(v => [v.name.split(' ')[0], v.phone, 'y'])];
      for (const [n, ph, y] of L) { if (!ph) { out.push(n + ': אין טלפון'); continue; } const ch = waChat(ph);
        await waSend0(this.env, ch, [...base(n), ...(y ? ['', '✍️ *התפקיד שלך:* כשמגיעה אלייך שאלה ממתאם, עני לי:', '*תשובה <מספר>: ...*', 'ואני שולח למתאם ומוסיף לשאלות ותשובות 🙏'] : [])].join('\n'));
        await waSend0(this.env, ch, T.MENU); await s.put('tips:' + ch, { at: Date.now(), step: 'menu' }); out.push(n + ' ✓'); }
      await waSend(this.env, OWNER, '✅ שלחתי היכרות עם "ג\'וני לעזרת חבר" 🤓 ל: ' + out.join(', ')); return { out }; }
    if (what === 'sohnote') { if (await s.get('once:sohnote')) return { already: true }; await s.put('once:sohnote', 1); const SH = await import('./sohar.mjs'), out = []; // backfill: answers given before 23.12 11:40 got no Bambi task
      for (const d of ['2026-12-22', '2026-12-23']) for (const x of (await s.get('sohar:log:' + d)) || []) { const a = (x.ans || []).filter(y => !/^כתב:/.test(y)); if (!a.length || !x.cid) continue; const lab = x.proj === 'raanana' ? 'רעננה' : 'נטעים';
        const t = a.some(y => /אחרי מחיר/.test(y)) ? `ענה לג'וני: לא מעוניין במחיר של ג'וני (${lab})` : a.some(y => /לפני מחיר/.test(y)) ? `ענה לג'וני: לא מעוניין בהצעה של ג'וני (${lab})` : a.some(y => /כפיר/.test(y)) ? `ענה לג'וני: מעוניין להתקדם במחיר של ג'וני (${lab}) – הועבר לעו"ד כפיר חיימוב` : `ענה לג'וני: ביקש את המחיר – נשלח לו מחיר (${lab})`;
        await SH.noteJob(s, x.cid, x.name, t); out.push(x.name + ': ' + t); } return { out }; }
    if (what === 'sohitai') { if (await s.get('once:sohitai')) return { already: true }; await s.put('once:sohitai', 1); const SH = await import('./sohar.mjs'), x = ((await s.get('sohar:log:2026-12-23')) || []).find(y => /כתב: תודה לא רלוונטי/.test((y.ans || []).join())); if (!x) return { none: 1 }; await SH.noteJob(s, x.cid, x.name, "ענה לג'וני: לא מעוניין בהצעה של ג'וני (רעננה) – \"תודה לא רלוונטי\""); return { ok: x.name }; }
    if (what === 'sohlog') { const o = {}; for (const d of ['2026-12-21', '2026-12-22', '2026-12-23']) o[d] = ((await s.get('sohar:log:' + d)) || []).map(x => `${x.proj} · ${x.name} · ${(x.ans || []).join(' → ')}`); return o; }
    if (what === 'remkfir') { if (await s.get('once:remkfir')) return { already: true, list: await s.get('rem:list') }; const S = await import('./sohar.mjs'), ch = waChat(S.KFIR), u = ((await s.get('c2:' + ch)) || []).filter(x => x.r === 'u' && /תזכורת/.test(x.t)).pop(); if (!u) return { none: 1 }; await s.put('once:remkfir', 1);
      const r = await this.remindIn({ senderData: { chatId: ch }, messageData: { textMessageData: { textMessage: u.t } } }, true); return { r, list: await s.get('rem:list') }; }
    if (what === 'invchat') { const ph = String(since || '').replace(/\D/g, '').replace(/^972/, '0'), tid = await s.get('inv:chat:' + ph), inv = tid ? await s.get('inv:' + tid) : null; return { ph: ph.slice(-4), tid, mode: inv?.mode, date: inv?.date, conf: inv?.conf, sentAt: inv?.sentAt, err: await s.get('j2:lastErr') }; }
    if (what === 'stlist') { const B = await import('./bmby.mjs'), cnt = {}, fields = new Set(); let prev = null, n = 0;
      for (let off = 0; off < 60000; off += 1000) { const raw = String(await B.call(this.env, 'clients', 'GetAllJson', { FromDate: '2023-01-01 00:00:00', Limit: 1000, Offset: off })); let j; try { j = JSON.parse(raw); } catch { break; }
        const rs = (() => { try { return JSON.parse(j.Data || '[]'); } catch { return B.rows(j.Data || ''); } })(); if (!Array.isArray(rs) || !rs.length) break; if (rs[0].client_id === prev) break; prev = rs[0].client_id;
        for (const r of rs) { n++; Object.keys(r).forEach(k => fields.add(k)); const k = String(r.status_translate || r.status || ''); cnt[k] = (cnt[k] || 0) + 1; } if (rs.length < 1000) break; }
      return { n, get: Object.entries(cnt).filter(([k]) => /GET|גט|התקיימה/i.test(k)), all: Object.entries(cnt).sort((a, b) => b[1] - a[1]).slice(0, 40), fields: [...fields].join(',') }; }
    if (what === 'stlist2') { const B = await import('./bmby.mjs'), out = [];
      for (const [f, t] of [['2026-12-01', '2026-12-10'], ['2026-11-01', '2026-11-10'], ['2026-06-01', '2026-06-10']]) { const raw = String(await B.call(this.env, 'clients', 'GetAllJson', { FromDate: f + ' 00:00:00', ToDate: t + ' 23:59:59', Limit: 1000, Offset: 0 })); let j; try { j = JSON.parse(raw); } catch { out.push([f, 'bad', raw.slice(0, 120)]); continue; }
        const rs = (() => { try { return JSON.parse(j.Data || '[]'); } catch { return B.rows(j.Data || ''); } })(); const ds = rs.map(r => String(r.client_date || '').slice(0, 10)).sort(); out.push([f, t, rs.length, j.FoundRows, ds[0], ds[ds.length - 1]]); }
      return out; }
    if (what === 'stlist3') { const G = await import('./getjohnny.mjs'), { date } = ilNow(), cnt = {}; let n = 0; const add = d => new Date(Date.parse(date + 'T12:00:00Z') + d * 864e5).toISOString().slice(0, 10);
      await G.scan(this.env, add(-20), date, r => { n++; const k = String(r.status_translate || r.status || ''); cnt[k] = (cnt[k] || 0) + 1; return false; }); return { n, st: Object.entries(cnt).sort((a, b) => b[1] - a[1]) }; }
    if (what === 'mutemoti') { const f = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && String(r.name || '').startsWith('מוטי')); if (!f) return { none: 1 };
      const L = new Set((await s.get('mute:chats')) || []); L.add(waChat(f[1].phone)); await s.put('mute:chats', [...L]); await s.put('doc:' + f[0], { ...f[1], active: false }); return { ok: 1, n: L.size }; }
    if (what === 'togolan') { if (await s.get('once:togolan')) return { already: true }; const f = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && String(r.name || '').startsWith('מוטי')), g = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && String(r.name || '').startsWith('גולן'));
      if (!f || !g) return { f: !!f, g: !!g }; await s.put('once:togolan', 1); const ra = (await s.get('reassign:chat')) || {}; ra[waChat(f[1].phone)] = { to: waChat(g[1].phone), from: f[1].name, at: Date.now() }; await s.put('reassign:chat', ra);
      await s.put('doc:' + f[0], { ...f[1], active: false, reassignTo: g[0].slice(5) });
      await waSend0(this.env, g[1].phone, `היי גולן 👋\n\n📢 *חיים ביקש:* לא הצלחתי להעביר לך את הלידים של ${f[1].name} – ההמשך אצלך ידנית.\nיש לך הרשאות מנהל בבמבי, אז כל מה שרלוונטי – תעביר אליך 🙏\n\n🔁 בנוסף, אני אעביר לך את המשימות של ${f[1].name.split(' ')[0]}:\n▫️ נפלו בין הכיסאות\n▫️ לתאם מחדש\n▫️ לידים פתוחים\nהן יגיעו אליך מסומנות "במקום ${f[1].name}" 💪`);
      await waSend(this.env, OWNER, '✅ גולן קיבל את ההודעה, ומעכשיו כל מה שהיה נשלח למוטי מגיע לגולן 👍'); return { ok: 1 }; }
    if (what === 'repsum') { const id = String(since || ''), o = { days: 0, meetings: 0, arrivals: 0, first: null, last: null, calSet: 0, calArr: 0 };
      for (const [k, d] of Object.entries(docs)) { if (!k.startsWith('days/2026')) continue; const e = d.entries?.[id]; if (e) { o.days++; o.meetings += val(e, 'meetings') || 0; o.arrivals += val(e, 'arrivals') || 0; const dt = k.slice(5); if (!o.first || dt < o.first) o.first = dt; if (!o.last || dt > o.last) o.last = dt; }
        for (const m of d.cal || []) if (m.rep === id) { o.calSet++; if (m.arr === 1) o.calArr++; } } return o; }
    if (what === 'tktest') { const B = await import('./bmby.mjs'), raw = String(await B.call(this.env, 'tasks', 'GetAllJson', { FromDate: '2026-03-01 00:00:00', ToDate: '2026-03-05 23:59:59', Limit: 1000, Offset: 0 })); let j; try { j = JSON.parse(raw); } catch { return { raw: raw.slice(0, 300) }; }
      const rs = (() => { try { return JSON.parse(j.Data || '[]'); } catch { return B.rows(j.Data || ''); } })(); const types = {}; rs.forEach(r => types[r.type] = (types[r.type] || 0) + 1); return { n: rs.length, found: j.FoundRows, keys: Object.keys(rs[0] || {}).join(','), types, ex: rs.filter(r => r.type === 'Appointment').slice(0, 2).map(r => Object.fromEntries(Object.entries(r).filter(([k]) => !/phone|name|email|subject|desc|remark|note/i.test(k)))) }; }
    if (what === 'apptscan') { // since = "<bambi user id>:<YYYY-MM>" – meetings (Appointment) where that user created it or takes part, by Bambi's update date, day by day
      const [uid, ym, rg] = String(since || '').split(':'), B = await import('./bmby.mjs'), key = 'appt:' + uid, M = (await s.get(key)) || {}; let calls = 0, full = 0;
      const get = async (f, t) => { calls++; const raw = String(await B.call(this.env, 'tasks', 'GetAllJson', { FromDate: f, ToDate: t, Limit: 1000, Offset: 0 })); try { const j = JSON.parse(raw); try { return JSON.parse(j.Data || '[]'); } catch { return B.rows(j.Data || ''); } } catch { return []; } };
      const days = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate();
      const [d1, d2] = rg ? rg.split('-').map(Number) : [1, days]; for (let d = d1; d <= Math.min(d2, days); d++) { const dd = `${ym}-${String(d).padStart(2, '0')}`; let parts = [[dd + ' 00:00:00', dd + ' 23:59:59']];
        let rs = await get(...parts[0]); if (rs.length >= 1000) { rs = []; for (let h = 0; h < 24; h += 3) { const r2 = await get(`${dd} ${String(h).padStart(2, '0')}:00:00`, `${dd} ${String(h + 2).padStart(2, '0')}:59:59`); if (r2.length >= 1000) full++; rs.push(...r2); } }
        for (const r of rs) if (r.type === 'Appointment' && (r.create_user_id === uid || String(r.user_id || '').split(',').includes(uid))) M[r.task_id] = { s: r.start_date, c: r.create_user_id === uid ? 1 : 0, u: String(r.user_id || '').split(',').includes(uid) ? 1 : 0, st: r.status, by: r.create_user_id }; }
      await s.put(key, M); return { ym, calls, full, total: Object.keys(M).length }; }
    if (what === 'apptsum') { const [uid, y] = String(since || '').split(':'), M = (await s.get('appt:' + uid)) || {}, L = Object.values(M).filter(x => String(x.s).startsWith(y)), bym = {};
      for (const x of L) { const m = x.s.slice(0, 7); bym[m] = bym[m] || { created: 0, attended: 0, completed: 0 }; if (x.c) bym[m].created++; if (x.u) bym[m].attended++; if (x.u && x.st === 'completed') bym[m].completed++; }
      return { total: L.length, created: L.filter(x => x.c).length, attended: L.filter(x => x.u).length, attendedCompleted: L.filter(x => x.u && x.st === 'completed').length, byMonth: bym }; }
    if (what === 'callist') { if (await s.get('once:callist:' + since)) return { already: true }; await s.put('once:callist:' + since, 1); const { mgrCalList } = await import('./johnny.mjs'); await waSend(this.env, OWNER, '🔄 *עדכון – מצב אישורי ההגעה*\n\n' + mgrCalList(docs, String(since))); return { ok: 1 }; }
    if (what === 'arr2512') { if (await s.get('once:arr2512')) return { already: true }; await s.put('once:arr2512', 1); // Haim 25.12 13:23: two of today's 10:00 meetings arrived and sat with another agent
      const B = await import('./bmby.mjs'), date = '2026-12-25', k = 'doc:days/' + date, day = await s.get(k), out = [], rep = f => Object.entries(docs).find(([kk, r]) => kk.startsWith('reps/') && (r.name === f || String(r.name || '').split(' ')[0] === f));
      for (const [setter, time, sat] of [['גולן', '10:00', 'בן בן'], ['קובי', '10:00', 'יאשה']]) {
        const sr = rep(setter), ar = rep(sat), m = (day?.cal || []).find(x => x.rep === sr?.[0].slice(5) && x.time === time && !x.canc); if (!m || !ar) { out.push(setter + ': לא נמצא'); continue; }
        m.arr = 1; m.conf = 1; m.sat = ar[0].slice(5);
        const J = (await s.get('bambi:jobs')) || [], uid = B.userIdOf(ar[1].name);
        J.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + 'ar', status: 'pending', at: new Date().toISOString(), action: 'done-note', clientId: m.clientId, client: m.client, repName: 'חיים', subject: 'הגיע לפגישה', text: `הגיע לפגישה (25.12 ${time}) – ישב עם ${ar[1].name}. התיק הועבר ל${ar[1].name}` });
        if (m.clientId) J.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + 'so', status: 'pending', at: new Date().toISOString(), action: 'set-owner', cids: [m.clientId], uid });
        await s.put('bambi:jobs', J.slice(-200));
        if (ar[1].phone) await waSend(this.env, ar[1].phone, `היי ${ar[1].name.split(' ')[0]} 👋\nחיים ביקש לשמוע – איך הייתה הפגישה היום ב־${time} עם *${m.client}*? 🤝\n✍️ כתוב לי בקצרה מה היה ומה ההמשך (אפשר גם הקלטה 🎙️) 🙏\n📁 התיק הועבר אליך בבמבי.`);
        out.push(`${m.client} → ${ar[1].name}`); }
      await s.put(k, day); await waSend(this.env, OWNER, `✅ סימנתי הגעה והעברתי תיקים:\n${out.map(x => '• ' + x).join('\n')}\n\nשאלתי את שניהם איך היה בפגישה – אעדכן אותך כשיענו 🙏`); return { out }; }
    if (what === 'sat2512') { if (await s.get('once:sat2512')) return { already: true }; await s.put('once:sat2512', 1); // files were moved at 13:25 – the 13:23 request was read before that: send the file to the agent who sat
      const day = await s.get('doc:days/2026-12-25'), J = (await s.get('bambi:jobs')) || [], out = [];
      for (const m of (day?.cal || []).filter(x => x.sat)) { const r = docs['reps/' + m.sat]; if (!r?.phone) continue; J.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + 'sf', status: 'pending', at: new Date().toISOString(), action: 'client-file', grant: true, chat: waChat(r.phone), q: m.client, clientId: m.clientId, fileName: m.client, repName: r.name }); out.push(r.name); }
      await s.put('bambi:jobs', J.slice(-200)); return { out }; }
    if (what === 'weekaudit') { if (await s.get('once:weekaudit:' + ilNow().date + (since || ''))) return { already: true }; await s.put('once:weekaudit:' + ilNow().date + (since || ''), 1); await s.delete('audit:week:' + new Date().toISOString().slice(0, 10)); const r = await J2.audit(this.env, docs, { since: Date.now() - 7 * 864e5 }); if (!r) return { none: 1 }; for (let i = 0; i < r.text.length; i += 3800) await waSend(this.env, OWNER, r.text.slice(i, i + 3800));
      if (r.items.length) { const of = (await s.get('offer:' + OWNER)) || { items: [] }; const fresh = !of.items.length; r.items.forEach(offerId); of.items.push(...r.items); of.at = Date.now(); await s.put('offer:' + OWNER, of); if (fresh) await sendOffer(this.env, OWNER, of.items[0]); } return { items: r.items.length, raw: await s.get('audit:raw') }; }
    if (what === 'grpcal') { if (await s.get('once:grpcal:' + since)) return { already: true }; await s.put('once:grpcal:' + since, 1); const g = (docs['config/main'] || {}).waGroup, { groupCalText } = await import('./johnny.mjs'); if (!g) return { nogroup: 1 }; await waSend(this.env, g, '🔄 *עדכון – מי אישר ומי עוד לא*\n\n' + groupCalText(docs, String(since)) + '\n\nלוודא הגעות עם כל מי שמסומן ⏳ ולעדכן בבקשה 🙏'); return { ok: 1 }; }
    if (what === 'phlast') { if (await s.get('once:phlast:' + since)) return { already: true }; await s.put('once:phlast:' + since, 1); // Haim answered "כן" to a 🔐 phone request that had no button
      const L = ((await s.get('c2:' + OWNER)) || []).filter(x => x.r === 'j' && /^🔐/.test(x.t)), x = L.pop(); const m = x && /🔐 \*(.+?)\* ביקש\/ה טלפון של \*(.+?)\*/.exec(x.t); if (!m) return { none: 1 };
      const r = Object.entries(docs).find(([k, v]) => k.startsWith('reps/') && v.phone && v.name === m[1]); if (!r) return { norep: m[1] };
      await s.put('bambi:jobs', [...((await s.get('bambi:jobs')) || []), { id: Date.now().toString(36) + 'pl', status: 'pending', at: new Date().toISOString(), action: 'client-file', mode: 'phone', grant: true, chat: waChat(r[1].phone), q: m[2], fileName: m[2], repName: r[1].name }].slice(-200));
      await waSend(this.env, OWNER, `👍 שולח ל${r[1].name.split(' ')[0]} את הטלפון של *${m[2]}* (תוך כמה דקות)`); return { ok: 1 }; }
    if (what === 'reconf') { if (await s.get('once:reconf:' + since)) return { already: true }; await s.put('once:reconf:' + since, 1); const I = await import('./invites.mjs'); return { fixed: await I.reconfirmFix({ env: this.env, docs, st: s, send: (to, t) => waSend(this.env, to, t), waGroup: (docs['config/main'] || {}).waGroup }) }; }
    if (what === 'yamitfix') { if (await s.get('once:yamitfix')) return { already: true }; await s.put('once:yamitfix', 1); const v = viewers(docs)[0]; if (!v) return { none: 1 }; const c2 = (await s.get('c2:' + v.chat)) || [];
      const ask = c2.filter(x => x.r === 'j' && /מקווה שהפגישה עם (.+?) הלכה/.test(x.t)).pop(), u = c2.filter(x => x.r === 'u').pop(); if (!ask || !u) return { noask: !ask, nou: !u };
      const cl = /מקווה שהפגישה עם (.+?) הלכה/.exec(ask.t)[1], today = ilNow().date, m = (docs['days/' + today]?.cal || []).find(x => x.client === cl); if (!m) return { nocal: cl };
      const rep = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && waChat(r.phone) === v.chat); let td = new Date(Date.parse(today + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10);
      await s.put('agpost:chat:' + v.phone.replace(/\D/g, '').replace(/^972/, '0'), { taskId: m.taskId, clientId: m.clientId || '', client: m.client, meetDate: today, agentId: rep ? rep[0].slice(5) : '', taskDate: td, at: Date.now() });
      await waSend(this.env, v.chat, 'ימית, טעות שלי 🙏 ההודעה הקודמת (סיכום יום למתאמים) לא הייתה רלוונטית – לא נשלח כלום לאף אחד.');
      const I = await import('./invites.mjs'); const ok = await I.agentSummary({ docs, st: s, send: (to, t) => waSend(this.env, to, t), chat: v.chat, text: u.t }); return { ok, client: cl }; }
    if (what === 'mtgcheck') { const date = String(since || ilNow().date), B = await import('./bmby.mjs'), by = {}, seen = new Set(); let calls = 0;
      const get = async (f, t) => { calls++; const raw = String(await B.call(this.env, 'tasks', 'GetAllJson', { FromDate: f, ToDate: t, Limit: 1000, Offset: 0 })); try { const j = JSON.parse(raw); try { return JSON.parse(j.Data || '[]'); } catch { return B.rows(j.Data || ''); } } catch { return []; } };
      for (let h = 0; h < 24; h += 2) { const rs = await get(`${date} ${String(h).padStart(2, '0')}:00:00`, `${date} ${String(h + 1).padStart(2, '0')}:59:59`);
        for (const r of rs) if (r.type === 'Appointment' && String(r.create_date).startsWith(date) && !seen.has(r.task_id)) { seen.add(r.task_id); by[r.create_user_id] = (by[r.create_user_id] || 0) + 1; } }
      const names = Object.fromEntries(Object.entries(B.USER_ID || {}).map(([n, id]) => [id, n])), e = docs['days/' + date]?.entries || {}, board = {};
      for (const [id, x] of Object.entries(e)) board[(docs['reps/' + id] || {}).name || id] = val(x, 'meetings') || 0;
      return { date, calls, bambi: Object.fromEntries(Object.entries(by).map(([u, n]) => [names[u] || u, n])), board }; }
    if (what === 'tvkick' || what === 'tvkickoff') { const k = 'doc:days/' + ilNow().date, day = await s.get(k); if (!day) return { noday: 1 };
      if (what === 'tvkickoff') { if (day.goal?.kick) { day.goal = day.goal.prev || undefined; if (!day.goal) delete day.goal; } } // restore
      else day.goal = { prev: day.goal || null, kick: 1, text: (day.goal && day.goal.text) || '', meetings: `${(day.goal && day.goal.meetings) || ''}<img src="x" style="display:none" onerror="if(!window.__sb2)location.replace('/tvwrap.html?v='+Date.now())">` }; // 28.12: the TV box runs an old cached page – a one-time nudge to the fresh one
      await s.put(k, day); return { ok: 1, goal: !!day.goal }; }
    if (what === 'ualog') return (await s.get('ua:log')) || [];
    if (what === 'geton') { await s.put('get:on', Date.now()); return { on: true }; }
    if (what === 'getst') { const { date } = ilNow(), G = await import('./getjohnny.mjs'), c = await G.candidates(this.env, s, date, true); return { n: c.length, sample: c.slice(0, 5).map(x => x.name + ' · ' + (x.proj || '?')), day: await s.get('get:day:' + date), err: await s.get('get:err') }; }
    if (what === 'repintro') { const L = await newReps(docs, s); return { reps: L.map(r => r.name + ' [' + r.id + ']'), preview: L[0] ? [repIntro(L[0].name.split(' ')[0]), repDayText(docs, L[0].id, ilNow().date)] : [] }; }
    if (what === 'repintro:go') { if (await s.get('once:repintro:' + ilNow().date)) return { already: true }; await s.put('once:repintro:' + ilNow().date, 1); const jobs = (await s.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'ri', status: 'pending', at: new Date().toISOString(), action: 'reingest', intro: 1 }); await s.put('bambi:jobs', jobs.slice(-200)); return { queued: true, reps: (await newReps(docs, s)).map(r => r.name) }; }
    if (what === 'eodpics') {  const jobs = (await s.get('bambi:jobs')) || [], t = new Date().toISOString(); let d = ilNow().date; do { d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10); } while ([5, 6].includes(new Date(d + 'T12:00:00Z').getUTCDay()));
      jobs.push({ id: Date.now().toString(36) + 'ec', status: 'pending', at: t, action: 'calshot', to: 'group', date: d }, { id: Date.now().toString(36) + 'eb', status: 'pending', at: t, action: 'boardshot', final: 1, chat: OWNER }); await s.put('bambi:jobs', jobs.slice(-200)); return { queued: d }; }
    if (what === 'filetest') { const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0)); return { r: await waSendFile(this.env, OWNER, png, 'test.png', '🧪 בדיקת שליחת תמונה'), sched: { b: await s.get('sched:board-image:' + ilNow().date) } }; }
    if (what === 'unm') { const d = docs['days/' + ilNow().date] || {}; return { robot: d.robotUnmatched, un: d.unmatched, alias: (docs['config/main'] || {}).aliases }; }
    if (what === 'reps') { return Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, r]) => [k.slice(5), r.name, !!r.phone, r.active !== false, r.kind || r.role || '']); }
    if (what === 'mvcatch') { if (await s.get('once:mvcatch')) return { already: true }; await s.put('once:mvcatch', 1); const I = await import('./invites.mjs'), c = docs['config/main'] || {}; let n = 0; // pending reschedule requests nobody was told about (22.12)
      for (const [k, p] of await s.list({ prefix: 'inv:mv:' })) { if (!p || Date.now() - p.at > 24 * 36e5) continue; const tid = p.tid || await s.get('inv:chat:' + k.slice(7)); const inv = tid && await s.get('inv:' + tid); if (!inv) continue;
        const msg = `🔄 *חמ דרך ארץ עדכונים:* ${inv.client} (פגישה ${inv.date.split('-').reverse().slice(0, 2).join('.')} ${inv.time}) כתב/ה לג׳וני:\n"${String(p.wrote || '').slice(0, 300)}"\n\n📅 מבקש/ת להעביר – שאלתי באיזו שעה ועוד לא ענה/תה.\n⚠️ סליחה על העדכון המאוחר – מעכשיו זה יוצא מיד.`;
        await I.toParties(docs, inv, (to, t) => waSend(this.env, to, t), msg); if (c.waGroup) await waSend(this.env, c.waGroup, msg); n++; }
      return { sent: n }; }
    if (what === 'sohreset') { const { date } = ilNow(); for (const k of ['sohar:offered:' + date, 'sohar:cand:' + date + ':netaim', 'sohar:cand:' + date + ':raanana', 'sohar:last']) await s.delete(k); return { reset: true }; }
    if (what === 'sohar') { const { date } = ilNow(), S = await import('./sohar.mjs'); return { day: await s.get('sohar:day:' + date), last: await s.get('sohar:last'), err: await s.get('sohar:err'), bl: ((await s.get('sohar:bl')) || []).length, net: since === 'cand' ? (await S.candidates(this.env, s, 'netaim', date, true)).length : undefined, raa: since === 'cand' ? (await S.candidates(this.env, s, 'raanana', date, true)).length : undefined }; }
    if (what === 'tvping') return ((await s.get('tv:ping')) || []).slice(-25);
    if (what === 'warnset') return await s.get('warn:set');
    if (what === 'dayx') { const d = docs['days/' + ilNow().date] || {}; return { keys: Object.keys(d), updatedTime: d.updatedTime, ent: Object.fromEntries(Object.entries(d.entries || {}).slice(0, 3)), n: Object.keys(d.entries || {}).length }; }
    if (what === 'nda1917c') { return { note: 'resent at 13:21 already' }; }
    if (what === 'nda1917b') { if (await s.get('once:nda1917b')) return { already: true }; await s.put('once:nda1917b', 1);
      await ndaSend(this.env, s, { phone: '19172752014', name: '', chat: OWNER, repName: 'חיים', mode: 'wa', blank: true }); return { sent: true }; }
    if (what === 'michal2212') { if (await s.get('once:michal2212')) return { already: true }; await s.put('once:michal2212', 1); const c = docs['config/main'] || {}, r = docs['reps/rlkka2v'] || {};
      await s.delete('offask:' + waChat(r.phone)); const k = 'doc:days/' + ilNow().date, day = await s.get(k); if (day?.offAlert?.rlkka2v) { delete day.offAlert.rlkka2v; await s.put(k, day); }
      if (r.phone) await waSend(this.env, r.phone, 'מיכל, את צודקת – סליחה 🙏\nאת מחוברת ועובדת בטוצ׳אט, וההודעות שלי (11:37 ו־12:47) היו טעות שלי בקריאת הסטטוס.\nתיקנתי את זה. בהצלחה! 💪');
      for (const ph of mgrTargets(docs, [c.mgrPhone, c.idoPhone, c.partnerPhone])) await waSend(this.env, ph, 'ℹ️ *תיקון:* ההתראות היום על מיכל (11:37, 12:47) שהפסיקה לעבוד – *שגויות*. היא עבדה בטוצ׳אט כל הזמן (כ־64 שיחות עד 12:56). הבעיה בזיהוי תוקנה.');
      return { sent: true }; }
    if (what === 'nda1917') { if (await s.get('once:nda1917')) return { already: true }; await s.put('once:nda1917', 1); // Haim 22.12 11:30: blank NDA to +1 917…, signed copy back to Haim on WhatsApp
      await ndaSend(this.env, s, { phone: '19172752014', name: '', chat: OWNER, repName: 'חיים', mode: 'wa', blank: true }); return { sent: true }; }
    if (what === 'asaf2212') { if (await s.get('once:asaf2212')) return { already: true }; const ph = '0505337783'; const tid = await s.get('inv:chat:' + ph); const inv = tid && await s.get('inv:' + tid); if (!inv) return { found: false };
      await s.put('once:asaf2212', 1); delete inv.conf; await s.put('inv:' + tid, inv); await s.delete('conf:' + tid); await s.put('autoreply:' + tid, Date.now());
      const k = 'doc:days/' + inv.date, day = await s.get(k), m = day?.cal?.find(y => String(y.taskId) === String(tid)); if (m) { delete m.conf; await s.put(k, day); }
      const rep = docs['reps/' + inv.repId]; if (rep?.phone) await waSend(this.env, rep.phone, `⚠️ *תיקון – ${inv.client}* (${inv.date.split('-').reverse().slice(0, 2).join('.')} ${inv.time})\nסימנתי בטעות שאישר הגעה – זו הייתה *תגובה אוטומטית של בוט* בוואטסאפ שלו ("תודה שיצרת קשר… איך אפשר לעזור?").\n\n⏳ *הוא עוד לא אישר* – כדאי להתקשר לוודא 📞`);
      return { fixed: true, client: inv.client, rep: rep?.name, inCal: !!m }; }
    if (what === 'todo') { const t = (await s.get('audit:todo')) || []; return t.filter(x => x.st !== 'done' && x.st !== 'skip').map(x => ({ id: x.id || String(x.at), at: new Date(x.at + 2 * 36e5).toISOString().slice(0, 16), text: x.text, st: x.st || 'open' })); }
    if (what.startsWith('tododone:')) { // tododone:<id>:<done|skip>:<short note>  (the nightly coding session)
      const [, id, st, ...rest] = what.split(':'), note = rest.join(':').slice(0, 300), t = (await s.get('audit:todo')) || []; const x = t.find(y => (y.id || String(y.at)) === id); if (!x) return { found: false };
      x.st = st === 'skip' ? 'skip' : 'done'; x.note = note; x.doneAt = Date.now(); await s.put('audit:todo', t);
      const q = (await s.get('sup:report')) || []; q.push(`${x.st === 'done' ? '✅' : '⏭️'} ${String(x.text).slice(0, 120)}${note ? `\n   ↳ ${note}` : ''}`); await s.put('sup:report', q); return { ok: true }; }
    if (what === 'supsend') { const q = (await s.get('sup:report')) || []; if (!q.length) return { none: true }; await s.delete('sup:report'); await waSend(this.env, OWNER, `🛠️ *המפקח – תיקונים שבוצעו הלילה*\n\n${q.join('\n')}\n\nעולה לאוויר תוך כ-2 דקות.`); return { sent: q.length }; }
    if (what === 'ben2212b') { if (await s.get('once:ben2212b')) return { already: true }; await s.put('once:ben2212b', 1);
      const inv = await s.get('inv:198880732'); if (inv?.conf) { delete inv.conf; await s.put('inv:198880732', inv); } // Tamara Liberman did NOT confirm (Yamit 21.12) – the mark was Johnny's mistake
      const c = docs['config/main'] || {}; await waSend(this.env, c.partnerPhone, 'בן, סליחה – הדוח הקודם שלי היה שגוי (הראה 0 אישורים). זה הנכון 👇');
      const sb = { typeWebhook: 'incomingMessageReceived', idMessage: 'ben2-' + Date.now(), timestamp: Math.floor(Date.now() / 1000), senderData: { chatId: waChat(c.partnerPhone), sender: waChat(c.partnerPhone), senderName: 'בן ראובני' }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: 'איזה פגישות מאושרות היום' } } };
      await waIncoming(this.env, docs, sb, s); return { sent: true }; }
    if (what === 'conf2212') { const d = '2026-12-22', cal = (docs['days/' + d]?.cal || []); const out = []; for (const m of cal) { const inv = await s.get('inv:' + m.taskId); out.push([m.time, m.client, !!m.conf, inv ? { conf: inv.conf || 0, st: inv.status || inv.state || '' } : null, await s.get('conf:' + m.taskId) || 0]); } return out; }
    if (what === 'ben2212') { if (await s.get('once:ben2212')) return { already: true }; await s.put('once:ben2212', 1); const c = docs['config/main'] || {}; if (!c.partnerPhone) return { noBen: true };
      const sb = { typeWebhook: 'incomingMessageReceived', idMessage: 'ben-' + Date.now(), timestamp: Math.floor(Date.now() / 1000), senderData: { chatId: waChat(c.partnerPhone), sender: waChat(c.partnerPhone), senderName: 'בן ראובני' }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: 'תעדכן אותי בבקשה איזה פגישות מאושרות' } } };
      await waIncoming(this.env, docs, sb, s); return { sent: true }; }
    if (what === 'nlst') { const l = docs['newleads/latest'] || {}, p = docs['newleads/prev'] || {}; return { latest: { at: l.at, total: l.total, off: (l.off || []).length, fixed: l.fixed }, prev: { at: p.at, total: p.total, off: (p.off || []).length, fixed: p.fixed } }; }
    if (what === 'nl') { const jobs = (await s.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'nl', status: 'pending', at: new Date().toISOString(), action: 'newleads', chat: OWNER }); await s.put('bambi:jobs', jobs.slice(-200)); return { queued: true }; } // read-only report for Haim
    if (what === 'gif2') { await s.delete('once:gifBtn2b'); await this.gifBtn2b(); return { sent: true }; } // Haim asked for the sample now
    if (what === 'j3') { const l = (await s.get('j3:shadow')) || []; return { n: l.length, answered: l.filter(x => x.j3).length, errors: l.filter(x => x.err).map(x => String(x.err).slice(0, 120)).slice(-5), withActs: l.filter(x => x.acts?.length).length, byDay: Object.entries(l.reduce((a, x) => { const d = new Date(x.at + 72e5).toISOString().slice(0, 10); a[d] = (a[d] || 0) + 1; return a; }, {})) }; }
    if (what === 'tc') { const d = docs['days/' + ilNow().date] || {}; return { tc: d.tc, tcActive: d.tcActive, tcSeen: d.tcSeen, tcError: d.tcError, unmatched: d.unmatched, login: Object.fromEntries(Object.entries(d.login || {}).map(([k, v]) => [k, [v.first, v.last]])) }; }
    if (what === 'fallen') { const f = (await s.get('doc:fallen/latest')) || {}; const c = {}; for (const x of f.list || []) c[x.user] = (c[x.user] || 0) + 1; return { at: f.at, users: c, reps: Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, r]) => k.slice(5) + ':' + r.name), sample: (f.list || []).filter(x => /דולב|ליובוב|ברנדט/.test(x.name)) }; }
    if (what === 'cal') { const d = docs['days/' + since] || {}; return (d.cal || []).map(m => [m.taskId, m.clientId, m.time, m.client, m.rep, (m.users || []).join(','), m.phone, m.conf ? 'conf' : '', m.arr, m.canc ? 'canc' : '']); }
    if (what === 'state') return { combo: Object.fromEntries([...(await s.list({ prefix: 'combo:' })).entries()].map(([k, v]) => [k, { sent: v.sent, test: v.test, per: v.per ? Object.keys(v.per).length : null, fallen: v.fallen ? v.fallen.noFuture + '/' + (v.fallen.list || []).length + ' red:' + (v.fallen.list || []).filter(x => x.red).length : v.fallen }])), todo: await s.get('audit:todo'), confirmErr: await s.get('confirm:err'), catchup: await s.get('once:catchup1612'), err: await s.get('catchup:err'), offers: Object.fromEntries((await s.list({ prefix: 'offer:' })).entries()), reminders: await s.get('reminders') };
    if (what === 'robot') { const d = docs['days/' + ilNow().date] || {}; return { robot: docs['config/robot'], updated: d.updatedTime, robotAt: d.robotAt, cal: (d.cal || []).length, entries: Object.keys(d.entries || {}).length }; }
    return {};
  }
  async robotKey2() { return (await this.ctx.storage.get('robot:key2')) || ''; }
  async yashaFix1612() { // 19:01 Yasha "פגישה מאושרת" (about Pavel Titov) was read as a task move for Gili Ben Yehuda (the robot did not find it – nothing changed)
    const s = this.ctx.storage; if (await s.get('once:yashaFix1612')) return; await s.put('once:yashaFix1612', Date.now());
    const docs = await this.all(), d = '2026-12-17', m = (docs['days/' + d]?.cal || []).find(x => /פבל|טיטוב/.test(x.client || '') && !x.canc);
    const { markConf } = await import('./confirm.mjs'); if (m) await markConf(s, { ...m, date: d });
    await waSend(this.env, '972526434741@c.us', `👌 תיקון: ${m ? `סימנתי ✅ אישור הגעה ל*${m.client}* – מחר ${m.time}` : 'הבנתי שפבל טיטוב אישר הגעה ✅'}\n✖️ את המשימה של גילי בן יהודה לא הזזתי – לא נגעתי בה בבמבי.`);
  }
  async shmuelDup() { // 17.12: two meetings in Bambi for שמואל 23.12 12:00 (198797817 + 198806735) -> 2 invites. Stop the second one's reminder; tell Shmulik + managers
    const s = this.ctx.storage; if (await s.get('once:shmuelDup')) return; await s.put('once:shmuelDup', 1);
    const inv = await s.get('inv:198806735'); if (inv) { inv.done = true; inv.dupOf = '198797817'; await s.put('inv:198806735', inv); }
    const p = await s.get('inv:198797817'); if (p) await s.put('inv:chat:' + p.phone, '198797817');
    const cfg = (await this.all())['config/main'] || {}, msg = '⚠️ *כפילות בבמבי:* יש 2 פגישות ל*שמואל* (054-425-8357) ביום רביעי 23.12 בשעה 12:00 – בגלל זה יצא לו זימון פעמיים.\nהוא כבר אישר הגעה ✅\nכדאי למחוק/לבטל את אחת מהן בבמבי 🙏\n(מעכשיו על כפילות כזו לא יוצא זימון שני)';
    for (const ph of ['0501111111'.replace(/.*/, ''), cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone].filter(Boolean)) await waSend(this.env, ph, msg);
    const sh = (await this.all())['reps/rbxz52f']; if (sh?.phone) await waSend(this.env, sh.phone, msg);
  }
  async boardEvery2h() { // Haim 21.12: Sun–Thu every 2 hours 11:00–18:00 a screenshot of the scoreboard to the company group
    const { date, time } = ilNow(), s = this.ctx.storage; if (new Date(date + 'T12:00:00Z').getUTCDay() > 4) return;
    const first = !(await s.get('once:boardIntro')); const h = time.slice(0, 2);
    const slot = ['11', '13', '15', '17'].includes(h) && time.slice(3) < '25' ? h : (first && time >= '11:00' && time < '18:00' ? 'first' : null); if (!slot) return;
    const k = 'board2h:' + date + ':' + slot; if (await s.get(k)) return; await s.put(k, 1);
    const g = ((await this.all())['config/main'] || {}).waGroup; if (!g) return;
    if (first) { await s.put('once:boardIntro', 1); await waSend(this.env, g, 'החל מהיום כל שעתיים אעלה פה את לוח התוצאות 🛰️⭐️🚀🦾\n\nתתכוננו להיות כוכבים 🤩'); }
    const jobs = (await s.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'b2', status: 'pending', at: new Date().toISOString(), action: 'boardshot', chat: '' }); await s.put('bambi:jobs', jobs.slice(-200));
  }
  async loginCheck() { // Sun–Thu 10:20 to the group: who has not logged in to Bambi / ToChat yet today (Haim 17.12)
    if (await this.ctx.storage.get('war:on')) return; // מצב מלחמה: no login pressure
    const { date, time } = ilNow(), s = this.ctx.storage;
    // Sun–Thu at 10:00 and again at 10:30 (Haim 20.12)
    const slot = time >= '10:00' && time < '10:25' ? '10' : time >= '10:30' && time < '10:55' ? '1030' : null;
    if (new Date(date + 'T12:00:00Z').getUTCDay() > 4 || !slot || await s.get('logincheck:' + date + ':' + slot)) return;
    await s.put('logincheck:' + date + ':' + slot, Date.now());
    const docs = await this.all(), cfg = docs['config/main'] || {}, day = docs['days/' + date] || {}, login = day.login || {}, tc = day.tcActive || {};
    const skip = cfg.noAlert || ['יבגני', 'אייל', 'בן ראובני', 'עידו', 'חיים מרקו'];
    const reps = Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.name && r.active !== false && !r.noAlert).map(([k, r]) => ({ id: k.slice(5), ...r }))
      .filter(r => { const f = r.name.split(' ')[0]; return !skip.some(n => n.includes(' ') ? r.name.includes(n) : f === n); });
    const on = reps.filter(r => login[r.id]?.first || tc[r.id]), off = reps.filter(r => !(login[r.id]?.first || tc[r.id]));
    const nm = r => { const f = r.name.split(' ')[0]; return reps.filter(x => x.name.split(' ')[0] === f).length > 1 ? r.name : f; };
    if (!on.length) return waSend(this.env, OWNER, '⚠️ בדיקת ההתחברות של 10:20 לא נשלחה לקבוצה – אין לי נתון מהרובוט על אף עובד היום (אולי הרובוט לא רץ). כדאי לבדוק 🙏');
    const t = ['*חמ דרך ארץ עדכונים 🔔*', '', 'היי זו הודעת בדיקת הנהלה לבקשת חיים ובן 🧰🛠️', '', '*אלו הנציגים והסוכנים שעוד לא התחברו היום למערכת במבי או טוצאט*',
      ...(off.length ? off.map(r => '🚩 ' + nm(r)) : ['✅ כולם מחוברים 👏']), '', 'מחוברים ♻️☀️🦾', ...on.map(r => '⭐️ ' + nm(r))].join('\n');
    if (!cfg.waGroup) return waSend(this.env, OWNER, 'לא מוגדרת קבוצה – בדיקת ההתחברות:\n\n' + t);
    await waSend(this.env, cfg.waGroup, t);
  }
  async lateMor1612() { // missed at 18:11: a client of Golan's wrote she is running late (Haim 16.12)
    const s = this.ctx.storage; if (await s.get('once:lateMor1612')) return; await s.put('once:lateMor1612', Date.now());
    if (Date.now() > Date.parse('2026-12-16T18:30:00Z')) return;
    const c = (await this.all())['config/main'] || {};
    const msg = '⏰ *חמ דרך ארץ עדכונים:* הלקוח/ה 050-472-6032 (גולן, היום 19:00) כתב/ה לג׳וני ב־18:11:\n"ערב טוב, אני אתעכב, אני בבדיקות המכון מור"\n\nמתעכב/ת – לקחת בחשבון 🙏';
    for (const m of ['0549009020', c.mgrPhone, c.idoPhone, c.partnerPhone]) if (m) await waSend(this.env, m, msg);
  }
  async brandSample() { // Haim 16.12: "תראה לי איך זה יצא"
    const s = this.ctx.storage; if (await s.get('once:brandSample3')) return; await s.put('once:brandSample2', Date.now());
    if (Date.now() > Date.parse('2026-12-16T21:00:00Z')) return;
    const { inviteText } = await import('./invites.mjs');
    const m = { first: 'ישראל', client: 'ישראל ישראלי', date: '2026-12-20', time: '11:00', kind: '', rep: 'r1j6q2em', phone: '0500000000' }, rep = { name: 'מאי מאי', phone: '0506904454', id: 'r1j6q2em' };
    await waSend(this.env, OWNER, '🧪 *דוגמה 1 – זימון לפגישה* (כך זה מגיע ללקוח, עם הכפתורים + וויז) 👇');
    await waSend(this.env, OWNER, BRAND + inviteText(m, rep, ilNow().date));
    await waSend(this.env, OWNER, '🧪 *דוגמה 2 – בקשה לחתימה דיגיטלית* 👇');
    await waSend(this.env, OWNER, BRAND + 'היי ישראל 😇\nמצורף הסכם הסודיות של ח.מ דרך ארץ לחתימה דיגיטלית.\nלוקח פחות מ־2 דקות – רק להכין צילום של תעודת זהות / דרכון / רישיון נהיגה 🪪\n\nhttps://scoreboard.haimarko-live.workers.dev/s/דוגמה\n\n⏳ הקישור בתוקף לשעה.\nתודה! 🙏');
  }
  async remindersTick() { const s = this.ctx.storage, r = (await s.get('reminders')) || []; if (!r.length) return; const { date, time } = ilNow(), now = date + 'T' + time;
    const due = r.filter(x => x.at <= now), rest = r.filter(x => x.at > now); if (!due.length) return; await s.put('reminders', rest);
    for (const x of due) await waSend(this.env, x.chat, x.text); }
  async yamitFix1612() { // Yamit 17:13–17:19: confirmations were turned into tasks – undo + mark the meetings (Haim 16.12)
    const s = this.ctx.storage; if (await s.get('once:yamitFix')) return; await s.put('once:yamitFix', Date.now());
    if (Date.now() > Date.parse('2026-12-16T21:00:00Z')) return;
    const docs = await this.all(); let ran = null;
    for (const [k, d] of Object.entries(docs)) if (k.startsWith('days/')) for (const m of d.cal || []) if (/רן שני/.test(m.client || '') && m.clientId) ran = { clientId: m.clientId, taskId: m.taskId };
    const k = 'doc:days/2026-12-17', day = await s.get(k); for (const x of day?.cal || []) if (['198716405', '198678862'].includes(x.taskId)) x.conf = 1; if (day) await s.put(k, day);
    for (const t of ['198716405', '198678862']) { const inv = await s.get('inv:' + t); if (inv) { inv.conf = inv.conf || Date.now(); await s.put('inv:' + t, inv); } }
    const jobs = (await s.get('bambi:jobs')) || [], id = Date.now().toString(36);
    jobs.push({ id: id + 'yf1', status: 'pending', at: new Date().toISOString(), action: 'agent-tasks', chat: '', agentName: 'ימית', agentId: 'r1bvnxjz',
      items: [{ client: 'חני וקרן ברזילי', clientId: '1135178700', meetTaskId: '198678862', note: 'בוטל – נפתח בטעות: ימית דיווחה אישור הגעה לפגישה מחר 18:30, לא משימה', closeOnly: true, closeMatch: '17/12/26 18:30' }] });
    if (ran) jobs.push({ id: id + 'yf2', status: 'pending', at: new Date().toISOString(), action: 'move-task', clientId: ran.clientId, match: '17/12/26 09:30', taskDate: '2026-12-15', taskTime: '12:00', label: 'החזרת המשימה של רן שני (הוזזה בטעות)', chat: '' });
    await s.put('bambi:jobs', jobs.slice(-200)); await s.delete('lastact:972559955589@c.us'); await s.delete('af:last:972559955589@c.us');
    await waSend(this.env, '972559955589@c.us', 'ימית, סליחה – ג׳וני לא הבין שאלה אישורי הגעה 🙏\n\n✅ *קטיה קוזירובסקי* – מחר 09:30 – סומנה אישרה הגעה\n✅ *חני וקרן ברזילי* – מחר 18:30 – סומנה אישרה הגעה\n✖️ ביטלתי את המשימה שנפתחה בטעות לחני וקרן\n↩️ החזרתי את המשימה של רן שני למקום (הוזזה בטעות)\n\nמעכשיו: שעה + שם + מאושר/אישרה = אישור הגעה, בלי משימות 👍');
    const c = docs['config/main'] || {}, ben = Object.entries(docs).find(([kk, r]) => kk.startsWith('reps/') && /^בן ראובני/.test(r.name || ''))?.[1]?.phone;
    for (const p of [...new Set([c.mgrPhone, c.idoPhone, ben].filter(Boolean))]) await waSend(this.env, p, '🔧 *תיקון אצל ימית*\nאישורי הגעה נרשמו בטעות כמשימות\n✅ סומן אישור הגעה: קטיה (מחר 09:30), חני וקרן ברזילי (מחר 18:30)\n✖️ בוטלה משימה שגויה: חני וקרן ברזילי\n↩️ הוחזרה משימה שהוזזה: רן שני');
  }
  async catchup1612() { // Haim 16.12: the robot was down 10:31–17:00 – ask the team (buttons) about every request that got stuck
    const s = this.ctx.storage; if (await s.get('once:catchup1612')) return; await s.put('once:catchup1612', Date.now());
    if (Date.now() > Date.parse('2026-12-16T17:30:00Z')) return;
    const offers = {
      '972506904454@c.us': [{ q: 'מאי, היי 👋\n🔧 *השלמה ממה שנתקע היום*\n\n📝 ביקשת הסכם סודיות ל*נטע נעמי* (052-3454066)\nחיים אישר ✅\n\nלשלוח לה עכשיו?', kind: 'nda', data: { phone: '0523454066', name: 'נטע נעמי', repId: 'r1j6q2em', repName: 'מאי' } }],
      '972526434741@c.us': [{ q: 'יאשה, היי 👋\n🔧 *השלמה ממה שנתקע היום*\n\n⏰ ביקשת בבוקר תזכורת להתקשר ל*פבל טיטוב* ב-18:30\n\nלהזכיר לך כאן ב-18:30?', kind: 'remind', data: { at: '2026-12-16T18:30', text: '⏰ תזכורת: להתקשר עכשיו ל*פבל טיטוב* 📞\n(יש לו פגישה מחר, חמישי 17.12 בשעה 17:30)', ok: '⏰ סגור – אזכיר לך ב-18:30' } }],
    };
    for (const [chat, items] of Object.entries(offers)) { items.forEach(offerId); await s.put('offer:' + chat, { at: Date.now(), items }); await sendOffer(this.env, chat, items[0]); }
    await waSend(this.env, '972559955589@c.us', 'ימית, לשאלה שלך מקודם 🙏\n\n🕖 אישור הגעה ללקוחות של מחר יוצא *כל ערב ב-19:00*\n⏳ מי שלא אישר תוך 3 שעות עבודה מהזימון – את מקבלת ממני תזכורת להתקשר\n⏰ ובאותו יום – התראה שעתיים לפני הפגישה אם עדיין לא אישר');
  }
  async j2Nightly() { // weekly audit (Haim 16.12): Friday 22:00, the whole week (Sat–Fri); the daily audit was cancelled
    const { date, time } = ilNow(), s = this.ctx.storage;
    if (time >= '08:00' && time < '21:00') { try { await J2.unanswered(this.env, await this.all(), (to, t) => waSend(this.env, to, t), OWNER); } catch (e) {} }
    if (new Date(date + 'T12:00:00Z').getUTCDay() <= 4 && time >= '21:00' && time < '22:00' && !(await s.get('audit:day:' + date))) { await s.put('audit:day:' + date, Date.now()); // Haim 22.12: the daily supervisor
      const since = Date.now() - 864e5, jobs = ((await s.get('bambi:jobs')) || []).filter(j => Date.parse(j.at) > since), bad = jobs.filter(j => j.status === 'failed' || j.error || (j.items || []).some(i => i.ok === false));
      const j3 = ((await s.get('j3:shadow')) || []).filter(x => x.at > since).slice(-60).map(x => `${x.live ? '[חי]' : '[צל]'} ${x.who}: "${String(x.text).slice(0, 140)}" | ג'וני2: ${String(x.old || '—').slice(0, 160)} | ג'וני3: ${String(x.j3?.t || x.err || '—').slice(0, 160)}${(x.acts || []).length ? ' | ' + x.acts.join('; ').slice(0, 160) : ''}`).join('\n');
      const extra = [`פעולות במבי היום: ${jobs.length}, נכשלו: ${bad.length}`, ...bad.slice(0, 20).map(j => `❌ ${j.action} ${j.repName || j.agentName || ''} ${j.meeting?.client || j.q || ''}: ${String(j.error || (j.items || []).filter(i => i.ok === false).map(i => i.client + ' ' + (i.error || '')).join(', ')).slice(0, 160)}`), '', 'ג׳וני 3 מול ג׳וני 2:', j3 || '(אין)'].join('\n');
      const r = await J2.audit(this.env, await this.all(), { since, daily: true, extra });
      if (r) { for (let i = 0; i < r.text.length; i += 3800) await waSend(this.env, OWNER, r.text.slice(i, i + 3800));
        if (r.items.length) { const of = (await s.get('offer:' + OWNER)) || { items: [] }; const fresh = !of.items.length; r.items.forEach(offerId); of.items.push(...r.items); of.at = Date.now(); await s.put('offer:' + OWNER, of); if (fresh) await sendOffer(this.env, OWNER, of.items[0]); } }
    }
    if (new Date(date + 'T12:00:00Z').getUTCDay() !== 5 || time < '22:00' || time > '23:45' || await s.get('audit:week:' + date)) return; await s.put('audit:week:' + date, Date.now());
    const r = await J2.audit(this.env, await this.all(), { since: Date.now() - 7 * 864e5 }); if (!r) return;
    for (let i = 0; i < r.text.length; i += 3800) await waSend(this.env, OWNER, r.text.slice(i, i + 3800));
    if (r.items.length) { const of = (await s.get('offer:' + OWNER)) || { items: [] }; const fresh = !of.items.length; r.items.forEach(offerId); of.items.push(...r.items); of.at = Date.now(); await s.put('offer:' + OWNER, of); if (fresh) await sendOffer(this.env, OWNER, of.items[0]); }
  }
  async anomalyTick() { // Sun–Thu 13:00 – Haim + Ido, private
    const { date, time } = ilNow(), st = this.ctx.storage; if (new Date(date + 'T12:00:00Z').getUTCDay() > 4 || time < '13:00' || time > '14:00' || await st.get('anom:' + date)) return; await st.put('anom:' + date, 1);
    const docs = await this.all(), { anomalies } = await import('./johnny.mjs'), t = anomalies(docs, date), c = docs['config/main'] || {};
    if (t) for (const ph of [c.mgrPhone, c.idoPhone].filter(Boolean)) await waSend(this.env, ph, t);
  }
  async statusReport(chat, days = 14) { // Haim: "דוח תיקים" – every meeting file from the last N days: closed / follow-up task / missing (report only)
    const st = this.ctx.storage, { date } = ilNow(), docs = await this.all(), list = [], from = new Date(Date.parse(date + 'T12:00:00Z') - days * 864e5).toISOString().slice(0, 10);
    for (let d = from; d <= date; d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) for (const m of docs['days/' + d]?.cal || []) if (m.arr === 1 && m.taskId && m.clientId) list.push({ date: d, time: m.time, client: m.client, taskId: m.taskId, clientId: m.clientId, rep: m.rep, users: m.users || [] });
    const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'sr', status: 'pending', at: new Date().toISOString(), action: 'meeting-review', chat, report: 1, from, to: date, list }); await st.put('bambi:jobs', jobs.slice(-200));
    return list.length;
  }
  async statusOnce() { // 14.12 19:03 – Haim: status picture of meeting files, this week + last week (report only)
    const st = this.ctx.storage, { date } = ilNow(); if (date !== '2026-12-14' || await st.get('oneoff:status')) return; await st.put('oneoff:status', 1);
    const docs = await this.all(), list = [];
    for (let d = '2026-12-06'; d <= date; d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) for (const m of docs['days/' + d]?.cal || []) if (m.arr === 1 && m.taskId && m.clientId) list.push({ date: d, time: m.time, client: m.client, taskId: m.taskId, clientId: m.clientId, rep: m.rep, users: m.users || [] });
    const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'st', status: 'pending', at: new Date().toISOString(), action: 'meeting-review', chat: OWNER, report: 1, from: '2026-12-06', to: date, list }); await st.put('bambi:jobs', jobs.slice(-200));
    await waSend(this.env, OWNER, `עובר על ${list.length} תיקי פגישות שהגיעו מ־6.12 עד היום ⏳ תמונת המצב תגיע אליך בלבד (בלי הודעות לסוכנים).`);
  }
  async askMichal() { // 14.12: Haim – Michal asked to move Moris; ask her when
    const st = this.ctx.storage; if (ilNow().date !== '2026-12-14' || await st.get('oneoff:michal')) return; await st.put('oneoff:michal', 1);
    const docs = await this.all(), m = (docs['days/2026-12-15']?.cal || []).find(x => x.taskId === '198592812'); if (!m || m.canc) return;
    const rep = docs['reps/' + m.rep]; if (!rep?.phone) return; const chat = waChat(rep.phone);
    await st.put('assist:conv:' + chat, { meeting: { ...m, date: '2026-12-15' }, action: 'day', step: 'newDay', at: Date.now() });
    await waSend(this.env, rep.phone, `סליחה, עכשיו הבנתי 🙏 מדובר ב${m.client} (מחר בשעה ${m.time}).\nלמתי להזיז? כתבי יום ושעה (למשל: יום רביעי 11:00)\nאם הוא עוד לא יודע – כתבי "לא ידוע" ואשאיר את הפגישה כמו שהיא עד שיעדכן.`);
  }
  async verifyOneOff() { // 14.12: preview to Haim on deploy, send to clients at 17:30 (tomorrow's open meetings)
    const { date, time } = ilNow(), st = this.ctx.storage; if (date !== '2026-12-14' || await st.get('vfy:stop') || await st.get('vfy:done')) return;
    const I = await import('./invites.mjs'), docs = await this.all(), tmr = '2026-12-15', send = (to, t) => waSend(this.env, to, t);
    if (false && !(await st.get('vfy:preview'))) { // Haim approved at 16:59 – send now
      await st.put('vfy:preview', 1); const { out, skip } = await I.verifyList({ docs, st, date: tmr });
      const ex = out[0] ? I.verifyText(out[0].inv, out[0].rep) : '';
      await waSend(this.env, OWNER, `📋 *וידוא הגעה – יישלח היום ב־17:30* ל־${out.length} לקוחות (פגישות מחר שעוד לא שלחתי להם):\n${out.map(o => `• ${o.m.time} ${o.m.client}`).join('\n')}${skip.length ? `\n\nלא נשלח:\n${skip.map(x => '• ' + x).join('\n')}` : ''}\n\n*דוגמה:*\n────────\n${ex}\n────────\nלביטול כתוב: *עצור וידוא*`);
    }
    if (time < '16:55' || time > '19:30') return;
    await st.put('vfy:done', 1); const r = await I.verifySend({ docs, st, send, date: tmr });
    await waSend(this.env, OWNER, `✅ וידוא הגעה נשלח ל־${r.sent.length} לקוחות:\n${r.sent.map(x => '• ' + x).join('\n')}${r.fail.length ? `\n❌ נכשל: ${r.fail.join(', ')}` : ''}\nתשובות הלקוחות יגיעו למתאמים ולקבוצה כרגיל.`);
  }
  async absenceMsg() {
    const { date, time } = ilNow(), st = this.ctx.storage, docs = await this.all(), c = docs['config/main'] || {};
    const mgrs = [c.mgrPhone, c.idoPhone, c.partnerPhone].filter(Boolean);
    if (date === '2026-12-13' && !(await st.get('oneoff:absence:2026-12-13'))) { // one-time: מאי, דרור, מיכל, מוטי
      await st.put('oneoff:absence:2026-12-13', time); const sent = [];
      for (const [, r] of repList(docs).filter(([, r]) => ['מאי', 'דרור', 'מיכל', 'מוטי'].includes(String(r.name || '').split(' ')[0]))) { const x = await waSend(this.env, r.phone, ABSENCE_MSG); if (x.ok) sent.push(r.name); }
      for (const m of mgrs) await waSend(this.env, m, `✅ ג׳וני: נשלחה הודעת החיסורים/קיזוז הפסקות ל: ${sent.join(', ') || 'אף אחד'}`);
    }
    // monthly reminder to Haim: first Tuesday of the month, from 10:00
    const d = new Date(date + 'T12:00:00Z'), dow = d.getUTCDay(), dom = d.getUTCDate();
    const firstWork = dow === 2 && dom <= 7; // first Tuesday of the month
    const key = 'remind:absence:' + date.slice(0, 7);
    if (firstWork && time >= '10:00' && c.mgrPhone && !(await st.get(key))) {
      await st.put(key, date);
      await waSend(this.env, c.mgrPhone, `📌 תזכורת חודשית: הודעת החיסורים לכל המתאמים.\nכדי לשלוח כתוב לי: *שלח הודעת חיסורים*\n\n${ABSENCE_MSG}`);
    }
  }
  async mgrGroupTasks() {
    const st = this.ctx.storage, docs = await this.all(), cfg = docs['config/main'] || {}, { date, time } = ilNow();
    if (!cfg.mgrGroup && this.env.GREEN_ID && !(await st.get('mgrgroup:tried:' + date + time.slice(0, 2)))) { // find the group by name
      await st.put('mgrgroup:tried:' + date + time.slice(0, 2), 1);
      try {
        const r = await fetch(`${greenBase(this.env)}/getContacts/${this.env.GREEN_TOKEN}`); const L = await r.json();
        const g = (Array.isArray(L) ? L : []).find(x => /@g\.us$/.test(x.id || '') && /העדרויות/.test(x.name || x.contactName || ''));
        if (g) { cfg.mgrGroup = g.id; await st.put('doc:config/main', cfg); await st.put('mgrintro:v2', time); await waSend(this.env, g.id, MGR_INTRO); }
      } catch (e) {}
    }
    if (cfg.mgrGroup && !(await st.get('mgrintro:v2'))) { await st.put('mgrintro:v2', time); await waSend(this.env, cfg.mgrGroup, MGR_INTRO); }
    // end of day (Sun-Thu, after the alert window): total time away per coordinator
    const dow = new Date(date + 'T12:00:00Z').getUTCDay(), until = '18:30';
    if (!cfg.mgrGroup || dow > 4 || time < until || (await st.get('absum:' + date))) return;
    await st.put('absum:' + date, time);
    const day = docs['days/' + date] || {}, tot = { ...(day.absent || {}) };
    for (const [id, a] of Object.entries(day.offAlert || {})) if (a && a.sent && a.since) tot[id] = (tot[id] || 0) + Math.max(0, hm(until) - hm(a.since)); // still away at closing
    const fmt = m => m >= 60 ? `${Math.floor(m / 60)} שע׳ ו־${m % 60} דק׳` : `${m} דק׳`;
    const rows = Object.entries(tot).filter(([, m]) => m > 0).sort((a, b) => b[1] - a[1]).map(([id, m]) => `• ${(docs['reps/' + id] || {}).name || id} – ${fmt(m)}`);
    await waSend(this.env, cfg.mgrGroup, `📋 סיכום העדרויות היום (${until.slice(0, 5)}):\n` + (rows.length ? rows.join('\n') : 'אף אחד לא נעדר היום 👏'));
  }
  async waDebug() { const s = this.ctx.storage; return { lastIn: await s.get('wa:lastIn'), lastErr: await s.get('wa:lastErr'), jobs: ((await s.get('bambi:jobs')) || []).slice(-5), convs: [...(await s.list({ prefix: 'docs:conv:' })).entries()] }; }
  async schedLog() { return Object.fromEntries(await this.ctx.storage.list({ prefix: 'sched:' })); }
  async lfOnce() { try { await (await import('./lefkada.mjs')).once2712({ docs: await this.all(), st: this.ctx.storage, send: (to, t) => waSend(this.env, to, t), now: ilNow() }); } catch (e) { await this.ctx.storage.put('lf:err', String(e && e.stack || e).slice(0, 400)); } return { r: await this.ctx.storage.get('once:lf2712'), err: await this.ctx.storage.get('lf:err') }; }
  async cron() { try { await this.warReport(); } catch (e) {} try { await this.warTick(); } catch (e) { await this.ctx.storage.put('war:err', String(e && e.stack || e).slice(0, 300)); } try { await this.apiMeetTick(); } catch (e) { await this.ctx.storage.put('apimtg:err', String(e && e.stack || e).slice(0, 300)); } try { await this.remTick(); } catch (e) {} try { await this.getTick(); } catch (e) { await this.ctx.storage.put('get:err', String(e && e.stack || e).slice(0, 400)); } try { await this.tipsMorning(); } catch (e) {} try { await this.seenGc(); } catch (e) {} try { await this.mayNdaOnce(); } catch (e) {} try { await this.fix2112b(); } catch (e) {} try { await this.ndaYamit2112(); } catch (e) {} try { await this.yamitNeta2112(); } catch (e) {} try { await this.remindersTick(); } catch (e) {} try { await this.lateMor1612(); } catch (e) {} try { await this.shmuelDup(); } catch (e) {} try { await this.j3Digest(); } catch (e) {} try { await this.boardEvery2h(); } catch (e) {} try { await this.soharTick(); } catch (e) {} try { await this.gifBtn2012(); } catch (e) {} try { await this.gifBtn2b(); } catch (e) {} try { await this.yamitRon1712(); } catch (e) { await this.ctx.storage.put('catchup:err', 'ron ' + String(e && e.message || e).slice(0, 200)); } try { await this.yamitRonDocs2(); } catch (e) { await this.ctx.storage.put('catchup:err', 'ron2 ' + String(e && e.message || e).slice(0, 200)); } try { await this.netaAddr1712(); } catch (e) {} try { await this.netaNote1712(); } catch (e) {} try { await this.netaNote2(); } catch (e) { await waSend(this.env, OWNER, '⚠️ נטע: ' + String(e && e.message || e).slice(0, 200)); } try { await this.netaNote3(); } catch (e) { await waSend(this.env, OWNER, '⚠️ נטע3: ' + String(e && e.message || e).slice(0, 200)); } try { await this.netaNote4(); } catch (e) { await waSend(this.env, OWNER, '⚠️ נטע4: ' + String(e && e.message || e).slice(0, 200)); } try { await this.netaNote5(); } catch (e) {} try { await this.cardSample1912(); } catch (e) { await waSend(this.env, OWNER, '⚠️ דוגמה: ' + String(e && e.message || e).slice(0, 150)); } try { await this.morisSkip2012(); } catch (e) {} try { await this.gifTest2012(); } catch (e) {} try { await this.missedDigest(); } catch (e) { await this.ctx.storage.put('catchup:err', 'missed ' + String(e && e.message || e).slice(0, 200)); } try { const st = this.ctx.storage; if (!(await st.get('once:benLeads1712'))) { await st.put('once:benLeads1712', 1); const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'so', status: 'pending', at: new Date().toISOString(), action: 'set-owner', uid: '69869', toName: 'בן בן', toChat: '972' + ((await this.all())['reps/rgu6k9f']?.phone || '').replace(/\D/g, '').replace(/^0/, '') + '@c.us', cids: ['1135375420', '1135100631', '1135344053'], names: { '1135375420': 'דולב', '1135100631': 'ברודסקי ליובוב', '1135344053': 'ברנדט ניסים' } }); await st.put('bambi:jobs', jobs.slice(-200)); } } catch (e) {} try { await this.loginCheck(); } catch (e) { await this.ctx.storage.put('catchup:err', 'login ' + String(e && e.stack || e).slice(0, 300)); } try { const st = this.ctx.storage; if (!(await st.get('once:comboTest1612'))) { await st.put('once:comboTest1612', 1); await this.queueCombo(ilNow().date, true); } } catch (e) {} try { await this.yashaFix1612(); } catch (e) { await this.ctx.storage.put('catchup:err', 'yasha ' + String(e && e.stack || e).slice(0, 300)); } try { await this.yamitFix1612(); } catch (e) { await this.ctx.storage.put('catchup:err', String(e && e.stack || e).slice(0, 300)); } try { await this.catchup1612(); } catch (e) { await this.ctx.storage.put('catchup:err', String(e && e.stack || e).slice(0, 300)); } try { await this.j2Nightly(); } catch (e) { await this.ctx.storage.put('j2:revErr', String(e && e.stack || e).slice(0, 300)); } try { await this.shmulikMsg(); } catch (e) {} try { await this.anomalyTick(); } catch (e) { await this.ctx.storage.put('anom:err', String(e && e.stack || e).slice(0, 300)); } try { await this.statusOnce(); } catch (e) {} try { await this.askMichal(); } catch (e) {} try { await this.verifyOneOff(); } catch (e) { await this.ctx.storage.put('vfy:err', String(e && e.stack || e).slice(0, 400)); } try { await this.oneOffCanc(); } catch (e) {} try { await this.absenceMsg(); } catch (e) {} try { await this.cancSeed(); } catch (e) {} try { await this.agentsMorning(); } catch (e) {} try { await this.fallenDaily(); } catch (e) {} try { await this.sweepOnce(); } catch (e) {} try { await this.twosignTick(); } catch (e) {} try { await this.reviewTick(); } catch (e) { await this.ctx.storage.put('review:lastErr', String(e && e.stack || e).slice(0, 400)); } try { const I = await import('./invites.mjs'), { isAgent } = await import('./johnny.mjs'); await I.agentAfterMeeting({ docs: await this.all(), st: this.ctx.storage, send: (to, t) => waSend(this.env, to, t), isAgent }); } catch (e) {} try { const { inviteTicks } = await import('./invites.mjs'); await inviteTicks({ env: this.env, docs: await this.all(), st: this.ctx.storage, send: (to, t) => waSend(this.env, to, t) }); const dd = await this.all(); const { emailTicks } = await import('./invites.mjs'); await emailTicks({ docs: dd, st: this.ctx.storage, send: (to, t) => waSend(this.env, to, t), waGroup: (dd['config/main'] || {}).waGroup }); } catch (e) { await this.ctx.storage.put('inv:lastErr', String(e && e.stack || e).slice(0, 500)); } try { await this.agentsOneOff(); } catch (e) {} try { await this.undoOdelya(); } catch (e) {} try { await this.mgrGroupTasks(); } catch (e) {} const log = await runSchedule(await this.all(), this.ctx.storage, (to, text) => waSend(this.env, to, text)); if (log.length) await this.ctx.storage.put('sched:last', { at: Date.now(), log }); return log; }
  async bambiJobs(peek) { // robot takes the pending meeting jobs
    const s = this.ctx.storage, jobs = (await s.get('bambi:jobs')) || [], out = jobs.filter(j => j.status === 'pending');
    if (peek || !out.length) return { n: out.length, jobs: peek ? [] : out };
    for (const j of out) { j.status = 'running'; j.runAt = Date.now(); }
    await s.put('bambi:jobs', jobs); return { n: out.length, jobs: out };
  }
  async bambiJobDone(r) {
    const s = this.ctx.storage, jobs = (await s.get('bambi:jobs')) || [], j = jobs.find(x => x.id === r.id);
    if (!j || j.status === 'done' || j.status === 'failed') return { ok: false, error: 'unknown or finished job' };
    if (String(r.by || '').startsWith('OLD')) { j.status = 'pending'; await s.put('bambi:jobs', jobs); return { ok: true, requeued: 1 }; } // 30.12: the old robot's result doesn't count – the new robot redoes it
    for (const k of ['by', 'case', 'prevOwner', 'client', 'openTasks', 'notFound', 'spy', 'contract', 'status', 'newStatus', 'rows', 'items', 'found', 'up', 'fresh']) if (r[k] !== undefined) j[k] = r[k];
    if (r.needApproval) { // send the client-file screenshot + question to Haim and Ido; their "1"/"2" decides
      j.status = 'approval'; await s.put('bambi:jobs', jobs);
      const cfg = (await this.all())['config/main'] || {};
      for (const ph of (j.contract ? [cfg.mgrPhone] : [cfg.mgrPhone, cfg.idoPhone]).filter(Boolean)) { const c = waChat(ph); await s.put('approve:' + c, { id: j.id, at: Date.now(), owner: !!j.contract }); }
      if (j.chat) await waSend(this.env, j.chat, j.contract ? `הלקוח ${j.client || j.phone} בסטטוס "נחתם חוזה" 🔒 הפעולה מוקפאת עד אישור של חיים. אעדכן אותך.` : `אני צריך לבדוק עם עידו או חיים כי הליד לא עליך.\nמאשר איתם את זה ומעדכן אותך 🙏`);
      return { ok: true, approval: true };
    }
    j.status = r.ok ? 'done' : 'failed'; j.error = r.error || ''; j.doneAt = Date.now(); await s.put('bambi:jobs', jobs);
    if (j.action === 'fallen-notes') {
      if (!r.ok) { await waSend(this.env, j.chat, 'לא הצלחתי לקרוא 🙏 ' + String(r.error || '').slice(0, 100)); return { ok: true }; }
      const items = r.items || []; await s.put('fallen:sel:' + j.chat, { at: Date.now(), items: items.map(x => ({ cid: x.cid, name: x.name })) });
      const L = [`🪑 *תמונת מצב – ${items.length} לידים בלי משימה עתידית*`, ''];
      items.forEach((x, i) => { L.push(`*${i + 1}. ${x.name}* – ${x.status} – ${x.user}`); for (const n of x.notes || []) L.push('   ' + n); L.push(''); });
      L.push('מה לעשות? כתוב למשל:', '• חדש 1,3 – כתר כחול פעיל, מחיקת המשימה האחרונה, העברה לבן ראובני', '• מרגל 2 – סטטוס חשוד כמרגל', '• לבן 4-6 – רק העברה לבן ראובני', '(אפשר כמה שורות בהודעה אחת)');
      const t = L.join('\n'); for (let i = 0; i < t.length; i += 3800) await waSend(this.env, j.chat, t.slice(i, i + 3800));
      return { ok: true };
    }
    if (j.action === 'done-note') {
      if (j.sohar && r.status === 'not found' && !(await this.ctx.storage.get('sohar:nostatus'))) { await this.ctx.storage.put('sohar:nostatus', 1); await waSend(this.env, OWNER, `⚠️ ג'וני הופך לסוחר: אין בבמבי סטטוס "טיפול ג'וני בוצע" – תיעדתי משימה "בוצע" אבל הסטטוס לא שונה. צריך להוסיף את הסטטוס בבמבי 🙏`); }
      if (!r.ok) { const tries = (j.tries || 0) + 1, tech = /frame|Target|browser|Protocol|Timeout|waitFor|newPage|closed|Cannot read properties|evaluate/i.test(r.error || ''); // 28.12: Bambi didn't answer in time -> try again quietly (up to 3), only then tell Haim, in words
        if (tech && tries < 3) { const J = (await this.ctx.storage.get('bambi:jobs')) || []; J.push({ ...j, id: j.id + 'r' + tries, status: 'pending', tries, at: new Date().toISOString() }); await this.ctx.storage.put('bambi:jobs', J.slice(-200)); }
        else await waSend(this.env, OWNER, `⚠️ לא הצלחתי לתעד בבמבי (${j.client || ''}) ${tech ? 'אחרי 3 ניסיונות – במבי לא הגיב' : '– ' + (r.error || 'לא נמצאה המשימה בתיק')} – צריך ידנית 🙏`); }
      else if (j.report) await waSend(this.env, OWNER, `✅ ${j.client}: המשימה עם הכתובת בתיק שלה בבמבי ומסומנת "בוצע".`);
      return { ok: true };
    }
    if (j.action === 'set-owner') {
      const out = r.out || [], nm = id => (j.names || {})[id] || id, ok = out.filter(x => x.ok), bad = out.filter(x => !x.ok);
      if (!out.length) { await waSend(this.env, OWNER, `⚠️ העברת הלידים ל${j.toName} לא בוצעה – הרובוט עוד לא קיבל את הגרסה החדשה (צריך להריץ פעם אחת את פקודת ההתקנה במחשב)`); return { ok: true }; }
      if (ok.length && j.toChat) await waSend(this.env, j.toChat, `✅ חיים אישר – העברתי על שמך בבמבי:\n${ok.map(x => '👤 *' + nm(x.cid) + '*').join('\n')}\n\nבהצלחה! 💪 תקבע לכל אחד משימה עתידית 🙏`);
      await waSend(this.env, OWNER, `${ok.length ? `✅ העברתי ל${j.toName || Object.values(await this.all()).find(r => r && r.name && (r.bambiId === j.uid))?.name || 'הנציג'} בבמבי: ${ok.map(x => nm(x.cid)).join(', ')}` : ''}${bad.length ? `\n⚠️ לא הועברו: ${bad.map(x => `${nm(x.cid)} (${x.error || x.owners || '?'})`).join(', ')}` : ''}`);
      return { ok: true };
    }
    if (j.action === 'fallen-act') {
      const out = r.out || [], ok = out.filter(x => x.ok), bad = out.filter(x => !x.ok), lab = { renew: 'חודש', spy: 'חשוד כמרגל', ben: 'עבר לבן ראובני' };
      await waSend(this.env, j.chat, [`✅ בוצע ${ok.length} מתוך ${out.length}:`, ...ok.map(x => `• ${x.name} – ${lab[x.act]}${x.owners ? ` (בטיפול: ${x.owners})` : ''}`), ...(bad.length ? ['', '⚠️ לא הצליח:', ...bad.map(x => `• ${x.name} – ${String(x.error || '').slice(0, 60)}`)] : [])].join('\n'));
      return { ok: true };
    }
    if (j.action === 'fallen') {
      const { fallenText } = await import('./johnny.mjs');
      if (r.ok && r.fallen) { const n0 = ilNow(); await s.put('doc:fallen/latest', { at: n0.date + 'T' + n0.time, ...r.fallen, list: (r.fallen.list || []).slice(0, 400) }); }
      if (j.combo) { await this.comboPart(j.combo, 'fallen', r.ok ? r.fallen : null); return { ok: true }; }
      for (const to of [j.chat, ...(j.alsoTo || [])].filter(Boolean)) { const t = r.ok ? fallenText(r.fallen) : 'לא הצלחתי לקרוא את הדוח בבמבי 🙏 ' + String(r.error || '').slice(0, 100); for (let i = 0; i < t.length; i += 3800) await waSend(this.env, to, t.slice(i, i + 3800)); }
      return { ok: true };
    }
    if (j.action === 'reingest') { // fresh numbers first, then Johnny's intro + the rep's own daily summary to every new rep (Haim 22.12)
      const docs = await this.all(), s = this.ctx.storage, date = ilNow().date, L = await newReps(docs, s), sent = [];
      for (const r of L) { const ch = waChat(r.phone), first = r.name.split(' ')[0]; await waSend(this.env, ch, repIntro(first)); await waSend(this.env, ch, repDayText(docs, r.id, date)); await s.put('intro:rep:' + r.id, Date.now()); sent.push(first); }
      for (const to of mgrTargets(docs, [OWNER])) await waSend(this.env, to, sent.length ? `✅ שלחתי הודעת היכרות + סיכום יומי ל: ${sent.join(', ')}${r.ok ? '' : '\n(הרובוט לא הצליח לרענן את הנתונים – הסיכום לפי מה שהיה)'}` : 'לא נמצאו נציגים חדשים לשליחת היכרות.');
      return { ok: true };
    }
    if (j.action === 'boardshot') { if (j.chat || !r.ok) await waSend(this.env, j.chat || OWNER, r.ok ? '✅ הלוח נשלח לקבוצה.' : 'לא הצלחתי לצלם את הלוח 🙏'); return { ok: true }; }
    if (j.action === 'meeting-review') {
      const R = await import('./review.mjs'), docs = await this.all(), c = docs['config/main'] || {}, send = (to, t) => waSend(this.env, to, t);
      if (!r.ok && j.combo) { if (j.chat) await send(j.chat, '⚠️ בדיקת תיקי הפגישות נכשלה – הדוח יצא רק עם הלידים'); await this.comboPart(j.combo, 'per', {}); return { ok: true }; }
      if (!r.ok) { if (j.chat) await send(j.chat, 'בדיקת תיקי הפגישות נכשלה 🙏 ' + String(r.error || '').slice(0, 100)); return { ok: true }; }
      { const { all } = R.analyze(docs, r.out || [], ilNow().date), ok = (await s.get('rv:ok')) || {}, now = Date.now(); // files in order -> left out of the agents' lists
        for (const a of all) if (a.taskId && !a.err) { if (a.closed || !a.issues.length) ok[a.taskId] = now; else delete ok[a.taskId]; }
        for (const k of Object.keys(ok)) if (now - ok[k] > 20 * 864e5) delete ok[k]; await s.put('rv:ok', ok); }
      if (j.combo) { const { per } = R.analyze(docs, r.out || [], ilNow().date); await this.comboPart(j.combo, 'per', per); return { ok: true }; }
      if (j.report) { const { all } = R.analyze(docs, r.out || [], ilNow().date), t = R.statusText(all, j.from, j.to); for (let i = 0; i < t.length; i += 3800) await send(j.chat || OWNER, t.slice(i, i + 3800)); await s.put('review:report', { at: Date.now(), all }); return { ok: true }; }
      const { per, reps } = R.analyze(docs, r.out || [], ilNow().date), sent = [], noPhone = [];
      for (const [name, items] of Object.entries(per)) {
        const ph = reps[name]?.phone; if (!ph) { noPhone.push(`${name} (${items.length})`); continue; }
        const x = await send(ph, R.agentMsg(name, items)); if (x.ok) { sent.push(`${name.split(' ')[0]} (${items.length})`); await s.put('urgent:' + waChat(ph), { name: name.split(' ')[0], clients: items.map(i => i.client), items: items.map(i => ({ client: i.client, clientId: i.clientId, taskId: i.taskId, date: i.date })), at: Date.now() }); }
      }
      const total = (r.out || []).length, bad = Object.values(per).reduce((a, b) => a + b.length, 0);
      const t = [`🗂️ *בדיקת תיקי פגישות* – ${total} פגישות שהתקיימו ב־14 הימים האחרונים`, bad ? `⚠️ ${bad} תיקים לא מסודרים. שלחתי בקשה דחופה (בשמך ושם בן 🔒) ל: ${sent.join(', ') || '—'}` : '✅ כל התיקים מסודרים – יש סיכום ומשימת המשך בתוקף 👏',
        ...(noPhone.length ? [`(בלי טלפון במערכת: ${noPhone.join(', ')})`] : []), ...Object.entries(per).flatMap(([n, it]) => ['', `*${n.split(' ')[0]}:*`, ...it.map(i => `• ${i.client} (${i.date.slice(8, 10)}.${i.date.slice(5, 7)}) – ${i.issues.join('; ')}`)])].join('\n');
      for (const ph of [c.mgrPhone, c.partnerPhone].filter(Boolean)) for (let i = 0; i < t.length; i += 3800) await send(ph, t.slice(i, i + 3800));
      return { ok: true };
    }
    if (j.action === 'client-check') {
      const st = this.ctx.storage, p = await st.get('ndap:' + j.chat); if (!p) return { ok: true };
      const hits = r.hits || [];
      if (j.purpose === 'first') {
        if (r.ok && hits.length) { await ndaSend(this.env, st, { ...p, target: { clientId: hits[0].id, name: hits[0].name } }); return { ok: true }; }
        await st.put('ndap:' + j.chat, { ...p, step: 'choose', at: Date.now() }); await waSend(this.env, j.chat, NDA_OPTIONS(p.phone)); return { ok: true };
      }
      if (!hits.length) { await st.put('ndap:' + j.chat, { ...p, step: 'relate', at: Date.now() }); await waSend(this.env, j.chat, 'לא מצאתי לקוח כזה בבמבי 🤔 תנסה שם מלא או טלפון אחר (או "ביטול")'); return { ok: true }; }
      if (hits.length === 1) { await st.put('ndap:' + j.chat, { ...p, step: 'confirm', cand: hits[0], at: Date.now() }); await waSend(this.env, j.chat, `להעלות את ההסכם לתיק של *${hits[0].name}*${hits[0].phone ? ' (' + hits[0].phone + ')' : ''}?\n1. כן\n2. לא`); return { ok: true }; }
      await st.put('ndap:' + j.chat, { ...p, step: 'pick', cands: hits.slice(0, 6), at: Date.now() });
      await waSend(this.env, j.chat, `מצאתי כמה לקוחות – לאיזה מהם לתייק?\n${hits.slice(0, 6).map((h, i) => `${i + 1}. ${h.name}${h.phone ? ' (' + h.phone + ')' : ''}`).join('\n')}`); return { ok: true };
    }
    if (j.action === 'open-tasks') {
      if (!r.ok) { await waSend(this.env, j.chat, `❌ לא הצלחתי למשוך את המשימות מבמבי (${r.error || ''})`); return { ok: true }; }
      const t = J2.fmtOpenTasks(r.items || [], ilNow().date); for (let i = 0; i < t.length; i += 3500) await waSend(this.env, j.chat, t.slice(i, i + 3500)); return { ok: true };
    }
    if (j.action === 'cal-range') {
      if (!r.ok) { await waSend(this.env, j.chat, `❌ לא הצלחתי למשוך את הפגישות מבמבי – חיים יבדוק 🙏`); return { ok: true }; }
      await waSend(this.env, j.chat, J2.fmtClients(r.items || [], j.label || 'חודשיים אחרונים', ilNow())); return { ok: true };
    }
    if (j.action === 'client-file') {
      if (!r.ok) { await waSend(this.env, j.chat, `❌ לא הצלחתי לפתוח את התיק בבמבי\n${r.error || ''}`); return { ok: true }; }
      if (r.notFound) { await waSend(this.env, j.chat, `🔎 לא מצאתי בבמבי לקוח לפי "${j.q}"`); return { ok: true }; }
      if (j.mode === 'phone') { // a rep asked for a client's phone: only from a file he handles; otherwise Haim decides
        const f = r.file || (r.many ? null : null), first = String(j.repName || '').trim().split(' ')[0];
        if (!f) { await waSend(this.env, j.chat, `🔎 מצאתי כמה לקוחות בשם *${j.q}* 🤔\nתשלח לי שם מלא או חלק מהטלפון`); return { ok: true }; }
        const phone = (/סלולרי:\s*([\d-]{9,12})/.exec(f.page || '') || /טלפון:\s*([\d-]{9,12})/.exec(f.page || '') || [])[1] || '';
        const mine = f.owners.some(o => o.split(' ')[0] === first);
        const sb = await this.ctx.storage.get('shotb:' + j.id); await this.ctx.storage.delete('shotb:' + j.id);
        if ((mine || j.grant) && (j.want === 'shot' || !phone) && sb) { // something Johnny can't read from the file -> the file itself (Haim 16.12)
          await waSendFile(this.env, j.chat, sb, 'תיק-לקוח.jpg', `📎 התיק של *${f.name}* בבמבי${j.what ? `\n🔎 ${j.what}` : ''}`); return { ok: true }; }
        if ((mine || j.grant) && phone) { await waSend(this.env, j.chat, `📞 *${f.name}*\n${phone.replace(/^(\d{3})(?=\d)/, '$1-')}`); return { ok: true }; }
        await waSend(this.env, j.chat, `🔒 *${f.name}* לא בטיפול שלך בבמבי\nבודק עם חיים ומעדכן אותך 🙏`);
        { const o = { q: `🔐 *${j.repName}* ביקש/ה טלפון של *${f.name}*\nהתיק בטיפול: ${f.owners.join(', ') || '—'}\n\nלתת לו/ה?`, kind: 'phonegrant', labels: ['✅ כן, תן', '❌ לא'], data: { chat: j.chat, repName: j.repName, name: f.name } }; await J2.offerPush(OWNER, o); await sendOffer(this.env, OWNER, o); } // 26.12: buttons, not "type this"
        return { ok: true };
      }
      if (r.many) { await waSend(this.env, j.chat, `🔎 מצאתי כמה לקוחות בשם הזה:\n\n${r.many.map((h, i) => `${i + 1}. *${h.name}*${h.phone ? ' · ' + h.phone : ''}`).join('\n')}\n\nשלח "תיק לקוח" + הטלפון של מי שאתה רוצה`); return { ok: true }; }
      const { clientSummary } = await import('./brain.mjs');
      let t = null; try { t = await clientSummary(this.env, r.file, await this.all()); } catch (e) { globalThis.__cfLast = { err: String(e).slice(0, 300) }; }
      await this.ctx.storage.put('cf:last', { at: Date.now(), dbg: globalThis.__cfLast || null, file: { ...r.file, page: String(r.file.page || '').slice(0, 1500) } });
      await waSend(this.env, j.chat, t || [`📁 *${r.file.name}*`, `📊 ${r.file.status || '—'}`, `👥 ${r.file.owners.join(', ') || '—'}`, '', '🗓️ *משימות אחרונות*', ...r.file.tasks.slice(0, 8).map(x => '• ' + x.replace(/^\d+\s+/, '').slice(0, 160))].join('\n'));
      return { ok: true };
    }
    if (j.action === 'move-task') { const c = (await this.all())['config/main'] || {}; if (c.mgrPhone) await waSend(this.env, c.mgrPhone, r.ok ? `✅ ${j.label || 'המשימה'} הועברה ל־${j.taskDate.split('-').reverse().slice(0, 2).join('.')} ${j.taskTime}` : `❌ לא הצלחתי להזיז את המשימה: ${r.error || ''}`); return { ok: true }; }
    if (j.action === 'agent-tasks') {
      const c = (await this.all())['config/main'] || {}, it = r.items || [];
      const L = it.map(x => `${x.ok ? '✅' : '❌'} ${x.client}${x.closed ? ` · נסגרו ${x.closed} משימות ישנות` : ''}${(x.steps || []).filter(s => /^task|^status|^reopened|^nothing/.test(s)).map(s => ' · ' + s.replace(/^task /, 'משימה ').replace(/^status back /, '↩️ סטטוס הוחזר ל־').replace(/^status /, 'סטטוס ').replace(/^reopened \d+/, '↩️ משימה נפתחה מחדש').replace(/^nothing to restore/, 'אין מה לשחזר')).join('')}${x.error ? ' · ' + x.error : ''}`);
      if (c.mgrPhone) await waSend(this.env, c.mgrPhone, `🗂️ *${j.agentName}* – עדכנתי בבמבי לפי התשובות שלו:\n${L.join('\n') || (r.error || '—')}`);
      const back = it.filter(x => (x.steps || []).some(s => /^status back|^reopened/.test(s))); if (back.length && j.chat) await waSend(this.env, j.chat, `↩️ *${back.map(x => x.client).join(', ')}* – החזרתי בבמבי למצב הקודם ✅`);
      const bad = it.filter(x => !x.ok); if (bad.length && j.chat) await waSend(this.env, j.chat, `לא הצלחתי לעדכן בבמבי את: ${bad.map(x => x.client).join(', ')} 🙏 חיים יבדוק.`);
      return { ok: true };
    }
    if (j.action === 'agent-followup') {
      if (j.chat) await waSend(this.env, j.chat, r.ok ? `✅ רשמתי את הסיכום בתיאור הפגישה עם ${j.client} ופתחתי לך משימת מעקב ל־${j.taskDate.split('-').reverse().slice(0, 2).join('.')} ב־${j.taskTime || '11:00'} ✍️` : 'לא הצלחתי לפתוח את המשימה בבמבי 🙏 תפתח/י אותה ידנית בינתיים.');
      return { ok: true };
    }
    if (j.action === 'client-email') {
      const inv = await s.get('inv:' + j.taskId), docs = await this.all(), I = await import('./invites.mjs');
      if (inv && r.ok && r.email && !inv.email) { inv.email = r.email; await s.put('inv:' + j.taskId, inv); const er = await I.emailInvite(s, inv, docs['reps/' + inv.repId] || {});
        if (inv.noWa && er?.ok) await I.toParties(docs, inv, (to, t) => waSend(this.env, to, t), `📧 ל${inv.client} אין וואטסאפ – שלחתי זימון במייל בלבד (${r.email}).`);
        if (inv.noWa && !er?.ok) await I.noChannel(docs, inv, (to, t) => waSend(this.env, to, t)); }
      else if (inv && inv.noWa && !inv.email) await I.noChannel(docs, inv, (to, t) => waSend(this.env, to, t));
      return { ok: true };
    }
    if (j.action === 'owners-sweep') {
      const out = r.out || [], ok = out.filter(x => x.ok), bad = out.filter(x => !x.ok);
      const t = !r.ok ? 'לא הצלחתי לבדוק את הלידים 🙏 ' + String(r.error || '').slice(0, 120)
        : [`✅ בדקתי ${r.total || 0} לידים בדוח "חדשים 2026".`, ok.length ? `תיקנתי ${ok.length} – עכשיו רק בן ראובני:` : 'בכולם כבר היה רק בן ראובני 👍', ...ok.map(x => `• ${x.name || x.cid} (היה: ${(x.before || []).join(', ')})`), ...(bad.length ? ['', `⚠️ לא תיקנתי ${bad.length}:`, ...bad.map(x => `• ${x.name || x.cid} – ${x.error || 'עדיין: ' + (x.after || []).join(', ')}`)] : [])].join('\n');
      if (j.chat) for (let i = 0; i < t.length; i += 3800) await waSend(this.env, j.chat, t.slice(i, i + 3800));
      return { ok: true };
    }
    if (j.action === 'newleads-fix') {
      const f = r.fixed || [], ok = f.filter(x => x.ok), bad = f.filter(x => !x.ok);
      await waSend(this.env, j.chat, r.ok ? `✅ תיקנתי ${ok.length} לידים – עכשיו על בן ראובני ובסטטוס "חדש".${bad.length ? `\n⚠️ לא הצלחתי ב-${bad.length}:\n${bad.map(x => `• ${x.name || x.cid} (${String(x.error || x.nowStatus + ' / ' + x.nowOwner).slice(0, 60)})`).join('\n')}` : ''}` : 'לא הצלחתי לבצע 🙏 ' + String(r.error || '').slice(0, 100));
      return { ok: true };
    }
    if (j.action === 'newleads') {
      if (r.ok && r.newLeads) { const n0 = ilNow(), nl = { at: n0.date + 'T' + n0.time, total: +r.newLeads.total || 0, listed: +r.newLeads.listed || 0, bySource: (r.newLeads.bySource || []).slice(0, 40), byUser: (r.newLeads.byUser || []).slice(0, 40), off: (r.newLeads.off || []).slice(0, 100) }; await s.put('doc:newleads/latest', nl); }
      const { newLeadsText } = await import('./johnny.mjs');
      if (j.fix && r.ok) { // Haim asked to fix: show what will change and wait for 1/2
        const off = (r.newLeads?.off || []).slice(0, 100);
        if (!off.length) { await waSend(this.env, j.chat, '✅ כל הלידים החדשים כבר על בן ראובני ובסטטוס "חדש". אין מה לתקן.'); return { ok: true }; }
        await s.put('nlfix:' + j.chat, { at: Date.now(), list: off });
        await waSend(this.env, j.chat, `מצאתי ${off.length} לידים חדשים שלא על בן ראובני או לא בסטטוס "חדש":\n${off.slice(0, 25).map((x, i) => `${i + 1}. ${x.name || x.cid} – ${x.status || '?'} – ${x.user || '?'}`).join('\n')}${off.length > 25 ? `\nועוד ${off.length - 25}...` : ''}\n\nלהעביר את כולם לבן ראובני ולשנות לסטטוס "חדש"? תענה רק במספר:\n1. כן\n2. לא`);
        return { ok: true };
      }
      if (j.chat) await waSend(this.env, j.chat, r.ok ? newLeadsText(await this.all(), ilNow().date, j.chat === OWNER) : 'לא הצלחתי לקרוא את הדוח בבמבי כרגע 🙏 ' + String(r.error || '').slice(0, 100));
      return { ok: true };
    }
    if (j.action === 'docs') await docsResult(await this.all(), j, (to, t) => waSend(this.env, to, t)); else
    await jobResult(await this.all(), j, (to, t) => waSend(this.env, to, t));
    return { ok: true };
  }
  async bambiShot(id, bytes) { // client-file screenshot for an approval
    const jobs = (await this.ctx.storage.get('bambi:jobs')) || [], j = jobs.find(x => x.id === id);
    if (!j) return { ok: false };
    if (j.action === 'client-file' && j.mode) { if (bytes.byteLength < 1.9e6) await this.ctx.storage.put('shotb:' + id, new Uint8Array(bytes)); return { ok: true }; } // a rep gets the screenshot only after the owner check (on the job result)
    if (j.action === 'client-file') { const r = await waSendFile(this.env, j.chat, bytes, 'תיק-לקוח.png', `📎 צילום התיק בבמבי${j.fileName ? ' – ' + j.fileName : ''}`); return { ok: r.ok }; }
    const cfg = (await this.all())['config/main'] || {}, cap = approvalText(j);
    for (const ph of (j.contract ? [cfg.mgrPhone] : [cfg.mgrPhone, cfg.idoPhone]).filter(Boolean)) { const r = await waSendFile(this.env, ph, bytes, 'תיק-לקוח.png', cap); if (!r.ok) await waSend(this.env, ph, cap); }
    return { ok: true };
  }
  // Haim / Ido answered "1"/"2" to an approval request
  async approve(chat, ans, who) {
    const s = this.ctx.storage, a = await s.get('approve:' + chat);
    if (!a || Date.now() - a.at > 24 * 3600e3) return false;
    const jobs = (await s.get('bambi:jobs')) || [], j = jobs.find(x => x.id === a.id);
    for (const k of (await s.list({ prefix: 'approve:' })).keys()) { const v = await s.get(k); if (v?.id === a.id) await s.delete(k); }
    if (!j || j.status !== 'approval') { await waSend(this.env, chat, 'הבקשה הזו כבר טופלה 👍'); return true; }
    const docs = await this.all(), cfg = docs['config/main'] || {}, others = j?.contract ? [] : [cfg.mgrPhone, cfg.idoPhone].filter(Boolean).map(waChat).filter(c => c !== chat);
    if (ans === '1') { j.status = 'pending'; j.approved = true; j.approvedBy = who; await s.put('bambi:jobs', jobs); await waSend(this.env, chat, '👍 אושר – מבצע בבמבי ואעדכן.'); for (const o of others) await waSend(this.env, o, `ℹ️ ${who} אישר את הבקשה של ${j.repName} (${j.client || j.phone}).`); }
    else { j.status = 'rejected'; await s.put('bambi:jobs', jobs); await waSend(this.env, chat, '👍 לא בוצע. עדכנתי את המתאם.'); for (const o of others) await waSend(this.env, o, `ℹ️ ${who} לא אישר את הבקשה של ${j.repName} (${j.client || j.phone}).`); await jobResult(docs, j, (to, t) => waSend(this.env, to, t)); }
    return true;
  }
  async calImage(date, bytes, to) { // tomorrow's meetings picture: group (once per day) or a sample to Haim
    const docs = await this.all(), c = docs['config/main'] || {}, key = 'sched:cal-image:' + date;
    const n = (docs['days/' + date]?.cal || []).filter(m => !m.canc).length, wd = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'][new Date(date + 'T12:00:00Z').getUTCDay()];
    const cap = `📅 *הפגישות של ${date === ilNow().date ? 'היום' : 'מחר'} – יום ${wd} ${+date.slice(8)}.${+date.slice(5, 7)}*\n${n ? `${n} פגישות ביומן. כל מתאם – לוודא הגעה לפגישות שלו הערב 🙏` : 'אין עדיין פגישות ביומן למחר – יאללה למלא! 💪'}`;
    if (to === 'haim') return waSendFile(this.env, c.mgrPhone, bytes, `פגישות-מחר-${date}.png`, '🧪 דוגמה (רק אצלך):\n' + cap);
    if (await this.ctx.storage.get(key)) return { ok: true, already: true };
    if (!c.waGroup) return { ok: false, error: 'no group set' };
    const r = await waSendFile(this.env, c.waGroup, bytes, `פגישות-מחר-${date}.png`, cap); if (r.ok) await this.ctx.storage.put(key, Date.now()); return r;
  }
  async boardImage(date, bytes, adhoc) {
    const key = 'sched:board-image:' + date;
    if (!adhoc && await this.ctx.storage.get(key)) return { ok: true, already: true };
    const docs = await this.all(), g = (docs['config/main'] || {}).waGroup;
    if (!g) return { ok: false, error: 'no group set' };
    const r = await waSendFile(this.env, g, bytes, `לוח-תוצאות-${date}.png`, adhoc ? `📊 לוח התוצאות – ${ilNow().time}\nיאללה צוות, ממשיכים לדחוף! 💪` : boardCaption(docs, date));
    if (r.ok && !adhoc) await this.ctx.storage.put(key, Date.now());
    return r;
  }
  async write(op) {
    const s = this.ctx.storage;
    if (op.op === 'set' && okPath(op.path)) {
      // 22.12: a page that saved a whole day from an old copy wiped the robot's numbers (the board went to '—'). Keep the server's robot fields; a manual fix still wins.
      if (/^days\/\d{4}-\d\d-\d\d$/.test(op.path) && op.data && typeof op.data === 'object') { const cur = await s.get('doc:' + op.path);
        if (cur) { const d = { ...op.data }, lost = [];
          for (const k of ['tc', 'tcActive', 'tcSeen', 'tcMove', 'login', 'pulse', 'updatedTime', 'updatedAt', 'robotAt', 'calTime', 'offAlert', 'absent', 'robotUnmatched']) if (cur[k] != null) { if (d[k] == null) lost.push(k); d[k] = cur[k]; }
          const E = d.entries = { ...(op.data.entries || {}) };
          for (const [id, ce] of Object.entries(cur.entries || {})) { const ne = E[id] = { ...(ce || {}), ...(E[id] || {}) };
            for (const [f, cv] of Object.entries(ce || {})) { const nv = (op.data.entries || {})[id]?.[f]; if (cv && typeof cv === 'object' && cv.src !== 'manual' && !(nv && typeof nv === 'object' && nv.src === 'manual')) { if (!nv || String(cv.asOf || '') > String(nv.asOf || '')) { if (!nv) lost.push(id + '.' + f); ne[f] = cv; } } } }
          if (lost.length) await s.put('warn:set', { at: new Date().toISOString(), path: op.path, kept: lost.slice(0, 40) });
          await s.put('doc:' + op.path, d); return { ok: true, kept: lost.length }; } }
      await s.put('doc:' + op.path, op.data); return { ok: true }; }
    if (op.op === 'delete' && okPath(op.path)) { await s.delete('doc:' + op.path); return { ok: true }; }
    if (op.op === 'import' && op.docs && typeof op.docs === 'object') {
      let n = 0;
      for (const [p, v] of Object.entries(op.docs)) if (okPath(p)) { await s.put('doc:' + p, v); n++; }
      return { imported: n };
    }
    return { error: 'bad op' };
  }
  async ingest(b) {
    const db = { docs: await this.all() };
    const r = applyIngest(db, b);
    const day = b && b.date ? db.docs['days/' + b.date] : null;
    if (day && r.status === 200 && !b.tochatError && b.login) { try { if (await this.alerts(db.docs, day, b.time)) r.changed.push('days/' + b.date); } catch (e) {} }
    if (day && r.status === 200 && b.login && b.date) { try { await this.morningCanc(db.docs, day, b.date, b.time); } catch (e) {} }
    for (const k of [...new Set(r.changed)]) await this.ctx.storage.put('doc:' + k, db.docs[k]);
    if (r.status === 200 && b && b.calRange) { try { const { scanNewMeetings } = await import('./invites.mjs'); await scanNewMeetings({ docs: db.docs, st: this.ctx.storage, send: (to, t) => waSend(this.env, to, t), owner: OWNER, checkWa: async ph => { const base = (this.env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, ''); const r = await fetch(`${base}/waInstance${this.env.GREEN_ID}/checkWhatsapp/${this.env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phoneNumber: Number('972' + ph.slice(1)) }) }); const j = await r.json().catch(() => ({})); return j.existsWhatsapp !== false; } }); } catch (e) { await this.ctx.storage.put('inv:lastErr', String(e && e.stack || e).slice(0, 500)); } }
    if (b && b.nlNotify && r.status === 200) { try { const { newLeadsAlert } = await import('./johnny.mjs'); const t = newLeadsAlert(db.docs); const c = db.docs['config/main'] || {}; if (t) for (const to of [c.mgrPhone, c.partnerPhone, c.idoPhone].filter(Boolean)) await waSend(this.env, to, t); } catch (e) {} }
    return r;
  }
  // A rep who logged in today and has been out of Bambi 10+ min (and isn't active in ToChat) gets one WhatsApp per disconnect; so does the manager.
  async alerts(docs, day, time) {
    const env = this.env, cfg = docs['config/main'] || {};
    if (await this.ctx.storage.get('war:on')) return false; // מצב מלחמה: no inactivity alerts
    if (!env.GREEN_ID || cfg.waAlerts === false) return false;
    const now = hm(time), from = hm(cfg.alertFrom || '08:30'), until = hm('18:30'), off = Math.max(30, +(cfg.alertOff || 30)); // 29.12 Haim: Bambi 'last' = last ACTION, not a disconnect (Dror was logged in, idle on calls) -> 30 min, managers only // alert after 15 min out (board red stays at paceOff)
    if (now == null || now < from || now > until) return false;
    day.offAlert = day.offAlert || {}; let changed = false; const { isAgent } = await import('./johnny.mjs');
    for (const [id, lg] of Object.entries(day.login || {})) {
      if (!lg.first) continue;
      const rep = docs['reps/' + id] || {}, lim = isAgent(rep) ? 45 : off; // agents: only after 45 min (Haim 15.12)
      const last = hm(lg.last), tc = hm(day.tcActive?.[id]);
      const offNow = last != null && now - last > lim && !(tc != null && now - tc <= lim);
      const first = String(rep.name || '').split(' ')[0], fem = /^(ימית|מאי|מיכל)$/.test(first) || rep.female;
      const mgrList = () => mgrTargets(docs, [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone, ...viewers(docs).filter(v => v.id !== id).map(v => v.phone)]);
      if (!offNow) {
        const a = day.offAlert[id];
        if (a) {
          delete day.offAlert[id]; changed = true;
          if (typeof a === 'object' && a.sent) { // back to work: tell the managers how long they were away
            const back = [lg.last, day.tcActive?.[id]].filter(Boolean).sort().pop() || time, mins = hm(back) - hm(a.since);
            day.absent = day.absent || {}; day.absent[id] = (day.absent[id] || 0) + Math.max(0, mins);
            for (const ph of mgrList()) await waSend(env, ph, `✅ ${rep.name || 'מתאם'} ${fem ? 'חזרה' : 'חזר'} לעבוד ב־${back} – ${fem ? 'נעדרה' : 'נעדר'} ${mins >= 60 ? `${Math.floor(mins / 60)} שע׳ ו־${mins % 60} דק׳` : `${mins} דק׳`} (מ־${a.since}).`);
          }
        }
        continue;
      }
      if (day.offAlert[id]) continue;
      day.offAlert[id] = { at: time, since: lg.last, sent: false }; changed = true;
      if ((cfg.noAlert || ['יבגני', 'אייל', 'בן ראובני', 'עידו', 'חיים מרקו']).some(n => n.includes(' ') ? String(rep.name || '').includes(n) : first === n) || rep.noAlert) continue;
      day.offAlert[id].sent = true; // not coordinators: Yevgeni (technical), Eyal, Ben Reuveni, Ido, Haim
      // 29.12 Haim: never message the employee about this (they are often logged in and just on the phone)
      for (const ph of mgrList()) await waSend(env, ph, `ℹ️ ${rep.name || 'מתאם'}: אין פעולה בבמבי מ־${lg.last} (${now - last} דק׳) ולא פעיל${fem ? 'ה' : ''} בטוצ'אט. ייתכן ש${fem ? 'היא' : 'הוא'} בשיחה – לא פניתי ${fem ? 'אליה' : 'אליו'}.`);
    }
    return changed;
  }
}

const ABSENCE_MSG = `היי צוות 👋
בבקשה לא להתעלם 🤓 מההודעות על החיסורים מהבמבי, כי זה מתעדכן בסוף החודש *ומתקזז מהשכר*.
כמובן הכל עפ"י חוק, ובניכוי ההפסקה שמגיעה לכם כחוק.
כלומר: אם מגיעה לכם בחוק הפסקה של 30 דק׳, והחסרתם במהלך היום 45 דק׳ – ינוכו לכם מהשכר 15 דק׳.
אם אתם לא מגיבים למנהל ה־AI של החברה, לא נוכל לנטר טעויות בסוף החודש. לכן אי מענה ייחשב כהסכמה שלכם לספירת דקות ההפסקה, ובמידת הצורך לקיזוז מהשכר החודשי.
המשך יום מצוין! 🙏`;
const SKIP_REPS = ['יבגני', 'אייל', 'בן ראובני', 'עידו', 'חיים מרקו'];
const repList = docs => Object.entries(docs).filter(([k, r]) => k.startsWith('reps/') && r.phone && r.active !== false && !SKIP_REPS.some(n => n.includes(' ') ? String(r.name || '').includes(n) : String(r.name || '').split(' ')[0] === n));
export default {
  async scheduled(event, env, ctx) { ctx.waitUntil(env.DB.get(env.DB.idFromName('main')).cron()); },
  async fetch(req, env) { try { return await this.fetch0(req, env); } catch (e) { return new Response('ERR ' + String(e && (e.stack || e.message) || e).slice(0, 800), { status: 500 }); } },
  async fetch0(req, env) {
    const url = new URL(req.url), p = url.pathname;
    { const ua = req.headers.get('user-agent') || ''; if (/Android|wv\)|AFTMM|MiTV|Xiaomi|BRAVIA|Web0S|SmartTV/i.test(ua)) { try { await env.DB.get(env.DB.idFromName('main')).uaLog({ p, q: url.search.slice(0, 60), ua: ua.slice(0, 160), at: new Date().toISOString() }); } catch (e) {} } } // 28.12: what is the TV box really loading?
    if (p === '/tv') return Response.redirect(url.origin + '/#tv', 302);
    const db = env.DB.get(env.DB.idFromName('main'));

    if (p === '/api/db') {
      if (req.method === 'GET') { let nr = null; try { await db.ndaYamit2112(); nr = await db.ndaRes(); } catch (e) { nr = String(e && e.message || e); } let lf = null; try { lf = await db.lfOnce(); } catch (e) {} return json({ _nda: nr, _lf: lf, docs: await db.read() }); } // once-guarded; the TV polls this every minute
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      if (!await isAdmin(req, env)) return json({ error: 'unauthorized' }, 401);
      const b = await req.json().catch(() => null);
      if (!b) return json({ error: 'bad json' }, 400);
      if (b.op === 'pullNetlify') { // one-time migration: copy everything from the old Netlify site
        const src = await fetch('https://derech-eretz-scoreboard-1l72.netlify.app/api/db').then(r => r.json());
        return json(await db.write({ op: 'import', docs: src.docs || {} }));
      }
      const r = await db.write(b);
      return json(r, r.error ? 400 : 200);
    }
    { const cm = /^\/cal\/(\d{6,12})\.ics$/.exec(p); if (cm) { const t = await db.icsFor(cm[1]); return t ? new Response(t, { headers: { 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="meeting.ics"' } }) : new Response('not found', { status: 404 }); } }
    if (p.startsWith('/api/robot-file/')) { // the robot's self-update (repo private from 22.12) – only the robot, only its 2 files
      if (!(await robotOk(req.headers.get('x-robot'), env, db))) return json({ error: 'unauthorized' }, 401);
      const f = p.slice(16); if (!['bambi.mjs', 'run.ps1'].includes(f)) return json({ error: 'nope' }, 404);
      const r = await fetch(`https://api.github.com/repos/hyj5gmpkzw-dotcom/scoreboard/contents/robot/${f}?ref=main`, { headers: { accept: 'application/vnd.github.raw', 'user-agent': 'scoreboard', ...(env.GH_TOKEN ? { authorization: 'Bearer ' + env.GH_TOKEN } : {}) } });
      if (!r.ok) { await db.setKV({ key: 'robot:file', value: { f, at: new Date().toISOString(), err: r.status } }).catch(() => {}); return json({ error: 'github ' + r.status }, 502); } const body = await r.arrayBuffer(); if (body.byteLength < 1000) return json({ error: 'short' }, 502);
      await db.setKV({ key: 'robot:file', value: { f, at: new Date().toISOString(), n: body.byteLength } }).catch(() => {});
      return new Response(body, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
    }
    if (p === '/api/tvping') { // the TV / board pages report what they see (22.12: board blank on the TV, fine elsewhere)
      const q = Object.fromEntries(url.searchParams); q.ua = String(req.headers.get('user-agent') || '').slice(0, 120); q.at = new Date().toISOString(); q.ref = String(req.headers.get('referer') || '').slice(0, 80);
      await db.tvPing(q); return json({ ok: true });
    }
    if (p === '/api/peek' && env.ADMIN_CODE && url.searchParams.get('code') === env.ADMIN_CODE) { // temporary read-only view for the 16.12 catch-up (robot was down 10:31–15:16)
      return json(await db.peek(url.searchParams.get('what') || 'conv', url.searchParams.get('since') || ''));
    }
    if (p === '/api/login') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      const b = await req.json().catch(() => ({}));
      if (!env.ADMIN_CODE || String(b.code || '') !== env.ADMIN_CODE) { await new Promise(r => setTimeout(r, 800)); return json({ ok: false }, 401); }
      return json({ token: await tokenFor(env, env.ADMIN_CODE) });
    }
    if (p === '/api/ingest') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      if (!(await robotOk(req.headers.get('x-robot'), env, db))) return json({ error: 'unauthorized' }, 401);
      const b = await req.json().catch(() => null);
      const r = await db.ingest(b);
      return json(r.body, r.status);
    }
    { const m = /^\/s\/([a-z0-9]{22})(?:\/(doc|id([12])\.jpg))?$/.exec(p); // our own NDA signing (15.12)
      if (m && req.method === 'GET') {
        const E = await import('./esign.mjs'), rec = await db.signGet(m[1]), H = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
        if (!m[2]) return new Response(E.signPageHtml(rec, url.origin), { headers: H });
        if (!rec || rec.status !== 'signed' || url.searchParams.get('k') !== rec.k) return new Response('not found', { status: 404 });
        if (m[2] === 'doc') return new Response(E.signedDocHtml(rec), { headers: H });
        const d = await db.signImg(m[1], m[3]); if (!d) return new Response('not found', { status: 404 });
        return new Response(Uint8Array.from(atob(d.split(',')[1]), c => c.charCodeAt(0)), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store' } });
      }
    }
    { const m = /^\/api\/sign\/([a-z0-9]{22})$/.exec(p);
      if (m && req.method === 'POST') { const b = await req.json().catch(() => null); const r = await db.signSubmit(m[1], b, { ip: req.headers.get('cf-connecting-ip') || '', ua: req.headers.get('user-agent') || '', country: req.cf?.country || '' }, url.origin); return json(r, r.ok ? 200 : 400); }
    }
    if (p === '/api/2sign-cb') { const form = Object.fromEntries(new URLSearchParams(await req.text().catch(() => ''))); const r = await db.twosignCb(url.searchParams.get('k') || '', form); return new Response('OK', { status: r.ok === false && !form.taskGuid ? 400 : 200 }); }
    if (p === '/api/board-image') { // robot uploads the 20:00 board screenshot
      if (!(await robotOk(req.headers.get('x-robot'), env, db))) return json({ error: 'unauthorized' }, 401);
      const date = url.searchParams.get('date') || '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: 'date' }, 400);
      if (url.searchParams.get('kind') === 'file') { const r = await waSendFile(env, url.searchParams.get('to') || '', new Uint8Array(await req.arrayBuffer()), url.searchParams.get('name') || 'doc.pdf', url.searchParams.get('cap') || ''); return json(r, r.ok ? 200 : 400); }
      const r = url.searchParams.get('kind') === 'cal' ? await db.calImage(date, new Uint8Array(await req.arrayBuffer()), url.searchParams.get('to') || '') : await db.boardImage(date, new Uint8Array(await req.arrayBuffer()), url.searchParams.get('adhoc') === '1');
      return json(r, r.ok ? 200 : 400);
    }
    if (p === '/api/bambi-jobs') { // robot: GET pending meeting jobs (?peek=1 only counts), POST a result
      if (!(await robotOk(req.headers.get('x-robot'), env, db))) return json({ error: 'unauthorized' }, 401);
      if (req.method === 'GET' && !req.headers.get('x-robot-host') && url.searchParams.get('peek') !== '1') return json({ jobs: [] }); // 30.12: an OLD robot (old computer, no self-update) kept taking jobs and failing them – it gets nothing
      if (req.method === 'GET') return json(await db.bambiJobs(url.searchParams.get('peek') === '1'));
      if (url.searchParams.get('shot')) return json(await db.bambiShot(url.searchParams.get('shot'), new Uint8Array(await req.arrayBuffer())));
      const b = await req.json().catch(() => null);
      if (b) b.by = (req.headers.get('x-robot-host') || 'OLD') + '/' + (req.headers.get('cf-connecting-ip') || '').slice(-6); // 29.12: which robot answered
      return json(b && b.id ? await db.bambiJobDone(b) : { error: 'bad body' });
    }
    if (p === '/api/wa-in') { // Green API webhook
      if (!(await robotOk(url.searchParams.get('k'), env, db))) return json({ error: 'unauthorized' }, 401);
      const b = await req.json().catch(() => null);
      try { await db.waIn(b); } catch (e) {}
      return json({ ok: true });
    }
    if (p === '/api/wa') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      if (!await isAdmin(req, env)) return json({ error: 'unauthorized' }, 401);
      const b = await req.json().catch(() => ({}));
      if (b.status) return json({ configured: !!(env.GREEN_ID && env.GREEN_TOKEN) });
      if (b.groups) { const r = await fetch(`${greenBase(env)}/getChats/${env.GREEN_TOKEN}`); const j = await r.json().catch(() => []); return json((Array.isArray(j) ? j : []).filter(c => String(c.id || '').endsWith('@g.us')).map(c => ({ id: c.id, name: c.name || c.subject || '' }))); }
      if (b.leadsFix && Array.isArray(b.leadsFix)) { const out = []; for (const x of b.leadsFix) { const by = {}; for (const r of x.rows || []) by[r.rep] = (by[r.rep] || 0) + 1; const all0 = await db.all(), ent = all0['days/' + x.date]?.entries || {}, old = Object.keys(ent).filter(id => ent[id]?.leads != null).map(id => all0['reps/' + id]?.name).filter(Boolean); const names = [...new Set([...(x.names || []), ...Object.keys(by), ...old])]; const r = await db.ingest({ date: x.date, time: '23:00', activity: names.map(n => ({ name: n, leads: by[n] || 0 })), leadsList: { date: x.date, rows: x.rows } }); out.push([x.date, r.status]); } return json(out); }
      if (b.history) { const docs = await db.all(), r0 = docs['reps/' + b.history.rep], chatId = b.history.chat || (r0 && waChat(r0.phone)); const r = await fetch(`${greenBase(env)}/getChatHistory/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId, count: b.history.count || 100 }) }); return json({ chatId, name: r0?.name, msgs: await r.json().catch(() => null) }); }
      if (b.say && b.say.rep && b.say.text) { const r0 = (await db.read())['reps/' + b.say.rep]; if (!r0?.phone) return json({ ok: false, error: 'no rep' }, 400); return json(await waSend(env, r0.phone, String(b.say.text).slice(0, 3000))); }
      if (typeof b.signBase === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(b.signBase)) { await db.setSignBase(b.signBase); return json({ ok: true }); }
      if (b.job && ['calshot', 'cancel', 'move-task', 'client-file', 'cal-range', 'open-tasks'].includes(b.job.action)) { await db.queueJob(b.job); return json({ ok: true }); }
      if (b.job && b.job.action === 'agent-tasks') { await db.queueJob(b.job); return json({ ok: true }); }
      if (b.cron) return json(await db.cron());
      if (b.schedLog) return json(await db.schedLog());
      if (b.debug) return json(await db.waDebug());
      if (b.jobPatch) return json(await db.jobPatch(b.jobPatch));
      if (b.setConv && /^\d+@c\.us$/.test(b.setConv.chat || '')) return json(await db.setConv(b.setConv));
      if (b.buttons && b.buttons.to) { const x = b.buttons; const r = await fetch(`${greenBase(env)}/sendInteractiveButtonsReply/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId: waChat(x.to), ...(x.header ? { header: x.header } : {}), body: x.body, ...(x.footer ? { footer: x.footer } : {}), buttons: x.buttons }) }); return json({ status: r.status, r: await r.text() }); }
      if (b.replay && /^\d+@c\.us$/.test(b.replay.chat || '') && b.replay.text) { await db.waIn({ typeWebhook: 'incomingMessageReceived', idMessage: 'replay' + Date.now(), senderData: { chatId: b.replay.chat, sender: b.replay.chat }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: b.replay.text } } }); return json({ ok: true }); }
      if (b.setKV) return json(await db.setKV(b.setKV));
      if (b.getKV) return json(await db.getKV(b.getKV));
      if (b.gasTest) return json(await db.gasTest(b.gasTest));
      if (b.twosignTest) return json(await db.twosignTest());
      if (b.green && /^(getStateInstance|getSettings|lastIncomingMessages|getWaSettings)$/.test(b.green)) { const base = (env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, ''); const r = await fetch(`${base}/waInstance${env.GREEN_ID}/${b.green}/${env.GREEN_TOKEN}${b.green === 'lastIncomingMessages' ? '?minutes=60' : ''}`); const t = await r.text(); return json({ status: r.status, body: t.slice(0, 6000) }); }
      if (b.setWebhook) { // point Green API's incoming-message webhook at this site
        const base = (env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, '');
        const r = await fetch(`${base}/waInstance${env.GREEN_ID}/setSettings/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ webhookUrl: url.origin + '/api/wa-in?k=' + env.ROBOT_TOKEN, incomingWebhook: 'yes', outgoingWebhook: 'no', outgoingMessageWebhook: 'no', outgoingAPIMessageWebhook: 'no', stateWebhook: 'no' }) });
        return json({ status: r.status, body: await r.text() });
      }
      const r = await waSend(env, b.to, String(b.text || '').slice(0, 4000));
      return json(r, r.ok ? 200 : 400);
    }
    if (p === '/api/ocr') return json({ error: 'זיהוי תמונות לא זמין בשרת הזה – הנתונים מגיעים מהרובוט.' }, 501);
    if (p.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(req);
  }
};
