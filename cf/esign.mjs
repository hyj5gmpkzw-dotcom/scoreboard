// Our own digital signature for the NDA (Haim 15.12): WhatsApp link -> page with the agreement -> name, ID number, ID photo (required),
// finger signature (+ optional second signer) -> stored with an audit trail and a SHA-256 seal -> the robot prints the signed agreement
// to PDF and uploads it + the ID photo to the client file in Bambi.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const rnd = n => [...crypto.getRandomValues(new Uint8Array(n))].map(b => 'abcdefghijkmnopqrstuvwxyz23456789'[b % 33]).join('');
const sha = async data => [...new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data))].map(b => b.toString(16).padStart(2, '0')).join('');
const ilTime = ms => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date(ms));
const ilDate = ms => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(ms));
export const validId = id => { id = String(id || '').replace(/\D/g, ''); if (id.length < 5 || id.length > 9) return false; id = id.padStart(9, '0'); let s = 0; for (let i = 0; i < 9; i++) { let d = +id[i] * ((i % 2) + 1); s += d > 9 ? d - 9 : d; } return s % 10 === 0; };
const fmtPhone = p => { const d = String(p || '').replace(/\D/g, '').replace(/^972/, '0'); return d.length === 10 ? `${d.slice(0, 3)}-${d.slice(3)}` : d; };
const VERSION = 'nda-2026-12';
const COMPANY = 'ח.מ. דרך ארץ בע"מ', HP = '517096897';

