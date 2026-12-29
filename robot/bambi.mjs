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

// Campaigns: Bambi "דו"ח יחסי המרה" (ConversionRatios), this month + last month. The filter is saved per user,
// so it is put back to "החודש הקודם" at the end (what Haim had).
async function readCampaigns(page) {
  const out = [];
  await page.goto(BASE + '/MBeat/Pages/Reports/ConversionRatios/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(5000);
  for (const per of ['ThisMonth', 'LastMonth']) {
    await page.locator('li.main_filter md-icon-button').first().click(); await page.waitForTimeout(800);
    await page.locator('.select_time_range .selection').first().click(); await page.waitForTimeout(500);
    await page.locator('li#' + per).first().click(); await page.waitForTimeout(500);
    await page.locator('ul.popup_master_btns.filter md-filled-button.accept').first().click();
    await page.waitForTimeout(6000);
    const r = await page.evaluate(() => {
      const el = [...document.querySelectorAll('.k-grid')].find(e => { const k = jQuery(e).data('kendoGrid'); return k && k.columns.some(c => c.field === 'Media'); });
      const k = el && jQuery(el).data('kendoGrid'); if (!k) return null;
      const rows = k.dataSource.data().map(x => ({ media: x.Media, type: x.MediaType, leads: x.TotalLeads, unique: x.UniqueLeads, newLeads: x.NewLeads, relevant: x.RelevantLeads, notRelevant: x.NotRelevant, notHandled: x.NotHandledLeads, meetingsSet: x.MeetingsCreated, meetingsCoordinated: x.MeetingsCoordinated, meetingsDone: x.MeetingsCompleted, meetingsCanceled: x.MeetingsCanceled, opportunities: x.SaleOpportunityCount, deals: x.TransactionsCount, dealsAmount: x.TransactionsAmount }));
      const range = (document.querySelector('.periodTimeRange .selected, .dates .periodTimeRange span:not([class=""])') || {}).innerText || (document.body.innerText.match(/\d{2}\.\d{2}\.\d{2}\s*-\s*\d{2}\.\d{2}\.\d{2}/) || [''])[0];
      return { rows, range };
    });
    if (!r) { log('campaigns: grid not found', per); continue; }
    const t = new Date(date + 'T12:00:00Z'); if (per === 'LastMonth') t.setUTCMonth(t.getUTCMonth() - 1);
    out.push({ month: t.toISOString().slice(0, 7), range: r.range, rows: r.rows });
    log('campaigns', per, r.rows.length, 'rows', r.rows.reduce((a, x) => a + (+x.leads || 0), 0), 'leads');
  }
  return out;
}

// New leads with the blue crown still open: saved query "חדשים 2026" in the report generator (מחולל דוחות).
async function readNewLeads(page, ctx) {
  await page.goto(BASE + '/MBeat/POld/reports/SearchGeneric.php?c=4/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(4000);
  const pop = ctx.waitForEvent('page', { timeout: 20000 }).catch(() => null);
  let clicked = false;
  for (const fr of page.frames()) { const l = fr.getByText('חדשים 2026', { exact: false }).first(); if (await l.count().catch(() => 0)) { await l.click(); clicked = true; break; } }
  if (!clicked) throw new Error('saved query "חדשים 2026" not found');
  let p = await pop; await page.waitForTimeout(6000);
  p = p || ctx.pages().find(x => /AdvanceReportResult/.test(x.url())); if (!p) throw new Error('report page did not open');
  await p.waitForLoadState('domcontentloaded').catch(() => {}); await p.waitForTimeout(2000);
  const r = await p.evaluate(() => {
    const total = +((document.body.innerText.match(/(\d+)\s*רשומות נמצאו/) || [])[1] || 0);
    const hc = [...document.querySelectorAll('td,th')].find(c => c.innerText.trim() === 'מקור הגעה' && /תאריך כניסה/.test(c.closest('tr')?.innerText || '') && /שם פרטי/.test(c.closest('tr')?.innerText || '')); if (!hc) return { total, rows: [] };
    const hr = hc.closest('tr'), t = hr.closest('table'), cells = [...hr.cells].map(c => c.innerText.trim());
    const iS = cells.findIndex(c => /מקור הגעה/.test(c)), iU = cells.findIndex(c => /ניצג מטפל|נציג מטפל/.test(c)), iD = cells.findIndex(c => /תאריך כניסה/.test(c)), iSt = cells.findIndex(c => /^סטא?טוס$/.test(c)), iF = cells.findIndex(c => /שם פרטי/.test(c)), iL = cells.findIndex(c => /שם משפחה/.test(c));
    const tx = (r, i) => i >= 0 ? (r.cells[i]?.innerText || '').replace(/\s+/g, ' ').trim() : '';
    const rows = [...t.rows].slice([...t.rows].indexOf(hr) + 1).filter(r => r.cells.length === cells.length).map(r => ({ cid: r.querySelector('input[name="ChClientID[]"]')?.value || '', name: (tx(r, iF) + ' ' + tx(r, iL)).trim(), status: tx(r, iSt), src: tx(r, iS), user: tx(r, iU), date: tx(r, iD) }));
    return { total, rows };
  });
  await p.close().catch(() => {});
  const by = {}, byUser = {};
  for (const x of r.rows) { const s = (x.src || 'ללא מקור').split(',')[0].replace(/\s+/g, ' ').trim() || 'ללא מקור'; by[s] = (by[s] || 0) + 1; const u = (x.user || '').replace(/\s+/g, ' ').trim(); if (u) byUser[u] = (byUser[u] || 0) + 1; }
  return { cids: r.rows.map(x => x.cid).filter(Boolean), total: r.total || r.rows.length, listed: r.rows.length, off: r.rows.filter(x => x.cid && (x.status !== 'חדש' || !/בן ראובני/.test(x.user))).map(x => ({ cid: x.cid, name: x.name, status: x.status, user: x.user })), bySource: Object.entries(by).sort((a, b) => b[1] - a[1]), byUser: Object.entries(byUser).sort((a, b) => b[1] - a[1]) };
}

// Haim's request only: put every "born new" lead (open crown) on Ben Reuveni with status "חדש".
// Meetings that took place: the meeting's text + the file's task rows (for "is there a summary / overdue task").
async function meetingReview(ctx, list) {
  const out = [];
  for (const m of list) {
    const x = { ...m };
    try { const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + m.taskId); const v = await formVals(t); x.message = String(v.CRM_Message || '').slice(0, 500); await t.close(); } catch (e) { x.err1 = e.message; }
    try { const c = await clientPage(ctx, m.clientId); x.status = c.statusText; x.owners = c.owners.map(o => ({ id: o.id, name: clean(o.name) }));
      x.rows = await c.f.evaluate(() => [...document.querySelectorAll('tr[id^="trTask_"]')].slice(0, 15).map(tr => (tr.querySelector('input[name="yy"]') ? 'OPEN ' : '') + tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 260)));
      await c.p.close(); } catch (e) { x.err2 = e.message; }
    out.push(x);
  }
  return out;
}
// The file must end up with ONE handler only (Haim, 14.12): add him as main handler, then open "בטיפול של",
// untick everyone else and press "אישור". Returns the client page info after the change (page closed).
async function soleOwner(ctx, cid, uid = '66295') {
  let c = await clientPage(ctx, cid);
  if (c.owners.length === 1 && c.owners[0].id === uid) { await c.p.close(); return { ...c, changed: false }; }
  if (!c.owners.some(o => o.id === uid)) { await c.f.evaluate(([cid, uid]) => SetMenuClientSalespersor(cid, uid), [cid, uid]); await c.p.waitForTimeout(3500); await c.p.close(); c = await clientPage(ctx, cid); }
  const r = await c.f.evaluate(uid => {
    const cbs = [...document.querySelectorAll('input[name="UsersMenu[]"]')].filter(x => /^\d+$/.test(x.value));
    for (const cb of cbs) { const want = cb.value === uid; if (cb.checked !== want) cb.click(); }
    let root = cbs[0]; while (root && !(/אישור/.test(root.innerText || root.value || '') && root.querySelectorAll('input[name="UsersMenu[]"]').length)) root = root.parentElement;
    const btn = root && [...root.querySelectorAll('input[type=button],input[type=submit],button,a,span,div,td')].filter(b => ((b.value || b.innerText || '').trim() === 'אישור')).pop();
    if (btn) btn.click();
    return { n: cbs.length, btn: !!btn, html: root ? root.outerHTML.slice(0, 2500) : '' };
  }, uid);
  await c.p.waitForTimeout(4500); await c.p.close();
  c = await clientPage(ctx, cid); await c.p.close();
  const ok = c.owners.length === 1 && c.owners[0].id === uid;
  if (!ok) try { fs.writeFileSync(path.join(path.dirname(STATE), 'jobs-out', `sole-${cid}.html`), JSON.stringify({ r, owners: c.owners }, null, 1)); } catch {}
  return { ...c, changed: true, ok, btn: r.btn };
}
async function fixNewLeads(ctx, list) {
  const out = [];
  for (const x of list) {
    try {
      let c = await clientPage(ctx, x.cid);
      if (/מרגל|חוזה/.test(c.statusText) || c.status === '5879' || c.status === '5894') { out.push({ ...x, ok: false, error: 'לא נגעתי – ' + c.statusText }); await c.p.close(); continue; } // hard rule
      const newId = await c.f.evaluate(() => { const s = document.querySelector('select[name="SLStatus"]'); const o = s && [...s.options].find(o => o.text.trim() === 'חדש'); return o ? o.value : ''; });
      if (!newId) throw new Error('status "חדש" not found');
      if (!c.owners.some(o => o.id === '66295')) { await c.f.evaluate(([cid, uid]) => SetMenuClientSalespersor(cid, uid), [x.cid, '66295']); await c.p.waitForTimeout(3500); }
      await c.p.close();
      c = await setLeadStatus(ctx, x.cid, newId);
      if (!(c.owners.length === 1 && c.owners[0].id === '66295')) { const so = await soleOwner(ctx, x.cid); c = { ...c, owners: so.owners }; }
      const ok = c.status === newId && c.owners.length === 1 && c.owners[0].id === '66295';
      out.push({ ...x, ok, nowStatus: c.statusText, nowOwner: c.owners.map(o => clean(o.name)).join(', ') });
      await new Promise(r => setTimeout(r, 2500));
    } catch (e) { out.push({ ...x, ok: false, error: e.message }); }
  }
  return out;
}

