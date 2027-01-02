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
let st0 = null; export const setFocusStore = st => { st0 = st; };
export async function toParties(docs, inv, send, msg) {
  const ids = [...new Set([inv.repId, ...(inv.agents || [])])];
  for (const id of ids) { const ph = docs['reps/' + id]?.phone; if (ph) { await send(ph, msg); try { if (st0) await st0.put('focus:' + mobile(ph), { taskId: inv.taskId, client: inv.client, date: inv.date, time: inv.time, at: Date.now() }); } catch (e) {} } }
}
// לפקדה ישראל (Haim 27.12) – sister company at the same office. LF = its logo on top, LF0 = its name only (no image)
export const LF = '[[lefkada]]', LF0 = '[[lefkada-]]';
const lfk = m => m?.brand === 'lefkada', co = m => lfk(m) ? 'לפקדה ישראל' : 'ח.מ דרך ארץ';
const place = m => lfk(m) ? ['📍 מגדל H חג׳ג׳ (My Tower), קומה 9, בר כוכבא 4, בני ברק', ...PLACE.office.slice(1)] : PLACE.office;
const OFFICE = `במשרדינו שנמצאים ב:
מגדל H חג'ג' - My Tower
קומה 9
ח.מ דרך ארץ

יש לנו הסדר עם פנגו בחניון הצמוד לבניין, תביאו איתכם את הפתק.

לינק לוויז:
נסיעה עם Waze אל חניון בר כוכבא 2, בר כוכבא 2, בני ברק: https://waze.com/ul/hsv8y86n68`;