// The agreement, as in "הסכם סודיות – מעודכן.pdf". f = filled fields.
function agreement(f) {
  const blank = (v, w = 9) => v ? `<b class="fill">${esc(v)}</b>` : `<span class="blank" style="min-width:${w}em"></span>`;
  const clientLine = s => `${blank(s?.name, 10)} &nbsp;<b>ת״ז</b> ${blank(s?.id, 7)}`;
  return `
<h1 class="doc-title">הסכם סודיות</h1>
<div class="doc-sub">שנערך ונחתם ביום ${blank(f.date, 7)}</div>
<table class="parties">
 <tr><td class="lbl">בין:</td><td><b>${COMPANY} ${HP}</b><br>(<b>"היועץ ו/או החברה"</b>)</td><td class="side">מצד אחד;</td></tr>
 <tr><td class="lbl">לבין:</td><td>${clientLine(f.s1)}${f.s2 ? `<br>${clientLine(f.s2)}` : ''}<br><b>טלפון:</b> ${blank(f.phone, 7)}<br>(<b>"הלקוח"</b>)</td><td class="side">מצד שני;</td></tr>
</table>
<div class="whereas"><b>הואיל:</b> והחברה עוסקת, בין היתר, באיתור, ייזום, ליווי ופיתוח של פרויקטים ועסקאות במקרקעין, ומחזיקה במידע בעל ערך מסחרי רב בקשר עם נכסים שונים, הזדמנויות עסקיות, וזהות בעלי זכויות;</div>
<div class="whereas"><b>והואיל:</b> והלקוח ביקש מהחברה לחשוף בפניו מידע, נתונים ומסמכים בקשר עם נכסי מקרקעין שונים ו/או פרויקטים פוטנציאליים (להלן: <b>"הנכס"</b> או <b>"הנכסים"</b>), וזאת לצורך בחינה עצמית בלבד של היתכנות התקשרות בעסקה (להלן: <b>"המטרה"</b>);</div>
<div class="whereas"><b>והואיל:</b> והחברה הסכימה לחשוף את המידע בפני הלקוח, וזאת בתנאי מפורש ומוקדם כי הלקוח יתחייב לשמור על סודיות מוחלטת של המידע, ולא לעקוף את החברה בכל דרך שהיא, בהתאם להוראות הסכם זה;</div>
<div class="therefore">אשר על כן הוסכם בין הצדדים כדלקמן:</div>
<ol class="clauses">
 <li>כל נתון, מסמך, תוכנית, ניתוח כלכלי, מפרט, סקר, זהות בעלי זכויות, אנשי קשר או יועצים, וכל פרט הקשור במישרין או בעקיפין לנכס ו/או לפעילות החברה, בכל מדיה שהיא (בכתב, בעל פה או דיגיטלית), לרבות עצם קיומם של מגעים בין הצדדים.</li>
 <li>הלקוח מתחייב לשמור על המידע הסודי בסודיות מוחלטת ובזהירות עילאית, לא לגלות או להעביר אותו לצד שלישי ללא אישור החברה מראש ובכתב, ולעשות בו שימוש אך ורק לצורך המטרה המוגדרת לעיל.</li>
 <li>הלקוח רשאי לחשוף את המידע ליועציו המקצועיים (עו"ד, רו"ח וכיו"ב) הזקוקים לו ישירות לבחינת העסקה ובאחריותו המלאה, וכן לבני משפחה/קרובים לצורך התייעצות וקבלת החלטה בקשר לעסקה בלבד.</li>
 <li>הלקוח (לרבות תאגידים קשורים, שותפים, או בני משפחה) מתחייב שלא לעקוף את החברה, במישרין או בעקיפין; לא ליצור קשר ישיר עם בעלי הזכויות או נציגיהם; ולא לבצע כל עסקה, רכישה, שכירות, אופציה או שותפות בנכס שהוצג לו או בכל נכס אחר באותה חלקה/גוש, אלא באמצעות החברה ובאישורה המפורש מראש ובכתב.</li>
 <li>בכל עת ולפי דרישת החברה, הלקוח יחזיר מיד לידיה את כל המסמכים והחומרים שנמסרו לו, ישמיד כל עותק ומדיה דיגיטלית שברשותו, ויאשר בכתב כי המחיקה בוצעה במלואה.</li>
 <li>הפרת סעיפי הסודיות ו/או אי-העקיפה מהווה הפרה יסודית. במקרה של הפרה (לרבות עקיפת החברה או יצירת קשר ישיר), ישלם הלקוח לחברה פיצוי מוסכם, סופי ומוערך מראש בסך 100,000 ₪ (מאה אלף ש"ח) מיד עם דרישתה הראשונה וללא צורך בהוכחת נזק, וזאת מבלי לגרוע מכל סעד אחר בדין, לרבות צווי מניעה.</li>
 <li>התחייבויות הלקוח לשמירת סודיות יעמדו בתוקפן למשך 3 שנים ממועד החתימה. סמכות השיפוט הבלעדית בכל עניין ומחלוקת הנובעים מהסכם זה מוקנית לבתי המשפט המוסמכים במחוז תל אביב-יפו.</li>
</ol>
<div class="note">הגוש והחלקה יימסרו לאחר או במעמד חתימת הסכם זה.</div>
<div class="prop"><b><u>פרטי הנכס המוצג:</u></b> גוש: ${blank(f.gush, 5)} &nbsp; חלקה: ${blank(f.chelka, 5)}</div>`;
}

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Heebo:wght@400;500;700;800&family=Frank+Ruhl+Libre:wght@400;700&display=swap');
:root{--navy:#0b2a4a;--blue:#1d5fa8;--sky:#eaf2fb;--line:#d6e2f0;--ink:#1b2430;--muted:#5d6b7a;--ok:#14804a}
*{box-sizing:border-box}html,body{margin:0}body{font-family:Heebo,Arial,sans-serif;color:var(--ink);background:#f3f6fa;direction:rtl}
.top{background:linear-gradient(135deg,#0f3d3e,#127475 55%,#1d8a8a);color:#fff;padding:22px 18px 28px;text-align:center}.logo{display:inline-block;background:rgba(255,255,255,.15);border-radius:10px;padding:2px 7px;margin-left:6px}.plat{text-align:center;font-size:12px;color:var(--muted);line-height:1.7;margin:6px 10px 0}
.brand{font-weight:800;font-size:22px;letter-spacing:.3px}.brand small{display:block;font-weight:400;font-size:13px;opacity:.9;margin-top:6px;line-height:1.5}
.wrap{max-width:760px;margin:-14px auto 40px;padding:0 12px}
.jump{display:block;text-align:center;background:linear-gradient(135deg,#16a34a,#15803d);color:#fff;text-decoration:none;font-weight:800;font-size:17px;padding:14px;border-radius:12px;margin-bottom:12px;box-shadow:0 4px 14px rgba(22,163,74,.35)}
.card{background:#fff;border:1px solid var(--line);border-radius:14px;box-shadow:0 4px 18px rgba(11,42,74,.07);padding:18px;margin-bottom:14px}
.card h2{margin:0 0 10px;font-size:17px;color:var(--navy)}
.doc{font-family:'Frank Ruhl Libre',Heebo,serif;font-size:15px;line-height:1.75;max-height:52vh;overflow:auto;border:1px solid var(--line);border-radius:10px;padding:16px 18px;background:#fcfdff}
.doc-title{text-align:center;font-size:22px;margin:0;text-decoration:underline}.doc-sub{text-align:center;font-weight:700;margin:4px 0 12px}
.parties{width:100%;border-collapse:collapse;margin-bottom:8px}.parties td{vertical-align:top;padding:6px 4px}.parties .lbl{width:48px;font-weight:700}.parties .side{width:80px;text-align:left;color:var(--muted)}
.whereas{margin:4px 0}.therefore{text-align:center;font-weight:700;text-decoration:underline;margin:10px 0 4px}
.clauses{padding-right:22px;margin:6px 0}.clauses li{margin:4px 0}.note{margin-top:6px}.prop{margin-top:10px}
.fill{background:#fff6cf;padding:0 4px;border-radius:3px}.blank{display:inline-block;border-bottom:1px solid #333;height:1em}
label{display:block;font-weight:600;font-size:14px;margin:12px 0 5px}
input[type=text],input[type=tel]{width:100%;font:inherit;font-size:16px;padding:11px 12px;border:1px solid #c8d5e4;border-radius:10px;background:#fff}
input:focus{outline:2px solid #9cc2ef;border-color:var(--blue)}
.row{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.photo{display:flex;align-items:center;gap:12px;border:1.5px dashed #9cb6d3;border-radius:12px;padding:12px;background:var(--sky);cursor:pointer}
.photo img{width:84px;height:56px;object-fit:cover;border-radius:6px;display:none}.photo .t{font-size:14px}.photo .t b{color:var(--navy)}
.photo input{display:none}
.pad{border:1.5px solid #9cb6d3;border-radius:12px;background:#fff;touch-action:none;width:100%;height:170px;display:block}
.padbar{display:flex;justify-content:space-between;font-size:13px;color:var(--muted);margin-top:4px}.padbar a{color:var(--blue);cursor:pointer}
.chk{display:flex;gap:10px;align-items:flex-start;font-size:14px;margin:12px 0}.chk input{width:20px;height:20px;margin-top:2px}
.btn{width:100%;border:0;border-radius:12px;padding:15px;font:inherit;font-size:18px;font-weight:700;color:#fff;background:linear-gradient(135deg,var(--blue),var(--navy));cursor:pointer}
.btn[disabled]{opacity:.6}.err{color:#b42318;font-size:14px;min-height:18px;margin-top:8px}
.link{background:none;border:0;color:var(--blue);font:inherit;font-size:14px;cursor:pointer;padding:0;margin-top:6px}
.sec2{display:none;border-top:1px solid var(--line);margin-top:14px;padding-top:4px}
.done{text-align:center;padding:30px 16px}.done .ic{font-size:54px}.done h2{font-size:22px;color:var(--ok)}
.foot{text-align:center;font-size:12px;color:var(--muted);margin-top:8px}.lock{color:var(--ok)}`;

const page = (title, body) => `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body>
<div class="top"><div class="brand"><span class="logo">✍️</span> מערכת חתימה דיגיטלית<small>פלטפורמה דיגיטלית חכמה לניהול ושליחת מסמכים לחתימה מרחוק</small></div></div><div class="wrap">${body}
<div class="plat">כולל ממשק לבניית טפסים דיגיטליים בקלות ובמהירות · התאמה מלאה לכל סוגי המסמכים והטפסים המקוונים<br>🔒 חיבור מאובטח · תיעוד מלא של כל חתימה</div></div></body></html>`;

export async function createSign(st, o) {
  const token = rnd(22), k = rnd(20);
  const rec = { token, k, phone: String(o.phone || '').replace(/\D/g, ''), name: (o.name || '').trim(), gush: o.gush || '', chelka: o.chelka || '', repId: o.repId || '', repName: o.repName || '', chat: o.chat || '', target: o.target || null, mode: o.mode || 'bambi', blank: !!o.blank, sentTo: o.blank ? String(o.phone || '').replace(/\D/g, '') : '', at: Date.now(), status: 'sent', version: VERSION };
  await st.put('sg:' + token, rec); await st.put('sg:phone:' + rec.phone, token);
  return rec;
}

export function signPageHtml(rec, origin) {
  if (!rec) return page('הקישור לא נמצא', `<div class="card done"><div class="ic">🔍</div><h2 style="color:#b42318">הקישור לא תקין</h2><p>ייתכן שהוא הועתק חלקית. אפשר לפנות למתאם/ת הפגישה לקבלת קישור חדש.</p></div>`);
  if (rec.status === 'signed') return page('ההסכם נחתם', `<div class="card done"><div class="ic">✅</div><h2>ההסכם נחתם בהצלחה</h2><p>נחתם ב־${esc(ilTime(rec.signedAt))}.</p><p><a href="/s/${rec.token}/doc?k=${rec.k}">לצפייה בעותק החתום</a></p></div>`);
  if (Date.now() - rec.at > 3600e3) return page('פג תוקף', `<div class="card done"><div class="ic">⌛</div><h2 style="color:#b42318">תוקף הקישור פג</h2><p>מטעמי אבטחה הקישור לחתימה בתוקף לשעה בלבד.<br>אפשר לבקש קישור חדש מהשולח/ת.</p></div>`);
  const today = ilDate(Date.now());
  return page('מערכת חתימה דיגיטלית – מסמך לחתימה', `
<a class="jump" href="#f" onclick="document.getElementById('f').scrollIntoView({behavior:'smooth'});return false">✍️ לתחתית המסמך ולחתימה – לחצו כאן ⬇</a>
<div class="card"><h2>מסמך לחתימה: הסכם סודיות</h2><div style="font-size:14px;color:var(--muted);margin-bottom:10px">נשלח אליך מאת: <b>${COMPANY}</b><br>יש לקרוא את ההסכם, למלא פרטים, לצרף צילום תעודה מזהה ולחתום באצבע. לוקח פחות מ־2 דקות.</div>
<div class="doc" id="doc">${agreement({ date: today, phone: fmtPhone(rec.phone), gush: rec.gush, chelka: rec.chelka, s1: { name: rec.name } })}</div></div>
<form class="card" id="f" autocomplete="on" onsubmit="return false">
 <h2>פרטי החותם/ת</h2>
 <div class="row"><div><label>שם מלא</label><input type="text" id="n1" value="${esc(rec.name)}" required></div><div><label>${rec.blank ? 'מספר ת״ז / דרכון' : 'מספר ת״ז'}</label><input type="${rec.blank ? 'text' : 'tel'}" id="i1" ${rec.blank ? 'maxlength="12"' : 'inputmode="numeric" maxlength="9"'} required></div></div>
 <label>טלפון</label>${rec.blank ? '<input type="tel" id="ph1" inputmode="tel" placeholder="מספר טלפון (כולל קידומת מדינה אם בחו״ל)" required>' : `<input type="tel" value="${esc(fmtPhone(rec.phone))}" disabled>`}
 <label>צילום תעודה מזהה (ת״ז / דרכון / רישיון נהיגה) – חובה</label>
 <label class="photo" for="p1"><img id="pv1" alt=""><div class="t"><b>📷 צילום / בחירת תמונה</b><br>יש לוודא שהפרטים והתמונה ברורים</div><input type="file" id="p1" accept="image/*"></label>
 <label>חתימה</label><canvas class="pad" id="c1"></canvas><div class="padbar"><span>חתמו באצבע בתוך המסגרת</span><a onclick="clr(1)">ניקוי</a></div>
 <button type="button" class="link" id="add2" onclick="sec2()">+ הוספת חותם/ת נוסף/ת (בן/בת זוג)</button>
 <div class="sec2" id="s2"><h2 style="margin-top:12px">חותם/ת נוסף/ת</h2>
  <div class="row"><div><label>שם מלא</label><input type="text" id="n2"></div><div><label>מספר ת״ז</label><input type="tel" id="i2" inputmode="numeric" maxlength="9"></div></div>
  <label>צילום תעודה מזהה – חובה</label><label class="photo" for="p2"><img id="pv2" alt=""><div class="t"><b>📷 צילום / בחירת תמונה</b></div><input type="file" id="p2" accept="image/*"></label>
  <label>חתימה</label><canvas class="pad" id="c2"></canvas><div class="padbar"><span>חתימה באצבע</span><a onclick="clr(2)">ניקוי</a></div>
  <button type="button" class="link" onclick="sec2(0)">הסרת החותם הנוסף</button></div>
 <label class="chk"><input type="checkbox" id="ok"><span>קראתי את ההסכם, אני מסכים/ה לתנאיו ומאשר/ת שהחתימה הדיגיטלית שלי מחייבת כמו חתימה בכתב יד.</span></label>
 <button class="btn" id="go" onclick="send()">חתימה ושליחה</button><div class="err" id="err"></div>
 <div class="foot"><span class="lock">🔒</span> החתימה נשמרת עם תיעוד מלא (מועד, טלפון ומזהה מסמך) ונשלחת ישירות לשולח/ת המסמך</div>
</form>
<script>
const $=id=>document.getElementById(id),pads={},img={};let two=false;
function pad(n){const c=$('c'+n),r=c.getBoundingClientRect(),d=window.devicePixelRatio||1;c.width=r.width*d;c.height=r.height*d;const x=c.getContext('2d');x.scale(d,d);x.lineWidth=2.4;x.lineCap='round';x.lineJoin='round';x.strokeStyle='#0b2a4a';
 const p={c,x,ink:0,down:false};const pt=e=>{const b=c.getBoundingClientRect();return[e.clientX-b.left,e.clientY-b.top]};
 c.addEventListener('pointerdown',e=>{p.down=true;c.setPointerCapture(e.pointerId);const[a,b]=pt(e);x.beginPath();x.moveTo(a,b)});
 c.addEventListener('pointermove',e=>{if(!p.down)return;const[a,b]=pt(e);x.lineTo(a,b);x.stroke();p.ink++});
 ['pointerup','pointercancel'].forEach(t=>c.addEventListener(t,()=>p.down=false));pads[n]=p}
function clr(n){const p=pads[n];p.x.clearRect(0,0,p.c.width,p.c.height);p.ink=0}
function sec2(on=1){two=!!on;$('s2').style.display=two?'block':'none';$('add2').style.display=two?'none':'block';if(two&&!pads[2])pad(2)}
function photo(n){$('p'+n).addEventListener('change',e=>{const f=e.target.files[0];if(!f)return;const im=new Image();im.onload=()=>{const m=1600,s=Math.min(1,m/Math.max(im.width,im.height)),cv=document.createElement('canvas');cv.width=im.width*s;cv.height=im.height*s;cv.getContext('2d').drawImage(im,0,0,cv.width,cv.height);img[n]=cv.toDataURL('image/jpeg',.78);$('pv'+n).src=img[n];$('pv'+n).style.display='block'};im.src=URL.createObjectURL(f)})}
const validId=id=>{id=String(id||'').replace(/\\D/g,'');if(id.length<5||id.length>9)return false;id=id.padStart(9,'0');let s=0;for(let i=0;i<9;i++){let d=+id[i]*((i%2)+1);s+=d>9?d-9:d}return s%10===0};
const BLANK=${rec.blank ? 1 : 0};const okId=id=>BLANK?/^[A-Za-z0-9]{5,12}$/.test(id):validId(id);
function signer(n){const name=$('n'+n).value.trim(),id=BLANK?$('i'+n).value.replace(/[^A-Za-z0-9]/g,''):$('i'+n).value.replace(/\\D/g,'');
 if(name.split(/\\s+/).length<2)throw 'נא למלא שם מלא (שם פרטי ומשפחה)'+(n>1?' לחותם הנוסף':'');
 if(!okId(id))throw 'מספר '+(BLANK?'ת״ז / דרכון':'ת״ז')+' לא תקין'+(n>1?' (חותם נוסף)':'');
 if(!img[n])throw 'חובה לצרף צילום תעודה מזהה'+(n>1?' לחותם הנוסף':'');
 if(pads[n].ink<8)throw 'נא לחתום בתוך המסגרת'+(n>1?' (חותם נוסף)':'');
 return{name,id,photo:img[n],sig:pads[n].c.toDataURL('image/png')}}
async function send(){const er=$('err');er.textContent='';let body;
 try{body={s1:signer(1),s2:two?signer(2):null};if(BLANK){const p=$('ph1').value.replace(/\\D/g,'');if(p.length<9)throw 'נא למלא מספר טלפון';body.phone=p}if(!$('ok').checked)throw 'יש לאשר שקראת את ההסכם'}catch(m){er.textContent=m;return}
 const b=$('go');b.disabled=true;b.textContent='שולח…';
 try{const r=await fetch('/api/sign/${rec.token}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const j=await r.json();
  if(!r.ok||!j.ok)throw j.error||'שגיאה';location.reload()}catch(m){er.textContent='לא הצלחנו לשלוח: '+m+'. נסו שוב.';b.disabled=false;b.textContent='חתימה ושליחה'}}
pad(1);photo(1);photo(2);
</script>`);
}

export async function submitSign(st, token, b, meta) {
  const rec = await st.get('sg:' + token);
  if (!rec) return { ok: false, error: 'קישור לא תקין' };
  if (rec.status === 'signed') return { ok: true, already: true };
  if (Date.now() - rec.at > 3600e3 + 15 * 60e3) return { ok: false, error: 'תוקף הקישור פג (שעה). יש לבקש קישור חדש' };
  const S = [b?.s1, b?.s2].filter(Boolean);
  for (const s of S) {
    if (!s.name || String(s.name).trim().split(/\s+/).length < 2) return { ok: false, error: 'שם מלא חסר' };
    if (rec.blank ? !/^[A-Za-z0-9]{5,12}$/.test(String(s.id || '').replace(/[^A-Za-z0-9]/g, '')) : !validId(s.id)) return { ok: false, error: rec.blank ? 'מספר ת״ז / דרכון לא תקין' : 'ת״ז לא תקינה' };
  }
  if (rec.blank) { const p = String(b?.phone || '').replace(/\D/g, ''); if (p.length < 9 || p.length > 15) return { ok: false, error: 'טלפון חסר' }; rec.phone = p; }
  for (const s of S) {
    if (!/^data:image\/jpeg;base64,/.test(s.photo || '') || s.photo.length > 1.8e6) return { ok: false, error: 'צילום תעודה חסר או גדול מדי' };
    if (!/^data:image\/png;base64,/.test(s.sig || '') || s.sig.length > 4e5) return { ok: false, error: 'חתימה חסרה' };
  }
  if (!S.length) return { ok: false, error: 'חסרים פרטים' };
  const signedAt = Date.now(), signers = [];
  for (const [i, s] of S.entries()) {
    const bytes = Uint8Array.from(atob(s.photo.split(',')[1]), c => c.charCodeAt(0));
    await st.put(`sgimg:${token}:${i + 1}`, s.photo);
    signers.push({ name: String(s.name).trim().slice(0, 60), id: rec.blank && /[A-Za-z]|^\d{10,}$/.test(String(s.id)) ? String(s.id).replace(/[^A-Za-z0-9]/g, '').toUpperCase() : String(s.id).replace(/\D/g, '').padStart(9, '0'), sig: s.sig, photoHash: await sha(bytes) });
  }
  const seal = await sha(JSON.stringify({ v: rec.version, token, phone: rec.phone, gush: rec.gush, chelka: rec.chelka, signedAt, signers: signers.map(s => [s.name, s.id, s.photoHash, s.sig.length]) }));
  Object.assign(rec, { status: 'signed', signedAt, signers, seal, ip: meta.ip || '', ua: String(meta.ua || '').slice(0, 160), country: meta.country || '' });
  await st.put('sg:' + token, rec);
  return { ok: true, rec };
}

// The signed agreement – printable A4 (the robot prints it to PDF for Bambi; the client gets the same link).
export function signedDocHtml(rec) {
  const s1 = rec.signers?.[0], s2 = rec.signers?.[1], d = ilDate(rec.signedAt);
  const sigLine = (s, label) => `<tr><td>${s ? `<b>${esc(s.name)}</b> &nbsp;<b>ת״ז</b> ${esc(s.id)}` : label}</td><td class="sgc"><b>חתימה:</b> ${s ? `<img src="${s.sig}" alt="חתימה">` : '<span class="blank" style="min-width:9em"></span>'}</td></tr>`;
  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>הסכם סודיות חתום – ${esc(s1?.name || '')}</title><style>${CSS}
body{background:#fff}.sheet{max-width:800px;margin:0 auto;padding:28px 34px}.doc{max-height:none;overflow:visible;border:0;padding:0;background:#fff}
.sigs{width:100%;border-collapse:collapse;margin-top:18px;font-family:'Frank Ruhl Libre',serif;font-size:15px}.sigs td{padding:8px 4px;vertical-align:bottom}.sgc{width:48%}.sgc img{height:56px;vertical-align:bottom}
.audit{margin-top:22px;border:1px solid var(--line);border-radius:10px;padding:12px 14px;font-size:12px;color:#334;background:#f7faff;line-height:1.6}.audit b{color:var(--navy)}
.hdr{display:flex;justify-content:space-between;align-items:center;border-bottom:3px solid var(--navy);padding-bottom:8px;margin-bottom:16px}.hdr .b{font-weight:800;color:var(--navy);font-size:18px}.hdr .s{font-size:12px;color:var(--muted)}
.ann{page-break-before:always;padding-top:10px}.ann img{max-width:100%;max-height:420px;border:1px solid var(--line);border-radius:8px;margin:8px 0 18px}
@media print{.sheet{padding:0}.doc{font-size:12.6px;line-height:1.5}.doc-title{font-size:19px}.parties td{padding:3px 4px}.sigs{font-size:13px;margin-top:10px}.sigs td{padding:4px}.sgc img{height:46px}.audit{margin-top:10px;font-size:10.5px;padding:8px 10px}.hdr{margin-bottom:10px}}
.fill{background:none;border-bottom:1px solid #333;border-radius:0}</style></head><body><div class="sheet">
<div class="hdr"><div class="b">${COMPANY}</div><div class="s">ח.פ ${HP} · מסמך ${esc(rec.token.slice(0, 10).toUpperCase())}</div></div>
<div class="doc">${agreement({ date: d, phone: fmtPhone(rec.phone), gush: rec.gush, chelka: rec.chelka, s1, s2 })}</div>
<table class="sigs"><tr><td><b>${COMPANY} ח.פ ${HP}</b></td><td class="sgc"><b>חתימה:</b> <span class="blank" style="min-width:9em"></span></td></tr>${sigLine(s1, '')}${s2 ? sigLine(s2, '') : sigLine(null, '<span class="blank" style="min-width:9em"></span> <b>ת״ז</b> <span class="blank" style="min-width:6em"></span>')}</table>
<div class="audit"><b>אישור חתימה דיגיטלית</b><br>
נחתם ב־${esc(ilTime(rec.signedAt))} (שעון ישראל) באמצעות קישור אישי שנשלח בווטסאפ למספר ${esc(fmtPhone(rec.sentTo || rec.phone))}${rec.sentTo && rec.sentTo !== rec.phone ? ` · טלפון שמילא/ה החותם/ת: ${esc(fmtPhone(rec.phone))}` : ''}.<br>
${(rec.signers || []).map((s, i) => `חותם/ת ${i + 1}: ${esc(s.name)}, ת״ז ${esc(s.id)} – צורף צילום תעודה מזהה (SHA-256: ${esc(s.photoHash.slice(0, 16))}…)`).join('<br>')}<br>
כתובת IP: ${esc(rec.ip || '—')}${rec.country ? ' (' + esc(rec.country) + ')' : ''} · מכשיר: ${esc((rec.ua || '').slice(0, 90))}<br>
חותמת מסמך (SHA-256): <span style="font-family:monospace">${esc(rec.seal)}</span> · גרסת הסכם: ${esc(rec.version)}</div>
<div class="ann"><div class="hdr"><div class="b">נספח – צילום תעודה מזהה</div><div class="s">${esc(s1?.name || '')}${s2 ? ' · ' + esc(s2.name) : ''}</div></div>
${(rec.signers || []).map((s, i) => `<div><b>${esc(s.name)}</b> · ת״ז ${esc(s.id)}<br><img src="/s/${rec.token}/id${i + 1}.jpg?k=${rec.k}" alt="תעודה מזהה"></div>`).join('')}</div>
</div></body></html>`;
}

// A client writes that the signing link doesn't open / expired -> tell him the project manager will send a new one; tell the sender.
export async function linkTrouble(st, chat, text) {
  if (!/(קישור|לינק|הלינק|הקישור|דף|אתר)/.test(text) || !/(לא נפתח|לא עובד|לא נטען|לא מצליח|לא מצליחה|פג|תקוע|שגיאה|לא נכנס|לא עולה|שוב|חדש|מחדש|עוד פעם)/.test(text)) return null;
  const d = chat.replace(/@c\.us$/, ''), tok = (await st.get('sg:phone:' + (d.startsWith('972') ? '0' + d.slice(3) : d))) || (await st.get('sg:phone:' + d)); if (!tok) return null; // abroad numbers too (22.12)
  const rec = await st.get('sg:' + tok); if (!rec || rec.status === 'signed' || Date.now() - rec.at > 7 * 864e5) return null;
  return rec;
}