// "נפלו בין הכיסאות": saved query in מתעניינים; leads with no future task (empty "פגישה/משימה"), by status and by holder.
async function readFallen(page, q = 'נפלו בין הכיסאות') {
  await page.goto(BASE + '/MBeat/POld/clients/ClientsG.php', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(6000);
  let clicked = false;
  for (const fr of page.frames()) { const l = fr.getByText(q, { exact: false }).first(); if (await l.count().catch(() => 0)) { await l.click(); clicked = true; break; } }
  if (!clicked) throw new Error('saved query not found: ' + q);
  await page.waitForTimeout(8000);
  const fr = () => page.frames().find(f => /bmby\.com\/clients\/ClientsG\.php/.test(f.url()));
  const readPage = () => fr().evaluate(() => {
    const hc = [...document.querySelectorAll('td,th')].find(c => c.innerText.trim() === 'פגישה/משימה' && /איש מכירות/.test(c.closest('tr')?.innerText || '')); if (!hc) return null;
    const hr = hc.closest('tr'), t = hr.closest('table'), cells = [...hr.cells].map(c => c.innerText.trim());
    const ix = re => cells.findIndex(c => re.test(c)), iN = ix(/שם המתעניין|^שם/), iSt = ix(/^סטא?טוס$/), iT = ix(/פגישה\/משימה/), iU = ix(/איש מכירות/), iSrc = ix(/מקור הגעה/), iL = ix(/קשר אחרון/);
    const tx = (r, i) => i >= 0 ? (r.cells[i]?.innerText || '').replace(/\s+/g, ' ').trim() : '';
    const rows = [...t.rows].slice([...t.rows].indexOf(hr) + 1).filter(r => r.cells.length === cells.length && tx(r, iN)).map(r => ({ cid: (r.innerHTML.match(/ClientID=(\d+)/) || [])[1] || (r.querySelector('input[type=checkbox]') || {}).value || '', name: tx(r, iN), status: tx(r, iSt), task: tx(r, iT), user: tx(r, iU), src: tx(r, iSrc), last: tx(r, iL) }));
    const pages = (document.querySelector('.w-moveToPage select') || { options: [1] }).options.length;
    const total = +((document.body.innerText.match(/(\d+)\s*רשומות נמצאו/) || [])[1] || 0);
    return { rows, pages, total };
  });
  const first = await readPage(); if (!first) throw new Error('clients table not found');
  const rows = [...first.rows];
  for (let p = 2; p <= first.pages; p++) {
    await fr().evaluate(n => CBRChangePage(n), p); await page.waitForTimeout(6000);
    const r = await readPage(); if (r) rows.push(...r.rows);
  }
  // a lead in an active status must have a FUTURE meeting/task; empty or a date before today breaks the balance
  const future = t => { const m = /(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(t || ''); if (!m) return false; const y = m[3].length === 2 ? '20' + m[3] : m[3]; return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` >= date; };
  const none = rows.filter(r => !future(r.task)); none.forEach(r => { r.overdue = !!r.task; });
  const count = (arr, k) => Object.entries(arr.reduce((a, r) => { const v = r[k] || 'ללא'; a[v] = (a[v] || 0) + 1; return a; }, {})).sort((a, b) => b[1] - a[1]);
  const byUserStatus = {}; for (const r of none) { const u = r.user || 'ללא'; (byUserStatus[u] = byUserStatus[u] || {})[r.status || 'ללא'] = ((byUserStatus[u] || {})[r.status || 'ללא'] || 0) + 1; }
  return { query: q, total: first.total || rows.length, read: rows.length, noFuture: none.length, overdue: none.filter(r => r.overdue).length, byStatus: count(none, 'status'), byUser: count(none, 'user'), byUserStatus, list: none.slice(0, 400).map(r => ({ cid: r.cid, name: r.name, status: r.status, user: r.user, last: r.last, task: r.task, red: r.overdue })) };
}

// Last notes in a client file (rows of the tasks/comments list, newest first).
async function clientNotes(ctx, cid, n = 4) {
  const c = await clientPage(ctx, cid);
  const rows = await c.f.evaluate((n) => [...document.querySelectorAll('tr[id^="trTask_"]')].slice(0, n).map(tr => ({ text: tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 400), open: !!tr.querySelector('input[name="yy"]'), icons: [...tr.querySelectorAll('img,span[class*=icon]')].map(i => (i.getAttribute('src') || i.className || '').split('/').pop()).join(' ') })), n);
  await c.p.screenshot({ path: path.join(path.dirname(STATE), 'jobs-out', `notes-${cid}.png`) }).catch(() => {});
  const r = { status: c.statusText, owners: c.owners.map(o => clean(o.name)), rows }; await c.p.close(); return r;
}

// "חידוש לידים" (Haim): reopen the blue-crown (To Contact) task as active, delete the last task (by the closer),
// move the file to Ben Reuveni with its tasks. Each step is checked; the last task is deleted only if it is newer than the crown row.
async function renewLead(ctx, cid, shotDir) {
  const r = { cid, steps: [] };
  let c = await clientPage(ctx, cid);
  const rows = await c.f.evaluate(() => [...document.querySelectorAll('tr[id^="trTask_"]')].map(tr => ({ id: tr.id.replace('trTask_', ''), text: tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 200), open: !!tr.querySelector('input[name="yy"]'), crown: !!tr.querySelector('img[src*="man2b"]') })));
  await c.p.close();
  const ci = rows.findIndex(x => x.crown && /To Contact/i.test(x.text));
  if (ci < 0) throw new Error('blue-crown (To Contact) row not found');
  const crown = rows[ci], last = ci > 0 ? rows[0] : null;
  r.crown = crown.text; r.last = last ? last.text : '';
  // 1) crown task -> active
  let t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + crown.id);
  if (await t.locator('select[name=CRM_LeadStatus]:visible').count()) await t.selectOption('select[name=CRM_LeadStatus]', 'New'); else await t.check('input[name=CRM_Status][value=new]');
  await t.waitForTimeout(1500);
  await pressOK(t, path.join(shotDir, `renew-${cid}-crown`)); r.steps.push('crown active');
  // 2) delete the newest task (the closer's handoff), only when it is above the crown row
  if (last) {
    t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + last.id);
    const body = await t.locator('body').innerText().catch(() => '');
    await t.screenshot({ path: path.join(shotDir, `renew-${cid}-del-before.png`) }).catch(() => {});
    await Promise.all([t.waitForLoadState('domcontentloaded').catch(() => {}), t.locator('input#Delete, input[value="מחק"]').first().click()]);
    await t.waitForTimeout(3500); if (!t.isClosed()) await t.close().catch(() => {});
    r.steps.push('deleted last task');
  }
  // 3) file -> Ben Reuveni (with its tasks)
  await soleOwner(ctx, cid);
  c = await clientPage(ctx, cid);
  const after = await c.f.evaluate(() => [...document.querySelectorAll('tr[id^="trTask_"]')].slice(0, 3).map(tr => (tr.querySelector('input[name="yy"]') ? 'OPEN ' : '') + tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 150)));
  r.after = { owners: c.owners.map(o => clean(o.name)), status: c.statusText, rows: after };
  await c.p.screenshot({ path: path.join(shotDir, `renew-${cid}-after.png`) }).catch(() => {}); await c.p.close();
  r.ok = r.after.owners.length === 1 && /בן ראובני/.test(r.after.owners[0]) && /^OPEN/.test(after[0] || '');
  return r;
}
async function readLeads(page) {
  await page.goto(BASE + '/MBeat/Pages/CallCenter/RepresentativesActivityReport/', { waitUntil: 'domcontentloaded' });
  const grid = async () => page.evaluate(() => { const g = window.jQuery && jQuery(".k-grid[bound-id='AgentActRep']").data('kendoGrid'); return g ? g.dataSource.data().toJSON() : null; }).catch(() => null);
  let data = null;
  for (let i = 0; i < 30 && !data; i++) { data = await grid(); if (!data) await page.waitForTimeout(1000); }
  if (!data) throw new Error('leads grid not found');
  // The report remembers its last period; make sure it is "היום".
  const label = async () => (await page.locator('body').innerText().catch(() => '')).match(/(היום|אתמול|השבוע|החודש)\s*\n?\s*\d{2}\.\d{2}\.\d{2}/)?.[1];
  if ((await label()) !== 'היום') { // the report remembers the last period (e.g. the weekend range) -> set today's range with the pickers
    let ok = false;
    try {
      await page.locator('li.main_filter, i.fa-filter').filter({ visible: true }).first().click().catch(() => {});
      await page.waitForTimeout(1500);
      const [y, m, d] = date.split('-').map(Number);
      ok = await page.evaluate(([y, m, d]) => { const f = jQuery('#FromDateTest').data('kendoDateTimePicker'), t = jQuery('#ToDateTest').data('kendoDateTimePicker'); if (!f || !t) return false;
        f.value(new Date(y, m - 1, d, 0, 0)); f.trigger('change'); t.value(new Date(y, m - 1, d, 23, 59)); t.trigger('change'); return true; }, [y, m, d]);
      if (ok) { await page.getByText('בצע', { exact: true }).filter({ visible: true }).first().click(); await page.waitForTimeout(6000); data = await grid(); }
    } catch (e) { ok = false; log('leads: could not set today range', e.message); }
    if (!ok && (await label()) !== 'היום') { await shot(page, 'leads'); throw new Error('leads report is not on today'); }
  }
  // Haim (14.12): "received" per rep is wrong (the blue crown stays on Ben Reuveni / the previous user when Ido moves a file).
  // The truth: click the TOTAL "לידים - התקבלו" -> every lead that came in, with its CURRENT handler (נציג מטפל).
  // Thursday counts until 19:00; Sunday counts the weekend Thu 19:00 -> Sun (the part until 09:00 is marked w=1).
  const total = data.reduce((a, r) => a + (+r.ReceivedLeads || 0), 0);
  let list = total ? await leadsPopup(page, total) : [];
  if (list) {
    const seen = leadsSeen(); const S = seen[date] = seen[date] || {};
    for (const r of list) if (r.d === date && !S[r.cid]) S[r.cid] = time;
    const dw = new Date(date + 'T12:00:00Z').getUTCDay();
    if (dw === 4) list = list.filter(r => (S[r.cid] || time) < '19:00');
    if (dw === 0) {
      for (const r of list) if ((S[r.cid] || time) < '09:00') r.w = 1;
      try {
        const day = readDay(); let wk = day.wkLeads && Date.now() - day.wkLeads.at < 30 * 60e3 ? day.wkLeads.rows : null;
        if (!wk) { wk = await leadsRange(page, addDay(date, -3), addDay(date, -1)); writeDay({ ...readDay(), wkLeads: { at: Date.now(), rows: wk } }); await page.goto(BASE + '/MBeat/Pages/CallCenter/RepresentativesActivityReport/', { waitUntil: 'domcontentloaded' }); }
        const thu = addDay(date, -3), T = seen[thu] || null;
        list = [...wk.filter(r => r.d !== thu || (T ? !(T[r.cid] && T[r.cid] < '19:00') : false)).map(r => ({ ...r, w: 1 })), ...list];
      } catch (e) { log('weekend leads failed', e.message); }
    }
    for (const k of Object.keys(seen)) if (k < addDay(date, -10)) delete seen[k];
    leadsSeen(seen);
    const by = {}; for (const r of list) { const k = clean(r.rep || '—'); by[k] = (by[k] || 0) + 1; }
    const names = new Set([...data.filter(r => r.AgentName).map(r => clean(r.AgentName)), ...Object.keys(by)]);
    const out = [...names].filter(n => n !== '—').map(n => ({ name: n, leads: by[n] || 0 }));
    out.list = list;
    log('leads by current handler', list.length, JSON.stringify(by));
    return out;
  }
  log('leads rows (fallback: received column)');
  return data.filter(r => r.AgentName).map(r => ({ name: clean(r.AgentName), leads: r.ReceivedLeads ?? 0, leadsHandled: r.Handled ?? 0 }));
}
const addDay = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const SEENF = () => path.join(path.dirname(STATE), 'leads-seen.json');
function leadsSeen(v) { if (v) { try { fs.writeFileSync(SEENF(), JSON.stringify(v)); } catch {} return v; } try { return JSON.parse(fs.readFileSync(SEENF(), 'utf8')); } catch { return {}; } }
// Click the footer total of "לידים - התקבלו" and read the popup list (all rows are loaded client side).
async function leadsPopup(page, total) {
  try {
    await page.evaluate(() => { const g = window.jQuery && jQuery('#clients_popup').data('kendoGrid'); if (g) g.dataSource.data([]); });
    await page.locator('div.TotalReceivedLeads').first().click();
    for (let i = 0; i < 25; i++) {
      await page.waitForTimeout(1000);
      const rows = await page.evaluate(n => { const g = window.jQuery && jQuery('#clients_popup').data('kendoGrid'); if (!g) return null; const r = g.dataSource.data().toJSON(); if (r.length < n) return null;
        return r.map(x => ({ cid: String(x.ClientNumber || ''), name: x.ClientName || '', phone: x.ClientPhone || '', rep: (x.Salesperson || '').trim(), stage: x.ClientStage || '', status: x.Status || '', media: x.Media || '', d: x.LeadDate ? new Date(Date.parse(x.LeadDate) + 3 * 3600e3).toISOString().slice(0, 10) : '' })); }, Math.min(total, 1)).catch(() => null);
      if (rows && rows.length >= total) return rows;
      if (rows && i >= 8) return rows; // list loaded but shorter than the grid total (the popup counts by date)
    }
  } catch (e) { log('leads popup failed', e.message); }
  return null;
}
// Leads for whole days a..b (the popup is by date), via the report's own date-time range.
async function leadsRange(page, a, b) {
  await page.goto(BASE + '/MBeat/Pages/CallCenter/RepresentativesActivityReport/', { waitUntil: 'domcontentloaded' });
  const grid = async () => page.evaluate(() => { const g = window.jQuery && jQuery(".k-grid[bound-id='AgentActRep']").data('kendoGrid'); return g ? g.dataSource.data().toJSON() : null; }).catch(() => null);
  for (let i = 0; i < 30 && !(await grid()); i++) await page.waitForTimeout(1000);
  await page.locator('li.main_filter, i.fa-filter').filter({ visible: true }).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  const [y1, m1, d1] = a.split('-').map(Number), [y2, m2, d2] = b.split('-').map(Number);
  const ok = await page.evaluate(([y1, m1, d1, y2, m2, d2]) => { const f = jQuery('#FromDateTest').data('kendoDateTimePicker'), t = jQuery('#ToDateTest').data('kendoDateTimePicker'); if (!f || !t) return false;
    f.value(new Date(y1, m1 - 1, d1, 0, 0)); f.trigger('change'); t.value(new Date(y2, m2 - 1, d2, 23, 59)); t.trigger('change'); return true; }, [y1, m1, d1, y2, m2, d2]);
  if (!ok) throw new Error('range pickers not found');
  await page.getByText('בצע', { exact: true }).filter({ visible: true }).first().click();
  await page.waitForTimeout(6000);
  const data = (await grid()) || [], total = data.reduce((s, r) => s + (+r.ReceivedLeads || 0), 0);
  const rows = total ? await leadsPopup(page, total) : [];
  if (!rows) throw new Error('range popup empty');
  log('weekend leads', a, b, rows.length);
  return rows;
}

// ---- 3b) Calendar for a whole range (14 days back .. 14 ahead) from the calendar's print report.
// The report embeds each meeting's raw record: Status (completed / canceled / new), start time, client, owner, created time.
const ilParts = (sec) => { const f = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(sec * 1000)); const g = t => f.find(x => x.type === t).value; return { date: `${g('year')}-${g('month')}-${g('day')}`, time: `${g('hour').replace('24', '00')}:${g('minute')}` }; };
const ilMidnight = d => { for (const off of ['+02:00', '+03:00']) { const t = Date.parse(`${d}T00:00:00${off}`) / 1000; const p = ilParts(t); if (p.date === d && p.time === '00:00') return t; } return Date.parse(`${d}T00:00:00+02:00`) / 1000; };
const addD = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
async function readCalRange(page, fromX, toX) {
  const f = await frameWith(page, 'תצוגה');
  const href = await f.locator('a[href*="Report.php?i=191"]').first().getAttribute('href');
  const m = /'(\/reports\/Report\.php\?[^']+)'/.exec(href || ''); if (!m) throw new Error('print link not found');
  // The print report covers one week per request, so read 4 weeks: 2 back, this one, 1 ahead.
  const ws = addD(date, -new Date(date + 'T12:00:00Z').getUTCDay());
  const from = fromX ? addD(fromX, -new Date(fromX + 'T12:00:00Z').getUTCDay()) : addD(ws, -14), to = toX || addD(ws, 13);
  const g = (b, re) => (re.exec(b) || [])[1];
  const items = [];
  for (let w = from; w <= to; w = addD(w, 7)) {
    const u = new URL('https://www.bmby.com' + m[1]);
    u.searchParams.set('ViewType', '1'); u.searchParams.set('DateStart', String(ilMidnight(w))); u.searchParams.set('DateEnd', String(ilMidnight(addD(w, 7))));
    u.searchParams.set('TaskStatus', '0'); u.searchParams.set('Activity', '2');
    const res = await page.request.get(u.toString());
    let h = new TextDecoder('utf-8').decode(await res.body());
    const fr = /<frame[^>]+src="([^"]*PrintCalendar[^"]*)"/i.exec(h); // same fallback as findMeeting
    if (fr && !h.includes('[TaskID]')) h = new TextDecoder('utf-8').decode(await (await page.request.get(new URL(fr[1].replace(/&amp;/g, '&'), 'https://www.bmby.com').toString())).body());
    for (const blk of h.split('[TaskID] =>').slice(1)) {
      const startSec = +g(blk, /\[DateStart\] => MongoDate Object\s*\(\s*\[sec\] => (\d+)/);
      if (!startSec) continue;
      const ins = +g(blk, /\[DateInsert\] => MongoDate Object\s*\(\s*\[sec\] => (\d+)/);
      const owner = g(blk, /\[UserName\] => ([^\[\n]+?)\s*\[TaskOwner\] => 1/) || g(blk, /\[UserName\] => ([^\[\n]+?)\s*\)/) || '';
      const after = blk.slice(Math.max(0, blk.indexOf('[SubProductID]')));
      const p = ilParts(startSec), c = ins ? ilParts(ins) : null;
      items.push({ date: p.date, time: p.time, coord: clean(owner), client: clean(g(blk, /\[ClientName\] => ([^\[\n]+?)\s*\[/) || ''), phone: (after.match(/0\d{8,9}/) || [''])[0],
        loc: clean(g(blk, /\[Location\] => ([^\[\n]*)/) || ''), home: /בבית הלקוח|פגישת חוץ|בית הלקוח/.test(blk), zoom: /זום|zoom/i.test(blk), desc: clean(g(blk, /\[(?:Message|Description|Subject|Remark)\] => ([^\[\n]*)/) || '').slice(0, 120),
        users: [...new Set([...blk.matchAll(/\[UserName\] => ([^\[\n]+?)\s*(?:\[|\))/g)].map(x => clean(x[1])).filter(Boolean))], // owner + attached users (agents)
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
// Tomorrow's meetings picture (next work day), sent to the group right before the 20:00 board (Haim 15.12). to='haim' = sample to Haim only.
const nextWork = d => { let x = d; do { x = new Date(Date.parse(x + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10); } while ([5, 6].includes(new Date(x + 'T12:00:00Z').getUTCDay())); return x; };
async function calShot(to, d) {
  const day = d || nextWork(date), browser = await chromium.launch({ headless: !process.env.HEADED, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 1500 }, deviceScaleFactor: 1 });
    await page.goto(process.env.SITE_URL.replace(/\/$/, '') + '/?cal=' + day + '#tv', { waitUntil: 'load', timeout: 60000 });
    await page.waitForTimeout(5000);
    const h = await page.evaluate(() => Math.min(3000, Math.max(700, (document.querySelector('.tvm')?.scrollHeight || 900) + 40)));
    await page.setViewportSize({ width: 1200, height: h }); await page.waitForTimeout(800);
    const png = await page.screenshot({ type: 'png', fullPage: true });
    const r = await fetch(process.env.SITE_URL.replace(/\/$/, '') + '/api/board-image?kind=cal&date=' + day + (to ? '&to=' + to : ''), { method: 'POST', headers: { 'content-type': 'image/png', 'x-robot': process.env.ROBOT_TOKEN }, body: png });
    log('cal image', day, '->', r.status, await r.text().catch(() => ''));
    return r.ok;
  } finally { await browser.close(); }
}
async function boardShot(adhoc) {
  const browser = await chromium.launch({ headless: !process.env.HEADED, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
    await page.goto(process.env.SITE_URL.replace(/\/$/, '') + '/tv', { waitUntil: 'load', timeout: 60000 });
    await page.waitForTimeout(4000);
    await page.getByText('לוח התוצאות', { exact: true }).first().click().catch(() => {});
    await page.waitForTimeout(3000);
    const png = await page.screenshot({ type: 'png' });
    const r = await fetch(process.env.SITE_URL.replace(/\/$/, '') + '/api/board-image?date=' + date + (adhoc ? '&adhoc=1' : ''), { method: 'POST', headers: { 'content-type': 'image/png', 'x-robot': process.env.ROBOT_TOKEN }, body: png });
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

// ---- Explore (read-only): dump Bambi screens so Claude can learn them. Never clicks "save".
async function explore(page, ctx) {
  const dir = path.join(path.dirname(STATE), 'explore'); fs.mkdirSync(dir, { recursive: true });
  const dump = async (tag) => {
    for (const [i, pg] of ctx.pages().entries()) {
      await pg.screenshot({ path: path.join(dir, `${tag}-p${i}.png`), fullPage: true }).catch(() => {});
      for (const [j, fr] of pg.frames().entries()) {
        const html = await fr.content().catch(() => '');
        fs.writeFileSync(path.join(dir, `${tag}-p${i}-f${j}.html`), `<!-- ${fr.url()} -->\n` + html);
      }
    }
    log('dumped', tag, ctx.pages().length, 'pages');
  };
  await page.goto('https://www.bmby.com/CRMTasks/Calendar.php?mbeat=1', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  const href = await page.locator('a[href*="Report.php?i=191"]').first().getAttribute('href').catch(() => '');
  const m = /'(\/reports\/Report\.php\?[^']+)'/.exec(href || '');
  if (m) {
    const u = new URL('https://www.bmby.com' + m[1]); u.searchParams.set('Activity', '2'); u.searchParams.set('TaskStatus', '0'); u.searchParams.set('UserID', '70431,69869,66295,66296,70170,66216,66416,66351,66356,70565,67640,70273,69987,69517,69726');
    const h = new TextDecoder('utf-8').decode(await (await page.request.get(u.toString())).body());
    const tid = (/\[TaskID\] => (\d+)\s*\[TaskType\] => Appointment/.exec(h) || [])[1], cid = (/\[TaskType\] => Appointment[\s\S]*?\[ClientID\] => (\d+)/.exec(h) || [])[1];
    log('appointment sample', tid, cid);
    if (tid) { await page.goto('https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + tid, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(3000); await dump('3-appointment'); }
    if (cid) { await page.goto(`https://www.bmby.com/CRMTasks/TaskEdit.php?ClientID=${cid}&TaskID=0`, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(3000); await dump('4-newtask'); }
    if (cid) { await page.goto(`https://www.bmby.com/clients/ClientCard.php?ClientID=${cid}`, { waitUntil: 'domcontentloaded' }).catch(() => {}); await page.waitForTimeout(3000); await dump('5-client'); }
  } else log('no print link');
  return;
  // open the first appointment link in the weekly calendar (read-only)
  const link = page.locator('a[href^="javascript"]').filter({ hasText: /\d{9,}|,/ }).first();
  if (await link.count()) {
    await link.click().catch(e => log('click failed', e.message));
    await page.waitForTimeout(5000);
    await dump('2-after-click');
  } else log('no appointment link found');
}


// ---- Meeting jobs (move time / move day / cancel) in Bambi. BAMBI_JOB = path of a JSON job file.
// DRY jobs fill the forms and take screenshots but never press "אישור". "מחק" is never touched.
const norm = (x) => String(x || '').replace(/[^֐-׿a-zA-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
async function findMeeting(page, job) {
  await page.goto(BASE + '/MBeat/POld/CRMTasks/Calendar.php', { waitUntil: 'domcontentloaded' });
  let f = await frameWith(page, 'תצוגה');
  await pickAllUsers(f, 'נציג:'); await page.waitForTimeout(3000); f = await frameWith(page, 'תצוגה');
  const href = await f.locator('a[href*="Report.php?i=191"]').first().getAttribute('href');
  const m = /'(\/reports\/Report\.php\?[^']+)'/.exec(href || ''); if (!m) throw new Error('print link not found');
  const ws = addD(job.date, -new Date(job.date + 'T12:00:00Z').getUTCDay());
  const u = new URL('https://www.bmby.com' + m[1]);
  u.searchParams.set('ViewType', '1'); u.searchParams.set('DateStart', String(ilMidnight(ws))); u.searchParams.set('DateEnd', String(ilMidnight(addD(ws, 7))));
  u.searchParams.set('TaskStatus', '0'); u.searchParams.set('Activity', '2');
  if (job.owner) u.searchParams.set('UserID', String(job.owner));
  let h = new TextDecoder('utf-8').decode(await (await page.request.get(u.toString())).body());
  const fr = /<frame[^>]+src="([^"]*PrintCalendar[^"]*)"/i.exec(h);
  if (fr && !h.includes('[TaskID]')) h = new TextDecoder('utf-8').decode(await (await page.request.get(new URL(fr[1].replace(/&amp;/g, '&'), 'https://www.bmby.com').toString())).body());
  if (job._day) fs.writeFileSync(path.join(path.dirname(STATE), 'jobs-out', 'last-report.html'), u.toString() + '\n' + h);
  const g = (b, re) => (re.exec(b) || [])[1];
  const want = norm(job.client).split(' ').filter(Boolean), out = [];
  for (const blk of h.split('[TaskID] =>').slice(1)) {
    const sec = +g(blk, /\[DateStart\] => MongoDate Object\s*\(\s*\[sec\] => (\d+)/); if (!sec) continue;
    const pt = ilParts(sec), client = clean(g(blk, /\[ClientName\] => ([^\[\n]+?)\s*\[/) || '');
    if (pt.date !== job.date) continue;
    if (job._day) job._day.push(pt.time + ' ' + client + ' ' + (g(blk, /\[TaskType\] => (\w+)/) || '') + ' ' + (g(blk, /\[Status\] => (\w+)/) || ''));
    const nc = norm(client); if (!want.every(w => nc.includes(w))) continue;
    out.push({ taskId: (/^\s*(\d+)/.exec(blk) || [])[1], clientId: g(blk, /\[ClientID\] => (\d+)/), client, date: pt.date, time: pt.time,
      status: g(blk, /\[Status\] => (\w+)/) || '', type: g(blk, /\[TaskType\] => (\w+)/) || '' });
  }
  let hit = out.filter(x => x.type === 'Appointment' && x.status !== 'canceled');
  if (job.time) { const t = hit.filter(x => x.time === job.time); if (t.length) hit = t; }
  return { hit, all: out };
}
async function taskForm(ctx, url) {
  const p = await ctx.newPage();
  p.on('dialog', async d => { log('dialog:', d.message()); await d.accept().catch(() => {}); });
  await p.goto(url, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(2500);
  return p;
}
const formVals = (p) => p.evaluate(() => { const f = document.forms[0] || document.querySelector('form'); const o = {};
  for (const n of ['TaskID', 'ClientID', 'CRM_TaskType', 'CRM_Date', 'date_CRM_Date', 'HourStart', 'MinuteStart', 'HourEnd', 'MinuteEnd', 'CRM_Subject', 'CRM_Location', 'CRM_Message', 'CRM_TaskOwnerUserID', 'CRM_LeadStatus'])
    if (f.elements[n]) o[n] = f.elements[n].value;
  const st = [...document.querySelectorAll('input[name=CRM_Status]')].find(r => r.checked); o.CRM_Status = st ? st.value : '';
  return o; });
async function pressOK(p, shot) {
  await p.screenshot({ path: shot + '-before.png', fullPage: true }).catch(() => {});
  await Promise.all([p.waitForLoadState('domcontentloaded').catch(() => {}), p.locator('input#OK:visible, input[value="אישור"][onclick*="TaskSubmit"]:visible').first().click()]);
  await p.waitForTimeout(4000);
  if (!p.isClosed()) await p.screenshot({ path: shot + '-after.png', fullPage: true }).catch(() => {});
}
async function setTime(p, hh, mm, durMin = 60) {
  // Bambi's minute lists are in steps (e.g. 0/15/30/45): take the nearest option instead of failing
  const near = async (sel, v) => { const opts = await p.$$eval(`select[name=${sel}] option`, o => o.map(x => x.value)).catch(() => []); if (!opts.length) return String(v); return opts.map(Number).filter(n => !isNaN(n)).sort((a, b) => Math.abs(a - v) - Math.abs(b - v))[0] + ''; };
  mm = +(await near('MinuteStart', +mm));
  const end = +hh * 60 + +mm + durMin;
  await p.selectOption('select[name=HourStart]', String(+hh)); await p.selectOption('select[name=MinuteStart]', String(+mm));
  await p.selectOption('select[name=HourEnd]', String(Math.floor(end / 60))).catch(() => {}); await p.selectOption('select[name=MinuteEnd]', await near('MinuteEnd', end % 60)).catch(() => {});
}
async function setDate(p, iso) {
  const [y, m, d] = iso.split('-');
  await p.evaluate(([iso, vis]) => { const f = document.forms[0] || document.querySelector('form'); f.elements['CRM_Date'].value = vis; if (f.elements['date_CRM_Date']) f.elements['date_CRM_Date'].value = iso; }, [iso, `${d}/${m}/${y}`]);
}
const addNote = (p, note) => p.evaluate((n) => { const t = document.querySelector('textarea[name=CRM_Message]'); if (t) t.value = (t.value ? t.value + '\n' : '') + n; }, note);

// ---- One-off WhatsApp sends through the site (job.action 'wa'): [{rep|phone, text}]
async function waJob(job, res) {
  const site = process.env.SITE_URL.replace(/\/$/, '');
  const tok = (await (await fetch(site + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: job.code }) })).json()).token;
  const docs = (await (await fetch(site + '/api/db')).json()).docs || {};
  const reps = Object.entries(docs).filter(([k]) => k.startsWith('reps/')).map(([, v]) => v);
  res.sent = [];
  for (const m of job.msgs) {
    let to = m.phone;
    if (!to && m.rep) { const r = reps.find(r => String(r.name || '').includes(m.rep)); to = r && r.phone; }
    if (!to) { res.sent.push({ rep: m.rep, ok: false, error: 'no phone' }); continue; }
    const r = await fetch(site + '/api/wa', { method: 'POST', headers: { 'content-type': 'application/json', 'x-auth': tok }, body: JSON.stringify({ to, text: m.text }) });
    res.sent.push({ rep: m.rep || to, to, status: r.status, body: (await r.text()).slice(0, 200) });
  }
  res.ok = res.sent.every(x => x.status === 200);
}

// ---- Queue: meeting jobs that coordinators asked Johnny for (site /api/bambi-jobs). Ownership is re-checked in Bambi.
const BAMBI_IDS = { 'אייל': '70431', 'בן ראובני': '66295', 'בן': '69869', 'גולן': '66296', 'דרור': '70170', 'חיים': '66216', 'יאשה': '66416', 'יבגני': '66351', 'ימית': '66356', 'מאי': '70565', 'מוטי': '67640', 'מיכל': '70273', 'עידו': '69987', 'קובי': '69517', 'שמוליק': '69726' };
const bambiId = (name) => { const n = clean(name); const k = Object.keys(BAMBI_IDS).find(k => k.includes(' ') && n.includes(k)) || Object.keys(BAMBI_IDS).find(k => n.split(' ')[0] === k); return k ? BAMBI_IDS[k] : ''; };

// ---- Assign: "I set a meeting in ToChat – put the lead on me and open it" (job.action 'assign')
const dg = x => String(x || '').replace(/\D/g, '');
async function searchName(page, q) { // free-text client search by name (all words must appear)
  const data = new URLSearchParams({ action: 'GetSearchFields', 'filter[filters][0][value]': q, 'filter[filters][0][operator]': 'contains', 'filter[filters][0][field]': 'Name', 'filter[filters][0][ignoreCase]': 'true', 'filter[logic]': 'and' }).toString();
  const r = await page.request.post(BASE + '/MBeat/Ajax/Search/', { headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' }, data });
  const arr = await r.json().catch(() => []), w = clean(q).split(' ').filter(x => x.length > 1);
  return (Array.isArray(arr) ? arr : []).filter(x => x.ID && w.every(t => clean(x.Name || '').includes(t)));
}
async function searchClient(page, phone) {
  const data = new URLSearchParams({ action: 'GetSearchFields', 'filter[filters][0][value]': phone, 'filter[filters][0][operator]': 'contains', 'filter[filters][0][field]': 'Name', 'filter[filters][0][ignoreCase]': 'true', 'filter[logic]': 'and' }).toString();
  const r = await page.request.post(BASE + '/MBeat/Ajax/Search/', { headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' }, data });
  const arr = await r.json().catch(() => []), tail = dg(phone).slice(-9);
  return (Array.isArray(arr) ? arr : []).filter(x => x.ID && [x.MatchPhone, x.MatchMobile, x.MatchPhone2, x.Phone].some(p => p && dg(p).endsWith(tail)));
}
const DIALOGS = [];
async function clientPage(ctx, cid) {
  const p = await ctx.newPage();
  p.on('dialog', async d => { DIALOGS.push(d.message()); log('client dialog:', d.message()); if (process.env.DIALOG_DISMISS) await d.dismiss().catch(() => {}); else await d.accept().catch(() => {}); }); // "also move the tasks?" -> yes (Haim)
  await p.goto('https://www.bmby.com/clients/Client.php?ClientID=' + cid, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(5000);
  const f = await frameWith(p, 'בטיפול של', 20000);
  const info = await f.evaluate(() => {
    const owners = [...document.querySelectorAll('input[name="UsersMenu[]"]')].filter(x => x.checked).map(x => ({ id: x.value, name: (x.closest('tr')?.innerText || '').trim() }));
    const open = [...document.querySelectorAll('tr[id^="trTask_"]')].filter(tr => tr.querySelector('input[name="yy"]')).map(tr => [...tr.querySelectorAll('td')].slice(2, 6).map(td => td.innerText.trim()).filter(Boolean).join(' · ').slice(0, 120));
    const name = (document.querySelector('.clientName, .client_name, h1, .titleClientName')?.innerText || '').trim();
    const st = document.querySelector('select[name="SLStatus"]');
    return { owners, open, name, rows: document.querySelectorAll('tr[id^="trTask_"]').length, status: st ? st.value : '', statusText: st && st.selectedOptions[0] ? st.selectedOptions[0].text.trim() : '' };
  });
  return { p, f, ...info };
}
async function createAppt(ctx, cid, o, shotBase) {
  const n = await taskForm(ctx, `https://www.bmby.com/CRMTasks/TaskEdit.php?ClientID=${cid}&TaskID=0`);
  await n.selectOption('select[name=CRM_TaskType]', o.type || 'Appointment'); await n.waitForTimeout(1500);
  const [hh, mm] = o.time.split(':'); await setDate(n, o.date); await setTime(n, hh, mm, o.dur || 60);
  await n.selectOption('select[name=CRM_TaskOwnerUserID]', String(o.owner)).catch(e => log('owner select', e.message));
  await n.fill('input[name=CRM_Subject]', o.subject || 'פגישה');
  await addNote(n, o.note || '');
  const vals = await formVals(n);
  if (o.dry) await n.screenshot({ path: shotBase + '.png', fullPage: true }); else await pressOK(n, shotBase);
  return vals;
}

async function setLeadStatus(ctx, cid, want) { // the status select is hidden – call Bambi's own handler
  let c = await clientPage(ctx, cid);
  if (c.status === want) { await c.p.close(); return c; }
  await c.f.evaluate(([cid, v]) => { const s = document.querySelector('select[name="SLStatus"]'); if (s) s.value = v; SetMenuClientStatus(cid, v); }, [cid, want]).catch(e => log('status call', e.message));
  await c.p.waitForTimeout(5000);
  await c.p.screenshot({ path: path.join(path.dirname(STATE), 'jobs-out', 'status-' + cid + '.png') }).catch(() => {});
  await c.p.close(); return clientPage(ctx, cid).then(async x => { await x.p.close(); return x; });
}
async function assignJob(page, ctx, j, owner) {
  const dir = path.join(path.dirname(STATE), 'jobs-out'); fs.mkdirSync(dir, { recursive: true });
  const res = { id: j.id };
  const hits = await searchClient(page, j.phone);
  if (!hits.length) return { ...res, ok: false, notFound: true, error: 'client not found' };
  if (hits.length > 1) log('several clients for phone', hits.map(h => h.ID).join(','));
  const cid = hits[0].ID; res.client = clean(hits[0].Name);
  let c = await clientPage(ctx, cid);
  const shot = path.join(dir, `assign-${j.id}-client.png`); await c.p.screenshot({ path: shot, fullPage: false }).catch(() => {});
  res.prevOwner = c.owners.map(o => clean(o.name)).join(', ') || '?'; res.openTasks = c.open; res.shot = shot;
  res.status = c.statusText;
  // hard rules (Haim): a signed-contract lead is frozen until Haim approves; a suspected-spy lead is never moved
  if (/מרגל/.test(c.statusText) || c.status === '5879') { await c.p.close(); return { ...res, ok: false, spy: true, error: 'suspected spy' }; }
  const contract = /חוזה/.test(c.statusText) || c.status === '5894';
  if (contract && j.approvedBy !== 'חיים') { await c.p.close(); return { ...res, ok: false, needApproval: true, contract: true }; }
  const mine = c.owners.some(o => o.id === String(owner));
  if (!mine && !j.approved && !(c.open.length === 0 && j.tcToday)) { await c.p.close(); return { ...res, ok: false, needApproval: true }; }
  res.case = mine ? 'own' : 'moved';
  if (j.dry) { await c.p.close(); return { ...res, ok: true, dry: true }; }
  await c.p.close();
  { // the coordinator becomes the ONLY handler (Haim: "כן תמיד")
    const so = await soleOwner(ctx, cid, String(owner));
    if (!so.owners.some(o => o.id === String(owner))) return { ...res, ok: false, error: 'owner did not change' };
    res.soleOk = so.owners.length === 1; res.ownersAfter = so.owners.map(o => clean(o.name));
  }
  const stamp = `ג׳וני לבקשת ${clean(j.repName).split(' ')[0]} ${date} ${time}`;
  await createAppt(ctx, cid, { date: j.newDate, time: j.newTime, owner, subject: 'פגישה', note: `תואם בטוצ'אט – ${stamp}${j.notes ? '\n' + j.notes : ''}` }, path.join(dir, `assign-${j.id}-appt`));
  const v = await findMeeting(page, { client: res.client, date: j.newDate, owner });
  if (!v.all.some(x => x.time === j.newTime && x.status !== 'canceled')) return { ...res, ok: false, error: 'meeting not found after save' };
  // lead status -> "נקבעה פגישה" (office, or at the client's home if the coordinator said so)
  const want = /בבית/.test(j.notes || '') ? '6459' : '5895';
  c = await setLeadStatus(ctx, cid, want);
  res.newStatus = c.statusText;
  if (c.status !== want) return { ...res, ok: false, error: 'meeting opened, but the lead status did not change to נקבעה פגישה' };
  return { ...res, ok: true };
}


// Bambi's own uploader puts the description raw in the URL; the server reads it as windows-1255. Do the same request, encoded right.
const cp1255 = (t) => [...String(t)].map(ch => { const c = ch.charCodeAt(0); if (c >= 0x5D0 && c <= 0x5EA) return '%' + (c - 0x5D0 + 0xE0).toString(16).toUpperCase(); if (/[A-Za-z0-9_.\-]/.test(ch)) return ch; if (c < 128) return '%' + c.toString(16).padStart(2, '0').toUpperCase(); return ''; }).join('');
async function bmbyUpload(page, cid, fp, desc) {
  const url = `https://www.bmby.com/tools/FilesUpload/index.php?UnitType=Client&UnitID=${cid}&act=1&FileDescription=${cp1255(desc)}`;
  const name = path.basename(fp);
  const r = await page.request.post(url, { headers: { 'X-FILENAME': Buffer.from(name, 'utf8').toString('latin1'), 'content-type': 'application/octet-stream', 'x-requested-with': 'XMLHttpRequest' }, data: fs.readFileSync(fp) });
  return { status: r.status(), body: (await r.text().catch(() => '')).slice(0, 200) };
}

// The upload request does not keep the description; set it in the document's edit form (AddDocumentUF.php).
async function docIds(ctx, cid) {
  const p = await ctx.newPage(); await p.goto(`https://www.bmby.com/clients/DocumentsUF.php?ClientID=${cid}&TypeID=1`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1500);
  const rows = await p.evaluate(() => [...document.querySelectorAll('a[onclick*="AddDocumentUF.php?FileID="]')].map(a => { const id = (/FileID=(\d+)/.exec(a.getAttribute('onclick')) || [])[1]; const tr = a.closest('tr'); return { id, text: tr ? tr.innerText.replace(/\s+/g, ' ').trim() : '' }; }));
  await p.close(); return rows;
}
async function setDocDesc(ctx, cid, fileId, desc) {
  const p = await ctx.newPage();
  p.on('dialog', async d => { log('doc edit dialog:', d.message()); await d.accept().catch(() => {}); });
  await p.goto(`https://www.bmby.com/clients/AddDocumentUF.php?FileID=${fileId}&ClientID=${cid}`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1500);
  await p.fill('textarea[name=FileDescription]', desc);
  await Promise.all([p.waitForLoadState('domcontentloaded').catch(() => {}), p.click('#bSubmit')]);
  await p.waitForTimeout(3000); if (!p.isClosed()) await p.close().catch(() => {});
}
// ---- Docs: upload files sent to Johnny on WhatsApp into the client file (מסמכי מתעניין -> הוספת מסמך)
async function docsJob(page, ctx, j) {
  const res = { id: j.id };
  let hits = j.clientId ? [{ ID: j.clientId, Name: j.clientName || j.client || '' }] : await searchClient(page, j.phone);
  if (j.client && !j.clientId) { const w = clean(j.client).split(' ').filter(x => x.length > 1), hn = hits.filter(h => w.every(x => clean(h.Name).includes(x))); if (hn.length) hits = hn; }
  if (!hits.length) return { ...res, ok: false, notFound: true, error: 'client not found' };
  if (hits.length > 1 && String(j.phone).replace(/\D/g, '').length < 9) return { ...res, ok: false, error: `נמצאו ${hits.length} לקוחות עם הספרות האלה – צריך שם או טלפון מלא` };
  const cid = hits[0].ID; res.client = clean(hits[0].Name);
  const dir = path.join(path.dirname(STATE), 'jobs-out', 'docs-' + j.id); fs.mkdirSync(dir, { recursive: true });
  const docsText = async () => { const p = await ctx.newPage(); await p.goto(`https://www.bmby.com/clients/DocumentsUF.php?ClientID=${cid}&TypeID=1`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(2000); const t = await p.evaluate(() => document.body.innerText).catch(() => ''); await p.close(); return t; };
  const cnt = (t, d) => t.split(d).length - 1;
  const before = await docsText(), idsBefore = new Set((await docIds(ctx, cid)).map(r => r.id));
  res.up = [];
  for (const [i, f] of j.files.entries()) {
    const ext = (/\.(\w{2,5})$/.exec(f.name || '') || [])[1] || (/(jpe?g|png|pdf|webp|heic)/.exec(f.mime || '') || [])[1] || 'jpg';
    const fp = path.join(dir, `${i + 1}-${f.desc.replace(/\s+/g, '_')}.${ext}`);
    if (f.pdfFrom) { // our signed agreement page -> PDF
      const b = await chromium.launch({ headless: true, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
      try { const pp = await b.newPage(); await pp.goto(f.pdfFrom, { waitUntil: 'networkidle' }); await pp.waitForTimeout(1500);
        await pp.pdf({ path: fp, format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '12mm', right: '12mm' } }); } finally { await b.close(); }
    } else {
      const r = await fetch(f.url); if (!r.ok) { res.up.push({ i, ok: false, error: 'download ' + r.status }); continue; }
      fs.writeFileSync(fp, Buffer.from(await r.arrayBuffer()));
    }
    let u = await bmbyUpload(page, cid, fp, f.desc); if (u.status === 429) { await page.waitForTimeout(20000); u = await bmbyUpload(page, cid, fp, f.desc); } // Bambi rate limit (17.12)
    res.up.push({ i, file: path.basename(fp), ...u }); await page.waitForTimeout(3000);
  }
  // verify in the documents list
  const fresh = (await docIds(ctx, cid)).filter(r => !idsBefore.has(r.id)).sort((a, b) => +a.id - +b.id);
  const okFiles = j.files.filter((f, i) => res.up[i] && res.up[i].status === 200);
  for (const [k, r] of fresh.entries()) if (okFiles[k]) await setDocDesc(ctx, cid, r.id, okFiles[k].desc);
  res.fresh = fresh.map(r => r.id);
  const txt = await docsText();
  const need = {}; for (const f of j.files) need[f.desc] = (need[f.desc] || 0) + 1;
  res.found = Object.fromEntries(Object.keys(need).map(d => [d, cnt(txt, d) - cnt(before, d)]));
  res.ok = Object.entries(need).every(([d, k]) => cnt(txt, d) - cnt(before, d) >= k);
  if (!res.ok) res.error = 'not all documents appear in the client file';
  else fs.rmSync(dir, { recursive: true, force: true });
  return res;
}

// Meeting at the client's home: address into the meeting (location + description) and lead status "נקבעה פגישה בבית הלקוח"
async function homeJob(page, ctx, j, owner) {
  const m = j.meeting || {};
  let cid = '', clientName = m.client || '';
  if (m.phone || m.ph5) { const h = await searchClient(page, m.phone || m.ph5).catch(() => []); if (h[0]) { cid = h[0].ID; clientName = clientName && !/^טלפון/.test(clientName) ? clientName : clean(h[0].Name); } }
  const f = await findMeeting(page, { client: clientName, date: m.date, time: m.time, owner });
  if (f.hit.length !== 1) return { ok: false, error: `found ${f.hit.length} meetings` };
  const mt = f.hit[0]; cid = cid || mt.clientId;
  const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + mt.taskId);
  await t.fill('[name=CRM_Location]', j.address).catch(() => {});
  await addNote(t, `🏠 פגישה בבית הלקוח – כתובת: ${j.address} (ג׳וני לבקשת ${clean(j.repName).split(' ')[0]} ${date} ${time})`);
  await pressOK(t, path.join(path.dirname(STATE), 'jobs-out', `home-${j.id}`));
  const c = await setLeadStatus(ctx, cid, '6459');
  return { ok: c.status === '6459', client: clientName, status: c.statusText };
}
async function runQueue(page, ctx) {
  const site = process.env.SITE_URL.replace(/\/$/, ''), H = { 'x-robot': process.env.ROBOT_TOKEN, 'content-type': 'application/json', 'x-robot-host': (process.env.COMPUTERNAME || 'pc') + '@2912' };
  const q = await (await fetch(site + '/api/bambi-jobs', { headers: H })).json().catch(() => ({ jobs: [] }));
  log('queue', JSON.stringify({ n: q.n, error: q.error }));
  for (const j of q.jobs || []) {
    const owner = bambiId(j.repName), m = j.meeting || {};
    let res;
    if (j.action === 'fallen-notes') { // Haim: quick picture of each "fallen" lead (last notes)
      try { const f = await readFallen(page); const items = [];
        for (const x of f.list.filter(x => !j.statusFilter || x.status === j.statusFilter).slice(0, 40)) { const n = x.cid ? await clientNotes(ctx, x.cid, 3).catch(e => ({ error: e.message })) : {}; items.push({ cid: x.cid, name: x.name, status: x.status, user: x.user, notes: (n.rows || []).map(r => (r.open ? '⏳ ' : '✔ ') + r.text.replace(/^\d+\s+/, '').slice(0, 140)) }); }
        res = { ok: true, items, total: f.noFuture };
      } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(e => log('job report failed', e.message)); continue;
    }
    if (j.action === 'fallen-act') { // Haim chose per lead: renew / spy / ben
      const out = [];
      for (const a of j.acts || []) {
        try {
          if (a.act === 'spy') { const c = await setLeadStatus(ctx, a.cid, '5879'); out.push({ ...a, ok: c.status === '5879' }); }
          else if (a.act === 'ben') { let c = await clientPage(ctx, a.cid); if (/מרגל|חוזה/.test(c.statusText)) { out.push({ ...a, ok: false, error: c.statusText }); await c.p.close(); continue; } await c.p.close(); c = await soleOwner(ctx, a.cid); out.push({ ...a, ok: c.owners.length === 1 && c.owners[0].id === '66295', owners: c.owners.map(o => clean(o.name)).join(', ') }); }
          else if (a.act === 'renew') { const c0 = await clientPage(ctx, a.cid); const st = c0.statusText; await c0.p.close(); if (/מרגל|חוזה/.test(st)) { out.push({ ...a, ok: false, error: st }); continue; } const r = await renewLead(ctx, a.cid, path.join(path.dirname(STATE), 'jobs-out')); out.push({ ...a, ok: !!(r.after && /^OPEN/.test(r.after.rows[0] || '')), owners: (r.after?.owners || []).join(', ') }); }
        } catch (e) { out.push({ ...a, ok: false, error: e.message }); }
      }
      res = { ok: true, out };
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(e => log('job report failed', e.message)); continue;
    }
    if (j.action === 'set-owner') { // Haim approved: these leads go to one handler only (never a "חתם על חוזה" / "מרגל" lead) – 17.12
      const out = [];
      for (const cid of j.cids || []) {
        try { const c0 = await clientPage(ctx, cid); const st = c0.statusText; await c0.p.close(); if (/מרגל|חוזה/.test(st)) { out.push({ cid, ok: false, error: st }); continue; }
          const c = await soleOwner(ctx, cid, j.uid); out.push({ cid, ok: c.owners.length === 1 && c.owners[0].id === j.uid, owners: c.owners.map(o => clean(o.name)).join(', ') }); }
        catch (e) { out.push({ cid, ok: false, error: e.message }); }
      }
      res = { ok: true, out };
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(e => log('job report failed', e.message)); continue;
    }
    if (j.action === 'fallen') {
      try { res = { ok: true, fallen: await readFallen(page) }; } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(e => log('job report failed', e.message));
      log('fallen', j.id, res.ok ? res.fallen.noFuture + '/' + res.fallen.read : res.error); continue;
    }
    if (j.action === 'reingest') { // re-read today's activity + logins now (e.g. after new reps were added) and send them to the site
      try { const pl = { date, time }; pl.activity = await readActivity(page); pl.login = await readLogins(page).catch(() => undefined); try { const tc = await readToChat(); if (tc) pl.tochat = tc; } catch (e) {}
        const r = await fetch(site + '/api/ingest', { method: 'POST', headers: H, body: JSON.stringify(pl) }); res = { ok: r.ok, n: (pl.activity || []).length }; } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'calshot') {
      try { res = { ok: await calShot(j.to || 'haim', j.date) }; } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'boardshot') {
      try { res = { ok: await boardShot(!j.final) }; } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'open-tasks') { // "which tasks are open on meetings I sat in" – every client of his meetings, open task rows (16.12)
      res = { ok: false };
      try {
        await readCalendar(page);
        const r = await readCalRange(page, j.from, j.to), want = clean(j.repName || '');
        const meets = r.items.filter(x => x.date >= j.from && x.date <= j.to && x.status !== 'canceled' && x.clientId && (x.users.includes(want) || x.coord === want));
        const by = new Map(); for (const m of meets) { const p = by.get(m.clientId); if (!p || m.date > p.date) by.set(m.clientId, m); }
        const out = [];
        for (const m of [...by.values()].slice(0, 60)) {
          try { const c = await clientPage(ctx, m.clientId);
            const rows = await c.f.evaluate(() => [...document.querySelectorAll('tr[id^="trTask_"]')].filter(tr => tr.querySelector('input[name="yy"]')).map(tr => tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 220)));
            await c.p.close(); out.push({ client: m.client, clientId: m.clientId, meet: m.date, status: c.statusText || '', open: rows });
          } catch (e) { out.push({ client: m.client, clientId: m.clientId, meet: m.date, error: e.message.slice(0, 80) }); }
        }
        res = { ok: true, items: out };
      } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'cal-range') { // a rep's own meetings over a long range, straight from Bambi's calendar (15.12)
      res = { ok: false };
      try {
        await readCalendar(page); // same filters as the regular ingest (view, activity = meeting, all users)
        const r = await readCalRange(page, j.from, j.to), want = clean(j.repName || '');
        res = { ok: true, items: r.items.filter(x => x.date >= j.from && x.date <= j.to && x.status !== 'canceled' && (!want || x.users.some(u => u === want) || x.coord === want))
          .map(x => ({ date: x.date, time: x.time, client: x.client, phone: x.phone, status: x.status, coord: x.coord, taskId: x.taskId, clientId: x.clientId, users: x.users })) };
      } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'client-file') { // Haim: "תיק לקוח <name / phone>" -> everything in the file + a screenshot
      res = { ok: false };
      try {
        let hits = /\d{7,}/.test(dg(j.q)) ? await searchClient(page, j.q) : await searchName(page, j.q);
        if (!hits.length) res = { ok: true, notFound: true };
        else if (hits.length > 1 && !/\d{7,}/.test(dg(j.q))) res = { ok: true, many: hits.slice(0, 8).map(h => ({ id: String(h.ID), name: clean(h.Name || ''), phone: dg(h.MatchMobile || h.MatchPhone || h.Phone || '') })) };
        else {
          const c = await clientPage(ctx, String(hits[0].ID));
          const more = await c.f.evaluate(() => ({
            tasks: [...document.querySelectorAll('tr[id^="trTask_"]')].slice(0, 25).map(tr => (tr.querySelector('input[name="yy"]') ? '[פתוחה] ' : '') + tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 260)),
            page: document.body.innerText.replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').slice(0, 5000) }));
          const shotF = path.join(path.dirname(STATE), 'jobs-out', j.id + (j.mode ? '-file.jpg' : '-file.png'));
          await c.p.screenshot(j.mode ? { path: shotF, fullPage: true, type: 'jpeg', quality: 70 } : { path: shotF, fullPage: true }).catch(() => {}); await c.p.close();
          res = { ok: true, file: { id: String(hits[0].ID), name: clean(hits[0].Name || c.name || ''), status: c.statusText, owners: c.owners.map(o => clean(o.name)), tasks: more.tasks, page: more.page } };
          if (fs.existsSync(shotF)) await fetch(site + '/api/bambi-jobs?shot=' + j.id, { method: 'POST', headers: { 'x-robot': process.env.ROBOT_TOKEN, 'content-type': j.mode ? 'image/jpeg' : 'image/png' }, body: fs.readFileSync(shotF) }).catch(e => log('shot upload failed', e.message));
        }
      } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'client-check') { // is this phone / name in Bambi? (before sending an NDA)
      try {
        let hits = /\d{7,}/.test(dg(j.q)) ? await searchClient(page, j.q) : await searchName(page, j.q);
        res = { ok: true, hits: hits.slice(0, 8).map(h => ({ id: String(h.ID), name: clean(h.Name || ''), phone: dg(h.MatchMobile || h.MatchPhone || h.Phone || '') })) };
      } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'pdf-wa') { // print a page to PDF and send it to a WhatsApp chat (signed NDA to the agent)
      try {
        const b = await chromium.launch({ headless: true, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
        let pdf; try { const pp = await b.newPage(); await pp.goto(j.pdfFrom, { waitUntil: 'networkidle' }); await pp.waitForTimeout(1500); pdf = await pp.pdf({ format: 'A4', printBackground: true, margin: { top: '12mm', bottom: '12mm', left: '12mm', right: '12mm' } }); } finally { await b.close(); }
        const r = await fetch(site + '/api/board-image?kind=file&date=' + date + '&to=' + encodeURIComponent(j.chat) + '&name=' + encodeURIComponent(j.name || 'doc.pdf') + '&cap=' + encodeURIComponent(j.caption || ''), { method: 'POST', headers: { 'content-type': 'application/pdf', 'x-robot': process.env.ROBOT_TOKEN }, body: pdf });
        res = { ok: r.ok };
      } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'move-task') { // change the date/time of an open task in a client file (matched by text)
      res = { ok: false, moved: [] };
      try {
        const c = await clientPage(ctx, j.clientId);
        const rows = await c.f.evaluate(() => [...document.querySelectorAll('tr[id^="trTask_"]')].map(tr => ({ id: tr.id.replace('trTask_', ''), open: !!tr.querySelector('input[name="yy"]'), text: tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 200) })));
        await c.p.close();
        const [yy, mm, dd] = (j.taskDateOld || '').split('-'), alts = [j.match, ...(yy ? [`${dd}/${mm}/${yy.slice(2)}`, `${dd}/${mm}/${yy}`, `${+dd}/${+mm}/${yy.slice(2)}`, `${dd}.${mm}.${yy.slice(2)}`, `${dd}.${mm}.${yy}`] : [])].filter(Boolean);
        const hit = rows.filter(x => alts.some(a => x.text.includes(a))), pick = hit.filter(x => x.open).length ? hit.filter(x => x.open) : hit;
        res.rows = rows.slice(0, 12);
        for (const row of pick.slice(0, 1)) {
          const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + row.id);
          await setDate(t, j.taskDate); { const [h, m] = j.taskTime.split(':'); await setTime(t, h, m, 15); }
          await pressOK(t, path.join(path.dirname(STATE), 'jobs-out', j.id + '-move')); res.moved.push(row.id);
        }
        res.ok = res.moved.length > 0; if (!res.ok) res.error = 'task not found';
      } catch (e) { res.error = e.message; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'done-note') { // documentation only (Haim 17.12): a task in the client file with the text, saved as "completed" – never pops up
      res = { ok: false };
      try {
        const uid = bambiId(j.repName || '') || '66216', n = await taskForm(ctx, `https://www.bmby.com/CRMTasks/TaskEdit.php?ClientID=${j.clientId}&TaskID=0`);
        if (j.due) { const [hh, mm] = String(j.due.time || '10:00').split(':'); await setDate(n, j.due.date); await setTime(n, hh.padStart(2, '0'), String(Math.floor(+mm / 15) * 15).padStart(2, '0'), 15); } // an OPEN task at a set time (GET ג'וני 23.12)
        else { const now = new Date(Date.now() + 2 * 36e5); await setDate(n, now.toISOString().slice(0, 10)); await setTime(n, String(now.getUTCHours()).padStart(2, '0'), String(Math.floor(now.getUTCMinutes() / 15) * 15).padStart(2, '0'), 15); }
        await n.selectOption('select[name=CRM_TaskOwnerUserID]', uid).catch(e => log('owner select', e.message));
        await n.fill('input[name=CRM_Subject]', j.subject || 'תיעוד');
        await addNote(n, j.text);
        if (!j.open && await n.locator('input[name=CRM_Status][value=completed]').count()) { await n.check('input[name=CRM_Status][value=completed]'); await n.waitForTimeout(800); }
        res.created = await formVals(n); await pressOK(n, path.join(path.dirname(STATE), 'jobs-out', `${j.id}-note`));
        const c = await clientPage(ctx, j.clientId);
        const rows = await c.f.evaluate(() => [...document.querySelectorAll('tr[id^="trTask_"]')].map(tr => ({ id: tr.id.replace('trTask_', ''), open: !!tr.querySelector('input[name="yy"]'), text: tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 200) })));
        await c.p.close();
        const mine = rows.filter(r => r.text.includes(String(j.text).slice(0, 20)));
        for (const r of mine.filter(r => r.open && !j.open)) { // still open -> close it
          const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + r.id); await t.check('input[name=CRM_Status][value=completed]'); await t.waitForTimeout(800); await pressOK(t, path.join(path.dirname(STATE), 'jobs-out', `${j.id}-close`)); }
        res = { ok: mine.length > 0, found: mine.length, wasOpen: mine.filter(r => r.open).length };
        if (j.statusRe) { const c2 = await clientPage(ctx, j.clientId); const o = await c2.f.evaluate(re => { const s = document.querySelector('select[name="SLStatus"]'); const o = s && [...s.options].find(o => new RegExp(re).test(o.text)); return o ? { v: o.value, t: o.text } : null; }, j.statusRe); await c2.p.close(); if (o) { await setLeadStatus(ctx, j.clientId, o.v); res.status = o.t; } else res.status = 'not found'; }
      } catch (e) { res = { ok: false, error: e.message.slice(0, 150) }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'agent-tasks') { // agent's short answers about his files -> close old open tasks, new follow-up task (or "not interested" status)
      res = { ok: true, items: [] };
      const uid = bambiId(j.agentName || '');
      for (const it of j.items || []) {
        const r = { client: it.client, cid: it.clientId, closed: 0, steps: [] };
        const UF = path.join(path.dirname(STATE), 'undo.json'); let UNDO = {}; try { UNDO = JSON.parse(fs.readFileSync(UF, 'utf8')); } catch (e) {}
        try {
          if (it.restore) { // the agent said the last update was written on the wrong client -> put the file back exactly as it was (21.12)
            const u = UNDO[it.clientId];
            if (!u) r.steps.push('nothing to restore');
            else { for (const id of u.closedIds || []) { try { const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + id); if (await t.locator('input[name=CRM_Status][value=new]').count()) { await t.check('input[name=CRM_Status][value=new]'); await t.waitForTimeout(1200); await addNote(t, `נפתח מחדש ע״י ג׳וני – העדכון הקודם נרשם בטעות על הלקוח הזה (${j.agentName})`); await pressOK(t, path.join(path.dirname(STATE), 'jobs-out', `${j.id}-${it.clientId}-reopen-${id}`)); r.steps.push('reopened ' + id); } else { r.steps.push('cannot reopen ' + id); await t.close(); } } catch (e) { r.steps.push('reopen fail ' + id); } }
              if (u.prev) { await setLeadStatus(ctx, it.clientId, u.prev); r.steps.push('status back ' + (u.prevText || u.prev)); }
              delete UNDO[it.clientId]; fs.writeFileSync(UF, JSON.stringify(UNDO)); }
            r.ok = true; res.items.push(r); continue;
          }
          const c = await clientPage(ctx, it.clientId); const prev0 = { prev: c.status, prevText: c.statusText, closedIds: [], at: Date.now() };
          const rows = await c.f.evaluate(() => [...document.querySelectorAll('tr[id^="trTask_"]')].map(tr => ({ id: tr.id.replace('trTask_', ''), open: !!tr.querySelector('input[name="yy"]'), text: tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 200) })));
          let statusOpt = null;
          if (it.notInterested) statusOpt = await c.f.evaluate(() => { const s = document.querySelector('select[name="SLStatus"]'); if (!s) return null; const o = [...s.options].find(o => /התקיימה פגישה.{0,3}לא מעוניין/.test(o.text)) || [...s.options].find(o => /לא מעוניין \(לאחר מעקב\)/.test(o.text)); return o ? { v: o.value, t: o.text } : null; });
          await c.p.close();
          const due = t => { const m = [...String(t).matchAll(/(\d\d)\/(\d\d)\/(\d\d)/g)].pop(); return m ? `20${m[3]}-${m[2]}-${m[1]}` : ''; };
          for (const row of rows.filter(x => x.open && x.id !== String(it.meetTaskId || '') && due(x.text) && (it.closeMatch ? x.text.includes(it.closeMatch) : ((!it.closeOnly && (it.notInterested || due(x.text) <= date)) || (it.closeDue || []).includes(due(x.text)))))) {
            try { const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + row.id);
              if (!(await t.locator('input[name=CRM_Status][value=completed]').count())) { r.steps.push('no completed option ' + row.id); await t.close(); continue; }
              await t.check('input[name=CRM_Status][value=completed]'); await t.waitForTimeout(1200);
              await addNote(t, `נסגר ע״י ג׳וני – עדכון של ${j.agentName}: ${it.note}`);
              await pressOK(t, path.join(path.dirname(STATE), 'jobs-out', `${j.id}-${it.clientId}-close-${row.id}`)); r.closed++; prev0.closedIds.push(row.id);
            } catch (e) { r.steps.push('close fail ' + row.id + ' ' + e.message.slice(0, 60)); }
          }
          try { UNDO[it.clientId] = prev0; for (const k of Object.keys(UNDO)) if (Date.now() - (UNDO[k].at || 0) > 3 * 864e5) delete UNDO[k]; fs.writeFileSync(UF, JSON.stringify(UNDO)); } catch (e) {}
          if (it.closeOnly) r.steps.push('closed only');
          else if (it.notInterested) {
            if (statusOpt) { await setLeadStatus(ctx, it.clientId, statusOpt.v); r.steps.push('status ' + statusOpt.t); } else r.steps.push('status option not found');
            if (it.meetTaskId && it.note) { // the agent's words go on the meeting itself, also when there was no open task to close (16.12)
              try { const p = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + it.meetTaskId); await addNote(p, `סיכום: ${it.note} – לא מעוניין (עדכון של ${j.agentName} לג׳וני ${date})`);
                await pressOK(p, path.join(path.dirname(STATE), 'jobs-out', `${j.id}-${it.clientId}-meetnote`)); r.steps.push('meeting note'); } catch (e) { r.steps.push('meeting note fail ' + e.message.slice(0, 60)); } }
          } else {
            const n = await taskForm(ctx, `https://www.bmby.com/CRMTasks/TaskEdit.php?ClientID=${it.clientId}&TaskID=0`);
            await setDate(n, it.taskDate); { const [th, tmm] = (it.taskTime || '12:00').split(':'); await setTime(n, th, tmm, 15); }
            if (uid) await n.selectOption('select[name=CRM_TaskOwnerUserID]', uid).catch(e => log('owner select', e.message));
            await n.fill('input[name=CRM_Subject]', 'מעקב אחרי פגישה');
            await addNote(n, `${it.note} (עדכון של ${j.agentName} לג׳וני ${date})`);
            r.created = await formVals(n); await pressOK(n, path.join(path.dirname(STATE), 'jobs-out', `${j.id}-${it.clientId}-task`)); r.steps.push('task ' + it.taskDate + ' ' + (it.taskTime || '12:00'));
            if (it.setStatusRe) { const c2 = await clientPage(ctx, it.clientId); const o = await c2.f.evaluate(re => { const s = document.querySelector('select[name="SLStatus"]'); const o = s && [...s.options].find(o => new RegExp(re).test(o.text)); return o ? { v: o.value, t: o.text } : null; }, it.setStatusRe); await c2.p.close(); if (o) { await setLeadStatus(ctx, it.clientId, o.v); r.steps.push('status ' + o.t); } else r.steps.push('status option not found'); }
          }
          r.ok = true;
        } catch (e) { r.ok = false; r.error = e.message.slice(0, 120); }
        res.items.push(r);
      }
      res.ok = res.items.every(x => x.ok);
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'agent-followup') { // agent's WhatsApp summary of an outside meeting -> meeting description + follow-up task
      res = { ok: true, steps: [] };
      try {
        const stamp = `ג׳וני לבקשת ${j.agentName} ${date} ${time}`;
        if (j.taskId) { const p = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + j.taskId); await addNote(p, `סיכום פגישה: ${j.summary} (${stamp})`); await pressOK(p, path.join(path.dirname(STATE), 'jobs-out', j.id + '-meet')); res.steps.push('meeting note'); }
        const n = await taskForm(ctx, `https://www.bmby.com/CRMTasks/TaskEdit.php?ClientID=${j.clientId}&TaskID=0`);
        await setDate(n, j.taskDate); { const [th, tmm] = (j.taskTime || '11:00').split(':'); await setTime(n, th, tmm, 15); }
        await n.selectOption('select[name=CRM_TaskOwnerUserID]', String(j.agentId)).catch(e => log('owner select', e.message));
        await n.fill('input[name=CRM_Subject]', 'מעקב אחרי פגישה');
        await addNote(n, `מעקב אחרי הפגישה מ־${j.meetDate.split('-').reverse().join('.')}: ${j.summary} (${stamp})`);
        res.created = await formVals(n); await pressOK(n, path.join(path.dirname(STATE), 'jobs-out', j.id + '-task')); res.steps.push('task');
      } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'client-email') { // e-mail address on the client file (for the meeting invite)
      res = { ok: true };
      try { const c = await clientPage(ctx, j.clientId); const t = await c.f.evaluate(() => document.body.innerText); await c.p.close();
        res.email = ((t.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || []).find(e => !/hmde|bmby|derech/i.test(e))) || ''; } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(() => {}); continue;
    }
    if (j.action === 'meeting-review') {
      try { res = { ok: true, out: await meetingReview(ctx, j.list || []) }; } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(e => log('job report failed', e.message)); continue;
    }
    if (j.action === 'owners-sweep') { // every lead in "חדשים 2026": only Ben Reuveni as handler
      res = { ok: true, out: [] };
      try {
        const nl = await readNewLeads(page, ctx);
        for (const cid of nl.cids || []) {
          try {
            const c = await clientPage(ctx, cid); const st = c.statusText, owners = c.owners.map(o => clean(o.name)); await c.p.close();
            if (c.owners.length === 1 && c.owners[0].id === '66295') continue;
            if (/מרגל|חוזה/.test(st) || c.status === '5879' || c.status === '5894') { res.out.push({ cid, name: c.name, ok: false, error: 'לא נגעתי – ' + st, before: owners }); continue; }
            const so = await soleOwner(ctx, cid);
            res.out.push({ cid, name: c.name, ok: so.ok, before: owners, after: so.owners.map(o => clean(o.name)) });
          } catch (e) { res.out.push({ cid, ok: false, error: e.message }); }
        }
        res.total = (nl.cids || []).length;
      } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(e => log('job report failed', e.message));
      log('owners-sweep', j.id, JSON.stringify(res.out || res.error)); continue;
    }
    if (j.action === 'newleads-fix') {
      try { res = { ok: true, fixed: await fixNewLeads(ctx, j.list || []) }; } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(e => log('job report failed', e.message));
      log('newleads-fix', j.id, JSON.stringify((res.fixed || []).map(x => x.ok))); continue;
    }
    if (j.action === 'newleads') {
      try { res = { ok: true, newLeads: await readNewLeads(page, ctx) }; } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id }) }).catch(e => log('job report failed', e.message));
      log('newleads job', j.id, res.ok ? res.newLeads.total : res.error); continue;
    }
    if (j.action === 'docs') {
      try { res = await docsJob(page, ctx, j); } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id, ok: !!res.ok }) }).catch(e => log('job report failed', e.message));
      log('docs job', j.id, JSON.stringify({ ok: res.ok, err: res.error, found: res.found }));
      continue;
    }
    if (owner && j.action === 'home') {
      try { res = await homeJob(page, ctx, j, owner); } catch (e) { res = { ok: false, error: e.message }; }
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...res, id: j.id, ok: !!res.ok }) }).catch(e => log('job report failed', e.message));
      log('home job', j.id, res.ok ? 'ok' : res.error); continue;
    }
    if (owner && j.action === 'assign') {
      try { res = await assignJob(page, ctx, j, owner); } catch (e) { res = { ok: false, error: e.message }; }
      const { shot, ...body } = res; if (res.spy || res.contract) log('blocked', res.status);
      await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ ...body, id: j.id, ok: !!res.ok }) }).catch(e => log('job report failed', e.message));
      if (res.needApproval && shot && fs.existsSync(shot)) await fetch(site + '/api/bambi-jobs?shot=' + j.id, { method: 'POST', headers: { 'x-robot': process.env.ROBOT_TOKEN, 'content-type': 'image/png' }, body: fs.readFileSync(shot) }).catch(e => log('shot upload failed', e.message));
      log('assign job', j.id, JSON.stringify({ ok: res.ok, needApproval: res.needApproval, err: res.error }));
      continue;
    }
    if (!owner) res = { ok: false, error: 'unknown Bambi user for ' + j.repName };
    else res = await runJob(page, ctx, { id: 'q-' + j.id, action: j.action, owner, client: m.client, date: m.date, time: m.time, meeting: { taskId: m.taskId, clientId: m.clientId, client: m.client, date: m.date, time: m.time }, newDate: j.newDate, newTime: j.newTime, taskDate: j.taskDate, taskTime: j.taskTime || '10:00', notes: j.notes, taskNote: j.taskNote || '', by: j.by || ('ג׳וני לבקשת ' + clean(j.repName).split(' ')[0]) });
    if (res.ok && j.action === 'day' && !(res.verifyNew || []).some(x => x.time === j.newTime && x.status !== 'canceled')) { res.ok = false; res.error = 'new meeting not found after save'; }
    if (res.ok && !(res.verifyOld || []).length) { /* nothing to compare */ }
    await fetch(site + '/api/bambi-jobs', { method: 'POST', headers: H, body: JSON.stringify({ id: j.id, ok: !!res.ok, error: res.error || '' }) }).catch(e => log('job report failed', e.message));
    log('queue job', j.id, res.ok ? 'ok' : 'failed ' + res.error);
  }
  return (q.jobs || []).length;
}
async function runJob(page, ctx, file) {
  const job = typeof file === 'string' ? JSON.parse(fs.readFileSync(file, 'utf8')) : file; if (typeof file === 'string') fs.unlinkSync(file);
  const dir = path.join(path.dirname(STATE), 'jobs-out'); fs.mkdirSync(dir, { recursive: true });
  const shot = (t) => path.join(dir, `${job.id}-${t}`), res = { id: job.id, dry: !!job.dry, steps: [] };
  const save = () => fs.writeFileSync(path.join(dir, job.id + '.json'), JSON.stringify(res, null, 1));
  try {
    if (job.action === 'status-test') { const hit = (await searchClient(page, job.phone))[0]; const a = await setLeadStatus(ctx, hit.ID, job.to); res.after = a.statusText; const b = await setLeadStatus(ctx, hit.ID, job.back); res.back = b.statusText; res.ok = a.status === job.to && b.status === job.back; save(); return res; }
    if (job.action === 'practice-live') { // full assign on a real lead, then undo: cancel the meeting, owner + status back
      const dirJ = path.join(path.dirname(STATE), 'jobs-out');
      res.assign = await assignJob(page, ctx, job, job.owner);
      const { shot, ...a } = res.assign; res.assign = a;
      const hit = (await searchClient(page, job.phone))[0];
      if (hit) {
        const c = await clientPage(ctx, hit.ID); await c.p.screenshot({ path: path.join(dirJ, 'practice-after-assign.png') }).catch(() => {});
        res.afterAssign = { owners: c.owners.map(o => clean(o.name)), status: c.statusText, open: c.open }; await c.p.close();
        if (job.undo) {
          const f = await findMeeting(page, { client: clean(hit.Name), date: job.newDate, time: job.newTime, owner: job.owner });
          if (f.hit.length === 1) { const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + f.hit[0].taskId); await t.check('input[name=CRM_Status][value=canceled]'); await t.waitForTimeout(2500); await addNote(t, 'פגישת תרגול של ג׳וני – בוטלה'); await pressOK(t, path.join(dirJ, 'practice-cancel')); res.undoMeeting = 'canceled'; } else res.undoMeeting = 'found ' + f.hit.length;
          let u = await clientPage(ctx, hit.ID);
          await u.f.evaluate(([cid, uid]) => SetMenuClientSalespersor(cid, uid), [hit.ID, String(job.undoOwner)]); await u.p.waitForTimeout(4000); await u.p.close();
          u = await clientPage(ctx, hit.ID);
          if (u.status !== job.undoStatus) { await u.p.close(); await setLeadStatus(ctx, hit.ID, job.undoStatus); u = await clientPage(ctx, hit.ID); }
          await u.p.screenshot({ path: path.join(dirJ, 'practice-after-undo.png') }).catch(() => {});
          res.afterUndo = { owners: u.owners.map(o => clean(o.name)), status: u.statusText, open: u.open }; await u.p.close();
        }
      }
      res.ok = !!res.assign.ok; save(); return res;
    }
    if (job.action === 'assign-live') { const r = await assignJob(page, ctx, job, job.owner); Object.assign(res, r); save(); return res; }
    if (job.action === 'revert') { // practice cleanup: cancel the meeting only, give the file back, restore status
      const { hit } = await findMeeting(page, job); res.found = hit;
      if (hit.length === 1) { const p2 = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + hit[0].taskId);
        await p2.check('input[name=CRM_Status][value=canceled]'); await p2.waitForTimeout(2500); await addNote(p2, 'תרגול של ג׳וני – בוטל'); await pressOK(p2, path.join(path.dirname(STATE), 'jobs-out', job.id + '-cancel')); }
      let c = await clientPage(ctx, job.clientId);
      await c.f.evaluate(([cid, uid]) => SetMenuClientSalespersor(cid, uid), [job.clientId, job.backOwner]); await c.p.waitForTimeout(4000); await c.p.close();
      c = await clientPage(ctx, job.clientId);
      if (c.status !== job.backStatus) { await c.p.close(); await setLeadStatus(ctx, job.clientId, job.backStatus); c = await clientPage(ctx, job.clientId); }
      res.after = { owners: c.owners.map(o => clean(o.name)), status: c.statusText, open: c.open }; await c.p.close();
      res.verify = (await findMeeting(page, job)).all; res.ok = true; save(); return res;
    }
    if (job.action === 'set-status') {
      const net = []; let c = await clientPage(ctx, job.clientId);
      c.p.on('response', async r => { if (/Status|status/.test(r.url())) net.push({ url: r.url(), post: r.request().postData(), body: (await r.text().catch(() => '')).slice(0, 500) }); });
      res.before = c.statusText;
      await c.f.evaluate(([cid, v]) => SetMenuClientStatus(cid, v), [job.clientId, job.status]).catch(e => log('setstatus', e.message));
      await c.p.waitForTimeout(5000); await c.p.screenshot({ path: path.join(path.dirname(STATE), 'jobs-out', job.id + '.png') }).catch(() => {});
      res.frames = c.p.frames().map(f => f.url()); await c.p.close();
      c = await clientPage(ctx, job.clientId); res.after = c.statusText; await c.p.close(); res.net = net; res.ok = true; save(); return res;
    }
    if (job.action === 'probe-docs') { // read-only: open a client's documents tab and the add-document form, no save
      const dir2 = path.join(path.dirname(STATE), 'explore'); const net = [];
      const data = new URLSearchParams({ action: 'GetSearchFields', 'filter[filters][0][value]': job.q, 'filter[filters][0][operator]': 'contains', 'filter[filters][0][field]': 'Name', 'filter[filters][0][ignoreCase]': 'true', 'filter[logic]': 'and' }).toString();
      const arr = await (await page.request.post(BASE + '/MBeat/Ajax/Search/', { headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' }, data })).json().catch(() => []);
      res.hits = (arr || []).map(x => ({ id: x.ID, name: x.Name })); const cid = job.cid || (arr[0] || {}).ID;
      const c = await clientPage(ctx, cid);
      c.p.on('request', r => { if (!/\.(js|css|png|gif|svg|woff)/.test(r.url()) && !/analytics|google/.test(r.url())) net.push({ url: r.url(), method: r.method(), post: (r.postData() || '').slice(0, 300) }); });
      const shot = async (t) => { await c.p.screenshot({ path: path.join(dir2, `d-${t}.png`) }).catch(() => {}); for (const [i, fr] of c.p.frames().entries()) fs.writeFileSync(path.join(dir2, `d-${t}-f${i}.html`), `<!-- ${fr.url()} -->\n` + await fr.content().catch(() => '')); };
      const clickText = async (t) => { for (const fr of c.p.frames()) { const l = fr.getByText(t, { exact: true }).first(); if (await l.count().catch(() => 0)) { await l.click().catch(e => log('click', t, e.message)); return true; } } return false; };
      res.tab = await clickText('מסמכי מתעניין'); await c.p.waitForTimeout(4000); await shot('1-tab');
      res.add = await clickText('הוספת מסמך'); await c.p.waitForTimeout(4000); await shot('2-add');
      res.pages = ctx.pages().map(p => p.url());
      for (const [i, pp] of ctx.pages().entries()) if (pp !== page && pp !== c.p) { await pp.screenshot({ path: path.join(dir2, `d-3-popup${i}.png`) }).catch(() => {}); for (const [j2, fr] of pp.frames().entries()) fs.writeFileSync(path.join(dir2, `d-3-popup${i}-f${j2}.html`), `<!-- ${fr.url()} -->\n` + await fr.content().catch(() => '')); }
      res.net = net; res.cid = cid; for (const pp of ctx.pages()) if (pp !== page) await pp.close().catch(() => {});
      res.ok = true; save(); return res;
    }
    if (job.action === 'fetch') { const dir2 = path.join(path.dirname(STATE), 'explore'); for (const [n, u] of job.urls) { const r = await page.request.get(u); fs.writeFileSync(path.join(dir2, n), Buffer.from(await r.body())); } res.ok = true; save(); return res; }
    if (job.action === 'upload-test') { const hit = (await searchClient(page, job.phone))[0]; res.r = await bmbyUpload(page, hit.ID, job.file, job.desc); res.ok = true; save(); return res; }
    if (job.action === 'docs-fixdesc') { const hit = (await searchClient(page, job.phone))[0]; const rows = await docIds(ctx, hit.ID); res.done = [];
      for (const r of rows) { const d = /הסכם/.test(r.text) ? 'הסכם סודיות חתום' : /צילום|תעודת/.test(r.text) ? 'צילום תעודת זהות' : ''; if (d && !r.text.includes(d)) { await setDocDesc(ctx, hit.ID, r.id, d); res.done.push(r.id); } }
      res.after = (await docIds(ctx, hit.ID)).map(r => r.text); res.ok = true; save(); return res; }
    if (job.action === 'docs-delete') { res.del = []; for (const id of job.ids) { const r = await page.request.get(`https://www.bmby.com/clients/DocumentsUF.php?ClientID=${job.cid}&TypeID=1&DeleteID=${id}`); res.del.push([id, r.status()]); await page.waitForTimeout(6000); }
      res.after = (await docIds(ctx, job.cid)).map(r => r.id + ' ' + r.text); res.ok = true; save(); return res; }
    if (job.action === 'probe-campaign') { const dir2 = path.join(path.dirname(STATE), 'explore');
      await page.goto(BASE + '/MBeat/Pages/Reports/ConversionRatios/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(6000);
      await page.screenshot({ path: path.join(dir2, 'cr-1.png') });
      const loc = page.getByText(/\d{2}\.\d{2}\.\d{2}\s*-\s*\d{2}\.\d{2}\.\d{2}/).first(); res.range = await loc.innerText().catch(() => '');
      await loc.click().catch(e => log('click range', e.message)); await page.waitForTimeout(2500);
      await page.screenshot({ path: path.join(dir2, 'cr-2.png') }); fs.writeFileSync(path.join(dir2, 'cr-2.html'), await page.content());
      res.ok = true; save(); return res; }
    if (job.action === 'campaigns') { const c = await readCampaigns(page); const r = await fetch(process.env.SITE_URL.replace(/\/$/, '') + '/api/ingest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-robot': process.env.ROBOT_TOKEN }, body: JSON.stringify({ date, time, campaigns: c }) }); res.sent = r.status; res.c = c.map(x => ({ month: x.month, range: x.range, n: x.rows.length })); res.ok = true; save(); return res; }
    if (job.action === 'probe-query') { const dir2 = path.join(path.dirname(STATE), 'explore'); const net = [];
      page.on('request', r => { if (/reports|Report|Search/i.test(r.url()) && !/\.(js|css|png|gif|svg|woff)/.test(r.url())) net.push({ url: r.url(), m: r.method(), post: (r.postData() || '').slice(0, 500) }); });
      await page.goto(BASE + '/MBeat/POld/reports/SearchGeneric.php?c=4/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(5000);
      const dump = async (t) => { for (const [i, pp] of ctx.pages().entries()) { await pp.screenshot({ path: path.join(dir2, `q-${t}-p${i}.png`), fullPage: true }).catch(() => {}); for (const [j2, fr] of pp.frames().entries()) fs.writeFileSync(path.join(dir2, `q-${t}-p${i}-f${j2}.html`), `<!-- ${fr.url()} -->\n` + await fr.content().catch(() => '')); } };
      await dump('1');
      let clicked = false; for (const fr of page.frames()) { const l = fr.getByText(job.q, { exact: false }).first(); if (await l.count().catch(() => 0)) { await l.click().catch(e => log('click', e.message)); clicked = true; break; } }
      res.clicked = clicked; await page.waitForTimeout(8000); await dump('2'); res.pages = ctx.pages().map(p => p.url()); res.net = net; res.ok = true; save(); return res; }
    if (job.action === 'newleads-test') { res.nl = await readNewLeads(page, ctx); res.ok = true; save(); return res; }
    if (job.action === 'probe-clients') { const dir2 = path.join(path.dirname(STATE), 'explore');
      await page.goto(BASE + '/MBeat/POld/clients/ClientsG.php', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(6000);
      const dump = async (t) => { for (const [i, pp] of ctx.pages().entries()) { await pp.screenshot({ path: path.join(dir2, `c-${t}-p${i}.png`), fullPage: true }).catch(() => {}); for (const [j2, fr] of pp.frames().entries()) fs.writeFileSync(path.join(dir2, `c-${t}-p${i}-f${j2}.html`), `<!-- ${fr.url()} -->\n` + await fr.content().catch(() => '')); } };
      await dump('1'); res.clicked = false;
      for (const fr of page.frames()) { const l = fr.getByText(job.q, { exact: false }).first(); if (await l.count().catch(() => 0)) { await l.click().catch(e => log('click', e.message)); res.clicked = true; break; } }
      await page.waitForTimeout(9000); await dump('2'); res.pages = ctx.pages().map(p => p.url()); res.frames = page.frames().map(f => f.url()); res.ok = true; save(); return res; }
    if (job.action === 'fallen-test') { res.f = await readFallen(page); res.ok = true; save(); return res; }
    if (job.action === 'fallen-notes') { const f = await readFallen(page); res.items = [];
      for (const x of f.list.filter(x => !job.status || x.status === job.status)) res.items.push({ ...x, notes: x.cid ? await clientNotes(ctx, x.cid).catch(e => ({ error: e.message })) : null });
      res.ok = true; save(); return res; }
    if (job.action === 'renew') { const dir2 = path.join(path.dirname(STATE), 'jobs-out'); res.spy = []; res.renew = [];
      for (const cid of job.spy || []) { const c = await setLeadStatus(ctx, cid, '5879'); res.spy.push({ cid, status: c.statusText }); }
      for (const cid of job.cids || []) { try { res.renew.push(await renewLead(ctx, cid, dir2)); } catch (e) { res.renew.push({ cid, ok: false, error: e.message }); } }
      const nl = await readNewLeads(page, ctx); res.inNewLeads = (job.cids || []).map(c => [c, (nl.cids || []).includes(c)]); res.newLeadsTotal = nl.total;
      res.ok = true; save(); return res; }
    if (job.action === 'probe-crown') { const dir2 = path.join(path.dirname(STATE), 'explore'); const c = await clientPage(ctx, job.cid);
      const rows = await c.f.evaluate(() => [...document.querySelectorAll('tr[id^="trTask_"]')].map(tr => ({ id: tr.id.replace('trTask_', ''), text: tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 120), crown: !!tr.querySelector('img[src*="man2b"]'), html: tr.innerHTML.slice(0, 1500) }))); await c.p.close(); res.rows = rows;
      const cr = rows.find(x => x.crown); if (cr) { const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + cr.id); await t.screenshot({ path: path.join(dir2, 'crown.png'), fullPage: true }); fs.writeFileSync(path.join(dir2, 'crown.html'), await t.content()); res.crownUrl = t.url(); await t.close(); }
      res.ok = true; save(); return res; }
    if (job.action === 'owner-toggle') { if (job.dismiss) process.env.DIALOG_DISMISS = '1'; res.out = []; for (const cid of job.cids) { let c = await clientPage(ctx, cid); const before = c.owners.map(o => o.id + ' ' + clean(o.name));
        const net = []; c.p.on('request', r => { if (/Sales|sales/.test(r.url())) net.push(r.url() + ' ' + (r.postData() || '')); });
        await c.f.evaluate(([cid, uid]) => SetMenuClientSalespersor(cid, uid), [cid, job.uid]); await c.p.waitForTimeout(4000); await c.p.close();
        c = await clientPage(ctx, cid); res.out.push({ cid, before, after: c.owners.map(o => o.id + ' ' + clean(o.name)), net, dialogs: DIALOGS.splice(0) }); await c.p.close(); }
      res.ok = true; save(); return res; }
    if (job.action === 'add-participant') { // add agents as "משתתפים נוספים" (CRM_Users[]) on meetings
      res.out = [];
      for (const x of job.list) {
        const r = { ...x };
        try {
          let t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + x.taskId);
          r.before = await t.evaluate(() => [...(document.querySelector('select[name="CRM_Users[]"]')?.selectedOptions || [])].map(o => o.value));
          r.set = await t.evaluate(uid => { const s = document.querySelector('select[name="CRM_Users[]"]'); if (!s) return 'no select'; const o = [...s.options].find(o => o.value === uid); if (!o) return 'no option'; o.selected = true; s.dispatchEvent(new Event('change', { bubbles: true })); if (window.jQuery) { try { jQuery(s).trigger('change').trigger('chosen:updated'); } catch (e) {} } return 'ok'; }, String(x.uid));
          await pressOK(t, path.join(path.dirname(STATE), 'jobs-out', job.id + '-' + x.taskId));
          t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + x.taskId);
          r.after = await t.evaluate(() => [...(document.querySelector('select[name="CRM_Users[]"]')?.selectedOptions || [])].map(o => o.value)); await t.close();
          r.ok = r.after.includes(String(x.uid));
        } catch (e) { r.ok = false; r.error = e.message; }
        res.out.push(r); save();
      }
      res.ok = true; save(); return res; }
    if (job.action === 'probe-taskform') { // dump every field of a task form (read only)
      const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + job.taskId);
      res.fields = await t.evaluate(() => [...document.querySelectorAll('input,select,textarea')].map(e => ({ n: e.name, id: e.id, t: e.type, v: e.type === 'checkbox' || e.type === 'radio' ? (e.checked ? 'ON ' : 'off ') + e.value : String(e.value).slice(0, 60), lbl: (e.closest('tr')?.innerText || e.parentElement?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80), opts: e.tagName === 'SELECT' ? [...e.options].slice(0, 40).map(o => o.value + '=' + o.text.trim()).join('|').slice(0, 900) : undefined })));
      res.html = (await t.content()).length; fs.writeFileSync(path.join(path.dirname(STATE), 'jobs-out', job.id + '.html'), await t.content());
      await t.screenshot({ path: path.join(path.dirname(STATE), 'jobs-out', job.id + '.png'), fullPage: true }); await t.close();
      res.ok = true; save(); return res; }
    if (job.action === 'meeting-review') { res.out = await meetingReview(ctx, job.list); res.ok = true; save(); return res; }
    if (job.action === 'meeting-review-old') { // kept for reference
      res.out = [];
      for (const m of job.list) {
        const x = { ...m };
        try { const t = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + m.taskId); const v = await formVals(t); x.subject = v.CRM_Subject || ''; x.message = String(v.CRM_Message || '').slice(0, 800); await t.close(); } catch (e) { x.err1 = e.message; }
        try { const c = await clientPage(ctx, m.clientId); x.status = c.statusText; x.owners = c.owners.map(o => clean(o.name));
          x.rows = await c.f.evaluate(() => [...document.querySelectorAll('tr[id^="trTask_"]')].slice(0, 12).map(tr => (tr.querySelector('input[name="yy"]') ? 'OPEN ' : '') + tr.innerText.replace(/\s+/g, ' ').trim().slice(0, 220)));
          await c.p.close(); } catch (e) { x.err2 = e.message; }
        res.out.push(x); save();
      }
      res.ok = true; save(); return res; }
    if (job.action === 'client-shot') { // screenshot a client file + its "בטיפול של" menu, for Haim
      const out = path.join(path.dirname(STATE), 'jobs-out'); const c = await clientPage(ctx, job.cid);
      res.owners = c.owners.map(o => o.id + ' ' + clean(o.name)); res.status = c.statusText;
      await c.p.screenshot({ path: path.join(out, job.id + '-client.png'), fullPage: false });
      res.menu = await c.f.evaluate(() => { const el = document.getElementById('UsersMenu_id') || [...document.querySelectorAll('*')].find(e => e.children.length < 3 && /בטיפול של/.test(e.textContent || '')); if (el) { el.scrollIntoView(); el.click(); } return el ? (el.outerHTML || '').slice(0, 600) : null; }).catch(e => 'err ' + e.message);
      await c.p.waitForTimeout(2500); await c.p.screenshot({ path: path.join(out, job.id + '-menu.png'), fullPage: false });
      res.menuHtml = await c.f.evaluate(() => [...document.querySelectorAll('input[name="UsersMenu[]"]')].map(x => (x.checked ? '[x] ' : '[ ] ') + x.value + ' ' + (x.closest('tr')?.innerText || '').trim()).join('\n')).catch(() => '');
      await c.p.close(); res.ok = true; save(); return res; }
    if (job.action === 'owner-info') { res.out = []; for (const cid of job.cids) { const c = await clientPage(ctx, cid); const info = await c.f.evaluate(() => ({ info: (document.querySelector('.clientSalePersonInfo') || {}).innerText, sel: (document.querySelector('.clientSalePersonSelect select') || {}).value, menu: (document.getElementById('UsersMenu_id') || {}).title })); res.out.push({ cid, ...info, owners: c.owners.map(o => clean(o.name)) }); await c.p.close(); }
      const nl = await readNewLeads(page, ctx); res.off = (nl.off || []).filter(x => job.cids.includes(x.cid)); res.ok = true; save(); return res; }
    if (job.action === 'home-direct') { Object.assign(res, await homeJob(page, ctx, job, job.owner)); if (job.wa) { const site = process.env.SITE_URL.replace(/\/$/, ''); const tok = (await (await fetch(site + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: job.code }) })).json()).token; for (const m of job.wa) await fetch(site + '/api/wa', { method: 'POST', headers: { 'content-type': 'application/json', 'x-auth': tok }, body: JSON.stringify(m) }); delete job.code; } save(); return res; }
    if (job.action === 'docs-list') { const hit = (await searchClient(page, job.phone))[0]; const p = await ctx.newPage(); await p.goto(`https://www.bmby.com/clients/DocumentsUF.php?ClientID=${hit.ID}&TypeID=1`, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(2500); res.text = await p.evaluate(() => document.body.innerText); await p.screenshot({ path: path.join(path.dirname(STATE), 'jobs-out', job.id + '.png'), fullPage: true }); await p.close(); res.ok = true; save(); return res; }
    if (job.action === 'practice') { // read-only: look at a few clients by name and say what Johnny would do
      res.list = [];
      for (const q of job.names) {
        const data = new URLSearchParams({ action: 'GetSearchFields', 'filter[filters][0][value]': q, 'filter[filters][0][operator]': 'contains', 'filter[filters][0][field]': 'Name', 'filter[filters][0][ignoreCase]': 'true', 'filter[logic]': 'and' }).toString();
        const arr = await (await page.request.post(BASE + '/MBeat/Ajax/Search/', { headers: { 'content-type': 'application/x-www-form-urlencoded; charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' }, data })).json().catch(() => []);
        for (const x of (Array.isArray(arr) ? arr : []).filter(x => x.ID).sort(() => Math.random() - 0.5).slice(0, job.per || 3)) {
          try { const c = await clientPage(ctx, x.ID); const shotP = path.join(path.dirname(STATE), 'jobs-out', `practice-${x.ID}.png`); await c.p.screenshot({ path: shotP }).catch(() => {}); await c.p.close();
            res.list.push({ id: x.ID, name: clean(x.Name), phone: x.MatchPhone || x.MatchMobile || x.Phone || '', status: c.statusText, owners: c.owners.map(o => clean(o.name)), open: c.open.length, rows: c.rows });
          } catch (e) { res.list.push({ id: x.ID, name: x.Name, error: e.message }); }
        }
      }
      res.ok = true; save(); return res;
    }
    if (job.action === 'assign-dry') { const r = await assignJob(page, ctx, { ...job, dry: true }, job.owner); Object.assign(res, r); save(); return res; }
    if (job.action === 'probe-search') {
      const dir2 = path.join(path.dirname(STATE), 'explore'); const net = [];
      page.on('response', async r => { if (/Search|Client/i.test(r.url()) && !/\.(js|css|png|svg|gif)/.test(r.url())) net.push({ url: r.url(), method: r.request().method(), post: r.request().postData(), status: r.status(), body: (await r.text().catch(() => '')).slice(0, 3000) }); });
      await page.goto(BASE, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(5000);
      await page.locator('#search_field').click().catch(e => log('click', e.message));
      await page.keyboard.type(job.q, { delay: 80 }); await page.waitForTimeout(4000);
      await page.screenshot({ path: path.join(dir2, 'q1-typed.png') });
      await page.keyboard.press('Enter'); await page.waitForTimeout(6000);
      for (const [i, pp] of ctx.pages().entries()) await pp.screenshot({ path: path.join(dir2, `q2-enter-p${i}.png`), fullPage: true }).catch(() => {});
      res.urls = ctx.pages().map(p => p.url()); res.net = net; res.ok = true; save(); return res;
    }
    if (job.action === 'explore') { // read-only page dumps
      const dir2 = path.join(path.dirname(STATE), 'explore'); fs.mkdirSync(dir2, { recursive: true });
      for (const [tag, u] of job.urls) {
        const pg = await ctx.newPage();
        try { await pg.goto(u.startsWith('http') ? u : 'https://www.bmby.com' + u, { waitUntil: 'domcontentloaded' }); await pg.waitForTimeout(4000);
          for (const [i, pp] of ctx.pages().entries()) { if (pp === page) continue;
            await pp.screenshot({ path: path.join(dir2, `${tag}-p${i}.png`), fullPage: true }).catch(() => {});
            for (const [j2, fr] of pp.frames().entries()) fs.writeFileSync(path.join(dir2, `${tag}-p${i}-f${j2}.html`), `<!-- ${fr.url()} -->\n` + await fr.content().catch(() => '')); }
        } catch (e) { log('explore', tag, e.message); }
        for (const pp of ctx.pages()) if (pp !== page) await pp.close().catch(() => {});
      }
      res.ok = true; save(); return res;
    }
    if (job.action === 'api') { const site = process.env.SITE_URL.replace(/\/$/, '');
      const tok = (await (await fetch(site + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: job.code }) })).json()).token;
      res.out = [];
      for (const bd of (job.bodies || [job.body])) { const r = await fetch(site + job.path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-auth': tok }, body: JSON.stringify(bd) }); res.out.push({ req: bd, status: r.status, body: await r.text() }); } res.ok = true; delete job.code; save(); return res; }
    if (job.action === 'wa') { await waJob(job, res); delete job.code; save(); log('wa job', res.ok); return; }
    if (job.action === 'verify') { job._day = []; const r = await findMeeting(page, job); res.candidates = r.all; res.day = job._day; res.ok = true; save(); return; }
    let hit, all = [];
    const km = job.meeting || {};
    if (km.taskId) hit = [{ taskId: String(km.taskId), clientId: String(km.clientId || ''), client: km.client || job.client || '', date: km.date || job.date, time: km.time || job.time, status: '', type: 'Appointment' }]; // we already know the exact meeting (15.12 – an English name failed the search)
    else { job._day = []; ({ hit, all } = await findMeeting(page, job)); res.candidates = all; res.day = job._day; delete job._day; }
    if (hit.length !== 1) throw new Error(`found ${hit.length} matching meetings`);
    const mt = res.meeting = hit[0];
    const stamp = `${job.by || 'ג׳וני'} ${date} ${time}`;
    const p = await taskForm(ctx, 'https://www.bmby.com/CRMTasks/TaskEdit.php?TaskID=' + mt.taskId);
    res.before = await formVals(p);
    if (job.owner && res.before.CRM_TaskOwnerUserID !== String(job.owner)) throw new Error('meeting owner mismatch ' + res.before.CRM_TaskOwnerUserID);
    if (job.action === 'time') {
      const [hh, mm] = job.newTime.split(':'); await setTime(p, hh, mm);
      await addNote(p, `שעה שונתה מ-${mt.time} ל-${job.newTime} (${stamp})${job.notes ? ' – ' + job.notes : ''}`);
    } else { // day / cancel: mark the existing meeting canceled
      await p.check('input[name=CRM_Status][value=canceled]'); await p.waitForTimeout(2500);

      if (job.dupOnly) await addNote(p, `בוטל – פגישה כפולה (קיימת פגישה זהה ${job.dupOf || ''}) (${stamp})`); else await addNote(p, (job.action === 'day' ? `בוטל – הועבר ל-${job.newDate.split('-').reverse().join('.')} ${job.newTime}` : 'בוטל – לתאם מחדש') + ` (${stamp})${job.notes ? ' – ' + job.notes : ''}`);
    }
    res.edit = await formVals(p);
    res.popupSelects = await p.evaluate(() => [...document.querySelectorAll('select')].filter(x => !x.closest('form') || !/^(CRM_|Hour|Minute|MediaID)/.test(x.name)).map(x => ({ name: x.name, id: x.id, val: x.value, opts: [...x.options].map(o => o.value + '=' + o.text.trim()).slice(0, 60) }))).catch(() => []);
    if (job.dry) await p.screenshot({ path: shot('1-edit.png'), fullPage: true }); else { await pressOK(p, shot('1-edit')); res.steps.push('saved existing'); }
    if (job.action !== 'time' && !job.dupOnly) {
      const isDay = job.action === 'day';
      const n = await taskForm(ctx, `https://www.bmby.com/CRMTasks/TaskEdit.php?ClientID=${mt.clientId}&TaskID=0`);
      if (isDay) { await n.selectOption('select[name=CRM_TaskType]', 'Appointment'); await n.waitForTimeout(1500); }
      const nd = isDay ? job.newDate : job.taskDate, [hh, mm] = (isDay ? job.newTime : (job.taskTime || '10:00')).split(':');
      await setDate(n, nd); await setTime(n, hh, mm, isDay ? 60 : 15);
      await n.selectOption('select[name=CRM_TaskOwnerUserID]', res.before.CRM_TaskOwnerUserID).catch(() => {});
      await n.fill('input[name=CRM_Subject]', isDay ? (res.before.CRM_Subject || 'פגישה') : 'לתאם מחדש');
      if (isDay && res.before.CRM_Location) await n.fill('[name=CRM_Location]', res.before.CRM_Location).catch(() => {});
      await addNote(n, job.taskNote && !isDay ? `${job.taskNote} (${stamp})` : (isDay ? `פגישה שהועברה מ-${mt.date.split('-').reverse().join('.')} ${mt.time}` : 'לתאם מחדש') + ` (${stamp})${job.notes ? ' – ' + job.notes : ''}`);
      res.created = await formVals(n);
      if (job.dry) await n.screenshot({ path: shot('2-new.png'), fullPage: true }); else { await pressOK(n, shot('2-new')); res.steps.push('created new'); }
    }
    if (job.action === 'cancel' && !job.dry && !job.dupOnly) { // lead status -> "לתאם פגישה מחדש"
      const c = await setLeadStatus(ctx, mt.clientId, '5890'); res.newStatus = c.statusText;
      if (c.status !== '5890') { res.ok = false; res.error = 'canceled + task opened, but lead status did not change'; save(); return res; }
    }
    if (!job.dry) { // verify from the calendar itself
      const a = await findMeeting(page, { ...job, time: '' }); res.verifyOld = a.all;
      if (job.action === 'day') res.verifyNew = (await findMeeting(page, { client: job.client, date: job.newDate, owner: job.owner })).all;
    }
    res.ok = true;
  } catch (e) { res.ok = false; res.error = e.message; log('JOB FAILED', e.message); }
  save(); log('job', job.id, res.ok ? 'ok' : 'failed');
  return res;
}