export const kindOf = m => (m.zoom || /זום|zoom/i.test(`${m.desc || ''} ${m.type || ''} ${m.loc || ''}`)) ? 'zoom' : (m.home || String(m.loc || '').trim() || /בבית/.test(m.desc || '')) ? 'home' : 'office';
const ZOOM_NOLINK = 'את הקישור לזום נשלח לך לפני הפגישה 💻';
const fullDay = d => `${DAYS[dow(d)]} | ${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
// Agents show as "מנהל/ת הפרויקט" (more weight with the client); Golan calls himself אלאור (Haim 17.12)
const AGENTS = ['ימית', 'שמוליק', 'יאשה', 'בן בן'], SHOW = { 'גולן': 'אלאור' };
const isAgentRep = rep => AGENTS.some(a => a.includes(' ') ? String(rep?.name || '').startsWith(a) : repFirst(rep) === a);
const coordLine = rep => `📞 ${isAgentRep(rep) ? (isFem(rep) ? 'מנהלת הפרויקט' : 'מנהל הפרויקט') : (isFem(rep) ? 'מתאמת' : 'מתאם') + ' הפגישה'} | ${SHOW[repFirst(rep)] || repFirst(rep)}: ${fmtPhone(rep?.phone)}`;
const PLACE = {
  office: ['📍 מגדל H חג׳ג׳ (My Tower), קומה 9, בני ברק', '🅿️ חניה בהסדר פנגו – חניון בר כוכבא 2 (לשמור את פתק החניה)', '', '🚗 ניווט ב-Waze:', 'https://waze.com/ul/hsv8y86n68'],
};
// Haim's template (14.12)
const BTNS = ['', 'נשמח שתאשר/י הגעה 👇', '1. ✅ מאשר הגעה', '2. 📞 שיחזרו אליי']; // Haim 23.12: never offer a change of date
export function inviteText(m, rep, today) {
  const hi = m.first ? `היי ${m.first} 😇` : 'היי 😇';
  const head = lfk(m) ? `*${m.kind === 'zoom' ? 'פגישת הזום' : 'הפגישה'} שלך עם לפקדה ישראל נקבעה*` : m.kind === 'zoom' ? '*פגישת הזום שלך נקבעה לגבי הקרקע למגורים*' : m.kind === 'home' ? '*הפגישה שלך בביתך נקבעה לגבי הקרקע למגורים*' : '*הפגישה שלך נקבעה לגבי הקרקע למגורים*';
  const L = [hi, '', `📅 ${head}`, `🗓️ יום ${fullDay(m.date).replace(' | ', ' ')}`, `🕐 *${m.time}*`];
  if (m.kind === 'home') L.push('🏠 ', `נציג מטעם ${co(m)} יגיע אליך.`, 'רק כדי לוודא שהכל מדויק – מה הכתובת המלאה שלך? (עיר, רחוב, מספר בית וקומה)');
  else if (m.kind === 'zoom') L.push('💻 ', m.zoom || ZOOM_NOLINK);
  else L.push(...place(m));
  L.push('', coordLine(rep));
  if (m.date !== today) L.push('', '🔔 נשלח לך תזכורת בערב שלפני הפגישה');
  if (m.kind !== 'home') L.push(...BTNS);
  return L.join('\n');
}
export function reminderText(m, rep, confirmed) { // confirmed (Haim 23.12): a thank-you, the details and the parking navigation only – no buttons, no options
  const hi = m.first ? `היי ${m.first} 😇` : 'היי 😇';
  const L = confirmed ? [`${m.first ? `היי ${m.first}` : 'היי'}, שמחים שאישרת את הגעתך – נפגשים בקרוב 😇`, '', `🗓️ מחר, יום ${fullDay(m.date).replace(' | ', ' ')}`, `🕐 *${m.time}*`]
    : [hi, '', lfk(m) ? '🔔 *תזכורת: מחר נפגשים – לפקדה ישראל*' : '🔔 *תזכורת: מחר נפגשים לגבי הקרקע למגורים*', `🗓️ יום ${fullDay(m.date).replace(' | ', ' ')}`, `🕐 *${m.time}*`];
  if (m.kind === 'home') L.push('🏠 ', `נציג מטעם ${co(m)} יגיע אליך הביתה.`);
  else if (m.kind === 'zoom') L.push('💻 ', m.zoom || ZOOM_NOLINK);
  else L.push(...place(m));
  L.push('', coordLine(rep), ...(confirmed ? [] : BTNS));
  return L.join('\n');
}

// Office meeting? (home: address in the meeting's location / "בבית", zoom: "זום")
const notOffice = m => !!String(m.loc || '').trim() || /בבית|בית הלקוח|זום|zoom/i.test(`${m.desc || ''} ${m.type || ''}`);

// Called after every robot ingest and from the cron. Sends invites for meetings that appeared since the last scan.
export async function scanNewMeetings({ docs, st, send, owner, checkWa }) { await warLoad(st);
  const mode = (await st.get('inv:mode')) || 'test'; if (mode === 'off') return;
  const now = ilNowLocal(), today = now.date, seen = (await st.get('inv:seen')) || {}, boot = !(await st.get('inv:boot'));
  const reps = Object.fromEntries(Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, r]) => [k.slice(5), { ...r, id: k.slice(5) }]));
  const cfg = docs['config/main'] || {}, mgrs = [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone].map(mobile).filter(Boolean);
  let changed = false;
  for (let d = today; d <= addD(today, 30); d = addD(d, 1)) for (const m of docs['days/' + d]?.cal || []) {
    if (!m.taskId || seen[m.taskId]) continue;
    seen[m.taskId] = today; changed = true;
    if (boot || m.canc || m.arr === 1) continue; // first run: only remember what is already there
    const rep = reps[m.rep], ph = mobile(m.phone);
    { // the client already got an invite in Lefkada's name before the meeting was opened in Bambi -> this meeting takes it over, no second invite (Haim 27.12)
      const pid = ph && await st.get('inv:chat:' + ph), p = pid && await st.get('inv:' + pid);
      if (p?.prov && !p.done && p.date >= today) {
        const moved = p.date !== d || p.time !== m.time, inv = { ...p, taskId: m.taskId, client: m.client || p.client, date: d, time: m.time, repId: rep?.id || p.repId, agents: (m.users || []).filter(u => u !== (rep?.id || p.repId)), clientId: m.clientId || '', kind: kindOf(m), loc: m.loc || '', zoom: (await st.get('zoom:link')) || '' };
        delete inv.prov; if (moved) { delete inv.conf; delete inv.reminded; delete inv.nudged; delete inv.sameDayAlert; delete inv.atTime; inv.sentAt = Date.now(); }
        p.done = true; await st.put('inv:' + pid, p); await st.put('inv:' + m.taskId, inv); await st.put('inv:chat:' + ph, m.taskId);
        if (moved) await send(ph, LF0 + `🔄 *עדכון לפגישה שלך עם לפקדה ישראל* 😇\nהפגישה תתקיים ביום ${fmtDay(d)} *בשעה ${m.time}*.\n\nנשמח שתאשר/י הגעה 👇\n1. ✅ מאשר הגעה\n2. 📞 שיחזרו אליי`);
        else if (inv.conf) { try { await (await import('./confirm.mjs')).markConf(st, { ...m, date: d }, "ג'וני"); } catch (e) {} }
        const r2 = rep || reps[p.repId]; if (r2?.phone) await send(r2.phone, `🔗 הפגישה של *${inv.client}* (${fmtDay(d)} ${m.time}) נפתחה בבמבי וקושרה לזימון של לפקדה ישראל.\n${moved ? 'המועד שונה – שלחתי ללקוח עדכון ✅' : 'לא שלחתי ללקוח זימון נוסף 👍'}`);
        continue;
      }
    }
    if (d === today && hm(m.time) <= hm(now.time) + 60) continue; // too late to invite
    if (!rep || (ph && mgrs.includes(ph))) continue;
    const inv = { taskId: m.taskId, phone: ph, client: m.client, first: firstName(m.client), date: d, time: m.time, repId: rep.id, agents: (m.users || []).filter(u => u !== rep.id), clientId: m.clientId || '', kind: kindOf(m), loc: m.loc || '', zoom: (await st.get('zoom:link')) || '', sentAt: Date.now(), mode };
    if ((ph && await st.get('brand:' + ph) === 'lefkada') || /לפקדה|lefkada/i.test(`${m.desc || ''} ${m.type || ''}`)) inv.brand = 'lefkada';
    const text = warFits(inv) ? W.inviteText(inv, place(inv), coordLine(rep), SH) : inviteText(inv, rep, today);
    { // a second meeting for the same client at the same day+time (duplicate in Bambi) -> no second invite (Shmuel 17.12)
      const prevId = ph && await st.get('inv:chat:' + ph), prev = prevId && prevId !== m.taskId && await st.get('inv:' + prevId);
      const prevCal = prev && (docs['days/' + prev.date]?.cal || []).find(x => x.taskId === prev.taskId);
      if (prev && prev.date === d && prev.time === m.time && prevCal && !prevCal.canc) {
        inv.dupOf = prev.taskId; inv.conf = prev.conf; inv.reminded = prev.reminded; inv.done = true; await st.put('inv:' + m.taskId, inv);
        const msg = `⚠️ *כפילות בבמבי:* יש 2 פגישות ל*${m.client}* ב${fmtDay(d)} בשעה ${m.time}${prev.conf ? ' (כבר אישר/ה הגעה ✅)' : ''}.\nלא שלחתי זימון שני ללקוח 👍\nכדאי למחוק/לבטל את אחת מהן בבמבי 🙏`;
        if (rep.phone) await send(rep.phone, msg); for (const p of mgrs) await send(p, msg);
        continue;
      }
    }
    if (mode === 'live') {
      let wa = !!ph; if (wa && checkWa) wa = await checkWa(ph).catch(() => true);
      const r = wa ? await send(ph, (lfk(inv) ? LF : '[[brand]]') + text) : { ok: false }; // image on top (Haim 16.12)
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
let env0 = null;
let WAR = false, SH = '', W = null, WARDAY = ''; // מצב מלחמה (02.01.2027) – loaded from storage at the start of each flow
const warLoad = async st => { W = await import('./war.mjs'); const o = await st.get('war:on'); WAR = !!o; SH = await W.shelter(st); WARDAY = o?.at ? new Date(o.at + 2 * 36e5).toISOString().slice(0, 10) : ''; };
export const placeOf = m => place(m), coordOf = rep => coordLine(rep); // war preview
const warFits = inv => WAR && inv.kind === 'office' && !lfk(inv);
export async function inviteTicks({ docs, st, send, env }) { st0 = st; env0 = env; await warLoad(st);
  const mode = (await st.get('inv:mode')) || 'test'; if (mode !== 'live') return;
  const { date: today, time } = ilNowLocal(), tomorrow = addD(today, 1);
  const reps = Object.fromEntries(Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, r]) => [k.slice(5), r]));
  if (time >= '07:30' && time <= '21:30') for (const [k, p] of await st.list({ prefix: 'inv:mv:' })) { // Haim 22.12: no answer to the reschedule question -> "ממתינים לתגובתך" once (2h after)
    if (!p || p.nudged || Date.now() - p.at < 2 * 36e5 || Date.now() - p.at > 23 * 36e5) continue; const ph = k.slice(7);
    const opts = p.step === 'pick' ? `\n\n1. 🕙 ${p.slots[0]}\n2. 🕐 ${p.slots[1]}\n3. 🕓 ${p.slots[2]}` : `\n\n1. ✅ כן, להעביר\n2. 🔄 מועד אחר`;
    await send(ph, `ממתינים לתגובתך 🙏\nלהעביר את הפגישה ל*${heWhen(p.date, p.step === 'confirm' ? p.time : '')}*?${p.step === 'pick' ? '\nבאיזו שעה? 👇' : ''}${opts}`);
    p.nudged = Date.now(); p.at = Date.now() - 2 * 36e5; await st.put(k, p); }
  const list = await st.list({ prefix: 'inv:' });
  for (const [k, inv] of list) {
    if (!/^inv:\d+$/.test(k) || !inv || inv.mode !== 'live' || inv.done) continue;
    const cal = (docs['days/' + inv.date]?.cal || []).find(m => m.taskId === inv.taskId) || (inv.prov ? { taskId: inv.taskId, time: inv.time } : undefined); // prov = not in Bambi yet
    if (inv.date < today || cal?.canc) { inv.done = true; await st.put(k, inv); continue; }
    const rep = reps[inv.repId] || {};
    if (cal && /^\d{2}:\d{2}$/.test(cal.time || '') && cal.time !== inv.time && time >= '08:00' && time <= '21:00') { // the time was changed in Bambi -> tell the client (Pavel Titov 17.12)
      const old = inv.time; inv.time = cal.time; await st.put(k, inv);
      await send(inv.phone, `🔄 *עדכון לפגישה שלך* 😇\nהפגישה ביום ${DAYS[dow(inv.date)]} ${inv.date.slice(8, 10)}.${inv.date.slice(5, 7)} תתקיים *בשעה ${cal.time}* (במקום ${old}).\nנתראה! 🙏`);
      await toParties(docs, inv, send, `🔄 ${inv.client}: השעה בבמבי שונתה ${old} → ${cal.time} – שלחתי ללקוח/ה עדכון בווטסאפ ✅`);
    }
    if (WAR && (inv.postponed || inv.callReq)) continue; // war: a postponed meeting / a client waiting for a call gets no automatic messages
    if (warFits(inv) && inv.date === tomorrow && time >= '19:00' && !inv.reminded) { // war: the evening-before text (also to clients who already confirmed)
      inv.reminded = Date.now(); await st.put(k, inv); await send(inv.phone, WARDAY === today ? W.blastText(inv, SH, coordLine(rep)) : W.eveningText(inv, SH, coordLine(rep))); // the first evening: the special message (Haim's section 1)
      if (!inv.conf && !cal?.conf) await toParties(docs, inv, send, `⏳ ${inv.client} (מחר ${inv.time}) עדיין לא אישר/ה הגעה. שלחתי הודעת מצב מלחמה עם אפשרות לדחות 🙏`);
    }
    if (warFits(inv) && inv.date === today && time >= '08:00' && time <= '09:30' && inv.time > '09:30' && !inv.mornWar) { inv.mornWar = Date.now(); await st.put(k, inv); await send(inv.phone, W.morningText(inv, coordLine(rep))); }
    if (inv.date === tomorrow && time >= '19:00' && !inv.reminded) {
      const okd = !!(inv.conf || cal?.conf || await st.get('conf:' + inv.taskId)); inv.reminded = Date.now(); await send(inv.phone, (lfk(inv) ? (okd ? LF0 : LF) : okd ? '' : '[[brand]]') + reminderText(inv, rep, okd));
      if (!inv.conf) await toParties(docs, inv, send, `⏳ ${inv.client} (מחר ${inv.time}) עדיין לא אישר/ה הגעה – לא בוואטסאפ ולא במייל. כדאי לוודא 🙏`);
      await st.put(k, inv);
    }
    if (inv.verify && !inv.conf && !inv.vNudge && Date.now() - inv.sentAt >= 2 * 36e5 && cal && !cal.canc) { // one-off verify: coordinator alert 2h later
      inv.vNudge = Date.now(); await st.put(k, inv);
      if (rep.phone) await send(rep.phone, `⏳ ${inv.client} לא ${'הגיב/ה'} להודעת וידוא ההגעה ששלחתי לפני שעתיים (פגישה מחר ${inv.time}).\nכדאי ${isFem(rep) ? 'שתתקשרי' : 'שתתקשר'} לוודא שמגיע/ה 🙏`);
    }
    if (inv.date === today && hm(time) >= hm(inv.time) && !inv.atTime && cal && !cal.canc && cal.arr !== 1) { // meeting time: ask to mark arrival
      inv.atTime = Date.now(); await st.put(k, inv);
      if (rep.phone) await send(rep.phone, `אנא ${isFem(rep) ? 'עדכני' : 'עדכן'} סטטוס הגעת הלקוח ${inv.client} בבמבי 🤓 (פגישה ${inv.time})`);
    }
    if (!inv.conf && !inv.nudged && !inv.noWa && cal && !cal.canc && cal.arr !== 1 && workMins(inv.sentAt, Date.now()) >= 180 && dow(today) <= 4 && time >= '08:00' && time < '19:00' && (inv.date > today || hm(inv.time) > hm(time))) {
      inv.nudged = Date.now(); await st.put(k, inv);
      if (!inv.noGif) { if (!lfk(inv) && !(await fwdGif(env0, st0, inv.phone, 2))) await sendMedia(env0, inv.phone, STEP_GIF[2], 'step2.mp4'); await new Promise(r => setTimeout(r, 2500)); await sendOneButton(env0, inv.phone, '✅ אני מגיע/ה', '*ממתינים לאישור שלך* 🙏'); } // step 2: the GIF + one button, no text (Haim 20.12)
      if (rep.phone) await send(rep.phone, `${inv.client} לא הגיב/ה לזימון שלי בוואטסאפ או במייל (פגישה ${fmtDay(inv.date)} ${inv.time}).\nמציע לך להתקשר לוודא ${isFem({ name: inv.client }) ? '' : ''}שראה/תה את ההודעה ששלחו מהחברה, ושיסמן/תסמן שם שמגיע/ה או לייק 👍`);
    }
    if (inv.date === today && !inv.conf && !inv.sameDayAlert && hm(inv.time) - hm(time) <= 120 && hm(inv.time) > hm(time)) { // 2h before – every meeting, also those that got the evening alert
      inv.sameDayAlert = Date.now(); await toParties(docs, inv, send, `⏳ ${inv.client} (היום ${inv.time}) לא אישר/ה הגעה לזימון. כדאי לוודא 🙏`); await st.put(k, inv);
    }
  }
}

// A WhatsApp from a client who got an invite. Returns true when handled.
const CONFIRM = /^1$|^(\s*[\p{Extended_Pictographic}❤️‍]+\s*)+$|אגיע|נגיע|מגיע|מגיעה|טוב|בסדר|מאשר|מאשרת|סגור|אוקי|אוקיי|ok|תודה|נתראה|מעולה|👍|❤/iu;
const NOTREL = /לא\s*(רלוונטי|רלבנטי|רלונטי|מעוניי?ן|מתאים|צריך|רוצה)|כבר לא|לא בשבילי|אין צורך|לא תודה/; // 27.12: "כרגע לא רלבנטי תודה" was read as a confirmation
const CANCEL = /לבטל|ביטול|מבטל|מבטלת|אבטל|נבטל|לא אגיע|לא נגיע|לא מגיע|לא יכול|לא יכולה|לא אוכל|לא תיאמו|לא קבעתי|לא ביקשתי|להזיז|לדחות|לשנות|יום אחר|שעה אחרת|תאריך אחר|לא מתאים|לא רלוונטי|לא מעוניין|לא מעוניינת/;
const MOVE = /להזיז|לדחות|לשנות|יום אחר|שעה אחרת|תאריך אחר|מאוחר|מוקדם|במקום|אפשר ב|לקבוע ל|שבוע הבא|ביום (ראשון|שני|שלישי|רביעי|חמישי)|\d{1,2}[:.]\d{2}|בשעה/;
const HEDGE = /יש מצב|אולי|ייתכן|יתכן|לא בטוח|אדע|אעדכן/;
export async function clientReply({ env, docs, st, send, chat, text, md, waGroup }) { st0 = st; await warLoad(st);
  const ph = mobile(String(chat).replace(/@c\.us$/, '')); if (!ph) return false;
  const tid = await st.get('inv:chat:' + ph); if (!tid) return false;
  const inv = await st.get('inv:' + tid); if (!inv || inv.mode !== 'live' || inv.date < ilNowLocal().date) return false;
  const rep = docs['reps/' + inv.repId] || {}, who = `${inv.client}${lfk(inv) ? ' – לפקדה ישראל' : ''}`, when = `ליום ${fmtDay(inv.date)} בשעה ${inv.time}`;
  const t = String(text || '').trim(), email = (t.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/) || [])[0];
  if (email && !lfk(inv)) {
    inv.email = email; await st.put('inv:' + tid, inv);
    const q = (await st.get('inv:emailq')) || []; q.push({ taskId: tid, email, at: Date.now() }); await st.put('inv:emailq', q.slice(-100));
    const er = await emailInvite(st, inv, rep);
    await send(ph, er?.ok ? 'תודה! 🙏 שלחתי לך זימון מסודר למייל.' : 'תודה! 🙏 אוציא לך זימון מסודר למייל.'); return true;
  }
  const isReaction = md?.typeMessage === 'reactionMessage';
  if (!isReaction && /\d/.test(t) && /(מיקום|כתובת|רחוב|רח['׳]|שד['׳]|שדרות|דירה|קומה|מגורי|אצלי|בבית)/.test(t) && !/[?？]/.test(t)) { // the client gave an address for the meeting (Haim 17.12)
    inv.address = t.slice(0, 200); await st.put('inv:' + tid, inv);
    await send(ph, 'קיבלתי את הכתובת שלך ✅\nעדכנתי את המתאם/ת של הפגישה 🙏');
    const cfg = docs['config/main'] || {}, msg = `📍 *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}) שלח/ה כתובת לפגישה:\n"${t.slice(0, 200)}"\n\nלעדכן בבמבי שהפגישה בבית הלקוח (מיקום + סטטוס) 🙏`;
    await toParties(docs, inv, send, msg); for (const m of [cfg.mgrPhone, cfg.idoPhone].filter(Boolean)) await send(m, msg);
    if (inv.clientId) { // documentation in the client file: a task with the address, saved as done (Haim 17.12) – by the robot (the web service makes it without a client)
      const jobs = (await st.get('bambi:jobs')) || []; jobs.push({ id: Date.now().toString(36) + 'dn', status: 'pending', at: new Date().toISOString(), action: 'done-note', clientId: inv.clientId, client: inv.client, repName: rep.name || '', subject: 'כתובת לפגישה (מהלקוח בווטסאפ)', text: `הלקוח שלח כתובת לפגישה ${inv.date.slice(8, 10)}.${inv.date.slice(5, 7)} ${inv.time}: ${t.slice(0, 200)}` }); await st.put('bambi:jobs', jobs.slice(-200));
    }
    return true;
  }
  if (WAR && W.isPostpone(t)) { // war: "אעדיף לדחות" -> thank-you, no more reminders, coordinator + agents + group, an open task in Bambi with the reason (no status change – Haim 02.01)
    inv.postponed = Date.now(); await st.put('inv:' + tid, inv); await send(ph, W.POSTPONE_ACK);
    const td = W.nextWork(ilNowLocal().date), msg = `🔄 *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}) ביקש/ה *לדחות* את הפגישה בעקבות המצב הביטחוני.\nפתחתי ל${repFirst(rep)} משימה בבמבי לתאם מועד חדש (${fmtDay(td)} 10:00). הפגישה עצמה ביומן לא שונתה 🙏`;
    await toParties(docs, inv, send, msg); if (waGroup) await send(waGroup, msg);
    if (inv.clientId) { const { noteJob } = await import('./getjohnny.mjs'); await noteJob(st, inv.clientId, inv.client, `הלקוח ביקש לדחות את הפגישה (${when}) בעקבות המצב הביטחוני – לתאם מועד חדש`, { repName: rep.name || 'חיים', subject: 'לתאם מחדש – דחייה בעקבות המצב הביטחוני', open: true, due: { date: td, time: '10:00' } }); }
    await W.logEv(st, 'pp', inv.client, ilNowLocal().date); return true;
  }
  if (WAR && /^2$/.test(t)) { // war: "אשמח לשיחה" -> the regular call-back flow below + an open task now + no more automatic messages until handled
    inv.callReq = Date.now(); await st.put('inv:' + tid, inv); await W.logEv(st, 'call', inv.client, ilNowLocal().date);
    if (inv.clientId) { const n = ilNowLocal(), { noteJob } = await import('./getjohnny.mjs'); await noteJob(st, inv.clientId, inv.client, `הלקוח ביקש שיחה (פגישה ${when}) – לחזור אליו בהקדם`, { repName: rep.name || 'חיים', subject: '📞 דחוף – הלקוח ביקש שיחה', open: true, due: { date: n.date, time: n.time } }); }
  }
  { const r = await clientMove({ env, docs, st, send, ph, t, inv, rep, who, when, waGroup }); if (r) return true; }
  if (/^[23]$/.test(t)) { // invite buttons: 2 = change the time, 3 = call me back (Haim 16.12)
    const two = false; inv.change = 'לחץ/ה: שיחזרו אליי'; await st.put('inv:' + tid, inv); // 23.12: no change-of-date button any more; old invites' 2 = call me back too
    await send(ph, two ? 'קיבלתי 🙏\nהמתאם יחזור אליך בהקדם לתאם מועד חדש 😇' : 'קיבלתי 🙏\nהמתאם יחזור אליך בהקדם 📞');
    const msg = `${two ? '🔄' : '📞'} *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}) לחץ/ה בזימון: "${two ? 'צריך לשנות מועד' : 'שיחזרו אליי'}"\nלחזור אליו/ה בהקדם 🙏`;
    await toParties(docs, inv, send, msg); if (waGroup) await send(waGroup, msg);
    return true;
  }
  if (inv.kind === 'home' && !inv.addr && t.length >= 6 && /\d/.test(t) && /[\u0590-\u05FFa-z]{2,}/i.test(t) && !CANCEL.test(t)) { // the client's address
    inv.addr = t.slice(0, 200); inv.conf = inv.conf || Date.now(); await st.put('inv:' + tid, inv); try { await (await import('./confirm.mjs')).confNote(st, inv, "ג'וני"); } catch (e) {} await markConfirmed(st, inv);
    await toParties(docs, inv, send, `🏠 ${who} (${when}) שלח/ה כתובת: "${inv.addr}"\nבתיק רשום: ${inv.loc || '—'}\n${inv.loc ? 'תבדקו שזה תואם 🙏' : 'אין כתובת בתיק – כדאי לעדכן 🙏'}`);
    if (waGroup) await send(waGroup, `✅ *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}, בבית הלקוח) אישר/ה הגעה ושלח/ה כתובת – אין צורך לוודא שוב 😇`);
    await send(ph, 'תודה! 🙏 רשמתי את הכתובת. נתראה 😇'); return true;
  }
  if ((CANCEL.test(t) || NOTREL.test(t)) && !MOVE.test(t) && !HEDGE.test(t)) { // only cancels (no other day/time asked) -> Bambi: meeting X, re-book call tomorrow 10:30, status "לתאם מחדש" (Haim 15.12)
    const cal = (docs['days/' + inv.date]?.cal || []).find(m => m.taskId === inv.taskId);
    if (cal && !cal.canc) {
      inv.change = t.slice(0, 300); inv.done = true; await st.put('inv:' + tid, inv);
      await send(ph, 'קיבלתי 🙏 ביטלתי את הפגישה, ומהחברה יחזרו אליך לתאם מועד אחר 😇');
      let td = addD(ilNowLocal().date, 1); while (dow(td) > 4) td = addD(td, 1);
      const q = t.slice(0, 200).replace(/\s+/g, ' '), jobs = (await st.get('bambi:jobs')) || [];
      jobs.push({ id: Date.now().toString(36) + 'cx', status: 'pending', at: new Date().toISOString(), rep: inv.repId, repName: rep.name || '', chat: rep.phone ? '972' + mobile(rep.phone).slice(1) + '@c.us' : '', action: 'cancel',
        meeting: { ...cal, date: inv.date }, taskDate: td, taskTime: '10:30', notes: `הלקוח ביטל בווטסאפ: "${q}"`, taskNote: `ביטל פגישה – "${q}" – לתאם אותו מחדש`, by: 'ג׳וני (הלקוח ביטל בווטסאפ)' });
      await st.put('bambi:jobs', jobs.slice(-200));
      const msg = `❌ *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}) ביטל/ה בווטסאפ: "${q}"\nמסמן בבמבי בוטל ופותח ל${repFirst(rep)} שיחה לתיאום מחדש ב${fmtDay(td)} 10:30 📞`;
      await toParties(docs, inv, send, msg); if (waGroup) await send(waGroup, msg);
      return true;
    }
  }
  if (CANCEL.test(t)) {
    inv.change = t.slice(0, 300); if (inv.prov && !MOVE.test(t) && !HEDGE.test(t)) inv.done = true; await st.put('inv:' + tid, inv);
    await send(ph, 'קיבלתי 🙏 אני מעדכן את המתאם, ומהחברה יחזרו אליך לתיאום מחדש 😇');
    const msg = `🔄 *חמ דרך ארץ עדכונים:* התיאום של ${repFirst(rep)} בשם ${who} ${when} ביקש: "${t.slice(0, 300)}"`;
    await toParties(docs, inv, send, msg); if (waGroup) await send(waGroup, msg);
    return true;
  }
  const GREET = /^((היי|הי|שלום|אהלן)\s*[,!.]*\s*)?((ערב|בוקר|צהריים|צהרים|לילה|שבוע|יום) טוב|שלום|היי|הי|אהלן)\s*[,!.🙏😊]*\s*/, tt = t.replace(GREET, '').trim();
  if (!isReaction && !tt) { await send(ph, `${(t.match(/(ערב|בוקר|צהריים|צהרים|לילה) טוב/) || ['היי'])[0]} 😇\nאיך אפשר לעזור?`); return true; }
  if (/תודה (ש|על )(יצרת|פנית|פנייתך|פנייתכם|הפנייה|ההודעה)|איך (אפשר|אוכל|נוכל) לעזור|אחזור אלי(ך|כם) (בהקדם|בהקדם האפשרי)|נחזור אלי(ך|כם)|הודעה אוטומטית|מענה אוטומטי|לא זמינ(ה|ים)? כרגע|מחוץ לשעות|שעות הפעילות|בחופשה עד/.test(t)) { // an automatic reply of the client's business WhatsApp is NOT a confirmation (Haim 22.12, Asaf)
    const k = 'autoreply:' + tid; if (!(await st.get(k))) { await st.put(k, Date.now()); await toParties(docs, inv, send, `🤖 *${who}* (${when}) – הגיעה ממנו *תגובה אוטומטית* של בוט, לא אישור הגעה:\n"${t.slice(0, 200)}"\n\n⏳ עוד לא אישר – כדאי להתקשר לוודא 📞`); }
    return true;
  } // a greeting alone is not a confirmation (Haim 16.12)
  if (/מתעכב|אתעכב|מתעכבת|מאחר|מאחרת|אאחר|אאחר|באיחור|קצת אחרי|תקוע|תקועה|פקק|בדרך|עוד \d+ ?דק|רבע שעה|חצי שעה/.test(tt)) { // running late -> coordinator + agents + managers
    await send(ph, 'תודה שעדכנת 🙏\nמעדכן את המתאם והצוות שמחכה לך 😇');
    const cfg = docs['config/main'] || {}, msg = `⏰ *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}) כתב/ה לג׳וני:\n"${t.slice(0, 300)}"\n\nמתעכב/ת – לקחת בחשבון 🙏`;
    await toParties(docs, inv, send, msg); for (const m of [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone]) if (m) await send(m, msg);
    return true;
  }
  if (isReaction || (CONFIRM.test(tt) && !NOTREL.test(tt) && !CANCEL.test(tt) && !(inv.conf && tt.length > 18))) {
    const first = !inv.conf; inv.conf = Date.now(); await st.put('inv:' + tid, inv); try { await (await import('./confirm.mjs')).confNote(st, inv, "ג'וני"); } catch (e) {}
    if (first) {
      await markConfirmed(st, inv);
      if (waGroup) await send(waGroup, `✅ *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}) אישר/ה הגעה בוואטסאפ – אין צורך לוודא שוב 😇`);
      const card = inv.kind !== 'home' && inv.kind !== 'zoom' && await confirmCard(env, ph, inv); // "הפגישה אושרה ✅" card with ניווט / הוספה ליומן – NO reschedule button after a confirmation (Haim 20.12)
      if (!inv.email && !inv.askedEmail && !lfk(inv)) { inv.askedEmail = Date.now(); await st.put('inv:' + tid, inv); await send(ph, `${card ? '' : 'מעולה, נתראה! 😇\n'}אני רואה שלא הוצאתי לך זימון במייל 🤓\nאשמח אם תשלח/י לי לפה את המייל שלך ואוציא לנו זימון מסודר`); }
      else if (!isReaction && !card) await send(ph, 'מעולה, נתראה! 😇');
    }
    return true;
  }
  // a logistics question (where / parking / how long / can I bring someone) -> Johnny answers; investment questions -> the coordinator
  if (env?.ANTHROPIC_API_KEY && t.length >= 4) {
    const f = await clientFaq(env, inv, rep, t).catch(() => null);
    if (f && f.answer && !f.forward) {
      await send(ph, f.answer);
      await toParties(docs, inv, send, `ℹ️ ${who} (${when}) שאל/ה את ג׳וני: "${t.slice(0, 200)}"\nעניתי: "${f.answer.slice(0, 300)}"`);
      return true;
    }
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

// minutes of working time (Sun–Thu 08:00–19:00, Israel) between two timestamps
function workMins(from, to) {
  const P = ts => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ts)).map(x => [x.type, x.value])); return { d: `${p.year}-${p.month}-${p.day}`, m: (+p.hour % 24) * 60 + +p.minute }; };
  const a = P(from), b = P(to); let n = 0;
  for (let d = a.d; d <= b.d; d = addD(d, 1)) { if (dow(d) > 4) continue; const s0 = Math.max(480, d === a.d ? a.m : 0), e0 = Math.min(1140, d === b.d ? b.m : 1440); if (e0 > s0) n += e0 - s0; }
  return n;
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
  if (!inv.email || inv.gasId || lfk(inv)) return null; // the mailbox is Derech Eretz's – no e-mail invites for לפקדה ישראל
  const start = `${inv.date}T${inv.time}:00${ilOffset(inv.date)}`;
  if (inv.kind === 'home' || inv.kind === 'zoom') { const r2 = await gasCall(st, { action: 'invite', email: inv.email, start, title: inv.kind === 'zoom' ? `פגישת זום – ${co(inv)}` : `פגישה בביתך – ${co(inv)}`, location: inv.kind === 'zoom' ? (inv.zoom || 'זום') : (inv.addr || inv.loc || 'בבית הלקוח'), description: `${inv.kind === 'zoom' ? (inv.zoom || ZOOM_NOLINK) : `נציג מטעם ${co(inv)} יגיע אליך.`}\nמתאם הפגישה: ${repFirst(rep)} ${fmtPhone(rep?.phone)}\n\nנשמח שתאשר/י את הזימון 🙏` }); if (r2.ok) { inv.gasId = r2.id; inv.emailSent = Date.now(); await st.put('inv:' + inv.taskId, inv); } return r2; }
  const r = await gasCall(st, { action: 'invite', email: inv.email, start, title: `פגישה במשרדי ${co(inv)}`, description: `נקבעה לך פגישה במשרדינו – מגדל H חג'ג' (My Tower), קומה 9, בני ברק.\nיש לנו הסדר עם פנגו בחניון הצמוד לבניין – תביאו את הפתק.\nוויז: https://waze.com/ul/hsv8y86n68\nמתאם הפגישה: ${repFirst(rep)} ${fmtPhone(rep?.phone)}\n\nנשמח שתאשר/י את הזימון 🙏` });
  if (r.ok) { inv.gasId = r.id; inv.emailSent = Date.now(); await st.put('inv:' + inv.taskId, inv); }
  return r;
}
// Called from the cron: e-mails waiting to be invited + answers to e-mail invites.
export async function emailTicks({ docs, st, send, waGroup }) { st0 = st;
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
    if (s === 'YES') { inv.conf = Date.now(); await st.put('inv:' + inv.taskId, inv); try { await (await import('./confirm.mjs')).confNote(st, inv, "ג'וני"); } catch (e) {} await markConfirmed(st, inv); if (waGroup) await send(waGroup, `✅ *חמ דרך ארץ עדכונים:* ${inv.client} (${repFirst(rep)}, ${when}) אישר/ה הגעה במייל – אין צורך לוודא שוב 😇`); }
    if (s === 'NO') { inv.emailNo = Date.now(); await st.put('inv:' + inv.taskId, inv); const msg = `🔄 *חמ דרך ארץ עדכונים:* ${inv.client} (התיאום של ${repFirst(rep)}, ${when}) דחה/תה את הזימון במייל.`; await toParties(docs, inv, send, msg); if (waGroup) await send(waGroup, msg); }
  }
}

