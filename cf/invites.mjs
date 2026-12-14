// Client invitations: after every new office meeting a coordinator sets in Bambi, Johnny WhatsApps the client,
// tells the coordinator, reminds the client at 19:00 the evening before, and handles the client's answers
// (confirm -> company group "אישר הגעה", cancel / move -> coordinator + group, nothing -> coordinator is told).
// Mode (store 'inv:mode'): 'test' (default: everything goes to Haim only), 'live', 'off'.

const DAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const dow = d => new Date(d + 'T12:00:00Z').getUTCDay();
const addD = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const fmtDay = d => `${DAYS[dow(d)]} ${d.slice(8, 10)}.${d.slice(5, 7)}`;
const firstName = s => { const w = String(s || '').replace(/&#0?39;/g, "'").trim().split(/\s+/)[0] || ''; return /^(טלפון|לקוח|ליד)$/.test(w) || /\d/.test(w) ? '' : w; };
const fmtPhone = p => { const d = String(p || '').replace(/\D/g, '').replace(/^972/, '0'); return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}` : d; };
const mobile = p => { const d = String(p || '').replace(/\D/g, '').replace(/^972/, '0'); return /^05\d{8}$/.test(d) ? d : ''; };
const hm = t => { const [h, m] = String(t || '0:0').split(':').map(Number); return h * 60 + m; };
const repFirst = r => String(r?.name || '').split(' ')[0];
const isFem = r => /^(ימית|מאי|מיכל)$/.test(repFirst(r)) || !!r?.female;

// Everyone involved: the coordinator + agents attached to the meeting.
export async function toParties(docs, inv, send, msg) {
  const ids = [...new Set([inv.repId, ...(inv.agents || [])])];
  for (const id of ids) { const ph = docs['reps/' + id]?.phone; if (ph) await send(ph, msg); }
}
const OFFICE = `במשרדינו שנמצאים ב:
מגדל H חג'ג' - My Tower
קומה 9
ח.מ דרך ארץ

יש לנו הסדר עם פנגו בחניון הצמוד לבניין, תביאו איתכם את הפתק.

לינק לוויז:
נסיעה עם Waze אל חניון בר כוכבא 2, בר כוכבא 2, בני ברק: https://waze.com/ul/hsv8y8`;

const kindOf = m => /זום|zoom/i.test(`${m.desc || ''} ${m.type || ''} ${m.loc || ''}`) ? 'zoom' : (String(m.loc || '').trim() || /בבית/.test(m.desc || '')) ? 'home' : 'office';
const ZOOM_NOLINK = 'את הקישור לזום נשלח לך לפני הפגישה 💻';
export function inviteText(m, rep, today) {
  const hi = m.first ? `היי ${m.first} 😇` : 'היי 😇', tail = [`הטלפון האישי של מתאם הפגישה שלך הוא: ${repFirst(rep)} ${fmtPhone(rep?.phone)}`, ...(m.date !== today ? ['☺️ אני אתזכר אותך ערב לפני הפגישה'] : [])];
  if (m.kind === 'home') return [hi, '', 'נקבעה לך פגישה בביתך', `ביום ${fmtDay(m.date)} בשעה ${m.time}`, 'נציג מטעם ח.מ דרך ארץ יגיע אליך.', '', 'רק כדי לוודא שהכל מדויק – מה הכתובת המלאה שלך? (עיר, רחוב, מספר בית וקומה) 🏠', '', ...tail].join('\n');
  if (m.kind === 'zoom') return [hi, '', 'נקבעה לך פגישת זום עם ח.מ דרך ארץ', `ביום ${fmtDay(m.date)} בשעה ${m.time}`, '', m.zoom || ZOOM_NOLINK, '', ...tail].join('\n');
  const L = [hi, '', 'נקבעה לך פגישה', `ביום ${fmtDay(m.date)} בשעה ${m.time}`, '', OFFICE, '', `הטלפון האישי של מתאם הפגישה שלך הוא: ${repFirst(rep)} ${fmtPhone(rep?.phone)}`];
  if (m.date !== today) L.push('☺️ אני אתזכר אותך ערב לפני הפגישה');
  return L.join('\n');
}
export function reminderText(m, rep) {
  if (m.kind === 'home') return [m.first ? `היי ${m.first} 😇` : 'היי 😇', '', `תזכורת: מחר, יום ${fmtDay(m.date)}, בשעה ${m.time} נציג מטעם ח.מ דרך ארץ מגיע אליך הביתה 🏠`, '', `הטלפון של מתאם הפגישה שלך: ${repFirst(rep)} ${fmtPhone(rep?.phone)}`, '', 'נשמח שתאשר/י 👍'].join('\n');
  if (m.kind === 'zoom') return [m.first ? `היי ${m.first} 😇` : 'היי 😇', '', `תזכורת: מחר, יום ${fmtDay(m.date)}, בשעה ${m.time} פגישת הזום שלנו 💻`, '', m.zoom || ZOOM_NOLINK, '', `הטלפון של מתאם הפגישה שלך: ${repFirst(rep)} ${fmtPhone(rep?.phone)}`, '', 'נשמח שתאשר/י 👍'].join('\n');
  return [m.first ? `היי ${m.first} 😇` : 'היי 😇', '', `תזכורת: מחר, יום ${fmtDay(m.date)}, בשעה ${m.time} נפגשים`, '', OFFICE, '', `הטלפון של מתאם הפגישה שלך: ${repFirst(rep)} ${fmtPhone(rep?.phone)}`, '', 'נשמח שתאשר/י הגעה 👍'].join('\n');
}

// Office meeting? (home: address in the meeting's location / "בבית", zoom: "זום")
const notOffice = m => !!String(m.loc || '').trim() || /בבית|בית הלקוח|זום|zoom/i.test(`${m.desc || ''} ${m.type || ''}`);

// Called after every robot ingest and from the cron. Sends invites for meetings that appeared since the last scan.
export async function scanNewMeetings({ docs, st, send, owner, checkWa }) {
  const mode = (await st.get('inv:mode')) || 'test'; if (mode === 'off') return;
  const now = ilNowLocal(), today = now.date, seen = (await st.get('inv:seen')) || {}, boot = !(await st.get('inv:boot'));
  const reps = Object.fromEntries(Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, r]) => [k.slice(5), { ...r, id: k.slice(5) }]));
  const cfg = docs['config/main'] || {}, mgrs = [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone].map(mobile).filter(Boolean);
  let changed = false;
  for (let d = today; d <= addD(today, 30); d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) {
    if (!m.taskId || seen[m.taskId]) continue;
    seen[m.taskId] = today; changed = true;
    if (boot || m.canc || m.arr === 1) continue; // first run: only remember what is already there
    if (d === today && hm(m.time) <= hm(now.time) + 60) continue; // too late to invite
    const rep = reps[m.rep], ph = mobile(m.phone);
    if (!rep || (ph && mgrs.includes(ph))) continue;
    const inv = { taskId: m.taskId, phone: ph, client: m.client, first: firstName(m.client), date: d, time: m.time, repId: rep.id, agents: (m.users || []).filter(u => u !== rep.id), clientId: m.clientId || '', kind: kindOf(m), loc: m.loc || '', zoom: (await st.get('zoom:link')) || '', sentAt: Date.now(), mode };
    const text = inviteText(inv, rep, today);
    if (mode === 'live') {
      let wa = !!ph; if (wa && checkWa) wa = await checkWa(ph).catch(() => true);
      const r = wa ? await send(ph, text) : { ok: false };
      inv.noWa = !r?.ok; await st.put('inv:' + m.taskId, inv); if (ph) await st.put('inv:chat:' + ph, m.taskId);
      if (r?.ok && rep.phone) await send(rep.phone, `✅ שלחתי ל${m.client} זימון בוואטסאפ לפגישה ב${fmtDay(d)} בשעה ${m.time}.`);
      if (inv.noWa && !m.clientId) await noChannel(docs, inv, send);
      if (m.clientId) { const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + m.taskId.slice(-3), status: 'pending', at: new Date().toISOString(), action: 'client-email', clientId: m.clientId, taskId: m.taskId }); await st.put('bambi:jobs', jobs.slice(-200)); }
    } else {
      await st.put('inv:' + m.taskId, inv);
      await send(owner, `🧪 *זימון לדוגמה* (טסט – לא נשלח ללקוח)\nלקוח: ${m.client} ${fmtPhone(ph)} · מתאם: ${repFirst(rep)}\n────────\n${text}\n────────\nלהפעלה אמיתית כתוב: *הפעל זימונים*`);
    }
  }
  if (changed) { for (const [k, v] of Object.entries(seen)) if (v < addD(today, -45)) delete seen[k]; await st.put('inv:seen', seen); }
  if (boot) await st.put('inv:boot', Date.now());
}

