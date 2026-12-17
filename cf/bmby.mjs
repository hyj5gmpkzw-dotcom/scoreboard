// Bambi (BMBY) web service – SOAP v3. Credentials only from Worker secrets (never in the repo).
const NS = { tasks: 'http://www.bmby.com/WebServices/srv/v3/tasks.php', clients: 'http://www.bmby.com/WebServices/srv/v3/' };
const URL = { tasks: 'https://www.bmby.com/WebServices/srv/v3/tasks.php', clients: 'https://www.bmby.com/WebServices/srv/v3/' };
const esc = v => String(v ?? '').replace(/[<&>]/g, c => ({ '<': '&lt;', '&': '&amp;', '>': '&gt;' }[c]));
const unesc = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&amp;/g, '&');

export async function call(env, svc, op, params = {}) {
  const p = { Login: env.BMBY_WS_USER, Password: env.BMBY_WS_PASS, ProjectID: env.BMBY_PROJECT, ...params };
  const inner = Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `<${k}>${esc(v)}</${k}>`).join('');
  const body = `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:x="${NS[svc]}"><soapenv:Header/><soapenv:Body><x:${op}><Parameters>${inner}</Parameters></x:${op}></soapenv:Body></soapenv:Envelope>`;
  const r = await fetch(URL[svc], { method: 'POST', headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: `${NS[svc]}#${op}` }, body });
  const t = await r.text();
  if (!r.ok) throw new Error(`bmby ${op} ${r.status}: ${t.slice(0, 200)}`);
  const f = /<faultstring>([\s\S]*?)<\/faultstring>/.exec(t); if (f) throw new Error(`bmby ${op}: ${unesc(f[1]).slice(0, 200)}`);
  const m = /<(\w+)Return[^>]*>([\s\S]*?)<\/\1Return>/.exec(t) || /<return[^>]*>([\s\S]*?)<\/return>/.exec(t);
  return m ? unesc(m[2] ?? m[1]) : t;
}
// "<tasks><row><a>..</a>..</row>..</tasks>" -> [{a:..}]
export function rows(xml) {
  const out = [];
  for (const r of String(xml).matchAll(/<row>([\s\S]*?)<\/row>/g)) {
    const o = {}; for (const f of r[1].matchAll(/<(\w+)>([\s\S]*?)<\/\1>|<(\w+)\s*\/>/g)) { if (f[3]) { o[f[3]] = ''; continue; } o[f[1]] = f[2].replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1').trim(); }
    out.push(o);
  }
  return out;
}
export async function getAllJson(env, svc, params) {
  const s = await call(env, svc, 'GetAllJson', params); let j; try { j = JSON.parse(s); } catch { return { found: 0, rows: [], raw: s.slice(0, 500) }; }
  return { found: j.FoundRows, last: j.LastUniqID, rows: rows(j.Data || '') };
}