// ---- Agents after a meeting (Haim & Ben, 14.12): 1.5h after the meeting, ask for a summary + follow-up task ----
export async function agentAfterMeeting({ docs, st, send, isAgent }) {
  const { date: today, time } = ilNowLocal();
  for (const m of docs['days/' + today]?.cal || []) {
    if (!m.taskId || m.canc || hm(time) < hm(m.time) + 90 || hm(time) > hm(m.time) + 240) continue;
    for (const id of m.users || []) {
      const ag = docs['reps/' + id]; if (!ag || !ag.phone || !isAgent(ag)) continue;
      const key = `agpost:${m.taskId}:${id}`; if (await st.get(key)) continue; await st.put(key, Date.now());
      { // he already updated Johnny about this client today -> no reminder (Haim 15.12, Roni case)
        const ch = mobile(ag.phone) ? '972' + mobile(ag.phone).slice(1) + '@c.us' : '', last = ch && await st.get('af:last:' + ch);
        if (last && Date.now() - last.at < 12 * 36e5 && (last.items || []).some(x => String(x.clientId) === String(m.clientId))) continue;
        const nm = String(m.client || '').split(' ').filter(w => w.length > 2), conv = ch ? ((await st.get('c2:' + ch)) || []) : [];
        if (nm.length && conv.some(x => x.r === 'u' && Date.now() - x.at < 8 * 36e5 && nm.some(w => x.t.includes(w)))) continue;
      }
      const f = isFem(ag), G = (a, b) => f ? b : a, out = m.home || kindOf(m) === 'home';
      let td = addD(today, 1); while (dow(td) > 4) td = addD(td, 1);
      const tdName = td === addD(today, 1) ? 'למחר' : `ליום ${DAYS[dow(td)]}`;
      const L = [`היי ${repFirst(ag)} מקווה שהפגישה עם ${m.client} הלכה טוב 🍒`, `אנא ${G('עדכן', 'עדכני')} בבמבי סיכום פגישה ${G('ותקבע', 'ותקבעי')} משימה למעקב מול הלקוח`, 'זו בקשה אישית מחיים ובן 🔒'];
      if (out) {
        L.push('', 'אני רואה בסטטוס לקוח שהיית בפגישת חוץ 🚕', `אם ${G('אתה רוצה', 'את רוצה')} ${G('תרשום', 'תרשמי')} לי פה (בוואטסאפ) סיכום קצר ואני אקים לך משימה חדשה עם הפרטים שנתת (ואוסיף לתיאור הפגישה)`, `אשים לך את המשימה ${tdName} ב־11:00, אם ${G('תרצה', 'תרצי')} ${G('כשתגיע', 'כשתגיעי')} למשרד ${G('תשנה', 'תשני')} ידנית ☺️✍️`);
      }
      await st.put('agpost:chat:' + mobile(ag.phone), { taskId: m.taskId, clientId: m.clientId || '', client: m.client, meetDate: today, agentId: id, taskDate: td, at: Date.now() });
      await send(ag.phone, L.join('\n')); // 27.12: a summary reply is expected after every meeting, not only outside ones
    }
  }
}
// The agent's WhatsApp summary -> robot job. Returns true when handled.
export async function agentSummary({ docs, st, send, chat, text }) {
  const ph = mobile(String(chat).replace(/@c\.us$/, '')); if (!ph) return false;
  const a = await st.get('agpost:chat:' + ph); if (!a || Date.now() - a.at > 20 * 3600e3) return false;
  const t = String(text || '').trim(); if (t.length < 8 || /^\s*\d{1,2}\s*[.)\-:]/m.test(t)) return false;
  await st.delete('agpost:chat:' + ph);
  { // a date / time in the summary ("לחזור בחמישי", "בעוד שבוע", "20.12 בשעה 14:00") -> the follow-up task goes there
    const { parseDay } = await import('./johnny.mjs'), today = ilNowLocal().date;
    let d = /בעוד שבועיים/.test(t) ? addD(today, 14) : /בעוד שבוע|שבוע הבא/.test(t) ? addD(today, 7) : (/בעוד (\d+) ימים/.exec(t) ? addD(today, +/בעוד (\d+) ימים/.exec(t)[1]) : parseDay(t, today));
    if (d && d <= today) d = addD(d, 7);
    if (d) a.taskDate = d;
    const tm = /(?:בשעה|ב-?|ל-?)\s*(\d{1,2})(?::(\d{2}))?(?!\d|[./])/.exec(t.replace(/\d{1,2}[./]\d{1,2}([./]\d{2,4})?/g, ' '));
    if (tm && +tm[1] >= 8 && +tm[1] <= 21) a.taskTime = `${String(+tm[1]).padStart(2, '0')}:${tm[2] || '00'}`;
  }
  const ag = docs['reps/' + a.agentId] || {}, jobs = (await st.get('bambi:jobs')) || [];
  jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'agent-followup', chat, taskId: a.taskId, clientId: a.clientId, client: a.client, meetDate: a.meetDate, agentId: a.agentId, agentName: repFirst(ag), taskDate: a.taskDate, taskTime: a.taskTime || '11:00', summary: t.slice(0, 600) });
  await st.put('bambi:jobs', jobs.slice(-200));
  await send(chat, `קיבלתי ✅ אני רושם את הסיכום בתיאור הפגישה ופותח לך משימת מעקב ל־${fmtDay(a.taskDate)} ב־${a.taskTime || '11:00'}. אעדכן כשזה בפנים.`);
  return true;
}

