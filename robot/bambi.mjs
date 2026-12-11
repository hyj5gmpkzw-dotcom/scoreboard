// Bambi robot: reads today's numbers from Bambi (BMBY) and sends them to the scoreboard site.
// Env: BAMBI_USER, BAMBI_PASS, SITE_URL (e.g. https://xxx.netlify.app), ROBOT_TOKEN
// Optional: STATE_FILE (saved login session, default robot/state.json), DRY=1 (print, don't send)
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'https://mbeat.bmby.com';
const STATE = process.env.STATE_FILE || 'robot/state.json';
const TZ = 'Asia/Jerusalem';
const now = new Date();
const date = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
const time = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
const clean = s => String(s || '').replace(/[‎‏]/g, '').replace(/\s+/g, ' ').trim();
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function shot(page, name) { try { fs.mkdirSync('robot/shots', { recursive: true }); await page.screenshot({ path: `robot/shots/${name}.png`, fullPage: true }); } catch {} }

// The report pages render inside an iframe; return the frame that holds `text`.
async function frameWith(page, text, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    for (const f of page.frames()) {
      try { if (await f.locator(`text=${text}`).first().count()) return f; } catch {}
    }
    await page.waitForTimeout(500);
  }
  throw new Error('frame not found: ' + text);
}

async function ensureLogin(page) {
  await page.goto(BASE + '/MBeat/POld/main/Today.php', { waitUntil: 'domcontentloaded' });
  // Bambi redirects to the login page client-side, so wait until we know where we landed.
  for (let i = 0; i < 30; i++) {
    if (/identity\.bmby\.com/.test(page.url())) break;
    if (await page.locator('text=דוח פעילות נציגים').first().count().catch(() => 0)) { log('session ok'); return; }
    await page.waitForTimeout(1000);
  }
  if (!/identity\.bmby\.com/.test(page.url())) { await shot(page, 'start'); throw new Error('Bambi did not load (no menu and no login page)'); }
  log('logging in');
  if (!process.env.BAMBI_USER || !process.env.BAMBI_PASS) throw new Error('missing BAMBI_USER / BAMBI_PASS');
  await page.getByLabel('שם משתמש').fill(process.env.BAMBI_USER.trim());
  await page.getByLabel('סיסמא').fill(process.env.BAMBI_PASS.trim());
  await page.getByRole('button', { name: 'התחברות' }).click();
  await page.waitForURL(/mbeat\.bmby\.com/, { timeout: 45000 }).catch(() => {});
  await page.locator('text=דוח פעילות נציגים').first().waitFor({ timeout: 30000 }).catch(() => {});
  if (/identity\.bmby\.com/.test(page.url())) { await shot(page, 'login-failed'); throw new Error('login did not go through (wrong details or a verification step)'); }
  log('logged in');
}

// "All users" picker used on the old report pages.
async function pickAllUsers(f, label) {
  // the users picker sits in the cell labelled e.g. "משתמשים:" / "נציג:"
  const cell = `(//td[contains(., "${label}")][not(.//td[contains(., "${label}")])])[1]`;
  await f.locator(`xpath=${cell}//input[@type="text"]`).first().click();
  const all = f.locator(`xpath=(${cell}//td[.//input[@type="checkbox"] and not(.//td) and contains(., "הכל")])[1]//input[@type="checkbox"]`);
  if (!(await all.isChecked().catch(() => false))) await all.check({ force: true });
  await f.locator(`xpath=(${cell}//a[normalize-space()="אישור"])[1]`).click();
  await f.waitForTimeout(800);
}

async function rows(f) {
  return f.evaluate(() => [...document.querySelectorAll('tr')].map(tr => [...tr.children].map(td => ((td.innerText || '').trim() || [...td.querySelectorAll('img')].map(i => i.alt || i.title || '').join(' ')).replace(/\s+/g, ' ').trim())));
}