// Every cron tick: 19:00 reminder for tomorrow + "client didn't answer" to the coordinator; same-day: 2h before.
export async function inviteTicks({ docs, st, send }) {
  const mode = (await st.get('inv:mode')) || 'test'; if (mode !== 'live') return;
  const { date: today, time } = ilNowLocal(), tomorrow = addD(today, 1);
  const reps = Object.fromEntries(Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, r]) => [k.slice(5), r]));
  const list = await st.list({ prefix: 'inv:' });
  for (const [k, inv] of list) {
    if (!/^inv:\d+$/.test(k) || !inv || inv.mode !== 'live' || inv.done) continue;
    const cal = (docs['days/' + inv.date]?.cal || []).find(m => m.taskId === inv.taskId);
    if (inv.date < today || cal?.canc) { inv.done = true; await st.put(k, inv); continue; }
    const rep = reps[inv.repId] || {};
    if (inv.date === tomorrow && time >= '19:00' && !inv.reminded) {
      inv.reminded = Date.now(); await send(inv.phone, reminderText(inv, rep));
      if (!inv.conf) await toParties(docs, inv, send, `⏳ ${inv.client} (מחר ${inv.time}) עדיין לא אישר/ה הגעה – לא בוואטסאפ ולא במייל. כדאי לוודא 🙏`);
      await st.put(k, inv);
    }
    if (inv.date === today && !inv.conf && !inv.sameDayAlert && hm(inv.time) - hm(time) <= 120 && hm(inv.time) > hm(time) && rep.phone && !inv.reminded) {
      inv.sameDayAlert = Date.now(); await toParties(docs, inv, send, `⏳ ${inv.client} (היום ${inv.time}) לא אישר/ה הגעה לזימון. כדאי לוודא 🙏`); await st.put(k, inv);
    }
  }
}