// One-off (14.12, 17:30): "do you remember tomorrow?" + arrival details, for tomorrow's open meetings Johnny hasn't messaged yet.
export function verifyText(m, rep) {
  const hi = m.first ? `היי ${m.first} 😇` : 'היי 😇';
  const L = [hi, 'רק רצינו לוודא שהפגישה שלך מחר בלו"ז 🙏', '', '📅 ', '*פגישה לגבי הקרקע למגורים*', `ליום ${fullDay(m.date)}`, `🕰️ *בשעה ${m.time}*`, ''];
  if (m.kind === 'home') L.push('🏠 ', 'נציג מטעם ח.מ דרך ארץ יגיע אליך הביתה.', 'נשמח שתשלח/י לנו את הכתובת המלאה (עיר, רחוב, מספר בית וקומה)');
  else if (m.kind === 'zoom') L.push('💻 ', m.zoom || ZOOM_NOLINK);
  else L.push(...PLACE.office);
  L.push('', coordLine(rep), '', '✅ *נשמח שתאשר/י הגעה* – מספיק להשיב "מגיע/ה" או 👍');
  return L.join('\n');
}
export async function verifyList({ docs, st, date }) {
  const reps = Object.fromEntries(Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([k, r]) => [k.slice(5), { ...r, id: k.slice(5) }]));
  const cfg = docs['config/main'] || {}, mgrs = [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone].map(mobile).filter(Boolean);
  const out = [], skip = [], zoom = (await st.get('zoom:link')) || '';
  for (const m of docs['days/' + date]?.cal || []) {
    if (!m.taskId || m.canc || m.arr === 1 || m.arr === 0) continue;
    const prev = await st.get('inv:' + m.taskId);
    if (prev && prev.mode === 'live') { skip.push(`${m.client} (כבר קיבל/ה זימון ממני)`); continue; }
    const rep = reps[m.rep], ph = mobile(m.phone);
    if (!rep) continue;
    if (!ph || mgrs.includes(ph)) { skip.push(`${m.client} (אין נייד)`); continue; }
    out.push({ m, rep, inv: { taskId: m.taskId, phone: ph, client: m.client, first: firstName(m.client), date, time: m.time, repId: rep.id, agents: (m.users || []).filter(u => u !== rep.id), clientId: m.clientId || '', kind: kindOf(m), loc: m.loc || '', zoom, sentAt: Date.now(), mode: 'live', reminded: Date.now(), nudged: 1, verify: 1 } });
  }
  return { out: out.sort((a, b) => hm(a.m.time) - hm(b.m.time)), skip };
}
export async function verifySend({ docs, st, send, date }) {
  const { out, skip } = await verifyList({ docs, st, date }), sent = [], fail = [];
  for (const { m, rep, inv } of out) {
    const r = await send(inv.phone, verifyText(inv, rep));
    if (r?.ok === false) { fail.push(m.client); continue; }
    await st.put('inv:' + m.taskId, inv); await st.put('inv:chat:' + inv.phone, m.taskId); sent.push(`${m.time} ${m.client} (${repFirst(rep)})`);
  }
  return { sent, fail, skip };
}

