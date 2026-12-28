/* Replaces the Claude artifact runtime (window.claude) with this site's own API. */
(function () {
  window.__sb2 = 1; // 28.12: marks the new client (the TV box's WebView served an old cached page for days)
  const hardReload = () => { try { const u = new URL(location.href); u.searchParams.set('v', Date.now()); if (window.top !== window.self) { try { window.top.location.replace('/tvwrap.html?v=' + Date.now()); } catch (e) { u.searchParams.set('stage', '1'); location.replace(u.toString()); } } else if (location.hash === '#tv' && !/HeadlessChrome/.test(navigator.userAgent) && (innerWidth !== 1600 || innerHeight !== 900)) location.replace('/tvwrap.html?v=' + Date.now()); else location.replace(u.toString()); } catch (e) { location.reload(); } };
  const TK = 'sb_token';
  const tok = () => { try { return localStorage.getItem(TK) || ''; } catch { return ''; } };
  const hdr = () => ({ 'content-type': 'application/json', 'x-auth': tok() });

  let docs = {}, loaded = false;
  const subs = [];
  let pull = async function () {
    try {
      const r = await fetch('/api/db', { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      docs = (await r.json()).docs || {};
      loaded = true;
      try { const d = ilDay(), day = docs['days/' + d] || {}, n = Object.keys(day.entries || {}).length; if (!window.__tvp || Date.now() - window.__tvp > 120000 || !n) { window.__tvp = Date.now(); fetch(`/api/tvping?h=${encodeURIComponent(location.hash)}&n=${n}&ut=${encodeURIComponent(day.updatedTime || '')}&cal=${(day.cal || []).length}&k=${Object.keys(docs).length}&w=${innerWidth}x${innerHeight}x${(() => { try { const e = document.createElement('span'); e.style.cssText = 'position:absolute;visibility:hidden;font-size:100px;line-height:1;font-family:Arial'; e.textContent = 'H'; document.body.appendChild(e); const h = e.getBoundingClientRect().height; e.remove(); return Math.round(h); } catch (x) { return 0; } })()}x${devicePixelRatio}`).catch(() => {}); } } catch (e) {}
      subs.forEach(s => { try { s(); } catch (e) { console.error(e); } });
    } catch (e) { console.warn('pull failed', e); try { fetch(`/api/tvping?err=${encodeURIComponent(String(e && e.message || e).slice(0, 120))}&h=${encodeURIComponent(location.hash)}`).catch(() => {}); } catch (x) {} }
  }
  // Quiet mode: once everyone has disconnected (today's day has "eod") and on Fri/Sat, check every 5 min instead of 20 s.
  const ilDay = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const quiet = () => { const d = ilDay(), wd = new Date(d + 'T12:00:00Z').getUTCDay(); return wd > 4 || !!docs['days/' + d]?.eod; };
  (function loop() { setTimeout(async () => { await pull(); loop(); }, quiet() ? 300000 : 20000); })();
  // 22.12: the TV kept an old page for hours. Reload when the site is updated, when the data stopped arriving for 3 min, or once a day.
  let okAt = Date.now(), ver = null; const t0 = Date.now();
  const _pull = pull; pull = async () => { await _pull(); if (loaded) okAt = Date.now(); };
  setInterval(async () => {
    try { const a = await Promise.all(['/', '/shim.js'].map(u => fetch(u, { cache: 'no-store' }).then(r => r.ok ? r.text() : ''))); if (a[0] && a[1]) { let h = 0; for (const c of a.join('|')) h = (h * 31 + c.charCodeAt(0)) | 0; if (ver != null && h !== ver) return hardReload(); ver = h; } } catch (e) {}
    if (Date.now() - okAt > 180000 || Date.now() - t0 > 20 * 3600e3) hardReload();
  }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) pull(); });

  const docSnap = p => ({ exists: p in docs, data: () => docs[p] });
  const colSnap = c => ({
    docs: Object.keys(docs).filter(k => k.startsWith(c + '/') && k.split('/').length === 2)
      .map(k => ({ id: k.slice(c.length + 1), data: () => docs[k] }))
  });
  function watch(fn) { subs.push(fn); if (loaded) fn(); }

  async function write(body) {
    const r = await fetch('/api/db', { method: 'POST', headers: hdr(), body: JSON.stringify(body) });
    if (r.status === 401) { const e = new Error('נדרשת כניסת מנהל'); e.code = 'denied'; throw e; }
    if (!r.ok) throw new Error('שמירה נכשלה (' + r.status + ')');
    return r.json();
  }

  const db = {
    doc: p => ({
      set: async data => { docs[p] = data; await write({ op: 'set', path: p, data }); subs.forEach(s => s()); },
      delete: async () => { delete docs[p]; await write({ op: 'delete', path: p }); subs.forEach(s => s()); },
      onSnapshot: (cb) => watch(() => cb(docSnap(p)))
    }),
    collection: c => ({ onSnapshot: (cb) => watch(() => cb(colSnap(c))) })
  };

  const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(blob); });
  const sample = {
    limits: async () => ({ images: { maxCount: 3 } }),
    json: async (prompt, opt = {}) => {
      const images = await Promise.all((opt.images || []).map(async b => ({ type: b.type || 'image/png', data: await b64(b) })));
      const r = await fetch('/api/ocr', { method: 'POST', headers: hdr(), body: JSON.stringify({ prompt, images }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || ('קריאת הצילום נכשלה (' + r.status + ')'));
      return j.result;
    }
  };

  const downloads = {
    save: async ({ filename, data }) => {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
  };

  const isAdmin = () => !!tok();
  const user = { isOwner: async () => isAdmin(), canEdit: async () => isAdmin() };

  window.claude = {
    use: async n => {
      if (n === 'db') { await pull(); if (!loaded) throw new Error('offline'); return db; }
      if (n === 'sample') return isAdmin() ? sample : null;
      if (n === 'downloads') return downloads;
      if (n === 'user') return user;
      return null;
    }
  };

  window.__auth = {
    login: async code => {
      const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
      if (!r.ok) return false;
      const { token } = await r.json();
      try { localStorage.setItem(TK, token); } catch {}
      return true;
    },
    logout: () => { try { localStorage.removeItem(TK); } catch {} },
    importDocs: async d => write({ op: 'import', docs: d }),
    wa: async (to, text) => { const r = await fetch('/api/wa', { method: 'POST', headers: hdr(), body: JSON.stringify({ to, text }) }); return r.json().catch(() => ({ ok: false })); },
    waStatus: async () => { const r = await fetch('/api/wa', { method: 'POST', headers: hdr(), body: JSON.stringify({ status: 1 }) }); return r.ok ? r.json() : { configured: false }; }
  };
})();