// A WhatsApp from a client who got an invite. Returns true when handled.
const CONFIRM = /^(\s*[\p{Extended_Pictographic}❤️‍]+\s*)+$|אגיע|נגיע|מגיע|מגיעה|טוב|בסדר|מאשר|מאשרת|סגור|אוקי|אוקיי|ok|תודה|נתראה|מעולה|👍|❤/iu;
const CANCEL = /לבטל|ביטול|לא אגיע|לא נגיע|לא מגיע|לא יכול|לא יכולה|לא אוכל|לא תיאמו|לא קבעתי|לא ביקשתי|להזיז|לדחות|לשנות|יום אחר|שעה אחרת|תאריך אחר|לא מתאים|לא רלוונטי|לא מעוניין|לא מעוניינת/;
export async function clientReply({ docs, st, send, chat, text, md, waGroup }) {
  const ph = mobile(String(chat).replace(/@c\.us$/, '')); if (!ph) return false;
  const tid = await st.get('inv:chat:' + ph); if (!tid) return false;
  const inv = await st.get('inv:' + tid); if (!inv || inv.mode !== 'live' || inv.date < ilNowLocal().date) return false;
  const rep = docs['reps/' + inv.repId] || {}, who = `${inv.client}`, when = `ליום ${fmtDay(inv.date)} בשעה ${inv.time}`;
  const t = String(text || '').trim(), email = (t.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/) || [])[0];
  if (email) {
    inv.email = email; await st.put('inv:' + tid, inv);
    const q = (await st.get('inv:emailq')) || []; q.push({ taskId: tid, email, at: Date.now() }); await st.put('inv:emailq', q.slice(-100));
    const er = await emailInvite(st, inv, rep);
    await send(ph, er?.ok ? 'תודה! 🙏 שלחתי לך זימון מסודר למייל.' : 'תודה! 🙏 אוציא לך זימון מסודר למייל.'); return true;
  }
  const isReaction = md?.typeMessage === 'reactionMessage';
  if (inv.kind === 'home' && !inv.addr && t.length >= 6 && /\d/.test(t) && /[\u0590-\u05FFa-z]{2,}/i.test(t) && !CANCEL.test(t)) { // the client's address
    inv.addr = t.slice(0, 200); inv.conf = inv.conf || Date.now(); await st.put('inv:' + tid, inv); await markConfirmed(st, inv);
    await toParties(docs, inv, send, `🏠 ${who} (${when}) שלח/ה כתובת: "${inv.addr}"\nבתיק רשום: ${inv.loc || '—'}\n${inv.loc ? 'תבדקו שזה תואם 🙏' : 'אין כתובת בתיק – כדאי לעדכן 🙏'}`);
    if (waGroup) await send(waGroup, `✅ *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}, בבית הלקוח) אישר/ה הגעה ושלח/ה כתובת – אין צורך לוודא שוב 😇`);
    await send(ph, 'תודה! 🙏 רשמתי את הכתובת. נתראה 😇'); return true;
  }
  if (CANCEL.test(t)) {
    inv.change = t.slice(0, 300); await st.put('inv:' + tid, inv);
    await send(ph, 'קיבלתי 🙏 אני מעדכן את המתאם, ומהחברה יחזרו אליך לתיאום מחדש 😇');
    const msg = `🔄 *חמ דרך ארץ עדכונים:* התיאום של ${repFirst(rep)} בשם ${who} ${when} ביקש: "${t.slice(0, 300)}"`;
    await toParties(docs, inv, send, msg); if (waGroup) await send(waGroup, msg);
    return true;
  }
  if (isReaction || CONFIRM.test(t)) {
    const first = !inv.conf; inv.conf = Date.now(); await st.put('inv:' + tid, inv);
    if (first) {
      await markConfirmed(st, inv);
      if (waGroup) await send(waGroup, `✅ *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}) אישר/ה הגעה בוואטסאפ – אין צורך לוודא שוב 😇`);
      if (!inv.email && !inv.askedEmail) { inv.askedEmail = Date.now(); await st.put('inv:' + tid, inv); await send(ph, 'מעולה, נתראה! 😇\nאני רואה שלא הוצאתי לך זימון במייל 🤓\nאשמח אם תשלח/י לי לפה את המייל שלך ואוציא לנו זימון מסודר'); }
      else if (!isReaction) await send(ph, 'מעולה, נתראה! 😇');
    }
    return true;
  }
  // anything else -> the coordinator
  await toParties(docs, inv, send, `📩 ${who} (${when}) כתב/ה לג׳וני: "${t.slice(0, 400)}"\nמי שמתאם/ת – לחזור אליו/ה בבקשה 🙏`);
  await send(ph, 'תודה! 🙏 העברתי למתאם הפגישה שלך והוא יחזור אליך.');
  return true;
}

