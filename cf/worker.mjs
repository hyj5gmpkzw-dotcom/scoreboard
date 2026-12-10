// Cloudflare Worker for the scoreboard: serves ./public and the /api endpoints.
// Data lives in one Durable Object (SQLite-backed, free plan), one storage key per document ("doc:<path>").
import { DurableObject } from 'cloudflare:workers';
import { applyIngest } from './ingest-core.mjs';

const okPath = p => typeof p === 'string' && /^(config|reps|days)\/[^/]+$/.test(p);
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

async function tokenFor(env, c) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode((env.TOKEN_SECRET || 'scoreboard') + ':' + c), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode('admin'));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const isAdmin = async (req, env) => !!env.ADMIN_CODE && req.headers.get('x-auth') === await tokenFor(env, env.ADMIN_CODE);

// ---- WhatsApp via Green API (secrets GREEN_ID, GREEN_TOKEN; optional GREEN_URL) ----
const waChat = to => { to = String(to || '').trim(); if (/@[cg]\.us$/.test(to)) return to; let d = to.replace(/\D/g, ''); if (d.startsWith('00')) d = d.slice(2); if (d.startsWith('0')) d = '972' + d.slice(1); return d.length >= 11 ? d + '@c.us' : ''; };
async function waSend(env, to, message) {
  if (!env.GREEN_ID || !env.GREEN_TOKEN) return { ok: false, error: 'WhatsApp not configured' };
  const chatId = waChat(to); if (!chatId) return { ok: false, error: 'bad number' };
  const base = (env.GREEN_URL || 'https://api.green-api.com').replace(/\/$/, '');
  const r = await fetch(`${base}/waInstance${env.GREEN_ID}/sendMessage/${env.GREEN_TOKEN}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chatId, message }) });
  const j = await r.json().catch(() => ({}));
  return r.ok && j.idMessage ? { ok: true, id: j.idMessage } : { ok: false, error: j.message || ('HTTP ' + r.status) };
}
const hm = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };

export class Store extends DurableObject {
  async all() {
    const m = await this.ctx.storage.list({ prefix: 'doc:' });
    const docs = {};
    for (const [k, v] of m) docs[k.slice(4)] = v;
    return docs;
  }
  async read() { return this.all(); }
  async write(op) {
    const s = this.ctx.storage;
    if (op.op === 'set' && okPath(op.path)) { await s.put('doc:' + op.path, op.data); return { ok: true }; }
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
    if (day && r.status === 200) { try { if (await this.alerts(db.docs, day, b.time)) r.changed.push('days/' + b.date); } catch (e) {} }
    for (const k of [...new Set(r.changed)]) await this.ctx.storage.put('doc:' + k, db.docs[k]);
    return r;
  }
  // A rep who logged in today and has been out of Bambi 10+ min (and isn't active in ToChat) gets one WhatsApp per disconnect; so does the manager.
  async alerts(docs, day, time) {
    const env = this.env, cfg = docs['config/main'] || {};
    if (!env.GREEN_ID || cfg.waAlerts === false) return false;
    const now = hm(time), from = hm(cfg.alertFrom || '08:30'), until = hm(cfg.alertUntil || '17:00'), off = +(cfg.paceOff || 10);
    if (now == null || now < from || now > until) return false;
    day.offAlert = day.offAlert || {}; let changed = false;
    for (const [id, lg] of Object.entries(day.login || {})) {
      if (!lg.first) continue;
      const last = hm(lg.last), tc = hm(day.tcActive?.[id]);
      const offNow = last != null && now - last > off && !(tc != null && now - tc <= off);
      if (!offNow) { if (day.offAlert[id]) { delete day.offAlert[id]; changed = true; } continue; }
      if (day.offAlert[id]) continue;
      day.offAlert[id] = time; changed = true;
      const rep = docs['reps/' + id] || {}, first = String(rep.name || '').split(' ')[0];
      if (rep.phone) await waSend(env, rep.phone, `היי ${first}, המערכת זיהתה שהתנתקת (יציאה אחרונה ב־${lg.last}). שים לב להתחבר מחדש, ואם אתה באמצע עבודה – בדוק למה זוהית כמנותק.`);
      for (const ph of new Set([cfg.mgrPhone, cfg.idoPhone].filter(Boolean))) await waSend(env, ph, `⚠️ ${rep.name || 'מתאם'} מנותק מ־${lg.last} (כבר ${now - last} דק׳).`);
    }
    return changed;
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    if (p === '/tv') return Response.redirect(url.origin + '/#tv', 302);
    const db = env.DB.get(env.DB.idFromName('main'));

    if (p === '/api/db') {
      if (req.method === 'GET') return json({ docs: await db.read() });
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
    if (p === '/api/login') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      const b = await req.json().catch(() => ({}));
      if (!env.ADMIN_CODE || String(b.code || '') !== env.ADMIN_CODE) { await new Promise(r => setTimeout(r, 800)); return json({ ok: false }, 401); }
      return json({ token: await tokenFor(env, env.ADMIN_CODE) });
    }
    if (p === '/api/ingest') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      if (!env.ROBOT_TOKEN || req.headers.get('x-robot') !== env.ROBOT_TOKEN) return json({ error: 'unauthorized' }, 401);
      const b = await req.json().catch(() => null);
      const r = await db.ingest(b);
      return json(r.body, r.status);
    }
    if (p === '/api/wa') {
      if (req.method !== 'POST') return json({ error: 'method' }, 405);
      if (!await isAdmin(req, env)) return json({ error: 'unauthorized' }, 401);
      const b = await req.json().catch(() => ({}));
      if (b.status) return json({ configured: !!(env.GREEN_ID && env.GREEN_TOKEN) });
      const r = await waSend(env, b.to, String(b.text || '').slice(0, 4000));
      return json(r, r.ok ? 200 : 400);
    }
    if (p === '/api/ocr') return json({ error: 'זיהוי תמונות לא זמין בשרת הזה – הנתונים מגיעים מהרובוט.' }, 501);
    if (p.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(req);
  }
};
