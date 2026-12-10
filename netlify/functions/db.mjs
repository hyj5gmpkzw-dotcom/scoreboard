import { getStore } from '@netlify/blobs';
import { isAdmin } from '../lib/auth.mjs';
const store = () => getStore({ name: 'scoreboard', consistency: 'strong' });
const load = async () => (await store().get('db', { type: 'json' })) || { docs: {} };
const ok = p => typeof p === 'string' && /^(config|reps|days)\/[^/]+$/.test(p);

export default async req => {
  if (req.method === 'GET') {
    const db = await load();
    return Response.json({ docs: db.docs }, { headers: { 'cache-control': 'no-store' } });
  }
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!isAdmin(req)) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const b = await req.json().catch(() => null);
  if (!b) return Response.json({ error: 'bad json' }, { status: 400 });
  const db = await load();
  if (b.op === 'set' && ok(b.path)) db.docs[b.path] = b.data;
  else if (b.op === 'delete' && ok(b.path)) delete db.docs[b.path];
  else if (b.op === 'import' && b.docs && typeof b.docs === 'object') {
    let n = 0;
    for (const [p, v] of Object.entries(b.docs)) if (ok(p)) { db.docs[p] = v; n++; }
    await store().setJSON('db', db);
    return Response.json({ imported: n });
  } else return Response.json({ error: 'bad op' }, { status: 400 });
  await store().setJSON('db', db);
  return Response.json({ ok: true });
};
export const config = { path: '/api/db' };