// ---- 1) Activity per rep (old "פעילות" report) ----
async function readActivity(page) {
  await page.goto(BASE + '/MBeat/POld/reports/ActivityReportGeneric.php', { waitUntil: 'domcontentloaded' });
  let f = await frameWith(page, 'תקופת הצגה');
  await f.locator('xpath=//tr[not(.//tr) and contains(., "פעילות") and not(contains(., "כניסת"))]//input[@type="radio"]').first().check({ force: true }).catch(() => {});
  await f.locator('select').first().selectOption({ label: 'היום' }).catch(() => {});
  await pickAllUsers(f, 'משתמשים:');
  await f.getByRole('button', { name: 'בצע' }).click();
  await page.waitForTimeout(4000);
  f = await frameWith(page, 'משימות שבוצעו');
  const R = await rows(f);
  const hi = R.findIndex(r => r.includes('נציג') && r.includes('משימות שבוצעו'));
  if (hi < 0) { await shot(page, 'activity'); throw new Error('activity table not found'); }
  const H = R[hi], col = n => H.indexOf(n);
  const out = [];
  for (const r of R.slice(hi + 1)) {
    if (r.length !== H.length) continue;
    const name = clean(r[col('נציג')]);
    if (!name || /סה.?כ/.test(name)) continue;
    out.push({
      name,
      meetingsCreated: r[col('פגישות שיצרתי')], tasksCreated: r[col('משימות שיצרתי')],
      meetingsDone: r[col('פגישות שבוצעו')], meetingsCanceled: r[col('פגישות שבוטלו')],
      tasksDone: r[col('משימות שבוצעו')]
    });
  }
  log('activity rows', out.length);
  return out;
}

// ---- 2) Login / work hours (same page, "כניסת משתמשים") ----
async function readLogins(page) {
  await page.goto(BASE + '/MBeat/POld/reports/ActivityReportGeneric.php', { waitUntil: 'domcontentloaded' });
  let f = await frameWith(page, 'תקופת הצגה');
  await f.locator('xpath=//tr[not(.//tr) and contains(., "כניסת משתמשים")]//input[@type="radio"]').first().check({ force: true });
  await f.locator('select').first().selectOption({ label: 'היום' }).catch(() => {});
  await pickAllUsers(f, 'משתמשים:');
  await f.getByRole('button', { name: 'בצע' }).click();
  await page.waitForTimeout(4000);
  f = await frameWith(page, 'שעת הכניסה הראשונה');
  const R = await rows(f), out = [];
  let name = null;
  for (let i = 0; i < R.length; i++) {
    const r = R[i];
    if (r.length === 1 && r[0] && R[i + 1]?.includes('שעת הכניסה הראשונה')) { name = clean(r[0]); continue; }
    if (name && r.length >= 6 && /^\d{2}\/\d{2}\/\d{2}/.test(r[0])) {
      const t = x => (/^\d{1,2}:\d{2}/.test(x) ? x.slice(0, 5) : '');
      out.push({ name, first: t(r[2]), last: t(r[3]), work: t(r[5]) || t(r[4]) });
      name = null;
    }
  }
  log('login rows', out.length);
  return out;
}

// ---- 3) Today's meetings from the old calendar (V = בוצע, X = בוטל / לא בוצע, empty = pending) ----
async function readCalendar(page) {
  await page.goto(BASE + '/MBeat/POld/CRMTasks/Calendar.php', { waitUntil: 'domcontentloaded' });
  let f = await frameWith(page, 'תצוגה');
  const sel = async (label, opt) => {
    const s = f.locator(`xpath=//td[contains(normalize-space(),"${label}")][not(.//td[contains(normalize-space(),"${label}")])]//select`).first();
    await s.selectOption({ label: opt }); await page.waitForTimeout(2500);
    f = await frameWith(page, 'תצוגה');
  };
  await sel('תצוגה:', 'יומי');
  await sel('פעילות:', 'פגישה');
  await pickAllUsers(f, 'נציג:'); await page.waitForTimeout(3000); f = await frameWith(page, 'תצוגה');
  const read = async () => {
    const R = await rows(f);
    return R.filter(r => r.length >= 7 && /^\d{1,2}:\d{2}/.test(r[2] || '') && /פגישה/.test(r[3] || 'פגישה'))
      .map(r => ({ time: r[2].slice(0, 5).padStart(5, '0'), coord: clean(r[4]), client: clean(r[5]), type: clean(r[6]), phone: ((r[7] || '').match(/0\d{8,9}/) || [''])[0] }));
  };
  const key = m => [m.time, m.coord, m.client].join('|');
  const all = await read();
  if (!all.length) { await shot(page, 'cal-empty'); try { fs.writeFileSync('robot/shots/cal-rows.json', JSON.stringify((await rows(f)).filter(r => r.join('').length < 400).slice(0, 120), null, 0)); } catch {} }
  const marks = {};
  for (const [opt, mark] of [['בוצע', 'V'], ['בוטל', 'X']]) {
    await sel('סטטוס משימות:', opt);
    for (const m of await read()) marks[key(m)] = mark;
  }
  await sel('סטטוס משימות:', 'הכל');
  const out = all.map(m => ({ ...m, mark: marks[key(m)] || '' }));
  log('meetings', out.length, out.filter(m => m.mark).length, 'marked');
  return out;
}


