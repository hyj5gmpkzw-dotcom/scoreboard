// Johnny takes client documents over WhatsApp (ID photo, signed NDA) and the robot uploads them to the
// client file in Bambi ("מסמכי מתעניין" -> "הוספת מסמך"). Allowed: Haim, the sales agents and Golan.
const DOCS_NAMES = ['ימית', 'בן', 'שמוליק', 'יאשה', 'גולן'];
const FEMALE = new Set(['ימית', 'מאי', 'מיכל']);
const TTL = 60 * 60 * 1000;
const digits = s => String(s || '').replace(/\D/g, '');
const chatOf = ph => { let d = digits(ph); if (d.startsWith('00')) d = d.slice(2); if (d.startsWith('0')) d = '972' + d.slice(1); return d.length >= 11 ? d + '@c.us' : ''; };
const first = n => String(n || '').split(' ')[0];
const phoneOf = t => (String(t).replace(/(\d)[\s-]+(?=\d)/g, '$1').match(/(?:\+?972|0)5\d{8}|0[2-9]\d{7}/) || [''])[0].replace(/^\+?972/, '0');
export const DESC = { id: 'צילום תעודת זהות', nda: 'הסכם סודיות חתום' };

function who(docs, chat, owner) {
  if (chat === owner) return { id: 'owner', name: 'חיים מרקו' };
  const team = ((docs['config/main'] || {}).docsTeam || []).find(x => chatOf(x.phone) === chat);
  if (team) return { id: 'team:' + digits(team.phone), name: team.name };
  const r = Object.entries(docs).find(([k, x]) => k.startsWith('reps/') && x.phone && chatOf(x.phone) === chat);
  if (r && DOCS_NAMES.includes(first(r[1].name))) return { id: r[0].slice(5), name: r[1].name };
  return null;
}
const kindOf = t => /ת["״']?ז|תעודת|זהות/.test(t) ? 'id' : /הסכם|סודיות|חוזה/.test(t) ? 'nda' : '';

export async function startDocs(store, chat, { phone, client, expect }) {
  await store.put('docs:conv:' + chat, { files: [], step: 'collect', phone: phone || '', client: client || '', expect: expect || [], at: Date.now() });
}

export async function docsFlow({ docs, store, send, body, owner }) {
  const chat = body.senderData?.chatId || '';
  if (!chat || chat.endsWith('@g.us')) return false;
  const md = body.messageData || {}, type = md.typeMessage || '';
  const text = String(md.textMessageData?.textMessage || md.extendedTextMessageData?.text || '').trim();
  const isFile = type === 'imageMessage' || type === 'documentMessage';
  const ck = 'docs:conv:' + chat;
  let c = await store.get(ck);
  if (c && Date.now() - c.at > TTL) { await store.delete(ck); c = null; }
  if (!isFile && !c) return false;
  const u = who(docs, chat, owner);
  if (!u) return false;
  const G = FEMALE.has(first(u.name)) ? (m, f) => f : m => m;
  const say = t => send(chat, t);
  const save = x => store.put(ck, { ...x, at: Date.now() });
  c = c || { files: [], step: 'collect' };

  if (isFile) {
    const f = md.fileMessageData || {};
    if (!f.downloadUrl) { await say('לא הצלחתי לקבל את הקובץ 🙏 אפשר לשלוח שוב?'); return true; }
    c.files.push({ url: f.downloadUrl, name: f.fileName || 'file', mime: f.mimeType || '', kind: kindOf(f.caption || '') || (c.expect || [])[c.files.length] || '' });
    const ph = phoneOf(f.caption || ''); if (ph) c.phone = ph;
    await save(c);
    if (c.phone && c.expect?.length && c.files.length >= c.expect.length && c.files.every(x => x.kind)) {
      await save({ ...c, step: 'confirm', ask: null });
      await say(`רק לוודא:\n📞 לקוח: ${c.client ? c.client + ' ' : ''}${c.phone}\n${c.files.map((f, k) => `📎 ${k + 1}. ${DESC[f.kind]}`).join('\n')}\n\nלהעלות לתיק? ${G('תענה', 'תעני')} רק במספר:\n1. כן\n2. לא`);
      return true;
    }
    if (c.files.length === 1) await say(`קיבלתי קובץ 1 📎\nאם יש עוד – ${G('שלח', 'שלחי')} עכשיו.\n${c.phone ? '' : `ואז ${G('שלח', 'שלחי')} לי את *מספר הטלפון של הלקוח*.`}`);
    else await say(`קיבלתי קובץ ${c.files.length} 📎`);
    return true;
  }

  if (/^(בטל|ביטול|עזוב)$/.test(text)) { await store.delete(ck); await say('ביטלתי 👍 לא הועלה כלום.'); return true; }
  let n = (text.match(/^\s*(\d)\s*$/) || [])[1];
  if (!n && c?.step === 'confirm' && /^\s*(כן|כן\.?|יאללה|אוקיי|אישור|מאשר|מאשרת)\s*[!.]?\s*$/.test(text)) n = '1';
  if (!n && c?.step === 'confirm' && /^\s*(לא|ביטול)\s*[!.]?\s*$/.test(text)) n = '2';

  if (!c.phone) {
    const ph = phoneOf(text);
    if (!ph) { await say(`${G('שלח', 'שלחי')} לי את מספר הטלפון של הלקוח (לדוגמה 0541234567)`); return true; }
    c.phone = ph;
  } else if (c.step === 'kind' && c.ask != null) {
    if (n !== '1' && n !== '2') { await say(`${G('תענה', 'תעני')} רק במספר: 1 או 2`); return true; }
    c.files[c.ask].kind = n === '1' ? 'id' : 'nda';
  } else if (c.step === 'confirm') {
    if (n === '2') { await store.delete(ck); await say('ביטלתי 👍 לא הועלה כלום.'); return true; }
    if (n !== '1') { await say(`${G('תענה', 'תעני')} רק במספר: 1 = כן, 2 = לא`); return true; }
    const job = { id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'docs', rep: u.id, repName: u.name, chat,
      phone: c.phone, client: c.client || '', files: c.files.map(f => ({ url: f.url, name: f.name, mime: f.mime, desc: DESC[f.kind] })),
      what: `להעלות לתיק הלקוח: ${c.files.map(f => DESC[f.kind]).join(' + ')}`, meeting: { client: 'טלפון ' + c.phone, ph5: '', date: '', time: '' } };
    const jobs = (await store.get('bambi:jobs')) || []; jobs.push(job); await store.put('bambi:jobs', jobs.slice(-200));
    await store.delete(ck);
    await say(`מעלה לתיק בבמבי ⏳ אעדכן ${G('אותך', 'אותך')} כשזה יסתיים (בדרך כלל תוך כמה דקות).`);
    return true;
  } else if (text) { // more text while collecting: maybe a phone fix
    const ph = phoneOf(text); if (ph) c.phone = ph;
  }

  const i = c.files.findIndex(f => !f.kind);
  if (i >= 0) {
    await save({ ...c, step: 'kind', ask: i });
    await say(`${c.files.length > 1 ? `קובץ ${i + 1}` : 'הקובץ'} – מה זה? ${G('תענה', 'תעני')} רק במספר:\n1. תעודת זהות\n2. הסכם סודיות`);
    return true;
  }
  await save({ ...c, step: 'confirm', ask: null });
  await say(`רק לוודא:\n📞 לקוח: ${c.client ? c.client + ' ' : ''}${c.phone}\n${c.files.map((f, k) => `📎 ${k + 1}. ${DESC[f.kind]}`).join('\n')}\n\nלהעלות לתיק? ${G('תענה', 'תעני')} רק במספר:\n1. כן\n2. לא`);
  return true;
}

export async function docsResult(docs, j, send) {
  const cfg = docs['config/main'] || {};
  const mgrs = cfg.mgrGroup ? [['הנהלה', cfg.mgrGroup]] : [['חיים', cfg.mgrPhone], ['עידו', cfg.idoPhone], ['בן', cfg.partnerPhone]].filter(x => x[1]);
  const cl = `${j.client || ''} ${j.phone}`.trim(), list = (j.files || []).map(f => f.desc).join(' + ');
  if (j.status === 'done') {
    if (j.chat) await send(j.chat, `הועלה לתיק של ${cl} ✅\n📎 ${list}`);
    for (const [nm, ph] of mgrs) if (j.rep !== 'owner' || nm !== 'חיים') await send(ph, `היי ${nm} 👋\n📎 ${j.repName} שלח לי מסמכים והעליתי לתיק של ${cl}:\n${list}`);
  } else {
    if (j.chat) await send(j.chat, j.notFound ? `לא מצאתי בבמבי לקוח עם הטלפון ${j.phone} 🤔 ${j.rep === 'owner' ? '' : 'העברתי לעידו.'}` : `לא הצלחתי להעלות את המסמכים 🙏 ${j.rep === 'owner' ? `(${String(j.error || '').slice(0, 120)})` : 'העברתי לעידו.'}`);
    if (j.rep !== 'owner') for (const [nm, ph] of mgrs) await send(ph, `היי ${nm} 👋\n⚠️ ${j.repName} שלח מסמכים ללקוח ${cl} ולא הצלחתי להעלות לבמבי – צריך ידנית.\n(${j.notFound ? 'הלקוח לא נמצא' : String(j.error || '').slice(0, 120)})`);
  }
}