// Client FAQ – only logistics from the invite itself. Anything about the deal / price / land -> forward to the coordinator.
async function clientFaq(env, inv, rep, q) {
  const place = inv.kind === 'zoom' ? `פגישת זום. קישור: ${inv.zoom || 'יישלח לפני הפגישה'}` : inv.kind === 'home' ? `נציג מגיע לבית הלקוח${inv.addr ? ' (' + inv.addr + ')' : ''}` : `משרדי ${co(inv)}, מגדל H חג'ג' – My Tower, קומה 9, בר כוכבא 4, בני ברק. חניה: חניון בר כוכבא 2 (צמוד לבניין), הסדר עם פנגו – להביא את פתק החניה. Waze: https://waze.com/ul/hsv8y86n68`;
  const sys = `אתה ג'וני, עוזר וירטואלי של ${co(inv)}. לקוח שנקבעה לו פגישה כתב הודעה. ענה *רק* על שאלות לוגיסטיות לפי הפרטים כאן, בעברית, קצר וחם (עד 4 שורות קצרות, כל רעיון בשורה, אימוג'י בתחילת שורה).
פרטי הפגישה: ${fullDay(inv.date)} בשעה ${inv.time}. מקום: ${place}. ${isFem(rep) ? 'מתאמת' : 'מתאם'} הפגישה: ${repFirst(rep)} ${fmtPhone(rep.phone)}. הפגישה בדרך כלל כשעה. מותר ורצוי להגיע עם בן/בת זוג או שותף.
אם ההודעה היא שאלה על ההשקעה / מחיר / הקרקע / תשואה / חוזה / משהו שלא מופיע כאן, או שזו לא שאלה בכלל – forward=true.
החזר JSON בלבד: {"forward":true/false,"answer":"..."}`;
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 4000, system: sys, messages: [{ role: 'user', content: q.slice(0, 600) }] }) });
  if (!r.ok) return null; const j = await r.json(), m = /\{[\s\S]*\}/.exec((j.content || []).map(x => x.text || '').join(''));
  try { return JSON.parse(m[0]); } catch { return null; }
}