// ---- 4) ToChat (dialer): calls per rep, from the "ביצועים" real-time table ----
async function readToChat() {
  const dir = process.env.TOCHAT_PROFILE;
  if (!dir || !fs.existsSync(dir)) return null;
  const ctx = await chromium.launchPersistentContext(dir, { headless: !process.env.HEADED, locale: 'he-IL', timezoneId: TZ, viewport: { width: 1400, height: 1000 }, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  try {
    // Chromium drops session cookies when the profile closes; ToChat keeps its login in one, so save and restore them.
    const ck = dir + '-cookies.json';
    try { if (fs.existsSync(ck)) await ctx.addCookies(JSON.parse(fs.readFileSync(ck, 'utf8'))); } catch {}
    const saveCk = async () => { try { fs.writeFileSync(ck, JSON.stringify(await ctx.cookies())); } catch {} };
    const page = ctx.pages()[0] || await ctx.newPage();
    await page.goto('https://app.tochat.co.il/representatives', { waitUntil: 'domcontentloaded' });
    let ok = false;
    for (let i = 0; i < 45 && !ok; i++) { ok = !!(await page.locator('text=שיחות יוצאות').first().count().catch(() => 0)); if (!ok) await page.waitForTimeout(1000); }
    if (!ok) { await shot(page, 'tochat'); throw new Error(/login|signin|auth/i.test(page.url()) ? 'ToChat needs a manual login (run tochat-login.bat)' : 'ToChat page did not load: ' + page.url()); }
    await page.waitForTimeout(2500);
    const R = await page.evaluate(() => [...document.querySelectorAll('tr')].map(tr => [...tr.children].map(td => (td.innerText || '').replace(/\s+/g, ' ').trim())));
    const hi = R.findIndex(r => r.some(c => /שם/.test(c)) && r.some(c => /שיחות יוצאות/.test(c)));
    if (hi < 0) { await shot(page, 'tochat'); throw new Error('ToChat table not found'); }
    const H = R[hi], col = re => H.findIndex(c => re.test(c)), n = x => { const m = /-?\d+/.exec(x || ''); return m ? +m[0] : null; };
    const iName = col(/שם/), iStat = col(/סטטוס|חייגן/), iCalls = col(/שיחות יוצאות/), iHand = col(/נוהלו/), iClose = col(/סגירות/);
    const out = R.slice(hi + 1).filter(r => r.length === H.length && clean(r[iName])).map(r => ({
      name: clean(r[iName]), status: clean([r[col(/חייגן/)], r[col(/סטטוס/)]].filter(Boolean).join(' ')),
      calls: n(r[iCalls]), handled: n(r[iHand]), closings: n(r[iClose])
    }));
    await saveCk();
    log('tochat rows', out.length);
    return out;
  } finally { await ctx.close(); }
}

// ---- 1b) Leads per rep: the newer "פעילות נציגים" page (Bambi 3D). Reads the Kendo grid's data directly.
async function readLeads(page) {
  await page.goto(BASE + '/MBeat/Pages/CallCenter/RepresentativesActivityReport/', { waitUntil: 'domcontentloaded' });
  const grid = async () => page.evaluate(() => { const g = window.jQuery && jQuery(".k-grid[bound-id='AgentActRep']").data('kendoGrid'); return g ? g.dataSource.data().toJSON() : null; }).catch(() => null);
  let data = null;
  for (let i = 0; i < 30 && !data; i++) { data = await grid(); if (!data) await page.waitForTimeout(1000); }
  if (!data) throw new Error('leads grid not found');
  // The report remembers its last period; make sure it is "היום".
  const label = async () => (await page.locator('body').innerText().catch(() => '')).match(/(היום|אתמול|השבוע|החודש)\s*\n?\s*\d{2}\.\d{2}\.\d{2}/)?.[1];
  if ((await label()) !== 'היום') {
    try {
      await page.locator('i.fa-filter, [class*="filter"]').filter({ visible: true }).first().click();
      await page.getByText('טווח זמן').first().waitFor({ timeout: 5000 });
      await page.locator('xpath=//*[normalize-space(text())="טווח זמן"]/following::*[contains(@class,"k-dropdown") or contains(@class,"k-picker") or self::select][1]').first().click();
      await page.locator('li:visible', { hasText: /^\s*היום\s*$/ }).first().click();
      await page.getByText('בצע', { exact: true }).filter({ visible: true }).first().click();
      await page.waitForTimeout(4000);
      data = await grid();
    } catch (e) { log('leads: could not switch to today', e.message); }
    if ((await label()) !== 'היום') { await shot(page, 'leads'); throw new Error('leads report is not on today'); }
  }
  const out = data.filter(r => r.AgentName).map(r => ({ name: clean(r.AgentName), leads: r.ReceivedLeads ?? 0, leadsHandled: r.Handled ?? 0 }));
  log('leads rows', out.length);
  return out;
}

// ---- 3b) Calendar for a whole range (14 days back .. 14 ahead) from the calendar's print report.
// The report embeds each meeting's raw record: Status (completed / canceled / new), start time, client, owner, created time.
const ilParts = (sec) => { const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(sec * 1000)); const g = t => f.find(x => x.type === t).value; return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour').replace('24', '00')}:${g('minute')}` }; };
const ilMidnight = d => { for (const off of ['+02:00', '+03:00']) { const t = Date.parse(`${d}T00:00:00${off}`) / 1000; const p = ilParts(t); if (p.date === d && p.time === '00:00') return t; } return Date.parse(`${d}T00:00:00+02:00`) / 1000; };
const addD = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
async function readCalRange(page) {
  const f = await frameWith(page, 'תצוגה');
  const href = await f.locator('a[href*="Report.php?i=191"]').first().getAttribute('href');
  const m = /'(\/reports\/Report\.php\?[^']+)'/.exec(href || ''); if (!m) throw new Error('print link not found');
  // The print report covers one week per request, so read 4 weeks: 2 back, this one, 1 ahead.
  const ws = addD(date, -new Date(date + 'T12:00:00Z').getUTCDay());
  const from = addD(ws, -14), to = addD(ws, 13);
  const g = (b, re) => (re.exec(b) || [])[1];
  const items = [];
  for (let w = from; w <= to; w = addD(w, 7)) {
    const u = new URL('https://www.bmby.com' + m[1]);
    u.searchParams.set('ViewType', '1'); u.searchParams.set('DateStart', String(ilMidnight(w))); u.searchParams.set('DateEnd', String(ilMidnight(addD(w, 7))));
    u.searchParams.set('TaskStatus', '0'); u.searchParams.set('Activity', '2');
    const res = await page.request.get(u.toString());
    const h = new TextDecoder('utf-8').decode(await res.body());
    for (const blk of h.split('[TaskID] =>').slice(1)) {
      const startSec = +g(blk, /\[DateStart\] => MongoDate Object\s*\(\s*\[sec\] => (\d+)/);
      if (!startSec) continue;
      const ins = +g(blk, /\[DateInsert\] => MongoDate Object\s*\(\s*\[sec\] => (\d+)/);
      const owner = g(blk, /\[UserName\] => ([^\[\n]+?)\s*\[TaskOwner\] => 1/) || g(blk, /\[UserName\] => ([^\[\n]+?)\s*\)/) || '';
      const after = blk.slice(Math.max(0, blk.indexOf('[SubProductID]')));
      const p = ilParts(startSec), c = ins ? ilParts(ins) : null;
      items.push({ date: p.date, time: p.time, coord: clean(owner), client: clean(g(blk, /\[ClientName\] => ([^\[\n]+?)\s*\[/) || ''), phone: (after.match(/0\d{8,9}/) || [''])[0],
        status: g(blk, /\[Status\] => (\w+)/) || '', created: c ? c.date : '', createdBy: g(blk, /\[CreateUserID\] => (\d+)/) || '', taskId: (/^\s*(\d+)/.exec(blk) || [])[1] || '', clientId: g(blk, /\[ClientID\] => (\d+)/) || '' });
    }
  }
  log('calendar range', from, to, items.length);
  return { from, to, items };
}

// ---- Backfill: new leads per rep for past days (LEADS_BACKFILL=YYYY-MM-DD:YYYY-MM-DD). Sets the report's own date range.
async function readLeadsDay(page, d) {
  await page.goto(BASE + '/MBeat/Pages/CallCenter/RepresentativesActivityReport/', { waitUntil: 'domcontentloaded' });
  const grid = async () => page.evaluate(() => { const g = window.jQuery && jQuery(".k-grid[bound-id='AgentActRep']").data('kendoGrid'); return g ? g.dataSource.data().toJSON() : null; }).catch(() => null);
  for (let i = 0; i < 30 && !(await grid()); i++) await page.waitForTimeout(1000);
  await page.locator('i.fa-filter, [class*="filter"]').filter({ visible: true }).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  const [y, m, dd] = d.split('-').map(Number);
  const set = await page.evaluate(([y, m, dd]) => {
    const pk = [...document.querySelectorAll('[data-role=datepicker],[data-role=datetimepicker]')].map(e => jQuery(e).data('kendoDatePicker') || jQuery(e).data('kendoDateTimePicker')).filter(Boolean);
    if (pk.length < 2) return pk.length;
    const from = new Date(y, m - 1, dd, 0, 0, 0), to = new Date(y, m - 1, dd, 23, 59, 0);
    pk[0].value(from); pk[0].trigger('change'); pk[1].value(to); pk[1].trigger('change');
    return pk.length;
  }, [y, m, dd]);
  if (set < 2) throw new Error('date pickers not found (' + set + ')');
  await page.getByText('בצע', { exact: true }).filter({ visible: true }).first().click();
  await page.waitForTimeout(5000);
  const txt = await page.locator('body').innerText().catch(() => '');
  const want = `${String(dd).padStart(2, '0')}.${String(m).padStart(2, '0')}.${String(y).slice(2)}`;
  if (!txt.includes(want)) { await shot(page, 'leads-' + d); throw new Error('report not on ' + want); }
  const data = await grid();
  return (data || []).filter(r => r.AgentName).map(r => ({ name: clean(r.AgentName), leads: r.ReceivedLeads ?? 0 }));
}
async function backfillLeads(page, spec) {
  const [a, b] = spec.split(':');
  for (let d = a; d <= b; d = addD(d, 1)) {
    if (new Date(d + 'T12:00:00Z').getUTCDay() > 4) continue;
    try {
      const L = await readLeadsDay(page, d);
      const r = await fetch(process.env.SITE_URL.replace(/\/$/, '') + '/api/ingest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-robot': process.env.ROBOT_TOKEN }, body: JSON.stringify({ date: d, time: '23:00', activity: L }) });
      log('backfill', d, L.length, 'reps,', L.reduce((s, x) => s + (x.leads || 0), 0), 'leads ->', r.status);
    } catch (e) { log('backfill FAILED', d, e.message); }
  }
}

// Day state: after everyone has disconnected (site says eod) the robot sleeps until tomorrow;
// each morning it only checks logins until the first rep connects, then runs fully.
const DAYF = path.join(path.dirname(STATE), 'day-state.json');
const readDay = () => { try { const x = JSON.parse(fs.readFileSync(DAYF, 'utf8')); return x.date === date ? x : { date }; } catch { return { date }; } };
const writeDay = x => { try { fs.writeFileSync(DAYF, JSON.stringify({ ...x, date })); } catch {} };

// 20:00 – screenshot of today's final board (TV view) for the company WhatsApp group.
async function boardShot() {
  const browser = await chromium.launch({ headless: !process.env.HEADED, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    await page.goto(process.env.SITE_URL.replace(/\/$/, '') + '/tv', { waitUntil: 'networkidle' });
    await page.waitForTimeout(4000);
    await page.getByText('לוח התוצאות', { exact: true }).first().click().catch(() => {});
    await page.waitForTimeout(3000);
    const png = await page.screenshot({ type: 'png' });
    const r = await fetch(process.env.SITE_URL.replace(/\/$/, '') + '/api/board-image?date=' + date, { method: 'POST', headers: { 'content-type': 'image/png', 'x-robot': process.env.ROBOT_TOKEN }, body: png });
    log('board image ->', r.status, await r.text().catch(() => ''));
    return r.ok;
  } finally { await browser.close(); }
}

// ---- LEARN mode (read-only): open one meeting from the old calendar and dump what the edit screens look like. Never saves.
async function learn(page) {
  const out = path.join(path.dirname(STATE), 'learn'); fs.mkdirSync(out, { recursive: true });
  const dump = async (name, fr) => {
    try {
      const info = await fr.evaluate(() => {
        const lab = el => (el.labels?.[0]?.innerText || el.closest('td')?.previousElementSibling?.innerText || el.closest('tr')?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        return {
          url: location.href, title: document.title,
          fields: [...document.querySelectorAll('input,select,textarea')].filter(e => e.type !== 'hidden' || e.name).slice(0, 250).map(e => ({ tag: e.tagName, type: e.type, name: e.name, id: e.id, value: (e.value || '').slice(0, 60), label: lab(e), options: e.tagName === 'SELECT' ? [...e.options].slice(0, 60).map(o => o.text.trim() + '=' + o.value) : undefined })),
          buttons: [...document.querySelectorAll('button,input[type=button],input[type=submit],a,img[onclick],[onclick]')].slice(0, 300).map(e => ({ tag: e.tagName, text: (e.innerText || e.value || e.title || e.alt || '').replace(/\s+/g, ' ').trim().slice(0, 50), onclick: (e.getAttribute('onclick') || e.getAttribute('href') || '').slice(0, 160) })).filter(b => b.text || b.onclick),
        };
      });
      fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify(info, null, 1));
      fs.writeFileSync(path.join(out, name + '.html'), (await fr.content()).slice(0, 400000));
    } catch (e) { log('learn dump failed', name, e.message); }
  };
  await page.goto(BASE + '/MBeat/POld/CRMTasks/Calendar.php', { waitUntil: 'domcontentloaded' });
  let f = await frameWith(page, 'תצוגה');
  await f.locator(`xpath=//td[contains(normalize-space(),"פעילות:")][not(.//td[contains(normalize-space(),"פעילות:")])]//select`).first().selectOption({ label: 'פגישה' }); await page.waitForTimeout(2500);
  f = await frameWith(page, 'תצוגה');
  await pickAllUsers(f, 'נציג:'); await page.waitForTimeout(3000); f = await frameWith(page, 'תצוגה');
  await dump('1-calendar', f); await page.screenshot({ path: path.join(out, '1-calendar.png'), fullPage: true });
  // open a past meeting's edit window and its client file directly (read-only, nothing is saved)
  const tid = process.env.LEARN_TASK || '198198563', cid = process.env.LEARN_CLIENT || '1132639208';
  for (const [name, u] of [['2-taskedit', '/CRMTasks/TaskEdit.php?TaskID=' + tid], ['3-client', '/clients/Client.php?ClientID=' + cid + '&CommentID=' + tid]]) {
    const pg = await page.context().newPage();
    await pg.goto('https://www.bmby.com' + u, { waitUntil: 'domcontentloaded' }).catch(e => log('learn goto', e.message));
    await pg.waitForTimeout(5000);
    let k = 0; for (const fr of pg.frames()) await dump(`${name}-${k++}`, fr);
    await pg.screenshot({ path: path.join(out, name + '.png'), fullPage: true }).catch(() => {});
    await pg.close();
  }
  log('learn done ->', out);
}

async function main() {
  const day = readDay();
  if (time >= '20:00' && time <= '20:14' && !day.board && !process.env.LEADS_BACKFILL) {
    try { if (await boardShot()) { day.board = time; writeDay(day); } } catch (e) { log('FAILED board image', e.message); }
  }
  if (day.sleep && !process.env.FORCE && !process.env.LEADS_BACKFILL && !process.env.CAL_ONLY) { log('sleeping – everyone disconnected at', day.sleep); return; }
  const browser = await chromium.launch({ headless: !process.env.HEADED, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  const ctx = await browser.newContext({ locale: 'he-IL', timezoneId: TZ, viewport: { width: 1400, height: 1000 }, ...(fs.existsSync(STATE) ? { storageState: STATE } : {}) });
  const page = await ctx.newPage();
  const payload = { date, time };
  try {
    await ensureLogin(page);
    await ctx.storageState({ path: STATE });
    if (process.env.LEADS_BACKFILL) { await backfillLeads(page, process.env.LEADS_BACKFILL); return; }
    if (process.env.LEARN) { await learn(page); return; }
    if (process.env.CAL_ONLY) { // weekend: refresh only the calendar range (for Friday/Saturday reminders)
      try { payload.cal = await readCalendar(page); } catch (e) { log('FAILED cal', e.message); }
      try { payload.calRange = await readCalRange(page); } catch (e) { log('FAILED calRange', e.message); }
      await ctx.storageState({ path: STATE });
    } else {
    if (!day.awake && !process.env.FORCE) { // morning gate: wait for the first rep to log in
      const lg = await readLogins(page).catch(e => { log('FAILED login check', e.message); return null; });
      if (!lg || !lg.some(r => r.first)) { log('waiting – nobody logged in yet'); return; }
      day.awake = time; writeDay(day); payload.login = lg; log('first login seen – starting the day');
    }
    for (const [k, fn] of [['activity', readActivity], ['login', readLogins], ['cal', readCalendar], ['calRange', readCalRange]]) {
      if (k === 'login' && payload.login) continue;
      try { payload[k] = await fn(page); } catch (e) { log('FAILED', k, e.message); await shot(page, k); }
    }
    try { // add today's new leads to the activity rows (by rep name)
      const L = await readLeads(page);
      payload.activity = payload.activity || [];
      for (const l of L) { const a = payload.activity.find(r => clean(r.name) === l.name); if (a) a.leads = l.leads; else if (l.leads) payload.activity.push({ name: l.name, leads: l.leads }); }
    } catch (e) { log('FAILED leads', e.message); }
    await ctx.storageState({ path: STATE });
    }
  } finally { await browser.close(); }
  if (!process.env.CAL_ONLY) try { const tc = await readToChat(); if (tc) payload.tochat = tc; } catch (e) { log('FAILED tochat', e.message); payload.tochatError = e.message; }
  if (!payload.activity && !payload.login && !payload.cal && !payload.calRange) throw new Error('nothing read from Bambi');
  if (process.env.DRY) { console.log(JSON.stringify(payload, null, 1)); return; }
  const r = await fetch(process.env.SITE_URL.replace(/\/$/, '') + '/api/ingest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-robot': process.env.ROBOT_TOKEN }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  log('site answered', r.status, JSON.stringify(j));
  if (j.eod) { writeDay({ ...readDay(), sleep: time }); log('everyone disconnected – sleeping until tomorrow'); }
  if (!r.ok) process.exit(1);
}
async function report(status, msg) {
  if (!process.env.SITE_URL || process.env.DRY) return;
  try { await fetch(process.env.SITE_URL.replace(/\/$/, '') + '/api/ingest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-robot': process.env.ROBOT_TOKEN }, body: JSON.stringify({ status, msg, host: process.env.COMPUTERNAME || process.env.HOSTNAME || '' }) }); } catch {}
}
main().then(() => report('ok', 'last run ' + time)).catch(async e => { console.error(e); await report('error', time + ' ' + (e.stack || e.message || String(e))); process.exit(1); });
