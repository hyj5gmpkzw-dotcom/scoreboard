// לפקדה ישראל (Haim 27.12): a sister company – same office, address and parking. A coordinator can ask Johnny for an invite in its name
// before the meeting exists in Bambi. The invite is stored as a provisional one (prov) and adopted by scanNewMeetings when the meeting is opened.
import { parseDay } from './johnny.mjs';
import { inviteText, kindOf, LF } from './invites.mjs';
const WIN = 15 * 60e3, DN = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const he = d => `יום ${DN[new Date(d + 'T12:00:00Z').getUTCDay()]} ${d.slice(8, 10)}.${d.slice(5, 7)}`;
export const isLf = t => /לפקדה|lefkada/i.test(String(t || ''));
export function parse(text, today) {
  const t = String(text || '').replace(/[\u2066-\u2069\u200e\u200f]/g, ''), o = {};
  const p = /(?:\+?972[\s-]?|0)5\d(?:[\s-]?\d){7}(?!\d)/.exec(t); if (p) o.phone = p[0].replace(/\D/g, '').replace(/^972/, '0');
  const r = p ? t.replace(p[0], ' ') : t, h = /(?:^|[^\d])([01]?\d|2[0-3]):([0-5]\d)(?!\d)/.exec(r); if (h) o.time = `${h[1].padStart(2, '0')}:${h[2]}`;
  const d = parseDay(r.replace(/https?:\S+/g, ' '), today); if (d) o.date = d;
  const W = "[א-ת][א-ת'׳\"״-]+", n = new RegExp(`(?:ההודעה|הזימון|זימון|ההזמנה|הזמנה)(?: הזאת| הזו| הזה)?\\s+ל(${W}(?: ${W})?)`).exec(r), s = new RegExp(`(?:שלום|היי|הי)\\s+(${W})`).exec(r);
  if (n && !/לפקדה|פקדה|לקוח|מחר|היום|יום/.test(n[1])) o.name = n[1]; else if (s) o.first = s[1];
  return o;
}
// Sends the invite in Lefkada's name. Returns { ok } or { error: 'exists' | 'brand' | 'past' | 'send' }
export async function sendInvite({ st, send, rep, d, now }) {
  if (d.date < now.date || (d.date === now.date && d.time <= now.time)) return { error: 'past' };
  const pid = await st.get('inv:chat:' + d.phone), prev = pid && await st.get('inv:' + pid);
  await st.put('brand:' + d.phone, 'lefkada'); // from now on every invite to this client is in Lefkada's name
  if (prev && prev.mode === 'live' && !prev.done && prev.date >= now.date) { const was = prev.brand; if (!was) { prev.brand = 'lefkada'; await st.put('inv:' + pid, prev); } return { error: was ? 'exists' : 'brand', prev }; }
  const taskId = '9' + String(Date.now()).slice(2), client = d.name || d.first || 'לקוח';
  const inv = { taskId, prov: 1, brand: 'lefkada', phone: d.phone, client, first: d.first || (d.name || '').split(' ')[0], date: d.date, time: d.time, repId: rep.id, agents: [], clientId: '', kind: d.kind || 'office', loc: '', zoom: '', sentAt: Date.now(), mode: 'live' };
  const r = await send(d.phone, LF + inviteText(inv, rep, now.date)); if (!r?.ok) return { error: 'send', why: r?.error };
  await st.put('inv:' + taskId, inv); await st.put('inv:chat:' + d.phone, taskId); return { ok: true, inv };
}
export async function report({ docs, send, rep, inv }) {
  const c = docs['config/main'] || {}, f = String(rep.name).split(' ')[0], w = `👤 *${inv.client}*\n📅 ${he(inv.date)} בשעה ${inv.time}`;
  if (rep.phone) await send(rep.phone, `✅ *שלחתי זימון בשם לפקדה ישראל*\n${w}\n\nאעדכן אותך כשיאשר/תאשר הגעה 🙏\n📌 נשאר לפתוח את הפגישה בבמבי – הלקוח לא יקבל זימון נוסף`);
  for (const p of [...new Set([c.mgrPhone, c.idoPhone, c.partnerPhone].filter(Boolean))]) await send(p, `✅ *זימון בשם לפקדה ישראל נשלח*\n${w}\n🧑‍💼 לבקשת ${f}`);
}
// A coordinator's private message. true = handled here.
export async function ask({ docs, st, send, rep, chat, text, now }) {
  const k = 'lf:draft:' + chat; let d = await st.get(k); if (d && Date.now() - d.at > WIN) { await st.delete(k); d = null; }
  const t = String(text || '').trim(); if (!t) return false;
  if (d?.confirm && /^[12]$/.test(t)) {
    await st.delete(k); if (t === '2') { await send(chat, '👍 לא שלחתי כלום'); return true; }
    const r = await sendInvite({ st, send, rep, d, now });
    if (r.ok) await report({ docs, send, rep, inv: r.inv });
    else await send(chat, r.error === 'exists' ? 'ℹ️ הלקוח כבר קיבל זימון בשם לפקדה ישראל – לא שלחתי שוב' : r.error === 'brand' ? 'ℹ️ הלקוח כבר קיבל זימון לפגישה.\nמעכשיו כל הודעה אליו תהיה בשם לפקדה ישראל' : r.error === 'past' ? '⚠️ המועד כבר עבר – לא שלחתי' : '⚠️ לא הצלחתי לשלוח ללקוח בוואטסאפ.\nכדאי להתקשר אליו 📞');
    return true;
  }
  const lf = isLf(t), p = parse(t, now.date), start = lf && (p.time || /ת?י?שלח|זימון|זמן/.test(t));
  if (!start && !(d && (p.phone || p.name || p.date || p.time))) return false;
  const fresh = start && p.time && p.date; // a new message body starts a new request
  d = { ...(fresh ? {} : d || {}), ...p, at: Date.now() }; if (start) d.kind = kindOf({ desc: t }); delete d.confirm;
  const miss = [!d.phone && 'טלפון של הלקוח', !d.date && 'יום הפגישה', !d.time && 'שעת הפגישה'].filter(Boolean);
  if (miss.length) { const again = d.asked === miss.join(); d.asked = miss.join(); await st.put(k, d); if (!again) await send(chat, `🏛️ זימון בשם *לפקדה ישראל*\nחסר לי:\n${miss.map(x => '• ' + x).join('\n')}`); return true; }
  d.confirm = 1; await st.put(k, d);
  await send(chat, `🏛️ זימון בשם *לפקדה ישראל*\n👤 ${d.name || d.first || 'לקוח'} · ${d.phone}\n📅 ${he(d.date)} בשעה ${d.time}\n\nלשלוח ללקוח?\n\n1. ✅ כן, לשלוח\n2. ❌ לא`);
  return true;
}
// One-off, approved by Haim 27.12: the request a coordinator already wrote today is taken from the chat log (no client details in the code).
export async function once2712({ docs, st, send, now }) {
  if (now.date !== '2026-12-27') return; const K = 'once:lf2712'; if (await st.get(K)) return; await st.put(K, { s: 'start', at: Date.now() });
  const e = Object.entries(docs).find(([k, r]) => k.startsWith('reps/') && r.phone && /^גולן/.test(r.name || '')); if (!e) return st.put(K, { s: 'norep' });
  const rep = { ...e[1], id: e[0].slice(5) }, chat = '972' + String(rep.phone).replace(/\D/g, '').replace(/^972|^0/, '') + '@c.us';
  const L = ((await st.get('c2:' + chat)) || []).filter(x => x.r === 'u'), hhmm = x => new Date(x.at + 2 * 36e5).toISOString().slice(11, 16);
  const bodies = L.filter(x => isLf(x.t) && parse(x.t, now.date).time).map(x => hhmm(x)), i = L.findIndex(x => { const p = parse(x.t, now.date); return isLf(x.t) && p.date === '2026-12-28' && p.time === '13:00' && hhmm(x) >= '11:20' && hhmm(x) <= '11:28'; });
  if (i < 0) return st.put(K, { s: 'nomsg', n: L.length, bodies });
  let d = parse(L[i].t, now.date); for (const x of L.slice(i + 1).filter(x => x.at - L[i].at < 5 * 6e4)) { if (isLf(x.t)) break; const p = parse(x.t, now.date); d = { ...d, ...(p.phone && !d.phone ? { phone: p.phone } : {}), ...(p.name && !d.name ? { name: p.name } : {}) }; }
  if (!d.phone || d.date !== '2026-12-28' || d.time !== '13:00') return st.put(K, { s: 'parse', phone: !!d.phone, date: d.date, time: d.time, bodies });
  const c = await st.get('assist:conv:' + chat); if (c?.step === 'assign' && !c.confirm) await st.delete('assist:conv:' + chat); // the stuck "send me the phone" question
  const r = await sendInvite({ st, send, rep, d, now }); if (r.ok) await report({ docs, send, rep, inv: r.inv });
  await st.put(K, { s: r.ok ? 'sent' : r.error, at: Date.now(), bodies });
}
