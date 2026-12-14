// חתימה ירוקה (2Sign) – send the NDA template for signature, and when it is signed upload the signed PDF to the
// client's Bambi file (robot "docs" job, description "הסכם סודיות חתום"). Credentials live in storage key '2sign'.
const API = 'https://api.2sign.co.il/api';

async function token(st) {
  const c = await st.get('2sign'); if (!c?.password && (!c?.clientId || !c?.secret)) throw new Error('חתימה ירוקה לא מחוברת');
  const t = await st.get('2sign:tok'); if (t && Date.now() - t.at < 40 * 60e3) return t.v;
  const tries = [...(c.password ? [{ Email: c.email || 'Haimarko.live@gmail.com', Password: String(c.password).replace(/^[("'“\[]+|[)"'”\]]+$/g, ''), RememberMe: false }] : []), { GrantType: 'client', ClientId: c.clientId, ClientSecret: c.secret, RememberMe: false }, { GrantType: 'client', ClientId: c.clientId, ClientSecret: c.secret }, { clientSecret: c.secret, RememberMe: false }];
  let v = null; const errs = [];
  for (const b of tries) {
    const r = await fetch(`${API}/Account/LoginApi`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(b) });
    const txt = await r.text(); try { const j = JSON.parse(txt); v = j.access_token || j.ResponseObject?.access_token || (typeof j === 'string' && j.length > 40 ? j : null); } catch { if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(txt.trim().replace(/"/g, ''))) v = txt.trim().replace(/"/g, ''); }
    if (v) break; errs.push(r.status + ' ' + txt.slice(0, 90));
  }
  if (!v) throw new Error('login failed: ' + errs.join(' | '));
  await st.put('2sign:tok', { v, at: Date.now() }); return v;
}
async function call(st, method, path, body) {
  const t = await token(st);
  const r = await fetch(API + path, { method, headers: { authorization: 'Bearer ' + t, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch {}
  return { ok: r.ok, status: r.status, j, txt };
}

export async function findTemplates(st, name) {
  const c = await st.get('2sign');
  const q = new URLSearchParams({ token: c.clientId, templateName: name });
  const r = await call(st, 'GET', `/v2/Templates/GetTemplateBySearchParams?${q}`);
  return r;
}

// send the NDA; returns { ok, guid, link }
export async function sendNda(st, { phone, name, email, requester }) {
  const c = await st.get('2sign'); if (!c?.ndaTemplateId) return { ok: false, error: 'אין לי עדיין את מספר התבנית של הסכם הסודיות' };
  const body = { TemplateId: +c.ndaTemplateId, ClientPhones: phone, ClientName: name || '', ...(email ? { ClientEmails: email } : {}), TaskSubject: 'הסכם סודיות – ח.מ דרך ארץ', Language: 1,
    IsSendOnCreation: true, IsSendSmsOnCreation: true, IsSendEmailOnCreation: !!email, AdditionalUserParamsObject: JSON.stringify({ phone, requester }) };
  const r = await call(st, 'POST', '/V2/Tasks/CreateTask', body);
  const guid = (/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(r.txt || '') || [])[0];
  if (!r.ok || !guid) return { ok: false, error: `${r.status} ${String(r.txt || '').slice(0, 150)}` };
  return { ok: true, guid, link: `https://app.2sign.co.il/he/Clients/DocSignature?guid=${guid}` };
}

export async function signedLink(st, guid) {
  const r = await call(st, 'GET', `/V2/BaseTasks/GetSignedTaskLocationBlob?guid=${encodeURIComponent(guid)}&fileDownloadType=0`);
  const o = r.j || {}, link = o.ResponseObject?.SignedTaskLinkBlob || (/^https:\/\//.test(o.Message || '') ? o.Message : '');
  return { signed: !!(o.ResponseObject?.IsSigned || link), link };
}

// a signed NDA -> robot uploads it to the Bambi file; the requester and managers are told by docsResult
export async function onSigned(st, guid) {
  const t = await st.get('nda:' + guid); if (!t || t.done) return false;
  const s = await signedLink(st, guid); if (!s.signed || !s.link) return false;
  t.done = Date.now(); await st.put('nda:' + guid, t);
  const jobs = (await st.get('bambi:jobs')) || [];
  jobs.push({ id: Date.now().toString(36), status: 'pending', at: new Date().toISOString(), action: 'docs', rep: t.repId || 'owner', repName: t.repName || 'חיים', chat: t.chat, phone: t.phone, client: t.name || '',
    files: [{ url: s.link, name: 'nda-signed.pdf', mime: 'application/pdf', desc: 'הסכם סודיות חתום' }], what: 'להעלות לתיק הלקוח: הסכם סודיות חתום (חתימה ירוקה)', meeting: { client: 'טלפון ' + t.phone, ph5: '', date: '', time: '' } });
  await st.put('bambi:jobs', jobs.slice(-200));
  return true;
}
