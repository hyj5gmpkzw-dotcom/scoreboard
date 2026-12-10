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
    for (const k of r.changed) await this.ctx.storage.put('doc:' + k, db.docs[k]);
    return r;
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
    if (p === '/api/ocr') return json({ error: 'זיהוי תמונות לא זמין בשרת הזה – הנתונים מגיעים מהרובוט.' }, 501);
    if (p.startsWith('/api/')) return json({ error: 'not found' }, 404);
    return env.ASSETS.fetch(req);
  }
};