async function main() {
  const day = readDay();
  if (time >= '20:00' && time <= '20:59' && !day.board && !process.env.LEADS_BACKFILL && !process.env.EXPLORE) {
    if (!day.calImg) { try { if (await calShot()) { day.calImg = time; writeDay(day); } } catch (e) { log('FAILED cal image', e.message); } }
    try { if (await boardShot()) { day.board = time; writeDay(day); } } catch (e) { log('FAILED board image', e.message); }
  }
  if (day.sleep && !process.env.FORCE && !process.env.LEADS_BACKFILL && !process.env.CAL_ONLY && !process.env.EXPLORE && !process.env.BAMBI_JOB && !process.env.BAMBI_QUEUE && !process.env.NEWLEADS) { log('sleeping – everyone disconnected at', day.sleep); return; }
  const browser = await chromium.launch({ headless: !process.env.HEADED, ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}) });
  const ctx = await browser.newContext({ locale: 'he-IL', timezoneId: TZ, viewport: { width: 1400, height: 1000 }, ...(fs.existsSync(STATE) ? { storageState: STATE } : {}) });
  const page = await ctx.newPage();
  const payload = { date, time };
  try {
    await ensureLogin(page);
    await ctx.storageState({ path: STATE });
    if (process.env.LEADS_BACKFILL) { await backfillLeads(page, process.env.LEADS_BACKFILL); return; }
    if (process.env.EXPLORE) { await explore(page, ctx); return; }
    if (process.env.BAMBI_JOB) { await runJob(page, ctx, process.env.BAMBI_JOB); return; }
    if (process.env.NEWLEADS) { // scheduled check (run.ps1 slots): read, auto-fix (Sun–Thu), report to the site which notifies Haim / Ben / Ido
      const nl = await readNewLeads(page, ctx); let fixed = [];
      if (process.env.NL_FIX && (nl.off || []).length) fixed = await fixNewLeads(ctx, nl.off);
      const r = await fetch(process.env.SITE_URL.replace(/\/$/, '') + '/api/ingest', { method: 'POST', headers: { 'content-type': 'application/json', 'x-robot': process.env.ROBOT_TOKEN }, body: JSON.stringify({ date, time, newLeads: { ...nl, fixed: fixed.map(x => ({ name: x.name, ok: !!x.ok, error: x.error || '' })) }, nlNotify: true }) });
      log('newleads', nl.total, 'off', (nl.off || []).length, 'fixed', fixed.filter(x => x.ok).length, '->', r.status);
      const d0 = readDay(); writeDay({ ...d0, newleads: date, nlDate: date, nlSlots: [...(d0.nlDate === date ? d0.nlSlots || [] : []), process.env.NL_SLOT || time] });
      await ctx.storageState({ path: STATE }); return; }
    try { await runQueue(page, ctx); } catch (e) { log('FAILED queue', e.message); }
    if (process.env.BAMBI_QUEUE && (process.env.QUEUE_ONLY || day.sleep || !day.awake)) return;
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
    if (readDay().camp !== date || process.env.CAMPAIGNS) { // campaigns report, once a day
      try { payload.campaigns = await readCampaigns(page); if (payload.campaigns.length) writeDay({ ...readDay(), camp: date }); } catch (e) { log('FAILED campaigns', e.message); }
    }
    try { // add today's new leads to the activity rows (by rep name)
      const L = await readLeads(page);
      payload.activity = payload.activity || [];
      for (const l of L) { const a = payload.activity.find(r => clean(r.name) === l.name); if (a) a.leads = l.leads; else if (l.leads) payload.activity.push({ name: l.name, leads: l.leads }); }
      if (L.list) payload.leadsList = { date, rows: L.list };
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