async function markConfirmed(st, inv) {
  const k = 'doc:days/' + inv.date, day = await st.get(k); if (!day?.cal) return;
  const m = day.cal.find(x => x.taskId === inv.taskId); if (!m) return;
  m.conf = 1; await st.put(k, day);
}

function ilNowLocal() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}

// ---- E-mail invites through the Apps Script web app of info@hmde.co.il (url + token kept in storage key 'gas') ----
export async function gasCall(st, body) {
  const g = await st.get('gas'); if (!g?.url || !g?.token) return { ok: false, error: 'mail not connected' };
  try { const r = await fetch(g.url, { method: 'POST', redirect: 'follow', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ ...body, token: g.token }) }); const t = await r.text(); try { return JSON.parse(t); } catch { return { ok: false, error: 'bad answer ' + r.status + ' ' + t.slice(0, 80) }; } }
  catch (e) { return { ok: false, error: e.message }; }
}
const ilOffset = d => { const n = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', timeZoneName: 'shortOffset' }).formatToParts(new Date(d + 'T12:00:00Z')).find(x => x.type === 'timeZoneName')?.value || 'GMT+2'; const h = +(/GMT([+-]\d+)/.exec(n) || [0, 2])[1]; return (h >= 0 ? '+' : '-') + String(Math.abs(h)).padStart(2, '0') + ':00'; };
export async function noChannel(docs, inv, send) {
  const rep = docs['reps/' + inv.repId] || {}, g = (docs['config/main'] || {}).waGroup;
  const msg = `⚠️ *חמ דרך ארץ עדכונים:* לא הצלחתי לשלוח זימון ל${inv.client}${inv.phone ? ' ' + fmtPhone(inv.phone) : ''} (התיאום של ${repFirst(rep)}, ${fmtDay(inv.date)} ${inv.time}) – אין לו וואטסאפ ואין מייל בתיק. צריך לוודא הגעה טלפונית 🙏`;
  await toParties(docs, inv, send, msg); if (g) await send(g, msg);
}
export async function emailInvite(st, inv, rep) {
  if (!inv.email || inv.gasId) return null;
  const start = `${inv.date}T${inv.time}:00${ilOffset(inv.date)}`;
  if (inv.kind === 'home' || inv.kind === 'zoom') { const r2 = await gasCall(st, { action: 'invite', email: inv.email, start, title: inv.kind === 'zoom' ? 'פגישת זום – ח.מ דרך ארץ' : 'פגישה בביתך – ח.מ דרך ארץ', location: inv.kind === 'zoom' ? (inv.zoom || 'זום') : (inv.addr || inv.loc || 'בבית הלקוח'), description: `${inv.kind === 'zoom' ? (inv.zoom || ZOOM_NOLINK) : 'נציג מטעם ח.מ דרך ארץ יגיע אליך.'}\nמתאם הפגישה: ${repFirst(rep)} ${fmtPhone(rep?.phone)}\n\nנשמח שתאשר/י את הזימון 🙏` }); if (r2.ok) { inv.gasId = r2.id; inv.emailSent = Date.now(); await st.put('inv:' + inv.taskId, inv); } return r2; }
  const r = await gasCall(st, { action: 'invite', email: inv.email, start, title: 'פגישה במשרדי ח.מ דרך ארץ', description: `נקבעה לך פגישה במשרדינו – מגדל H חג'ג' (My Tower), קומה 9, בני ברק.\nיש לנו הסדר עם פנגו בחניון הצמוד לבניין – תביאו את הפתק.\nוויז: https://waze.com/ul/hsv8y8\nמתאם הפגישה: ${repFirst(rep)} ${fmtPhone(rep?.phone)}\n\nנשמח שתאשר/י את הזימון 🙏` });
  if (r.ok) { inv.gasId = r.id; inv.emailSent = Date.now(); await st.put('inv:' + inv.taskId, inv); }
  return r;
}
// Called from the cron: e-mails waiting to be invited + answers to e-mail invites.
export async function emailTicks({ docs, st, send, waGroup }) {
  const mode = (await st.get('inv:mode')) || 'test'; if (mode !== 'live' || !(await st.get('gas'))) return;
  const list = await st.list({ prefix: 'inv:' }), today = ilNowLocal().date, pend = [];
  for (const [k, inv] of list) {
    if (!/^inv:\d+$/.test(k) || !inv || inv.mode !== 'live' || inv.done || inv.date < today) continue;
    const rep = docs['reps/' + inv.repId] || {};
    if (inv.email && !inv.gasId) { await emailInvite(st, inv, rep); continue; }
    if (inv.gasId && !inv.conf && !inv.emailNo) pend.push(inv);
  }
  if (!pend.length) return;
  const r = await gasCall(st, { action: 'status', ids: pend.map(x => x.gasId) }); if (!r.ok) return;
  for (const inv of pend) {
    const s = String(r.status?.[inv.gasId] || ''), rep = docs['reps/' + inv.repId] || {}, when = `ליום ${fmtDay(inv.date)} בשעה ${inv.time}`;
    if (s === 'YES') { inv.conf = Date.now(); await st.put('inv:' + inv.taskId, inv); await markConfirmed(st, inv); if (waGroup) await send(waGroup, `✅ *חמ דרך ארץ עדכונים:* ${inv.client} (${repFirst(rep)}, ${when}) אישר/ה הגעה במייל – אין צורך לוודא שוב 😇`); }
    if (s === 'NO') { inv.emailNo = Date.now(); await st.put('inv:' + inv.taskId, inv); const msg = `🔄 *חמ דרך ארץ עדכונים:* ${inv.client} (התיאום של ${repFirst(rep)}, ${when}) דחה/תה את הזימון במייל.`; await toParties(docs, inv, send, msg); if (waGroup) await send(waGroup, msg); }
  }
}