// The client asks for another day/time (Haim 16.12): Johnny offers it with buttons ("להעביר ל…?"), and on yes moves it in Bambi
// (the meeting is marked cancelled and a new one is set) and tells the coordinator + managers what she wrote and what was done.
const SLOTS = { morning: ['10:00', '11:00', '12:00'], noon: ['12:00', '13:00', '14:00'], evening: ['16:00', '17:00', '18:00'], any: ['10:00', '13:00', '16:00'] };
const heWhen = (d, t) => `יום ${DAYS[dow(d)]} ${d.slice(8, 10)}.${d.slice(5, 7)}${t ? ` בשעה ${t}` : ''}`;
async function clientMove({ env, docs, st, send, ph, t, inv, rep, who, when, waGroup }) {
  const k = 'inv:mv:' + ph, p = await st.get(k), today = ilNowLocal().date;
  const go = async (d, tm, wrote) => {
    await st.delete(k);
    if (inv.prov) { // not in Bambi yet: only the invite moves, the coordinator opens the meeting at the new time
      Object.assign(inv, { date: d, time: tm, conf: Date.now(), sentAt: Date.now() }); for (const x of ['reminded', 'nudged', 'sameDayAlert', 'atTime']) delete inv[x]; await st.put('inv:' + inv.taskId, inv);
      await send(ph, `מעולה ✅\nהפגישה עוברת ל*${heWhen(d, tm)}*.`); const c = docs['config/main'] || {}, msg = `🔄 ${who} (${when}) העביר/ה את הפגישה ל*${heWhen(d, tm)}*\n📌 הפגישה עוד לא בבמבי – לפתוח אותה במועד החדש 🙏`;
      await toParties(docs, inv, send, msg); for (const m of [c.mgrPhone, c.idoPhone, c.partnerPhone]) if (m) await send(m, msg); return true;
    }
    const cal = (docs['days/' + inv.date]?.cal || []).find(m => m.taskId === inv.taskId) || { taskId: inv.taskId, clientId: inv.clientId, client: inv.client, phone: inv.phone, time: inv.time, rep: inv.repId };
    const chat = rep.phone ? '972' + mobile(rep.phone).slice(1) + '@c.us' : '';
    const notes = `הלקוח/ה ביקש/ה בווטסאפ להעביר: "${String(wrote).slice(0, 200).replace(/\s+/g, ' ')}" – ג׳וני הציע ${heWhen(d, tm)} והלקוח/ה אישר/ה`;
    const jobs = (await st.get('bambi:jobs')) || [];
    jobs.push({ id: Date.now().toString(36) + 'cm', status: 'pending', at: new Date().toISOString(), rep: inv.repId, repName: rep.name || '', chat, action: 'day', meeting: { ...cal, date: inv.date }, newDate: d, newTime: tm, notes, what: `להעביר ל${heWhen(d, tm)} (בקשת הלקוח בווטסאפ)` });
    await st.put('bambi:jobs', jobs.slice(-200));
    inv.change = notes; inv.done = true; await st.put('inv:' + inv.taskId, inv);
    await send(ph, `מעולה ✅\nהפגישה עוברת ל*${heWhen(d, tm)}*.\nאני מעדכן את זה ביומן החברה ובמקביל מעדכן את מנהל הפרויקט 👩🏼‍💻`);
    const cfg = docs['config/main'] || {};
    const msg = `🔄 *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}) כתב/ה לג׳וני:\n"${String(wrote).slice(0, 300)}"\n\n✅ אישר/ה בכפתור מעבר ל*${heWhen(d, tm)}*\n🤖 מעדכן בבמבי עכשיו (הפגישה הישנה – בוטל, נפתחת פגישה חדשה) ואעדכן כשזה נרשם.`;
    await toParties(docs, inv, send, msg); if (waGroup || cfg.waGroup) await send(waGroup || cfg.waGroup, msg);
    for (const m of [cfg.mgrPhone, cfg.idoPhone, cfg.partnerPhone]) if (m) await send(m, msg);
    return true;
  };
  if (p && Date.now() - p.at < 24 * 36e5) {
    if (p.step === 'pick' && /^[1-3]$/.test(t)) return go(p.date, p.slots[+t - 1], p.wrote);
    if (p.step === 'confirm' && t === '1') return go(p.date, p.time, p.wrote);
    if (p.step === 'confirm' && t === '2') { await st.delete(k); await send(ph, 'אין בעיה 🙏\nלאיזה יום ובאיזו שעה נוח לך?'); return true; }
    if (/^[1-3]$/.test(t)) return false;
  }
  if (/^[1-3]$/.test(t) || !env?.ANTHROPIC_API_KEY || t.length < 4) return false;
  if (!MOVE.test(t) && !/יום (ראשון|שני|שלישי|רביעי|חמישי)|\d{1,2}[./]\d{1,2}|מעדיפ|נוח לי|שבוע הבא|מחר|בבוקר|בצהריים|אחה"?צ|בערב/.test(t)) return false;
  const sys = `היום ${today} (יום ${DAYS[dow(today)]}). לקוח שנקבעה לו פגישה ל-${inv.date} בשעה ${inv.time} כתב הודעה. האם הוא מבקש להעביר את הפגישה למועד אחר שהוא מציין (יום/תאריך)?
החזר JSON בלבד: {"move":true/false,"date":"YYYY-MM-DD" או null,"time":"HH:MM" או null,"part":"morning"|"noon"|"evening"|null}
"חמישי הבא" = יום חמישי בשבוע הבא. אם כתב גם תאריך – התאריך קובע. "בשעות הבוקר" = part morning בלי time.`;
  const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 2000, system: sys, messages: [{ role: 'user', content: t.slice(0, 600) }] }) }).catch(() => null);
  if (!r?.ok) return false;
  let j; try { j = JSON.parse(/\{[\s\S]*\}/.exec(((await r.json()).content || []).map(x => x.text || '').join(''))[0]); } catch { return false; }
  if (!j?.move || !/^\d{4}-\d{2}-\d{2}$/.test(j.date || '') || j.date < today || dow(j.date) > 4) return false;
  const tm = /^\d{1,2}:\d{2}$/.test(j.time || '') ? j.time.padStart(5, '0') : '';
  { const cfg = docs['config/main'] || {}, msg = `🔄 *חמ דרך ארץ עדכונים:* ${who} (${repFirst(rep)}, ${when}) כתב/ה לג׳וני:\n"${t.slice(0, 300)}"\n\n📅 מבקש/ת להעביר ל*${heWhen(j.date, tm)}* – שאלתי באיזו שעה ומחכה לתשובה. אעדכן כשיבחר/תבחר ⏳`; // Haim 22.12: the coordinator + group hear at once
    await toParties(docs, inv, send, msg); if (waGroup || cfg.waGroup) await send(waGroup || cfg.waGroup, msg); }
  if (tm) {
    await st.put(k, { step: 'confirm', date: j.date, time: tm, wrote: t, at: Date.now(), tid: inv.taskId });
    await send(ph, `רק לוודא 🙏\nלהעביר את הפגישה ל*${heWhen(j.date, tm)}*?\n\n1. ✅ כן, להעביר\n2. 🔄 מועד אחר`);
  } else {
    const slots = SLOTS[j.part] || SLOTS.any;
    await st.put(k, { step: 'pick', date: j.date, slots, wrote: t, at: Date.now(), tid: inv.taskId });
    await send(ph, `אין בעיה 🙏\nלהעביר את הפגישה ל*${heWhen(j.date)}*?\nבאיזו שעה? 👇\n\n1. 🕙 ${slots[0]}\n2. 🕐 ${slots[1]}\n3. 🕓 ${slots[2]}`);
  }
  return true;
}

