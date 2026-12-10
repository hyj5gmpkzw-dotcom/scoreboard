import { code, tokenFor } from '../lib/auth.mjs';
export default async req => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const b = await req.json().catch(() => ({}));
  const c = code();
  if (!c || String(b.code || '') !== c) { await new Promise(r => setTimeout(r, 800)); return Response.json({ ok: false }, { status: 401 }); }
  return Response.json({ token: tokenFor(c) });
};
export const config = { path: '/api/login' };
