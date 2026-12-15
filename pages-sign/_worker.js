// Neutral domain for the signing pages (no personal name in the URL): proxies /s/* and /api/sign/* to the main worker.
const UP = 'https://scoreboard.haimarko-live.workers.dev';
export default {
  async fetch(req) {
    const u = new URL(req.url);
    if (!/^\/(s\/|api\/sign\/)/.test(u.pathname)) return new Response('<!doctype html><meta charset="utf-8"><title>חתימה דיגיטלית</title><body style="font-family:Arial;text-align:center;padding:60px;direction:rtl">✍️ מערכת חתימה דיגיטלית</body>', { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
    const h = new Headers(req.headers); h.set('x-sign-origin', u.origin);
    return fetch(new Request(UP + u.pathname + u.search, { method: req.method, headers: h, body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(), redirect: 'manual' }));
  }
};