// The confirmation card (Haim's design, 19.12): reply + link buttons together (Green "mixed" buttons, max 3)
const WAZE = 'https://waze.com/ul/hsv8y86n68', SITE = 'https://scoreboard.haimarko-live.workers.dev';
export async function confirmCard(env, ph, inv) {
  if (!env?.GREEN_ID) return false;
  const chatId = '972' + String(ph).replace(/\D/g, '').replace(/^0/, '') + '@c.us', first = inv.first || String(inv.client || '').split(' ')[0];
  const body = [`${first ? first + ', ' : ''}מחכים לפגוש אותך! 😇`, '', `📅 יום ${fullDay(inv.date).replace(' | ', ' ')}`, `🕐 ${inv.time}`, '📍 מגדל H חג׳ג׳, קומה 9, בני ברק', '🅿️ חניה בהסדר פנגו (חניון בר כוכבא 2)'].join('\n');
  const base = (env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, '');
  try {
    const r = await fetch(`${base}/waInstance${env.GREEN_ID}/sendInteractiveButtons/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chatId, header: 'הפגישה אושרה ✅', body, footer: co(inv), buttons: [
        { type: 'url', buttonId: '1', buttonText: '🚗 ניווט לחניון', url: WAZE },
        { type: 'url', buttonId: '2', buttonText: '📅 הוספה ליומן', url: `${SITE}/cal/${inv.taskId}.ics` }] }) });
    const j = await r.json().catch(() => ({})); return !!(r.ok && j.idMessage);
  } catch (e) { return false; }
}
export function ics(inv) { // add-to-calendar file: time + place only (no personal details)
  const st = `${inv.date.replace(/-/g, '')}T${inv.time.replace(':', '')}00`, [h, m] = inv.time.split(':').map(Number), e = `${inv.date.replace(/-/g, '')}T${String(h + 1).padStart(2, '0')}${String(m).padStart(2, '0')}00`;
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//derech-eretz//invite//HE', 'BEGIN:VEVENT', `UID:${inv.taskId}@hmde.co.il`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART;TZID=Asia/Jerusalem:${st}`, `DTEND;TZID=Asia/Jerusalem:${e}`, `SUMMARY:פגישה – ${co(inv)}`, 'LOCATION:מגדל H חג׳ג׳ (My Tower)\, קומה 9\, בני ברק', `DESCRIPTION:חניה: חניון בר כוכבא 2 (הסדר פנגו)\nניווט: ${WAZE}`,
    'BEGIN:VALARM', 'TRIGGER:-PT2H', 'ACTION:DISPLAY', `DESCRIPTION:פגישה – ${co(inv)}`, 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

// GIFs by step (Haim uploads them by number)
export const STEP_GIF = { 2: 'https://scoreboard.haimarko-live.workers.dev/brand/step2-waiting.mp4' };
// a real GIF: forward the GIF message Haim sent Johnny from his own app (Green API can't create GIFs, but a forward keeps it); false -> caller falls back to the video
export async function fwdGif(env, st, ph, step) {
  try { const g = await st.get('gif:step' + step + 'msg'); if (!g?.id || !env?.GREEN_ID) return false;
    const chatId = '972' + String(ph).replace(/\D/g, '').replace(/^0/, '') + '@c.us', base = (env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, '');
    const r = await fetch(`${base}/waInstance${env.GREEN_ID}/forwardMessages/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId, chatIdFrom: g.from, messages: [g.id] }) });
    return r.ok; } catch (e) { return false; }
}
export async function sendMedia(env, ph, url, fileName, caption = '') {
  if (!env?.GREEN_ID || !url) return false;
  const chatId = '972' + String(ph).replace(/\D/g, '').replace(/^0/, '') + '@c.us', base = (env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, '');
  try { const r = await fetch(`${base}/waInstance${env.GREEN_ID}/sendFileByUrl/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId, urlFile: url, fileName, ...(caption ? { caption } : {}) }) }); return r.ok; } catch (e) { return false; }
}

// one reply button under the GIF; pressing it arrives as "1" = confirmation (same as "מאשר הגעה")
export async function sendOneButton(env, ph, label, body = '👇') {
  if (!env?.GREEN_ID) return false;
  const chatId = '972' + String(ph).replace(/\D/g, '').replace(/^0/, '') + '@c.us', base = (env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, '');
  try { const r = await fetch(`${base}/waInstance${env.GREEN_ID}/sendInteractiveButtonsReply/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId, body, buttons: [{ buttonId: '1', buttonText: label }] }) }); return r.ok; } catch (e) { return false; }
}

// 27.12: a confirmation that came from a 'not relevant / cancel' text – undo it and run the text again through the normal flow
export async function reconfirmFix({ env, docs, st, send, waGroup }) {
  const out = [], L = await st.list({ prefix: 'inv:', limit: 1000 });
  for (const [k, inv] of L) { if (!/^inv:\d+$/.test(k) || !inv?.conf || inv.mode !== 'live' || Date.now() - inv.conf > 864e5) continue;
    const ph = mobile(inv.phone || ''), chat = ph ? '972' + ph.slice(1) + '@c.us' : ''; if (!chat) continue;
    const u = ((await st.get('c2:' + chat)) || []).filter(x => x.r === 'u' && Math.abs(x.at - inv.conf) < 5 * 60e3).pop(); if (!u || !(NOTREL.test(u.t) || CANCEL.test(u.t))) continue;
    inv.conf = 0; await st.put(k, inv); const dk = 'doc:days/' + inv.date, day = await st.get(dk), m = day?.cal?.find(x => x.taskId === inv.taskId); if (m) { m.conf = 0; await st.put(dk, day); }
    await send(ph, 'סליחה, טעות שלי 🙏 ההודעה הקודמת נשלחה בטעות.');
    docs = { ...docs, ['days/' + inv.date]: day || docs['days/' + inv.date] };
    await clientReply({ env, docs, st, send, chat, text: u.t, md: {}, waGroup }); out.push(inv.client); }
  return out;
}
