/* Zest CRM front end. Talks to api.php; all permissions are enforced on the server. */
(() => {
'use strict';
const CSRF = document.querySelector('meta[name=csrf]').content;
const $ = s => document.querySelector(s);
const view = () => $('#view');
// Colour each dashboard box by what its figure means (money in = green, owed / missed = red, business = gold, counts = indigo, costs = amber)
const KPI_TONES = [['info', /gst/i], ['bad', /miss|outstanding|owe|due|balance to collect|payable|late|pending/i], ['good', /received|collected|paid so far|won|profit|bonus|present|saved/i],
  ['warn', /vendor|more than|expense|loss|advance|spent|leave|open enquir|paid this|paid leave/i], ['gold', /business|billed|captured|total|share|salary|this month|today/i], ['info', /.*/]];
function toneKpis(root) { root.querySelectorAll('.kpi:not([data-tone])').forEach(k => { const t = (k.querySelector('span') || k).textContent; const m = KPI_TONES.find(([, r]) => r.test(t)); k.dataset.tone = m[0]; if (!k.classList.contains('hl')) k.classList.add('t-' + m[0]); }); }
new MutationObserver(() => { const v = view(); if (v) toneKpis(v); }).observe(document.documentElement, { childList: true, subtree: true });
const B = { me: null };           // boot data
const C = {};                      // per-view cache
let draft = null;                  // daily report draft
let newClient = null;              // new client draft

// ---------- utils ----------
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function inr(n) {
  if (n === null || n === undefined || n === '' || isNaN(n)) return '—';
  n = Number(n); const neg = n < 0; n = Math.abs(n);
  const r = Math.round(n * 100) / 100; let [i, f] = r.toFixed(2).split('.');
  let t = i.slice(-3), h = i.slice(0, -3);
  while (h.length > 2) { t = h.slice(-2) + ',' + t; h = h.slice(0, -2); }
  if (h) t = h + ',' + t;
  return (neg ? '−' : '') + '₹' + t + (f !== '00' ? '.' + f : '');
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fd = d => { if (!d) return '—'; const [y, m, dd] = String(d).slice(0, 10).split('-'); return `${dd} ${MON[+m - 1]} ${y.slice(2)}`; };
const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const longDate = d => { const x = new Date(d + 'T00:00:00Z'); return `${DOW[x.getUTCDay()]}, ${fd(d)}`; };
const num = v => v === null || v === undefined || v === '' ? '' : String(+v);
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : '';
const isAdmin = () => B.me && B.me.role === 'admin';
const pill = s => `<span class="pill p-${esc(s)}">${s === 'won' ? 'won · ongoing' : esc(s)}</span>`;
const userName = id => (B.users.find(u => +u.id === +id) || {}).name || '—';

function toast(m, err) { const t = $('#toast'); t.textContent = m; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false; clearTimeout(t._t); t._t = setTimeout(() => t.hidden = true, err ? 4500 : 2200); }

async function api(a, data = {}) {
  if (C.grantPage && data && typeof data === 'object' && !Array.isArray(data) && !data._g) data = { ...data, _g: C.grantPage };   // a page admin switched on for this person
  const r = await fetch('api.php?a=' + a, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF': CSRF }, body: JSON.stringify(data), credentials: 'same-origin' });
  if (r.status === 401) { location.href = 'login.php'; throw new Error('signed out'); }
  let j; try { j = await r.json(); } catch { throw new Error('Server error. Please try again.'); }
  if (!r.ok || j.error) throw new Error(j.error || 'Request failed');
  if (j.dup_exp && !data.dup_ok) {   // possible duplicate expense on this order: ask first, save only if it is a separate purchase
    if (!confirm('POSSIBLE DUPLICATE — this order already has the same amount:\n\n' + j.dup_exp.map(dupLine).join('\n') + '\n\nPress OK only if this is a separate purchase. Press Cancel to stop.')) throw new Error('Not saved — possible duplicate');
    return api(a, { ...data, dup_ok: 1 });
  }
  return j;
}
const dupLine = x => `• ${inr2(x.amount)} already entered${x.by ? ' by ' + x.by : ''} on ${fd(x.date)} — ${x.what || ''} (${x.where})`;
const dupTag = list => list && list.length ? `<div class="dupx" style="margin-top:8px;padding:8px 10px;border:1px solid #e5484d;background:#fff1f1;border-radius:8px;color:#b4232a"><span class="pill" style="background:#e5484d;color:#fff">Possible duplicate</span> <span class="sub" style="color:#b4232a">Same order, same amount — check before approving:</span>${list.map(x => `<div style="font-size:13px;margin-top:3px">${esc(dupLine(x))}</div>`).join('')}</div>` : '';
// Photos are made smaller in the browser before sending (quick uploads on mobile data). PDFs and Office files are compressed on the server.
const mb = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
async function shrinkPhoto(file, entity) {
  const base = B.file_cfg || { max: 2000, q: 80 }, design = ['final', 'wd', 'appr'].includes(entity);
  const cfg = design ? { max: Math.round(base.max * 1.5), q: Math.min(90, base.q + 5) } : base;
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 400 * 1024 || !window.createImageBitmap) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, cfg.max / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d');
    let alpha = false;
    if (file.type !== 'image/jpeg') {   // keep transparency (logos): check a small copy for see-through pixels
      const t = document.createElement('canvas'); t.width = Math.max(1, Math.round(w / 16)); t.height = Math.max(1, Math.round(h / 16)); const tg = t.getContext('2d'); tg.drawImage(bmp, 0, 0, t.width, t.height);
      const px = tg.getImageData(0, 0, t.width, t.height).data; for (let i = 3; i < px.length; i += 4) if (px[i] < 247) { alpha = true; break; }
    }
    if (!alpha) { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }
    g.drawImage(bmp, 0, 0, w, h); bmp.close && bmp.close();
    const type = alpha ? 'image/png' : 'image/jpeg';
    const blob = await new Promise(r => cv.toBlob(r, type, cfg.q / 100));
    if (!blob || blob.size >= file.size * 0.9) return file;
    const name = alpha ? file.name : file.name.replace(/\.(png|webp|jpe?g)$/i, '') + '.jpg';
    return new File([blob], name, { type, lastModified: file.lastModified });
  } catch { return file; }
}
async function upload(entity, id, file) {
  const lim = (B.file_cfg?.limit_mb || 60) * 1048576, orig = file.size;
  file = await shrinkPhoto(file, entity);
  if (file.size > lim) throw new Error(`${file.name}: too large (${mb(file.size)}). Maximum is ${mb(lim)}.`);
  const fdta = new FormData(); fdta.append('entity', entity); fdta.append('entity_id', id); fdta.append('orig_size', orig); fdta.append('file', file);
  const r = await fetch('api.php?a=upload' + (C.grantPage ? '&_g=' + C.grantPage : ''), { method: 'POST', headers: { 'X-CSRF': CSRF }, body: fdta, credentials: 'same-origin' });
  const j = await r.json().catch(() => ({ error: 'Upload failed' }));
  if (!r.ok || j.error) throw new Error(`${file.name}: ${j.error || 'upload failed'}`);
  return j;
}
async function uploadAll(entity, id, files) {   // returns a short note on how much was saved
  let o = 0, n = 0; for (const f of files) { const j = await upload(entity, id, f); o += +j.orig_size || f.size; n += +j.size || f.size; }
  return o && n < o * 0.8 ? ` · ${mb(o)} → ${mb(n)}, compressed automatically` : '';
}
async function act(fn, okMsg) { try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(e.message, true); throw e; } }

// ---------- WhatsApp: notify a teammate / client, share files ----------
const phoneOf = uid => (B.users.find(u => +u.id === +uid) || {}).phone || '';
const firstName = uid => ((B.users.find(u => +u.id === +uid) || {}).name || '').split(' ')[0];
const adminPhone = () => (B.users.find(u => u.role === 'admin' && +u.active && u.phone && +u.id !== +B.me.id) || B.users.find(u => u.role === 'admin' && u.phone) || {}).phone || '';
function waUrl(phone, text) { let d = String(phone || '').replace(/\D/g, ''); if (d.length === 10) d = '91' + d; if (d.length > 12 && d.startsWith('0')) d = d.replace(/^0+/, ''); return 'https://wa.me/' + (d.length >= 11 ? d : '') + '?text=' + encodeURIComponent(text); }
// company profile → new client: WhatsApp (phone app / WhatsApp Web on computer) and email (phone's mail app / Outlook)
const IS_PHONE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const profileUrl = () => location.origin + location.pathname.replace(/[^/]*$/, '') + 'profile.php';
function profileText(t, c) {
  const me = B.me || {}, U = B.users.find(u => +u.id === +me.id) || {};
  const first = String(c.person || '').trim().replace(/^(mr|mrs|ms|miss|dr|shri|smt)\.?\s+/i, '').split(/\s+/)[0] || '';
  const ex = c.expo ? (B.expos || []).find(e => e.name.trim().toLowerCase() === String(c.expo).trim().toLowerCase()) : null;
  const place = ex ? expoPlace(ex) : (c.expo_place || '');
  if (!first) t = t.replace(/\{name\}\s+(Sir|Madam|Ma'am|Ji)\b/g, '$1');
  if (!place) t = t.replace(/,? at \{place\}/g, '');
  if (!c.expo) t = t.replace(/ \| \{expo\}/g, '').replace(/ for \{expo\}/g, '');
  const v = { name: first || 'Sir / Madam', company: c.company || '', expo: c.expo || 'upcoming exhibition', place, link: profileUrl(), me: me.name || '', my_phone: me.phone || U.phone || '', my_designation: me.designation || U.designation || 'Team' };
  return t.replace(/\{(name|company|expo|place|link|me|my_phone|my_designation)\}/g, (m, k) => v[k]).replace(/\n{3,}/g, '\n\n').trim();
}
let PROF_BLOB = null;
const profFile = async () => { if (!PROF_BLOB) { const r = await fetch('profile.php', { credentials: 'same-origin' }); if (!r.ok) throw new Error('Could not load the profile PDF.'); PROF_BLOB = await r.blob(); } return new File([PROF_BLOB], profName(), { type: 'application/pdf' }); };
const profName = () => (B.profile?.file?.orig_name || 'Zest-Exhibitions-Profile.pdf').replace(/[^\w .()-]/g, '').replace(/\.pdf$/i, '') + '.pdf';
const waDigits = p => { let d = String(p || '').replace(/\D/g, ''); if (d.length === 10) d = '91' + d; return d.replace(/^0+/, ''); };
function profCompose(how, src, c) {
  const box = document.querySelector(`[data-profbox="${src}"]`); if (!box) return;
  if (!B.profile?.file) { toast(isAdmin() ? 'Upload the company profile first: Holidays & lists → Company profile' : 'Admin has not uploaded the company profile yet.', true); return; }
  if (box.dataset.open === how && !box.hidden) { box.hidden = true; box.dataset.open = ''; return; }
  const M = B.profile.msgs, pdf = `<span class="chip">📎 <span>${esc(profName())}</span><span class="sub">· ${mb(B.profile.file.size)} · attached</span></span>`;
  box.dataset.open = how; box.hidden = false;
  if (how === 'wa') {
    const gw = B.profile.wa_gateway, canShare = IS_PHONE && navigator.canShare && navigator.canShare({ files: [new File([''], 'x.pdf', { type: 'application/pdf' })] });
    box.innerHTML = `<div class="grid g3"><label class="f">Client's WhatsApp number<input data-pb="phone" type="tel" value="${esc(c.phone || '')}"></label></div>
     <label class="f" style="margin-top:8px">Message <span class="sub" style="font-weight:400">— change anything for this client</span><textarea data-pb="text" rows="9">${esc(profileText(M.wa, c))}</textarea></label>
     <div class="row" style="margin-top:8px;align-items:center">${pdf}</div>
     <div class="row" style="margin-top:10px;flex-wrap:wrap">${gw ? '<button type="button" class="btn wa" data-pbgo="gw">Send now — PDF + message</button>' : ''}
      ${canShare ? `<button type="button" class="btn ${gw ? 'ghost' : 'wa'}" data-pbgo="chat">① Send the message</button><button type="button" class="btn ${gw ? 'ghost' : 'wa'}" data-pbgo="share">② Send the PDF</button>`
        : `<button type="button" class="btn ${gw ? 'ghost' : 'wa'}" data-pbgo="web">${IS_PHONE ? 'Open WhatsApp' : 'Open WhatsApp Web'} + get the PDF</button>`}<button type="button" class="btn link" data-pbgo="close">Close</button></div>
     <div class="sub" data-pb="hint" style="margin-top:6px">${gw ? 'Send now goes straight from the company WhatsApp number — nothing else to do.' + (canShare || !IS_PHONE ? ' Or use your own WhatsApp:' : '') + ' ' : ''}${canShare ? '① opens the client’s chat with the message — send it, come back here, then tap ② and pick the same chat (it will be at the top).' : IS_PHONE ? 'Opens the chat with the message and saves the PDF — attach it with 📎.' : 'Opens the client’s chat in WhatsApp Web with the message, and downloads the PDF — drag it into the chat (or 📎 → Document).'}</div>`;
  } else {
    const P = B.profile, share = IS_PHONE && navigator.canShare && navigator.canShare({ files: [new File([''], 'x.pdf', { type: 'application/pdf' })] });
    box.innerHTML = `<div class="grid g3"><label class="f">To<input data-pb="to" type="email" value="${esc(c.email || '')}" placeholder="client@company.com"></label><label class="f" style="grid-column:span 2">Subject<input data-pb="subject" value="${esc(profileText(P.msgs.subj, c))}"></label></div>
     <label class="f" style="margin-top:8px">Message <span class="sub" style="font-weight:400">— change anything for this client</span><textarea data-pb="body" rows="11">${esc(profileText(P.msgs.body, c))}</textarea></label>
     <div class="grid g3" style="margin-top:8px"><label class="f" style="grid-column:span 2">Cc <span class="sub" style="font-weight:400">— add more if needed</span><input data-pb="cc" placeholder="optional, e.g. client.colleague@company.com"></label></div>
     <div class="row" style="margin-top:8px;align-items:center">${pdf}<span class="sub">From: <b>${esc(B.me.email)}</b>${(P.auto_cc || []).length ? ` · Always Cc: <b>${P.auto_cc.map(esc).join(', ')}</b>` : ''}</span></div>
     ${P.mail_server && !P.mail_ready ? `<div class="grid g3" style="margin-top:8px"><label class="f">Your email password <span class="sub" style="font-weight:400">— one time only, for ${esc(B.me.email)}</span><input data-pb="pass" type="password" autocomplete="current-password"></label></div>` : ''}
     <div class="row" style="margin-top:10px;flex-wrap:wrap">${P.mail_server ? '<button type="button" class="btn" data-pbgo="mail">Send email with PDF</button>' : ''}${share ? `<button type="button" class="btn ${P.mail_server ? 'ghost' : ''}" data-pbgo="mailshare">Open in Outlook with PDF</button>` : ''}<button type="button" class="btn link" data-pbgo="mailapp">Open in my email app (no PDF)</button><button type="button" class="btn link" data-pbgo="close">Close</button></div>
     <div class="sub" style="margin-top:6px">${P.mail_server ? `Goes from your own mailbox with the PDF attached, and is saved in your Sent folder — client replies come straight to you.${!P.mail_ready ? ' Your password is saved securely after the first email goes through.' : ''}` : (isAdmin() ? 'To send straight from the CRM, set up email sending once in Holidays & lists → Email sending.' : 'Sending straight from the CRM is not switched on yet — ask admin.')}${share ? ' “Open in Outlook” attaches the PDF and message in your phone’s mail app — paste the client’s email (it is copied for you).' : ''}</div>`;
  }
  box.querySelector('textarea').focus({ preventScroll: true });
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
async function profGo(btn) {
  const box = btn.closest('[data-profbox]'), g = k => box.querySelector(`[data-pb="${k}"]`), go = btn.dataset.pbgo;
  if (go === 'close') { box.hidden = true; box.dataset.open = ''; return; }
  if (['gw', 'chat', 'web'].includes(go) && waDigits(g('phone').value).length < 11) return toast('Enter the client’s WhatsApp number.', true);
  const text = go.startsWith('mail') ? '' : g('text').value;
  try {
    if (go === 'gw') { btn.disabled = true; btn.textContent = 'Sending…'; await act(() => api('profile_wa', { phone: g('phone').value, text }), 'Profile sent on WhatsApp ✅').finally(() => { btn.disabled = false; btn.textContent = 'Send now — PDF + message'; }); return; }
    if (go === 'chat') { location.href = `https://wa.me/${waDigits(g('phone').value)}?text=${encodeURIComponent(text)}`; return; }
    if (go === 'share') { const f = await profFile(); await navigator.share({ files: [f] }).catch(() => {}); return; }
    if (go === 'web') {
      const f = await profFile(); const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
      const u = IS_PHONE ? `https://wa.me/${waDigits(g('phone').value)}?text=${encodeURIComponent(text)}` : `https://web.whatsapp.com/send?phone=${waDigits(g('phone').value)}&text=${encodeURIComponent(text)}`;
      if (IS_PHONE) location.href = u; else window.open(u, 'zestwa'); return;
    }
    const to = g('to').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.split(/[,;\s]+/)[0] || '')) return toast('Enter the client’s email.', true);
    if (go === 'mailshare') { try { await navigator.clipboard.writeText(to); } catch (x) {} const f = await profFile(); await navigator.share({ files: [f], title: g('subject').value, text: g('body').value }).catch(() => {}); return; }
    if (go === 'mailapp') { location.href = `mailto:${to.replace(/\s/g, '')}?subject=${encodeURIComponent(g('subject').value)}&body=${encodeURIComponent(g('body').value)}`; return; }
    btn.disabled = true; btn.textContent = 'Sending…';
    if (g('pass') && !g('pass').value) { btn.disabled = false; btn.textContent = 'Send email with PDF'; g('pass').focus(); return toast('Enter your email password (one time only).', true); }
    const r = await act(() => api('profile_email', { to, cc: g('cc') ? g('cc').value : '', subject: g('subject').value, body: g('body').value, pass: g('pass') ? g('pass').value : '' })).catch(() => null);
    btn.disabled = false; btn.textContent = 'Send email with PDF';
    if (r) { toast(`Profile emailed to ${to} from ${r.from} ✅${r.sent_copy ? '' : ' (copy not saved in Sent)'}`); if (g('pass')) B.profile.mail_ready = true; box.hidden = true; box.dataset.open = ''; }
  } catch (e) { toast(e.message, true); }
}
const profileBtns = src => !B.records ? '' : `<div class="row profbar" style="align-items:center;gap:8px;flex-wrap:wrap"><span class="sub"><b>Company profile</b></span><button type="button" class="btn wa sm" data-profsend="wa:${src}">💬 Send on WhatsApp</button><button type="button" class="btn ghost sm" data-profsend="mail:${src}">✉ Send by email</button>${B.profile?.file ? `<a class="btn link" href="profile.php" target="_blank" rel="noopener">View PDF</a>` : ''}</div><div class="inset profbox" data-profbox="${src}" hidden style="margin-top:8px"></div>`;
document.addEventListener('click', e => {
  const go = e.target.closest('[data-pbgo]'); if (go) { e.preventDefault(); e.stopPropagation(); profGo(go); return; }
  const b = e.target.closest('[data-profsend]'); if (!b) return; e.preventDefault(); e.stopPropagation();
  const [how, src] = b.dataset.profsend.split(':');
  const c = src === 'new' ? { company: newClient?.company, person: newClient?.person, phone: newClient?.phone, email: newClient?.email, expo: newClient?.expo?.expo, expo_place: newClient?.expo?.location }
    : { company: C.client?.company, person: C.client?.person, phone: C.client?.phone, email: C.client?.email, expo: (C.client?.orders || [])[0]?.expo, expo_place: (C.client?.orders || [])[0]?.location };
  profCompose(how, src, c);
}, true);
const crmLink = hash => location.origin + location.pathname.replace(/[^/]*$/, '') + 'index.php' + hash;
const waBtn = (phone, text, label) => `<a class="btn wa sm" href="${esc(waUrl(phone, text))}" target="_blank" rel="noopener" title="${phone ? 'Opens WhatsApp to ' + esc(phone) : 'Opens WhatsApp — pick the contact'}">💬 ${esc(label)}</a>`;
async function shareFile(id, name) {
  const dlg = t => toast(t);
  try {
    const r = await fetch('file.php?id=' + id, { credentials: 'same-origin' }); if (!r.ok) throw new Error('Could not open the file');
    const b = await r.blob(), f = new File([b], name || 'file', { type: b.type });
    if (navigator.canShare && navigator.canShare({ files: [f] })) { try { await navigator.share({ files: [f] }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    const l = await api('share_link', { kind: 'file', id }); window.open(waUrl('', (name || 'File') + ' — Zest Exhibitions\n' + l.url), '_blank', 'noopener'); dlg('Opened WhatsApp with a secure link (valid ' + l.days + ' days)');
  } catch (e) { toast(e.message || 'Could not share', true); }
}
document.addEventListener('click', e => { const b = e.target.closest('[data-fshare]'); if (!b) return; e.preventDefault(); e.stopPropagation(); shareFile(b.dataset.fshare, b.dataset.fname); });
const fileChips = (list, canDel) => list && list.length
  ? `<div class="files">${list.map(f => `<a class="chip" href="file.php?id=${f.id}" target="_blank" rel="noopener" title="${esc(f.orig_name)}">📎 <span>${esc(f.orig_name)}</span></a><button class="btn link wa-ico" data-fshare="${f.id}" data-fname="${esc(f.orig_name)}" title="Share on WhatsApp" aria-label="Share ${esc(f.orig_name)} on WhatsApp">💬</button>${canDel ? `<button class="btn link" data-delfile="${f.id}" title="Remove file" aria-label="Remove ${esc(f.orig_name)}">✕</button>` : ''}`).join('')}</div>` : '<span class="sub">No file yet</span>';
const upBtn = (entity, id, label = 'Upload', accept) => `<label class="up">⬆ ${esc(label)}<input type="file" multiple data-upload="${entity}" data-eid="${id}" accept="${accept || '.pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.xls,.csv,.doc,.docx,.ppt,.pptx,.dwg,.dxf,.skp,.zip'}"></label>`;

// line drawing of an exhibition stall, used in empty states
const STALL = `<svg viewBox="0 0 160 110" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><path d="M20 90 L80 105 L140 90 L80 75 Z" opacity=".5"/><path d="M20 90 V35 L80 50 V105"/><path d="M80 50 L140 35 V90"/><path d="M20 35 L80 20 L140 35"/><rect x="30" y="52" width="38" height="18" transform="skewY(14)" opacity=".7"/><path d="M95 62 h28 v16 h-28z" opacity=".6"/><circle cx="109" cy="55" r="4"/></svg>`;
const blank = (msg, btn = '') => `<div class="blank">${STALL}<div>${msg}</div>${btn}</div>`;
const PLAN = `<svg viewBox="0 0 300 140" aria-hidden="true">${Array.from({ length: 24 }, (_, i) => { const x = (i % 8) * 36 + 4, y = Math.floor(i / 8) * 44 + 6; const f = [2, 5, 9, 12, 19].includes(i); return `<rect x="${x}" y="${y}" width="30" height="36" rx="2" fill="${f ? '#e9b949' : 'none'}" stroke="#fff" stroke-opacity=".6"/>`; }).join('')}</svg>`;

// ---------- unsaved typing survives a refresh / power cut: every page's typed values are kept in this browser until saved ----------
const DRAFT_SKIP = '[type=password],[type=file],[type=hidden],[type=search],[data-lheat],[data-lasg1],[data-lsel],[data-pf],[data-lfollow],[data-nodraft],[data-limp],[data-limpmap],[data-cimp],[data-cimpmap],#vq,#mlq,#lq,#ex-q,#lxh,#lxu,#pay-m,#lasg-to,#smtp-pre,#lsel-all,#dirf input,#dirf select,#nm-place,#nm-km,#dpg-go,#llogf input,#llogf select,#alf input';
const DS = { get: k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }, del: k => { try { localStorage.removeItem(k); } catch (e) {} } };
const draftKey = (h = location.hash || '#home') => B.me ? `zcrm-draft:${B.me.id}:${h}` : null;
function draftFields() {
  const seen = {}, out = [];
  view().querySelectorAll('input, textarea, select').forEach(el => {
    if (el.matches(DRAFT_SKIP) || el.disabled || el.closest('[data-nodraft]')) return;
    const f = el.closest('form');
    const fid = f ? (f.id || Object.entries(f.dataset).map(([k, v]) => k + '=' + v).join('&') || 'form') : '-';
    const fld = el.name || Object.entries(el.dataset).filter(([k]) => !['invcalc', 'qcalc', 'touched', 'perday'].includes(k)).map(([k, v]) => k + '=' + v).join('&') || el.id;
    if (!fld) return;
    const sig = fid + '|' + fld; seen[sig] = (seen[sig] || 0) + 1;
    out.push([sig + '#' + seen[sig], el]);
  });
  return out;
}
const fieldChanged = el => el.type === 'checkbox' || el.type === 'radio' ? el.checked !== el.defaultChecked : el.tagName === 'SELECT' ? [...el.options].some(o => o.selected !== o.defaultSelected) : el.value !== el.defaultValue;
const fieldVal = el => el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.value;
function draftSave() {
  const k = draftKey(); if (!k) return; const f = {};
  draftFields().forEach(([key, el]) => { if (fieldChanged(el)) f[key] = fieldVal(el); });
  if (Object.keys(f).length) DS.set(k, { t: Date.now(), f }); else DS.del(k);
  DS.set('zcrm-last:' + (B.me?.id || 0), { h: location.hash || '#home', t: Date.now() });
}
function draftRestore() {
  const k = draftKey(); if (!k) return; const d = DS.get(k);
  if (!d || !d.f || Date.now() - d.t > 14 * 864e5) { if (d) DS.del(k); return; }
  let n = 0;
  draftFields().forEach(([key, el]) => {
    if (!(key in d.f) || fieldChanged(el)) return; const v = d.f[key];
    if (el.type === 'checkbox' || el.type === 'radio') { if (el.checked === !!v) return; el.checked = !!v; } else { if (el.value === v) return; el.value = v; if (el.tagName === 'SELECT' && el.value !== v) return; }
    el.dispatchEvent(new Event('input', { bubbles: true })); if (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio') el.dispatchEvent(new Event('change', { bubbles: true })); n++;
  });
  if (!n) return;
  const when = new Date(d.t), ago = Math.round((Date.now() - d.t) / 60000);
  view().insertAdjacentHTML('afterbegin', `<div class="alert warn" id="draft-note" data-nodraft><b>We kept what you had typed here (not saved yet)</b><span class="m">${n} field${n === 1 ? '' : 's'} brought back from ${ago < 60 ? (ago < 1 ? 'just now' : ago + ' min ago') : when.toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}. Check and save. <button class="btn link" id="draft-drop" type="button">Clear it</button></span></div>`);
  $('#draft-drop').onclick = () => { DS.del(k); refresh().then(() => { const x = $('#draft-note'); if (x) x.remove(); }); };
}
let draftT = null;
['input', 'change'].forEach(ev => document.addEventListener(ev, e => {
  if (!e.isTrusted || !e.target.closest || !e.target.closest('#view') || e.target.matches(DRAFT_SKIP)) return;
  C.draftClear = null; clearTimeout(draftT); draftT = setTimeout(draftSave, 400);
}, true));
// a save / submit: once the page re-renders (or moves on), the kept copy is dropped
document.addEventListener('submit', e => { if (e.target.closest('#view')) C.draftClear = draftKey(); }, true);
document.addEventListener('click', e => { const b = e.target.closest('#view button'); if (!b) return;
  if ((b.type === 'submit' && !b.form) || /save|submit|final|post|create|send|import/i.test(b.id + ' ' + (b.dataset.pbgo || '')) || /^(save|submit|post|send|add|create|import|pay)/i.test(b.textContent.trim().replace(/^[^a-z]+/i, ''))) C.draftClear = draftKey(); }, true);
function draftAfterRender() { if (C.draftClear) { DS.del(C.draftClear); C.draftClear = null; } }
addEventListener('pagehide', () => { try { draftSave(); } catch (e) {} });
// remember where each person was, and the scroll position, so a refresh / reopen comes back to the same spot
addEventListener('scroll', () => { clearTimeout(C.scT); C.scT = setTimeout(() => { try { sessionStorage.setItem('zcrm-y:' + location.hash, String(Math.round(scrollY))); } catch (e) {} }, 250); }, { passive: true });
// ---------- routing ----------
const routes = {};
function parseHash() { const h = (location.hash || '#home').slice(1); const [name, id, tab] = h.split('-'); return { name: name || 'home', id: id ? +id : null, tab }; }
async function route() {
  const r = parseHash();
  C.editing = null; C.leditId = null; C.lxu = '';
  if (isAdmin() && ({ leads: 'leadlog', mydesign: 'jobs', myops: 'jobs' })[r.name]) { location.hash = '#' + ({ leads: 'leadlog', mydesign: 'jobs', myops: 'jobs' })[r.name]; return; }
  if (!isAdmin() && !(isAuditor() && AUDIT_ROUTES[r.name]) && MODULE_ONLY[r.name] && !MODULE_ONLY[r.name].some(x => (B.modules || [B.module]).includes(x))) { location.hash = '#home'; return; }
  if (ACC_ROUTES[r.name] && !B.acc) { location.hash = '#home'; return; }
  if (isAuditor() && !AUDIT_ROUTES[r.name]) { location.hash = '#home'; return; }   // auditor: accounts screens only
  document.body.classList.toggle('auditor', isAuditor());
  C.grantPage = !isAdmin() && GRANT_ROUTE[r.name] && hasGrant(GRANT_ROUTE[r.name]) ? GRANT_ROUTE[r.name] : null;
  renderNav(r.name);
  const fn = routes[r.name] || routes.home;
  if ((r.name in ADMIN_ONLY) && !isAdmin() && !C.grantPage && !(isAuditor() && r.name === 'auditflags')) { location.hash = '#home'; return; }
  if ((r.name in RECORDS_ONLY) && !B.records && !(isAuditor() && AUDIT_ROUTES[r.name]) && !(r.name === 'newclient' && handsOver())) { location.hash = '#home'; return; }
  draftAfterRender();
  try { await fn(r); roMark(r); attStrip(); draftRestore(); } catch (e) { if (e.message !== 'signed out') view().innerHTML = `<div class="alert bad"><b>Could not load this page</b><span class="m">${esc(e.message)}</span></div>`; }
  DS.set('zcrm-last:' + (B.me?.id || 0), { h: location.hash || '#home', t: Date.now() });
  let y = 0; if (!C.firstDone) { C.firstDone = 1; try { y = +sessionStorage.getItem('zcrm-y:' + location.hash) || 0; } catch (e) {} }
  window.scrollTo(0, y);
}
// admin pages that can be switched on for one person (Team → Access); detail pages count as their list page
const GRANT_ROUTE = { expocal: 'expocal', expo: 'expocal', leadlog: 'leadlog', lexpo: 'leadlog', jobs: 'jobs', clientlog: 'clientlog', saleslog: 'saleslog', reportlog: 'reportlog', att: 'att', dnq: 'dnq', devices: 'devices', estimates: 'estimates', estimate: 'estimates', ratecard: 'estimates' };
const hasGrant = k => (B.grants || []).some(g => g.k === k);
const grantEdit = k => (B.grants || []).some(g => g.k === k && g.edit);
const asAdmin = k => isAdmin() || (C.grantPage === k && grantEdit(k));
// page switched on as "view only": show it, but hide / lock the controls that change things (the server refuses them anyway)
function roMark(r) { const ro = !!C.grantPage && !grantEdit(C.grantPage) && !['lexpo', 'expo'].includes(r.name); document.body.classList.toggle('ro-view', ro);
  if (ro && !$('#ro-note')) view().insertAdjacentHTML('afterbegin', '<div class="alert" id="ro-note"><b>View only</b><span class="m">You can see this page. Changes are made by admin — your own entries you can still edit from your own screens.</span></div>'); }
const isAuditor = () => B.me && B.me.role === 'auditor';
const AUDIT_ROUTES = { home: 1, pays: 1, vbills: 1, books: 1, invoices: 1, invd: 1, jv: 1, auditflags: 1 };   // auditor: payments made, invoices, books — nothing to enter
const ADMIN_ONLY = { ratecard: 1, att: 1, invappr: 1, clientlog: 1, saleslog: 1, leadlog: 1, jobs: 1, reportlog: 1, team: 1, formats: 1, settings: 1, dnq: 1 };
const RECORDS_ONLY = { refs: 1, clients: 1, client: 1, project: 1, newclient: 1, qgen: 1 };
const ACC_ROUTES = { pays: 1, vbills: 1, vdash: 1, vendor: 1, partners: 1, partner: 1, payroll: 1, payemp: 1, acc: 1, entry: 1, jv: 1, invoices: 1, invnew: 1, inv: 1, invappr: 1, claims: 1, topost: 1, books: 1, coa: 1, accset: 1 };
const MODULE_ONLY = { contacts: ['records', 'ops', 'leads', 'calls'], nearme: ['records', 'ops', 'leads', 'calls'], myinv: ['records'], myexp: ['records', 'ops'],  leads: ['leads', 'calls'], lexpo: ['leads', 'calls'], mydesign: ['design'], myops: ['ops'], opsjob: ['ops', 'records'] };
const handsOver = () => !isAdmin() && !B.records && (B.modules || [B.module]).some(x => ['leads', 'calls'].includes(x));   // research / telecalling add clients for sales
// ---- shared expo list: expo name boxes suggest saved expos; picking one fills the dates & place ----
const EXPO_INPUTS = '[data-nce="expo"],[data-pf="expo"],#np-form [name=expo],#qgenf [name=expo],[data-k="expo"],#lx-new [name=name]';
function expoDL() {
  let dl = document.getElementById('expoList'); if (!dl) { dl = document.createElement('datalist'); dl.id = 'expoList'; document.body.appendChild(dl); }
  const sig = (B.expos || []).length + ':' + ((B.expos || [])[0]?.id || 0); if (dl.dataset.sig === sig) return; dl.dataset.sig = sig;
  dl.innerHTML = (B.expos || []).map(e => `<option value="${esc(e.name)}">${esc([e.edate ? fd(e.edate) + (e.end_date && e.end_date !== e.edate ? ' – ' + fd(e.end_date) : '') : '', e.venue || e.city || ''].filter(Boolean).join(' · '))}</option>`).join('');
}
function expoTag() { if (!B.expos) return; expoDL(); document.querySelectorAll(EXPO_INPUTS).forEach(i => { if (!i.getAttribute('list')) { i.setAttribute('list', 'expoList'); i.setAttribute('autocomplete', 'off'); } }); }
const expoFind = v => { const k = String(v || '').trim().toLowerCase(); return k ? (B.expos || []).find(e => e.name.trim().toLowerCase() === k) : null; };
const expoPlace = e => e.venue ? (e.city && !e.venue.toLowerCase().includes(e.city.toLowerCase()) ? e.venue + ', ' + e.city : e.venue) : (e.city || '');
function expoDatesTxt(e) {
  if (!e.edate) return ''; const L = x => new Date(x + 'T00:00:00'), a = L(e.edate), b = L(e.end_date || e.edate), M = d => d.toLocaleString('en-GB', { month: 'long' });
  if (+a === +b) return `${a.getDate()} ${M(a)} ${a.getFullYear()}`;
  if (a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth()) return `${a.getDate()} – ${b.getDate()} ${M(b)} ${b.getFullYear()}`;
  return `${a.getDate()} ${M(a)} – ${b.getDate()} ${M(b)} ${b.getFullYear()}`;
}
function expoPicked(t) {   // a saved expo was picked in a form box: fill the empty neighbours
  const e = expoFind(t.value); if (!e) return;
  const fill = (el, v, after) => { if (el && v && !el.value) { el.value = v; if (after) after(v); } };
  if (t.dataset.nce !== undefined && newClient) { const f = k => document.querySelector(`[data-nce="${k}"]`);
    fill(f('location'), expoPlace(e), v => newClient.expo.location = v); fill(f('start_date'), e.edate, v => newClient.expo.start_date = v); return; }
  const form = t.form; if (!form) return; const g = k => form.querySelector(`[name="${k}"]`), fid = form.getAttribute('id');
  if (fid === 'np-form') { fill(g('location'), expoPlace(e)); fill(g('start_date'), e.edate); }
  if (fid === 'qgenf') { fill(g('venue'), expoPlace(e)); fill(g('expo_dates'), expoDatesTxt(e)); }
  if (fid === 'lx-new') { fill(g('edate'), e.edate); fill(g('city'), e.city); }
}
try { new MutationObserver(() => { clearTimeout(expoTag.t); expoTag.t = setTimeout(expoTag, 30); }).observe(document.documentElement, { childList: true, subtree: true }); } catch (e) {}
async function refresh() { const y = window.scrollY; const r = parseHash(); await (routes[r.name] || routes.home)(r); roMark(r); attStrip(); draftAfterRender(); window.scrollTo(0, y); }

// phone app: bottom tab bar with the 4 things each person uses most, plus Menu
const TB_ICON = { home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>', clients: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.8c1.6.8 2.6 2.6 3 5.2"/>',
  att: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', report: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6M9 12h6M9 16h4"/>', appr: '<path d="M9 12l2 2 4-4"/><rect x="3" y="4" width="18" height="16" rx="2"/>',
  leads: '<path d="M4 6h16M4 12h16M4 18h10"/>', jobs: '<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 6l3 3"/>', money: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/>', menu: '<path d="M4 7h16M4 12h16M4 17h16"/>' };
function tabBar(cur) {
  const m = k => (B.modules || [B.module]).includes(k);
  const T = isAdmin() ? [['home', 'Home', 'home'], ['saleslog', 'Approvals', 'appr', (B.pending_approvals || 0) + (B.inv_pending || 0)], ['att', 'Attendance', 'att', B.att_pending], ['clients', 'Clients', 'clients']]
    : [['home', 'Home', 'home'], B.records ? ['clients', 'Clients', 'clients'] : m('leads') || m('calls') ? ['leads', 'Expo data', 'leads'] : m('design') ? ['mydesign', 'Design', 'jobs'] : m('ops') ? ['myops', 'Production', 'jobs'] : B.acc ? ['invoices', 'Invoices', 'money', B.inv_todo] : null,
       ['myatt', 'Attendance', 'att', B.att_news], ['report', 'Report', 'report', B.flags]].filter(Boolean);
  const map = { client: 'clients', project: 'clients', lexpo: 'leads', opsjob: 'myops', invd: 'invoices', inv: 'invoices' };
  const on = map[cur] || cur;
  let el = $('#tabbar'); if (!el) { el = document.createElement('div'); el.id = 'tabbar'; el.setAttribute('role', 'navigation'); el.setAttribute('aria-label', 'Quick menu'); document.body.appendChild(el); }
  el.innerHTML = T.map(([k, l, ic, n]) => `<a href="#${k}" class="${on === k ? 'on' : ''}"><svg viewBox="0 0 24 24" aria-hidden="true">${TB_ICON[ic]}</svg><span>${l}</span>${n ? `<i>${n > 99 ? '99+' : n}</i>` : ''}</a>`).join('')
    + `<a href="#" id="tbMenu"><svg viewBox="0 0 24 24" aria-hidden="true">${TB_ICON.menu}</svg><span>Menu</span></a>`;
}
document.addEventListener('click', e => { if (e.target.closest('#tbMenu')) { e.preventDefault(); e.stopPropagation(); document.body.classList.toggle('menu-open'); } }, true);
function renderNav(cur) {
  const map = { qgen: 'clients', jv: 'books', inv: 'invoices', invnew: 'invoices', invd: B.acc ? 'invoices' : 'myinv', estimate: 'estimates', ratecard: 'estimates', acc: isAdmin() ? 'acc' : 'home', client: 'clients', project: 'clients', lexpo: asAdmin('leadlog') ? 'leadlog' : 'leads', expo: asAdmin('expocal') ? 'expocal' : 'myexpos', opsjob: isAdmin() ? 'jobs' : 'myops' };
  const on = map[cur] || cur;
  const L = (k, l, b) => `<a href="#${k}" class="${on === k ? 'on' : ''}">${l}${b ? `<span class="badge">${b}</span>` : ''}</a>`;
  $('#nav').innerHTML = isAuditor()
    ? `<div class="sec">Accounts — view only</div>${L('pays', 'Payments made')}${L('vbills', 'Vendor bills (to us)')}${L('invoices', 'Tax invoices raised')}${L('books', 'Books & vouchers')}
       <div class="sec">Audit</div>${L('auditflags', '🚩 My flags', B.audit_open || '')}`
    : isAdmin()
    ? `<div class="sec">Overview</div>${L('home', 'Business dashboard')}${L('clientlog', 'Client log')}${L('saleslog', 'Sales log', B.pending_approvals || '')}${L('invappr', 'Invoice approvals', B.inv_pending || '')}${L('expocal', 'Expo calendar')}${L('leadlog', 'Expo data log')}${L('jobs', 'Design & production')}${L('reportlog', 'Daily reports', B.flags || '')}${L('att', 'Attendance', B.att_pending || '')}
       <div class="sec">Records</div>${L('clients', 'All clients')}${L('newclient', '+ New client')}${L('refs', 'Referral leads', B.ref_new || '')}${L('contacts', 'Contacts')}${L('vendors', 'Vendors')}${L('dnq', 'Do-not-quote list')}
       <div class="sec">Accounts</div>${L('acc', 'Accounts dashboard')}${L('claims', 'Expense approvals', B.claims_waiting || '')}${L('entry', '+ New entry')}${L('invoices', 'Invoices', B.inv_todo || '')}${L('pays', 'Payments made')}${L('vbills', 'Vendor bills')}${L('topost', 'Post from orders')}${L('payroll', 'Payroll & salaries')}${L('partners', 'Business partners')}${L('vdash', 'Vendor dashboard')}${L('books', 'Books & reports')}${L('coa', 'Chart of accounts')}${L('accset', 'Company settings')}
       <div class="sec">Admin</div>${L('auditflags', '🚩 Auditor flags', B.audit_open || '')}${L('team', 'Team')}${L('devices', 'Office devices', B.dev_ack || '')}${L('alerts', 'Auto WhatsApp alerts')}${L('formats', 'Report formats')}${L('cityidx', 'City cost index (BOQ)')}${L('settings', 'Holidays & lists')}`
    : (B.modules || []).length > 1 ? multiNav(L)
    : B.module === 'accounts' ? `${L('home', 'Accounts dashboard')}${L('claims', 'Expense approvals', B.claims_waiting || '')}${L('entry', '+ New entry')}${L('vendors', 'Vendors')}${L('invoices', 'Invoices', B.inv_todo || '')}${L('pays', 'Payments made')}${L('vbills', 'Vendor bills')}${L('topost', 'Post from orders')}${L('payroll', 'Payroll & salaries')}${L('partners', 'Business partners')}${L('vdash', 'Vendor dashboard')}${L('books', 'Books & reports')}${L('coa', 'Chart of accounts')}${L('accset', 'Company settings')}${L('myatt', 'My attendance', B.att_news || '') + L('report', 'Daily report', B.flags || '')}`
    : B.records ? `${L('home', 'My dashboard')}${L('clients', 'My clients')}${L('newclient', '+ New client')}${L('refs', 'Referral leads', B.ref_new || '')}${L('contacts', 'Contacts')}${L('vendors', 'Vendors')}${L('myinv', 'My invoices', B.inv_attention || '')}${L('myexp', 'My expenses', B.claims_attention || '')}${L('myatt', 'My attendance', B.att_news || '') + L('report', 'Daily report', B.flags || '')}`
    : `${L('home', 'My dashboard')}${['leads', 'calls'].includes(B.module) ? L('leads', 'Expo data') + L('newclient', '+ New client') + L('contacts', 'Contacts') : B.module === 'design' ? L('mydesign', 'My design jobs') : B.module === 'ops' ? L('myops', 'My production jobs') + L('vendors', 'Vendors') + L('contacts', 'Contacts') + L('myexp', 'My expenses', B.claims_attention || '') : ''}${L('myatt', 'My attendance', B.att_news || '') + L('report', 'Daily report', B.flags || '')}`;
  if (!isAdmin() && B.my_expos_all && !$('#nav a[href="#myexpos"]')) { const first = $('#nav a'); const h = L('myexpos', 'My expos', B.my_expos_n || ''); if (first) first.insertAdjacentHTML('afterend', h); else $('#nav').insertAdjacentHTML('afterbegin', h); }
  if (B.my_leads_all && !$('#nav a[href="#myleads"]')) { const first = $('#nav a'); const h = L('myleads', 'Assigned leads', B.my_leads_n || ''); if (first) first.insertAdjacentHTML('afterend', h); else $('#nav').insertAdjacentHTML('afterbegin', h); }
  if (estCan() && !$('#nav a[href="#estimates"]')) { const v = $('#nav a[href="#vendors"]'), h = L('estimates', 'Stall cost estimator'); if (v) v.insertAdjacentHTML('afterend', h); else $('#nav').insertAdjacentHTML('beforeend', h); }
  const gp = isAdmin() ? [] : (B.grants || []).filter(g => g.page && g.k !== 'estimates' || (g.k === 'estimates' && !$('#nav a[href="#estimates"]')));
  if (gp.length) $('#nav').insertAdjacentHTML('beforeend', `<div class="sec">Extra access</div>` + gp.map(g => L(g.k, esc(g.label) + (g.edit ? '' : ' <span class="sub" style="font-size:11px">view</span>') + (g.until ? ` <span class="sub" style="font-size:11px">till ${fd(g.until)}</span>` : ''))).join(''));
  if (!isAdmin() && (B.dev_mine || B.dev_ack)) $('#nav').insertAdjacentHTML('beforeend', L('mydevices', 'My office devices', B.dev_ack || ''));
  $('#nav').insertAdjacentHTML('beforeend', `<div class="nav-acc"><div class="sec">${esc(B.me.name)}</div><a href="#account">Account</a><a href="logout.php">Sign out</a></div>`);
  tabBar(cur);
}

// menu for someone working in more than one department: every section they need, each item once
function multiNav(L) {
  const m = k => (B.modules || []).includes(k), sec = t => `<div class="sec">${t}</div>`;
  let h = L('home', 'My dashboard');
  if (m('records')) h += sec('Sales') + L('clients', 'My clients') + L('newclient', '+ New client') + L('refs', 'Referral leads', B.ref_new || '') + L('myinv', 'My invoices', B.inv_attention || '');
  if (m('leads') || m('calls')) h += sec(m('calls') && m('leads') ? 'Research & telecalling' : m('calls') ? 'Telecalling' : 'Data research') + L('leads', 'Expo data') + (m('records') ? '' : L('newclient', '+ New client'));
  if (m('design')) h += sec('Design') + L('mydesign', 'My design jobs');
  if (m('ops')) h += sec('Production') + L('myops', 'My production jobs');
  if (m('ops') || m('records') || m('accounts')) h += L('vendors', 'Vendors');
  if (m('accounts')) h += sec('Accounts') + L('acc', 'Accounts dashboard') + L('claims', 'Expense approvals', B.claims_waiting || '') + L('entry', '+ New entry') + L('invoices', 'Invoices', B.inv_todo || '') + L('topost', 'Post from orders') + L('payroll', 'Payroll & salaries') + L('partners', 'Business partners') + L('vdash', 'Vendor dashboard') + L('books', 'Books & reports') + L('coa', 'Chart of accounts') + L('accset', 'Company settings');
  h += sec('My work');
  if (m('records') || m('ops') || m('leads') || m('calls')) h += L('contacts', 'Contacts');
  if (m('records') || m('ops')) h += L('myexp', 'My expenses', B.claims_attention || '');
  return h + L('myatt', 'My attendance', B.att_news || '') + L('report', 'Daily report', B.flags || '');
}

// ---------- HOME ----------
routes.home = async () => { await (isAdmin() ? adminHome() : isAuditor() ? routes.pays() : B.module === 'accounts' ? routes.acc() : empHome());
  if (!isAdmin() && B.dev_ack) view().insertAdjacentHTML('afterbegin', `<div class="alert warn"><b>Please acknowledge your office device</b><span class="m">${B.dev_ack === 1 ? 'A company device has' : B.dev_ack + ' company devices have'} been given to you. <a href="#mydevices">Open and acknowledge →</a></span></div>`); };

async function empHome() {
  const d = await api('home'); B.flags = d.missing.length; renderNav('home');
  const first = B.me.name.split(' ')[0];
  const hr = new Date().getHours(); const greet = hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
  if (!B.records) {
    const M = B.module, work = M !== 'none';
    const go = ['leads', 'calls'].includes(M) ? ['#leads', 'Open expo data'] : M === 'design' ? ['#mydesign', 'Open my design jobs'] : M === 'ops' ? ['#myops', 'Open my production jobs'] : ['#report', 'Open daily report'];
    const kpi = ['leads', 'calls'].includes(M) ? `<div class="kpi hl"><span>Entries today</span><b>${d.leads_today}</b></div><div class="kpi"><span>Entries this month</span><b>${d.leads_month}</b></div><div class="kpi"><span>Expos worked on</span><b>${d.expos_n}</b></div>`
      : M === 'design' ? `<div class="kpi hl"><span>Jobs pending</span><b>${d.design_pending}</b></div><div class="kpi"><span>Jobs submitted</span><b>${d.design_done}</b></div>`
      : M === 'ops' ? `<div class="kpi hl"><span>Active production jobs</span><b>${d.ops_jobs}</b></div>`
      : `<div class="kpi"><span>Reports this month</span><b>${d.reports_month}</b></div><div class="kpi"><span>Entries this month</span><b>${d.entries_month}</b></div>`;
    const doneToday = d.today_done || d.today_work;
    view().innerHTML = `
    <div class="welcome">${PLAN}<div><h1>${greet}, ${esc(first)}</h1><p>${longDate(B.today)} · ${esc(B.me.department)}</p></div>
     <div class="row"><a class="btn" href="${go[0]}">${go[1]}</a></div></div>
    ${d.missing.length ? `<div class="alert bad"><b>${work ? 'No work or report logged' : 'Daily report not submitted'}</b><span class="m">Missing for: ${d.missing.map(fd).join(', ')}. Admin can see this.</span></div>` : ''}
    ${!doneToday && d.today_working ? `<div class="alert warn"><b>${work ? 'Nothing logged today yet' : "Today's report is pending"}</b><span class="m">${work ? `Add today's work in <a href="${go[0]}">${go[1].replace('Open ', '')}</a> or submit a <a href="#report">daily report</a>.` : 'Submit before you leave for the day. <a href="#report">Open daily report →</a>'}</span></div>` : ''}
    ${doneToday ? `<div class="alert" style="background:var(--ok-bg);color:var(--ok)"><b>${d.today_done ? "Today's report is submitted" : "Today's work is logged"}</b></div>` : ''}
    <div class="kpis">${kpi}<div class="kpi"><span>Missed days</span><b>${d.missing.length}</b></div></div>`;
    claimAlert(); return;
  }
  view().innerHTML = `
  <div class="welcome">${PLAN}<div><h1>${greet}, ${esc(first)}</h1><p>${longDate(B.today)} · ${esc(B.me.department)}</p></div>
   <div class="row"><a class="btn" href="#newclient">+ New client</a></div></div>
  ${d.missing.length ? `<div class="alert bad"><b>Daily report not submitted</b><span class="m">Missing for: ${d.missing.map(fd).join(', ')}. Admin can see this.</span></div>` : ''}
  ${!d.today_done && d.today_working ? `<div class="alert warn"><b>Today's report is pending</b><span class="m">Submit before you leave for the day. <a href="#report">Open daily report →</a></span></div>` : ''}
  ${d.appr && d.appr.length ? `<div class="panel"><h2>My approvals</h2><div class="tw"><table>${d.appr.map(a => `<tr class="click" data-go="project-${a.project_id}-${a.kind === 'quote' ? 'order' : 'design'}"><td><b>${esc(a.company)}</b><div class="sub">${esc(a.expo)}</div></td><td><span class="pill ${a.kind === 'quote' ? 'p-enquiry' : 'p-off'}">${a.kind} V${a.version}</span></td><td>${stagePill(a)}</td><td class="sub">${a.status === 'approved' ? 'Approved — send it to the customer and mark it sent.' : a.status === 'rejected' ? 'Needs changes: ' + esc(a.admin_note || '') : 'Waiting for admin.'}</td></tr>`).join('')}</table></div></div>` : ''}
  <div class="kpis">
    <div class="kpi"><span>My clients</span><b>${d.clients}</b></div>
    <div class="kpi"><span>Orders won</span><b>${d.won}</b><small>${inr(d.won_total)} billed</small></div>
    <div class="kpi"><span>Open enquiries / quotes</span><b>${d.open}</b></div>
    <div class="kpi hl"><span>Balance to collect</span><b>${inr(d.due)}</b></div>
  </div>
  <div class="panel"><h2>My active orders & enquiries</h2>${projTable(d.projects)}</div>`;
  claimAlert(); invAlert(); refAlert();
}
function claimAlert() { if (!B.claims_attention) return; const w = $('.welcome'); if (w) w.insertAdjacentHTML('afterend', `<div class="alert warn"><b>${B.claims_attention} expense claim${B.claims_attention > 1 ? 's need' : ' needs'} your attention</b><span class="m">Accounts rejected it or asked for more details. <a href="#myexp">Open my expenses →</a></span></div>`); }

async function adminHome(r) {
  const f = C.dash || (C.dash = { from: '', to: '', owner_id: '', kind: '' });
  const d = await api('home', f);
  B.flags = d.employees.reduce((s, e) => s + e.missing.length, 0); renderNav('home');
  const flags = d.employees.filter(e => e.missing.length);
  const maxB = Math.max(1, ...d.employees.map(e => e.business));
  view().innerHTML = `
  <div class="head"><div><h1>Business dashboard</h1><p>${f.from || f.to ? `Expos from ${f.from ? fd(f.from) : 'start'} to ${f.to ? fd(f.to) : 'today'}` : 'All time'} · ${f.owner_id ? 'business brought by <b>' + esc((B.users.find(u => +u.id === +f.owner_id) || {}).name || '') + '</b>' : 'all employees'}</p></div>
   <form class="row" id="dashf"><label class="f">Business<select name="kind"><option value="">All (expo + interiors)</option><option value="expo" ${f.kind === 'expo' ? 'selected' : ''}>🎪 Expo stalls</option><option value="interior" ${f.kind === 'interior' ? 'selected' : ''}>🏢 Interiors</option></select></label><label class="f">Sales person<select name="owner_id"><option value="">Everyone</option>${B.users.filter(u => +u.active && (u.role === 'admin' || (B.dept_modules || {})[u.department] === 'records')).map(u => `<option value="${u.id}" ${+f.owner_id === +u.id ? 'selected' : ''}>${esc(u.name)}${u.role === 'admin' ? ' (admin)' : ''}</option>`).join('')}</select></label><label class="f">From<input type="date" name="from" value="${f.from}"></label><label class="f">To<input type="date" name="to" value="${f.to}"></label><button class="btn ghost sm" style="align-self:flex-end">Apply</button>${f.from || f.to || f.owner_id ? '<button type="button" class="btn link" id="dashclear" style="align-self:flex-end">Clear</button>' : ''}</form></div>
  ${B.att_pending ? `<div class="alert warn"><b>${B.att_pending} leave / permission request${B.att_pending > 1 ? 's' : ''} waiting</b><div><a class="btn sm" href="#att-0-requests">Review requests</a></div></div>` : ''}
  ${B.ref_new ? `<div class="alert warn"><b>${B.ref_new} referral lead${B.ref_new > 1 ? 's' : ''} handed to you</b><div><a class="btn sm" href="#refs">Open referral leads</a></div></div>` : ''}
  ${B.inv_pending ? `<div class="alert warn"><b>${B.inv_pending} invoice${B.inv_pending > 1 ? 's' : ''} waiting for your approval</b><div><a class="btn sm" href="#invappr">Review invoices</a></div></div>` : ''}
  ${B.pending_approvals ? `<div class="alert warn"><b>${B.pending_approvals} design / quote approval${B.pending_approvals > 1 ? 's' : ''} waiting</b><div><a class="btn sm" href="#saleslog">Open sales log</a></div></div>` : ''}
  <div class="kpis kclick">
   <div class="kpi hl" data-kd="captured"><span>Business captured</span><b>${inr(d.captured)}</b><small>${d.captured_n} orders · incl. GST${d.split && d.split.interior && !f.kind ? `<br>🎪 Expo ${inr(d.split.expo)} · 🏢 Interiors ${inr(d.split.interior)}` : ''}</small></div>
   <div class="kpi" data-kd="missed"><span>Business missed</span><b>${inr(d.missed)}</b><small>${d.missed_n} rejected / lost</small></div>
   <div class="kpi" data-kd="received"><span>Received from clients</span><b>${inr(d.received)}</b><small>Outstanding ${inr(d.outstanding)}</small></div>
   <div class="kpi" data-kd="gst"><span>GST received</span><b>${inr(d.gst_received)}</b><small>of ${inr(d.gst_billed)} billed</small></div>
   <div class="kpi" data-kd="vendor"><span>Paid to vendors</span><b>${inr(d.vendor_paid)}</b><small>${(d.detail.vpays || []).length} payments</small></div>
   <div class="kpi" data-kd="exp"><span>Expenses · losses</span><b>${inr(d.expenses)}</b><small>Losses ${inr(d.losses)}</small></div>
   <div class="kpi" data-kd="profit"><span>Profit on won orders</span><b>${inr(d.profit)}</b><small>excl. GST, after vendor, expenses, losses</small></div>
  </div>
  <p class="sub" style="margin:-6px 0 12px">Click any box to see what makes up the figure.</p>
  <div id="kdet"></div>
  <div class="panel"><h2>Employee performance</h2>${d.employees.length ? `<div class="tw"><table><tr><th>Employee</th><th>Dept.</th><th class="r">Clients</th><th class="r">Won / orders</th><th class="r">Business generated</th><th></th><th class="r">Missed</th><th class="r">Collected</th><th class="r">Reports this month</th><th>Report status</th></tr>
   ${d.employees.map(e => `<tr class="click" data-emp="${e.id}" title="Show only ${esc(e.name)}'s business"><td><b>${esc(e.name)}</b><div class="sub">${esc(e.designation || '')}</div></td><td>${esc(e.department)}</td><td class="r num">${e.clients}</td><td class="r num">${e.won} / ${e.orders}</td><td class="r num">${inr(e.business)}</td><td style="width:90px"><div class="bar"><i style="width:${Math.round(e.business / maxB * 100)}%"></i></div></td><td class="r num">${inr(e.missed)}</td><td class="r num">${inr(e.collected)}</td><td class="r num">${e.reports_month}</td><td>${e.admin ? '<span class="sub">—</span>' : e.missing.length ? `<span class="pill p-bad">${e.missing.length} missed</span>` : '<span class="pill p-ok">on track</span>'}</td></tr>`).join('')}</table></div>` : blank('No employees yet.', '<a class="btn sm" href="#team">Create employee logins</a>')}</div>
  ${flags.length ? `<details class="panel" style="border-left:3px solid var(--bad)"><summary style="cursor:pointer;display:flex;gap:10px;align-items:center;flex-wrap:wrap"><h2 style="margin:0">Daily reports not received</h2><span class="pill p-missing">${flags.length} people · ${flags.reduce((n, e) => n + e.missing.length, 0)} reports</span><span class="sub">click to see who</span></summary><div style="margin-top:10px">${flags.map(e => `<div>${esc(e.name)} — ${e.missing.slice(-5).map(fd).join(', ')}${e.missing.length > 5 ? ` (+${e.missing.length - 5} more)` : ''}</div>`).join('')}<div style="margin-top:10px"><a class="btn sm" href="#reportlog">Open report log</a></div></div></details>` : ''}
  <div class="grid">
   <div class="panel"><h2>Why business was missed</h2>${d.lost.length ? `<div class="tw"><table><tr><th>Client · expo</th><th>By</th><th>Reason</th><th class="r">Value</th></tr>${d.lost.map(p => `<tr class="click" data-go="project-${p.id}"><td>${esc(p.company)}<div class="sub">${esc(p.expo)}</div></td><td>${p.rejected_by === 'us' ? 'Zest' : p.rejected_by === 'client' ? 'Client' : '—'}</td><td>${esc(p.reason || '—')}</td><td class="r num">${inr(p.offered)}</td></tr>`).join('')}</table></div>` : '<div class="empty">Nothing missed in this period.</div>'}</div>
   <div class="panel"><h2>Vendor payments</h2>${d.vendors.length ? `<div class="tw"><table><tr><th>Vendor</th><th class="r">Jobs</th><th class="r">Paid</th></tr>${d.vendors.map(v => `<tr><td>${esc(v.name)}</td><td class="r num">${v.jobs}</td><td class="r num">${inr(v.paid)}</td></tr>`).join('')}<tr><td><b>Total</b></td><td></td><td class="r num"><b>${inr(d.vendor_paid)}</b></td></tr></table></div>` : '<div class="empty">No vendor payments recorded.</div>'}</div>
  </div>
  <div class="panel"><h2>Customers by business</h2>${d.customers.length ? `<div class="tw"><table><tr><th>Client</th><th class="r">Orders</th><th class="r">Business</th><th class="r">Received</th><th>Payment</th></tr>
   ${d.customers.map(x => `<tr class="click" data-go="client-${x.id}"><td>${esc(x.company)}</td><td class="r num">${x.orders}</td><td class="r num">${inr(x.total)}</td><td class="r num">${inr(x.received)}</td><td>${x.total - x.received > 0.5 ? `<span class="pill p-quoted">${inr(x.total - x.received)} due</span>` : '<span class="pill p-ok">fully realised</span>'}</td></tr>`).join('')}</table></div>` : '<div class="empty">No won orders yet.</div>'}</div>
  <div class="panel"><h2>Latest orders</h2>${projTable(d.recent, true, true)}</div>`;
  const K = d.detail || { orders: [], pays: [], vpays: [], exps: [] }, won = K.orders.filter(o => ['won', 'completed'].includes(o.status));
  const sumOf = (a, k) => a.reduce((v, x) => v + (+x[k] || 0), 0);
  const CE = o => `<td><b>${esc(o.company)}</b><div class="sub">${esc(o.expo || '')}</div></td>`;
  const tb = (head, rows, tot) => rows.length ? `<div class="tw tall"><table><tr>${head.map(h => `<th${h[1] ? ' class="r"' : ''}>${h[0]}</th>`).join('')}</tr>${rows.join('')}${tot ? `<tr class="tot">${tot}</tr>` : ''}</table></div>` : '<div class="empty">Nothing here for this selection.</div>';
  const KD = {
    captured: () => ['Business captured — won orders', tb([['Client · expo'], ['Handled by'], ['Expo date'], ['Status'], ['Bill total', 1], ['Received', 1], ['Balance', 1]],
      won.slice().sort((a, b) => b.total - a.total).map(o => `<tr class="click" data-go="project-${o.id}">${CE(o)}<td>${esc(o.owner)}</td><td class="num">${fd(o.start_date)}</td><td>${pill(o.status)}</td><td class="r num">${inr(o.total)}</td><td class="r num">${inr(o.received)}</td><td class="r num">${o.balance > 0.5 ? inr(o.balance) : '—'}</td></tr>`),
      `<td colspan="4"><b>Total · ${won.length} orders</b></td><td class="r num"><b>${inr(sumOf(won, 'total'))}</b></td><td class="r num"><b>${inr(sumOf(won, 'received'))}</b></td><td class="r num"><b>${inr(sumOf(won, 'balance'))}</b></td>`)],
    missed: () => { const l = K.orders.filter(o => o.status === 'rejected').sort((a, b) => b.offered - a.offered); return ['Business missed — rejected / lost orders', tb([['Client · expo'], ['Handled by'], ['Expo date'], ['Lost by'], ['Reason'], ['Value offered', 1]],
      l.map(o => `<tr class="click" data-go="project-${o.id}">${CE(o)}<td>${esc(o.owner)}</td><td class="num">${fd(o.start_date)}</td><td>${o.rejected_by === 'us' ? 'Zest declined' : o.rejected_by === 'client' ? 'Client' : '—'}</td><td>${esc(o.reason || '—')}${o.note ? `<div class="sub">${esc(o.note)}</div>` : ''}</td><td class="r num">${inr(o.offered)}</td></tr>`),
      `<td colspan="5"><b>Total · ${l.length} orders</b></td><td class="r num"><b>${inr(sumOf(l, 'offered'))}</b></td>`)]; },
    received: () => { const due = won.filter(o => o.balance > 0.5).sort((a, b) => b.balance - a.balance); return ['Received from clients — every payment', tb([['Date'], ['Client · expo'], ['Handled by'], ['Mode'], ['Reference'], ['Amount', 1]],
      K.pays.map(x => `<tr class="click" data-go="project-${x.project_id}-money"><td class="num">${fd(x.date)}</td>${CE(x)}<td>${esc(x.owner)}</td><td>${esc(x.mode || '')}</td><td class="sub">${esc(x.ref || '')}</td><td class="r num">${inr(x.amount)}</td></tr>`),
      `<td colspan="5"><b>Total · ${K.pays.length} payments</b></td><td class="r num"><b>${inr(sumOf(K.pays, 'amount'))}</b></td>`)
      + `<h3 style="margin-top:18px">Still to collect — ${inr(sumOf(due, 'balance'))}</h3>` + tb([['Client · expo'], ['Handled by'], ['Bill total', 1], ['Received', 1], ['Balance due', 1]],
      due.map(o => `<tr class="click" data-go="project-${o.id}-money">${CE(o)}<td>${esc(o.owner)}</td><td class="r num">${inr(o.total)}</td><td class="r num">${inr(o.received)}</td><td class="r num"><b>${inr(o.balance)}</b></td></tr>`))]; },
    gst: () => { const g = won.filter(o => o.gst > 0); return ['GST — billed and received, by order', tb([['Client · expo'], ['Handled by'], ['GST billed', 1], ['GST received', 1], ['GST pending', 1]],
      g.map(o => `<tr class="click" data-go="project-${o.id}-money">${CE(o)}<td>${esc(o.owner)}</td><td class="r num">${inr2(o.gst)}</td><td class="r num">${inr2(o.gst_received)}</td><td class="r num">${o.gst - o.gst_received > 0.5 ? inr2(o.gst - o.gst_received) : '—'}</td></tr>`),
      `<td colspan="2"><b>Total</b></td><td class="r num"><b>${inr2(sumOf(g, 'gst'))}</b></td><td class="r num"><b>${inr2(sumOf(g, 'gst_received'))}</b></td><td class="r num"><b>${inr2(sumOf(g, 'gst') - sumOf(g, 'gst_received'))}</b></td>`)]; },
    vendor: () => ['Paid to vendors — every payment', tb([['Date'], ['Vendor'], ['For client · expo'], ['Handled by'], ['Mode'], ['Amount', 1]],
      K.vpays.map(x => `<tr class="click" data-go="project-${x.project_id}-money"><td class="num">${fd(x.date)}</td><td><b>${esc(x.vendor)}</b></td><td>${esc(x.company)}<div class="sub">${esc(x.expo)}</div></td><td>${esc(x.owner)}</td><td>${esc(x.mode || '')}</td><td class="r num">${inr(x.amount)}</td></tr>`),
      `<td colspan="5"><b>Total · ${K.vpays.length} payments</b></td><td class="r num"><b>${inr(sumOf(K.vpays, 'amount'))}</b></td>`)],
    exp: () => ['Order expenses and losses', tb([['Date'], ['Type'], ['What'], ['For client · expo'], ['Handled by'], ['Amount', 1]],
      K.exps.map(x => `<tr class="click" data-go="project-${x.project_id}-money"><td class="num">${fd(x.date)}</td><td>${x.kind === 'Loss' ? '<span class="pill p-bad">Loss</span>' : 'Expense'}</td><td>${esc(x.what)}</td><td>${esc(x.company)}<div class="sub">${esc(x.expo)}</div></td><td>${esc(x.owner)}</td><td class="r num">${inr(x.amount)}</td></tr>`),
      `<td colspan="5"><b>Total · expenses ${inr(sumOf(K.exps.filter(x => x.kind !== 'Loss'), 'amount'))} · losses ${inr(sumOf(K.exps.filter(x => x.kind === 'Loss'), 'amount'))}</b></td><td class="r num"><b>${inr(sumOf(K.exps, 'amount'))}</b></td>`)
      + '<p class="sub">Only costs tagged to an order. General office expenses are in Accounts → Books & reports.</p>'],
    profit: () => ['Profit by order — won orders (excl. GST)', tb([['Client · expo'], ['Handled by'], ['Billed excl. GST', 1], ['Vendor', 1], ['Expenses', 1], ['Losses', 1], ['Profit', 1]],
      won.slice().sort((a, b) => b.profit - a.profit).map(o => `<tr class="click" data-go="project-${o.id}-money">${CE(o)}<td>${esc(o.owner)}</td><td class="r num">${inr(o.total - o.gst)}</td><td class="r num">${inr(o.vendor_paid)}</td><td class="r num">${inr(o.expenses)}</td><td class="r num">${inr(o.losses)}</td><td class="r num" style="color:${o.profit < 0 ? 'var(--bad)' : 'inherit'}"><b>${inr(o.profit)}</b></td></tr>`),
      `<td colspan="2"><b>Total</b></td><td class="r num"><b>${inr(sumOf(won, 'total') - sumOf(won, 'gst'))}</b></td><td class="r num"><b>${inr(sumOf(won, 'vendor_paid'))}</b></td><td class="r num"><b>${inr(sumOf(won, 'expenses'))}</b></td><td class="r num"><b>${inr(sumOf(won, 'losses'))}</b></td><td class="r num"><b>${inr(sumOf(won, 'profit'))}</b></td>`)
      + '<p class="sub">Profit uses vendor money actually paid so far.</p>'],
  };
  const showK = k => { view().querySelectorAll('[data-kd]').forEach(x => x.classList.toggle('on', x.dataset.kd === k)); const box = $('#kdet');
    if (!k || !KD[k]) { box.innerHTML = ''; return; } const [title, body] = KD[k]();
    box.innerHTML = `<div class="panel"><div class="ph"><h2>${title}</h2><span class="sub">${f.owner_id ? esc((B.users.find(u => +u.id === +f.owner_id) || {}).name || '') : 'Everyone'}${f.from || f.to ? ` · ${f.from ? fd(f.from) : 'start'} – ${f.to ? fd(f.to) : 'today'}` : ''}</span><button type="button" class="btn link sm" id="kdet-x">Close ✕</button></div>${body}</div>`;
    $('#kdet-x').onclick = () => { C.dashK = ''; showK(''); }; };
  view().querySelectorAll('[data-emp]').forEach(r => r.onclick = () => { C.dash = { ...f, owner_id: String(r.dataset.emp) }; refresh(); window.scrollTo(0, 0); });
  view().querySelectorAll('[data-kd]').forEach(x => x.onclick = () => { C.dashK = C.dashK === x.dataset.kd ? '' : x.dataset.kd; showK(C.dashK); if (C.dashK) $('#kdet').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  showK(C.dashK || '');
  $('#dashf').onsubmit = e => { e.preventDefault(); const fm = new FormData(e.target); C.dash = { from: fm.get('from'), to: fm.get('to'), owner_id: fm.get('owner_id') }; refresh(); };
  if ($('#dashclear')) $('#dashclear').onclick = () => { C.dash = { from: '', to: '', owner_id: '' }; refresh(); };
}

// client row tag: an order is running (won, not completed) / all work done
const cWork = c => +c.ongoing ? `<div><span class="pill c-pill-on">● Ongoing${+c.ongoing > 1 ? ' · ' + c.ongoing : ''}</span>${+c.completed ? ` <span class="pill c-pill-done">✓ ${c.completed} completed</span>` : ''}</div>` : +c.completed ? `<div><span class="pill c-pill-done">✓ Completed${+c.completed > 1 ? ' · ' + c.completed : ''}</span></div>` : '';
// In talks tab: the open enquiry / quoted orders themselves
const cLive = c => (c.live || []).length ? `<div style="margin-top:3px">${c.live.map(x => `${x.id ? `<a href="#project-${x.id}-order" style="text-decoration:none">` : ''}<span class="pill p-${x.status}" style="font-size:11px">${x.kind === 'interior' ? '🏢 ' : ''}${esc(x.status)} · ${esc(x.expo)}${x.total ? ' · ' + inr(x.total) : ''}</span>${x.id ? '</a>' : ''}`).join(' ')}</div>${+c.won ? `<div class="sub" style="font-size:11.5px;margin-top:2px">also ${c.won} order${+c.won > 1 ? 's' : ''} won earlier</div>` : ''}` : '';
function projTable(ps, showOwner, showClient = true) {
  if (!ps || !ps.length) return blank('No orders yet.');
  return `<div class="tw"><table><tr>${showClient ? '<th>Client</th>' : ''}<th>Expo / project</th><th>Dates</th><th class="r">Area</th><th>Status</th>${showOwner ? '<th>Handled by</th>' : ''}<th class="r">Bill total</th><th class="r">Balance</th></tr>
  ${ps.map(p => { const b = p.bill || {}; return `<tr class="click ${p.status === 'won' ? 'c-ongoing' : p.status === 'completed' ? 'c-done' : ''}" data-go="project-${p.id}">${showClient ? `<td>${esc(p.company)}</td>` : ''}<td>${isInt(p) ? '<span class="pill" style="background:#ede9fe;color:#5b21b6;font-size:11px">🏢 Interior</span> ' : ''}${esc(p.expo)}<div class="sub">${esc(p.location || '')}</div></td><td class="num">${fd(p.start_date)}</td><td class="r num">${isInt(p) ? (p.area_sqft ? num(p.area_sqft) + ' sq ft' : '—') + (p.scope ? `<div class="sub">${esc(p.scope)}</div>` : '') : (p.area_sqm ? num(p.area_sqm) + ' sqm' : '—') + (p.space_type ? `<div class="sub">${esc(p.space_type)}</div>` : '')}</td><td>${pill(p.status)}</td>${showOwner ? `<td>${esc(p.owner || userName(p.owner_id))}</td>` : ''}<td class="r num">${b.base ? inr(b.total) : '—'}</td><td class="r num">${b.base ? inr(b.balance) : '—'}</td></tr>`; }).join('')}</table></div>`;
}

// ---------- CLIENTS ----------
routes.clients = async () => {
  const qv = C.cq || '', ow = isAdmin() ? (C.cown || '') : '', every = !isAdmin() && C.cscope !== 'mine';
  const kind = C.ckind || 'won';
  const d = await api('clients', { q: qv, owner_id: ow, all: every ? 1 : '', kind }), n = d.counts;
  const KT = [['won', 'Converted', 'won an order'], ['open', 'In talks (enquiry / quoted)', 'has an enquiry or quote still open (even if another order was won)'], ['lost', 'Lost', 'all orders rejected'], ['none', 'No orders yet', 'contacts only'], ['all', 'All', '']];
  const mine = d.clients.filter(c => !c.locked);
  const tot = mine.reduce((a, c) => (a.b += +c.business || 0, a.o += +c.due || +c.outstanding || 0, a), { b: 0, o: 0 });
  const showOwner = isAdmin() || every;
  view().innerHTML = `
  <div class="head"><div><h1>${isAdmin() ? 'All clients' : every ? 'All company clients' : 'My clients'}</h1><p>${n.won} converted client${n.won === 1 ? '' : 's'} · ${n.all} in total${ow ? ` handled by ${esc((B.users.find(u => +u.id === +ow) || {}).name || '')}` : ''}${qv ? ` matching “${esc(qv)}”` : ''}${ow ? ` · business ${inr(tot.b)} · outstanding ${inr(tot.o)}` : ''}${every ? ` · ${mine.length} handled by you` : ''}</p></div>
   <div class="row">${isAdmin() ? `<select id="cown" aria-label="Handled by" style="min-width:200px"><option value="">All sales people</option>${B.users.filter(u => +u.active && (u.role === 'admin' || (B.dept_modules || {})[u.department] === 'records')).map(u => `<option value="${u.id}" ${+ow === +u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>`
     : `<div class="seg" role="group"><button class="btn ${every ? '' : 'ghost'} sm" data-cscope="all">All clients</button><button class="btn ${every ? 'ghost' : ''} sm" data-cscope="mine">Only mine</button></div>`}<input id="cq" placeholder="Search company, person, city${every ? '' : ', phone'}" value="${esc(qv)}" style="min-width:260px">${isAdmin() ? '<a class="btn ghost" href="#dupes">Find duplicates</a>' : ''}<a class="btn" href="#newclient">+ New client</a></div></div>
  ${every ? '<p class="sub" style="margin:-6px 0 10px">🔒 Clients handled by others show only the name, city and who handles them. Their details, orders and payments are visible only to that person and admin.</p>' : ''}
  <div class="row sub" style="gap:14px;margin-bottom:8px;font-size:12.5px"><span><span class="pill c-pill-on">● Ongoing</span> order won, work in progress</span><span><span class="pill c-pill-done">✓ Completed</span> all won orders completed</span><span><span class="pill" style="background:#fee2e2;color:#991b1b;font-size:11px">⛔ Do not quote</span> whole row red</span></div>
  <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:10px">${KT.map(([k, l, h]) => `<button type="button" class="btn sm ${kind === k ? '' : 'ghost'}" data-ckind="${k}" title="${esc(h)}">${l} <span style="opacity:.75">${n[k]}</span></button>`).join('')}</div>
  ${kind !== 'all' && qv && !d.clients.length && n.all ? `<div class="inset" style="margin-bottom:10px">No match under <b>${KT.find(x => x[0] === kind)[1]}</b>, but ${n.all} match${n.all === 1 ? '' : 'es'} elsewhere — <button type="button" class="btn link" data-ckind="all">show all matches</button></div>` : ''}
  ${kind === 'none' ? `<p class="sub" style="margin:-2px 0 10px">These have no order yet — they are really contacts. They also appear in <a href="#contacts">Contacts</a>. Once an order is won for one, it moves to <b>Converted</b> by itself.</p>` : ''}
  ${d.capped ? `<p class="sub" style="margin:-2px 0 10px">Showing the first ${d.capped} — type in the search box to find others.</p>` : ''}
  ${kind === 'open' && mine.length ? `<div class="panel" id="bulklost" style="background:#fff7f7;border-color:#fecaca"><div class="row" style="gap:10px;align-items:flex-end;flex-wrap:wrap">
    <div><b>Mark as lost</b><div class="sub">Tick clients below (or tick the box in the heading to select all on this list), then:</div></div>
    <label class="f">Rejected by<select id="bl-by"><option value="client">Client</option><option value="us">Zest (we declined)</option></select></label>
    <label class="f" style="min-width:220px">Reason *<select id="bl-reason"><option value="">Pick reason</option>${B.reasons.map(r => `<option>${esc(r.label)}</option>`).join('')}</select></label>
    <label class="f" style="flex:1;min-width:180px">Note (optional)<input id="bl-note" placeholder="e.g. went with another fabricator"></label>
    <button class="btn" id="bl-go" style="background:#b91c1c" disabled>Mark 0 as lost</button></div></div>` : ''}
  <div class="panel">${d.clients.length ? `<div class="tw"><table><tr>${kind === 'open' && mine.length ? '<th style="width:30px"><input type="checkbox" id="bl-all" title="Select all on this list" style="width:auto"></th>' : ''}<th>Company</th><th>Contact</th><th>City</th>${showOwner ? '<th>Handled by</th>' : ''}<th class="r">Won / orders</th><th class="r">Business</th><th class="r">Outstanding</th></tr>
  ${d.clients.map(c => c.locked
    ? `<tr class="locked${+c.dnq ? ' c-dnq' : ''}" title="Handled by ${esc(c.owner)} — only they and admin can open it" style="opacity:.75">${kind === 'open' && mine.length ? '<td></td>' : ''}<td><b>${esc(c.company)}</b> <span aria-label="locked">🔒</span>${kind === 'open' ? cLive(c) : cWork(c)}${+c.dnq ? '<div class="dnq">⛔ DO NOT QUOTE</div>' : ''}</td><td>${esc(c.person || '')}<div class="sub">${esc(c.designation || '')}</div></td><td>${esc(c.city || '')}</td><td>${esc(c.owner)}</td><td class="r sub">—</td><td class="r sub">—</td><td class="r sub">—</td></tr>`
    : `<tr class="click ${+c.dnq ? 'c-dnq' : kind === 'open' ? '' : +c.ongoing ? 'c-ongoing' : +c.completed ? 'c-done' : ''}" data-go="client-${c.id}">${kind === 'open' && mine.length ? `<td><input type="checkbox" class="bl-c" value="${c.id}" style="width:auto"></td>` : ''}<td><b>${esc(c.company)}</b>${kind === 'open' ? cLive(c) : cWork(c)}${+c.dnq ? '<div class="dnq">⛔ DO NOT QUOTE</div>' : ''}</td><td>${esc(c.person || '')}<div class="sub">${esc(c.designation || '')}</div></td><td>${esc(c.city || '')}</td>${showOwner ? `<td>${isAdmin() ? esc(c.owner) : '<b>You</b>'}</td>` : ''}<td class="r num">${c.won} / ${c.orders}</td><td class="r num">${inr(c.business)}</td>
  <td class="r num">${+c.due > 0 ? `<b>${inr(c.due)}</b>` : inr(0)}</td></tr>`).join('')}
  ${mine.length ? `<tr style="background:var(--navy,#14205a);color:#fff"><td colspan="${(showOwner ? 4 : 3) + (kind === 'open' ? 1 : 0)}" style="color:#fff"><b>Total</b> <span style="opacity:.8">· ${mine.length} client${mine.length === 1 ? '' : 's'} in this view</span>
      <div style="opacity:.85;font-size:12px;margin-top:2px">Received so far: <b>${inr(tot.b - tot.o)}</b>${tot.b ? ` (${Math.round((tot.b - tot.o) / tot.b * 100)}%)` : ''}</div></td>
     <td class="r num" style="color:#fff">${mine.reduce((a, c) => a + (+c.won || 0), 0)} / ${mine.reduce((a, c) => a + (+c.orders || 0), 0)}</td>
     <td class="r num" style="color:#fff"><b>${inr(tot.b)}</b><div style="opacity:.8;font-size:11px">business</div></td><td class="r num" style="color:#ffd166"><b>${inr(tot.o)}</b><div style="opacity:.8;font-size:11px;color:#fff">outstanding</div></td></tr>` : ''}
  </table></div>` : blank(qv ? 'No client matches that search.' : kind === 'won' ? 'No converted clients here yet.' : kind === 'open' ? 'No clients with orders in progress.' : kind === 'none' ? 'Every client here has at least one order.' : 'No clients yet. Add your first one.', kind === 'all' ? '<a class="btn sm" href="#newclient">+ New client</a>' : '')}</div>`;
  if ($('#cown')) $('#cown').onchange = e => { C.cown = e.target.value; refresh(); };
  view().querySelectorAll('[data-cscope]').forEach(b => b.onclick = () => { C.cscope = b.dataset.cscope; refresh(); });
  view().querySelectorAll('[data-ckind]').forEach(b => b.onclick = () => { C.ckind = b.dataset.ckind; refresh(); });
  if ($('#bl-go')) {   // bulk "mark as lost"
    const boxes = () => [...view().querySelectorAll('.bl-c')], picked = () => boxes().filter(x => x.checked).map(x => +x.value);
    const upd = () => { const n = picked().length; $('#bl-go').disabled = !n; $('#bl-go').textContent = `Mark ${n} as lost`; $('#bl-all').checked = !!n && n === boxes().length; };
    boxes().forEach(x => x.onchange = upd); $('#bl-all').onchange = e => { boxes().forEach(x => { x.checked = e.target.checked; }); upd(); };
    $('#bl-go').onclick = async () => { const ids = picked(), reason = $('#bl-reason').value; if (!reason) return toast('Pick a reason first.', true);
      if (!confirm(`Mark the open orders (enquiry / quoted) of ${ids.length} client${ids.length > 1 ? 's' : ''} as LOST — rejected by ${$('#bl-by').value === 'us' ? 'Zest' : 'client'}, reason “${reason}”?\n\nWon and completed orders are not touched. Each order can still be reopened from its Quote tab.`)) return;
      const r = await act(() => api('clients_mark_lost', { ids, reason, rejected_by: $('#bl-by').value, note: $('#bl-note').value })).catch(() => null);
      if (r) { toast(`${r.orders} order${r.orders === 1 ? '' : 's'} of ${r.clients} client${r.clients === 1 ? '' : 's'} moved to Lost`); refresh(); } };
  }
  view().querySelectorAll('tr.locked').forEach(r => r.onclick = () => toast(r.title, true));
  let t; $('#cq').oninput = e => { clearTimeout(t); t = setTimeout(() => { C.cq = e.target.value.trim(); refresh().then(() => { const i = $('#cq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 350); };
};

routes.dnq = async () => {
  const d = await api('clients', { dnq: 1 });
  view().innerHTML = `<div class="head"><div><h1>Do-not-quote list</h1><p>Everyone sees a red alert when they type a matching company, email or phone.</p></div></div>
  <div class="panel">${d.clients.length ? `<div class="tw"><table><tr><th>Company</th><th>Since</th><th>Reason</th><th>Note</th><th>Flagged by</th><th>Handled by</th></tr>${d.clients.map(c => `<tr class="click" data-go="client-${c.id}"><td><b>${esc(c.company)}</b></td><td class="num">${fd(c.dnq_on)}</td><td>${esc(c.dnq_reason)}</td><td>${esc(c.dnq_note || '')}</td><td>${esc(c.dnq_by || '')}</td><td>${esc(c.owner)}</td></tr>`).join('')}</table></div>` : blank('No client is flagged.')}</div>`;
};

// ---------- sales / admin: import many clients (and their first expo order) from an Excel / CSV sheet ----------
const CIMP_F = [['company', 'Company name *', 'companyname|company|organisation|organization|firm|exhibitor|brand|clientname|client'], ['person', 'Contact person', 'contactperson|person|contactname|contact|name|fullname'], ['designation', 'Designation', 'designation|title|jobtitle|position'],
  ['phone', 'Phone', 'phone|mobile|mobileno|mobilenumber|phoneno|phonenumber|contactno|contactnumber|cell|whatsapp|tel|telephone|mob'], ['email', 'Email', 'email|emailid|emailaddress|mail|mailid'], ['city', 'City', 'city|town'],
  ['location', 'Address', 'address|companyaddress|location|companylocation|officeaddress'], ['gst_no', 'GSTIN', 'gstin|gst|gstno|gstnumber'], ['notes', 'Notes', 'notes|note|remarks|remark|comments|comment'],
  ['expo', 'Expo name', 'exponame|expo|exhibition|event|show'], ['expo_city', 'Expo city', 'expocity|expolocation|venue|expovenue'], ['start_date', 'Expo start date', 'expostartdate|startdate|expodate|eventdate|date'],
  ['area_sqm', 'Area (sqm)', 'areasqm|area|sqm|size|stallsize'], ['stall_no', 'Stall no', 'stallno|stall|boothno|booth|standno|hall'], ['space_type', 'Space type', 'spacetype|type|bareorshell'], ['sides_open', 'Sides open', 'sidesopen|sides|opensides']];
function cimpGuess(headers) {
  const map = {}, used = new Set(), H = headers.map(impNorm);
  for (const pass of [0, 1]) for (const [k, , syn] of CIMP_F) { if (map[k] !== undefined) continue; const S = syn.split('|');
    const i = H.findIndex((h, j) => !used.has(j) && h && (pass ? S.some(x => x.length > 3 && h.includes(x)) : S.includes(h))); if (i >= 0) { map[k] = i; used.add(i); } }
  return map;
}
const cimpRow = (I, r) => { const o = { _row: r.n }; CIMP_F.forEach(([k]) => { const j = I.map[k]; if (j !== undefined && j !== '') o[k] = r.c[j] || ''; }); return o; };
function cimpPanel(I) {
  const owner = isAdmin() ? `<label class="f">Handled by<select data-cimp="owner_id">${B.users.filter(u => +u.active).map(u => `<option value="${u.id}" ${+u.id === +(I.owner_id || B.me.id) ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : '';
  let body;
  if (I.step === 'done') {
    const R = I.res;
    body = `<div class="alert ${R.added ? '' : 'warn'}"><b>${R.added} new client${R.added === 1 ? '' : 's'} added${R.orders ? ` · ${R.orders} expo order${R.orders === 1 ? '' : 's'} created` : ''}</b><span class="m">${R.skipped.length ? `${R.skipped.length} row${R.skipped.length === 1 ? '' : 's'} skipped.` : 'Nothing skipped.'}</span></div>
     ${R.skipped.length ? `<div class="tw" style="margin-top:8px;max-height:240px;overflow:auto"><table><tr><th>Sheet row</th><th>Why skipped</th></tr>${R.skipped.slice(0, 300).map(x => `<tr><td class="num">${x.row}</td><td>${esc(x.why)}</td></tr>`).join('')}</table></div>` : ''}
     <div class="row" style="margin-top:10px"><a class="btn sm" href="#clients">Open All clients</a><button class="btn ghost sm" data-cimpx="again">Import another file</button><button class="btn link" data-cimpx="close">Close</button></div>`;
  } else if (I.step === 'map') {
    const prev = I.rows.slice(0, 5).map(r => cimpRow(I, r)), F = CIMP_F.filter(([k]) => I.map[k] !== undefined && I.map[k] !== '');
    const opt = k => `<option value="">— not in sheet —</option>${I.headers.map((h, j) => `<option value="${j}" ${I.map[k] !== undefined && I.map[k] !== '' && +I.map[k] === j ? 'selected' : ''}>${impCol(j)}: ${esc(h || '(no heading)')}</option>`).join('')}`;
    body = `<div class="sub" style="margin-bottom:8px"><b>${esc(I.name)}</b> · ${I.rows.length} row${I.rows.length === 1 ? '' : 's'} found. Check which column goes where — the CRM has guessed from the headings.</div>
     ${owner ? `<div class="grid g3">${owner}</div>` : ''}
     <div class="grid g3" style="margin-top:10px">${CIMP_F.map(([k, l]) => `<label class="f">${l}<select data-cimpmap="${k}">${opt(k)}</select></label>`).join('')}</div>
     <h3 style="margin-top:12px">Preview — first ${prev.length} rows</h3>${F.length ? `<div class="tw"><table><tr>${F.map(([, l]) => `<th>${l.replace(' *', '')}</th>`).join('')}</tr>${prev.map(o => `<tr>${F.map(([k]) => `<td>${esc(o[k] || '')}</td>`).join('')}</tr>`).join('')}</table></div>` : ''}
     <p class="sub">Rows with an expo name create an expo order. More than one expo for a client: one row per expo with the same company name. A client already in the CRM is not added again — only the new expo orders on its rows are added.</p>
     <div class="row" style="margin-top:10px"><button class="btn" data-cimpx="go">Import ${I.rows.length} client${I.rows.length === 1 ? '' : 's'}</button><button class="btn ghost sm" data-cimpx="again">Choose another file</button><button class="btn link" data-cimpx="close">Cancel</button><span class="sub" id="cimp-prog"></span></div>`;
  } else {
    body = `<p class="sub" style="margin-top:0">Add many clients at once from an Excel (.xlsx) or CSV file — one client per row, column names in the first row. Easiest: download the template, fill it, and upload it here.</p>
     <div class="grid g3">${owner}<label class="f">Excel / CSV file *<input type="file" id="cimp-file" accept=".xlsx,.xlsm,.xls,.csv"></label></div><span class="sub" id="cimp-prog"></span>
     <div class="row" style="margin-top:10px"><a class="btn ghost sm" href="client_template.php">⬇ Download the Excel template</a><button class="btn link" data-cimpx="close">Cancel</button></div>`;
  }
  return `<div class="panel" id="cimppanel"><h2>Import clients from Excel</h2>${body}</div>`;
}
function cimpWire() {
  const P = $('#cimppanel'); if (!P) return; const I = C.cimp;
  P.querySelectorAll('[data-cimp]').forEach(el => el.addEventListener('change', () => { I[el.dataset.cimp] = el.value; }));
  P.querySelectorAll('[data-cimpmap]').forEach(el => el.addEventListener('change', () => { I.map[el.dataset.cimpmap] = el.value === '' ? '' : +el.value; refresh(); }));
  const fi = $('#cimp-file'); if (fi) fi.onchange = async () => {
    const file = fi.files[0]; if (!file) return; $('#cimp-prog').textContent = 'Reading the file…';
    try { const r = await impRead(file); if (!r.rows.length) throw new Error('No rows found under the headings.'); Object.assign(I, r, { step: 'map', map: cimpGuess(r.headers) }); refresh(); }
    catch (e) { $('#cimp-prog').textContent = ''; toast(e.message || 'Could not read this file', true); }
  };
  P.querySelectorAll('[data-cimpx]').forEach(b => b.onclick = async () => {
    const x = b.dataset.cimpx;
    if (x === 'close') { C.cimp = null; return refresh(); }
    if (x === 'again') { C.cimp = { step: 'file', owner_id: I.owner_id }; return refresh(); }
    if (I.map.company === undefined || I.map.company === '') return toast('Pick the Company name column', true);
    b.disabled = true; const all = I.rows.map(r => cimpRow(I, r)), R = { added: 0, orders: 0, skipped: [] };
    try {
      for (let i = 0; i < all.length; i += 250) {
        $('#cimp-prog').textContent = `Saving ${Math.min(i + 250, all.length)} of ${all.length}…`;
        const r = await api('client_import', { owner_id: I.owner_id || '', rows: all.slice(i, i + 250) });
        R.added += r.added; R.orders += r.orders; R.skipped.push(...r.skipped);
      }
      Object.assign(I, { step: 'done', res: R }); toast(`${R.added} clients imported`); reboot().catch(() => {}); refresh();
    } catch (e) { b.disabled = false; $('#cimp-prog').textContent = `Stopped: ${e.message}. ${R.added} were saved before this.`; }
  });
}
routes.newclient = async () => {
  const n = newClient || (newClient = { company: '', email: '', phone: '', person: '', designation: '', city: '', location: '', gst_no: '', notes: '', owner_id: '', contacts: [], cards: [], briefs: [], gstcert: [], expo: { expo: '', location: '', start_date: '', area_sqm: '', space_type: '', sides_open: '', stall_no: '' } });
  const F = (k, l, t = 'text') => `<label class="f">${l}<input data-nc="${k}" type="${t}" value="${esc(n[k])}"></label>`;
  view().innerHTML = `
  ${n.ref_id ? '<div class="alert"><b>From a referral lead</b><span class="m">Saving this client marks the referral as “added as client”. Add the expo details if you have them.</span></div>' : ''}
  <div class="head"><div><h1>New client</h1><p>${handsOver() ? 'Add a client you found and hand it to a sales person. They see it on their dashboard straight away.' : ''} As you type the company, email or phone, the CRM checks every past record, including other employees' clients.</p></div>${B.records ? '<button class="btn ghost" id="cimp-open">⬆ Import clients from Excel</button>' : ''}</div>
  ${C.cimp ? cimpPanel(C.cimp) : ''}
  <div class="panel"><h2>Client details</h2>
   <div class="grid">${F('company', 'Company name *')}${F('email', 'Email', 'email')}${F('phone', 'Phone', 'tel')}${F('person', 'Contact person')}${F('designation', 'Designation')}${F('city', 'City')}${gstF(`<input data-nc="gst_no" value="${esc(n.gst_no)}" maxlength="15" style="text-transform:uppercase">`)}
   ${handsOver() ? `<label class="f">Hand to sales person *<select data-nc="owner_id"><option value="">Pick who takes this client</option>${(B.handover || []).map(u => `<option value="${u.id}" ${+n.owner_id === +u.id ? 'selected' : ''}>${esc(u.name)}${u.role === 'admin' ? ' (admin)' : u.designation ? ' · ' + esc(u.designation) : ''}</option>`).join('')}</select></label>` : ''}
   ${isAdmin() ? `<label class="f">Handled by<select data-nc="owner_id"><option value="">Me</option>${B.users.filter(u => +u.active).map(u => `<option value="${u.id}" ${+n.owner_id === +u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : ''}</div>
   <div class="grid" style="margin-top:12px"><label class="f">Company location / address<textarea data-nc="location">${esc(n.location)}</textarea></label><label class="f">Notes<textarea data-nc="notes">${esc(n.notes)}</textarea></label></div>
   ${handsOver() ? '' : `<div class="row" style="margin-top:12px"><span class="sub"><b>GST certificate</b></span><label class="up">⬆ Upload GST certificate (PDF / image)<input type="file" id="nc-gst" accept=".pdf,.jpg,.jpeg,.png,.webp"></label>${n.gstcert.map(f => `<span class="chip">📎 <span>${esc(f.name)}</span></span>`).join('')}</div>`}
   <div style="margin-top:12px">${profileBtns('new')}<div class="sub" style="margin-top:4px">Fill the phone / email above, then send. WhatsApp opens the client's chat (WhatsApp Web on a computer); email opens your mail app.</div></div>
   <div id="dup" style="margin-top:12px"></div>
  </div>
  <div class="panel"><h2>Expo enquiry</h2><p class="sub" style="margin-top:0">The expo this client is talking to us about. This creates their first expo order.</p>
   <div class="grid g3">${[['expo', 'Expo name *'], ['location', 'Expo location / city'], ['start_date', 'Expo start date', 'date'], ['area_sqm', 'Area chosen (sqm)', 'number'], ['stall_no', 'Stall no.']].map(([k, l, t]) => `<label class="f">${l}<input data-nce="${k}" type="${t || 'text'}" value="${esc(n.expo[k])}"></label>`).join('')}
   <label class="f">No. of sides open<select data-nce="sides_open"><option value="">Select</option>${[1, 2, 3, 4].map(k => `<option value="${k}" ${+n.expo.sides_open === k ? 'selected' : ''}>${SIDES[k]}</option>`).join('')}</select></label>
   <label class="f">Space type<select data-nce="space_type"><option value="">Select</option>${['Bare space', 'Shell scheme'].map(o => `<option ${n.expo.space_type === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label></div></div>
  <div class="panel"><div class="ph"><h2>Others involved in the deal</h2><button class="btn ghost sm" id="nc-addc">+ Add person</button></div>
   ${n.contacts.length ? n.contacts.map((o, i) => `<div class="grid g3" style="margin-bottom:8px">${['name', 'designation', 'phone', 'email'].map(k => `<label class="f">${cap(k)}<input data-ncc="${i}" data-k="${k}" value="${esc(o[k])}"></label>`).join('')}</div>`).join('') : '<div class="sub">Purchase head, director, consultant — anyone else in the decision.</div>'}
  </div>
  ${handsOver() ? '' : `<div class="panel"><h2>Client brief / requirements</h2><p class="sub" style="margin-top:0">Upload the brief the customer gave — PDF, image, Word, Excel or PowerPoint.</p><div class="row"><label class="up">⬆ Upload brief<input type="file" multiple id="nc-brief" accept=".pdf,.jpg,.jpeg,.png,.doc,.docx,.xls,.xlsx,.ppt,.pptx"></label>${n.briefs.map(f => `<span class="chip">📎 <span>${esc(f.name)}</span></span>`).join('')}</div></div>
  <div class="panel"><h2>Business cards</h2><div class="row"><label class="up">⬆ Add business card (photo / PDF)<input type="file" multiple id="nc-cards" accept=".jpg,.jpeg,.png,.webp,.heic,.pdf"></label>${n.cards.map(f => `<span class="chip">📎 <span>${esc(f.name)}</span></span>`).join('')}</div></div>`}
  <div class="row"><button class="btn" id="nc-save">${handsOver() ? 'Save & hand over' : 'Save client'}</button><a class="btn ghost" href="${handsOver() ? '#home' : '#clients'}">Cancel</a></div>
  ${handsOver() ? '<div class="panel" id="myhand" style="margin-top:16px"><h2>Clients you added</h2><div class="sub">Loading…</div></div>' : ''}`;
  if ($('#cimp-open')) $('#cimp-open').onclick = () => { C.cimp = C.cimp ? null : { step: 'file' }; refresh(); };
  cimpWire();
  dupCheck();
  if (handsOver()) api('my_handovers').then(d => { const el = $('#myhand'); if (el) el.innerHTML = `<h2>Clients you added</h2>${d.rows.length ? `<div class="tw"><table><tr><th>Added</th><th>Company</th><th>Contact</th><th>City</th><th>Handed to</th></tr>${d.rows.map(r => `<tr><td class="num">${fd(r.created_at)}</td><td><b>${esc(r.company)}</b></td><td>${esc(r.person || '')}<div class="sub">${esc(r.phone || '')}</div></td><td>${esc(r.city || '')}</td><td>${esc(r.owner)} ${waBtn(phoneOf(r.owner_id), `Hi ${(r.owner || '').split(' ')[0]}, I have added a new client for you in the CRM: ${r.company}${r.person ? ', ' + r.person : ''}${r.phone ? ' — ' + r.phone : ''}${r.city ? ' (' + r.city + ')' : ''}.\n${crmLink('#refs')}`, 'Notify')}</td></tr>`).join('')}</table></div>` : '<div class="sub">None yet.</div>'}`; }).catch(() => {});
};
let dupT;
function dupCheck() {
  clearTimeout(dupT);
  dupT = setTimeout(async () => {
    const box = $('#dup'); if (!box || !newClient) return;
    const { company, email, phone } = newClient;
    if ((company || '').trim().length < 3 && !email && (phone || '').replace(/\D/g, '').length < 10) { box.innerHTML = ''; return; }
    const d = await api('dup', { company, email, phone }).catch(() => ({ matches: [] }));
    box.innerHTML = d.matches.map(m => +m.dnq
      ? `<div class="alert bad"><b>⛔ Do not quote — ${esc(m.company)}</b><span class="m">Flagged on ${fd(m.dnq_on)} by ${esc(m.dnq_by)} · Reason: <b>${esc(m.dnq_reason)}</b>${m.dnq_note ? '<br>' + esc(m.dnq_note) : ''}</span><span class="m sub">Handled earlier by ${esc(m.owner)}. Speak to admin before replying.</span></div>`
      : `<div class="alert warn"><b>Already in the CRM — ${esc(m.company)}</b><span class="m">Handled by ${esc(m.owner)} · ${m.orders} order(s)${m.last ? ` · last: ${esc(m.last.expo)} (${esc(m.last.status)})` : ''}. ${m.mine ? `<a href="#client-${m.id}">Open this client →</a>` : 'Check with them before adding a duplicate.'}</span></div>`).join('<div style="height:8px"></div>');
  }, 300);
}

// ---------- duplicate clients (admin) ----------
routes.dupes = async () => {
  const d = await api('client_dupes');
  view().innerHTML = `<div class="head"><div><a href="#clients" class="sub">← All clients</a><h1>Duplicate clients</h1><p>Entries that look like the same company — same name (ignoring Pvt Ltd, spaces, dots), same phone, same email or same GST number.</p></div></div>
  ${d.groups.length ? d.groups.map((g, gi) => { const best = g.reduce((a, x) => (x.orders > a.orders || (x.orders === a.orders && x.contacts > a.contacts)) ? x : a, g[0]);
    return `<div class="panel dupg" data-g="${gi}"><p class="sub" style="margin-top:0">Tick the entry to <b>keep</b>. The others are merged into it — orders, payments, contacts, files, invoices and ledger move over, then the extra entry is removed.</p>
    <div class="tw"><table><tr><th>Keep</th><th>Company</th><th>Contact</th><th>City</th><th>Handled by</th><th class="r">Won / orders</th><th class="r">Received</th><th>Added</th></tr>
    ${g.map(c => `<tr><td><input type="radio" name="keep${gi}" value="${c.id}" ${+c.id === +best.id ? 'checked' : ''}></td><td><a href="#client-${c.id}"><b>${esc(c.company)}</b></a>${+c.dnq ? ' <span class="pill p-bad">do not quote</span>' : ''}</td><td>${esc(c.person || '')}<div class="sub">${esc(c.phone || '')}${c.email ? ' · ' + esc(c.email) : ''}</div></td><td>${esc(c.city || '')}</td><td>${esc(c.owner)}</td><td class="r num">${c.won} / ${c.orders}</td><td class="r num">${inr(c.received)}</td><td class="num">${fd(String(c.created_at).slice(0, 10))}</td></tr>`).join('')}</table></div>
    <div class="row" style="margin-top:8px"><button class="btn" data-dmerge="${gi}">Merge into the ticked one</button><button class="btn link" data-dskip="${gi}">Not duplicates — hide</button></div><div class="dok"></div></div>`; }).join('')
    : '<div class="panel"><p>✅ No duplicate clients found.</p></div>'}`;
  let hidden = []; try { hidden = JSON.parse(localStorage.getItem('zcrm-dupskip') || '[]'); } catch (e) {}
  const key = g => g.map(c => +c.id).sort((a, b) => a - b).join('-');
  view().querySelectorAll('.dupg').forEach(el => { if (hidden.includes(key(d.groups[+el.dataset.g]))) el.hidden = true; });
  view().querySelectorAll('[data-dskip]').forEach(b => b.onclick = () => { hidden.push(key(d.groups[+b.dataset.dskip])); try { localStorage.setItem('zcrm-dupskip', JSON.stringify(hidden)); } catch (e) {} b.closest('.dupg').hidden = true; });
  view().querySelectorAll('[data-dmerge]').forEach(b => b.onclick = () => { const gi = +b.dataset.dmerge, g = d.groups[gi], box = b.closest('.dupg');
    const keep = +box.querySelector(`[name=keep${gi}]:checked`).value, k = g.find(c => +c.id === keep), others = g.filter(c => +c.id !== keep);
    box.querySelector('.dok').innerHTML = `<div class="warnbox" style="margin-top:10px">Keep <b>${esc(k.company)}</b>${k.city ? ' (' + esc(k.city) + ')' : ''} and merge ${others.length} other entr${others.length > 1 ? 'ies' : 'y'} into it? This cannot be undone.<div class="row" style="margin-top:8px"><button class="btn danger">Yes, merge</button></div></div>`;
    box.querySelector('.dok .btn').onclick = async () => { for (const o of others) await act(() => api('client_merge', { keep, dup: o.id })); toast('Merged'); refresh(); }; });
};

routes.client = async ({ id }) => {
  const { client: c } = await api('client', { id });
  C.client = c;
  const won = c.projects.filter(p => ['won', 'completed'].includes(p.status));
  const T = won.reduce((a, p) => (a.t += p.bill.total, a.r += p.bill.received, a.b += p.bill.balance, a), { t: 0, r: 0, b: 0 });
  const edit = C.editClient === c.id;
  const F = (k, l, t = 'text') => `<label class="f">${l}<input name="${k}" type="${t}" value="${esc(c[k])}"></label>`;
  view().innerHTML = `
  <div class="head"><div><div class="crumb"><a href="#clients">← Clients</a></div><h1>${esc(c.company)}</h1><p>${esc(c.city || '')}${c.city ? ' · ' : ''}handled by ${esc(c.owner)}</p></div>
   <div class="row">${isAdmin() ? '<button class="btn link" id="client-del">Delete client</button><button class="btn ghost" id="merge-open">Merge duplicate</button>' : ''}<a class="btn ghost" href="ledger.php?client=${c.id}" target="_blank" rel="noopener">Ledger</a>${+c.dnq || !isAdmin() ? '' : '<button class="btn ghost" id="dnq-open">Mark “Do not quote”</button>'}<button class="btn" id="np-open">+ New order</button></div></div>
  ${+c.dnq ? `<div class="alert bad"><b>⛔ Do not quote</b><span class="m">Since ${fd(c.dnq_on)} · ${esc(c.dnq_reason)}${c.dnq_note ? ' — ' + esc(c.dnq_note) : ''} · flagged by ${esc(c.dnq_by)}</span>${isAdmin() ? '<div><button class="btn sm ghost" id="dnq-off">Remove flag</button></div>' : ''}</div>` : ''}
  <div id="dnq-form"></div><div id="merge-form"></div>
  <form class="panel" id="np-form" hidden><h3>New order</h3>
   <div class="row" style="gap:10px;margin-bottom:12px"><label class="chipsel"><input type="radio" name="kind" value="expo" checked> 🎪 Expo stall</label><label class="chipsel"><input type="radio" name="kind" value="interior"> 🏢 Commercial interior</label></div>
   <div class="grid g3" id="np-int" hidden><label class="f">Project name *<input name="i_expo" placeholder="e.g. Mumbai showroom fit-out"></label><label class="f">City *<input name="i_location"></label><label class="f">Type of space<select name="scope"><option value="">Select</option>${SCOPES.map(o => `<option>${o}</option>`).join('')}</select></label>
    <label class="f">Area (sq ft)<input type="number" step="0.01" name="area_sqft"></label><label class="f">Work start date<input type="date" name="i_start_date"></label><label class="f">Target completion date<input type="date" name="end_date"></label><label class="f wide">Site address<input name="site_address"></label></div>
   <div id="np-expo"><div class="grid g3"><label class="f">Expo name *<input name="expo" required></label><label class="f">Location<input name="location"></label><label class="f">Start date<input type="date" name="start_date"></label><label class="f">Area chosen (sqm)<input type="number" step="0.01" name="area_sqm"></label><label class="f">Space type<select name="space_type"><option value="">Select</option><option>Bare space</option><option>Shell scheme</option></select></label><label class="f">No. of sides open<select name="sides_open"><option value="">Select</option>${[1, 2, 3, 4].map(k => `<option value="${k}">${SIDES[k]}</option>`).join('')}</select></label><label class="f">Stall no.<input name="stall_no"></label></div></div><div class="row" style="margin-top:10px"><button class="btn">Create order</button><button type="button" class="btn ghost" id="np-cancel">Cancel</button></div></form>
  <div class="kpis"><div class="kpi"><span>Orders</span><b>${won.length} won / ${c.projects.length}</b></div><div class="kpi hl"><span>Total business</span><b>${inr(T.t)}</b></div><div class="kpi"><span>Received</span><b>${inr(T.r)}</b></div><div class="kpi"><span>Outstanding</span><b style="color:${T.b > 0.5 ? 'var(--bad)' : 'var(--ok)'}">${inr(T.b)}</b></div></div>
  <div class="panel"><h2>Orders</h2>${projTable(c.projects.map(p => ({ ...p, company: c.company })), isAdmin(), false)}</div>
  <div class="grid">
   <div class="panel"><div class="ph"><h3>Client details</h3>${edit ? '' : '<button class="btn ghost sm" id="ce-open">Edit</button>'}</div>
    ${edit ? `<form id="ce-form"><div class="grid g3">${F('company', 'Company name')}${F('email', 'Email', 'email')}${F('phone', 'Phone')}${F('person', 'Contact person')}${F('designation', 'Designation')}${F('city', 'City')}${gstF(`<input name="gst_no" value="${esc(c.gst_no || '')}" maxlength="15" style="text-transform:uppercase">`)}</div>
      <div class="grid" style="margin-top:10px"><label class="f">Location / address<textarea name="location">${esc(c.location)}</textarea></label><label class="f">Notes<textarea name="notes">${esc(c.notes)}</textarea></label></div>
      ${isAdmin() ? `<div class="grid g3" style="margin-top:10px"><label class="f">Handled by<select name="owner_id">${B.users.filter(u => +u.active).map(u => `<option value="${u.id}" ${+u.id === +c.owner_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label><label class="row sub" style="align-self:end"><input type="checkbox" name="move_orders" checked> Move their orders too</label></div>` : ''}
      <div class="row" style="margin-top:10px"><button class="btn">Save</button><button type="button" class="btn ghost" id="ce-cancel">Cancel</button></div></form>`
    : `<div>${esc(c.person || '—')}${c.designation ? ' · ' + esc(c.designation) : ''}</div><div class="sub">${esc(c.email || '')}${c.email && c.phone ? ' · ' : ''}${esc(c.phone || '')}</div>${c.phone ? `<div style="margin:6px 0">${waBtn(c.phone, `Dear ${c.person || 'Sir / Madam'}, greetings from Zest Exhibitions. `, 'WhatsApp ' + (c.person ? c.person.split(' ')[0] : 'client'))}</div>` : ''}${c.phone || c.email ? `<div style="margin:6px 0">${profileBtns('client')}</div>` : ''}<div class="sub">${esc(c.location || '')}</div>${c.gst_no ? `<div class="sub">GSTIN ${esc(c.gst_no)}</div>` : ''}${c.notes ? `<p class="sub">${esc(c.notes)}</p>` : ''}`}
   </div>
   <div class="panel"><h3>Others in the deal</h3>
    ${c.contacts.length ? `<div class="tw"><table>${c.contacts.map(o => `<tr><td><b>${esc(o.name)}</b><div class="sub">${esc(o.designation || '')}</div></td><td class="sub">${esc(o.phone || '')}<br>${esc(o.email || '')}</td><td class="r"><button class="btn link" data-delcontact="${o.id}" aria-label="Remove">✕</button></td></tr>`).join('')}</table></div>` : '<div class="sub">Nobody added.</div>'}
    <form class="grid g3" id="ct-form" style="margin-top:10px"><label class="f">Name<input name="name" required></label><label class="f">Designation<input name="designation"></label><label class="f">Phone<input name="phone"></label><div style="align-self:end"><button class="btn ghost sm">+ Add</button></div></form>
   </div>
   ${gstPanel(c)}
   <div class="panel"><h3>GST certificate</h3><div class="row">${upBtn('gstcert', c.id, 'Upload GST certificate')}${fileChips(c.gstcert, isAdmin())}</div>${c.gst_no ? `<p class="sub" style="margin-bottom:0">GSTIN ${esc(c.gst_no)}</p>` : ''}</div>
   <div class="panel"><h3>Client brief / requirements</h3><div class="row">${upBtn('brief', c.id, 'Upload brief')}${fileChips(c.briefs, isAdmin())}</div><p class="sub" style="margin-bottom:0">PDF, image, Word, Excel or PowerPoint.</p></div>
   <div class="panel"><h3>Business cards</h3><div class="row">${upBtn('card', c.id, 'Add card')}${fileChips(c.cards, isAdmin())}</div></div>
  </div>`;
};

// ---------- PROJECT ----------
const TABS_EXPO = [['expo', 'Expo'], ['design', 'Design'], ['order', 'Quote & order'], ['vendors', 'Vendor quotes'], ['production', 'Production'], ['extras', 'Extras'], ['money', 'Payments & costs']];
const TABS_INT = [['expo', 'Project'], ['design', 'Design'], ['boq', 'BOQ'], ['order', 'Quote'], ['vendors', 'Vendors'], ['plan', 'Payment plan'], ['extras', 'Extra work'], ['money', 'Payments & costs']];
routes.project = async ({ id, tab }) => {
  const { project: p } = await api('project', { id });
  const TABS = isInt(p) ? TABS_INT : TABS_EXPO;
  C.project = p; tab = TABS.some(t => t[0] === tab) ? tab : 'expo';
  const b = p.bill;
  view().innerHTML = `
  <div class="head"><div><div class="crumb"><a href="#client-${p.client.id}">← ${esc(p.client.company)}</a>${+p.client.dnq ? ' <span class="dnq">⛔ DO NOT QUOTE</span>' : ''}</div>
   <h1>${isInt(p) ? '<span class="pill" style="background:#ede9fe;color:#5b21b6;vertical-align:middle;font-size:12px">🏢 Interior</span> ' : ''}${esc(p.expo)}${p.location ? ', ' + esc(p.location) : ''}</h1><p>${isInt(p) ? `${p.scope ? esc(p.scope) + ' · ' : ''}${p.area_sqft ? num(p.area_sqft) + ' sq ft · ' : ''}${p.start_date ? 'starts ' + fd(p.start_date) + ' · ' : ''}${p.end_date ? 'target ' + fd(p.end_date) + ' · ' : ''}${p.completed_on ? 'done ' + fd(p.completed_on) + ' · ' : ''}${esc(p.owner)}` : `${fd(p.start_date)} – ${fd(p.end_date)}${p.area_sqm ? ' · ' + num(p.area_sqm) + ' sqm' : ''}${p.space_type ? ' · ' + esc(p.space_type) : ''}${p.stall_no ? ' · Stall ' + esc(p.stall_no) : ''} · ${esc(p.owner)}`}</p></div>
   <div class="row" style="align-items:center;gap:10px">${pill(p.status)}${isAdmin() || !['won', 'completed'].includes(p.status) ? `<button class="btn link sm" id="p-del" style="color:#b91c1c" title="Delete this order (entered by mistake)">🗑 Delete order</button>` : ''}</div></div>
  <div class="split"><div class="panel" style="padding-top:4px"><div class="tabs">${TABS.map(([k, l]) => `<a href="#project-${p.id}-${k}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</div><div style="padding-top:16px">${PT[tab](p)}</div></div>
  <aside class="panel sum"><h3>Bill summary</h3>
   <div class="l"><span>${isInt(p) ? 'Approved amount' : 'Stall fabrication (agreed)'}</span><span class="num">${inr(b.agreed ?? b.base)}</span></div>
   ${+b.discount ? `<div class="l"><span>Discount${p.disc_type === 'pct' ? ' ' + num(p.disc_val) + '%' : ''}</span><span class="num">− ${inr2(b.discount)}</span></div>` : ''}
   <div class="l"><span>${isInt(p) ? 'Extra work' : 'Extras'} (${p.extras.length})${+b.extras_no_gst ? `<div class="sub" style="font-size:11px">${inr(b.extras_no_gst)} without GST</div>` : ''}</span><span class="num">${inr(b.extras)}</span></div>
   <div class="l"><span>GST ${num(p.gst_rate)}%${p.gst_on !== null && p.gst_on !== '' ? ' on ' + inr(p.gst_on) : ''}</span><span class="num">${inr2(b.gst)}</span></div>
   ${+b.round_off ? `<div class="l"><span>Round off</span><span class="num">${b.round_off > 0 ? '+ ' : '− '}${inr2(Math.abs(b.round_off))}</span></div>` : ''}
   <div class="l tot big"><span>Bill total</span><span class="num">${inr(b.total)}</span></div>
   <div class="l"><span>Received</span><span class="num">${inr(b.received)}</span></div>
   ${(() => { const t = (p.payments || []).reduce((a, x) => a + (+x.tds || 0), 0); return t ? `<div class="l sub" style="font-size:12px"><span>&nbsp;&nbsp;of which TDS by client</span><span class="num">${inr(t)}</span></div>` : ''; })()}
   <div class="l tot ${b.balance > 0.5 ? 'bal-due' : 'bal-ok'}"><span>Balance</span><span class="num" style="color:${b.balance > 0.5 ? 'var(--bad)' : 'var(--ok)'}">${inr(b.balance)}</span></div>
   <h3 style="margin-top:14px">Profit (excl. GST)</h3>
   <div class="l"><span>Order value (without GST)</span><span class="num">${inr(b.base + b.extras)}</span></div>
   <div class="l"><span>Vendor paid</span><span class="num">${inr(b.vendor_paid)}</span></div>
   ${B.acc && (+b.vendor_paid || +p.vq_agreed) ? (() => { const st = +p.vendor_settled === 1 || (+p.vendor_settled !== 2 && p.status === 'completed');   // any order — Zest's own or a partner's
     return `${+p.vq_agreed ? `<div class="l sub" style="font-size:12px"><span>&nbsp;&nbsp;Agreed with vendor</span><span class="num">${inr(p.vq_agreed)}</span></div>` : ''}
     <label class="sub" style="display:flex;gap:6px;align-items:flex-start;margin:2px 0 6px;font-size:12.5px"><input type="checkbox" id="vsettle" ${st ? 'checked' : ''} style="width:auto;margin-top:2px"> <span>Vendor fully settled${+p.vq_agreed && +p.vq_agreed !== +b.vendor_paid ? ` — ${inr(b.vendor_paid)} paid is final${+p.vq_agreed > +b.vendor_paid ? ' (penalty / discount)' : ''}` : ''}${!st && +p.vq_agreed > +b.vendor_paid ? ` <b style="color:var(--bad)">· ${inr(p.vq_agreed - b.vendor_paid)} still due</b>` : ''}</span></label>`; })() : ''}
   ${isInt(p) ? (() => { const acq = p.expenses.filter(x => /^Acquisition/.test(x.category)).reduce((a, x) => a + +x.amount, 0); return acq ? `<div class="l sub" style="font-size:12px"><span>&nbsp;&nbsp;Acquisition cost (in expenses)</span><span class="num">${inr(acq)}</span></div>` : ''; })() : ''}
   <div class="l"><span>Project expenses</span><span class="num">${inr(b.expenses)}</span></div>
   ${+b.commissions || isInt(p) ? `<div class="l"><span>Commissions</span><span class="num">${inr(b.commissions || 0)}</span></div>` : ''}
   <div class="l"><span>Losses</span><span class="num">${inr(b.losses)}</span></div>
   <div class="l tot prof"><span>Profit so far</span><span class="num" style="color:${b.profit < 0 ? 'var(--bad)' : 'inherit'}">${inr(b.profit)}</span></div>
   <a class="btn ghost sm" style="margin-top:10px;justify-content:center" href="ledger.php?client=${p.client.id}" target="_blank" rel="noopener">Open client ledger</a>
   ${B.acc && (B.partners || []).length ? (() => { const pt = B.partners.find(x => +x.id === +p.partner_id);
     return `<h3 style="margin-top:14px">Business partner</h3><form id="ptag" class="grid" style="grid-template-columns:1fr;gap:8px"><select name="partner_id"><option value="">— Zest's own order —</option>${B.partners.map(x => `<option value="${x.id}" ${+x.id === +p.partner_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>
      <div class="row" style="gap:6px"><label class="f" style="flex:1">Revenue %<input type="number" step="any" min="0" max="100" name="rev_pct" value="${p.partner_id ? num(p.p_rev_pct) : ''}" placeholder="${pt ? num(pt.rev_pct) : ''}"></label><label class="f" style="flex:1">Expense %<input type="number" step="any" min="0" max="100" name="exp_pct" value="${p.partner_id ? num(p.p_exp_pct) : ''}" placeholder="${pt ? num(pt.exp_pct) : ''}"></label></div>
      ${pt ? (() => { const rp = +p.p_rev_pct, ep = +p.p_exp_pct, rev = b.base + b.extras, settled = +p.vendor_settled === 1 || (+p.vendor_settled !== 2 && p.status === 'completed'), vend = settled ? +b.vendor_paid : Math.max(+b.vendor_paid, +p.vq_agreed || 0), cost = vend + b.expenses + b.losses, share = Math.round(rev * rp / 100 - cost * ep / 100), same = rp === ep;
        const L = (k, v, cls) => `<div class="l ${cls || ''}"><span>${k}</span><span class="num">${v}</span></div>`;
        return `<div class="pwork">${L('Billed (agreed + extras, no GST)', inr(rev))}${L('− Vendor cost' + (settled ? ' <span class="sub">(final paid)</span>' : +p.vq_agreed > +b.vendor_paid ? ` <span class="sub">(agreed; ${inr(b.vendor_paid)} paid)</span>` : ''), inr(vend))}${L('− Project expenses', inr(b.expenses))}${L('− Losses', inr(b.losses))}
          ${same ? L('<b>Margin</b>', '<b>' + inr(rev - cost) + '</b>', 'tot') + L('× Partner ' + num(rp) + '%', '') : L(`Revenue ${num(rp)}% − costs ${num(ep)}%`, '')}
          ${L("<b>Partner's share</b>", '<b>' + inr(share) + '</b>', 'tot')}</div>`; })() : ''}
      <div class="row"><button class="btn ghost sm">Save</button>${pt ? `<a class="btn link" href="#partner-${pt.id}">Partner account →</a>` : ''}</div></form>`; })() : ''}
  </aside></div>`;
  if (tab === 'boq') { const sp = view().querySelector('.split'); sp.style.gridTemplateColumns = '1fr'; sp.querySelector('aside').style.display = 'none'; boqWire(p); }   // BOQ needs the full width
  planWire(p);
  if ($('#vsettle')) $('#vsettle').onchange = async e => { const ok = await act(() => api('project_save', { id: p.id, fields: { vendor_settled: e.target.checked ? 1 : 2 } }), 'Saved').catch(() => null); if (ok) refresh(); };
  if ($('#ptag')) { const f = $('#ptag'); f.querySelector('[name=partner_id]').onchange = e => { const x = B.partners.find(v => +v.id === +e.target.value); f.querySelector('[name=rev_pct]').value = x ? num(x.rev_pct) : ''; f.querySelector('[name=exp_pct]').value = x ? num(x.exp_pct) : ''; };
    f.onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('acc_partner_tag', { project_id: p.id, ...Object.fromEntries(new FormData(f)) }), 'Saved').catch(() => null); if (ok) refresh(); }; }
};
const PF = (p, k, l, t = 'text', extra = '') => `<label class="f">${l}<input data-pf="${k}" type="${t}" value="${esc(t === 'number' ? num(p[k]) : p[k])}" ${extra}></label>`;
const delBtn = (kind, id) => `<button class="btn link" data-delchild="${kind}:${id}" aria-label="Delete entry" title="Delete">✕</button>`;
const acts = (kind, id, canDel = true) => `<span style="white-space:nowrap"><button class="btn link" data-editchild="${kind}:${id}" title="Edit" aria-label="Edit entry">✎ Edit</button>${canDel ? delBtn(kind, id) : ''}</span>`;
// Inline edit form for one entry (opens in place of the row)
const EF = {
  revision: [['rdate', 'Date', 'date'], ['done_by', 'Done by'], ['changes', 'What changed']],
  quote: [['qdate', 'Date', 'date'], ['amount', 'Amount (₹)', 'number'], ['approved_by', 'Approved by (Zest)'], ['notes', 'What changed']],
  vquote: [['vendor_id', 'Vendor', 'vendor'], ['amount', 'Quote (₹)', 'number'], ['note', 'Quality note']],
  extra: [['item', 'Item'], ['rate', 'Unit rate (₹)', 'number'], ['qty', 'Qty', 'number'], ['no_gst', 'GST', [['0', 'Add 18% GST'], ['1', 'No GST']]]],
  payment: [['pdate', 'Date', 'date'], ['mode', 'Mode', ['Bank', 'Cash', 'UPI', 'Cheque']], ['reference', 'Reference / UTR'], ['refund', 'Type', [['0', 'Received from client'], ['1', 'Refunded to client']]], ['bank', 'Amount in bank / cash (₹)', 'number'], ['tds', 'TDS deducted by client (₹)', 'number']],
  vpayment: [['pdate', 'Date', 'date'], ['vendor_id', 'Vendor', 'vendor'], ['purpose', 'Towards', 'vpurpose'], ['note', 'Details'], ['mode', 'Mode', ['Bank', 'Cash', 'UPI', 'Cheque']], ['amount', 'Amount (₹)', 'number']],
  get expense() { return [['edate', 'Date', 'date'], ['category', 'Type', expCats(C.project)], ['description', 'Details'], ['amount', 'Amount (₹)', 'number']]; },
  get loss() { return [['ldate', 'Date', 'date'], ['ltype', 'Type', lossTypes(C.project)], ['note', 'Note'], ['amount', 'Amount (₹)', 'number']]; },
  stage: [['label', 'Stage'], ['pct', '% of bill total', 'number'], ['amount', 'Or fixed amount (₹)', 'number'], ['trigger_note', 'When due (milestone)'], ['due_date', 'Due date', 'date'], ['reached_on', 'Milestone reached on', 'date']],
  get commission() { return [['person', 'Paid to'], ['role', 'Role', COMM_ROLES], ['amount', 'Amount (₹)', 'number'], ['note', 'Why / basis'], ['paid_on', 'Paid on', 'date'], ['mode', 'Mode', ['', 'Bank', 'Cash', 'UPI', 'Cheque']]]; },
};
const isInt = p => (p && p.kind) === 'interior';
const expCats = p => isInt(p) ? ['Acquisition (pitch / site visit / design fee)', 'Site supervision', 'Labour (direct)', 'Transport', 'Travel', 'Hotel', 'Food', 'Courier', 'Other'] : ['Flight', 'Train', 'Hotel', 'Commute', 'Food', 'Courier', 'Other'];
const lossTypes = p => isInt(p) ? ['Project delayed (penalty)', 'Client debit / deduction', 'Cost estimation error', 'Rework', 'Damage', 'Vendor overpaid by mistake', 'Other'] : ['Client paid less', 'Vendor overpaid by mistake', 'Damage', 'Other'];
const COMM_ROLES = ['Architect / designer', 'Referrer', 'Agent / broker', 'Client-side contact', 'Employee incentive', 'Other'];
function rowOr(kind, r, cols, html) {
  if (C.editing !== kind + ':' + r.id) return html;
  const inp = ([k, l, t]) => {
    const v = r[k] ?? '';
    if (t === 'vendor') return `<label class="f">${l}<select name="${k}">${B.vendors.map(o => `<option value="${o.id}" ${+o.id === +v ? 'selected' : ''}>${esc(o.name)}</option>`).join('')}${B.vendors.some(o => +o.id === +v) ? '' : `<option value="${esc(v)}" selected>${esc(r.vendor || 'Current vendor')}</option>`}</select></label>`;
    if (t === 'vpurpose') return `<label class="f">${l}<select name="${k}" required>${vpurposeOpts(v)}</select></label>`;
    if (Array.isArray(t) && Array.isArray(t[0])) return `<label class="f">${l}<select name="${k}">${t.map(([ov, ol]) => `<option value="${ov}" ${String(+v || 0) === ov ? 'selected' : ''}>${esc(ol)}</option>`).join('')}</select></label>`;   // [value, label] pairs
    if (Array.isArray(t)) return `<label class="f">${l}<select name="${k}">${[...new Set([...t, v].filter(Boolean))].map(o => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    return `<label class="f">${l}<input name="${k}" type="${t || 'text'}" ${t === 'number' ? 'step="any"' : ''} value="${esc(t === 'number' ? num(v) : v)}"></label>`;
  };
  return `<tr><td colspan="${cols}" style="background:var(--gold-soft)"><form data-edit="${kind}:${r.id}"><div class="grid g3">${EF[kind].map(inp).join('')}</div>
    <div class="row" style="margin-top:8px"><button class="btn sm">Save changes</button><button type="button" class="btn ghost sm" data-canceledit="1">Cancel</button></div></form></td></tr>`;
}
const canDelMoney = () => isAdmin();
const vendorOpts = () => '<option value="">Select vendor</option>' + B.vendors.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('') + '<option value="__new">+ Add new vendor…</option>';
const PT = {};
const SCOPES = ['Showroom', 'Office', 'Retail store', 'Restaurant / café', 'Clinic / hospital', 'Hotel', 'Factory / warehouse', 'Residential', 'Other'];
const intProject = p => `<div class="grid">${PF(p, 'expo', 'Project name')}${PF(p, 'location', 'City')}<label class="f">Type of space<select data-pf="scope"><option value="">Select</option>${SCOPES.map(o => `<option ${p.scope === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label>
  ${PF(p, 'area_sqft', 'Area (sq ft)', 'number', 'step="0.01"')}${PF(p, 'start_date', 'Work start date', 'date')}${PF(p, 'end_date', 'Target completion date', 'date')}${PF(p, 'completed_on', 'Actually completed on', 'date')}
  <label class="f wide">Site address<input data-pf="site_address" value="${esc(p.site_address)}"></label>
  ${isAdmin() ? `<label class="f">Handled by<select data-pf="owner_id">${B.users.filter(u => +u.active).map(u => `<option value="${u.id}" ${+u.id === +p.owner_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : ''}</div>
  ${p.end_date ? (() => { const end = p.completed_on || B.today, late = Math.round((new Date(end) - new Date(p.end_date)) / 864e5); return late > 0 ? `<div class="alert bad" style="margin-top:12px"><b>${p.completed_on ? 'Completed' : 'Running'} ${late} day${late > 1 ? 's' : ''} late</b><span class="m">Target was ${fd(p.end_date)}. If the client deducts a penalty, record it under Payments & costs → Losses → “Project delayed (penalty)”.</span></div>` : ''; })() : ''}
  <h3 style="margin:18px 0 8px">Client brief / requirements</h3><div class="row">${upBtn('pbrief', p.id, 'Upload brief (PDF / image / Word / Excel / PPT)')}${fileChips(p.files.pbrief, isAdmin())}</div>
  <h3 style="margin:18px 0 8px">Site layout / floor plan</h3><div class="row">${upBtn('floor', p.id, 'Upload layout (JPG / PDF / DWG)')}${fileChips(p.files.floor, isAdmin())}</div>`;
PT.expo = p => isInt(p) ? intProject(p) : `<div class="grid">${PF(p, 'expo', 'Expo name')}${PF(p, 'location', 'Location')}${PF(p, 'start_date', 'Start date', 'date')}${PF(p, 'end_date', 'End date', 'date')}${PF(p, 'area_sqm', 'Area (sqm)', 'number', 'step="0.01"')}<label class="f">Space type<select data-pf="space_type"><option value="">Select</option>${['Bare space', 'Shell scheme'].map(o => `<option ${p.space_type === o ? 'selected' : ''}>${o}</option>`).join('')}</select></label><label class="f">No. of sides open<select data-pf="sides_open"><option value="">Select</option>${[1, 2, 3, 4].map(n => `<option value="${n}" ${+p.sides_open === n ? 'selected' : ''}>${SIDES[n]}</option>`).join('')}</select></label>${PF(p, 'stall_no', 'Stall no.')}
  ${isAdmin() ? `<label class="f">Handled by<select data-pf="owner_id">${B.users.filter(u => +u.active).map(u => `<option value="${u.id}" ${+u.id === +p.owner_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : ''}</div>
  <h3 style="margin:18px 0 8px">Client brief for this expo</h3><div class="row">${upBtn('pbrief', p.id, 'Upload brief (PDF / image / Word / Excel / PPT)')}${fileChips(p.files.pbrief, isAdmin())}</div>
  <h3 style="margin:18px 0 8px">Floor plan</h3><div class="row">${upBtn('floor', p.id, 'Upload floor plan (JPG / PDF)')}${fileChips(p.files.floor, isAdmin())}</div>`;
const dsrcBlock = p => (isAdmin() || B.records) ? `<div class="inset" style="margin-bottom:14px"><b>Who makes the design?</b>
  <div class="row" style="gap:18px;margin-top:6px"><label style="display:flex;gap:6px;align-items:center"><input type="radio" name="dsrc" data-dsrc="zest" ${p.design_source !== 'client' ? 'checked' : ''}> Zest designs it (assign our designer)</label>
  <label style="display:flex;gap:6px;align-items:center"><input type="radio" name="dsrc" data-dsrc="client" ${p.design_source === 'client' ? 'checked' : ''}> Customer gives their own design</label></div></div>` : '';
PT.design = p => p.design_source === 'client' ? `${dsrcBlock(p)}
  <div class="alert" style="background:var(--ok-bg);color:var(--ok)"><b>Design provided by the customer</b><span class="m">No Zest designer is needed for this order. Upload the customer's design files below — production and the quote work from these.${p.design_ok_on ? ' The quote can be generated from the Order tab.' : ''}</span></div>
  <div class="grid" style="margin-top:12px"><div><h3 style="margin-bottom:8px">Customer's design files</h3><div class="row">${upBtn('final', p.id, 'Upload customer design')}${fileChips(p.files.final, isAdmin())}</div></div>
  <div><h3 style="margin-bottom:8px">Working drawing <span class="sub">(if order executed)</span></h3><div class="row">${upBtn('wd', p.id)}${fileChips(p.files.wd, isAdmin())}</div></div></div>`
  : `${dsrcBlock(p)}<div class="inset" style="margin-bottom:14px"><div class="grid g3">
   ${isAdmin() ? `<label class="f">Assign designer<select data-assign="designer"><option value="0">Not assigned</option>${usersOfMod('design').map(u => `<option value="${u.id}" ${+u.id === +p.designer_id ? 'selected' : ''}>${esc(u.name)} · ${esc(u.department)}</option>`).join('')}</select></label>`
     : `<div class="sub"><b>Designer</b><br>${esc(p.designer || '—')}</div>`}
   <div class="sub"><b>Assigned by</b><br>${esc(p.design_assigned_by || '—')}${p.designer_id ? ' · ' + fd(p.assigned_on) : ''}</div>
   <div class="sub"><b>Design submitted</b><br>${p.design_submitted_on ? fd(p.design_submitted_on) : p.designer_id ? '<span class="pill p-pending">pending</span>' : '—'}</div></div>
   ${p.design_notes ? `<div class="sub" style="margin-top:8px"><b>Designer notes:</b> ${esc(p.design_notes)}</div>` : ''}</div>
  ${designOkBlock(p)}${apprPanel(p, 'design')}
  <div class="grid">${PF(p, 'designed_by', 'Designed by')}${PF(p, 'assigned_on', 'Design assigned on', 'date')}${PF(p, 'design_approved_by', 'Design approved by (Zest)')}</div>
  <h3 style="margin:18px 0 8px">Corrections</h3>
  ${p.revisions.length ? `<div class="tw"><table><tr><th>#</th><th>Date</th><th>Done by</th><th>What changed</th><th>File</th><th></th></tr>${p.revisions.map((r, i) => rowOr('revision', r, 6, `<tr><td>R${i + 1}</td><td class="num">${fd(r.rdate)}</td><td>${esc(r.done_by || '')}</td><td>${esc(r.changes)}</td><td>${fileChips(p.files.revision[r.id], isAdmin())}</td><td class="r">${acts('revision', r.id)}</td></tr>`)).join('')}</table></div>` : '<div class="sub">No corrections yet.</div>'}
  <form class="inset" data-add="revision" style="margin-top:10px"><div class="grid g3"><label class="f">Date<input type="date" name="rdate" value="${B.today}" required></label><label class="f">Done by<input name="done_by"></label><label class="f">What changed *<input name="changes" required></label></div>
   <div class="row" style="margin-top:8px"><label class="up">⬆ Attach file<input type="file" name="file" multiple></label><button class="btn ghost sm">+ Add correction</button></div></form>
  <div class="grid" style="margin-top:18px"><div><h3 style="margin-bottom:8px">Final design</h3><div class="row">${upBtn('final', p.id)}${fileChips(p.files.final, isAdmin())}</div></div>
  <div><h3 style="margin-bottom:8px">Working drawing <span class="sub">(if order executed)</span></h3><div class="row">${upBtn('wd', p.id)}${fileChips(p.files.wd, isAdmin())}</div></div></div>`;
PT.production = p => `<div class="inset" style="margin-bottom:14px"><div class="grid g3">
   ${isAdmin() ? `<label class="f">Assign production person<select data-assign="ops"><option value="0">Not assigned</option>${usersOfMod('ops').map(u => `<option value="${u.id}" ${+u.id === +p.ops_id ? 'selected' : ''}>${esc(u.name)} · ${esc(u.department)}</option>`).join('')}</select></label>`
     : `<div class="sub"><b>Production person</b><br>${esc(p.ops_person || '—')}</div>`}
   <div class="sub"><b>Assigned by</b><br>${esc(p.ops_assigned_by || '—')}${p.ops_id ? ' · ' + fd(p.ops_assigned_on) : ''}</div>
   <div class="sub"><b>Vendor assigned</b><br>${p.chosen_vendor ? `${esc(p.chosen_vendor.name)} · ${inr(p.chosen_vendor.amount)}` : 'Choose one in <a href="#project-' + p.id + '-vendors">Vendor quotes</a>'}</div></div></div>
  ${opsForm({ id: p.id, expo: p.expo, location: p.location, start_date: p.start_date, company: p.client.company, area_sqm: p.area_sqm, sides_open: p.sides_open, stall_no: p.stall_no, status: p.status,
    ops_person: p.ops_person, ops_assigned_by: p.ops_assigned_by, ops_assigned_on: p.ops_assigned_on, ops_updated_at: p.ops_updated_at, vendor: p.chosen_vendor, ops: p.ops })}`;
PT.order = p => { const c = calcBill(p), pct = p.disc_type === 'pct', rt = p.round_to === null || p.round_to === undefined || p.round_to === '' ? 1 : +p.round_to; return `${isInt(p) ? `<div class="inset" style="margin-bottom:12px"><b>From the BOQ:</b> client total ${inr(boqTot(p).sell)} · our estimated cost ${inr(boqTot(p).cost)}${boqTot(p).sell ? ` <button class="btn ghost sm" id="boq-to-quote" style="margin-left:8px">Use BOQ total as quote</button>` : ' — <a href="#project-' + p.id + '-boq">fill the BOQ first</a>'}</div>` : ''}<div class="grid">${PF(p, 'offered', isInt(p) ? 'Total quote (₹, before GST)' : 'Offered price (₹)', 'number')}${PF(p, 'agreed', isInt(p) ? 'Approved amount (₹, before GST)' : 'Agreed price (₹)', 'number')}
  <label class="f">Discount <span class="sub" style="font-weight:400">off agreed price, before GST</span><span class="row" style="gap:6px;flex-wrap:nowrap"><input data-pf="disc_val" type="number" min="0" step="any" value="${+p.disc_val ? num(p.disc_val) : ''}" placeholder="0" style="flex:1;min-width:0"><select data-pf="disc_type" style="width:auto"><option value="rs" ${pct ? '' : 'selected'}>₹</option><option value="pct" ${pct ? 'selected' : ''}>%</option></select></span><span class="sub" id="calc-disc">${c.disc ? '= ' + inr2(c.disc) + ' off · price after discount ' + inr2(c.base) : ''}</span></label>
  ${PF(p, 'gst_rate', 'GST rate (%)', 'number')}
  <label class="f">GST amount (auto)<input id="calc-gst" readonly tabindex="-1" value="${inr2(c.gst)}"></label>
  <label class="f">Round off bill total to<select data-pf="round_to">${[[1, 'Nearest ₹1'], [10, 'Nearest ₹10'], [100, 'Nearest ₹100'], [1000, 'Nearest ₹1,000'], [0, 'No rounding']].map(([v, l]) => `<option value="${v}" ${rt === v ? 'selected' : ''}>${l}</option>`).join('')}</select><span class="sub" id="calc-ro">${c.ro ? 'Round off ' + (c.ro > 0 ? '+ ' : '− ') + inr2(Math.abs(c.ro)) : ''}</span></label>
  <label class="f">Total incl. GST (auto)<input id="calc-total" readonly tabindex="-1" value="${inr2(c.total)}" style="font-weight:700"></label>
  <label class="f">GST only on part amount (₹) <span class="sub" style="font-weight:400">optional · blank = GST on full amount</span><input data-pf="gst_on" type="number" value="${num(p.gst_on)}"></label>
  ${PF(p, 'approved_by', 'Quote approved by (Zest)')}
  <label class="f">Order status<select data-pf="status">${['enquiry', 'quoted', 'won', 'rejected', 'completed'].map(s => `<option value="${s}" ${p.status === s ? 'selected' : ''}>${cap(s)}</option>`).join('')}</select></label>
  ${PF(p, 'invoice_no', 'Invoice no.')}${PF(p, 'invoice_date', 'Invoice date', 'date')}</div>
  ${p.status === 'rejected' ? `<div class="grid inset" style="margin-top:12px"><label class="f">Rejected by<select data-pf="rejected_by"><option value="">Select</option><option value="us" ${p.rejected_by === 'us' ? 'selected' : ''}>Zest (we declined)</option><option value="client" ${p.rejected_by === 'client' ? 'selected' : ''}>Client</option></select></label>
   <label class="f">Reason<select data-pf="reason"><option value="">Select reason</option>${B.reasons.map(r => `<option ${p.reason === r.label ? 'selected' : ''}>${esc(r.label)}</option>`).join('')}${p.reason && !B.reasons.some(r => r.label === p.reason) ? `<option selected>${esc(p.reason)}</option>` : ''}</select></label>
   <label class="f wide">Details<input data-pf="rejection_note" value="${esc(p.rejection_note)}"></label>
   ${p.rejected_by === 'us' && !+p.client.dnq && isAdmin() ? `<div class="sub wide">Want to stop future quotes to this client? <a href="#client-${p.client.id}">Mark them “Do not quote”</a>.</div>` : ''}</div>` : ''}
  <div style="margin-top:18px">${apprPanel(p, 'quote')}</div>
  <h3 style="margin:18px 0 8px">Quote versions sent to client</h3>
  ${p.quotes.length ? `<div class="tw"><table><tr><th>Ver.</th><th>Date</th><th class="r">Amount</th><th>Approved by</th><th>Notes</th><th>PDF</th><th></th></tr>${p.quotes.map(q => rowOr('quote', q, 7, `<tr><td>V${q.version}</td><td class="num">${fd(q.qdate)}</td><td class="r num">${inr(q.amount)}</td><td>${q.approved_by ? esc(q.approved_by) : '<span class="pill p-pending">pending</span>'}</td><td class="sub">${esc(q.notes || '')}</td><td>${fileChips(p.files.quote[q.id], isAdmin())}${upBtn('quote', q.id, 'Add')}</td><td class="r">${acts('quote', q.id)}</td></tr>`)).join('')}</table></div>` : '<div class="sub">No quote sent yet.</div>'}
  ${isAdmin() ? `<details class="inset" style="margin-top:10px"><summary class="sub"><b>Admin: record a quote directly</b> (skips approval)</summary><form data-add="quote" style="margin-top:10px"><div class="grid g3"><label class="f">Date<input type="date" name="qdate" value="${B.today}" required></label><label class="f">Amount (₹) *<input type="number" name="amount" required></label><label class="f">Approved by (Zest)<input name="approved_by"></label><label class="f">What changed<input name="notes"></label></div>
   <div class="row" style="margin-top:8px"><label class="up">⬆ Attach quote PDF<input type="file" name="file" multiple accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx"></label><button class="btn ghost sm">+ Add quote version</button></div></form></details>` : ''}`; };
// what a vendor payment was for
const VPURPOSE = { stall: 'Stall / project work', extras: 'Extras for client', recover: 'To recover from client', cost: 'Our execution cost', other: 'Other' };
const VPURPOSE_CSS = { stall: 'background:#e8eefc;color:#1e3a8a', extras: 'background:#fff3c4;color:#8a5a00', recover: 'background:#fde8e8;color:#991b1b', cost: 'background:#eee;color:#444', other: 'background:#f3e8ff;color:#6b21a8' };
const vpurposeOpts = v => `<option value="">— pick —</option>${Object.entries(VPURPOSE).map(([k, l]) => `<option value="${k}" ${v === k ? 'selected' : ''}>${l}</option>`).join('')}`;
// Same maths as the server (lib/calc.php), used to update totals while typing
function calcBill(p, over = {}) {
  const v = k => (k in over ? over[k] : p[k]), r2 = x => Math.round(x * 100) / 100;
  const agreed = +v('agreed') || 0, dv = +v('disc_val') || 0;
  const disc = dv <= 0 || agreed <= 0 ? 0 : v('disc_type') === 'pct' ? r2(agreed * Math.min(dv, 100) / 100) : Math.min(r2(dv), agreed);
  const base = r2(agreed - disc), ext = p.extras.reduce((s, x) => s + x.rate * x.qty, 0), extNo = p.extras.reduce((s, x) => s + (+x.no_gst ? x.rate * x.qty : 0), 0);
  const on = v('gst_on'), taxable = on !== null && on !== '' && on !== undefined ? +on : base + ext - extNo;
  const gst = Math.round(taxable * (+v('gst_rate') || 0)) / 100, pre = r2(base + ext + gst);
  const rs = v('round_to'), step = rs === null || rs === undefined || rs === '' ? 1 : +rs, total = step > 0 ? r2(Math.round(pre / step) * step) : pre;
  return { gst, total, ext, disc, base, ro: r2(total - pre) };
}
PT.vendors = p => { const min = p.vquotes.length ? Math.min(...p.vquotes.map(v => +v.amount)) : 0; return `<p class="sub" style="margin-top:0">Collect quotes from all vendors. L1 (lowest) is marked automatically. ${isAdmin() ? 'Choose the vendor who gets the job.' : 'Admin chooses the vendor.'}</p>
  ${p.vquotes.length ? `<div class="tw"><table><tr><th>Vendor</th><th class="r">Quote</th><th>Quality note</th><th>File</th><th>Chosen</th><th></th></tr>${p.vquotes.map(v => rowOr('vquote', v, 6, `<tr><td>${esc(v.vendor)}${+v.amount === min ? '<span class="l1">L1</span>' : ''}</td><td class="r num">${inr(v.amount)}</td><td>${esc(v.note || '')}</td><td>${fileChips(p.files.vquote[v.id], isAdmin())}${upBtn('vquote', v.id, 'Add')}</td><td>${isAdmin() ? `<input type="radio" name="vqsel" data-vqsel="${v.id}" ${+v.selected ? 'checked' : ''} aria-label="Choose ${esc(v.vendor)}">` : +v.selected ? '<span class="pill p-ok">chosen by admin</span>' : '<span class="sub">—</span>'}</td><td class="r">${acts('vquote', v.id)}</td></tr>`)).join('')}</table></div>` : '<div class="sub">No vendor quotes yet.</div>'}
  <form class="inset" data-add="vquote" style="margin-top:10px"><div class="grid g3"><label class="f">Vendor *<select name="vendor_id" required>${vendorOpts()}</select></label><label class="f">Quote (₹) *<input type="number" name="amount" required></label><label class="f">Quality note<input name="note"></label></div>
   <div class="row" style="margin-top:8px"><label class="up">⬆ Attach vendor quote<input type="file" name="file" multiple></label><button class="btn ghost sm">+ Add vendor quote</button></div></form>`; };
PT.extras = p => { const tot = p.extras.reduce((s, x) => s + x.rate * x.qty, 0); return `<p class="sub" style="margin-top:0">${isInt(p) ? 'Extra work / variations the client approved beyond the BOQ.' : 'Items taken during the expo.'} They are added to the bill total automatically.</p>
  ${p.extras.length ? `<div class="tw"><table><tr><th>Item</th><th class="r">Unit rate</th><th class="r">Qty</th><th class="r">Amount</th><th></th></tr>${p.extras.map(x => rowOr('extra', x, 5, `<tr><td>${esc(x.item)}${+x.no_gst ? ' <span class="pill" style="background:#eee;color:#555">No GST</span>' : ''}</td><td class="r num">${inr(x.rate)}</td><td class="r num">${num(x.qty)}</td><td class="r num">${inr(x.rate * x.qty)}</td><td class="r">${acts('extra', x.id)}</td></tr>`)).join('')}<tr><td><b>Total extras</b></td><td></td><td></td><td class="r num"><b>${inr(tot)}</b></td><td></td></tr></table></div>` : '<div class="sub">No extras.</div>'}
  <form class="inset" data-add="extra" style="margin-top:10px"><div class="grid g3"><label class="f">Item name *<input name="item" required placeholder="e.g. Extra spotlight"></label><label class="f">Unit rate (₹) *<input type="number" name="rate" required></label><label class="f">Qty<input type="number" name="qty" value="1" step="0.01"></label>
   <label class="f">GST<select name="no_gst"><option value="0">Add 18% GST</option><option value="1">No GST (e.g. cash, no bill)</option></select></label></div>
   <div class="row" style="margin-top:8px"><button class="btn ghost sm">+ Add extra item</button></div></form>`; };
PT.money = p => `<h3 style="margin-bottom:8px">Received from client</h3>
  ${p.payments.length ? (() => { const tT = p.payments.reduce((a, x) => a + (+x.tds || 0), 0); return `<div class="tw"><table><tr><th>Date</th><th>Mode</th><th>Reference</th><th class="r">In bank</th><th class="r">TDS</th><th class="r">Credited</th><th></th></tr>${p.payments.map(x => { x.bank = r2((+x.amount || 0) - (+x.tds || 0)); x.refund = +x.amount < 0 ? 1 : 0; const rf = x.refund ? ' style="color:#b91c1c"' : '';
     if (x.refund) x.bank = Math.abs(x.bank); return rowOr('payment', x, 7, `<tr${x.refund ? ' style="background:#fef2f2"' : ''}><td class="num">${fd(x.pdate)}</td><td>${esc(x.mode)}${x.refund ? ' <span class="pill" style="background:#fee2e2;color:#991b1b">↩ Refunded</span>' : ''}</td><td class="sub">${esc(x.reference || '')}</td><td class="r num"${rf}>${x.refund ? '− ' : ''}${inr(x.bank)}</td><td class="r num">${+x.tds ? inr(x.tds) : '<span class="sub">—</span>'}</td><td class="r num"${rf}><b>${x.refund ? '− ' + inr(-x.amount) : inr(x.amount)}</b></td><td class="r">${acts('payment', x.id, canDelMoney())}</td></tr>`); }).join('')}
   ${p.payments.length > 1 || tT ? `<tr style="font-weight:700"><td colspan="3">Total (net)</td><td class="r num">${inr(p.payments.reduce((a, x) => a + (x.refund ? -x.bank : x.bank), 0))}</td><td class="r num">${tT ? inr(tT) : '—'}</td><td class="r num">${inr(p.payments.reduce((a, x) => a + (+x.amount || 0), 0))}</td><td></td></tr>` : ''}</table></div>`; })() : '<div class="sub">Nothing received yet.</div>'}
  <form class="inset" data-add="payment" style="margin-top:8px"><div class="grid g3"><label class="f">Type<select name="refund"><option value="0">Received from client</option><option value="1">Refunded to client (reversal)</option></select></label><label class="f">Date *<input type="date" name="pdate" value="${B.today}" required></label><label class="f">Mode<select name="mode"><option>Bank</option><option>Cash</option><option>UPI</option><option>Cheque</option></select></label><label class="f">Reference / UTR<input name="reference"></label><label class="f">Amount in bank / cash (₹) *<input type="number" name="amount" required step="0.01" min="0"></label><label class="f">TDS deducted by client (₹)<input type="number" name="tds" step="0.01" min="0" placeholder="0 if none"></label></div><div class="row" style="margin-top:8px"><button class="btn ghost sm">+ Add client payment</button></div></form>
  <h3 style="margin:22px 0 8px">Paid to vendors</h3>${B.acc ? '<p class="sub" style="margin:-4px 0 8px">Enter the full amount paid (incl. GST). Got the vendor\'s GST bill? Upload it under <a href="#vbills">Vendor bills</a> and pick this order — its GST becomes input credit (lowers the GST we pay). Profit is not affected.</p>' : ''}
  ${p.vpayments.length ? `<div class="tw"><table><tr><th>Date</th><th>Vendor</th><th>Towards</th><th>Mode</th><th class="r">Amount</th><th></th></tr>${p.vpayments.map(x => rowOr('vpayment', x, 6, `<tr><td class="num">${fd(x.pdate)}</td><td>${esc(x.vendor)}</td><td>${VPURPOSE[x.purpose] ? `<span class="pill" style="${VPURPOSE_CSS[x.purpose]}">${VPURPOSE[x.purpose]}</span>` : '<span class="sub">— not given</span>'}${x.note ? `<div class="sub">${esc(x.note)}</div>` : ''}</td><td>${esc(x.mode)}</td><td class="r num">${inr(x.amount)}</td><td class="r">${acts('vpayment', x.id, canDelMoney())}</td></tr>`)).join('')}
   ${(() => { const by = {}; p.vpayments.forEach(x => { by[x.purpose || ''] = (by[x.purpose || ''] || 0) + (+x.amount || 0); }); const keys = Object.keys(by); return keys.length > 1 ? `<tr><td colspan="6" class="sub" style="font-size:12px">${keys.map(k => `${VPURPOSE[k] || 'Not given'}: <b>${inr(by[k])}</b>`).join(' · ')}</td></tr>` : ''; })()}</table></div>` : '<div class="sub">No vendor payments yet.</div>'}
  <form class="inset" data-add="vpayment" style="margin-top:8px"><div class="grid g3"><label class="f">Date *<input type="date" name="pdate" value="${B.today}" required></label><label class="f">Vendor *<select name="vendor_id" required>${vendorOpts()}</select></label>
   <label class="f">Towards *<select name="purpose" required>${vpurposeOpts('')}</select></label><label class="f">Details<input name="note" placeholder="e.g. 2 hostesses, extra carpet, advance for stall"></label><label class="f">Mode<select name="mode"><option>Bank</option><option>Cash</option><option>UPI</option><option>Cheque</option></select></label><label class="f">Amount (₹) *<input type="number" name="amount" required step="0.01"></label></div><div class="row" style="margin-top:8px"><button class="btn ghost sm">+ Add vendor payment</button></div></form>
  <h3 style="margin:22px 0 8px">Project expenses <span class="sub">${isInt(p) ? '(acquisition cost, site supervision, labour, travel…)' : '(flights, hotel, commute…)'}</span></h3>
  ${p.expenses.length ? `<div class="tw"><table><tr><th>Date</th><th>Type</th><th>Details</th><th class="r">Amount</th><th></th></tr>${p.expenses.map(x => rowOr('expense', x, 5, `<tr><td class="num">${fd(x.edate)}</td><td>${esc(x.category)}</td><td>${esc(x.description || '')}</td><td class="r num">${inr(x.amount)}</td><td class="r">${acts('expense', x.id)}</td></tr>`)).join('')}</table></div>` : '<div class="sub">No expenses.</div>'}
  <form class="inset" data-add="expense" style="margin-top:8px"><div class="grid g3"><label class="f">Date *<input type="date" name="edate" value="${B.today}" required></label><label class="f">Type *<select name="category">${expCats(p).map(o => `<option>${o}</option>`).join('')}</select></label><label class="f">Details<input name="description"></label><label class="f">Amount (₹) *<input type="number" name="amount" required step="0.01"></label></div><div class="row" style="margin-top:8px"><button class="btn ghost sm">+ Add expense</button></div></form>
  ${isInt(p) ? intCommissions(p) : ''}
  <h3 style="margin:22px 0 8px">Losses</h3>${isInt(p) ? intLossCheck(p) : ''}
  ${p.losses.length ? `<div class="tw"><table><tr><th>Date</th><th>Type</th><th>Note</th><th class="r">Amount</th><th></th></tr>${p.losses.map(x => rowOr('loss', x, 5, `<tr><td class="num">${fd(x.ldate)}</td><td>${esc(x.ltype)}</td><td>${esc(x.note || '')}</td><td class="r num">${inr(x.amount)}</td><td class="r">${acts('loss', x.id)}</td></tr>`)).join('')}</table></div>` : '<div class="sub">No losses recorded.</div>'}
  <form class="inset" data-add="loss" style="margin-top:8px"><div class="grid g3"><label class="f">Date *<input type="date" name="ldate" value="${B.today}" required></label><label class="f">Type *<select name="ltype">${lossTypes(p).map(o => `<option>${o}</option>`).join('')}</select></label><label class="f">Note<input name="note"></label><label class="f">Amount (₹) *<input type="number" name="amount" required step="0.01"></label></div><div class="row" style="margin-top:8px"><button class="btn ghost sm">+ Add loss</button></div></form>
  ${p.history && p.history.length ? `<details class="inset" style="margin-top:22px"><summary><b>Change history</b> <span class="sub">(${p.history.length} correction${p.history.length === 1 ? '' : 's'})</span></summary><div class="tw" style="margin-top:8px"><table><tr><th>When</th><th>By</th><th>Entry</th><th>Change</th></tr>${p.history.map(h => { const b = JSON.parse(h.before_json || '{}'), a = JSON.parse(h.after_json || 'null'); const fmt = (k, v) => /amount|rate/.test(k) ? inr(v) : esc(v); return `<tr><td class="num">${fd(h.at)} ${h.at.slice(11, 16)}</td><td>${esc(h.by)}</td><td>${esc(KIND_NAMES[h.kind] || h.kind)}</td><td>${h.action === 'delete' ? `<span class="dnq">Deleted</span> ${b.amount ? inr(b.amount) : esc(b.item || b.changes || '')}` : Object.keys(a || {}).map(k => `${esc(k.replace('_id', '').replace('_', ' '))}: <s>${fmt(k, b[k])}</s> → <b>${fmt(k, a[k])}</b>`).join('<br>')}</td></tr>`; }).join('')}</table></div></details>` : ''}`;
// ---------- INTERIOR ORDERS ----------
const boqTot = p => (p.boq || []).reduce((a, l) => ({ cost: a.cost + l.qty * l.rate, sell: a.sell + l.qty * l.sell }), { cost: 0, sell: 0 });
PT.boq = p => {
  if (!C.boq || C.boq.pid !== p.id) C.boq = { pid: p.id, lines: (p.boq || []).map(l => ({ ...l })), markup: p.boq_markup === null || p.boq_markup === undefined ? 25 : +p.boq_markup, hints: {}, dirty: false };
  const S = C.boq; if (!S.lines.length) S.lines.push({ section: '', item: '', spec: '', unit: '', qty: '', rate: '', sell: '' });
  const t = S.lines.reduce((a, l) => ({ cost: a.cost + (+l.qty || 0) * (+l.rate || 0), sell: a.sell + (+l.qty || 0) * (+l.sell || 0) }), { cost: 0, sell: 0 });
  const UNITS = ['sq ft', 'rft', 'nos', 'sqm', 'rmt', 'cum', 'kg', 'ltr', 'lot', 'set', 'job', 'point'];
  return `<p class="sub" style="margin-top:0">Bill of quantities. <b>Cost rate</b> = what it costs us; <b>client rate</b> = what we charge. Rates you enter are remembered for <b>${esc(p.location || 'this city')}</b> (cost index ${num(p.city_idx)}; Delhi = 100). For a new line the CRM suggests a cost rate from past orders in this city — or from other cities, adjusted by the <a href="#cityidx">city cost index</a>.</p>
  <div class="row" style="gap:10px;align-items:flex-end;margin-bottom:10px"><label class="f" style="width:140px">Markup %<input type="number" step="any" id="boq-mk" value="${num(S.markup)}"></label><button class="btn ghost sm" id="boq-apply">Apply markup to all client rates</button><button class="btn ghost sm" id="boq-sug">💡 Suggest missing cost rates</button><button class="btn ghost sm" id="boq-paste">📋 Paste from Excel</button></div>
  <div id="boq-pastebox"></div>
  <datalist id="boq-units">${UNITS.map(u => `<option value="${u}">`).join('')}</datalist>
  <div class="tw"><table class="boq"><tr><th style="width:28px">#</th><th style="width:12%">Section</th><th>Item / description</th><th style="width:13%">Spec / make</th><th style="width:85px">Unit</th><th class="r" style="width:85px">Qty</th><th class="r" style="width:95px">Cost rate</th><th class="r" style="width:95px">Cost amt</th><th class="r" style="width:95px">Client rate</th><th class="r" style="width:100px">Client amt</th><th></th></tr>
   ${S.lines.map((l, i) => { const h = S.hints[i]; return `<tr><td class="sub">${i + 1}</td><td><input data-bq="${i}:section" value="${esc(l.section || '')}" list="boq-secs"></td><td><input data-bq="${i}:item" value="${esc(l.item || '')}"></td><td><input data-bq="${i}:spec" value="${esc(l.spec || '')}"></td><td><input data-bq="${i}:unit" value="${esc(l.unit || '')}" list="boq-units"></td>
    <td><input data-bq="${i}:qty" type="number" step="any" value="${l.qty === '' ? '' : num(l.qty)}" style="text-align:right"></td>
    <td><input data-bq="${i}:rate" type="number" step="any" value="${l.rate === '' ? '' : num(l.rate)}" style="text-align:right">${h ? (h.rate ? `<span class="hint" data-bqh="${i}" title="${esc(h.basis)}${h.similar ? ' — similar item: ' + esc(h.similar) : ''}">💡 Use ${inr(h.rate)}<br><span style="color:var(--muted,#888)">${esc(h.basis)}</span></span>` : '<span class="hint miss">no past rate</span>') : ''}</td>
    <td class="r num" style="padding-top:10px">${inr((+l.qty || 0) * (+l.rate || 0))}</td>
    <td><input data-bq="${i}:sell" type="number" step="any" value="${l.sell === '' ? '' : num(l.sell)}" style="text-align:right"></td>
    <td class="r num" style="padding-top:10px">${inr((+l.qty || 0) * (+l.sell || 0))}</td><td><button class="btn link" data-bqdel="${i}" title="Remove line">✕</button></td></tr>`; }).join('')}
   <tr style="font-weight:700"><td colspan="7">Total (${S.lines.filter(l => l.item).length} lines)</td><td class="r num">${inr(t.cost)}</td><td></td><td class="r num">${inr(t.sell)}</td><td></td></tr>
   <tr><td colspan="11" class="sub">Margin on BOQ: <b>${inr(t.sell - t.cost)}</b>${t.sell ? ` (${num(Math.round((t.sell - t.cost) / t.sell * 1000) / 10)}% of client total)` : ''} · GST is added on the Quote & approval tab.</td></tr></table></div>
  <datalist id="boq-secs">${[...new Set(['Civil', 'False ceiling', 'Flooring', 'Electrical', 'Plumbing', 'HVAC', 'Furniture', 'Carpentry', 'Painting', 'Glass & aluminium', 'Signage', 'Lighting', ...S.lines.map(l => l.section).filter(Boolean)])].map(x => `<option value="${esc(x)}">`).join('')}</datalist>
  <div class="row" style="margin-top:10px"><button class="btn ghost" id="boq-add">+ Add line</button><button class="btn" id="boq-save">${S.dirty ? '💾 Save BOQ (unsaved changes)' : 'Save BOQ'}</button></div>`;
};
function boqWire(p) {
  const S = C.boq; if (!S || !$('#boq-save')) return;
  const redraw = () => { const y = scrollY; view().querySelector('.tabs').nextElementSibling.innerHTML = PT.boq(p); boqWire(p); scrollTo(0, y); };
  view().querySelectorAll('[data-bq]').forEach(inp => {
    inp.oninput = () => { const [i, k] = inp.dataset.bq.split(':'); S.lines[i][k] = inp.value; S.dirty = true; $('#boq-save').textContent = '💾 Save BOQ (unsaved changes)'; };
    inp.onchange = async () => { const [i, k] = inp.dataset.bq.split(':'); if (['qty', 'rate', 'sell'].includes(k)) return redraw();
      if ((k === 'item' || k === 'unit') && S.lines[i].item && !+S.lines[i].rate) { await suggest([+i]); } };
  });
  const suggest = async idx => { idx = idx.filter(i => S.lines[i].item); if (!idx.length) return;
    const r = await api('boq_suggest', { project_id: p.id, items: idx.map(i => ({ item: S.lines[i].item, unit: S.lines[i].unit })) }).catch(() => null); if (!r) return;
    idx.forEach((i, n) => { S.hints[i] = r.rates[n] || { rate: 0 }; }); redraw(); };
  view().querySelectorAll('[data-bqh]').forEach(h => h.onclick = () => { const i = +h.dataset.bqh, l = S.lines[i]; l.rate = S.hints[i].rate; if (!+l.sell) l.sell = Math.round(l.rate * (1 + S.markup / 100) * 100) / 100; delete S.hints[i]; S.dirty = true; redraw(); });
  view().querySelectorAll('[data-bqdel]').forEach(b => b.onclick = () => { S.lines.splice(+b.dataset.bqdel, 1); S.hints = {}; S.dirty = true; redraw(); });
  $('#boq-add').onclick = () => { S.lines.push({ section: (S.lines[S.lines.length - 1] || {}).section || '', item: '', spec: '', unit: '', qty: '', rate: '', sell: '' }); redraw(); const ins = view().querySelectorAll('[data-bq$=":item"]'); ins[ins.length - 1].focus(); };
  $('#boq-mk').oninput = e => { S.markup = +e.target.value || 0; S.dirty = true; };
  $('#boq-apply').onclick = () => { S.lines.forEach(l => { if (+l.rate) l.sell = Math.round(l.rate * (1 + S.markup / 100) * 100) / 100; }); S.dirty = true; redraw(); };
  $('#boq-sug').onclick = () => suggest(S.lines.map((l, i) => i).filter(i => !+S.lines[i].rate));
  $('#boq-paste').onclick = () => { $('#boq-pastebox').innerHTML = `<div class="inset" style="margin-bottom:10px"><b>Paste rows copied from Excel</b><div class="sub">Columns in this order: <b>Item · Unit · Qty · Cost rate</b> (4 columns), or <b>Section · Item · Unit · Qty · Cost rate</b> (5), or <b>Section · Item · Spec · Unit · Qty · Cost rate</b> (6). Cost rate can be blank — the CRM will suggest one.</div><textarea id="boq-pt" rows="6" style="margin-top:6px"></textarea><div class="row" style="margin-top:6px"><button class="btn sm" id="boq-ptgo">Add these lines</button><button class="btn ghost sm" id="boq-ptx">Cancel</button></div></div>`;
    $('#boq-ptx').onclick = () => { $('#boq-pastebox').innerHTML = ''; };
    $('#boq-ptgo').onclick = async () => { const nums = v => +(String(v || '').replace(/[₹,\s]/g, '')) || '';
      const rows = $('#boq-pt').value.split(/\r?\n/).map(r => r.split('\t').map(c => c.trim())).filter(r => r.some(Boolean));
      const add = rows.map(c => c.length >= 6 ? { section: c[0], item: c[1], spec: c[2], unit: c[3], qty: nums(c[4]), rate: nums(c[5]) } : c.length === 5 ? { section: c[0], item: c[1], spec: '', unit: c[2], qty: nums(c[3]), rate: nums(c[4]) } : { section: '', item: c[0], spec: '', unit: c[1] || '', qty: nums(c[2]), rate: nums(c[3]) })
        .filter(l => l.item && !/^(item|description|particulars)/i.test(l.item)).map(l => ({ ...l, sell: +l.rate ? Math.round(l.rate * (1 + S.markup / 100) * 100) / 100 : '' }));
      if (!add.length) return toast('Nothing to add — copy the rows from Excel and paste here.', true);
      S.lines = S.lines.filter(l => l.item).concat(add); S.dirty = true; $('#boq-pastebox').innerHTML = ''; toast(add.length + ' lines added'); await suggest(S.lines.map((l, i) => i).filter(i => !+S.lines[i].rate)); redraw(); };
  };
  $('#boq-save').onclick = async () => { const ok = await act(() => api('boq_save', { project_id: p.id, markup: S.markup, lines: S.lines.filter(l => (l.item || '').trim()) }), 'BOQ saved').catch(() => null); if (ok) { C.boq = null; refresh(); } };
}
PT.plan = p => { const tot = +p.bill.total || 0, amt = s => s.pct !== null && s.pct !== '' && +s.pct ? Math.round(tot * s.pct / 100) : +s.amount || 0;
  const st = p.stages || [], planned = st.reduce((a, s) => a + amt(s), 0), dueNow = st.filter(s => s.reached_on || (s.due_date && s.due_date <= B.today)).reduce((a, s) => a + amt(s), 0), rec = +p.bill.received || 0;
  let cum = 0;
  return `<p class="sub" style="margin-top:0">Stages the client pays in, as agreed. A stage is due once its milestone is reached (or its due date passes). % is of the bill total incl. GST (${inr(tot)}).</p>
  <div class="kpis" style="margin-bottom:12px"><div class="kpi"><span>Planned</span><b>${inr(planned)}</b><small>${tot ? Math.round(planned / tot * 100) + '% of bill' : ''}</small></div><div class="kpi"><span>Due so far</span><b>${inr(dueNow)}</b></div><div class="kpi"><span>Received</span><b>${inr(rec)}</b></div><div class="kpi"><span>${rec >= dueNow ? 'Ahead by' : 'Client behind by'}</span><b style="color:${rec >= dueNow ? 'var(--ok)' : 'var(--bad)'}">${inr(Math.abs(rec - dueNow))}</b></div></div>
  ${st.length ? `<div class="tw"><table><tr><th>#</th><th>Stage</th><th>When due</th><th class="r">%</th><th class="r">Amount</th><th>Due date</th><th>Status</th><th></th></tr>${st.map((s, i) => { const a = amt(s); cum += a; const paid = rec >= cum - 0.5, due = s.reached_on || (s.due_date && s.due_date <= B.today);
    return rowOr('stage', s, 8, `<tr><td>${i + 1}</td><td><b>${esc(s.label)}</b></td><td class="sub">${esc(s.trigger_note || '')}</td><td class="r num">${+s.pct ? num(s.pct) + '%' : '—'}</td><td class="r num">${inr(a)}</td><td class="num">${s.due_date ? fd(s.due_date) : '—'}</td>
    <td>${paid ? '<span class="pill p-ok">Paid</span>' : due ? `<span class="pill p-rejected">Due${s.reached_on ? ' · reached ' + fd(s.reached_on) : ''}</span>` : '<span class="pill p-pending">Upcoming</span>'}${!s.reached_on && !paid ? ` <button class="btn link sm" data-stdone="${s.id}">Mark milestone reached</button>` : ''}</td><td class="r">${acts('stage', s.id)}</td></tr>`); }).join('')}</table></div>`
  : `<div class="inset">No payment plan yet. <button class="btn ghost sm" id="plan-std">Use standard plan (50% advance · 40% on progress · 10% on handover)</button></div>`}
  <form class="inset" data-add="stage" style="margin-top:10px"><div class="grid g3"><label class="f">Stage *<input name="label" required placeholder="e.g. On completion of civil & ceiling"></label><label class="f">% of bill total<input type="number" step="any" name="pct"></label><label class="f">Or fixed amount (₹)<input type="number" step="any" name="amount"></label>
   <label class="f">When due (milestone)<input name="trigger_note" placeholder="e.g. after flooring is done"></label><label class="f">Due date<input type="date" name="due_date"></label></div><div class="row" style="margin-top:8px"><button class="btn ghost sm">+ Add stage</button></div></form>`; };
function planWire(p) {
  if ($('#plan-std')) $('#plan-std').onclick = async () => { for (const [label, pct, trigger_note] of [['Advance', 50, 'On order confirmation'], ['Progress payment', 40, 'On completion of major work'], ['Handover', 10, 'On handover / snag closure']])
    await api('child_add', { project_id: p.id, kind: 'stage', data: { label, pct, trigger_note } }); toast('Plan added'); refresh(); };
  view().querySelectorAll('[data-stdone]').forEach(b => b.onclick = async () => { const s = p.stages.find(x => +x.id === +b.dataset.stdone); await act(() => api('child_update', { kind: 'stage', id: s.id, data: { ...s, reached_on: B.today } }), 'Milestone marked'); refresh(); });
  if ($('#boq-to-quote')) $('#boq-to-quote').onclick = async () => { const t = boqTot(p).sell; if (!confirm('Add a quote version of ' + inr(t) + ' (BOQ client total, before GST)?')) return; await act(() => api('child_add', { project_id: p.id, kind: 'quote', data: { qdate: B.today, amount: Math.round(t * 100) / 100, notes: 'From BOQ (' + (p.boq || []).length + ' lines)' } }), 'Quote added'); refresh(); };
}
const intCommissions = p => `<h3 style="margin:22px 0 8px">Commissions <span class="sub">(architect, referrer, agent… — any amount, as decided)</span></h3>
  ${p.commissions.length ? `<div class="tw"><table><tr><th>Paid to</th><th>Role</th><th>Why / basis</th><th class="r">Amount</th><th>Paid</th><th></th></tr>${p.commissions.map(x => rowOr('commission', x, 6, `<tr><td><b>${esc(x.person)}</b></td><td>${esc(x.role || '')}</td><td class="sub">${esc(x.note || '')}</td><td class="r num">${inr(x.amount)}</td><td>${x.paid_on ? `<span class="pill p-ok">Paid ${fd(x.paid_on)}${x.mode ? ' · ' + esc(x.mode) : ''}</span>` : '<span class="pill p-pending">Not paid yet</span>'}</td><td class="r">${acts('commission', x.id)}</td></tr>`)).join('')}
   <tr style="font-weight:700"><td colspan="3">Total (counted in profit)</td><td class="r num">${inr(p.comm_total)}</td><td colspan="2" class="sub">${(() => { const u = p.commissions.filter(x => !x.paid_on).reduce((a, x) => a + +x.amount, 0); return u ? inr(u) + ' still to pay' : 'all paid'; })()}</td></tr></table></div>` : '<div class="sub">No commissions.</div>'}
  <form class="inset" data-add="commission" style="margin-top:8px"><div class="grid g3"><label class="f">Paid to *<input name="person" required></label><label class="f">Role<select name="role">${COMM_ROLES.map(r => `<option>${r}</option>`).join('')}</select></label><label class="f">Amount (₹) *<input type="number" step="any" name="amount" required></label>
   <label class="f wide">Why / basis<input name="note" placeholder="e.g. brought the client; 2% of approved value agreed"></label><label class="f">Paid on<input type="date" name="paid_on"></label><label class="f">Mode<select name="mode"><option value="">—</option><option>Bank</option><option>Cash</option><option>UPI</option><option>Cheque</option></select></label></div>
   <div class="row" style="margin-top:8px"><button class="btn ghost sm">+ Add commission</button></div></form>`;
const intLossCheck = p => { const bt = boqTot(p), spent = (+p.bill.vendor_paid || 0) + (+p.bill.expenses || 0), over = spent - bt.cost;
  const late = p.end_date ? Math.round((new Date(p.completed_on || B.today) - new Date(p.end_date)) / 864e5) : 0;
  const deb = p.losses.filter(x => /^Client debit/.test(x.ltype)).reduce((a, x) => a + +x.amount, 0), pen = p.losses.filter(x => /^Project delayed/.test(x.ltype)).reduce((a, x) => a + +x.amount, 0);
  return `<div class="inset" style="margin-bottom:10px"><b>Loss check</b><div class="grid g3" style="margin-top:6px">
   <div><div class="sub">Delay</div>${!p.end_date ? '<span class="sub">Set a target completion date on the Project tab</span>' : late > 0 ? `<b style="color:var(--bad)">${late} days late</b>${pen ? `<div class="sub">Penalty recorded ${inr(pen)}</div>` : '<div class="sub">Client penalty? Add it below as “Project delayed (penalty)”.</div>'}` : `<b style="color:var(--ok)">On time</b>${p.completed_on ? '' : `<div class="sub">${-late} days left</div>`}`}</div>
   <div><div class="sub">Client debits / deductions</div><b>${inr(deb)}</b><div class="sub">Add as “Client debit / deduction”.</div></div>
   <div><div class="sub">Estimate vs actual cost</div>${bt.cost ? `<b style="color:${over > 0 ? 'var(--bad)' : 'var(--ok)'}">${over > 0 ? 'Over by ' + inr(over) : 'Within estimate (' + inr(-over) + ' saved)'}</b><div class="sub">BOQ cost ${inr(bt.cost)} · spent so far ${inr(spent)}. ${over > 0 ? 'Already inside profit — record as a loss only for tracking reasons, it does not need to be entered twice.' : ''}</div>` : '<span class="sub">Fill the BOQ cost rates to compare</span>'}</div></div></div>`; };

// ---------- CITY COST INDEX (BOQ rates across cities) ----------
routes.cityidx = async () => {
  const d = await api('city_index_get'); renderNav('cityidx');
  const rows = Object.entries(d.index).sort((a, b) => a[0] === 'other' ? 1 : b[0] === 'other' ? -1 : a[0].localeCompare(b[0]));
  view().innerHTML = `<div class="head"><div><h1>City cost index</h1><p>How costly each city is for interior work, with <b>Delhi = 100</b> (like the CPWD cost index). When a BOQ item has no past rate in a city, the CRM takes rates from other cities and adjusts them: rate × (this city ÷ that city). Example: ₹100 in Delhi → ₹112 in Mumbai (112).</p></div></div>
  <form class="panel" id="cix"><div class="grid g3">${rows.map(([c, v]) => `<label class="f">${esc(c === 'other' ? 'Any other city' : c.replace(/\b\w/g, m => m.toUpperCase()))}<input type="number" step="0.1" min="30" max="250" name="${esc(c)}" value="${num(v)}" ${isAdmin() ? '' : 'disabled'}></label>`).join('')}</div>
  ${isAdmin() ? `<div class="grid g3" style="margin-top:12px"><label class="f">Add a city<input id="cix-new" placeholder="City name"></label><label class="f">Index<input id="cix-newv" type="number" step="0.1" placeholder="e.g. 95"></label></div><div class="row" style="margin-top:12px"><button class="btn">Save</button></div>` : ''}</form>`;
  if (isAdmin()) $('#cix').onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(e.target)); const nc = $('#cix-new').value.trim(), nv = $('#cix-newv').value; if (nc && nv) o[nc] = nv; await act(() => api('city_index_save', { index: o }), 'Saved'); refresh(); };
};
const KIND_NAMES = { revision: 'Design correction', quote: 'Quote version', vquote: 'Vendor quote', extra: 'Extra item', payment: 'Client payment', vpayment: 'Vendor payment', expense: 'Expense', loss: 'Loss', stage: 'Payment stage', commission: 'Commission' };

// ---------- DAILY REPORT ----------
function fieldInput(f, i, v) {
  const a = `data-ri="${i}" data-k="${esc(f.k)}"`;
  if (f.t === 'long') return `<label class="f wide">${esc(f.l)}<textarea ${a}>${esc(v)}</textarea></label>`;
  if (f.t === 'select') return `<label class="f">${esc(f.l)}<select ${a}><option value="">Select</option>${(f.o || []).map(o => `<option ${v === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
  if (f.t === 'file') return '';
  return `<label class="f">${esc(f.l)}${f.req ? ' *' : ''}<input ${f.t === 'number' ? 'type="number" step="any"' : f.t === 'date' ? 'type="date"' : ''} ${a} value="${esc(v)}"></label>`;
}
function reportTable(items, F) {
  return `<div class="tw"><table><tr><th>Sl</th>${F.map(f => `<th>${esc(f.l)}</th>`).join('')}</tr>
  ${items.map((x, i) => `<tr><td>${i + 1}</td>${F.map((f, j) => f.t === 'file' ? `<td>${x._files && x._files.length ? fileChips(x._files) : '—'}</td>` : `<td class="${f.t === 'number' || f.t === 'date' ? 'num' : ''}">${j === 0 ? '<b>' : ''}${f.t === 'date' ? (x[f.k] ? fd(x[f.k]) : '') : esc(x[f.k] ?? '')}${j === 0 ? '</b>' : ''}</td>`).join('')}</tr>`).join('')}</table></div>`;
}
routes.report = async () => {
  const d = await api('report_mine'); B.flags = d.missing.length; renderNav('report');
  const F = d.template, ff = F.find(f => f.t === 'file');
  const done = d.reports.find(r => r.rdate === d.today);
  if (!draft || draft.user !== B.me.id) draft = { user: B.me.id, items: [{}], files: [[]] };
  view().innerHTML = `
  <div class="head"><div><h1>Daily report</h1><p>${longDate(d.today)} · ${esc(B.me.department)} format · Once submitted, it cannot be edited.</p></div></div>
  ${d.missing.length ? `<div class="alert bad"><b>Report not submitted</b><span class="m">${d.missing.map(fd).join(', ')}. Admin can see this.</span></div>` : ''}
  ${done ? `<div class="panel"><div class="ph"><h2>Today's report</h2><span class="lock">🔒 Submitted at ${done.submitted_at.slice(11, 16)} · locked</span></div>${reportTable(done.items, done.fields)}</div>`
  : `<div class="panel"><h2>Today's activity</h2>${!d.today_working ? '<div class="alert warn" style="margin-bottom:10px"><span class="m">Today is a holiday / week off. Submitting is optional.</span></div>' : ''}
   ${draft.items.map((it, i) => `<div class="inset" style="margin-bottom:10px"><div class="ph" style="margin-bottom:8px"><b>Entry ${i + 1}</b>${draft.items.length > 1 ? `<button class="btn link" data-rmitem="${i}">Remove</button>` : ''}</div>
    <div class="grid g3">${F.map(f => fieldInput(f, i, it[f.k])).join('')}</div>
    ${ff ? `<div class="row" style="margin-top:8px"><label class="up">⬆ ${esc(ff.l)}<input type="file" multiple data-rfile="${i}"></label>${draft.files[i].map(f => `<span class="chip">📎 <span>${esc(f.name)}</span></span>`).join('')}</div>` : ''}</div>`).join('')}
   <div class="row"><button class="btn ghost" id="ri-add">+ Add another entry</button><button class="btn" id="ri-submit">Submit report</button></div>
   <div id="ri-confirm"></div></div>`}
  <div class="panel"><h2>My past reports</h2>${d.reports.filter(r => r !== done).length ? `<div class="log">${d.reports.filter(r => r !== done).map(r => `<details><summary><b class="num">${fd(r.rdate)}</b><span class="sub">${r.items.length} entr${r.items.length === 1 ? 'y' : 'ies'} · submitted ${r.submitted_at.slice(11, 16)}</span><span class="lock" style="margin-left:auto">🔒 locked</span></summary><div class="in">${reportTable(r.items, r.fields)}</div></details>`).join('')}</div>` : '<div class="empty">No past reports yet.</div>'}</div>`;
  C.tpl = F;
};

routes.reportlog = async () => {
  const f = C.log || (C.log = { from: '', to: '', user_id: '' });
  const d = await api('report_log', f);
  const emps = B.users.filter(u => u.role === 'employee' && +u.active);
  C.repById = {}; d.days.forEach(day => day.rows.forEach(r => { if (r.id) C.repById[r.id] = { id: r.id, name: r.user.name, date: day.date, fields: r.fields, items: r.items.map(x => { const o = { ...x }; delete o._files; return o; }) }; }));
  view().innerHTML = `
  <div class="head"><div><h1>Daily reports</h1><p>${fd(d.from)} to ${fd(d.to)} · click a name to open the report</p></div>
   <form class="row" id="logf"><label class="f">Employee<select name="user_id"><option value="">All employees</option>${emps.map(e => `<option value="${e.id}" ${+f.user_id === +e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select></label><label class="f">From<input type="date" name="from" value="${d.from}"></label><label class="f">To<input type="date" name="to" value="${d.to}"></label><button class="btn ghost sm" style="align-self:flex-end">Show</button></form></div>
  ${C.repEdit ? repEditor(C.repEdit) : ''}
  <div class="log">${d.days.map(day => { const n = s => day.rows.filter(r => s.includes(r.status)).length, rc = n(['received', 'work']), pd = n(['pending']), ms = n(['missing']);
   return `<details class="day" data-day="${day.date}" ${C.openDays?.[day.date] ? 'open' : ''}><summary><b class="num">${fd(day.date)}</b>${day.off ? `<span class="pill p-off">${esc(day.off)}</span>` : ''}
    <span class="dsum">${rc ? `<span class="pill p-received">${rc} received</span>` : ''}${pd ? `<span class="pill p-pending">${pd} pending</span>` : ''}${ms ? `<span class="pill p-missing">${ms} not received</span>` : ''}${!day.rows.length ? `<span class="sub">${day.off ? 'No report expected' : 'No one to track'}</span>` : ''}</span></summary><div class="in">
   ${day.rows.length ? day.rows.map(r => r.status === 'received'
     ? `<details><summary><b>${esc(r.user.name)}</b><span class="sub">${esc(r.user.department)}</span><span class="pill p-received">received ${r.at}</span><span class="sub" style="margin-left:auto">${r.items.length} entr${r.items.length === 1 ? 'y' : 'ies'}</span></summary><div class="in">${reportTable(r.items, r.fields)}<div class="row" style="margin-top:8px"><button class="btn ghost sm" data-repedit="${r.id}">Edit report</button><button class="btn link" data-repdel="${r.id}">Delete report</button></div></div></details>`
     : `<details><summary><b>${esc(r.user.name)}</b><span class="sub">${esc(r.user.department)}</span><span class="pill p-${r.status === 'work' ? 'received' : r.status === 'leave' ? 'off' : r.status}">${r.status === 'work' ? 'work logged' : r.status === 'pending' ? 'pending today' : r.status === 'leave' ? esc(r.leave || 'on leave') : 'report not received'}</span>${r.status === 'missing' ? ' ' + waBtn(phoneOf(r.user.id), `Hi ${r.user.name.split(' ')[0]}, your daily report for ${fd(day.date)} has not been received. Please submit it in the CRM.\n${crmLink('#report')}`, 'Remind') : ''}${r.status === 'work' && r.leads ? `<span class="sub" style="margin-left:auto">${r.leads} expo entr${r.leads === 1 ? 'y' : 'ies'}</span>` : ''}</summary></details>`).join('')
     : `<div class="sub">${day.off ? 'No report expected.' : 'No employees to track on this day.'}</div>`}</div></details>`; }).join('')}</div>`;
  C.openDays = C.openDays || {};
  document.querySelectorAll('.log details.day').forEach(el => el.addEventListener('toggle', () => { C.openDays[el.dataset.day] = el.open; }));
  $('#logf').onsubmit = e => { e.preventDefault(); const fm = new FormData(e.target); C.log = { from: fm.get('from'), to: fm.get('to'), user_id: fm.get('user_id') }; refresh(); };
};

function repEditor(R) {
  const F = R.fields.filter(f => f.t !== 'file');
  const inp = (f, k, v) => f.t === 'long' ? `<textarea data-rek="${k}" data-k="${esc(f.k)}">${esc(v)}</textarea>` : f.t === 'select' ? `<select data-rek="${k}" data-k="${esc(f.k)}"><option value="">Select</option>${(f.o || []).map(o => `<option ${v === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}${v && !(f.o || []).includes(v) ? `<option selected>${esc(v)}</option>` : ''}</select>` : `<input ${f.t === 'number' ? 'type="number" step="any"' : f.t === 'date' ? 'type="date"' : ''} data-rek="${k}" data-k="${esc(f.k)}" value="${esc(v)}">`;
  return `<form class="panel" id="repeditf" style="border:2px solid var(--warn)"><div class="ph"><h2>Edit report · ${esc(R.name)} · ${fd(R.date)}</h2><button type="button" class="btn link" data-repedit="0">Close</button></div>
   ${R.items.map((x, k) => `<div class="inset" style="margin-top:8px"><div class="ph"><b>Entry ${k + 1}</b>${R.items.length > 1 ? `<button type="button" class="btn link" data-reprm="${k}">Remove</button>` : ''}</div><div class="grid g3">${F.map(f => `<label class="f ${f.t === 'long' ? 'wide' : ''}">${esc(f.l)}${inp(f, k, x[f.k] ?? '')}</label>`).join('')}</div></div>`).join('')}
   <div class="row" style="margin-top:10px"><button type="button" class="btn ghost sm" data-repadd>+ Add entry</button><button class="btn sm">Save report</button></div><div class="sub" style="margin-top:6px">Every change is recorded in the change history.</div></form>`;
}
function repCapture() { document.querySelectorAll('#repeditf [data-rek]').forEach(el => { const it = C.repEdit.items[+el.dataset.rek]; if (it) it[el.dataset.k] = el.value; }); }

// ---------- CLIENT LOG (admin) ----------
routes.clientlog = async () => {
  const f = C.clog || (C.clog = { q: '', user_id: '', status: '', from: '', to: '' });
  const d = await api('client_log', f);
  const sales = B.users.filter(u => u.role === 'employee');
  const T = d.clients.reduce((a, c) => (a.b += c.business, a.r += c.received, a.d += c.due, a.m += c.missed, a.p += c.profit, a), { b: 0, r: 0, d: 0, m: 0, p: 0 });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  view().innerHTML = `
  <div class="head"><div><h1>Client log</h1><p>Every client and order with its full history. Click a client to see everything.</p></div>
   <a class="btn" href="export.php${qs ? '?' + qs : ''}">⬇ Export to Excel</a></div>
  <form class="panel row" id="clogf" style="align-items:flex-end">
   <label class="f" style="flex:1;min-width:180px">Search client / expo<input name="q" value="${esc(f.q)}"></label>
   <label class="f">Handled by<select name="user_id"><option value="">Everyone</option>${sales.map(u => `<option value="${u.id}" ${+f.user_id === +u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>
   <label class="f">Status<select name="status"><option value="">All</option>${['enquiry', 'quoted', 'won', 'rejected', 'completed'].map(s => `<option value="${s}" ${f.status === s ? 'selected' : ''}>${cap(s)}</option>`).join('')}</select></label>
   <label class="f">Expo from<input type="date" name="from" value="${f.from}"></label><label class="f">to<input type="date" name="to" value="${f.to}"></label>
   <button class="btn ghost">Apply</button>${Object.values(f).some(Boolean) ? '<button type="button" class="btn link" id="clogclear">Clear</button>' : ''}</form>
  <div class="kpis"><div class="kpi"><span>Clients</span><b>${d.clients.length}</b><small>${d.orders_n} orders</small></div><div class="kpi hl"><span>Business won</span><b>${inr(T.b)}</b></div><div class="kpi"><span>Received</span><b>${inr(T.r)}</b></div><div class="kpi"><span>Outstanding</span><b>${inr(T.d)}</b></div><div class="kpi"><span>Missed</span><b>${inr(T.m)}</b></div><div class="kpi"><span>Profit</span><b>${inr(T.p)}</b></div></div>
  <div class="log">${d.clients.length ? d.clients.map(c => `<details data-clog="${c.id}"><summary><b>${esc(c.company)}</b>${c.dnq ? '<span class="dnq">⛔ DO NOT QUOTE</span>' : ''}<span class="sub">${esc(c.city || '')} · ${esc(c.handlers.join(', '))}</span>
     <span style="margin-left:auto" class="row"><span class="sub">${c.won}/${c.orders.length} won</span><span class="num">${inr(c.business)}</span>${c.due > 0.5 ? `<span class="pill p-quoted">${inr(c.due)} due</span>` : c.business ? '<span class="pill p-ok">paid</span>' : ''}</span></summary>
     <div class="in">${c.orders.length ? `<div class="tw"><table><tr><th>Expo</th><th>Date</th><th>Area · type · stall</th><th>Status</th><th>Sales</th><th>Designer</th><th>Fabricator</th><th class="r">Bill</th><th class="r">Received</th><th class="r">Balance</th><th class="r">Profit</th></tr>
      ${c.orders.map(o => `<tr class="click" data-go="project-${o.id}"><td><b>${esc(o.expo)}</b><div class="sub">${esc(o.location || '')}</div></td><td class="num">${fd(o.start_date)}</td><td>${o.area_sqm ? num(o.area_sqm) + ' sqm' : '—'}${o.space_type ? ' · ' + esc(o.space_type) : ''}${o.stall_no ? ' · ' + esc(o.stall_no) : ''}</td><td>${pill(o.status)}${o.reason ? `<div class="sub">${esc(o.reason)}</div>` : ''}</td><td>${esc(o.owner)}</td><td>${esc(o.designed_by || '—')}</td><td>${esc(o.fabricator || '—')}</td><td class="r num">${o.total ? inr(o.total) : '—'}</td><td class="r num">${inr(o.received)}</td><td class="r num">${o.total ? inr(o.balance) : '—'}</td><td class="r num">${o.total ? inr(o.profit) : '—'}</td></tr>`).join('')}</table></div>` : '<div class="sub">No orders yet.</div>'}
     <div class="full" data-full="${c.id}"><div class="loading">Loading full history…</div></div></div></details>`).join('') : blank('No clients match these filters.')}</div>`;
  $('#clogf').onsubmit = e => { e.preventDefault(); C.clog = Object.fromEntries(new FormData(e.target)); refresh(); };
  if ($('#clogclear')) $('#clogclear').onclick = () => { C.clog = null; refresh(); };
  document.querySelectorAll('details[data-clog]').forEach(el => el.addEventListener('toggle', () => { if (el.open && !el.dataset.loaded) { el.dataset.loaded = 1; loadFull(el.dataset.clog); } }));
};
async function loadFull(id) {
  const box = document.querySelector(`[data-full="${id}"]`);
  try {
    const { client: c } = await api('client_full', { id });
    const tag = { 'Payment in': 'p-ok', 'Vendor paid': 'p-quoted', 'Loss': 'p-bad', 'Expense': 'p-off', 'Do not quote': 'p-bad', 'Follow-up': 'p-enquiry', 'Approval': 'p-pending', 'Approved': 'p-ok', 'Rejected': 'p-bad', 'Sent to customer': 'p-received' };
    box.innerHTML = `<div class="grid" style="margin-top:14px">
     <div class="inset"><h3 style="margin-bottom:6px">Client</h3><div>${esc(c.person || '—')}${c.designation ? ' · ' + esc(c.designation) : ''}</div><div class="sub">${esc(c.email || '')} ${esc(c.phone || '')}</div><div class="sub">${esc(c.location || '')}</div>${c.gst_no ? `<div class="sub">GSTIN ${esc(c.gst_no)}</div>` : ''}
      <div class="sub" style="margin-top:6px">Handled by <b>${esc(c.owner)}</b> · added ${fd(c.created_at)} by ${esc(c.created_by_name)}</div>
      ${c.contacts.length ? `<div style="margin-top:8px"><b class="sub">Others in the deal</b>${c.contacts.map(o => `<div class="sub">${esc(o.name)}${o.designation ? ' · ' + esc(o.designation) : ''} ${esc(o.phone || '')}</div>`).join('')}</div>` : ''}
      <div style="margin-top:8px">${c.briefs.length ? '<b class="sub">Briefs</b>' + fileChips(c.briefs) : ''}${c.cards.length ? '<b class="sub">Business cards</b>' + fileChips(c.cards) : ''}${c.gstcert.length ? '<b class="sub">GST certificate</b>' + fileChips(c.gstcert) : ''}</div></div>
     <div class="inset"><h3 style="margin-bottom:6px">Who followed up</h3>${c.followups.length ? `<div class="tw"><table>${c.followups.slice(0, 15).map(x => `<tr><td class="num">${fd(x.date)}</td><td><b>${esc(x.by)}</b><div class="sub">${esc(x.dept)}</div></td><td class="sub">${esc(x.what)}</td></tr>`).join('')}</table></div>` : '<div class="sub">No daily-report entries mention this client.</div>'}</div></div>
    ${c.orders.map(o => { const b = o.bill; return `<div class="inset" style="margin-top:12px"><div class="ph"><h3>${esc(o.expo)}${o.location ? ', ' + esc(o.location) : ''} ${pill(o.status)}</h3><a class="btn ghost sm" href="#project-${o.id}">Open order</a></div>
      <div class="grid g3 sub">
       <div><b>Expo</b><br>${fd(o.start_date)} – ${fd(o.end_date)}<br>${o.area_sqm ? num(o.area_sqm) + ' sqm' : '—'} · ${esc(o.space_type || '—')} · Stall ${esc(o.stall_no || '—')}</div>
       <div><b>People</b><br>Sales: ${esc(o.owner)}<br>Designer: ${esc(o.designed_by || '—')} (${o.revisions.length} correction${o.revisions.length === 1 ? '' : 's'})<br>Design approved: ${esc(o.design_approved_by || '—')}${o.design_submitted_on ? '<br>Design submitted: ' + fd(o.design_submitted_on) : ''}<br>Production: ${esc(o.ops_person || '—')}</div>
       <div><b>Fabrication</b><br>Vendor: ${esc(o.fabricator || '—')}<br>Vendor quotes: ${o.vquotes.length ? o.vquotes.map(v => `${esc(v.vendor)} ${inr(v.amount)}${+v.selected ? ' ✓' : ''}`).join(', ') : '—'}</div>
       <div><b>Price</b><br>Offered ${inr(o.offered)} · Agreed ${inr(o.agreed)}<br>Quotes: ${o.quotes.map(q => `V${q.version} ${inr(q.amount)}`).join(', ') || '—'}<br>Approved by: ${esc(o.approved_by || '—')}</div>
       <div><b>Money</b><br>Bill ${inr(b.total)} (GST ${inr(b.gst)}, extras ${inr(b.extras)})<br>Received ${inr(b.received)} · <span style="color:${b.balance > 0.5 ? 'var(--bad)' : 'var(--ok)'}">Balance ${inr(b.balance)}</span></div>
       <div><b>Costs & profit</b><br>Vendor ${inr(b.vendor_paid)} · Expenses ${inr(b.expenses)} · Losses ${inr(b.losses)}<br>Profit <b>${inr(b.profit)}</b></div>
      </div>${o.status === 'rejected' ? `<div class="sub" style="margin-top:6px"><b>Rejected by ${o.rejected_by === 'us' ? 'Zest' : 'client'}:</b> ${esc(o.reason || '')} ${esc(o.rejection_note || '')}</div>` : ''}
      <div class="row" style="margin-top:8px">${['pbrief', 'floor', 'final', 'wd'].filter(k => o.files[k].length).map(k => `<span class="sub">${{ pbrief: 'Brief', floor: 'Floor plan', final: 'Final design', wd: 'Working drawing' }[k]}:</span>${fileChips(o.files[k])}`).join('')}</div></div>`; }).join('')}
    <div class="inset" style="margin-top:12px"><h3 style="margin-bottom:6px">Full timeline</h3>${c.timeline.length ? `<div class="tw"><table>${c.timeline.map(x => `<tr><td class="num" style="white-space:nowrap">${fd(x.date)}</td><td><span class="pill ${tag[x.type] || 'p-off'}">${esc(x.type)}</span></td><td>${esc(x.text)}</td></tr>`).join('')}</table></div>` : '<div class="sub">Nothing yet.</div>'}</div>`;
  } catch (e) { box.innerHTML = `<div class="alert bad"><span class="m">${esc(e.message)}</span></div>`; }
}

// ---------- DEPARTMENT WORK: shared bits ----------
const MOD_LABEL = { records: 'Clients & orders', leads: 'Expo data (research)', calls: 'Expo data (telecalling)', design: 'Design jobs', ops: 'Production jobs', accounts: 'Accounts', none: 'Daily report only' };
const modOf = dept => (B.dept_modules || {})[dept] || 'none';
const usersOfMod = m => { const u = B.users.filter(x => +x.active && x.role === 'employee' && modOf(x.department) === m); return u.length ? u : B.users.filter(x => +x.active && x.role === 'employee'); };
const SIDES = { 1: '1 side open', 2: '2 sides open (corner)', 3: '3 sides open', 4: '4 sides open (island)' };
const sidesTxt = v => SIDES[+v] || '—';
const UNITS = ['ft', 'm', 'in', 'cm', 'mm'];
const unitSel = (path, u) => `<select data-op="${path}" aria-label="Unit" style="max-width:80px">${UNITS.map(x => `<option ${x === (u || 'ft') ? 'selected' : ''}>${x}</option>`).join('')}</select>`;
const link = u => u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a>` : '—';
function setPath(o, path, v) { const k = path.split('.'); let x = o; for (let i = 0; i < k.length - 1; i++) x = x[k[i]] = x[k[i]] ?? (isNaN(k[i + 1]) ? {} : []); x[k[k.length - 1]] = v; }

// ---------- EXPO DATA (research + telecalling) ----------
routes.leads = async () => {
  const d = await api('lexpos', { q: C.lq || '' });
  const calls = (B.modules || [B.module]).includes('calls');
  view().innerHTML = `
  <div class="head"><div><h1>Expo data</h1><p>${calls ? 'Expos you are calling exhibitors for.' : 'Expos you are collecting exhibitor data for.'} Open an expo to add or correct entries.</p></div><button class="btn" id="limp-open">⬆ Import from Excel</button></div>
  ${C.limp ? limpPanel(C.limp, d) : ''}
  <form class="panel" id="lx-new"><h2>Add an expo</h2><p class="sub" style="margin-top:0">If a colleague already added the same expo, pick it from the suggestions — your entries will sit under the same expo.</p>
   <div class="grid g3"><label class="f">Expo name *<input name="name" required list="expo-list" autocomplete="off"></label><label class="f">Expo date<input type="date" name="edate"></label><label class="f">Expo location / city<input name="city"></label><label class="f">Expo website<input name="website" placeholder="www.example.com"></label></div>
   <datalist id="expo-list">${d.all_expos.map(e => `<option value="${esc(e.name)}">${esc([e.city, e.edate ? fd(e.edate) : ''].filter(Boolean).join(' · '))}</option>`).join('')}</datalist>
   <div style="margin-top:10px"><button class="btn">+ Add expo</button></div></form>
  <div class="panel"><div class="ph"><h2>My expos</h2><input id="lq" placeholder="Search expo or city" value="${esc(C.lq || '')}" style="max-width:260px"></div>
   ${d.expos.length ? `<div class="tw"><table><tr><th>Expo</th><th>Date</th><th>City</th><th>Website</th><th class="r">My entries</th><th>Last entry</th></tr>
   ${d.expos.map(e => `<tr class="click" data-go="lexpo-${e.id}"><td><b>${esc(e.name)}</b></td><td class="num">${fd(e.edate)}</td><td>${esc(e.city || '—')}</td><td>${link(e.website)}</td><td class="r num">${e.entries}</td><td class="num">${fd(e.last)}</td></tr>`).join('')}</table></div>`
   : blank('No expos yet. Add the expo you are working on above.')}</div>`;
  $('#limp-open').onclick = () => { C.limp = C.limp ? null : { step: 'file', user_id: String(B.me.id) }; refresh(); };
  limpWire(d);
  $('#lx-new').onsubmit = async e => { e.preventDefault(); const r = await act(() => api('lexpo_save', Object.fromEntries(new FormData(e.target))), 'Expo ready').catch(() => null); if (r) location.hash = '#lexpo-' + r.id; };
  let tq; $('#lq').oninput = e => { clearTimeout(tq); tq = setTimeout(() => { C.lq = e.target.value.trim(); refresh().then(() => { const i = $('#lq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 350); };
};

routes.lexpo = async ({ id }) => {
  const d = await api('lexpo', { id, user_id: asAdmin('leadlog') ? (C.lxu || '') : '', heat: C.lxh || '' });
  C.lexpo = d; const x = d.expo;
  const admin = asAdmin('leadlog');
  const showNotes = admin ? true : (B.modules || [B.module]).includes('calls');
  const canDel = e => admin || (+e.user_id === +B.me.id && String(e.created_at).slice(0, 10) === B.today);
  const cols = 7 + (showNotes ? 1 : 0) + (admin ? 3 : 0);
  const people = admin ? [...new Map(d.entries.map(e => [e.user_id, e.entered_by])).entries()] : [];
  const row = (e, i) => C.leditId === +e.id
    ? `<tr><td colspan="${cols + 1}" style="background:var(--gold-soft)"><form data-ledit="${e.id}"><div class="grid g3">
        <label class="f">Company name *<input name="company" required value="${esc(e.company)}"></label><label class="f">Contact person<input name="person" value="${esc(e.person || '')}"></label>
        <label class="f">Phone<input name="phone" value="${esc(e.phone || '')}"></label><label class="f">Email<input name="email" type="email" value="${esc(e.email || '')}"></label>
        <label class="f">How hot is this lead?<select name="heat">${heatOpts(e.heat)}</select></label>
        ${showNotes ? `<label class="f wide">Comments / notes<textarea name="notes">${esc(e.notes || '')}</textarea></label>` : ''}</div>
        <div class="row" style="margin-top:8px"><button class="btn sm">Save changes</button><button type="button" class="btn ghost sm" data-lcancel="1">Cancel</button></div></form></td></tr>`
    : `<tr>${admin ? `<td><input type="checkbox" data-lsel="${e.id}" aria-label="Select ${esc(e.company)}"></td>` : ''}<td class="num">${i + 1}</td><td><b>${esc(e.company)}</b></td><td>${esc(e.person || '')}</td><td class="num">${esc(e.phone || '')}</td><td>${esc(e.email || '')}</td>${showNotes ? `<td>${esc(e.notes || '')}</td>` : ''}<td>${admin || +e.user_id === +B.me.id || +e.assigned_to === +B.me.id ? `<select data-lheat="${e.id}" class="heatsel" style="${heatStyle(e.heat)}">${heatOpts(e.heat)}</select>` : heatPill(e.heat)}</td>${admin ? `<td>${asgSel(e.id, e.assigned_to)}${e.assigned_name ? `${e.follow ? `<div class="sub" title="${esc(e.follow)}">✎ ${esc(String(e.follow).slice(0, 60))}${e.follow.length > 60 ? '…' : ''}</div>` : '<div class="sub">not followed up yet</div>'}` : ''}</td><td>${esc(e.entered_by || '—')}<div class="sub">${esc(e.dept)}</div></td>` : ''}<td class="num">${fd(e.created_at)}${e.updated_at ? '<div class="sub">edited</div>' : ''}</td>
       <td class="r" style="white-space:nowrap">${admin || +e.user_id === +B.me.id ? `<button class="btn link" data-ledit-open="${e.id}">✎ Edit</button>` : ''}${canDel(e) ? `<button class="btn link" data-ldel="${e.id}" aria-label="Delete">✕</button>` : ''}</td></tr>`;
  view().innerHTML = `
  <div class="head"><div><div class="crumb"><a href="#${admin ? 'leadlog' : 'leads'}">← ${admin ? 'Expo data log' : 'Expo data'}</a></div><h1>${esc(x.name)}</h1>
   <p>${fd(x.edate)} · ${esc(x.city || 'city not set')} · ${link(x.website)}${admin ? ` · added by ${esc(x.created_by_name)}` : ''}</p></div>
   <div class="row">${d.can_edit_expo ? '<button class="btn ghost" id="lx-edit-open">Edit expo details</button>' : ''}${admin ? `<a class="btn" href="export_leads.php?expo_id=${x.id}${C.lxu ? '&user_id=' + C.lxu : ''}">⬇ Export to Excel</a>` : ''}</div></div>
  <form class="panel" id="lx-edit" hidden><h3>Expo details</h3><div class="grid g3"><label class="f">Expo name *<input name="name" required value="${esc(x.name)}"></label><label class="f">Expo date<input type="date" name="edate" value="${esc(x.edate || '')}"></label><label class="f">Expo location / city<input name="city" value="${esc(x.city || '')}"></label><label class="f">Expo website<input name="website" value="${esc(x.website || '')}"></label></div>
   <div class="row" style="margin-top:10px"><button class="btn">Save</button><button type="button" class="btn ghost" id="lx-edit-cancel">Cancel</button></div></form>
  <div class="panel"><div class="ph"><h2>${admin ? 'All entries' : 'My entries'} <span class="sub">(${d.entries.length})</span></h2>
   ${admin && people.length > 1 || C.lxu ? `<label class="f" style="min-width:200px">Entered by<select id="lxu"><option value="">Everyone</option>${(people.length ? people : []).map(([uid, nm]) => `<option value="${uid}" ${+C.lxu === +uid ? 'selected' : ''}>${esc(nm)}</option>`).join('')}${C.lxu && !people.some(([u]) => +u === +C.lxu) ? `<option value="${C.lxu}" selected>${esc(userName(C.lxu))}</option>` : ''}</select></label>` : ''}</div>
   <div class="row" style="flex-wrap:wrap;gap:8px;margin-bottom:8px"><label class="f" style="min-width:180px">Show<select id="lxh"><option value="">All leads</option>${HEAT.map(([k, l]) => `<option value="${k}" ${C.lxh === k ? 'selected' : ''}>${l}</option>`).join('')}<option value="none" ${C.lxh === 'none' ? 'selected' : ''}>Not marked yet</option></select></label>
    ${admin && d.entries.length ? `<div class="row inset" style="gap:8px;align-items:flex-end;flex-wrap:wrap;padding:8px 10px"><label class="row" style="gap:6px;align-self:center"><input type="checkbox" id="lsel-all"> Select all</label><label class="f" style="min-width:200px">Assign ticked leads to<select id="lasg-to"><option value="">Pick a person</option>${B.users.filter(u => +u.active).map(u => `<option value="${u.id}">${esc(u.name)} · ${esc(u.department)}</option>`).join('')}</select></label><button class="btn sm" id="lasg-go">Assign</button><button class="btn link" id="lasg-back">Take back ticked</button><span class="sub" id="lsel-n">0 ticked</span></div>` : ''}</div>
   ${d.entries.length ? `<div class="tw tall"><table><thead><tr>${admin ? '<th></th>' : ''}<th>Sl</th><th>Company</th><th>Contact person</th><th>Phone</th><th>Email</th>${showNotes ? '<th>Comments / notes</th>' : ''}<th>How hot</th>${admin ? '<th>Assigned to</th><th>Entered by</th>' : ''}<th>Added</th><th></th></tr></thead><tbody>${d.entries.map(row).join('')}</tbody></table></div>` : `<div class="empty">${C.lxh ? 'No entries with this mark.' : 'No entries yet. Add the first one below.'}</div>`}
   <form class="inset" id="lead-add" style="margin-top:12px"><div class="grid g3"><label class="f">Company name *<input name="company" required></label><label class="f">Contact person<input name="person"></label><label class="f">Phone number<input name="phone" type="tel"></label><label class="f">Email<input name="email" type="email"></label><label class="f">How hot is this lead?<select name="heat">${heatOpts('')}</select></label>
    ${showNotes ? '<label class="f wide">Comments / notes <span class="sub" style="font-weight:400">(after speaking to the person)</span><textarea name="notes"></textarea></label>' : ''}</div>
    <div class="row" style="margin-top:8px"><button class="btn">+ Add entry</button><span class="sub">Tip: press Enter to add and start the next one.</span></div></form>
   <details class="inset" style="margin-top:12px"><summary><b>Paste many rows from Excel</b> <span class="sub">— copy the rows in Excel and paste here</span></summary>
    <p class="sub">Column order: <b>Company | Contact person | Phone | Email${showNotes ? ' | Comments' : ''}</b>. A header row is skipped. Companies already in this expo are skipped.</p>
    <textarea id="lx-paste" style="min-height:120px" placeholder="Paste here"></textarea><div class="row" style="margin-top:8px"><button class="btn ghost sm" id="lx-paste-go">Add pasted rows</button><span class="sub" id="lx-paste-n"></span></div></details>
  </div>`;
  lxWire(d);
};

// ---------- how hot is a lead · assigning leads ----------
const HEAT = [['hot', '🔥 Hot', '#c0392b', '#fdecea'], ['warm', 'Prospective', '#b45309', '#fef3e2'], ['try', 'Can try', '#8a6d00', '#fdf8dc'], ['cold', 'Not now', '#5b6b7a', '#eef1f5'], ['no', 'Not interested', '#6b6b6b', '#f1f1f1']];
const heatOf = h => HEAT.find(x => x[0] === h);
const heatOpts = cur => `<option value="">— mark —</option>${HEAT.map(([k, l]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${l}</option>`).join('')}`;
const heatStyle = h => { const x = heatOf(h); return x ? `color:${x[2]};background:${x[3]};font-weight:600;border-color:${x[2]}55` : ''; };
const heatPill = h => { const x = heatOf(h); return x ? `<span class="pill" style="color:${x[2]};background:${x[3]}">${x[1]}</span>` : '<span class="sub">—</span>'; };
const asgSel = (id, cur) => `<select data-lasg1="${id}" style="min-width:150px"><option value="0">— not assigned —</option>${B.users.filter(u => +u.active).map(u => `<option value="${u.id}" ${+u.id === +cur ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>`;
function heatWire(root) {
  root.querySelectorAll('[data-lasg1]').forEach(sel => sel.onchange = async () => {
    await act(() => api('lead_assign', { ids: [+sel.dataset.lasg1], user_id: +sel.value }), +sel.value ? 'Assigned to ' + userName(sel.value) : 'Assignment removed').catch(() => {});
  });
  root.querySelectorAll('[data-lheat]').forEach(sel => sel.onchange = async () => {
    sel.setAttribute('style', heatStyle(sel.value));
    await act(() => api('lead_heat', { id: sel.dataset.lheat, heat: sel.value }), sel.value ? 'Marked ' + heatOf(sel.value)[1].replace('🔥 ', '') : 'Mark removed').catch(() => {});
  });
}
function lxWire(d) {
  heatWire(view());
  const h = $('#lxh'); if (h) h.onchange = () => { C.lxh = h.value; refresh(); };
  const all = $('#lsel-all'); if (!all) return;
  const ticked = () => [...document.querySelectorAll('[data-lsel]:checked')].map(c => +c.dataset.lsel);
  const cnt = () => { $('#lsel-n').textContent = ticked().length + ' ticked'; };
  all.onchange = () => { document.querySelectorAll('[data-lsel]').forEach(c => c.checked = all.checked); cnt(); };
  document.querySelectorAll('[data-lsel]').forEach(c => c.onchange = cnt);
  $('#lasg-go').onclick = async () => { const ids = ticked(), to = $('#lasg-to').value; if (!ids.length) return toast('Tick the leads to assign', true); if (!to) return toast('Pick who should work on them', true);
    const ok = await act(() => api('lead_assign', { ids, user_id: to }), `${ids.length} lead${ids.length > 1 ? 's' : ''} assigned to ${userName(to)}`).catch(() => null); if (ok) refresh(); };
  $('#lasg-back').onclick = async () => { const ids = ticked(); if (!ids.length) return toast('Tick the leads to take back', true);
    const ok = await act(() => api('lead_assign', { ids, user_id: 0 }), 'Taken back').catch(() => null); if (ok) refresh(); };
}

// leads assigned to me: follow up, mark how hot, turn into a client
routes.myleads = async () => {
  const f = C.mlf || (C.mlf = { heat: '', q: '' });
  const d = await api('my_leads', f); const n = k => d.counts[k] || 0, total = Object.values(d.counts).reduce((a, b) => a + b, 0);
  view().innerHTML = `<div class="head"><div><h1>Assigned leads</h1><p>Leads given to you to follow up. Call or message them, write what happened, and mark how hot each one is — hot leads stay on top.</p></div></div>
  <div class="kpis">${[['', 'All', total], ...HEAT.map(([k, l]) => [k, l, n(k)]), ['none', 'Not marked yet', n('none')]].map(([k, l, v]) => `<a class="kpi ${f.heat === k ? 'hl' : ''}" href="#myleads" data-mlh="${k}" style="text-decoration:none;${f.heat === k ? '' : 'color:inherit'}"><span>${l}</span><b>${v}</b></a>`).join('')}</div>
  <div class="panel"><div class="ph"><h2>${f.heat ? (heatOf(f.heat)?.[1] || 'Not marked yet') : 'All assigned leads'} <span class="sub">(${d.rows.length})</span></h2><input id="mlq" placeholder="Search company, person or expo" value="${esc(f.q)}" style="max-width:280px"></div>
   ${d.rows.length ? `<div class="tw"><table><tr><th>Company</th><th>Contact</th><th>Expo</th><th>From the caller / researcher</th><th>How hot</th><th>My follow-up notes</th><th></th></tr>
   ${d.rows.map(l => `<tr><td><b>${esc(l.company)}</b><div class="sub">assigned ${fd(l.assigned_at)}${l.assigned_by_name ? ' by ' + esc(l.assigned_by_name) : ''}</div></td>
    <td>${esc(l.person || '')}${l.phone ? `<div class="num">${esc(l.phone)} ${waBtn(l.phone, `Hello ${l.person ? l.person.split(' ')[0] : ''}, this is ${B.me.name} from Zest Exhibitions. `, 'WhatsApp')}</div>` : ''}${l.email ? `<div class="sub">${esc(l.email)}</div>` : ''}</td>
    <td>${esc(l.expo)}<div class="sub">${fd(l.edate)}${l.expo_city ? ' · ' + esc(l.expo_city) : ''}</div></td><td class="sub" style="max-width:240px">${esc(l.notes || '')}<div>— ${esc(l.entered_by || '')}</div></td>
    <td><select data-lheat="${l.id}" style="${heatStyle(l.heat)}">${heatOpts(l.heat)}</select></td>
    <td style="min-width:220px"><textarea data-lfollow="${l.id}" rows="2" placeholder="What happened? Next step?">${esc(l.follow || '')}</textarea>${l.follow_at ? `<div class="sub">updated ${fd(l.follow_at)}</div>` : ''}</td>
    <td class="r">${B.records ? `<button class="btn ghost sm" data-l2c="${l.id}">Make client →</button>` : ''}</td></tr>`).join('')}</table></div>` : blank(f.heat || f.q ? 'Nothing here with this filter.' : 'No leads assigned to you yet.')}</div>`;
  heatWire(view());
  view().querySelectorAll('[data-mlh]').forEach(a => a.onclick = e => { e.preventDefault(); f.heat = a.dataset.mlh; refresh(); });
  $('#mlq').oninput = e => { f.q = e.target.value; clearTimeout(C.mlT); C.mlT = setTimeout(() => refresh().then(() => { const i = $('#mlq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }), 350); };
  view().querySelectorAll('[data-lfollow]').forEach(t => t.onchange = () => act(() => api('lead_follow', { id: t.dataset.lfollow, follow: t.value }), 'Notes saved').then(() => reboot().then(() => renderNav('myleads'))).catch(() => {}));
  view().querySelectorAll('[data-l2c]').forEach(b => b.onclick = () => { const l = d.rows.find(x => +x.id === +b.dataset.l2c);
    newClient = { company: l.company, email: l.email || '', phone: l.phone || '', person: l.person || '', designation: '', city: '', location: '', gst_no: '', notes: [`Lead from ${l.expo} data (${l.entered_by || ''})`, l.notes, l.follow].filter(Boolean).join('\n'), owner_id: '', contacts: [], cards: [], briefs: [], gstcert: [],
      expo: { expo: l.expo, location: l.expo_city || '', start_date: l.edate || '', area_sqm: '', space_type: '', sides_open: '', stall_no: '' } }; location.hash = '#newclient'; });
};
// ---------- admin: import an exhibitor list (Excel / CSV) into the expo data log ----------
const LIMP_F = [['company', 'Company *', 'company|companyname|exhibitor|exhibitorname|organisation|organization|firm|brand|name'], ['person', 'Contact person', 'contactperson|person|contactname|contact|personname|name|fullname'],
  ['designation', 'Designation', 'designation|title|jobtitle|position'], ['phone', 'Phone', 'phone|mobile|mobileno|mobilenumber|phoneno|phonenumber|contactno|contactnumber|cell|whatsapp|tel|telephone|mob'],
  ['email', 'Email', 'email|emailid|emailaddress|mail|mailid'], ['city', 'City', 'city|location|town|state'], ['website', 'Website', 'website|web|url|site'], ['stall', 'Stall / hall', 'stall|stallno|booth|boothno|hall|hallno|standno|stand'], ['notes', 'Notes / comments', 'note|notes|remarks|remark|comment|comments|products|category'], ['heat', 'How hot (Hot / Prospective / Can try / Not now / Not interested)', 'hot|heat|leadstatus|priority|temperature|status']];
function limpGuess(headers) {
  const map = {}, used = new Set(), H = headers.map(impNorm);
  for (const pass of [0, 1]) for (const [k, , syn] of LIMP_F) { if (map[k] !== undefined) continue; const S = syn.split('|');
    const i = H.findIndex((h, j) => !used.has(j) && h && (pass ? S.some(x => x.length > 3 && h.includes(x)) : S.includes(h))); if (i >= 0) { map[k] = i; used.add(i); } }
  return map;
}
const limpRow = (I, r) => { const o = { _row: r.n }; LIMP_F.forEach(([k]) => { const j = I.map[k]; if (j !== undefined && j !== '') o[k] = r.c[j] || ''; }); return o; };
function limpPanel(I, d) {
  const who = B.users.filter(u => +u.active);
  const top = `<div class="grid g3"><label class="f">Expo *<input data-limp="expo" list="limp-expos" value="${esc(I.expo || '')}" placeholder="Pick an expo or type a new one"></label>
    <datalist id="limp-expos">${d.all_expos.map(e => `<option value="${esc(e.name)}">${esc([e.city, e.edate ? fd(e.edate) : ''].filter(Boolean).join(' · '))}</option>`).join('')}</datalist>
    <label class="f">Expo date <span class="sub" style="font-weight:400">(new expo only)</span><input type="date" data-limp="edate" value="${esc(I.edate || '')}"></label>
    ${isAdmin() ? `<label class="f">Entries belong to<select data-limp="user_id">${who.map(u => `<option value="${u.id}" ${+u.id === +I.user_id ? 'selected' : ''}>${esc(u.name)} · ${esc(u.department)}</option>`).join('')}</select></label>` : ''}</div>`;
  let body;
  if (I.step === 'done') {
    const R = I.res;
    body = `<div class="alert ${R.added ? '' : 'warn'}"><b>${R.added} entr${R.added === 1 ? 'y' : 'ies'} added to ${esc(I.expo)}</b><span class="m">${R.skipped.length ? `${R.skipped.length} row${R.skipped.length === 1 ? '' : 's'} skipped.` : 'Nothing skipped.'}</span></div>
     ${R.skipped.length ? `<div class="tw" style="margin-top:8px;max-height:220px;overflow:auto"><table><tr><th>Sheet row</th><th>Why skipped</th></tr>${R.skipped.slice(0, 300).map(x => `<tr><td class="num">${x.row}</td><td>${esc(x.why)}</td></tr>`).join('')}</table></div>` : ''}
     <div class="row" style="margin-top:10px">${R.expo_id ? `<a class="btn sm" href="#lexpo-${R.expo_id}">Open this expo</a>` : ''}<button class="btn ghost sm" data-limpx="again">Import another file</button><button class="btn link" data-limpx="close">Close</button></div>`;
  } else if (I.step === 'map') {
    const prev = I.rows.slice(0, 5).map(r => limpRow(I, r)), F = LIMP_F.filter(([k]) => I.map[k] !== undefined && I.map[k] !== '');
    const opt = k => `<option value="">— not in sheet —</option>${I.headers.map((h, j) => `<option value="${j}" ${I.map[k] !== undefined && I.map[k] !== '' && +I.map[k] === j ? 'selected' : ''}>${impCol(j)}: ${esc(h || '(no heading)')}</option>`).join('')}`;
    body = `<div class="sub" style="margin-bottom:8px"><b>${esc(I.name)}</b> · ${I.rows.length} row${I.rows.length === 1 ? '' : 's'} found. Check which column goes where — the CRM has guessed from the headings.</div>${top}
     <div class="grid g3" style="margin-top:10px">${LIMP_F.map(([k, l]) => `<label class="f">${l}<select data-limpmap="${k}">${opt(k)}</select></label>`).join('')}</div>
     <p class="sub">Designation, city, website and stall go into the notes of each entry. Companies already in this expo are skipped.</p>
     <h3 style="margin-top:10px">Preview — first ${prev.length} rows</h3>${F.length ? `<div class="tw"><table><tr>${F.map(([, l]) => `<th>${l.replace(' *', '')}</th>`).join('')}</tr>${prev.map(o => `<tr>${F.map(([k]) => `<td>${esc(o[k] || '')}</td>`).join('')}</tr>`).join('')}</table></div>` : ''}
     <div class="row" style="margin-top:10px"><button class="btn" data-limpx="go">Import ${I.rows.length} row${I.rows.length === 1 ? '' : 's'}</button><button class="btn ghost sm" data-limpx="again">Choose another file</button><button class="btn link" data-limpx="close">Cancel</button><span class="sub" id="limp-prog"></span></div>`;
  } else {
    body = `<p class="sub" style="margin-top:0">Bring an exhibitor list (Excel .xlsx or CSV) into an expo. The first row should have the column names — e.g. Company, Contact person, Phone, Email.</p>${top}
     <div class="grid g3" style="margin-top:10px"><label class="f">Excel / CSV file *<input type="file" id="limp-file" accept=".xlsx,.xlsm,.xls,.csv"></label></div><span class="sub" id="limp-prog"></span>
     <div class="row" style="margin-top:10px"><button class="btn link" data-limpx="close">Cancel</button></div>`;
  }
  return `<div class="panel" id="limppanel"><h2>Import expo data from Excel</h2>${body}</div>`;
}
function limpWire(d) {
  const P = $('#limppanel'); if (!P) return; const I = C.limp;
  P.querySelectorAll('[data-limp]').forEach(el => el.addEventListener('input', () => { I[el.dataset.limp] = el.value; }));
  P.querySelectorAll('[data-limp]').forEach(el => el.addEventListener('change', () => { I[el.dataset.limp] = el.value; }));
  P.querySelectorAll('[data-limpmap]').forEach(el => el.addEventListener('change', () => { I.map[el.dataset.limpmap] = el.value === '' ? '' : +el.value; refresh(); }));
  const fi = $('#limp-file'); if (fi) fi.onchange = async () => {
    const file = fi.files[0]; if (!file) return; $('#limp-prog').textContent = 'Reading the file…';
    try { const r = await impRead(file); if (!r.rows.length) throw new Error('No rows found under the headings.'); Object.assign(I, r, { step: 'map', map: limpGuess(r.headers) }); refresh(); }
    catch (e) { $('#limp-prog').textContent = ''; toast(e.message || 'Could not read this file', true); }
  };
  P.querySelectorAll('[data-limpx]').forEach(b => b.onclick = async () => {
    const x = b.dataset.limpx;
    if (x === 'close') { C.limp = null; return refresh(); }
    if (x === 'again') { C.limp = { step: 'file', expo: I.expo, edate: I.edate, user_id: I.user_id }; return refresh(); }
    const nm = (I.expo || '').trim(); if (!nm) return toast('Pick the expo, or type a new expo name', true);
    if (I.map.company === undefined || I.map.company === '') return toast('Pick the Company column', true);
    const ex = d.all_expos.find(e => e.name.trim().toLowerCase() === nm.toLowerCase());
    b.disabled = true; const all = I.rows.map(r => limpRow(I, r)), R = { added: 0, skipped: [], expo_id: ex ? ex.id : 0 };
    try {
      for (let i = 0; i < all.length; i += 400) {
        $('#limp-prog').textContent = `Saving ${Math.min(i + 400, all.length)} of ${all.length}…`;
        const r = await api('lead_import', { expo_id: R.expo_id || '', expo_name: nm, edate: I.edate || '', user_id: I.user_id, rows: all.slice(i, i + 400) });
        R.added += r.added; R.skipped.push(...r.skipped); R.expo_id = r.expo_id;
      }
      Object.assign(I, { step: 'done', res: R }); toast(`${R.added} entries imported`); refresh();
    } catch (e) { b.disabled = false; $('#limp-prog').textContent = `Stopped: ${e.message}. ${R.added} were saved before this.`; }
  });
}
routes.leadlog = async () => {
  const f = C.llog || (C.llog = { q: '', user_id: '', dept: '', from: '', to: '' });
  const d = await api('lexpos', f);
  const depts = B.departments.filter(x => ['leads', 'calls'].includes(modOf(x)));
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const total = d.expos.reduce((s, e) => s + e.entries, 0), today = d.people.reduce((s, p) => s + p.today, 0);
  view().innerHTML = `
  <div class="head"><div><h1>Expo data log</h1><p>Exhibitor data collected by research and telecalling. Open an expo to see every entry.</p></div><div class="row"><button class="btn ghost" id="limp-open">⬆ Import from Excel</button><a class="btn" href="export_leads.php${qs ? '?' + qs : ''}">⬇ Export to Excel</a></div></div>
  ${C.limp ? limpPanel(C.limp, d) : ''}
  ${!d.expos.some(e => e.entries) && !C.limp ? `<div class="alert"><b>Where the entries come from</b><span class="m">Data Research and Telecalling staff add exhibitors from their login: <b>Expo data → open an expo → + Add entry</b> (or paste rows from Excel). You can also bring a whole exhibitor list in with <b>⬆ Import from Excel</b> above.</span></div>` : ''}
  <form class="panel row" id="llogf" style="align-items:flex-end">
   <label class="f" style="flex:1;min-width:180px">Search expo / city<input name="q" value="${esc(f.q)}"></label>
   <label class="f">Employee<select name="user_id"><option value="">Everyone</option>${d.people.map(p => `<option value="${p.id}" ${+f.user_id === +p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
   <label class="f">Department<select name="dept"><option value="">All</option>${depts.map(x => `<option ${f.dept === x ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label>
   <label class="f">Entered from<input type="date" name="from" value="${f.from}"></label><label class="f">to<input type="date" name="to" value="${f.to}"></label>
   <button class="btn ghost">Apply</button>${Object.values(f).some(Boolean) ? '<button type="button" class="btn link" id="llogclear">Clear</button>' : ''}</form>
  <div class="kpis"><div class="kpi"><span>Expos</span><b>${d.expos.length}</b></div><div class="kpi hl"><span>Entries</span><b>${total}</b><small>in this view</small></div><div class="kpi"><span>Entries today</span><b>${today}</b><small>all employees</small></div></div>
  ${d.people.length ? `<div class="panel"><h2>By employee</h2><div class="tw"><table><tr><th>Employee</th><th>Department</th><th class="r">Today</th><th class="r">This month</th><th class="r">All time</th></tr>${d.people.map(p => `<tr class="${p.total ? 'click' : ''}" ${p.total ? `data-llu="${p.id}" title="Show only ${esc(p.name)}'s entries"` : ''}><td><b>${esc(p.name)}</b>${p.total ? ' <span class="sub">· view entries →</span>' : ''}</td><td>${esc(p.dept)}</td><td class="r num">${p.today}</td><td class="r num">${p.month}</td><td class="r num">${p.total}</td></tr>`).join('')}</table></div></div>` : ''}
  <div class="log">${d.expos.length ? d.expos.map(e => `<details data-lx="${e.id}"><summary><b>${esc(e.name)}</b><span class="sub">${fd(e.edate)} · ${esc(e.city || '—')}</span><span class="sub">${esc(e.by.map(b => `${b.name} (${b.n})`).join(', ') || 'no entries yet')}</span>
     <span style="margin-left:auto" class="row"><span class="num">${e.entries} entr${e.entries === 1 ? 'y' : 'ies'}</span><span class="sub">last ${fd(e.last)}</span></span></summary>
     <div class="in"><div class="row" style="margin-bottom:8px"><span class="sub">${link(e.website)}</span><a class="btn ghost sm" href="#lexpo-${e.id}">Open & edit</a><a class="btn ghost sm" href="export_leads.php?expo_id=${e.id}${f.user_id ? '&user_id=' + f.user_id : ''}">⬇ Export this expo</a></div><div data-lxbody="${e.id}"><div class="loading">Loading entries…</div></div></div></details>`).join('') : blank('No expo data in this view.')}</div>`;
  $('#limp-open').onclick = () => { C.limp = C.limp ? null : { step: 'file', user_id: String(B.me.id) }; refresh(); };
  limpWire(d);
  document.querySelectorAll('[data-llu]').forEach(r => r.onclick = () => { C.llog = { ...(C.llog || {}), user_id: r.dataset.llu }; refresh().then(() => { const x = document.querySelector('details[data-lx]'); if (x) { x.open = true; x.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }); });
  $('#llogf').onsubmit = e => { e.preventDefault(); C.llog = Object.fromEntries(new FormData(e.target)); refresh(); };
  if ($('#llogclear')) $('#llogclear').onclick = () => { C.llog = null; refresh(); };
  document.querySelectorAll('details[data-lx]').forEach(el => el.addEventListener('toggle', async () => {
    if (!el.open || el.dataset.loaded) return; el.dataset.loaded = 1;
    const box = el.querySelector('[data-lxbody]');
    try {
      const r = await api('lexpo', { id: el.dataset.lx, user_id: f.user_id || '' });
      box.innerHTML = r.entries.length ? `<div class="tw tall"><table><thead><tr><th>Sl</th><th>Company</th><th>Contact</th><th>Comments / notes</th><th>How hot</th><th>Assigned to</th><th>Entered</th></tr></thead><tbody>${r.entries.map((x, i) => `<tr><td class="num">${i + 1}</td><td><b>${esc(x.company)}</b></td><td>${esc(x.person || '')}${x.phone ? `<div class="num">${esc(x.phone)}</div>` : ''}${x.email ? `<div class="sub" style="word-break:break-all">${esc(x.email)}</div>` : ''}</td><td class="sub" style="max-width:260px">${esc(x.notes || '')}</td><td><select data-lheat="${x.id}" style="${heatStyle(x.heat)}">${heatOpts(x.heat)}</select></td><td>${asgSel(x.id, x.assigned_to)}</td><td>${esc(x.entered_by || '—')}<div class="sub">${fd(x.created_at)}</div></td></tr>`).join('')}</tbody></table></div><div class="sub" style="margin-top:6px">Pick a name under “Assigned to” to give a lead to someone. To assign many at once: <a href="#lexpo-${el.dataset.lx}">Open & edit</a> → tick the entries → Assign.</div>` : '<div class="sub">No entries.</div>';
      heatWire(box);
    } catch (err) { box.innerHTML = `<div class="alert bad"><span class="m">${esc(err.message)}</span></div>`; }
  }));
};

// ---------- DESIGN JOBS (designer) ----------
routes.mydesign = async () => {
  const d = await api('design_jobs');
  const pdf = (ent, id, label) => upBtn(ent, id, label, '.pdf');
  view().innerHTML = `
  <div class="head"><div><h1>My design jobs</h1><p>Jobs assigned to you by Zest. Fill the submission date and notes, and upload your design and working drawing as PDF.</p></div></div>
  ${d.jobs.length ? d.jobs.map(j => `<form class="panel" data-dsave="${j.id}">
    <div class="ph"><h2>${esc(j.expo)} · ${esc(j.company)}</h2>${j.design_submitted_on ? '<span class="pill p-ok">submitted</span>' : '<span class="pill p-pending">pending</span>'}</div>
    <div class="grid g3 sub" style="margin-bottom:12px">
     <div><b>Expo name</b><br>${esc(j.expo)}${j.location ? ', ' + esc(j.location) : ''}<br>${fd(j.start_date)}</div>
     <div><b>Company name</b><br>${esc(j.company)}</div>
     <div><b>Area</b><br>${j.area_sqm ? num(j.area_sqm) + ' sqm' : '—'}${j.space_type ? ' · ' + esc(j.space_type) : ''}${j.stall_no ? '<br>Stall ' + esc(j.stall_no) : ''}</div>
     <div><b>No. of sides open</b><br>${sidesTxt(j.sides_open)}</div>
     <div><b>Design assigned by</b><br>${esc(j.design_assigned_by || '—')}</div>
     <div><b>Design assign date</b><br>${fd(j.assigned_on)}</div>
    </div>
    ${j.files.pbrief.length || j.files.floor.length ? `<div class="row" style="margin-bottom:12px">${j.files.pbrief.length ? '<span class="sub">Client brief:</span>' + fileChips(j.files.pbrief) : ''}${j.files.floor.length ? '<span class="sub">Floor plan:</span>' + fileChips(j.files.floor) : ''}</div>` : ''}
    <div class="grid"><label class="f">Design submission date<input type="date" name="submitted_on" value="${esc(j.design_submitted_on || '')}"></label>
     <label class="f wide">Notes / comments <span class="sub" style="font-weight:400">(e.g. need more inputs or details)</span><textarea name="notes">${esc(j.design_notes || '')}</textarea></label></div>
    <div class="grid" style="margin-top:12px"><div><h3 style="margin-bottom:6px">Design (PDF)</h3><div class="row">${pdf('final', j.id, 'Upload design PDF')}${fileChips(j.files.final)}</div></div>
     <div><h3 style="margin-bottom:6px">Working drawing (PDF)</h3><div class="row">${pdf('wd', j.id, 'Upload working drawing PDF')}${fileChips(j.files.wd)}</div></div></div>
    <div class="row" style="margin-top:12px"><button class="btn">Save</button>${j.design_approved_by ? `<span class="sub">Approved by ${esc(j.design_approved_by)}</span>` : ''}</div></form>`).join('')
  : `<div class="alert warn"><b>No design job assigned to you yet</b><span class="m">Your jobs appear here as soon as admin assigns one: admin opens the order → <b>Design</b> tab → <b>Assign designer</b> → picks your name.</span></div>
    <div class="panel" aria-label="Preview of a design job" style="opacity:.6"><div class="ph"><h2>Sample job · how each job will look</h2><span class="pill p-pending">pending</span></div>
     <div class="grid g3 sub" style="margin-bottom:12px">${['Expo name', 'Company name', 'Area', 'No. of sides open', 'Design assigned by', 'Design assign date'].map(l => `<div><b>${l}</b><br>filled in automatically</div>`).join('')}</div>
     <div class="grid"><label class="f">Design submission date<input type="date" disabled></label><label class="f wide">Notes / comments<textarea disabled placeholder="e.g. need more inputs or details"></textarea></label></div>
     <div class="grid" style="margin-top:12px"><div><h3 style="margin-bottom:6px">Design (PDF)</h3><span class="up">⬆ Upload design PDF</span></div><div><h3 style="margin-bottom:6px">Working drawing (PDF)</h3><span class="up">⬆ Upload working drawing PDF</span></div></div></div>`}`;
};

// ---------- PRODUCTION JOBS (operations) ----------
routes.myops = async () => {
  const d = await api('ops_jobs');
  view().innerHTML = `<div class="head"><div><h1>My production jobs</h1><p>Open a job to fill stall dimensions, furniture and artwork details.</p></div></div>
  <div class="panel">${d.jobs.length ? `<div class="tw"><table><tr><th>Expo</th><th>Company</th><th>Expo date</th><th class="r">Area</th><th>Sides open</th><th>Vendor</th><th>Assigned</th><th>Details</th></tr>
   ${d.jobs.map(j => `<tr class="click" data-go="opsjob-${j.id}"><td><b>${esc(j.expo)}</b><div class="sub">${esc(j.location || '')}</div></td><td>${esc(j.company)}</td><td class="num">${fd(j.start_date)}</td><td class="r num">${j.area_sqm ? num(j.area_sqm) + ' sqm' : '—'}</td><td>${sidesTxt(j.sides_open)}</td><td>${j.vendor ? esc(j.vendor.name) : '<span class="sub">not assigned</span>'}</td><td class="sub">${esc(j.ops_assigned_by || '')}<br>${fd(j.ops_assigned_on)}</td><td>${j.ops_updated_at ? `<span class="pill p-ok">filled</span><div class="sub">${fd(j.ops_updated_at)}</div>` : '<span class="pill p-pending">to fill</span>'}</td></tr>`).join('')}</table></div>`
  : `<div class="alert warn" style="margin-bottom:12px"><b>No production job assigned to you yet</b><span class="m">Admin opens the order → <b>Production</b> tab → <b>Assign production person</b> → picks your name. The job then opens here with dimensions, furniture, backlit walls and vinyl artwork fields.</span></div>${blank('Waiting for your first job.')}`}</div>`;
};
routes.opsjob = async ({ id }) => {
  const { job } = await api('ops_job', { id });
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#${isAdmin() ? 'jobs' : B.records ? 'project-' + job.id + '-production' : 'myops'}">← Back</a></div><h1>${esc(job.expo)} · ${esc(job.company)}</h1><p>${fd(job.start_date)}${job.location ? ' · ' + esc(job.location) : ''}${job.stall_no ? ' · Stall ' + esc(job.stall_no) : ''}</p></div>${pill(job.status)}</div>
   <div class="panel">${opsForm(job)}</div>`;
};
const OPS_BLANK = () => ({ length: { v: '', u: 'ft' }, width: { v: '', u: 'ft' }, wall_h: { v: '', u: 'ft' }, fascia_h: { v: '', u: 'ft' }, vendor_cost: '', furniture: [], backlit_walls: '', vinyl_total: 0, vinyl: [], notes: '' });
function opsForm(job) {   // used on the production job page and in the order's Production tab
  C.opsJob = job; C.ops = Object.assign(OPS_BLANK(), JSON.parse(JSON.stringify(job.ops || {})));
  if ((C.ops.vendor_cost === '' || C.ops.vendor_cost === null) && job.vendor) C.ops.vendor_cost = job.vendor.amount;
  return `<form id="opsform" data-pid="${job.id}"><div id="opsbox">${opsInner()}</div>
   <div class="row" style="margin-top:14px"><button class="btn">Save production details</button>${job.ops_updated_at ? `<span class="sub">Last saved ${fd(job.ops_updated_at)} ${String(job.ops_updated_at).slice(11, 16)}</span>` : ''}</div></form>`;
}
function opsInner() {
  const j = C.opsJob, o = C.ops;
  const dim = (k, l) => `<label class="f">${l}<span class="row" style="flex-wrap:nowrap;gap:6px"><input type="number" step="any" data-op="${k}.v" value="${esc(o[k]?.v ?? '')}">${unitSel(k + '.u', o[k]?.u)}</span></label>`;
  const items = [...new Set([...(B.furniture_items || []), ...o.furniture.map(f => f.item)])];
  const has = it => o.furniture.find(f => f.item === it);
  return `<div class="grid g3 sub">
    <div><b>Expo name</b><br>${esc(j.expo)}</div><div><b>Company name</b><br>${esc(j.company)}</div><div><b>Area</b><br>${j.area_sqm ? num(j.area_sqm) + ' sqm' : '—'}</div>
    <div><b>No. of sides open</b><br>${sidesTxt(j.sides_open)}</div><div><b>Vendor assigned</b><br>${j.vendor ? esc(j.vendor.name) : 'Not assigned yet (chosen in Vendor quotes)'}</div>
    <div><b>Production person</b><br>${esc(j.ops_person || '—')}${j.ops_assigned_by ? `<br>assigned by ${esc(j.ops_assigned_by)}` : ''}</div></div>
   <div class="grid g3" style="margin-top:12px;max-width:360px"><label class="f">Vendor cost agreed (₹)<input type="number" step="any" data-op="vendor_cost" value="${esc(o.vendor_cost ?? '')}"></label></div>
   <h3 style="margin:18px 0 8px">Stall dimensions</h3>
   <div class="grid">${dim('length', 'Length')}${dim('width', 'Width')}${dim('wall_h', 'Wall height')}${dim('fascia_h', 'Fascia height')}</div>
   <h3 style="margin:18px 0 8px">Furniture & fixtures</h3>
   <div class="grid g3">${items.map(it => { const f = has(it); return `<label class="row inset" style="gap:8px;padding:8px 10px;flex-wrap:nowrap"><input type="checkbox" data-furn="${esc(it)}" ${f ? 'checked' : ''}><span style="flex:1">${esc(it)}</span>${f ? `<input type="number" min="0" data-furnq="${esc(it)}" value="${f.qty}" aria-label="Quantity of ${esc(it)}" style="max-width:70px">` : ''}</label>`; }).join('')}</div>
   <div class="row" style="margin-top:8px"><input id="ops-furn-new" placeholder="Other item, e.g. Podium" style="max-width:260px"><button type="button" class="btn ghost sm" id="ops-furn-add">+ Add item</button></div>
   <h3 style="margin:18px 0 8px">Graphics</h3>
   <div class="grid g3"><label class="f">Total backlit walls<input type="number" min="0" data-op="backlit_walls" value="${esc(o.backlit_walls ?? '')}"></label><label class="f">Total vinyl artworks<input type="number" min="0" max="50" data-op="vinyl_total" value="${esc(o.vinyl_total || '')}"></label></div>
   ${o.vinyl.length ? `<div class="tw" style="margin-top:10px"><table><tr><th>Vinyl artwork</th><th>Width</th><th>Height</th></tr>${o.vinyl.map((a, i) => `<tr><td><b>Artwork ${i + 1}</b></td>
     <td><span class="row" style="flex-wrap:nowrap;gap:6px"><input type="number" step="any" data-op="vinyl.${i}.w" value="${esc(a.w ?? '')}" aria-label="Artwork ${i + 1} width" style="max-width:110px">${unitSel(`vinyl.${i}.wu`, a.wu)}</span></td>
     <td><span class="row" style="flex-wrap:nowrap;gap:6px"><input type="number" step="any" data-op="vinyl.${i}.h" value="${esc(a.h ?? '')}" aria-label="Artwork ${i + 1} height" style="max-width:110px">${unitSel(`vinyl.${i}.hu`, a.hu)}</span></td></tr>`).join('')}</table></div>` : ''}
   <label class="f" style="margin-top:14px">Notes<textarea data-op="notes">${esc(o.notes || '')}</textarea></label>`;
}
function drawOps() { const b = $('#opsbox'); if (b) { const y = window.scrollY; b.innerHTML = opsInner(); window.scrollTo(0, y); } }

// ---------- ADMIN: design & production board ----------
routes.jobs = async () => {
  const f = C.jobsf || (C.jobsf = { q: '', show: 'open' });
  const d = await api('jobs_board', f);
  const needs = d.jobs.filter(j => ['won', 'quoted'].includes(j.status) && !j.designer_id && j.design_source !== 'client').length;
  view().innerHTML = `
  <div class="head"><div><h1>Design & production</h1><p>Who is designing and producing each order, and how far they are.</p></div>
  </div>
  <form class="panel row" id="jobsf" style="align-items:flex-end"><label class="f" style="flex:1;min-width:200px">Search client or expo<input name="q" value="${esc(f.q)}"></label><label class="f">Show<select name="show"><option value="open" ${f.show === 'open' ? 'selected' : ''}>Open orders</option><option value="all" ${f.show === 'all' ? 'selected' : ''}>Include completed</option></select></label><button class="btn ghost">Apply</button></form>
  ${needs ? `<div class="alert warn"><b>${needs} order${needs > 1 ? 's' : ''} without a designer</b><span class="m">Open the order → Design tab → Assign designer.</span></div>` : ''}
  <div class="panel">${d.jobs.length ? `<p class="sub" style="margin-top:0">Pick a designer or production person in the row to assign the job. Click a row to open the order.</p><div class="tw"><table><tr><th>Client · expo</th><th>Expo date</th><th>Area · sides</th><th>Status</th><th>Sales</th><th>Designer</th><th>Design submitted</th><th>Files</th><th>Production</th><th>Vendor</th></tr>
   ${d.jobs.map(j => `<tr class="click" data-go="project-${j.id}-design"><td><b>${esc(j.company)}</b><div class="sub">${esc(j.expo)}</div></td><td class="num">${fd(j.start_date)}</td><td>${j.area_sqm ? num(j.area_sqm) + ' sqm' : '—'}<div class="sub">${j.sides_open ? sidesTxt(j.sides_open) : ''}</div></td><td>${pill(j.status)}</td><td>${esc(j.owner)}</td>
    <td>${j.design_source === 'client' ? '<span class="pill p-off">Customer\'s design</span>' : `<select data-jassign="designer:${j.id}" aria-label="Designer for ${esc(j.expo)}"><option value="0">Not assigned</option>${usersOfMod('design').map(u => `<option value="${u.id}" ${+u.id === +j.designer_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>${j.designer ? `<div class="sub">by ${esc(j.design_assigned_by || '—')} · ${fd(j.assigned_on)}</div>` : ''}`}</td>
    <td>${j.design_source === 'client' ? '<span class="sub">not needed</span>' : ''}${j.design_source === 'client' ? '' : j.design_submitted_on ? `<span class="pill p-ok">${fd(j.design_submitted_on)}</span>` : j.designer ? '<span class="pill p-pending">pending</span>' : '—'}${j.design_notes ? `<div class="sub" title="${esc(j.design_notes)}">💬 ${esc(j.design_notes.slice(0, 40))}${j.design_notes.length > 40 ? '…' : ''}</div>` : ''}</td>
    <td class="sub">Design ${j.final_n}<br>WD ${j.wd_n}</td>
    <td><select data-jassign="ops:${j.id}" aria-label="Production person for ${esc(j.expo)}"><option value="0">Not assigned</option>${usersOfMod('ops').map(u => `<option value="${u.id}" ${+u.id === +j.ops_id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>${j.ops_person ? `<div class="sub">${j.ops_filled ? 'details filled ' + fd(j.ops_updated_at) : 'details pending'}</div>` : ''}</td>
    <td>${j.vendor ? `${esc(j.vendor.name)}<div class="sub">${inr(j.vendor.amount)}</div>` : '—'}</td></tr>`).join('')}</table></div>` : blank('No expo orders yet. Jobs come from orders: add a client with its expo under <a href="#newclient">+ New client</a>, or open a client and click “+ New expo order”. The order then shows here to assign a designer and production person.')}</div>`;
  $('#jobsf').onsubmit = e => { e.preventDefault(); C.jobsf = Object.fromEntries(new FormData(e.target)); refresh(); };
};

// ---------- APPROVALS (design + quote) ----------
const STAGE = { draft: ['p-off', 'draft · not sent'], pending: ['p-pending', 'waiting approval'], approved: ['p-ok', 'approved · to send'], rejected: ['p-bad', 'rejected'], sent: ['p-received', 'sent to customer'] };
const stageOf = a => a.sent_on ? 'sent' : a.status;
const stagePill = a => { const [c, l] = STAGE[stageOf(a)]; return `<span class="pill ${c}">${l}</span>`; };
const dt = v => v ? `${fd(v)} <span class="sub">${String(v).slice(11, 16)}</span>` : '—';
// one version's controls: approve/reject (admin), withdraw (requester), mark sent (sales/admin)
function apprActions(a) {
  const st = stageOf(a), mine = +a.requested_by === +B.me.id;
  if (st === 'draft') return mine ? `<div class="row"><a class="btn sm" href="#qgen-${a.project_id}-${a.id}">Continue</a><button class="btn link" data-acancel="${a.id}">Delete draft</button></div>` : '';
  if (st === 'rejected' && a.has_doc && B.records) return `<a class="btn ghost sm" href="#qgen-${a.project_id}-${a.id}">Correct → new version</a>`;
  if (st === 'pending') return `${isAdmin() ? `<div class="row" style="flex-wrap:nowrap;gap:6px"><input data-anote="${a.id}" placeholder="Note (needed to reject)" style="min-width:160px">
      <button class="btn sm" data-adec="approved:${a.id}">Approve</button><button class="btn sm danger" data-adec="rejected:${a.id}">Reject</button></div>` : ''}
    ${mine || isAdmin() ? `<div class="row" style="margin-top:4px">${upBtn('appr', a.id, 'Add file')}<button class="btn link" data-acancel="${a.id}">Withdraw</button></div>` : ''}`;
  const what = `${a.kind} V${a.version}${a.quote_no ? ' (' + a.quote_no + ')' : ''} for ${a.company || C.project?.company || ''}${a.expo || C.project?.expo ? ' — ' + (a.expo || C.project?.expo) : ''}`;
  const tell = isAdmin() && ['approved', 'rejected', 'sent'].includes(st) && +a.requested_by !== +B.me.id ? waBtn(phoneOf(a.requested_by), `Hi ${firstName(a.requested_by)}, your ${what} is ${st === 'rejected' ? 'REJECTED' : 'APPROVED ✅'}${a.admin_note ? ' — ' + a.admin_note : ''}.\nOpen: ${crmLink('#project-' + a.project_id + '-' + (a.kind === 'quote' ? 'order' : 'design'))}`, 'Notify ' + (firstName(a.requested_by) || 'sales')) : '';
  if (st === 'pending' && mine && !isAdmin()) return waBtn(adminPhone(), `Hi, I have sent ${what} for your approval.\nOpen: ${crmLink('#saleslog')}`, 'Remind admin') + `<div class="row" style="margin-top:4px">${upBtn('appr', a.id, 'Add file')}<button class="btn link" data-acancel="${a.id}">Withdraw</button></div>`;
  if (st === 'approved' && (B.records || isAdmin())) return `${a.kind === 'quote' && a.has_doc ? `<a class="btn wa sm" href="quote.php?id=${a.id}">💬 Send quote to client</a> ` : ''}${tell}<div class="row" style="flex-wrap:nowrap;gap:6px;margin-top:6px"><input type="date" data-sentdate="${a.id}" value="${B.today}" aria-label="Date sent to customer" style="max-width:150px"><button class="btn sm" data-asent="${a.id}">Mark sent to customer</button></div>`;
  return tell;
}
function apprTable(list, showAmount) {
  return `<div class="tw"><table><tr><th>Ver.</th><th>Sent for approval</th>${showAmount ? '<th class="r">Amount</th>' : ''}<th>Files</th><th>Sales note</th><th>Admin decision</th><th>Sent to customer</th><th>Status</th><th></th></tr>
  ${list.map(a => `<tr><td><b>V${a.version}</b></td><td class="num">${dt(a.requested_at)}<div class="sub">${esc(a.requested_by_name || '')}</div></td>${showAmount ? `<td class="r num">${inr(a.amount)}</td>` : ''}
   <td>${qFiles(a)}${fileChips(a.files, a.status === 'pending' && (isAdmin() || +a.requested_by === +B.me.id))}</td><td class="sub">${esc(a.note || '')}</td>
   <td>${a.decided_at ? `<span class="num">${dt(a.decided_at)}</span><div class="sub">${esc(a.decided_by)}${a.admin_note ? ' — ' + esc(a.admin_note) : ''}</div>` : '—'}</td>
   <td>${a.sent_on ? `<span class="num">${fd(a.sent_on)}</span><div class="sub">${esc(a.sent_by)}</div>` : '—'}</td><td>${stagePill(a)}</td><td>${apprActions(a)}</td></tr>`).join('')}</table></div>`;
}
function apprPanel(p, kind) {
  const list = p.approvals.filter(a => a.kind === kind), q = kind === 'quote';
  const pend = list.find(a => a.status === 'pending');
  const reuse = q ? [] : [...p.files.final, ...p.files.wd];
  return `<div class="inset" style="margin-bottom:16px"><h3 style="margin-bottom:6px">${q ? 'Quote approvals' : 'Design approvals'}</h3>
   <p class="sub" style="margin-top:0">Every ${q ? 'quote' : 'design'} goes to admin for approval before it is sent to the customer. Each new version is numbered V1, V2, V3…</p>
   ${q ? quoteGenBlock(p) : ''}
   ${list.length ? apprTable(list, q) : `<div class="sub">No ${q ? 'quote' : 'design'} sent for approval yet.</div>`}
   ${B.records ? `${q ? '<details style="margin-top:12px"><summary class="btn link">Or attach a quote file made outside the CRM</summary>' : ''}<form data-areq="${kind}" style="margin-top:12px"><b class="sub">Send V${list.length + 1} for approval</b>${pend ? ` <span class="sub">· V${pend.version} is still waiting</span>` : ''}
    <div class="grid g3" style="margin-top:6px">${q ? `<label class="f">Quote amount (₹) *<input type="number" step="any" name="amount" required value="${num(p.agreed || p.offered || '')}"></label>` : ''}
     <label class="f wide">Note for admin <span class="sub" style="font-weight:400">(what changed in this version)</span><input name="note"></label></div>
    ${reuse.length ? `<div class="row" style="margin-top:8px"><span class="sub">Use designer's file:</span>${reuse.map(f => `<label class="row" style="gap:4px"><input type="checkbox" name="reuse" value="${f.id}">${esc(f.orig_name)}</label>`).join('')}</div>` : ''}
    <div class="row" style="margin-top:8px"><label class="up">⬆ ${q ? 'Attach quote (PDF)' : 'Attach design file'}<input type="file" name="file" multiple accept=".pdf,.jpg,.jpeg,.png,.docx,.xlsx,.pptx"></label><button class="btn sm">Send for approval</button></div></form>${q ? '</details>' : ''}` : ''}</div>`;
}


// ---------- customer approval of the design + quote generator ----------
function designOkBlock(p) {
  const sent = p.approvals.filter(a => a.kind === 'design' && a.sent_on);
  if (p.design_ok_on) return `<div class="alert" style="background:var(--ok-bg);color:var(--ok)"><b>Customer approved the design${p.design_ok_ver ? ` (V${p.design_ok_ver})` : ''} on ${fd(p.design_ok_on)}</b><span class="m">Marked by ${esc(p.design_ok_by || '')}. The quote can now be generated from the Order tab.${isAdmin() ? ' <button class="btn link" data-dokundo="1">Undo</button>' : ''}</span></div>`;
  if (!B.records) return '';
  return `<form class="inset" id="dokf" style="margin-bottom:16px"><h3 style="margin-bottom:6px">Customer approval</h3>
   ${sent.length ? `<div class="row" style="align-items:flex-end"><label class="f">Design version the customer approved<select name="approval_id">${[...sent].reverse().map(a => `<option value="${a.id}">V${a.version} · sent ${fd(a.sent_on)}</option>`).join('')}</select></label>
    <label class="f">Approved on<input type="date" name="on" value="${B.today}" max="${B.today}"></label><button class="btn sm">✓ Customer approved this design</button></div>`
   : `<div class="sub">Once a design version is approved by admin and marked “sent to customer”, mark here when the customer approves it. That unlocks “Generate quote”.</div>${isAdmin() ? '<div style="margin-top:8px"><button class="btn ghost sm" name="nover" value="1">Mark customer approved (design shared outside the CRM)</button></div>' : ''}`}</form>`;
}
function quoteGenBlock(p) {
  const qs = p.approvals.filter(a => a.kind === 'quote'), draft = qs.find(a => a.status === 'draft' && +a.requested_by === +B.me.id);
  const lastGen = [...qs].reverse().find(a => a.has_doc && a.status !== 'draft');
  if (!B.records) return '';
  if (!p.design_ok_on) return `<div class="alert"><b>Generate quote</b><span class="m">Available once the customer approves the design — mark it on the <a href="#project-${p.id}-design">Design tab</a>.</span></div>`;
  return `<div class="row" style="margin-bottom:12px">${draft ? `<a class="btn" href="#qgen-${p.id}-${draft.id}">Continue draft quote V${draft.version}</a>` : `<a class="btn" href="#qgen-${p.id}${lastGen ? '-' + lastGen.id : ''}">⚡ Generate quote${lastGen ? ` V${qs.length + 1} (from V${lastGen.version})` : ''}</a>`}
   <span class="sub">Filled from this order — check, adjust and send to admin for approval.</span></div>`;
}
const qFiles = a => a.has_doc ? `<a class="btn ghost sm" href="quote.php?id=${a.id}" target="_blank" rel="noopener">${a.status === 'approved' ? 'View / download' : 'View quote'}</a>${a.quote_no ? `<div class="sub num">${esc(a.quote_no)}</div>` : ''}` : '';

const Q_AREA = ['As Per Design', 'L.S', 'm²', 'Sq. ft.', 'Running ft.'];
routes.qgen = async ({ id, tab }) => {
  const d = await api('quote_prefill', { project_id: id, from_id: tab || 0 });
  if (!d.design_ok) { toast('Mark the design as approved by the customer first', true); location.hash = `#project-${id}-design`; return; }
  C.q = { pid: id, draft: d.draft_id, ver: d.version, doc: d.doc, meta: d };
  drawQuote();
};
function qCapture() {
  const f = $('#qgenf'); if (!f) return; const q = C.q.doc, g = k => f.querySelector(`[name="${k}"]`);
  ['date', 'valid_days', 'to_company', 'to_address', 'to_gstin', 'salutation', 'attn', 'expo', 'expo_dates', 'venue', 'total', 'discount', 'gst_rate', 'gst_mode', 'prepared_by', 'prepared_phone'].forEach(k => { if (g(k)) q[k] = g(k).value; });
  q.show_rates = g('show_rates').checked ? 1 : 0;
  ['payment_terms', 'notes', 'client_resp', 'excludes'].forEach(k => q[k] = g(k).value.split('\n').map(x => x.trim()).filter(Boolean));
  q.details = [...f.querySelectorAll('[data-qdrow]')].map(r => ({ l: r.querySelector('[data-k=l]').value, v: r.querySelector('[data-k=v]').value }));
  q.items = [...f.querySelectorAll('[data-qirow]')].map(r => ({ desc: r.querySelector('[data-k=desc]').value, qty: r.querySelector('[data-k=qty]').value, area: r.querySelector('[data-k=area]').value, amount: r.querySelector('[data-k=amount]')?.value ?? '', sub: r.querySelector('[data-k=sub]').checked ? 1 : 0 }));
  C.q.note = g('note').value;
}
function qTotals() {
  const f = $('#qgenf'); if (!f) return; const g = k => f.querySelector(`[name="${k}"]`);
  const rates = g('show_rates').checked;
  const sum = [...f.querySelectorAll('[data-k=amount]')].reduce((s, i) => s + (+String(i.value).replace(/,/g, '') || 0), 0);
  if (rates) g('total').value = sum ? Math.round(sum * 100) / 100 : '';
  const tot = +String(g('total').value).replace(/,/g, '') || 0, disc = +String(g('discount').value).replace(/,/g, '') || 0, r = +g('gst_rate').value || 0;
  const tx = Math.max(0, tot - disc), gst = Math.round(tx * r) / 100, igst = g('gst_mode').value === 'igst';
  $('#q-tot').innerHTML = `<div class="sum"><div class="l"><span>Total</span><span class="num">${inr2(tot)}</span></div>${disc ? `<div class="l"><span>Discount</span><span class="num">− ${inr2(disc)}</span></div>` : ''}
   ${igst ? `<div class="l"><span>IGST ${r}%</span><span class="num">${inr2(gst)}</span></div>` : `<div class="l"><span>CGST ${r / 2}%</span><span class="num">${inr2(Math.round(gst * 50) / 100)}</span></div><div class="l"><span>SGST ${r / 2}%</span><span class="num">${inr2(gst - Math.round(gst * 50) / 100)}</span></div>`}
   <div class="l tot big"><span>Grand total</span><span class="num">${inr2(tx + gst)}</span></div></div>`;
  g('total').readOnly = rates;
}
function drawQuote() {
  const { doc: q, meta, ver } = C.q, p = meta.project;
  const ta = (k, l, hint) => `<label class="f">${l}<textarea name="${k}" rows="${Math.max(3, q[k].length + 1)}" placeholder="${hint || 'One point per line'}">${esc(q[k].join('\n'))}</textarea></label>`;
  const inp = (k, l, t = 'text', extra = '') => `<label class="f">${l}<input name="${k}" type="${t}" value="${esc(q[k] ?? '')}" ${extra}></label>`;
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#project-${p.id}-order">← ${esc(p.company)} · ${esc(p.expo)}</a></div><h1>Quotation V${ver}</h1><p>Filled from the order. Check every section, then send it to admin for approval.</p></div><span class="pill p-pending">${C.q.draft ? 'draft' : 'new'}</span></div>
  <form id="qgenf">
   <div class="panel"><h2>Customer</h2><div class="grid g3">${inp('date', 'Quote date *', 'date', 'required')}${inp('valid_days', 'Valid for (days)', 'number', 'min="1"')}${inp('to_company', 'Company (M/S) *', 'text', 'required')}
    <label class="f">Salutation<select name="salutation">${['Mr.', 'Ms.', 'Mrs.', 'Dr.', 'Sir / Madam'].map(x => `<option ${q.salutation === x ? 'selected' : ''}>${x}</option>`).join('')}</select></label>${inp('attn', 'Contact person')}${inp('to_gstin', 'Customer GSTIN')}</div>
    <label class="f" style="margin-top:10px">Customer address<textarea name="to_address" rows="2">${esc(q.to_address)}</textarea></label></div>
   <div class="panel"><h2>Event</h2><div class="grid g3">${inp('expo', 'Expo name *', 'text', 'required')}${inp('expo_dates', 'Dates (as printed)', 'text', 'placeholder="27 – 29 November 2026"')}${inp('venue', 'Venue')}</div></div>
   <div class="panel"><h2>General details</h2><p class="sub" style="margin-top:0">Blank lines are left out of the quote.</p>
    <div id="q-det">${q.details.map((x, k) => `<div class="row" data-qdrow style="margin-top:6px;flex-wrap:nowrap"><input data-k="l" value="${esc(x.l)}" style="max-width:180px"><input data-k="v" value="${esc(x.v)}" style="flex:1;min-width:0"><button type="button" class="btn link" data-qdel="${k}" aria-label="Remove">✕</button></div>`).join('')}</div>
    <button type="button" class="btn ghost sm" id="q-detadd" style="margin-top:8px">+ Add detail</button></div>
   <div class="panel"><div class="ph"><h2>Items</h2><label class="row" style="gap:6px"><input type="checkbox" name="show_rates" ${+q.show_rates ? 'checked' : ''}> Show price against each item</label></div>
    <p class="sub" style="margin-top:0">Tick “Sub” for points under a heading (a, b, c). Area can be “As Per Design”, “L.S” (lumpsum) or a size.</p>
    <div class="tw"><table id="q-items"><tr><th style="width:44px">Sub</th><th>Particulars</th><th style="width:80px">Qty</th><th style="width:150px">Area</th>${+q.show_rates ? '<th style="width:130px">Amount (₹)</th>' : ''}<th style="width:96px"></th></tr>
     ${q.items.map((x, k) => `<tr data-qirow><td style="text-align:center"><input type="checkbox" data-k="sub" ${+x.sub ? 'checked' : ''} aria-label="Sub point"></td><td><input data-k="desc" value="${esc(x.desc)}" ${+x.sub ? 'style="margin-left:18px;width:calc(100% - 18px)"' : ''}></td><td><input data-k="qty" value="${esc(x.qty)}"></td><td><input data-k="area" list="q-area" value="${esc(x.area)}"></td>${+q.show_rates ? `<td><input data-k="amount" type="number" step="any" value="${esc(x.amount)}" data-qcalc></td>` : ''}
      <td class="r" style="white-space:nowrap"><button type="button" class="btn link" data-qup="${k}" aria-label="Move up">↑</button><button type="button" class="btn link" data-qdown="${k}" aria-label="Move down">↓</button><button type="button" class="btn link" data-qidel="${k}" aria-label="Remove">✕</button></td></tr>`).join('')}</table></div>
    <datalist id="q-area">${Q_AREA.map(x => `<option value="${x}">`).join('')}</datalist>
    <button type="button" class="btn ghost sm" id="q-itemadd" style="margin-top:8px">+ Add item</button></div>
   <div class="panel"><h2>Amount</h2><div class="grid"><div class="grid g3">${inp('total', 'Total (₹) *', 'number', 'step="any" data-qcalc')}${inp('discount', 'Discount (₹)', 'number', 'step="any" min="0" data-qcalc')}${inp('gst_rate', 'GST rate (%)', 'number', 'step="any" data-qcalc')}
     <label class="f">GST type<select name="gst_mode" data-qcalc><option value="igst" ${q.gst_mode === 'igst' ? 'selected' : ''}>IGST (customer in another state)</option><option value="cgst_sgst" ${q.gst_mode === 'cgst_sgst' ? 'selected' : ''}>CGST + SGST (same state as Zest)</option></select></label></div><div class="inset" id="q-tot"></div></div>
    <div class="sub">Amount in words is added automatically.</div></div>
   <div class="panel"><h2>Terms</h2><div class="grid">${ta('payment_terms', 'Payment terms')}${ta('notes', 'Important notes & terms', 'One point per line · {valid} = validity days')}${ta('client_resp', 'Client responsibilities & ownership')}${ta('excludes', 'Quotation does not include')}</div>
    <p class="sub">Bank details, GSTIN and contact line come from Company settings.</p></div>
   <div class="panel"><h2>Send</h2><div class="grid g3">${inp('prepared_by', 'Prepared by')}${inp('prepared_phone', 'Phone')}<label class="f wide">Note for admin<input name="note" value="${esc(C.q.note || '')}" placeholder="e.g. Agreed 15k discount on call"></label></div>
    <div class="row" style="margin-top:12px"><button class="btn ghost" data-qsave="draft">Save draft</button><button class="btn ghost" data-qsave="preview">Save & preview</button><button class="btn" data-qsave="submit">Send to admin for approval</button></div></div>
  </form>`;
  qTotals();
  const f = $('#qgenf');
  f.addEventListener('input', e => { if (e.target.matches('[data-qcalc]')) qTotals(); });
  f.addEventListener('change', e => { if (e.target.name === 'show_rates' || e.target.dataset.k === 'sub') { qCapture(); drawQuote(); } else if (e.target.matches('[data-qcalc]')) qTotals(); });
  f.addEventListener('click', e => {
    const b = e.target.closest('button[type=button]'); if (!b) return; qCapture(); const it = C.q.doc.items, ds = b.dataset;
    if (b.id === 'q-itemadd') it.push({ desc: '', qty: '', area: '', amount: '', sub: 0 });
    else if (b.id === 'q-detadd') C.q.doc.details.push({ l: '', v: '' });
    else if (ds.qidel !== undefined) it.splice(+ds.qidel, 1);
    else if (ds.qdel !== undefined) C.q.doc.details.splice(+ds.qdel, 1);
    else if (ds.qup !== undefined && +ds.qup > 0) [it[+ds.qup - 1], it[+ds.qup]] = [it[+ds.qup], it[+ds.qup - 1]];
    else if (ds.qdown !== undefined && +ds.qdown < it.length - 1) [it[+ds.qdown + 1], it[+ds.qdown]] = [it[+ds.qdown], it[+ds.qdown + 1]];
    else return;
    drawQuote();
  });
  f.onsubmit = async e => {
    e.preventDefault(); qCapture(); const how = e.submitter?.dataset.qsave || 'draft';
    if (how === 'submit' && !confirm('Send this quote to admin for approval?')) return;
    const btns = f.querySelectorAll('[data-qsave]'); btns.forEach(x => x.disabled = true);
    const r = await act(() => api('quote_save', { project_id: C.q.pid, id: C.q.draft || 0, doc: C.q.doc, note: C.q.note, submit: how === 'submit' ? 1 : 0 }), how === 'submit' ? `Quote V${C.q.ver} sent to admin for approval` : 'Draft saved').catch(() => null);
    btns.forEach(x => x.disabled = false); if (!r) return;
    C.q.draft = r.status === 'draft' ? r.id : null;
    if (how === 'preview') { window.open('quote.php?id=' + r.id, '_blank', 'noopener'); return; }
    if (how === 'submit') { await reboot(); location.hash = `#project-${C.q.pid}-order`; }
  };
}


// ---------- referral leads (admin hands a lead to a sales person or another admin) ----------
const REF_ST = { new: ['p-pending', 'new · not opened'], seen: ['p-enquiry', 'opened'], converted: ['p-ok', 'added as client'], closed: ['p-bad', 'closed'] };
const refPill = r => r.stage === 'won' ? '<span class="pill p-ok">✓ Converted — order won</span>' : r.stage === 'client' ? '<span class="pill p-enquiry">Client added — in talks</span>' : `<span class="pill ${REF_ST[r.status][0]}">${REF_ST[r.status][1]}</span>`;
const refLead = r => `<b>${esc(r.company)}</b><div>${esc(r.name)} · <a href="tel:${esc(String(r.phone).replace(/[^\d+]/g, ''))}" class="num">${esc(r.phone)}</a></div>${r.area ? `<div class="sub">Area: ${esc(r.area)}</div>` : ''}${r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}`;
const refHist = r => r.history.length ? `<details style="margin-top:4px"><summary class="sub" style="cursor:pointer">History</summary>${r.history.map(h => `<div class="sub">${fd(h.at)} ${String(h.at).slice(11, 16)} · ${esc(h.text)}</div>`).join('')}</details>` : '';
function refTake(r) {   // the person it was handed to: add as client / cannot take it up
  if (r.client_id && +r.assigned_to === +B.me.id) return `<div style="margin-top:8px"><a class="btn sm" href="#client-${r.client_id}">Open client →</a></div>`;
  if (!['new', 'seen'].includes(r.status) || +r.assigned_to !== +B.me.id) return '';
  return `<div class="row" style="margin-top:8px"><button class="btn sm" data-refadd="${r.id}">+ Add as client</button><button class="btn ghost sm" data-refclose="${r.id}">Can't take it up</button></div>
   <form class="inset" data-refclosef="${r.id}" hidden style="margin-top:8px"><label class="f">Why? *<input name="reason" required placeholder="e.g. Not reachable after 3 calls · budget too low"></label><div style="margin-top:6px"><button class="btn danger sm">Close lead</button></div></form>`;
}
routes.refs = async () => {
  const f = C.reff || (C.reff = { status: isAdmin() ? '' : '' });
  const d = await api('ref_list', f); C.refs = d.rows;
  const unseen = d.rows.filter(r => r.status === 'new' && +r.assigned_to === +B.me.id);
  if (unseen.length) { await Promise.all(unseen.map(r => api('ref_seen', { id: r.id }))); B.ref_new = 0; }
  renderNav('refs');
  const open = (d.counts.new || 0) + (d.counts.seen || 0);
  const tabs = [['', 'All'], ['new', 'Not opened'], ['seen', 'Opened'], ['client', 'Client added — in talks'], ['won', 'Converted (order won)'], ['closed', 'Closed']];
  const T = d.targets, sales = T.filter(u => u.role !== 'admin'), admins = T.filter(u => u.role === 'admin');
  const toOpts = sel => `<option value="">Pick sales person or admin</option><optgroup label="Sales team">${sales.map(u => `<option value="${u.id}" ${+sel === +u.id ? 'selected' : ''}>${esc(u.name)}${u.designation ? ' · ' + esc(u.designation) : ''}</option>`).join('')}</optgroup><optgroup label="Admins">${admins.map(u => `<option value="${u.id}" ${+sel === +u.id ? 'selected' : ''}>${esc(u.name)}${+u.id === +B.me.id ? ' (me)' : ''}</option>`).join('')}</optgroup>`;
  view().innerHTML = `<div class="head"><div><h1>Referral leads</h1><p>${isAdmin() ? 'Leads from your contacts in the market. Hand each one to the sales person or admin best placed to take it up.' : 'Leads handed to you by admin or the research / telecalling team. Call them, then add them as a client — or close with a reason.'}</p></div>${open ? `<span class="pill p-pending">${open} open</span>` : ''}</div>
  ${isAdmin() ? `<form class="panel" id="reff"><h2>Refer a lead</h2><div class="grid g3">
    <label class="f">Name of the person *<input name="name" required autocomplete="off"></label><label class="f">Contact number *<input name="phone" type="tel" required></label><label class="f">Company name *<input name="company" required autocomplete="off"></label>
    <label class="f">Area<input name="area" placeholder="e.g. 36 sqm"></label><label class="f">Hand to *<select name="assigned_to" required>${toOpts('')}</select></label><label class="f">Note<input name="note" placeholder="Optional: expo, city, how you know them"></label></div>
    <div id="refdup" style="margin-top:10px"></div><div style="margin-top:10px"><button class="btn">Refer lead</button></div></form>` : ''}
  <div class="tabs" style="background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0 8px">${tabs.map(([k, l]) => `<a href="#refs" data-reft="${k}" class="${(f.status || '') === k ? 'on' : ''}">${l}${k && d.counts[k] ? ` <span class="badge" style="background:var(--navy-soft);color:var(--navy)">${d.counts[k]}</span>` : ''}</a>`).join('')}</div>
  <div class="panel">${d.rows.length ? `<div class="tw"><table><tr><th>Referred</th><th>Lead</th>${isAdmin() ? '<th>With</th>' : '<th>From</th>'}<th>Status</th><th></th></tr>
   ${d.rows.map(r => `<tr><td class="num" style="white-space:nowrap">${fd(r.created_at)}<div class="sub">by ${esc(r.by_name)}</div></td><td>${refLead(r)}${refHist(r)}</td>
    <td>${isAdmin() ? `<b>${esc(r.to_name)}</b><div class="sub">since ${fd(r.assigned_at)}</div>` : esc(r.by_name)}</td>
    <td>${refPill(r)}${r.status === 'converted' && r.client_id ? `<div><a href="#client-${r.client_id}">${esc(r.client_company || 'Open client')} →</a></div>` : ''}${r.status === 'closed' ? `<div class="sub">${esc(r.closed_reason || '')}</div>` : ''}</td>
    <td style="min-width:220px">${refTake(r)}
     ${isAdmin() && r.stage !== 'won' && r.status !== 'closed' ? `<form class="row" data-refmove="${r.id}" style="margin-top:6px;flex-wrap:nowrap"><select name="assigned_to" aria-label="Hand to someone else" style="min-width:0">${toOpts(r.assigned_to)}</select><button class="btn ghost sm">Reassign</button></form>` : ''}
     ${isAdmin() && ['new', 'seen'].includes(r.status) && +r.assigned_to !== +B.me.id ? waBtn(phoneOf(r.assigned_to), `Hi ${firstName(r.assigned_to)}, I have handed you a referral lead: ${r.name}, ${r.company}${r.area ? ' (' + r.area + ')' : ''} — ${r.phone}.${r.note ? ' ' + r.note : ''}\nOpen: ${crmLink('#refs')}`, 'Notify ' + firstName(r.assigned_to)) : ''}
     ${+r.assigned_to === +B.me.id && ['new', 'seen'].includes(r.status) ? waBtn(r.phone, `Dear ${r.name}, greetings from Zest Exhibitions. `, 'WhatsApp ' + r.name.split(' ')[0]) : ''}
     ${isAdmin() && r.status === 'closed' ? `<button class="btn link" data-refreopen="${r.id}">Reopen</button>` : ''}</td></tr>`).join('')}</table></div>` : blank(isAdmin() ? 'No referral leads yet. Use the form above to hand one to your team.' : 'No referral leads handed to you.')}</div>`;
  const rf = $('#reff'); if (rf) {
    let tm; rf.addEventListener('input', e => { if (!['company', 'phone'].includes(e.target.name)) return; clearTimeout(tm); tm = setTimeout(async () => {
      const o = Object.fromEntries(new FormData(rf)); if ((o.company || '').trim().length < 3 && (o.phone || '').replace(/\D/g, '').length < 10) { $('#refdup').innerHTML = ''; return; }
      const r = await api('dup', { company: o.company, phone: o.phone }).catch(() => ({ matches: [] }));
      $('#refdup').innerHTML = r.matches.map(m => +m.dnq ? `<div class="alert bad"><b>⛔ Do not quote — ${esc(m.company)}</b><span class="m">Reason: ${esc(m.dnq_reason)}${m.dnq_note ? ' · ' + esc(m.dnq_note) : ''}</span></div>`
        : `<div class="alert warn"><b>Already in the CRM — ${esc(m.company)}</b><span class="m">Handled by ${esc(m.owner)} · ${m.orders} order(s). <a href="#client-${m.id}">Open client →</a> You may want to hand it to ${esc(m.owner)}.</span></div>`).join('');
    }, 350); });
    rf.onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('ref_save', Object.fromEntries(new FormData(rf))), 'Lead referred — they will see it on their dashboard').catch(() => null); if (ok) { await reboot(); refresh(); } };
  }
};
function refAlert() { const n = B.ref_new; if (!n) return; const w = $('.welcome') || $('.head'); if (w) w.insertAdjacentHTML('afterend', `<div class="alert warn"><b>${n} new referral lead${n > 1 ? 's' : ''} for you</b><span class="m">Handed to you by admin or the research / telecalling team. <a href="#refs">Open referral leads →</a></span></div>`); }



// ---------- GSTIN check (free: format + check digit; state and PAN come from the number itself) ----------
const GST_STATES = { '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra & Nagar Haveli and Daman & Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman & Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh', '97': 'Other Territory', '99': 'Centre Jurisdiction' };
// one client can bill under several firm names / GST numbers (e.g. a GSTIN in each state)
const canGst = c => isAdmin() || (B.modules || []).includes('accounts') || +c.owner_id === +B.me.id;
function gstPanel(c) {
  const ed = canGst(c), st = g => GST_STATES[String(g || '').slice(0, 2)] || '';
  const row = (name, g, addr, extra) => `<div style="padding:9px 0;border-top:1px solid var(--line,#e5e7eb)"><div class="row" style="justify-content:space-between;align-items:flex-start;gap:6px"><b>${esc(name)}</b><span>${extra}</span></div>
     <div class="sub">${g ? 'GSTIN ' + esc(g) + (st(g) ? ' · ' + esc(st(g)) : '') : 'No GST'}</div>${addr ? `<div class="sub">${esc(addr)}</div>` : ''}</div>`;
  return `<div class="panel" id="gst-panel"><h3>Billing names & GST numbers</h3><p class="sub" style="margin-top:0">Every firm name / GST number this client bills under. Pick the right one on each invoice — old invoices keep the name they were made out to.</p>
   ${row(c.company, c.gst_no, c.location || c.city, '<span class="pill">Main</span>')}
   ${(c.gsts || []).map(g => row(g.legal_name, g.gstin, g.address, ed ? `<button class="btn link" data-cgedit="${g.id}">Edit</button> <button class="btn link" data-cgdel="${g.id}">Remove</button>` : '')).join('')}
   ${ed ? `<div id="cg-box"><button class="btn ghost" data-cgedit="0" style="margin-top:10px">+ Add firm / GST no.</button></div>` : ''}</div>`;
}
function gstForm(g) {
  return `<form class="grid" id="cg-form" style="margin-top:10px"><input type="hidden" name="gid" value="${g.id || ''}">
   <label class="f">Firm name (as on GST) *<input name="legal_name" required value="${esc(g.legal_name || '')}"></label>
   <label class="f">GSTIN <span class="sub" style="font-weight:400">— leave blank if none</span><input name="gstin" maxlength="20" value="${esc(g.gstin || '')}" style="text-transform:uppercase"></label>
   <label class="f">Billing address<input name="address" value="${esc(g.address || '')}"></label>
   <div class="row"><button class="btn">Save</button><button type="button" class="btn link" data-cgx="1">Cancel</button></div></form>`;
}
function gstCheck(raw) {
  const g = String(raw || '').toUpperCase().replace(/\s/g, '');
  if (!g) return { ok: false, msg: 'Enter the GSTIN first.' };
  if (g.length !== 15) return { ok: false, msg: `No match found — a GSTIN has 15 characters, this has ${g.length}. Please key in the correct GSTIN.` };
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return { ok: false, msg: 'No match found — this is not a valid GSTIN pattern. Please key in the correct GSTIN.' };
  if (!GST_STATES[g.slice(0, 2)]) return { ok: false, msg: 'No match found — the first two digits are not a valid state code. Please key in the correct GSTIN.' };
  const C = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'; let sum = 0;
  for (let i = 0; i < 14; i++) { const v = C.indexOf(g[i]) * (i % 2 ? 2 : 1); sum += Math.floor(v / 36) + (v % 36); }
  if (C[(36 - (sum % 36)) % 36] !== g[14]) return { ok: false, msg: 'No match found — one character looks mistyped (the check digit does not match). Please key in the correct GSTIN.' };
  const kind = { P: 'Individual / proprietor', C: 'Company', F: 'Firm / LLP', H: 'HUF', A: 'Association of persons', T: 'Trust', G: 'Government', L: 'Local authority', B: 'Body of individuals', J: 'Artificial juridical person' }[g[5]] || '';
  return { ok: true, g, state: GST_STATES[g.slice(0, 2)], pan: g.slice(2, 12), kind };
}
const gstF = input => `<label class="f">GSTIN${input}<span style="display:block;margin-top:4px"><button type="button" class="btn link" data-gstv>✓ Validate GSTIN</button></span><span class="gst-res sub" style="display:block;line-height:1.5"></span></label>`;
// Read the text copied from the GST portal "Search Taxpayer" result (Ctrl+A, Ctrl+C on that page)
const GST_LABELS = ['Search Result based on GSTIN/UIN', 'Legal Name of Business', 'Trade Name', 'Effective Date of registration', 'Effective Date of Cancellation', 'Constitution of Business', 'GSTIN / UIN Status', 'Taxpayer Type',
  'Administrative Office', 'Other Office', 'Principal Place of Business', 'Whether Aadhaar Authenticated?', 'Whether e-KYC Verified?', 'Additional Trade Name', 'Nature Of Core Business Activity', 'Nature of Business Activities', 'Dealing In Goods and Services'];
function gstParseText(txt) {
  const lines = String(txt || '').replace(/\r/g, '').split('\n').map(x => x.replace(/ /g, ' ').trim()).filter(Boolean);
  const isLab = l => GST_LABELS.some(L => l.toLowerCase().startsWith(L.toLowerCase()));
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.includes('\t') && l.split('\t').some(isLab)) {   // copied as a table row: labels on one line, values on the next
      const H = l.split('\t').map(x => x.trim()), V = (lines[i + 1] || '').split('\t').map(x => x.trim());
      H.forEach((h, k) => { const L = GST_LABELS.find(x => h.toLowerCase().startsWith(x.toLowerCase())); if (L && V[k] && !out[L]) out[L] = V[k]; }); continue;
    }
    const L = GST_LABELS.find(x => l.toLowerCase().startsWith(x.toLowerCase())); if (!L || out[L]) continue;
    const rest = l.slice(L.length).replace(/^[\s:–-]+/, '').trim();
    if (rest) { out[L] = rest; continue; }
    const v = []; for (let j = i + 1; j < lines.length && !isLab(lines[j]); j++) v.push(lines[j]); out[L] = v.join(' ');
  }
  const addr = (out['Principal Place of Business'] || '').replace(/\s+/g, ' ').trim();
  const gst = ((out['Search Result based on GSTIN/UIN'] || '').match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b/) || [''])[0];
  return gstShape({ gstin: gst, legal_name: out['Legal Name of Business'] || '', trade_name: out['Trade Name'] || '', status: out['GSTIN / UIN Status'] || '', constitution: out['Constitution of Business'] || '', address: addr });
}
function gstShape(d) {
  const addr = String(d.address || '').replace(/\s+/g, ' ').trim();
  const pin = d.pincode || (addr.match(/\b(\d{6})\b(?!.*\b\d{6}\b)/) || ['', ''])[1];
  let city = d.city || '';
  if (!city && addr) { const parts = addr.split(',').map(x => x.trim()).filter(x => x && !/^\d{6}$/.test(x)); const si = parts.findIndex(x => Object.values(GST_STATES).some(st => st.toLowerCase() === x.toLowerCase())); city = si > 0 ? parts[si - 1] : parts[parts.length - 2] || ''; }
  return { gstin: String(d.gstin || '').toUpperCase(), legal_name: String(d.legal_name || '').trim(), trade_name: String(d.trade_name || '').trim(), status: String(d.status || '').trim(), constitution: d.constitution || '', address: addr, city, pincode: pin };
}
function gstFill(box, d) {
  const res = box.querySelector('.gst-res'), inp = box.querySelector('input'), want = inp.value.trim().toUpperCase();
  if (!d.legal_name) { res.querySelector('.gst-msg').innerHTML = '<span style="color:var(--bad)">✕ No GST details found in what you pasted. On the GST portal, press Ctrl + A then Ctrl + C on the result page and paste again.</span>'; return; }
  if (d.gstin && want && d.gstin !== want) { res.querySelector('.gst-msg').innerHTML = `<span style="color:var(--bad)">✕ The pasted result is for ${esc(d.gstin)}, not ${esc(want)}. Please search the right GSTIN on the portal.</span>`; return; }
  const form = box.closest('form') || box.closest('.panel') || document;
  const set = (k, v) => { const el = form.querySelector(`[data-nc="${k}"],[name="${k}"]`); if (el && v) { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); } };
  const name = d.legal_name.replace(/\s+/g, ' ');
  set('company', name); set('location', d.address + (d.pincode && !d.address.includes(d.pincode) ? ' - ' + d.pincode : '')); set('city', d.city.replace(/\b\w/g, c => c.toUpperCase()).replace(/\B\w/g, c => c.toLowerCase()));
  if (d.trade_name && d.trade_name.toUpperCase() !== name.toUpperCase()) { const n = form.querySelector('[data-nc="notes"],[name="notes"]'); if (n && !n.value.includes(d.trade_name)) { n.value = (n.value ? n.value + '\n' : '') + 'Trade name: ' + d.trade_name; n.dispatchEvent(new Event('input', { bubbles: true })); } }
  const bad = d.status && !/active/i.test(d.status);
  res.querySelector('.gst-msg').innerHTML = `<span style="color:${bad ? 'var(--bad)' : 'var(--ok)'}">${bad ? '⚠ GST status: ' + esc(d.status) + ' — check with the client before billing.' : '✓ Filled from GST records' + (d.status ? ' · ' + esc(d.status) : '')}</span><br><span class="sub">${esc(name)} · ${esc(d.address)}</span>`;
  res.querySelector('.gst-paste').hidden = true; toast('Company name, address and city filled from GST records');
}
document.addEventListener('paste', async e => {
  const ta = e.target.closest && e.target.closest('.gst-paste textarea'); if (!ta) return;
  const box = ta.closest('label'), img = [...(e.clipboardData?.items || [])].find(x => x.type.startsWith('image/'));
  if (img) {   // a screenshot was pasted: read it with the AI key
    e.preventDefault(); const msg = box.querySelector('.gst-msg'); msg.innerHTML = '<span class="sub">Reading the screenshot…</span>';
    const fd = new FormData(); fd.append('file', img.getAsFile(), 'gst.png');
    try { const r = await fetch('api.php?a=gst_read_image', { method: 'POST', headers: { 'X-CSRF': CSRF }, body: fd, credentials: 'same-origin' }); const j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || 'Could not read'); gstFill(box, gstShape(j)); }
    catch (x) { msg.innerHTML = `<span style="color:var(--bad)">✕ ${esc(x.message)}</span>`; }
    return;
  }
  setTimeout(() => gstFill(box, gstParseText(ta.value)), 0);
});
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-gstv],[data-gstportal],[data-gstuse]'); if (!b) return; e.preventDefault(); e.stopPropagation();
  const box = b.closest('label'), inp = box.querySelector('input'), res = box.querySelector('.gst-res');
  if (b.dataset.gstportal !== undefined) {
    const g = inp.value.trim().toUpperCase(); try { navigator.clipboard.writeText(g); } catch (x) {}
    window.open('https://services.gst.gov.in/services/searchtp', '_blank', 'noopener'); toast('GSTIN copied — paste it on the GST portal and type the captcha'); return;
  }
  if (b.dataset.gstuse !== undefined) { const k = JSON.parse(b.dataset.gstuse); gstFill(box, gstShape({ gstin: inp.value.trim().toUpperCase(), legal_name: k.company, address: k.location || '', city: k.city || '' })); return; }
  const r = gstCheck(inp.value);
  if (!r.ok) { res.innerHTML = `<span style="color:var(--bad)">✕ ${esc(r.msg)}</span>`; return; }
  inp.value = r.g; inp.dispatchEvent(new Event('input', { bubbles: true }));
  const form = box.closest('form') || document, loc = form.querySelector('[data-nc="location"],[name="location"]');
  if (loc && !loc.value.trim()) { loc.value = r.state; loc.dispatchEvent(new Event('input', { bubbles: true })); }
  res.innerHTML = `<span style="color:var(--ok)">✓ Valid GSTIN</span> · State: <b>${esc(r.state)}</b> · PAN: <b>${esc(r.pan)}</b>${r.kind ? ' · ' + esc(r.kind) : ''}<div class="gst-known"></div>
   <div class="gst-paste" style="margin-top:6px;padding:8px;border:1px dashed var(--line);border-radius:8px"><b>Fill name &amp; address:</b> 1) <button type="button" class="btn link" data-gstportal>Open GST portal ↗</button> (number is copied) · 2) type the captcha, search · 3) press <b>Ctrl + A</b>, <b>Ctrl + C</b> on the result · 4) paste here:
   <textarea rows="2" placeholder="Paste here (Ctrl + V) — the copied result or a screenshot" style="margin-top:6px;width:100%"></textarea></div><div class="gst-msg" style="margin-top:4px"></div>`;
  try { const k = await api('gst_known', { gst: r.g }); if (k.found) res.querySelector('.gst-known').innerHTML = `<div class="alert warn" style="margin-top:6px"><span class="m">Already in the CRM: <b>${esc(k.found.company)}</b> (handled by ${esc(k.found.owner)}). <button type="button" class="btn link" data-gstuse='${esc(JSON.stringify({ company: k.found.company, location: k.found.location, city: k.found.city }))}'>Fill from it</button></span></div>`; } catch (x) {}
});


// ---------- attendance: check in / out, leave, permission, work from home ----------
const ATT_PILL = { ontime: ['p-ok', '✅ On time'], late: ['p-quoted', '🟠 Late'], absent: ['p-missing', '❌ Not checked in'], notyet: ['p-off', 'Not yet'], leave: ['p-enquiry', '🌴 On leave'], requested: ['p-pending', '⏳ Leave requested'], off: ['p-off', 'Holiday / week off'] };
const attPill = st => `<span class="pill ${(ATT_PILL[st.code] || ['p-off'])[0]}">${st.code === 'late' ? '🟠 Late ' + (st.late_min >= 60 ? Math.floor(st.late_min / 60) + ' h ' + (st.late_min % 60) + ' min' : st.late_min + ' min') : st.code === 'leave' ? '🌴 ' + esc(st.label) : (st.code === 'absent' && st.date < B.today ? '❌ Absent' : (ATT_PILL[st.code] || [0, esc(st.label)])[1])}</span>${st.wfh ? ' <span class="pill p-enquiry">🏠 WFH</span>' : ''}`;
const REQ_ST = { pending: ['p-pending', 'waiting for admin'], approved: ['p-ok', 'approved'], rejected: ['p-bad', 'rejected'], cancelled: ['p-off', 'cancelled'] };
const reqWhen = r => `${fd(r.from_date)}${r.to_date !== r.from_date ? ' – ' + fd(r.to_date) : ''}${r.half ? ` (${r.half} half)` : ''}${r.kind === 'permission' ? ` · ${esc(r.from_time)}–${esc(r.to_time)}` : ''}`;
const reqPay = r => r.kind === 'leave' && r.split ? (r.split.unpaid ? `<span class="pill p-bad">${num(r.split.unpaid)} day${+r.split.unpaid === 1 ? '' : 's'} unpaid / deductible</span>` : '') + (r.split.paid ? ` <span class="pill p-ok">${num(r.split.paid)} paid</span>` : '') : '';

function attStrip() {
  if (isAuditor()) { const o = document.getElementById('attstrip'); if (o) o.remove(); return; }   // auditor is not on attendance
  const old = $('#attstrip'); if (old) old.remove();
  if (isAdmin() || !B.att_today || B.att_today.code === 'off') return;
  const t = B.att_today, v = view(); if (!v) return;
  let h;
  if (t.code === 'leave') h = `<span>🌴 You are on <b>${esc(t.label)}</b> today.</span>`;
  else if (!t.in) h = `<span>${t.code === 'absent' ? `<b style="color:var(--bad)">You have not checked in yet</b> — you were expected by ${esc(t.expected)}.` : t.code === 'requested' ? '⏳ Your leave request for today is waiting for admin. If you are working, check in.' : `Good ${new Date().getHours() < 12 ? 'morning' : 'day'} — check in when you start work.`}${t.wfh ? ' 🏠 Work from home approved.' : ''}</span><button class="btn sm" data-attin>✓ Check in</button>`;
  else if (!t.out) h = `<span>✓ Checked in at <b>${esc(t.in)}</b> ${attPill(t)}${t.notes.length ? ' · ' + t.notes.map(esc).join(' · ') : ''}</span><button class="btn ghost sm" data-attout>Check out</button>`;
  else h = `<span>Today: <b>${esc(t.in)} – ${esc(t.out)}</b> ${attPill(t)}</span><button class="btn link" data-attout>Update check-out</button>`;
  if (B.att_news) h += `<a class="btn link" href="#myatt">${B.att_news} request${B.att_news > 1 ? 's' : ''} decided →</a>`;
  v.insertAdjacentHTML('afterbegin', `<div id="attstrip" class="panel row" style="align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-left:4px solid ${t.code === 'absent' ? 'var(--bad)' : t.in ? 'var(--ok)' : 'var(--warn)'}">${h}</div>`);
  v.querySelectorAll('#attstrip [data-attin],#attstrip [data-attout]').forEach(b => b.onclick = async () => {
    b.disabled = true; const r = await act(() => api(b.dataset.attin !== undefined ? 'att_in' : 'att_out'), b.dataset.attin !== undefined ? 'Checked in' : 'Checked out').catch(() => null);
    await reboot(); b.disabled = false; if (r) refresh(); });
}

function attApplyForm(admin) {
  const emps = B.users.filter(u => +u.active && u.role !== 'admin');
  return `<form class="panel" id="attapply"><h2>${admin ? 'Mark leave / permission for someone' : 'Apply for leave, permission or work from home'}</h2>${admin ? '<p class="sub" style="margin-top:0">Recorded as approved straight away — e.g. when someone calls in sick.</p>' : ''}
   <div class="grid g3">${admin ? `<label class="f">Employee *<select name="user_id" required><option value="">Pick</option>${emps.map(u => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select></label>` : ''}
    <label class="f">What *<select name="kind" data-attkind><option value="leave">Leave</option><option value="permission">Permission (a few hours)</option><option value="wfh">Work from home</option></select></label>
    <label class="f" data-for="leave">Leave type *<select name="leave_type"><option value="casual">Casual leave</option><option value="sick">Sick leave</option><option value="unpaid">Unpaid leave</option></select></label>
    <label class="f" data-for="leave">Full or half day<select name="half"><option value="">Full day(s)</option><option value="first">First half only</option><option value="second">Second half only</option></select></label>
    <label class="f">Date / from *<input type="date" name="from_date" required value="${B.today}"></label>
    <label class="f" data-for="leave wfh">To date <span class="sub" style="font-weight:400">(for more than one day)</span><input type="date" name="to_date"></label>
    <label class="f" data-for="permission" hidden>Time from *<input type="time" name="from_time" value="10:00"></label>
    <label class="f" data-for="permission" hidden>Time to *<input type="time" name="to_time" value="12:00"></label>
    <label class="f wide">Reason ${admin ? '' : '*'}<textarea name="reason" rows="2" ${admin ? '' : 'required'} placeholder="${admin ? 'e.g. Called in sick at 9:30' : 'e.g. Fever, doctor visit'}"></textarea></label></div>
   <div class="sub" style="margin-top:6px" data-for="leave">1 paid leave (casual or sick) per month after the 6-month probation. More than that, or any leave during probation, is unpaid / deductible. Unused leave does not carry over.</div>
   <div style="margin-top:10px"><button class="btn">${admin ? 'Save as approved' : 'Send to admin'}</button></div></form>`;
}
function attApplyWire(admin) {
  const f = $('#attapply'); if (!f) return;
  const sync = () => { const k = f.kind.value; f.querySelectorAll('[data-for]').forEach(el => { el.hidden = !el.dataset.for.split(' ').includes(k); }); };
  f.kind.onchange = sync; sync();
  f.onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(f)); const r = await act(() => api('att_apply', o), admin ? 'Saved as approved' : 'Sent to admin for approval').catch(() => null); if (r) { await reboot(); refresh(); } };
}

routes.myatt = async () => {
  const ym = C.attym || '', d = await api('att_me', { month: ym }); B.att_news = 0; renderNav('myatt'); const m = d.month;
  view().innerHTML = `<div class="head"><div><h1>My attendance</h1><p>Check in when you start, check out when you leave. Apply for leave or permission here — admin approves.</p></div></div>
  <div class="kpis"><div class="kpi hl"><span>Today</span><b style="font-size:18px">${d.today.in ? esc(d.today.in) + (d.today.out ? ' – ' + esc(d.today.out) : '') : '—'}</b><small>${esc(d.today.label)}</small></div>
   <div class="kpi"><span>Paid leave this month</span><b>${num(d.paid_used)} / ${num(d.paid_allow)}</b><small>${d.probation_end ? 'In probation until ' + fd(d.probation_end) + ' — leave is unpaid' : d.paid_used >= d.paid_allow ? 'Used — more leave is unpaid' : 'Available'}</small></div>
   <div class="kpi"><span>Present · late (${esc(d.ym)})</span><b>${m.present} · ${m.late}</b><small>of ${m.working} working days</small></div>
   <div class="kpi"><span>Leave · permission · WFH</span><b>${m.leave + m.half / 2} · ${m.permission} · ${m.wfh}</b><small>${m.unpaid ? num(m.unpaid) + ' unpaid day(s)' : 'No unpaid days'}</small></div></div>
  ${attApplyForm(false)}
  <div class="panel"><h2>My requests</h2>${d.requests.length ? `<div class="tw"><table><tr><th>Applied</th><th>What</th><th>When</th><th>Reason</th><th>Status</th><th></th></tr>${d.requests.map(r => `<tr><td class="num">${fd(r.created_at)}</td><td><b>${esc(r.label)}</b></td><td>${reqWhen(r)}</td><td>${esc(r.reason || '')}</td>
    <td><span class="pill ${REQ_ST[r.status][0]}">${REQ_ST[r.status][1]}</span> ${r.status === 'approved' ? reqPay(r) : ''}${r.admin_note ? `<div class="sub">Admin: ${esc(r.admin_note)}</div>` : ''}</td><td style="white-space:nowrap">${r.status === 'pending' ? waBtn(adminPhone(), `Hi, I have applied for ${r.label.toLowerCase()} on ${fd(r.from_date)}${r.to_date !== r.from_date ? ' – ' + fd(r.to_date) : ''}${r.kind === 'permission' ? ' (' + r.from_time + '–' + r.to_time + ')' : ''}. Reason: ${r.reason || ''}. Please approve in the CRM.`, 'Tell admin') + ` <button class="btn link" data-attcancel="${r.id}">Cancel</button>` : ''}</td></tr>`).join('')}</table></div>` : '<div class="sub">No requests yet.</div>'}</div>
  <div class="panel"><div class="ph"><h2>Day by day</h2><input type="month" id="attym" value="${esc(d.ym)}" style="max-width:180px"></div>
   <div class="tw"><table><tr><th>Date</th><th>Expected by</th><th>In</th><th>Out</th><th>Status</th><th>Notes</th></tr>${m.days.slice().reverse().map(x => `<tr><td class="num">${fd(x.date)} <span class="sub">${['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][new Date(x.date).getDay()]}</span></td><td class="num">${x.code === 'off' ? '' : esc(x.expected)}</td><td class="num">${esc(x.in)}</td><td class="num">${esc(x.out)}</td><td>${x.code === 'off' ? '<span class="sub">holiday / week off</span>' : attPill(x)}</td><td class="sub">${x.notes.map(esc).join(' · ')}</td></tr>`).join('')}</table></div></div>`;
  attApplyWire(false);
  $('#attym').onchange = e => { C.attym = e.target.value; refresh(); };
  view().querySelectorAll('[data-attcancel]').forEach(b => b.onclick = async () => { await act(() => api('att_cancel', { id: b.dataset.attcancel }), 'Request cancelled'); refresh(); });
};

routes.att = async r => {
  const tab = ['today', 'requests', 'month', ...(isAdmin() ? ['settings'] : [])].includes(r.tab) ? r.tab : 'today';
  const tabs = `<div class="tabs" style="background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0 8px">${[['today', 'Today'], ['requests', 'Requests' + (B.att_pending ? ` <span class="badge">${B.att_pending}</span>` : '')], ['month', 'Monthly sheet'], ...(isAdmin() ? [...(isAdmin() ? [['settings', 'Settings']] : [])] : [])].map(([k, l]) => `<a href="#att-0-${k}" class="${tab === k ? 'on' : ''}">${l}</a>`).join('')}</div>`;
  const head = `<div class="head"><div><h1>Attendance</h1><p>Who checked in, who is late, who is on leave — and requests waiting for you.</p></div></div>${tabs}`;
  if (tab === 'today') {
    const d = await api('att_board', { date: C.attd || '' }); B.att_pending = d.pending; renderNav('att');
    const cnt = k => d.rows.filter(x => x.code === k).length;
    view().innerHTML = `${head}<div class="panel row" style="align-items:flex-end;justify-content:space-between"><label class="f">Date<input type="date" id="attd" value="${d.date}" max="${B.today}"></label>
     <div class="row">${[['ontime', '✅ On time'], ['late', '🟠 Late'], ['absent', '❌ Not checked in'], ['leave', '🌴 Leave'], ['requested', '⏳ Requested']].map(([k, l]) => `<span class="pill ${ATT_PILL[k][0]}">${l} · ${cnt(k)}</span>`).join('')}<span class="pill p-enquiry">🏠 WFH · ${d.rows.filter(x => x.wfh).length}</span></div></div>
     ${!d.working ? '<div class="alert"><b>Holiday / week off</b><span class="m">No attendance expected on this date.</span></div>' : ''}
     <div class="panel">${d.rows.length ? `<div class="tw"><table><tr><th>Employee</th><th>Status</th><th>Expected by</th><th>In</th><th>Out</th><th>Notes</th><th></th></tr>${d.rows.map(x => `<tr><td><b>${esc(x.user.name)}</b><div class="sub">${esc(x.user.department)} · shift ${esc(x.shift)}</div></td><td>${attPill(x)}</td><td class="num">${x.code === 'off' || x.code === 'leave' ? '' : esc(x.expected)}</td><td class="num">${esc(x.in)}${x.off_net ? ' <span class="sub" title="Checked in from outside the office network">· outside office</span>' : ''}</td><td class="num">${esc(x.out)}</td><td class="sub">${x.notes.map(esc).join(' · ')}</td>
 <td>${x.code === 'absent' ? waBtn(phoneOf(x.user.id), `Hi ${x.user.name.split(' ')[0]}, you have not checked in yet today (expected by ${x.expected}). Please check in on the CRM.`, 'Remind') : ''}<button class="btn link" data-attedit="${x.user.id}" data-in="${esc(x.in)}" data-out="${esc(x.out)}">Edit</button></td></tr>`).join('')}</table></div>` : blank(d.from && d.date < d.from ? 'Attendance tracking started on ' + fd(d.from) + '.' : 'No employees to track.')}</div>
     <form class="panel" id="atteditf" hidden><h3 id="attedith">Correct check-in / check-out</h3><div class="grid g3"><label class="f">Check in<input type="time" name="in"></label><label class="f">Check out<input type="time" name="out"></label><label class="f">Note<input name="note" placeholder="e.g. Forgot to check in — confirmed on call"></label></div><input type="hidden" name="user_id"><div class="row" style="margin-top:8px"><button class="btn sm">Save</button><button type="button" class="btn link" id="atteditx">Cancel</button></div></form>`;
    $('#attd').onchange = e => { C.attd = e.target.value; refresh(); };
    view().querySelectorAll('[data-attedit]').forEach(b => b.onclick = () => { const f = $('#atteditf'); f.hidden = false; f.user_id.value = b.dataset.attedit; f.in.value = b.dataset.in; f.out.value = b.dataset.out; $('#attedith').textContent = 'Correct times · ' + b.closest('tr').querySelector('b').textContent + ' · ' + fd(d.date); f.scrollIntoView({ behavior: 'smooth' }); });
    $('#atteditx').onclick = () => { $('#atteditf').hidden = true; };
    $('#atteditf').onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(e.target)); o.date = d.date; await act(() => api('att_set', o), 'Attendance corrected'); refresh(); };
  } else if (tab === 'requests') {
    const st = C.attst || 'pending', d = await api('att_requests', { status: st }); B.att_pending = +(d.counts.pending || 0); renderNav('att');
    view().innerHTML = `${head}<div class="row" style="margin:12px 0">${['pending', 'approved', 'rejected', 'cancelled'].map(k => `<button class="btn ${st === k ? '' : 'ghost'} sm" data-attst="${k}">${cap(k)} ${d.counts[k] ? '· ' + d.counts[k] : ''}</button>`).join('')}</div>
     ${d.rows.length ? d.rows.map(q => `<div class="panel" style="border-left:3px solid ${st === 'pending' ? 'var(--warn)' : st === 'approved' ? 'var(--ok)' : 'var(--line)'}"><div class="ph"><h3>${esc(q.name)} <span class="sub">· ${esc(q.department)}</span> · ${esc(q.label)}</h3><span class="sub">applied ${fd(q.created_at)}</span></div>
       <div><b>${reqWhen(q)}</b></div><div style="margin-top:4px">Reason: ${esc(q.reason || '—')}</div>
       ${q.kind === 'leave' && q.split ? `<div style="margin-top:6px">${q.split.unpaid ? `⚠ <b>${num(q.split.unpaid)} day(s) unpaid / deductible</b>` : `✓ <b>Paid</b>`}${q.split.paid && q.split.unpaid ? ` · ${num(q.split.paid)} paid` : ''}${q.split.why.length ? `<div class="sub">${q.split.why.map(esc).join(' · ')}</div>` : ''}</div>` : ''}
       ${st === 'pending' ? `<form class="row" data-attdec="${q.id}" style="margin-top:10px;align-items:flex-end"><label class="f" style="flex:1;min-width:220px">Note to ${esc(q.name)} <span class="sub" style="font-weight:400">(needed to reject)</span><input name="note"></label><button class="btn sm" data-a="approve">Approve</button><button class="btn danger sm" data-a="reject">Reject</button></form>`
        : `<div class="sub" style="margin-top:6px">${esc(REQ_ST[q.status][1])}${q.decided_by ? ' by ' + esc(q.decided_by) + ' · ' + fd(q.decided_at) : ''}${q.admin_note ? ' · ' + esc(q.admin_note) : ''}</div>${['approved', 'rejected'].includes(q.status) ? `<div style="margin-top:6px">${waBtn(phoneOf(q.user_id), `Hi ${q.name.split(' ')[0]}, your ${q.label.toLowerCase()} for ${fd(q.from_date)}${q.to_date !== q.from_date ? ' – ' + fd(q.to_date) : ''} is ${q.status === 'approved' ? 'APPROVED ✅' + (q.kind === 'leave' && +q.unpaid_days ? ' (' + num(q.unpaid_days) + ' day(s) unpaid)' : '') : 'REJECTED'}${q.admin_note ? ' — ' + q.admin_note : ''}.`, 'Notify ' + q.name.split(' ')[0])}</div>` : ''}${st === 'approved' ? `<button class="btn link" data-attcancel="${q.id}">Cancel this</button>` : ''}`}</div>`).join('') : `<div class="panel">${blank('Nothing here.')}</div>`}
     ${attApplyForm(true)}`;
    view().querySelectorAll('[data-attst]').forEach(b => b.onclick = () => { C.attst = b.dataset.attst; refresh(); });
    view().querySelectorAll('[data-attdec]').forEach(f => f.querySelectorAll('button').forEach(b => b.onclick = async e => { e.preventDefault(); const ok = await act(() => api('att_decide', { id: f.dataset.attdec, action: b.dataset.a, note: f.note.value }), b.dataset.a === 'approve' ? 'Approved' : 'Rejected').catch(() => null); if (ok) { await reboot(); refresh(); } }));
    view().querySelectorAll('[data-attcancel]').forEach(b => b.onclick = async () => { await act(() => api('att_cancel', { id: b.dataset.attcancel }), 'Cancelled'); refresh(); });
    attApplyWire(true);
  } else if (tab === 'month') {
    const ym = C.attmym || '', d = await api('att_month', { month: ym, user_id: C.attmu || '' });
    view().innerHTML = `${head}<div class="panel row" style="align-items:flex-end;justify-content:space-between"><div class="row"><label class="f">Month<input type="month" id="attmym" value="${esc(d.ym)}"></label>${C.attmu ? '<button class="btn ghost sm" id="attmall" style="align-self:flex-end">← Everyone</button>' : ''}</div><a class="btn" href="att_export.php?month=${esc(d.ym)}">⬇ Export to Excel</a></div>
     <div class="panel"><div class="tw"><table><tr><th>Employee</th><th class="r">Working days</th><th class="r">Present</th><th class="r">Late</th><th class="r">Absent</th><th class="r">Leave</th><th class="r">Half days</th><th class="r">Paid</th><th class="r">Unpaid</th><th class="r">Permission</th><th class="r">WFH</th><th class="r">No check-out</th></tr>
      ${d.rows.map(x => `<tr class="click" data-attmu="${x.user.id}"><td><b>${esc(x.user.name)}</b><div class="sub">${esc(x.user.department)} · ${esc(x.user.shift)}${x.user.probation_end ? ' · probation till ' + fd(x.user.probation_end) : ''}</div></td>${['working', 'present', 'late', 'absent', 'leave', 'half', 'paid', 'unpaid', 'permission', 'wfh', 'no_out'].map(k => `<td class="r num" ${k === 'unpaid' && +x[k] ? 'style="color:var(--bad);font-weight:600"' : k === 'late' && x[k] ? 'style="color:var(--warn)"' : ''}>${num(x[k])}</td>`).join('')}</tr>`).join('')}</table></div>
      ${C.attmu && d.rows[0] ? `<h3 style="margin-top:16px">${esc(d.rows[0].user.name)} — day by day</h3><div class="tw"><table><tr><th>Date</th><th>Expected</th><th>In</th><th>Out</th><th>Status</th><th>Notes</th></tr>${d.rows[0].days.slice().reverse().map(x => `<tr><td class="num">${fd(x.date)}</td><td class="num">${x.code === 'off' ? '' : esc(x.expected)}</td><td class="num">${esc(x.in)}</td><td class="num">${esc(x.out)}</td><td>${x.code === 'off' ? '<span class="sub">holiday / week off</span>' : attPill(x)}</td><td class="sub">${x.notes.map(esc).join(' · ')}</td></tr>`).join('')}</table></div>` : '<p class="sub">Click a person to see their days.</p>'}</div>`;
    $('#attmym').onchange = e => { C.attmym = e.target.value; refresh(); };
    view().querySelectorAll('[data-attmu]').forEach(tr => tr.onclick = () => { C.attmu = tr.dataset.attmu; refresh(); });
    if ($('#attmall')) $('#attmall').onclick = () => { C.attmu = ''; refresh(); };
  } else {
    const d = await api('att_board', {}); const c = d.cfg;
    view().innerHTML = `${head}<form class="panel" id="attset"><h2>Shift & alert</h2><div class="grid g3"><label class="f">Shift start<input type="time" name="start" value="${esc(c.start)}"></label><label class="f">Shift end<input type="time" name="end" value="${esc(c.end)}"></label><label class="f">Buffer before flagging (minutes)<input type="number" name="buffer" min="0" max="120" value="${+c.buffer}"></label></div>
     <p class="sub">A different shift for one person: Team → Edit → Shift start / end.</p>
     <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" name="email" ${+c.email ? 'checked' : ''}> Email me the list of people not checked in (and new leave requests)</label>
     <h3 style="margin-top:16px">Office network <span class="sub" style="font-weight:400">(optional — only marks check-ins from outside; nobody is blocked, so work from home still works)</span></h3>
     <div class="grid"><label class="f">Office internet address(es)<textarea name="office_ips" rows="2" placeholder="Leave empty to not mark">${esc((c.office_ips || []).join('\n'))}</textarea></label><div class="sub" style="align-self:end">This computer's address now: <b>${esc(d.ip)}</b><br><button type="button" class="btn ghost sm" id="attmyip" style="margin-top:6px">I'm in the office — use this network</button></div></div>
     <p class="sub" style="margin-top:12px">WhatsApp alerts (group and individuals, times, who gets what) are set in <a href="#alerts">Admin → Auto WhatsApp alerts</a>.</p>
     <div class="row" style="margin-top:14px"><button class="btn">Save settings</button><button type="button" class="btn ghost sm" data-atttest="email">Send test email</button></div></form>`;
    const f = $('#attset'), save = extra => api('att_settings', Object.assign({ start: f.start.value, end: f.end.value, buffer: f.buffer.value, email: f.email.checked ? 1 : 0, office_ips: f.office_ips.value }, extra || {}));
    f.onsubmit = async e => { e.preventDefault(); await act(() => save(), 'Attendance settings saved'); refresh(); };
    $('#attmyip').onclick = async () => { await act(() => save({ add_my_ip: 1 }), 'This network is marked as the office'); refresh(); };
    view().querySelectorAll('[data-atttest]').forEach(b => b.onclick = async () => { const r = await act(() => api('att_test', { what: b.dataset.atttest })).catch(() => null); if (r) toast(r.ok ? 'Sent — check ' + (b.dataset.atttest === 'wa' ? 'the WhatsApp group' : 'your inbox') : 'Could not send. ' + (b.dataset.atttest === 'wa' ? 'Check the gateway token and group ID, and that it is switched on.' : 'The server could not send email.'), !r.ok); });
  }
};

// ---------- contacts: import from Excel / CSV ----------
const IMP_F = [['name', 'Name', 'name|fullname|contactname|contactperson|person|contact|personname|firstname'], ['designation', 'Designation', 'designation|title|jobtitle|position|role|post'],
  ['company', 'Company', 'company|companyname|organisation|organization|org|firm|business|exhibitor|brand'], ['phone', 'Phone', 'phone|mobile|mobileno|mobilenumber|phoneno|phonenumber|contactno|contactnumber|cell|whatsapp|tel|telephone|number|mob'],
  ['phone2', 'Other phone', 'otherphone|alternate|alternatephone|altphone|phone2|mobile2|landline|office|officephone'], ['email', 'Email', 'email|emailid|emailaddress|mail|mailid'],
  ['email2', 'Other email', 'otheremail|email2|alternateemail|altemail'], ['website', 'Website', 'website|web|url|site|websiteurl'], ['city', 'City', 'city|location|town|place|district'],
  ['address', 'Address', 'address|addr|fulladdress|officeaddress'], ['note', 'Note', 'note|notes|remarks|remark|comment|comments|requirement']];
const impNorm = v => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
function impGuess(headers) {
  const map = {}, used = new Set(), H = headers.map(impNorm);
  for (const pass of [0, 1]) for (const [k, , syn] of IMP_F) {
    if (map[k] !== undefined) continue; const S = syn.split('|');
    const i = H.findIndex((h, j) => !used.has(j) && h && (pass ? S.some(x => x.length > 3 && h.includes(x)) : S.includes(h)));
    if (i >= 0) { map[k] = i; used.add(i); }
  }
  return map;
}
async function impRead(file) {
  if (file.size > 15 * 1048576) throw new Error('This file is too large (over 15 MB). Split it into smaller files.');
  const fd = new FormData(); fd.append('file', file);
  const r = await fetch('api.php?a=sheet_read' + (C.grantPage ? '&_g=' + C.grantPage : ''), { method: 'POST', headers: { 'X-CSRF': CSRF }, body: fd, credentials: 'same-origin' });
  const d = await r.json().catch(() => ({ error: 'Could not read this file' }));
  if (!r.ok || d.error) throw new Error(d.error || 'Could not read this file');
  const all = d.rows; const hi = Math.max(0, all.findIndex(x => x.c.filter(v => v).length >= 2)); const head = all[hi];
  const width = Math.max(...all.map(x => x.c.length));
  return { name: d.name, sheet: d.sheet, headers: Array.from({ length: width }, (_, j) => head.c[j] || ''), rows: all.slice(hi + 1) };
}
const impCol = j => { let s = '', n = j + 1; while (n) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
function impRow(I, r) { const o = { _row: r.n }; IMP_F.forEach(([k]) => { const j = I.map[k]; if (j !== undefined && j !== '') o[k] = r.c[j] || ''; }); return o; }
function impPanel(I) {
  const owner = isAdmin() ? `<label class="f">Belongs to<select data-imp="user_id">${B.users.filter(u => +u.active).map(u => `<option value="${u.id}" ${+u.id === +(I.user_id || B.me.id) ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : '';
  const tag = `<label class="f">Tag — where is this list from? *<input data-imp="tag" list="ctags" value="${esc(I.tag || '')}" placeholder="e.g. IMTEX 2026 exhibitor list"></label>`;
  let body;
  if (I.step === 'done') {
    const R = I.res;
    body = `<div class="alert ${R.added ? '' : 'warn'}"><b>${R.added} new contact${R.added === 1 ? '' : 's'} added</b><span class="m">${R.merged ? `${R.merged} were already in contacts — their missing details were filled in. ` : ''}${R.skipped.length ? `${R.skipped.length} row${R.skipped.length === 1 ? '' : 's'} skipped.` : 'Nothing skipped.'}</span></div>
      ${R.skipped.length ? `<div class="tw" style="margin-top:8px;max-height:220px;overflow:auto"><table><tr><th>Sheet row</th><th>Why skipped</th></tr>${R.skipped.slice(0, 200).map(x => `<tr><td class="num">${x.row}</td><td>${esc(x.why)}</td></tr>`).join('')}</table></div>` : ''}
      <div class="row" style="margin-top:10px"><button class="btn sm" data-impx="close">Done</button><button class="btn ghost sm" data-impx="again">Import another file</button></div>`;
  } else if (I.step === 'map') {
    const prev = I.rows.slice(0, 5).map(r => impRow(I, r)), F = IMP_F.filter(([k]) => I.map[k] !== undefined && I.map[k] !== '');
    const opt = k => `<option value="">— not in sheet —</option>${I.headers.map((h, j) => `<option value="${j}" ${+I.map[k] === j && I.map[k] !== '' && I.map[k] !== undefined ? 'selected' : ''}>${impCol(j)}: ${esc(h || '(no heading)')}</option>`).join('')}`;
    body = `<div class="sub" style="margin-bottom:8px"><b>${esc(I.name)}</b> · ${I.rows.length} row${I.rows.length === 1 ? '' : 's'} found. Check which column goes where — the CRM has guessed from the headings.</div>
      <div class="grid g3">${tag}${owner}</div>
      <div class="grid g3" style="margin-top:10px">${IMP_F.map(([k, l]) => `<label class="f">${l}<select data-impmap="${k}">${opt(k)}</select></label>`).join('')}</div>
      <h3 style="margin-top:14px">Preview — first ${prev.length} rows</h3>
      ${F.length ? `<div class="tw"><table><tr>${F.map(([, l]) => `<th>${l}</th>`).join('')}</tr>${prev.map(o => `<tr>${F.map(([k]) => `<td>${esc(o[k] || '')}</td>`).join('')}</tr>`).join('')}</table></div>` : '<div class="alert warn"><b>No columns matched</b><span class="m">Pick at least the name or company, and the phone or email column above.</span></div>'}
      <div class="sub" style="margin-top:8px">Each row needs a name or company, and a phone or email. People already in contacts (same phone or email) are not added twice.</div>
      <div class="row" style="margin-top:10px"><button class="btn" data-impx="go" ${I.busy ? 'disabled' : ''}>Import ${I.rows.length} row${I.rows.length === 1 ? '' : 's'}</button><button class="btn ghost sm" data-impx="again">Choose another file</button><button class="btn link" data-impx="close">Cancel</button><span class="sub" id="imp-prog">${esc(I.prog || '')}</span></div>`;
  } else {
    body = `<p class="sub" style="margin-top:0">Upload an Excel (.xlsx) or CSV file. The first row should have the column names — e.g. Name, Company, Phone, Email, City. Only the first sheet is read.</p>
      <div class="grid g3">${tag}${owner}<label class="f">Excel / CSV file *<input type="file" id="imp-file" accept=".xlsx,.xlsm,.xls,.csv"></label></div><span class="sub" id="imp-prog">${esc(I.prog || '')}</span>
      <div class="row" style="margin-top:10px"><button class="btn link" data-impx="close">Cancel</button></div>`;
  }
  return `<div class="panel" id="imppanel"><h2>Import contacts from Excel</h2>${body}</div>`;
}
function impWire() {
  const P = $('#imppanel'); if (!P) return; const I = C.imp;
  P.querySelectorAll('[data-imp]').forEach(el => el.addEventListener('input', () => { I[el.dataset.imp] = el.value; }));
  P.querySelectorAll('[data-impmap]').forEach(el => el.addEventListener('change', () => { I.map[el.dataset.impmap] = el.value === '' ? '' : +el.value; refresh(); }));
  const fi = $('#imp-file'); if (fi) fi.onchange = async () => {
    const file = fi.files[0]; if (!file) return; $('#imp-prog').textContent = 'Reading the file…';
    try { const d = await impRead(file); if (!d.rows.length) throw new Error('No rows found under the headings.'); Object.assign(I, d, { step: 'map', map: impGuess(d.headers), prog: '' }); refresh(); }
    catch (e) { $('#imp-prog').textContent = ''; toast(e.message || 'Could not read this file', true); }
  };
  P.querySelectorAll('[data-impx]').forEach(b => b.onclick = async () => {
    const x = b.dataset.impx;
    if (x === 'close') { C.imp = null; return refresh(); }
    if (x === 'again') { C.imp = { step: 'file', tag: I.tag, user_id: I.user_id }; return refresh(); }
    if (x === 'go') {
      if (!(I.tag || '').trim()) return toast('Enter a tag — where this list came from', true);
      const has = k => I.map[k] !== undefined && I.map[k] !== '';
      if (!has('name') && !has('company')) return toast('Pick the Name or Company column', true);
      if (!has('phone') && !has('email')) return toast('Pick the Phone or Email column', true);
      I.busy = true; b.disabled = true; const all = I.rows.map(r => impRow(I, r)), R = { added: 0, merged: 0, skipped: [] };
      try {
        for (let i = 0; i < all.length; i += 300) {
          $('#imp-prog').textContent = `Saving ${Math.min(i + 300, all.length)} of ${all.length}…`;
          const d = await api('cards_import', { tag: I.tag.trim(), user_id: I.user_id || '', rows: all.slice(i, i + 300) });
          R.added += d.added; R.merged += d.merged; R.skipped.push(...d.skipped);
        }
        Object.assign(I, { step: 'done', res: R, busy: false, prog: '' }); C.dirf = { q: '', source: '', tag: I.tag.trim(), user_id: '' }; toast(`${R.added} contacts imported`); refresh();
      } catch (e) { I.busy = false; b.disabled = false; I.prog = ''; $('#imp-prog').textContent = `Stopped: ${e.message}. ${R.added} were saved before this.`; }
    }
  });
}

// ---------- contacts directory + business-card scanning ----------
const SRC_PILL = { 'Business card': 'p-received', 'Added by hand': 'p-off', 'Excel import': 'p-enquiry', Client: 'p-ok', 'Client contact': 'p-ok', 'Referral lead': 'p-quoted' };
const CARD_F = [['name', 'Name'], ['designation', 'Designation'], ['company', 'Company'], ['phone', 'Phone'], ['phone2', 'Other phones'], ['email', 'Email'], ['email2', 'Other emails'], ['website', 'Website'], ['city', 'City'], ['tag', 'Tag / where met'], ['address', 'Address'], ['note', 'Note']];
function cardForm(c, id) {
  return `<form class="inset" data-cform="${id || 0}" style="margin-top:6px"><div class="grid g3">${CARD_F.map(([k, l]) => `<label class="f ${k === 'address' || k === 'note' ? 'wide' : ''}">${l}${k === 'address' || k === 'note' ? `<textarea name="${k}" rows="2">${esc(c[k] || '')}</textarea>` : `<input name="${k}" value="${esc(c[k] || '')}" ${k === 'tag' ? 'list="ctags"' : ''} ${k === 'email' ? 'type="email"' : ''}>`}</label>`).join('')}
   ${isAdmin() ? `<label class="f">Belongs to<select name="user_id">${B.users.filter(u => +u.active).map(u => `<option value="${u.id}" ${+u.id === +(c.user_id || B.me.id) ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : ''}</div>
   <div class="row" style="margin-top:8px"><button class="btn sm">${id ? 'Save changes' : 'Add contact'}</button><button type="button" class="btn link" data-cclose="1">Cancel</button></div></form>`;
}
async function scaleForScan(file) {   // keep cards readable: only very large photos are scaled (to 3600 px)
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || !window.createImageBitmap) return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); const k = Math.min(1, 3600 / Math.max(bmp.width, bmp.height));
    if (k >= 1 && file.size < 8 * 1048576) { bmp.close && bmp.close(); return file; }
    const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * k); cv.height = Math.round(bmp.height * k); cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const b = await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.9)); return b ? new File([b], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' }) : file;
  } catch { return file; }
}
// ---- contacts: edit any contact, and open one to see its business with us ----
const dirCanEdit = r => isAdmin() || +r.user_id === +B.me.id;
function dirForm(r) {
  const x = (k, l, v, extra = '') => `<label class="f">${l}<input name="${k}" value="${esc(v || '')}" ${extra}></label>`;
  const cl = r.kind === 'client';
  return `<form id="dirform" class="inset"><b>Edit ${esc(r.name || r.company || 'contact')}</b> <span class="sub">· ${esc(r.source)}</span><div class="grid g3" style="margin-top:8px">
    ${x('name', r.kind === 'client' ? 'Contact person' : 'Name', r.name)}${r.kind !== 'referral' && r.kind !== 'expo' ? x('designation', 'Designation', r.designation) : ''}${r.kind !== 'ccontact' ? x('company', 'Company', r.company) : ''}
    ${x('phone', 'Phone', r.phone)}${r.kind !== 'referral' ? x('email', 'Email', r.email, 'type="email"') : ''}${cl ? x('city', 'City', r.city) : ''}
    ${cl ? `<label class="f wide">Address<textarea name="address" rows="2">${esc(r.address || '')}</textarea></label>` : ''}${r.kind === 'expo' ? `<label class="f wide">Notes<textarea name="note" rows="2">${esc(r.note || '')}</textarea></label>` : ''}</div>
    ${r.kind === 'ccontact' ? '<p class="sub">Company, city and address belong to the client — change them on the client page.</p>' : ''}
    <div class="row" style="margin-top:8px"><button class="btn sm">Save changes</button><button type="button" class="btn link" id="dirform-x">Cancel</button></div></form>`;
}
async function dirDetail(box) {
  const [kind, id] = box.dataset.ddet.split(':');
  try {
    const { contact: c, business: b } = await api('dir_detail', { kind, id });
    const row = (l, v) => v ? `<div class="l"><span>${l}</span><span>${v}</span></div>` : '';
    const phones = String(c.phone || '').split(/[,/]/).map(x => x.trim()).filter(Boolean);
    const addr = (b && b.address) || c.address || '';
    const mapQ = [addr, (b && b.city) || c.city].filter(Boolean).join(', ');
    box.innerHTML = `<div class="grid" style="gap:16px">
     <div><h3 style="margin:0 0 6px">${esc(c.name || '—')}${c.designation ? ` <span class="sub">· ${esc(c.designation)}</span>` : ''}</h3><div class="sub" style="margin-bottom:6px">${esc(c.company || '')}</div>
      ${row('Phone', phones.map(p => `<span class="num">${esc(p)}</span> ${waBtn(p, `Hello ${c.name ? c.name.split(' ')[0] : ''}, this is ${B.me.name} from Zest Exhibitions. `, 'WhatsApp')}`).join('<br>'))}
      ${row('Email', esc(c.email || ''))}${row('City', esc((b && b.city) || c.city || ''))}
      ${row('Address', addr ? `${esc(addr)}<br><a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapQ)}" target="_blank" rel="noopener">Open in Google Maps ↗</a>` : '<span class="sub">not captured</span>')}
      ${row('GSTIN', esc((b && b.gst_no) || c.gst_no || ''))}${row('Expo', esc(c.expo || ''))}${row('Notes', esc(c.note || ''))}${row('Follow-up', esc(c.follow || ''))}</div>
     <div>${b && b.locked ? `<h3 style="margin:0 0 6px">Business with us</h3><div class="sub">🔒 ${esc(b.company)} is a client handled by <b>${esc(b.owner)}</b>. Their orders and payments are visible only to them and admin.</div>` : b ? `<h3 style="margin:0 0 6px">Business with us</h3>
      <div class="sub" style="margin-bottom:8px">Client since ${fd(b.since)} · handled by ${esc(b.owner)}${b.can_open ? ` · <a href="#client-${b.client_id}">Open client page →</a>` : ''}</div>
      ${b.totals ? `<div class="kpis" style="margin-bottom:8px"><div class="kpi"><span>Orders</span><b>${b.orders.length}</b></div><div class="kpi"><span>Billed (won orders)</span><b>${inr(b.totals.total)}</b></div><div class="kpi"><span>Paid so far</span><b>${inr(b.totals.received)}</b>${b.last_payment ? `<small>last ${fd(b.last_payment)}</small>` : ''}</div><div class="kpi ${b.totals.balance > 0 ? 'hl' : ''}"><span>Payment due</span><b>${inr(b.totals.balance)}</b></div></div>` : ''}
      ${b.orders.length ? `<div class="tw"><table><tr><th>Expo / project</th><th>Date</th><th>Status</th>${b.totals ? '<th class="r">Bill</th><th class="r">Paid</th><th class="r">Due</th>' : ''}</tr>${b.orders.map(o => `<tr><td>${b.can_open && o.id ? `<a href="#project-${o.id}">${esc(o.expo)}</a>` : esc(o.expo)}<div class="sub">${esc(o.location || '')}</div></td><td class="num">${fd(o.start_date)}</td><td>${pill(o.status)}</td>${b.totals ? `<td class="r num">${o.won ? inr(o.total) : '—'}</td><td class="r num">${o.received ? inr(o.received) : '—'}</td><td class="r num">${o.balance > 0 ? `<b>${inr(o.balance)}</b>` : '—'}</td>` : ''}</tr>`).join('')}</table></div>` : '<div class="sub">No orders yet.</div>'}`
      : `<h3 style="margin:0 0 6px">Business with us</h3><div class="sub">Not a client yet — no orders or payments.</div>${B.records ? `<button class="btn ghost sm" style="margin-top:8px" data-d2c>Make client →</button>` : ''}`}</div></div>`;
    const mk = box.querySelector('[data-d2c]'); if (mk) mk.onclick = () => { newClient = { company: c.company || '', email: c.email || '', phone: phones[0] || '', person: c.name || '', designation: c.designation || '', city: c.city || '', location: c.address || '', gst_no: '', notes: c.note || '', owner_id: '', contacts: [], cards: [], briefs: [], gstcert: [], expo: { expo: c.expo || '', location: '', start_date: '', area_sqm: '', space_type: '', sides_open: '', stall_no: '' } }; location.hash = '#newclient'; };
  } catch (e) { box.innerHTML = `<span class="sub">${esc(e.message)}</span>`; }
}

// ---- customers near me ----
// ---------- automatic WhatsApp alerts (admin) ----------
routes.alerts = async () => {
  const d = await api('att_alerts'); const c = d.cfg, w = d.wa;
  const who = (k, x) => `<div class="f" style="margin-top:6px"><span>Send to</span>
      <label style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="checkbox" name="${k}_group" ${+x.group ? 'checked' : ''}> The main WhatsApp group ${w.group ? '' : '<span class="sub">(add the group ID above)</span>'}</label>
      <div class="alppl">${d.team.map(u => `<label class="${u.ok ? '' : 'sub'}" title="${u.ok ? esc(u.phone) : 'No mobile number — add it in Team → Edit'}"><input type="checkbox" name="${k}_users" value="${u.id}" ${x.users.includes(u.id) ? 'checked' : ''} ${u.ok ? '' : 'disabled'}> ${esc(u.name)} <span class="sub">${esc(u.department)}</span></label>`).join('')}</div>
      <label class="f" style="margin-top:6px">Other numbers or group IDs <span class="sub" style="font-weight:400">(optional, comma separated)</span><input name="${k}_extra" value="${esc(x.extra)}" placeholder="e.g. 98450 12345, 1203630...@g.us"></label></div>`;
  const tryRow = k => `<div class="row" style="margin-top:10px"><button type="button" class="btn ghost sm" data-altry="${k}">👁 See today's message</button><button type="button" class="btn ghost sm" data-alsend="${k}">Send it now</button></div><pre class="alpre" id="alpre_${k}" hidden></pre>`;
  const sentToday = k => ((d.sent && d.sent.date === d.today ? d.sent.k : null) || []).filter(x => x.startsWith(k + '@')).map(x => x.split('@')[1]);
  const sw = (k, x, title, sub) => `<div class="ph"><h3><label style="display:flex;gap:10px;align-items:center"><input type="checkbox" name="${k}_on" ${+x.on ? 'checked' : ''}> ${title}</label></h3>${sentToday(k).length ? `<span class="sub">sent today at ${sentToday(k).join(', ')}</span>` : ''}</div><p class="sub" style="margin-top:0">${sub}</p>`;
  view().innerHTML = `<div class="head"><div><h1>Auto WhatsApp alerts</h1><p>Messages the CRM posts by itself at set times — to the team group, to you, or to each person.</p></div></div>
  <form id="alf">
  <div class="panel"><h2>① WhatsApp sending number</h2>
    <p class="sub">The CRM sends from a spare company WhatsApp number linked to a gateway (Whapi.Cloud). Steps are at the bottom of this page.</p>
    <div class="grid g3"><label class="f">Gateway token<input name="wa_token" placeholder="${w.token ? 'saved ' + esc(w.token) + ' — leave blank to keep' : 'paste the token from Whapi'}" autocomplete="off"></label>
      <label class="f">Main group ID<input name="wa_group" value="${esc(w.group)}" placeholder="e.g. 120363012345678901@g.us"></label>
      <label class="f">Gateway address<input name="wa_url" value="${esc(w.url)}"></label></div>
    <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" name="wa_on" ${+w.on ? 'checked' : ''}> <b>Alerts switched on</b> <span class="sub">(untick to pause every alert)</span></label>
    <div class="row" style="margin-top:8px"><button type="button" class="btn ghost sm" data-atttest="wa">Send a test to the main group</button></div></div>

  <div class="panel">${sw('att', c.att, '🕙 Attendance', 'Who has checked in, who is late (with time), who has not come in, who is on leave or working from home.')}
    <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="att_auto" ${+c.att.auto ? 'checked' : ''}> Alert as soon as someone is late — at shift start + ${d.buffer} min (${esc(d.shift)} shift), and again when they finally check in</label>
    <label class="f" style="margin-top:8px;max-width:420px">Full attendance list at <span class="sub" style="font-weight:400">(one or more times)</span><input name="att_times" value="${esc(c.att.times)}" placeholder="e.g. 10:30, 12:00"></label>
    ${who('att', c.att)}${tryRow('att')}</div>

  <div class="panel">${sw('rep', c.rep, '📝 Daily reports not sent', 'Names of everyone who has not submitted today\'s daily report. People on leave, holidays and week-offs are left out.')}
    <label class="f" style="max-width:200px">Send at<input type="time" name="rep_time" value="${esc(c.rep.time)}"></label>
    <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" name="rep_dm" ${+c.rep.dm ? 'checked' : ''}> Also remind each person who hasn't sent it, on their own WhatsApp</label>
    ${who('rep', c.rep)}${tryRow('rep')}</div>

  <div class="panel">${sw('sales', c.sales, '📊 Daily sales summary', 'For each salesperson: new orders won today (value), payments collected, quotes sent and new enquiries. Comes from what is entered in the CRM that day.')}
    <label class="f" style="max-width:200px">Send at<input type="time" name="sales_time" value="${esc(c.sales.time)}"></label>
    <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" name="sales_month" ${+c.sales.month ? 'checked' : ''}> Add the month-so-far total (orders and collection)</label>
    <label style="display:flex;gap:8px;align-items:center;margin-top:4px"><input type="checkbox" name="sales_dm" ${+c.sales.dm ? 'checked' : ''}> Also send each salesperson their own day, on their WhatsApp</label>
    ${who('sales', c.sales)}${tryRow('sales')}</div>

  <div class="panel">${sw('hol', c.hol, '🎉 Holiday tomorrow', 'The evening before a declared holiday (Holidays & lists), tells the team the date, reason, and the day the office reopens.')}
    <label class="f" style="max-width:200px">Send at <span class="sub" style="font-weight:400">(the evening before)</span><input type="time" name="hol_time" value="${esc(c.hol.time)}"></label>
    <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input type="checkbox" name="hol_dm" ${+c.hol.dm ? 'checked' : ''}> Send to every staff member on their own WhatsApp (everyone with a mobile number in Team)</label>
    <label style="display:flex;gap:8px;align-items:center;margin-top:4px"><input type="checkbox" name="hol_announce" ${+c.hol.announce ? 'checked' : ''}> Also message everyone as soon as a new holiday is added</label>
    ${who('hol', c.hol)}<div class="row" style="margin-top:10px"><button type="button" class="btn ghost sm" data-altry="hol">👁 See message for the next holiday</button><button type="button" class="btn ghost sm" data-alsend="hol">Send it now</button></div><pre class="alpre" id="alpre_hol" hidden></pre></div>

  <div class="panel row" style="justify-content:space-between;position:sticky;bottom:0;z-index:3"><span class="sub">${d.cron ? '⏱ Timer running (last run ' + esc(d.cron.slice(11)) + ')' : '⚠ Timer not set up yet — alerts only go out while someone has the CRM open. See step 4 below.'}</span><button class="btn">Save alerts</button></div>
  </form>

  <div class="panel"><h2>How to set this up (one time, ~15 minutes)</h2><ol class="alsteps">
    <li><b>Get a spare WhatsApp number</b> for the company (a new SIM is fine). Install WhatsApp (or WhatsApp Business) on a spare phone with it. Add this number to your team WhatsApp group.</li>
    <li><b>Connect it to Whapi.Cloud</b>: sign up at whapi.cloud → Create channel → scan the QR code with that phone (WhatsApp → Linked devices). Copy the <b>API token</b> and paste it in ① above.</li>
    <li><b>Find the group ID</b>: in Whapi, open the channel → <i>Groups</i> → <i>Get groups</i> → copy the ID of your team group (ends in <code>@g.us</code>) and paste it in ①. Tick “Alerts switched on”, Save, then press “Send a test”.</li>
    <li><b>Turn on the timer</b> so alerts go out on time even when nobody has the CRM open: Hostinger → Websites → Manage → <i>Advanced → Cron Jobs</i> → Custom → command <code>php ~/domains/zestexhibitions.com/public_html/crm/tools/att-cron.php</code> → every 5 minutes (<code>*/5 * * * *</code>) → Save. If Hostinger shows a different folder path for your site, use that path ending in <code>/crm/tools/att-cron.php</code>.</li>
    <li><b>Mobile numbers</b>: personal alerts need each person's mobile in Team → Edit. Names greyed out above have no number yet.</li></ol>
    <p class="sub">Whapi has a free trial; after that a paid plan is needed (check their site for today's price). Keep the token private, like a password. Use a spare number, not your personal one: WhatsApp can block numbers that send a lot of automated messages.</p></div>
  ${d.log.length ? `<div class="panel"><h3>Last messages sent</h3><div class="tw"><table><tr><th>When</th><th>To</th><th>Result</th><th>Message</th></tr>${d.log.map(l => `<tr><td class="num">${esc(l.at)}</td><td class="num">${esc(l.to)}</td><td>${l.ok ? '<span class="pill p-ok">Sent</span>' : '<span class="pill p-bad">Failed ' + esc(l.code || '') + '</span>'}</td><td class="sub">${esc(l.text)}</td></tr>`).join('')}</table></div></div>` : ''}`;
  const f = $('#alf');
  const collect = () => { const o = {}; ['att', 'rep', 'sales', 'hol'].forEach(k => { const v = n => f.elements[k + '_' + n]; o[k] = { on: v('on')?.checked ? 1 : 0, group: v('group')?.checked ? 1 : 0, users: [...f.querySelectorAll(`[name="${k}_users"]:checked`)].map(x => +x.value), extra: v('extra')?.value || '' };
    if (k === 'att') { o[k].auto = v('auto').checked ? 1 : 0; o[k].times = v('times').value; } else { o[k].time = v('time').value; o[k].dm = v('dm').checked ? 1 : 0; } if (k === 'sales') o[k].month = v('month').checked ? 1 : 0; if (k === 'hol') o[k].announce = v('announce').checked ? 1 : 0; });
    return { alerts: o, wa: { on: f.wa_on.checked ? 1 : 0, token: f.wa_token.value, group: f.wa_group.value, url: f.wa_url.value } }; };
  const save = () => api('att_alerts_save', collect());
  f.onsubmit = async e => { e.preventDefault(); await act(save, 'Alerts saved'); refresh(); };
  view().querySelectorAll('[data-atttest]').forEach(b => b.onclick = async () => { await save().catch(() => null); const r = await act(() => api('att_test', { what: 'wa' })).catch(() => null); if (r) toast(r.ok ? 'Sent — check the WhatsApp group' : 'Could not send. Check the token and group ID, and that alerts are switched on.', !r.ok); });
  view().querySelectorAll('[data-altry]').forEach(b => b.onclick = async () => { await save().catch(() => null); const r = await act(() => api('att_alerts_try', { kind: b.dataset.altry })).catch(() => null); if (!r) return; const p = $('#alpre_' + b.dataset.altry); p.hidden = false; p.textContent = r.text + '\n\n→ goes to: ' + (r.to.length ? r.to.join(', ') : 'nobody chosen yet'); });
  view().querySelectorAll('[data-alsend]').forEach(b => b.onclick = async () => { await save().catch(() => null); const r = await act(() => api('att_alerts_try', { kind: b.dataset.alsend, send: 1 })).catch(() => null); if (r) toast(r.sent ? `Sent to ${r.sent} of ${r.of}` : 'Could not send — check the gateway token, and that alerts are switched on.', !r.sent); });
};

routes.nearme = async () => {
  const N = C.near || (C.near = { km: 25 });
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#contacts">← Contacts</a></div><h1>Customers near me</h1><p>Clients closest to where you are now — handy when you are out on the road. Uses the address and city saved on each client.</p></div></div>
   <div class="panel"><div class="row" style="flex-wrap:wrap;gap:10px;align-items:flex-end"><button class="btn" id="nm-loc">📍 Use my current location</button><span class="sub">or</span>
    <label class="f" style="min-width:240px">Type a place / area / pincode<input id="nm-place" placeholder="e.g. Okhla Phase 2 or 110020" value="${esc(N.place || '')}"></label><button class="btn ghost sm" id="nm-go">Find</button>
    <label class="f">Within<select id="nm-km">${[5, 10, 25, 50, 100, 250, 3000].map(k => `<option value="${k}" ${+N.km === k ? 'selected' : ''}>${k === 3000 ? 'Any distance' : k + ' km'}</option>`).join('')}</select></label></div>
    <div class="sub" id="nm-geo" style="margin-top:8px"></div></div>
   <div id="nm-out"></div>`;
  const out = $('#nm-out'), gs = $('#nm-geo');
  const show = async () => {
    if (!N.lat) { out.innerHTML = `<div class="panel">${blank('Tap “Use my current location” (allow location when the phone asks), or type a place.')}</div>`; return; }
    out.innerHTML = '<div class="panel"><span class="sub">Finding clients near you…</span></div>';
    const d = await api('near_me', { lat: N.lat, lng: N.lng, km: N.km });
    const PREC = { address: 'exact address', pincode: 'by pincode', city: 'city centre only' };
    out.innerHTML = `<div class="panel"><div class="ph"><h2>${d.rows.length} client${d.rows.length === 1 ? '' : 's'} within ${+N.km === 3000 ? 'any distance' : N.km + ' km'} of ${esc(N.label || 'you')}</h2></div>
     ${d.rows.length ? `<div class="tw"><table><tr><th class="r">Distance</th><th>Client</th><th>Contact</th><th>Address</th><th>Orders</th><th class="r">Due</th><th></th></tr>${d.rows.map(r => `<tr><td class="r num"><b>${r.km < 1 ? Math.round(r.km * 1000) + ' m' : r.km + ' km'}</b><div class="sub">${PREC[r.geo_prec] || ''}</div></td>
      <td><a href="#client-${r.id}"><b>${esc(r.company)}</b></a><div class="sub">handled by ${esc(r.owner)}</div></td><td>${esc(r.person || '')}${r.phone ? `<div class="num">${esc(r.phone)} ${waBtn(r.phone, `Hello ${r.person ? r.person.split(' ')[0] : ''}, this is ${B.me.name} from Zest Exhibitions. I am nearby today — could I drop in for a quick meeting? `, 'WhatsApp')}</div>` : ''}</td>
      <td class="sub" style="max-width:260px">${esc(r.location || '')}${r.city ? `<div>${esc(r.city)}</div>` : ''}</td><td>${r.orders}${r.last ? `<div class="sub">last: ${esc(r.last.expo)}</div>` : ''}</td><td class="r num">${r.due > 0 ? `<b>${inr(r.due)}</b>` : '—'}</td>
      <td class="r"><a class="btn ghost sm" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&origin=${N.lat},${N.lng}&destination=${r.lat},${r.lng}">Directions ↗</a></td></tr>`).join('')}</table></div>` : blank('No mapped clients in this range. Try a bigger distance.')}
     <p class="sub">${d.mapped} client${d.mapped === 1 ? '' : 's'} on the map${d.unmapped ? ` · ${d.unmapped} still being located` : ''}${d.notfound ? ` · ${d.notfound} address${d.notfound === 1 ? '' : 'es'} not found on the map (check the city / pincode on those clients)` : ''}${d.noaddr ? ` · ${d.noaddr} with no address or city saved` : ''}.</p></div>`;
  };
  const locate = async () => {   // put a few more client addresses on the map each round while this page is open
    for (let k = 0; k < 60 && location.hash === '#nearme'; k++) {
      let r; try { r = await api('geo_batch'); } catch (e) { gs.textContent = 'Could not reach the map service just now: ' + e.message; return; }
      if (!r.left) { gs.textContent = `${r.mapped} client addresses are on the map.`; if (k) show(); return; }
      gs.textContent = `Placing client addresses on the map… ${r.mapped} done, ${r.left} to go (first time only — keep this page open).`;
      if (k % 3 === 2 && N.lat) show();
    }
  };
  $('#nm-loc').onclick = () => {
    if (!navigator.geolocation) return toast('This browser cannot share your location. Type a place instead.', true);
    toast('Getting your location…');
    navigator.geolocation.getCurrentPosition(p => { Object.assign(N, { lat: p.coords.latitude, lng: p.coords.longitude, label: 'your current location', place: '' }); show(); },
      err => toast(err.code === 1 ? 'Location is blocked — allow it for this site in the browser settings, or type a place.' : 'Could not get your location. Type a place instead.', true), { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  };
  const findPlace = async () => { const q = $('#nm-place').value.trim(); if (!q) return; const r = await act(() => api('geo_place', { q })).catch(() => null); if (r) { Object.assign(N, { lat: r.lat, lng: r.lng, label: q, place: q }); show(); } };
  $('#nm-go').onclick = findPlace; $('#nm-place').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); findPlace(); } };
  $('#nm-km').onchange = e => { N.km = +e.target.value; show(); };
  show(); locate();
};
routes.contacts = async () => {
  const f = C.dirf || (C.dirf = { q: '', source: '', tag: '', user_id: '', expo: '', city: '', from: '', to: '', sort: 'new', page: 1 });
  const [d, sc] = await Promise.all([api('dir_list', f), api('card_scans')]); C.dir = d.rows; C.scanAi = sc.ai;
  const qs = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && k !== 'page')).toString();
  const res = C.scanRes || [];
  view().innerHTML = `<div class="head"><div><h1>Contacts</h1><p>${isAdmin() ? 'Every contact in the company in one place — business cards, clients, expo data from research & telecalling, and referral leads. The tag shows where each came from and who added it.' : 'Contacts you have brought in — business cards, your clients and referral leads.'}</p></div>
   <div class="row"><a class="btn" href="#nearme">📍 Customers near me</a><button class="btn ghost" id="scan-open">📷 Scan business cards</button><button class="btn ghost" id="cadd-open">+ Add contact</button><button class="btn ghost" id="cimp-open">⬆ Import from Excel</button><a class="btn ghost" href="contacts_export.php?${qs}">⬇ Export to Excel</a></div></div>
  <datalist id="ctags">${[...new Set([...d.tags, ...d.expos])].map(t => `<option value="${esc(t)}">`).join('')}</datalist>
  <form class="panel" id="scanf" ${C.scanOpen ? '' : 'hidden'}><h2>Scan business cards</h2>
   <p class="sub" style="margin-top:0">Lay the cards flat in rows, not overlapping, in good light, and take one photo (up to ~30 cards). Several photos can be added at once. Each card is saved as your contact.</p>
   ${sc.ai ? '' : `<div class="alert warn"><b>Automatic card reading is not switched on yet</b><span class="m">${isAdmin() ? 'Add the key under <a href="#settings">Holidays & lists → Business card reading</a>.' : 'Ask admin to switch it on.'} You can still upload the photo and type the cards in.</span></div>`}
   <div class="grid g3"><label class="f">Tag — where were these cards collected? *<input name="tag" list="ctags" required value="${esc(C.scanTag || '')}" placeholder="e.g. IMTEX 2026, Bengaluru"></label>
    <label class="f wide">Photos *<input type="file" name="photos" accept="image/*" multiple required></label></div>
   <div class="row" style="margin-top:10px"><button class="btn">Read cards</button><span class="sub" id="scan-prog"></span></div></form>
  ${res.length ? `<div class="panel" id="scanres"><div class="ph"><h2>Just scanned</h2><button class="btn link" id="scanres-clear">Done</button></div>${res.map(r => `<div class="inset" style="margin-top:8px">
    <div class="row" style="justify-content:space-between"><b>${esc(r.name)}</b><span class="sub">${r.manual ? 'photo saved — type the cards in below' : r.error ? '' : `${r.cards.length} card${r.cards.length === 1 ? '' : 's'} read · ${r.added} new · ${r.cards.length - r.added} already in contacts`}</span></div>
    ${r.error ? `<div class="alert bad" style="margin-top:6px"><b>Could not read this photo</b><span class="m">${esc(r.error)} The photo is saved; you can type the cards in.</span></div>` : ''}
    ${r.file_id ? `<a href="file.php?id=${r.file_id}" target="_blank" rel="noopener"><img src="file.php?id=${r.file_id}" alt="Scanned cards" style="max-height:140px;border-radius:8px;margin-top:6px"></a>` : ''}
    ${r.cards.length ? `<div class="tw" style="margin-top:6px"><table><tr><th>Name</th><th>Company</th><th>Phone</th><th>Email</th><th></th></tr>${r.cards.map(c => `<tr><td><b>${esc(c.name)}</b><div class="sub">${esc(c.designation || '')}</div></td><td>${esc(c.company)}</td><td class="num">${esc(c.phone)}${c.phone2 ? `<div class="sub">${esc(c.phone2)}</div>` : ''}</td><td>${esc(c.email)}</td>
      <td>${c.dup ? '<span class="pill p-off">already in contacts — updated</span>' : c.known ? `<span class="pill p-quoted">${esc(c.known)}</span>` : '<span class="pill p-ok">new</span>'} <button class="btn link" data-cedit="${c.id}">Edit</button></td></tr>`).join('')}</table></div>` : ''}
    ${r.manual || r.error || !r.cards.length ? `<button class="btn ghost sm" data-cnew="${esc(C.scanTag || '')}" style="margin-top:6px">+ Type a card in</button>` : ''}</div>`).join('')}</div>` : ''}
  ${C.imp ? impPanel(C.imp) : ''}
  <div id="cadd">${C.cnew !== undefined && C.cnew !== null ? `<div class="panel"><h2>Add contact</h2>${cardForm({ tag: C.cnew }, 0)}</div>` : ''}</div>
  <form class="panel" id="dirf"><div class="grid g3" style="align-items:end">
   <label class="f">Search name, company, phone, email<input name="q" value="${esc(f.q)}" placeholder="Type and press Enter"></label>
   <label class="f">Expo / event<select name="expo"><option value="">All expos</option>${[...new Set([...d.expos, ...d.tags])].filter(Boolean).map(t => `<option ${f.expo === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
   <label class="f">City<select name="city"><option value="">All cities</option>${d.cities.map(c => `<option ${f.city === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label>
   <label class="f">Source<select name="source"><option value="">All</option>${[['card', 'Business cards, Excel & added by hand'], ['client', 'Clients'], ['expo', 'Expo data (research / telecalling)'], ['referral', 'Referral leads']].map(([k, l]) => `<option value="${k}" ${f.source === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
   ${isAdmin() ? `<label class="f">Entered by<select name="user_id"><option value="">Everyone</option>${B.users.map(u => `<option value="${u.id}" ${+f.user_id === +u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>` : ''}
   <label class="f">Tag (cards)<select name="tag"><option value="">Any</option>${d.tags.map(t => `<option ${f.tag === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
   <label class="f">Added from<input type="date" name="from" value="${esc(f.from || '')}"></label><label class="f">to<input type="date" name="to" value="${esc(f.to || '')}"></label>
   <label class="f">Sort by<select name="sort">${[['new', 'Newest first'], ['old', 'Oldest first'], ['name', 'Name A–Z'], ['company', 'Company A–Z'], ['city', 'City A–Z']].map(([k, l]) => `<option value="${k}" ${f.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
   <div class="row" style="margin-top:10px"><button class="btn sm">Apply</button><button type="button" class="btn link" id="dirf-clear">Clear filters</button></div></form>
  <div class="panel"><div class="ph"><h2>${d.total} contact${d.total === 1 ? '' : 's'}</h2><div class="row">${Object.entries(d.counts).map(([k, n]) => `<span class="pill ${SRC_PILL[k] || 'p-enquiry'}">${esc(k)} · ${n}</span>`).join('')}</div></div>
   ${d.rows.length ? `<div class="sub" style="margin-bottom:6px">Click a contact to see the address, past orders with us and payments.</div><div class="tw"><table><tr><th>Name</th><th>Company</th><th>Phone</th><th>Email</th><th>City</th><th>Where from</th><th>Added by</th><th></th></tr>
    ${d.rows.map(r => `<tr class="click" data-dk="${r.kind}:${r.id}"><td><b>${esc(r.name || '—')}</b>${r.designation ? `<div class="sub">${esc(r.designation)}</div>` : ''}</td><td>${esc(r.company || '')}</td>
     <td class="num">${String(r.phone || '').split(',').filter(x => x.trim()).map(x => `<div><a href="tel:${esc(x.replace(/[^\d+]/g, ''))}">${esc(x.trim())}</a></div>`).join('')}</td><td>${String(r.email || '').split(',').filter(x => x.trim()).map(x => `<div><a href="mailto:${esc(x.trim())}">${esc(x.trim())}</a></div>`).join('')}</td><td>${esc(r.city || '')}</td>
     <td><span class="pill ${SRC_PILL[r.source] || 'p-enquiry'}">${esc(r.source)}</span>${r.tag && !['Client'].includes(r.tag) ? `<div class="sub">${esc(r.tag)}</div>` : ''}</td><td>${esc(r.by)}<div class="sub">${fd(r.at)}</div></td>
     <td class="r" style="white-space:nowrap">${r.kind === 'card' ? (isAdmin() || +r.user_id === +B.me.id ? `<button class="btn link" data-cedit="${r.id}">Edit</button><button class="btn link" data-cdel="${r.id}">Delete</button>` : '') : dirCanEdit(r) ? `<button class="btn link" data-dedit="${r.kind}:${r.id}">Edit</button>` : ''}${r.link ? `<a class="btn link" href="${r.link}">Open</a>` : ''}</td></tr>
     ${r.kind === 'card' && +C.cedit === +r.id ? `<tr><td colspan="8">${cardForm(r.raw || r, r.id)}</td></tr>` : ''}
     ${C.dedit === r.kind + ':' + r.id ? `<tr><td colspan="8">${dirForm(r)}</td></tr>` : ''}
     ${C.dopen === r.kind + ':' + r.id ? `<tr class="dd"><td colspan="8"><div data-ddet="${r.kind}:${r.id}" class="inset"><span class="sub">Loading…</span></div></td></tr>` : ''}`).join('')}</table></div>
    ${d.pages > 1 ? `<div class="row" style="margin-top:10px;align-items:center;flex-wrap:wrap"><button class="btn ghost sm" data-dpg="${d.page - 1}" ${d.page <= 1 ? 'disabled' : ''}>← Previous</button><span class="sub">Page <b>${d.page}</b> of ${d.pages} · ${((d.page - 1) * d.per) + 1}–${Math.min(d.page * d.per, d.total)} of ${d.total}</span><button class="btn ghost sm" data-dpg="${d.page + 1}" ${d.page >= d.pages ? 'disabled' : ''}>Next →</button>
     <label class="row" style="gap:6px;margin-left:auto">Go to page <input type="number" min="1" max="${d.pages}" value="${d.page}" id="dpg-go" style="width:80px"></label></div>` : ''}`
    : blank('No contacts here yet. Scan the business cards from your next expo.')}</div>`;
  $('#dirf').onsubmit = e => { e.preventDefault(); C.dirf = { ...Object.fromEntries(new FormData(e.target)), page: 1 }; C.dopen = null; refresh(); };
  $('#dirf').querySelectorAll('select').forEach(el => el.onchange = () => $('#dirf').requestSubmit());
  $('#dirf-clear').onclick = () => { C.dirf = null; C.dopen = null; refresh(); };
  view().querySelectorAll('[data-dpg]').forEach(b => b.onclick = () => { f.page = +b.dataset.dpg; C.dopen = null; refresh().then(() => $('#dirf').scrollIntoView({ block: 'start' })); });
  if ($('#dpg-go')) $('#dpg-go').onchange = e => { f.page = Math.max(1, Math.min(d.pages, +e.target.value || 1)); refresh(); };
  view().querySelectorAll('[data-dk]').forEach(tr => tr.onclick = e => { if (e.target.closest('a,button,input,select,textarea,label')) return; C.dopen = C.dopen === tr.dataset.dk ? null : tr.dataset.dk; C.dedit = null; refresh(); });
  view().querySelectorAll('[data-dedit]').forEach(b => b.onclick = () => { C.dedit = C.dedit === b.dataset.dedit ? null : b.dataset.dedit; C.dopen = null; refresh(); });
  if ($('#dirform')) { $('#dirform').onsubmit = async e => { e.preventDefault(); const [kind, id] = C.dedit.split(':'); const ok = await act(() => api('dir_save', { kind, id, ...Object.fromEntries(new FormData(e.target)) }), 'Contact updated').catch(() => null); if (ok) { C.dedit = null; refresh(); } };
    $('#dirform-x').onclick = () => { C.dedit = null; refresh(); }; }
  const dd = view().querySelector('[data-ddet]'); if (dd) dirDetail(dd);
  $('#scan-open').onclick = () => { C.scanOpen = true; $('#scanf').hidden = false; $('#scanf [name=tag]').focus(); };
  $('#cadd-open').onclick = () => { C.cnew = f.tag || ''; refresh(); };
  $('#cimp-open').onclick = () => { C.imp = C.imp || { step: 'file' }; refresh(); };
  impWire();
  const clr = $('#scanres-clear'); if (clr) clr.onclick = () => { C.scanRes = []; refresh(); };
  $('#scanf').onsubmit = async e => {
    e.preventDefault(); const fm = e.target, tag = fm.tag.value.trim(), files = [...fm.photos.files]; if (!tag || !files.length) return;
    C.scanTag = tag; const btn = fm.querySelector('button'); btn.disabled = true; const out = [];
    for (let i = 0; i < files.length; i++) {
      $('#scan-prog').textContent = `Reading photo ${i + 1} of ${files.length}… (about 20–60 seconds each)`;
      try {
        const file = await scaleForScan(files[i]); const fd2 = new FormData(); fd2.append('tag', tag); fd2.append('file', file);
        const r = await fetch('api.php?a=card_scan', { method: 'POST', headers: { 'X-CSRF': CSRF }, body: fd2, credentials: 'same-origin' }); const j = await r.json().catch(() => ({ error: 'The server did not answer. Try again with a smaller photo.' }));
        if (!r.ok && !j.scan_id) throw new Error(j.error || 'Upload failed');
        out.push({ name: files[i].name, ...j });
      } catch (err) { out.push({ name: files[i].name, cards: [], error: err.message }); }
    }
    btn.disabled = false; C.scanRes = [...out, ...(C.scanRes || [])]; C.scanOpen = false;
    const n = out.reduce((s, r) => s + (r.added || 0), 0); toast(out.some(r => r.manual) ? 'Photos saved — type the cards in' : `${n} new contact${n === 1 ? '' : 's'} added`);
    refresh();
  };
};

routes.saleslog = async () => {
  const f = C.slog || (C.slog = { status: 'pending', kind: '', user_id: '', q: '', from: '', to: '' });
  const d = await api('sales_log', f);
  B.pending_approvals = d.counts.pending; renderNav('saleslog');
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const tabs = [['pending', 'Waiting approval', d.counts.pending], ['approved', 'Approved · to send', d.counts.approved], ['rejected', 'Rejected', d.counts.rejected], ['sent', 'Sent to customer', d.counts.sent], ['all', 'All', '']];
  const sales = d.people;
  const ftag = { 'Sent for approval': 'p-pending', 'Approved': 'p-ok', 'Rejected': 'p-bad', 'Sent to customer': 'p-received', 'Client added': 'p-enquiry', 'Enquiry opened': 'p-off' };
  view().innerHTML = `
  <div class="head"><div><h1>Sales log</h1><p>Designs and quotes sent by sales for approval, every version with dates, and what each sales person is doing.</p></div><a class="btn" href="export_sales.php${qs ? '?' + qs : ''}">⬇ Export to Excel</a></div>
  <div class="tabs" style="background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0 8px">${tabs.map(([k, l, n]) => `<a href="#saleslog" data-slt="${k}" class="${f.status === k ? 'on' : ''}">${l}${n ? ` <span class="badge" style="${k === 'pending' ? '' : 'background:var(--navy-soft);color:var(--navy)'}">${n}</span>` : ''}</a>`).join('')}</div>
  <form class="panel row" id="slogf" style="align-items:flex-end">
   <label class="f" style="flex:1;min-width:180px">Search client / expo<input name="q" value="${esc(f.q)}"></label>
   <label class="f">Type<select name="kind"><option value="">Design & quote</option><option value="design" ${f.kind === 'design' ? 'selected' : ''}>Design</option><option value="quote" ${f.kind === 'quote' ? 'selected' : ''}>Quote</option></select></label>
   <label class="f">Sales person<select name="user_id"><option value="">Everyone</option>${sales.map(u => `<option value="${u.id}" ${+f.user_id === +u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>
   <label class="f">Requested from<input type="date" name="from" value="${f.from}"></label><label class="f">to<input type="date" name="to" value="${f.to}"></label><input type="hidden" name="status" value="${f.status}">
   <button class="btn ghost">Apply</button></form>
  <div class="log">${d.rows.length ? d.rows.map(a => `<details ${f.status === 'pending' ? 'open' : ''}><summary><b>${esc(a.company)}</b><span class="sub">${esc(a.expo)}</span><span class="pill ${a.kind === 'quote' ? 'p-enquiry' : 'p-off'}">${a.kind} V${a.version}</span>${a.amount ? `<span class="num">${inr(a.amount)}</span>` : ''}
      <span style="margin-left:auto" class="row"><span class="sub">${esc(a.requested_by_name)} · ${fd(a.requested_at)} ${String(a.requested_at).slice(11, 16)}</span>${stagePill(a)}</span></summary>
     <div class="in"><div class="row" style="margin-bottom:8px"><a class="btn ghost sm" href="#project-${a.project_id}-${a.kind === 'quote' ? 'order' : 'design'}">Open order</a><span class="sub">All ${a.kind} versions for this order:</span></div>${apprTable(a.versions, a.kind === 'quote')}</div></details>`).join('')
    : blank(f.status === 'pending' ? 'Nothing waiting for approval.' : 'Nothing in this view.')}</div>
  ${sales.length ? `<div class="panel"><h2>Sales team</h2><div class="tw"><table><tr><th>Sales person</th><th class="r">Clients</th><th class="r">Added this month</th><th class="r">Orders</th><th class="r">Won</th><th class="r">Business</th><th class="r">Designs sent</th><th class="r">Quotes sent</th><th class="r">Waiting</th><th class="r">To send</th><th class="r">Rejected</th></tr>
   ${sales.map(u => `<tr><td><b>${esc(u.name)}</b><div class="sub">${esc(u.dept)}</div></td><td class="r num">${u.clients}</td><td class="r num">${u.clients_month}</td><td class="r num">${u.orders}</td><td class="r num">${u.won}</td><td class="r num">${inr(u.business)}</td><td class="r num">${u.designs}</td><td class="r num">${u.quotes}</td><td class="r num">${u.pending || ''}</td><td class="r num">${u.to_send || ''}</td><td class="r num">${u.rejected || ''}</td></tr>`).join('')}</table></div></div>` : ''}
  <div class="panel"><h2>Recent sales activity</h2>${d.feed.length ? `<div class="tw"><table>${d.feed.map(x => `<tr><td class="num" style="white-space:nowrap">${fd(x.at)} <span class="sub">${String(x.at).slice(11, 16)}</span></td><td><span class="pill ${ftag[x.type] || 'p-off'}">${esc(x.type)}</span></td><td><b>${esc(x.who || '—')}</b></td><td>${esc(x.text)}</td></tr>`).join('')}</table></div>` : '<div class="empty">No activity yet.</div>'}</div>`;
  $('#slogf').onsubmit = e => { e.preventDefault(); C.slog = Object.fromEntries(new FormData(e.target)); refresh(); };
};

// ================= ACCOUNTS =================
const STATES = ['Andhra Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Odisha', 'Punjab', 'Rajasthan', 'Tamil Nadu', 'Telangana', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal', 'Chandigarh', 'Puducherry'];
const inr2 = n => n === '' || n === null || n === undefined ? '' : inr(Math.round(+n * 100) / 100).replace(/^(−?₹[\d,]+)$/, '$1.00');
async function accMeta(force) { if (!C.am || force) C.am = await api('acc_meta'); return C.am; }
const accOpts = (list, sel, blankLabel) => (blankLabel ? `<option value="">${blankLabel}</option>` : '') + list.map(a => `<option value="${a.id}" ${+sel === +a.id ? 'selected' : ''}>${esc((a.code ? a.code + ' · ' : '') + a.name)}</option>`).join('');
const moneyOf = m => m.accounts.filter(a => ['bank', 'cash', 'petty'].includes(a.sub));
const partnerOpts = m => (m.partners || []).length ? `<optgroup label="Paid by a business partner">${m.partners.map(p => `<option value="partner:${p.id}">Paid by ${esc(p.name)} (partner)</option>`).join('')}</optgroup>` : '';
const expOf = m => m.accounts.filter(a => a.type === 'expense');
const projOpts = (m, sel) => '<option value="">— none —</option>' + m.projects.map(p => `<option value="${p.id}" data-client="${p.client_id}" ${+sel === +p.id ? 'selected' : ''}>${esc(p.company + ' · ' + p.expo)}</option>`).join('');

routes.acc = async () => {
  const d = await api('acc_home'); B.claims_waiting = d.claims_waiting; renderNav('acc');
  const vt = { Sales: 'p-ok', Receipt: 'p-ok', Payment: 'p-quoted', Expense: 'p-quoted', Claim: 'p-quoted', Salary: 'p-enquiry', Tax: 'p-bad', Contra: 'p-off', Journal: 'p-off', Reversal: 'p-bad' };
  view().innerHTML = `
  <div class="head"><div><h1>Accounts</h1><p>${longDate(B.today)}</p></div><div class="row"><a class="btn ghost" href="#invnew-proforma">+ Proforma</a><a class="btn ghost" href="#invnew-tax">+ Tax invoice</a><a class="btn" href="#entry">+ New entry</a></div></div>
  ${d.inv.todo + d.inv.changes ? `<div class="alert warn"><b>${d.inv.todo} invoice request${d.inv.todo === 1 ? '' : 's'} to prepare${d.inv.changes ? ` · ${d.inv.changes} sent back by admin` : ''}</b><div><a class="btn sm" href="#invoices">Open invoices</a></div></div>` : ''}${d.inv.pending ? `<div class="alert"><b>${d.inv.pending} invoice${d.inv.pending > 1 ? 's' : ''} with admin for approval</b></div>` : ''}
  ${d.claims_waiting ? `<div class="alert warn"><b>${d.claims_waiting} expense claim${d.claims_waiting > 1 ? 's' : ''} waiting for approval</b><div><a class="btn sm" href="#claims">Review claims</a></div></div>` : ''}
  ${d.to_post ? `<div class="alert warn"><b>${d.to_post} payment${d.to_post > 1 ? 's' : ''} / expense${d.to_post > 1 ? 's' : ''} recorded in orders are not in the books yet</b><div><a class="btn sm" href="#topost">Post them</a></div></div>` : ''}
  <div class="kpis kclick">${d.money.map(a => `<div class="kpi ${a.sub === 'bank' ? 'hl' : ''}" data-ak="acct" data-acc="${a.id}"><span>${esc(a.name)}</span><b>${inr2(a.balance)}</b></div>`).join('')}
   <div class="kpi" data-ak="debtor"><span>Clients owe us</span><b>${inr2(d.rcv_pos ?? d.receivable)}</b><small>invoiced, not yet paid</small></div><div class="kpi" data-ak="advance"><span>Advances received</span><b>${inr2(d.rcv_adv ?? 0)}</b><small>from clients · not yet invoiced</small></div><div class="kpi" data-ak="creditor"><span>Payable to vendors</span><b>${inr2(d.payable)}</b></div>
   <div class="kpi" data-ak="staff"><span>Payable to staff</span><b>${inr2(d.staff)}</b><small>expense reimbursements</small></div>
   <div class="kpi" data-ak="gst"><span>GST payable</span><b>${inr2(d.gst_net)}</b><small>TDS payable ${inr2(d.tds)}</small></div>
   <div class="kpi" data-ak="month"><span>This month</span><b>${inr2(d.income_month - d.expense_month)}</b><small>income ${inr2(d.income_month)} · expenses ${inr2(d.expense_month)}</small></div></div>
  <p class="sub" style="margin:-6px 0 12px">Click any box to see what makes up the figure.</p><div id="akdet"></div>
  <div class="panel"><div class="ph"><h2>Latest entries</h2><a class="btn ghost sm" href="#books">Books & reports</a></div>${d.recent.length ? `<div class="tw"><table><tr><th>Date</th><th>Voucher</th><th>Type</th><th>Narration</th><th class="r">Amount</th></tr>
   ${d.recent.map(j => `<tr class="click" data-go="jv-${j.id}"><td class="num">${fd(j.jdate)}</td><td class="num">${esc(j.vno)}</td><td><span class="pill ${vt[j.vtype] || 'p-off'}">${esc(j.vtype)}</span>${j.reversed_by ? ' <span class="sub">reversed</span>' : ''}</td><td>${esc(j.narration)}</td><td class="r num">${inr2(j.amount)}</td></tr>`).join('')}</table></div>` : blank('No entries yet. Start with <a href="#coa">opening balances</a>, then <a href="#entry">add entries</a>.')}</div>`;
  const openLedger = id => { C.bf = Object.assign({}, C.bf || {}, { account_id: String(id) }); C.br = 'ledger'; location.hash = '#books-ledger'; };
  const showA = async (el) => { const box = $('#akdet'); const on = el && !el.classList.contains('on');
    view().querySelectorAll('[data-ak]').forEach(x => x.classList.remove('on')); if (!on) { box.innerHTML = ''; return; } el.classList.add('on');
    const r = await act(() => api('acc_kpi', { k: el.dataset.ak, account_id: el.dataset.acc })).catch(() => null); if (!r) return;
    let body;
    if (r.lines) body = r.lines.length ? `<div class="tw tall"><table><tr><th>Date</th><th>Voucher</th><th>Type</th><th>Narration</th><th class="r">In (Dr)</th><th class="r">Out (Cr)</th></tr>${r.lines.map(l => `<tr class="click" data-go="jv-${l.id}"><td class="num">${fd(l.jdate)}</td><td class="num">${esc(l.vno)}</td><td>${esc(l.vtype)}${l.reversed_by ? ' <span class="sub">reversed</span>' : ''}</td><td>${esc(l.narration || '')}</td><td class="r num">${+l.dr ? inr2(l.dr) : ''}</td><td class="r num">${+l.cr ? inr2(l.cr) : ''}</td></tr>`).join('')}</table></div><div class="row" style="margin-top:8px"><span class="sub">Balance ${inr2(r.balance)} · latest ${r.lines.length} entries</span><button type="button" class="btn ghost sm" id="ak-full">Open full ledger with dates →</button></div>` : '<div class="empty">No entries yet.</div>';
    else body = (r.note ? `<p class="sub" style="margin-top:0">${esc(r.note)}</p>` : '') + (r.accounts.length ? `<div class="tw tall"><table><tr><th>Account</th><th class="r">Amount</th></tr>${r.accounts.map(a => `<tr class="click" data-ledger="${a.id}"><td>${esc(a.name)}</td><td class="r num" style="color:${a.amount < 0 ? 'var(--bad)' : 'inherit'}">${inr2(a.amount)}</td></tr>`).join('')}<tr class="tot"><td><b>Total</b></td><td class="r num"><b>${inr2(r.accounts.reduce((v, a) => v + a.amount, 0))}</b></td></tr></table></div><p class="sub">Click a row to open its ledger (every entry).</p>` : '<div class="empty">Nothing outstanding.</div>');
    box.innerHTML = `<div class="panel"><div class="ph"><h2>${esc(r.title)}</h2><button type="button" class="btn link sm" id="akdet-x">Close ✕</button></div>${body}</div>`;
    $('#akdet-x').onclick = () => showA(null); if ($('#ak-full')) $('#ak-full').onclick = () => openLedger(r.account_id);
    box.querySelectorAll('[data-ledger]').forEach(t => t.onclick = () => openLedger(t.dataset.ledger));
    box.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  view().querySelectorAll('[data-ak]').forEach(x => x.onclick = () => showA(x));
};

// ---------- new entry ----------
const ENTRY_KINDS = [['expense', 'Expense'], ['vendor_pay', 'Vendor payment'], ['receipt', 'Receipt'], ['salary', 'Salary'], ['reimburse', 'Staff reimbursement'], ['contra', 'Bank / cash transfer'], ['tax_gst', 'GST payment'], ['tax_tds', 'TDS payment'], ['journal', 'Journal']];
routes.entry = async ({ tab }) => {
  const m = await accMeta(); const k = ENTRY_KINDS.some(x => x[0] === tab) ? tab : (C.ek || 'expense'); C.ek = k;
  const money = moneyOf(m), D = `<label class="f">Date *<input type="date" name="date" required value="${B.today}"></label>`;
  const PAY = (l = 'Paid from *') => `<label class="f">${l}<select name="paid_from" required>${accOpts(money)}</select></label>`;
  const NAR = `<label class="f wide">Narration<input name="narration" placeholder="What is this for?"></label>`;
  const AMT = (l = 'Amount (₹) *') => `<label class="f">${l}<input type="number" step="any" name="amount" required></label>`;
  const ORD = `<label class="f">Order (optional)<select name="project_id">${projOpts(m)}</select></label>`;
  const ORDQ = `<label class="f">For which order? *<select name="project_id" required><option value="">— pick —</option><option value="none">None — general office / company overhead</option>${m.projects.filter(p => p.partner_id).length ? `<optgroup label="Partner orders (partner shares the expense)">${m.projects.filter(p => p.partner_id).map(p => `<option value="${p.id}">${esc(p.company + ' · ' + p.expo)} — ${esc(p.partner_name || 'partner')}</option>`).join('')}</optgroup>` : ''}<optgroup label="Company orders">${m.projects.filter(p => !p.partner_id).map(p => `<option value="${p.id}">${esc(p.company + ' · ' + p.expo)}</option>`).join('')}</optgroup></select><span class="sub">Partner orders: the partner bears his share. Anything else, or None: company 100%.</span></label>`;
  const staffSel = `<label class="f">Employee *<select name="user_id" required>${m.staff.map(u => `<option value="${u.id}">${esc(u.name)} · ${esc(u.department)}</option>`).join('')}</select></label>`;
  const F = {
    expense: `${D}<label class="f">Expense head *<select name="account_id" required>${accOpts(expOf(m))}</select></label>${AMT('Amount before GST (₹) *')}<label class="f">GST amount (₹)<input type="number" step="any" name="gst"></label>
      <label class="f">GST type<select name="gst_mode"><option value="cgst_sgst">CGST + SGST</option><option value="igst">IGST</option></select></label><label class="row f" style="align-self:end;gap:6px"><input type="checkbox" name="gst_credit" value="1" checked> Claim GST input credit</label>
      <label class="f">Paid from<select name="paid_from">${accOpts(money)}${partnerOpts(m)}<option value="">Not paid yet — owed to vendor</option></select></label><label class="f">Vendor (if not paid yet)<select name="vendor_id"><option value="">—</option>${m.vendors.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select></label>${ORDQ}${NAR}`,
    vendor_pay: `${D}<label class="f">Vendor *<select name="vendor_id" required>${m.vendors.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select></label>${ORDQ}${AMT('Amount paid (₹) *')}<label class="f">TDS deducted (₹)<input type="number" step="any" name="tds"></label><label class="f">Paid from *<select name="paid_from" required>${accOpts(money)}${partnerOpts(m)}</select></label>
      <label class="f">Expense head<select name="account_id">${accOpts(expOf(m), m.accounts.find(a => a.sub === 'fab')?.id)}</select></label><label class="f">Reference / UTR<input name="reference"></label>${NAR}`,
    receipt: `${D}<label class="f">Order (optional)<select name="project_id" id="rcp-proj">${projOpts(m)}</select></label><label class="f">Client<select name="client_id" id="rcp-client"><option value="">— other income —</option>${m.clients.map(c => `<option value="${c.id}">${esc(c.company)}</option>`).join('')}</select></label>
      <label class="f">Income head (if no client)<select name="account_id">${accOpts(m.accounts.filter(a => a.type === 'income'))}</select></label>${AMT('Amount received (₹) *')}<label class="f">TDS deducted by client (₹)<input type="number" step="any" name="tds"></label>${PAY('Received into *')}<label class="f">Reference / UTR<input name="reference"></label>${NAR}`,
    salary: `${D.replace('Date *', 'Paid on *')}${staffSel}<label class="f">Salary month *<input type="month" name="month" required value="${B.today.slice(0, 7)}"></label><label class="f">Gross salary (₹) *<input type="number" step="any" name="gross" required data-sal></label>
      <label class="f">Deductions (₹) <span class="sub" style="font-weight:400">PF / ESI / advance</span><input type="number" step="any" name="deductions" data-sal></label><label class="f">Deduction details<input name="deduction_note" placeholder="e.g. PF 1,800"></label><label class="f">TDS (₹)<input type="number" step="any" name="tds" data-sal></label>
      <label class="f">Net pay<input id="sal-net" readonly tabindex="-1"></label>${PAY()}${NAR}`,
    reimburse: `${D}${staffSel}${AMT()}${PAY()}${NAR}`,
    contra: `${D}<label class="f">From *<select name="from_id" required>${accOpts(money)}</select></label><label class="f">To *<select name="to_id" required>${accOpts(money, money[1]?.id)}</select></label>${AMT()}${NAR}`,
    tax_gst: `${D}<label class="f">Period<input name="period" placeholder="e.g. Oct 2026"></label>${AMT('GST paid in cash (₹)')}${PAY()}${NAR}<div class="sub wide">Input credit is set off against output GST automatically; enter only the amount actually paid to the government. See <a href="#books-gst">GST & TDS report</a> for the payable amount.</div>`,
    tax_tds: `${D}<label class="f">Period<input name="period" placeholder="e.g. Oct 2026"></label>${AMT('TDS deposited (₹) *')}${PAY()}${NAR}`,
    journal: `${D}${NAR}<div class="wide"><div class="tw"><table id="jl"><tr><th>Account</th><th class="r">Debit (₹)</th><th class="r">Credit (₹)</th><th>Memo</th></tr>
      ${[0, 1].map(() => `<tr><td><select data-jl="account_id">${accOpts(m.accounts, '', 'Pick account')}</select></td><td><input type="number" step="any" data-jl="dr"></td><td><input type="number" step="any" data-jl="cr"></td><td><input data-jl="memo"></td></tr>`).join('')}</table></div>
      <div class="row" style="margin-top:6px"><button type="button" class="btn ghost sm" id="jl-add">+ Add line</button><span class="sub" id="jl-tot"></span></div></div>`,
  };
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#acc">← Accounts</a></div><h1>New entry</h1><p>Each entry is posted to the books with a voucher number.</p></div></div>
  <div class="panel" style="padding-top:4px"><div class="tabs">${ENTRY_KINDS.map(([x, l]) => `<a href="#entry-0-${x}" class="${k === x ? 'on' : ''}">${l}</a>`).join('')}</div>
   <form id="accentry" data-kind="${k}" style="padding-top:16px"><div class="grid g3">${F[k]}</div>
    <div class="row" style="margin-top:12px"><label class="up">⬆ Attach bill / proof<input type="file" name="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.xls,.csv,.doc,.docx"></label><button class="btn">Post entry</button></div></form></div>`;
};

routes.jv = async ({ id }) => {
  const [{ journal: j }] = await Promise.all([api('acc_journal', { id }), isAdmin() ? accMeta() : null]);
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#books">← Books</a></div><h1>${esc(j.vno)} · ${esc(j.vtype)}</h1><p>${fd(j.jdate)} · entered by ${esc(j.by)} on ${fd(j.created_at)}</p></div>
   <div class="row">${j.reversed_by ? `<a class="pill p-bad" href="#jv-${j.reversed_by}">reversed — open reversal</a>` : j.vtype !== 'Reversal' && !['invoice', 'claim'].includes(j.ref_type) ? `${isAdmin() ? '<button class="btn" id="jv-edit-open">Edit entry</button>' : ''}<button class="btn ghost" id="jv-rev-open">${isAdmin() ? 'Delete (reverse)' : 'Reverse this entry'}</button>` : ''}
   ${isAdmin() && j.ref_type === 'claim' && !j.reversed_by ? '<a class="btn ghost" href="#claims">Edit it in Expense approvals</a>' : ''}${isAdmin() && j.ref_type === 'invoice' && !j.reversed_by ? '<a class="btn ghost" href="#invoices">Cancel it from Invoices</a>' : ''}</div></div>
  ${j.replaces ? `<div class="alert"><b>Corrected entry</b><span class="m">This replaces an earlier entry that was edited by admin. <a href="#jv-${j.replaces}">Open the old one →</a></span></div>` : ''}
  <div class="panel"><p style="margin-top:0">${esc(j.narration)}</p><div class="tw"><table><tr><th>Account</th><th class="r">Debit (₹)</th><th class="r">Credit (₹)</th><th>Memo</th></tr>
   ${j.lines.map(l => `<tr><td>${esc(l.name)}</td><td class="r num">${+l.dr ? inr2(l.dr) : ''}</td><td class="r num">${+l.cr ? inr2(l.cr) : ''}</td><td class="sub">${esc(l.memo || '')}</td></tr>`).join('')}</table></div>
   <div class="row" style="margin-top:12px"><span class="sub">Bills / proof:</span>${fileChips(j.files)}${upBtn('voucher', j.id, 'Attach')}</div>
   ${isAdmin() ? `<form id="jv-edit" class="inset" hidden style="margin-top:12px"><h3>Edit entry</h3><div class="grid g3"><label class="f">Date *<input type="date" name="date" required value="${j.jdate}"></label><label class="f wide">Narration<input name="narration" value="${esc(j.narration || '')}"></label></div>
    <div class="tw" style="margin-top:10px"><table id="jl"><tr><th>Account</th><th class="r">Debit (₹)</th><th class="r">Credit (₹)</th><th>Memo</th></tr>
    ${j.lines.map(l => `<tr><td><select data-jl="account_id">${accOpts(C.am.accounts, l.account_id, 'Pick account')}</select></td><td><input type="number" step="any" data-jl="dr" value="${+l.dr ? num(l.dr) : ''}"></td><td><input type="number" step="any" data-jl="cr" value="${+l.cr ? num(l.cr) : ''}"></td><td><input data-jl="memo" value="${esc(l.memo || '')}"></td></tr>`).join('')}</table></div>
    <div class="row" style="margin-top:6px"><button type="button" class="btn ghost sm" id="jl-add">+ Add line</button><span class="sub" id="jl-tot"></span></div>
    <div class="sub" style="margin-top:6px">The old entry is reversed on its own date and this corrected one is posted in its place — both stay visible in the books.${['cpay', 'vpay', 'pexp'].includes(j.ref_type) ? ' This entry is linked to an order: if the amount changes, correct it in the order too.' : ''}</div>
    <div style="margin-top:8px"><button class="btn sm">Save corrected entry</button></div></form>` : ''}
   <form id="jv-rev" class="inset" hidden style="margin-top:12px"><div class="grid g3"><label class="f">Reversal date<input type="date" name="date" value="${B.today}"></label><label class="f wide">Reason *<input name="reason" required></label></div><div style="margin-top:8px"><button class="btn danger sm">Post reversal</button></div></form></div>`;
  C.jv = j;
};

// ---------- invoices: sales request → accounts prepare → admin approve ----------
const INV_ST = { requested: ['p-enquiry', 'requested by sales'], draft: ['p-pending', 'being prepared'], pending: ['p-quoted', 'waiting for admin'], on_hold: ['p-quoted', 'on hold · details needed'], rejected: ['p-bad', 'rejected · needs correction'], issued: ['p-ok', 'approved'], cancelled: ['p-bad', 'cancelled'] };
const invPill = i => `<span class="pill ${(INV_ST[i.status] || ['p-off'])[0]}">${(INV_ST[i.status] || [0, i.status])[1]}</span>`;
const invKind = i => i.kind === 'tax' ? 'Tax invoice' : 'Proforma';
const INV_EDIT = ['requested', 'draft', 'on_hold', 'rejected'];
const INV_ACT = { requested: 'requested', prepared: 'started preparing', created: 'created it', submitted: 'sent to admin for approval', approved: 'approved', hold: 'put on hold', rejected: 'rejected', reply: 'added details', correction: 'asked for a correction', cancelled: 'cancelled' };
const invDl = i => `<a class="btn sm" href="invoice.php?id=${i.id}" target="_blank" rel="noopener">View / download</a>`;
function invTimeline(log) {
  return `<div class="tl">${log.map(l => `<div class="inset" style="margin-top:8px;${['hold', 'rejected'].includes(l.action) ? 'border-left:3px solid var(--bad)' : l.action === 'approved' ? 'border-left:3px solid var(--ok)' : ''}">
   <div><b>${esc(l.by)}</b> ${INV_ACT[l.action] || esc(l.action)}${l.version ? ` <span class="pill p-off">V${l.version}</span>` : ''} <span class="sub">· ${fd(l.at)} ${String(l.at).slice(11, 16)}</span>${l.total !== null && l.total !== undefined ? ` <span class="sub">· total ${inr2(l.total)}</span>` : ''}</div>
   ${l.note ? `<div style="margin-top:4px">${esc(l.note)}</div>` : ''}
   ${l.changes && l.changes.length ? `<div class="sub" style="margin-top:4px"><b>Changes from the previous version:</b><br>${l.changes.map(esc).join('<br>')}</div>` : ''}</div>`).join('')}</div>`;
}
function invLinesTable(i) {
  return i.lines.length ? `<div class="tw"><table><tr><th>Description</th><th>SAC</th><th class="r">Qty</th><th class="r">Rate</th><th class="r">Amount</th></tr>${i.lines.map(l => `<tr><td>${esc(l.desc)}${+l.tax ? '' : ' <span class="sub">(no GST)</span>'}</td><td>${esc(l.sac || '')}</td><td class="r num">${num(l.qty)}</td><td class="r num">${inr2(l.rate)}</td><td class="r num">${inr2(l.amount)}</td></tr>`).join('')}
   ${+i.discount ? `<tr><td colspan="4">Less: discount</td><td class="r num">− ${inr2(i.discount)}</td></tr>` : ''}<tr><td colspan="4">Taxable value</td><td class="r num">${inr2(i.taxable)}</td></tr><tr><td colspan="4">${i.gst_mode === 'igst' ? 'IGST' : 'CGST + SGST'} @ ${num(i.gst_rate)}%</td><td class="r num">${inr2(i.gst)}</td></tr>${+i.round_off ? `<tr><td colspan="4">Round off</td><td class="r num">${+i.round_off < 0 ? '− ' : '+ '}${inr2(Math.abs(i.round_off))}</td></tr>` : ''}<tr><td colspan="4"><b>Grand total</b></td><td class="r num"><b>${inr2(i.total)}</b></td></tr></table></div>` : blank('Accounts will add the lines.');
}

// accounts: invoice log
routes.invoices = async () => {
  const f = C.invf || (C.invf = { group: isAdmin() ? 'all' : isAuditor() ? 'issued' : 'todo', kind: '', q: '' });
  if (f.group === 'ext') return extInvoices(f);
  const d = await api('inv_list', f); B.inv_todo = (d.counts.todo || 0) + (d.counts.changes || 0); renderNav('invoices');
  const tabs = invTabs();
  view().innerHTML = `<div class="head"><div>${isAuditor() ? '' : '<div class="crumb"><a href="#acc">← Accounts</a></div>'}<h1>Invoices</h1><p>${isAuditor() ? 'Tax invoices raised from the CRM. Tax invoices raised outside the CRM are under “Uploaded (raised outside)”.' : 'Sales requests come here. Prepare, send to admin, and download once approved.'}</p></div>${isAuditor() ? '' : '<div class="row"><a class="btn ghost" href="#invnew-proforma">+ Proforma</a><a class="btn ghost" href="#invnew-tax">+ Tax invoice</a></div>'}</div>
  <div class="tabs" style="background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0 8px">${tabs.map(([k, l]) => `<a href="#invoices" data-invt="${k}" class="${f.group === k ? 'on' : ''}">${l}${d.counts[k] && k !== 'all' && k !== 'cancelled' ? ` <span class="badge" style="${['todo', 'changes'].includes(k) ? '' : 'background:var(--navy-soft);color:var(--navy)'}">${d.counts[k]}</span>` : ''}</a>`).join('')}</div>
  <form class="panel row" id="invf" style="align-items:flex-end"><label class="f" style="flex:1">Search client / number<input name="q" value="${esc(f.q)}"></label>${isAuditor() ? '' : `<label class="f">Kind<select name="kind"><option value="">All</option><option value="proforma" ${f.kind === 'proforma' ? 'selected' : ''}>Proforma</option><option value="tax" ${f.kind === 'tax' ? 'selected' : ''}>Tax invoice</option></select></label>`}<button class="btn ghost">Apply</button></form>
  <div class="panel">${d.invoices.length ? `<div class="tw"><table><tr><th>Number</th><th>Kind</th><th>Date</th><th>Client · expo</th><th>Requested by</th><th class="r">Total</th><th>Status</th><th></th></tr>
   ${d.invoices.map(i => `<tr class="click" data-go="invd-${i.id}"><td class="num"><b>${esc(i.inv_no || '—')}</b>${+i.version ? ` <span class="sub">V${i.version}</span>` : ''}</td><td>${invKind(i)}</td><td class="num">${fd(i.inv_date)}</td><td>${esc(i.company)}<div class="sub">${esc(i.expo || '')}</div></td><td>${esc(i.requester || '—')}</td><td class="r num"><b>${inr2(i.total)}</b></td><td>${invPill(i)}</td>
    <td class="r" style="white-space:nowrap">${INV_EDIT.includes(i.status) ? `<a class="btn sm" href="#inv-${i.id}">${i.status === 'requested' ? 'Prepare' : 'Edit'}</a>` : ''}${i.status === 'issued' ? invDl(i) : ''}<a class="btn ghost sm" href="#invd-${i.id}">Details</a></td></tr>`).join('')}</table></div>` : blank('Nothing here.')}</div>`;
  $('#invf').onsubmit = e => { e.preventDefault(); Object.assign(C.invf, Object.fromEntries(new FormData(e.target))); refresh(); };
};
const invTabs = () => isAuditor() ? [['issued', 'Approved'], ['cancelled', 'Cancelled'], ['ext', 'Uploaded (raised outside)']]
  : [['todo', 'To prepare'], ['pending', 'With admin'], ['changes', 'Needs changes'], ['issued', 'Approved'], ['cancelled', 'Cancelled'], ['all', 'All'], ['ext', 'Uploaded (raised outside)']];
async function extInvoices(f) {   // invoices raised outside the CRM — accounts / admin upload, auditor sees
  const d = await api('acc_ext_list', { kind: f.kind, q: f.q }); renderNav('invoices');
  const canAdd = !isAuditor(), sum = k => d.rows.reduce((a, r) => a + +r[k], 0);
  view().innerHTML = `<div class="head"><div>${isAuditor() ? '' : '<div class="crumb"><a href="#acc">← Accounts</a></div>'}<h1>${isAuditor() ? 'Tax invoices' : 'Invoices'}</h1><p>${isAuditor() ? 'Tax invoices' : 'Invoices'} raised outside the CRM (Tally, Excel, Word…), uploaded with their copy.</p></div></div>
  <div class="tabs" style="background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0 8px">${invTabs().map(([k, l]) => `<a href="#invoices" data-invt="${k}" class="${f.group === k ? 'on' : ''}">${l}${k === 'ext' && d.count ? ` <span class="badge" style="background:var(--navy-soft);color:var(--navy)">${d.count}</span>` : ''}</a>`).join('')}</div>
  ${canAdd ? `<form class="panel" id="extf"><h2>Upload an invoice raised outside the CRM</h2><div class="grid g3">
    <label class="f">Kind *<select name="kind"><option value="tax">Tax invoice</option><option value="proforma">Proforma</option></select></label>
    <label class="f">Invoice number *<input name="inv_no" required autocomplete="off"></label><label class="f">Invoice date *<input type="date" name="inv_date" required value="${B.today}"></label>
    <label class="f">Billed to *<input name="party" required placeholder="Client company name" list="extparty" autocomplete="off"></label><label class="f">Client GSTIN<input name="gstin" maxlength="15"></label>
    <label class="f">Amount before GST (₹) *<input name="taxable" type="number" step="0.01" min="0.01" required></label><label class="f">GST (₹)<input name="gst" type="number" step="0.01" min="0" value="0"></label>
    <label class="f">Invoice total<input id="ext-tot" readonly tabindex="-1" style="background:transparent"></label><label class="f">Note<input name="note" placeholder="Optional: expo, order"></label>
    <label class="f" style="grid-column:1/-1">Invoice copy (PDF or photo) *<input type="file" name="file" required accept=".pdf,image/*,.xlsx,.xls,.doc,.docx"></label></div>
    <datalist id="extparty">${[...new Set(d.rows.map(r => r.party))].map(p => `<option value="${esc(p)}">`).join('')}</datalist>
    <div style="margin-top:10px"><button class="btn">⬆ Upload invoice</button></div></form>` : ''}
  <form class="panel row" id="invf" style="align-items:flex-end"><label class="f" style="flex:1">Search billed to / number<input name="q" value="${esc(f.q)}"></label>${isAuditor() ? '' : `<label class="f">Kind<select name="kind"><option value="">All</option><option value="proforma" ${f.kind === 'proforma' ? 'selected' : ''}>Proforma</option><option value="tax" ${f.kind === 'tax' ? 'selected' : ''}>Tax invoice</option></select></label>`}<button class="btn ghost">Search</button></form>
  <div class="panel">${d.rows.length ? `<div class="tw"><table><tr><th>Number</th><th>Kind</th><th>Date</th><th>Billed to</th><th class="r">Before GST</th><th class="r">GST</th><th class="r">Total</th><th>Copy</th><th>Uploaded by</th>${isAdmin() ? '<th></th>' : ''}</tr>
   ${d.rows.map(r => `<tr><td class="num"><b>${esc(r.inv_no)}</b></td><td>${r.kind === 'tax' ? 'Tax invoice' : 'Proforma'}</td><td class="num">${fd(r.inv_date)}</td><td>${esc(r.party)}${r.gstin ? `<div class="sub">GSTIN ${esc(r.gstin)}</div>` : ''}${r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}</td>
    <td class="r num">${inr2(r.taxable)}</td><td class="r num">${inr2(r.gst)}</td><td class="r num"><b>${inr2(r.total)}</b></td><td>${r.files.length ? r.files.map(x => `<a href="file.php?id=${x.id}" target="_blank" rel="noopener">📎 Open</a>`).join(' ') : '<span class="sub">—</span>'}</td>
    <td>${esc(r.by)}<div class="sub">${fd(r.created_at)}</div></td>${isAdmin() ? `<td><button class="btn link" data-extdel="${r.id}" data-no="${esc(r.inv_no)}">Remove</button></td>` : ''}</tr>`).join('')}
   <tr><td colspan="4"><b>Total (${d.rows.length})</b></td><td class="r num"><b>${inr2(sum('taxable'))}</b></td><td class="r num"><b>${inr2(sum('gst'))}</b></td><td class="r num"><b>${inr2(sum('total'))}</b></td><td colspan="${isAdmin() ? 3 : 2}"></td></tr></table></div>` : blank('No uploaded invoices yet.')}</div>`;
  $('#invf').onsubmit = e => { e.preventDefault(); Object.assign(C.invf, Object.fromEntries(new FormData(e.target))); refresh(); };
  const ef = $('#extf'); if (ef) {
    const tot = () => { $('#ext-tot').value = inr2((+ef.taxable.value || 0) + (+ef.gst.value || 0)); }; ef.addEventListener('input', tot); tot();
    ef.onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(ef)); const file = ef.querySelector('[name=file]').files[0]; delete o.file;
      const btn = ef.querySelector('button'); btn.disabled = true;
      try { const r = await act(() => api('acc_ext_save', o)); await act(() => upload('extinv', r.id, file), 'Invoice ' + o.inv_no + ' uploaded'); refresh(); } catch (er) { btn.disabled = false; } };
  }
  view().querySelectorAll('[data-extdel]').forEach(b => b.onclick = async () => { if (!confirm('Remove uploaded invoice ' + b.dataset.no + '?')) return; await act(() => api('acc_ext_del', { id: b.dataset.extdel }), 'Removed'); refresh(); });
}

// ---------- vendor bills: bills raised TO us, and the bills attached to expense / payment entries ----------
routes.vbills = async () => {
  const f = C.vbf || (C.vbf = { tab: 'bills', q: '', from: '', to: '', only: '' });
  const d = await api('acc_vbills', f); f.from = d.from; f.to = d.to; renderNav('vbills');
  const M = isAuditor() ? {} : await accMeta();
  const canAdd = !isAuditor(), sum = k => d.bills.reduce((a, r) => a + +r[k], 0);
  const tabs = [['bills', `Vendor bills uploaded (${d.bills.length})`], ['entries', `Bills on expense & payment entries${d.missing ? ` · ${d.missing} without bill` : ''}`]];
  const links = fl => fl.length ? fl.map(x => `<a href="file.php?id=${x.id}" target="_blank" rel="noopener" title="${esc(x.orig_name)}">📎 Open</a>`).join(' ') : '<span class="pill p-pending">No bill</span>';
  view().innerHTML = `<div class="head"><div>${isAuditor() ? '' : '<div class="crumb"><a href="#acc">← Accounts</a></div>'}<h1>Vendor bills</h1><p>Bills raised to us by vendors against our expenses — uploaded bills, and the bills attached to each expense / payment entry in the books.</p>${d.itc ? `<p><b>Input GST credit taken on these bills: ${inr2(d.itc)}</b> — already subtracted from GST payable.</p>` : ''}</div></div>
  <div class="tabs" style="background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0 8px">${tabs.map(([k, l]) => `<a href="#vbills" data-vbt="${k}" class="${f.tab === k ? 'on' : ''}">${l}</a>`).join('')}</div>
  ${canAdd && f.tab === 'bills' ? `<form class="panel" id="vbf"><h2>Upload a vendor's bill</h2><div class="grid g3">
    <label class="f">Vendor *<input name="vendor" required list="vbvend" autocomplete="off"></label><label class="f">Vendor GSTIN<input name="gstin" maxlength="15"></label><label class="f">Towards (order / expense)<input name="towards" placeholder="e.g. Logimat India — Aarti stall"></label>
    <label class="f">Bill number *<input name="bill_no" required autocomplete="off"></label><label class="f">Bill date *<input type="date" name="bill_date" required value="${B.today}"></label><label class="f">Note<input name="note"></label>
    <label class="f">Amount before GST (₹) *<input name="taxable" type="number" step="0.01" min="0.01" required></label><label class="f">GST (₹)<input name="gst" type="number" step="0.01" min="0" value="0"></label><label class="f">Bill total<input id="vb-tot" readonly tabindex="-1" style="background:transparent"></label>
    <label class="f">Order (if for an order)<select name="project_id"><option value="">— Not for an order / office expense —</option>${(M.projects || []).filter(x => x.status !== 'lost').map(x => `<option value="${x.id}">${esc(x.expo)} — ${esc(x.company)}</option>`).join('')}</select></label>
    <label class="f">Cost booked under<select name="exp_account">${(M.accounts || []).filter(a => a.type === 'expense').map(a => `<option value="${a.id}" ${a.sub === 'fab' ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
    <label class="f">GST type<select name="gst_mode"><option value="">Auto (from GSTIN)</option><option value="cgst_sgst">CGST + SGST (same state)</option><option value="igst">IGST (other state)</option></select></label>
    <label class="row" style="grid-column:1/-1;gap:8px;align-items:center;font-size:14px"><input type="checkbox" name="claim" value="1" checked style="width:auto"> <span><b>Take GST credit (input GST) on this bill</b> — the GST part comes off our cost and off the GST we owe. Needs the vendor's GSTIN.</span></label>
    <label class="f" style="grid-column:1/-1">Bill copy (PDF or photo) *<input type="file" name="file" required accept=".pdf,image/*,.xlsx,.xls,.doc,.docx"></label></div>
    <datalist id="vbvend">${[...new Set([...(B.vendors || []).map(v => v.name), ...d.bills.map(r => r.vendor)])].map(p => `<option value="${esc(p)}">`).join('')}</datalist>
    <div style="margin-top:10px"><button class="btn">⬆ Upload bill</button></div></form>` : ''}
  <form class="panel row" id="vbq" style="align-items:flex-end"><label class="f">From<input type="date" name="from" value="${f.from}"></label><label class="f">To<input type="date" name="to" value="${f.to}"></label><label class="f" style="flex:1">Search ${f.tab === 'bills' ? 'vendor / bill no.' : 'narration / voucher no.'}<input name="q" value="${esc(f.q)}"></label>
   ${f.tab === 'entries' ? `<label class="f">Show<select name="only"><option value="">All entries</option><option value="missing" ${f.only === 'missing' ? 'selected' : ''}>Only without bill</option></select></label>` : ''}<button class="btn ghost">Show</button></form>
  <div class="panel">${f.tab === 'bills'
    ? (d.bills.length ? `<div class="tw"><table><tr><th>Bill date</th><th>Vendor</th><th>Bill no.</th><th>Towards</th><th class="r">Before GST</th><th class="r">GST</th><th class="r">Total</th><th>GST credit</th><th>Copy</th><th>Uploaded by</th>${isAdmin() ? '<th></th>' : ''}</tr>
      ${d.bills.map(r => `<tr><td class="num">${fd(r.bill_date)}</td><td><b>${esc(r.vendor)}</b>${r.gstin ? `<div class="sub">GSTIN ${esc(r.gstin)}</div>` : '<div class="sub">No GSTIN</div>'}</td><td class="num">${esc(r.bill_no)}</td><td>${r.order ? `<a href="#project-${r.project_id}-money">${esc(r.order)}</a>` : ''}${r.towards ? `<div>${esc(r.towards)}</div>` : ''}${r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}</td>
       <td class="r num">${inr2(r.taxable)}</td><td class="r num">${inr2(r.gst)}</td><td class="r num"><b>${inr2(r.total)}</b></td>
       <td>${r.journal_id ? `<a class="pill p-ok" href="#jv-${r.journal_id}" title="Input GST entry in the books">✓ Taken · ${esc(r.claim_vno || '')}</a>` : +r.gst <= 0 ? '<span class="sub">No GST</span>' : canAdd ? `<button class="btn ghost sm" data-vbclaim="${r.id}" data-no="${esc(r.bill_no)}">Take credit</button>` : '<span class="pill p-pending">Not taken</span>'}</td><td>${links(r.files)}</td><td>${esc(r.by)}<div class="sub">${fd(r.created_at)}</div></td>${isAdmin() ? `<td><button class="btn link" data-vbdel="${r.id}" data-no="${esc(r.bill_no)}">Remove</button></td>` : ''}</tr>`).join('')}
      <tr><td colspan="4"><b>Total (${d.bills.length})</b></td><td class="r num"><b>${inr2(sum('taxable'))}</b></td><td class="r num"><b>${inr2(sum('gst'))}</b></td><td class="r num"><b>${inr2(sum('total'))}</b></td><td class="num"><b>${inr2(d.itc)}</b></td><td colspan="${isAdmin() ? 3 : 2}"></td></tr></table></div>` : blank('No vendor bills uploaded in these dates.'))
    : (d.entries.length ? `<div class="tw"><table><tr><th>Date</th><th>Voucher</th><th>Narration</th><th class="r">Amount</th><th>Bill</th></tr>
      ${d.entries.map(r => `<tr><td class="num" style="white-space:nowrap">${fd(r.date)}</td><td class="num"><a href="#jv-${r.id}">${esc(r.vno || 'Open')}</a><div class="sub">${esc(r.vtype)}</div></td><td>${esc(r.narration || '')}</td><td class="r num">${inr2(r.amount)}</td><td>${links(r.files)}</td></tr>`).join('')}</table></div>` : blank('No expense or payment entries in these dates.'))}</div>`;
  view().querySelectorAll('[data-vbt]').forEach(a => a.onclick = e => { e.preventDefault(); C.vbf.tab = a.dataset.vbt; refresh(); });
  $('#vbq').onsubmit = e => { e.preventDefault(); Object.assign(C.vbf, Object.fromEntries(new FormData(e.target))); refresh(); };
  const vf = $('#vbf'); if (vf) {
    const tot = () => { $('#vb-tot').value = inr2((+vf.taxable.value || 0) + (+vf.gst.value || 0)); }; vf.addEventListener('input', tot); tot();
    vf.onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(vf)); const file = vf.querySelector('[name=file]').files[0]; delete o.file;
      const btn = vf.querySelector('button'); btn.disabled = true;
      try { const r = await act(() => api('acc_vbill_save', o)); await act(() => upload('vbill', r.id, file), 'Bill ' + o.bill_no + ' uploaded'); refresh(); } catch (er) { btn.disabled = false; } };
  }
  view().querySelectorAll('[data-vbclaim]').forEach(b => b.onclick = async () => { if (!confirm('Take the GST on bill ' + b.dataset.no + ' as input credit? An Input GST entry is posted in the books on the bill date.')) return; await act(() => api('acc_vbill_claim', { id: b.dataset.vbclaim }), 'GST credit taken'); refresh(); });
  view().querySelectorAll('[data-vbdel]').forEach(b => b.onclick = async () => { if (!confirm('Remove vendor bill ' + b.dataset.no + '? Any GST credit taken on it is reversed in the books.')) return; await act(() => api('acc_vbill_del', { id: b.dataset.vbdel }), 'Removed'); refresh(); });
};

// ---------- payments made: everything paid out of bank / cash / petty cash ----------
routes.pays = async () => {
  const f = C.payf || (C.payf = { group: '', q: '', from: '', to: '' });
  const d = await api('acc_payments', f); f.from = d.from; f.to = d.to; renderNav('pays');
  const tabs = [['', 'All payments'], ['vendor', 'To vendors'], ['other', 'To others']];
  view().innerHTML = `<div class="head"><div><h1>Payments made</h1><p>Every payment out of bank, cash and petty cash — to vendors and to others (staff, expenses, taxes…). Click a row to see the voucher.</p></div></div>
  <div class="grid g3" style="margin-bottom:14px"><div class="panel"><div class="sub">To vendors</div><b class="num" style="font-size:22px">${inr2(d.totals.vendor)}</b></div><div class="panel"><div class="sub">To others</div><b class="num" style="font-size:22px">${inr2(d.totals.other)}</b></div><div class="panel"><div class="sub">Total paid out</div><b class="num" style="font-size:22px">${inr2(d.totals.vendor + d.totals.other)}</b></div></div>
  <div class="tabs" style="background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0 8px">${tabs.map(([k, l]) => `<a href="#pays" data-payt="${k}" class="${f.group === k ? 'on' : ''}">${l}</a>`).join('')}</div>
  <form class="panel row" id="payf" style="align-items:flex-end"><label class="f">From<input type="date" name="from" value="${f.from}"></label><label class="f">To<input type="date" name="to" value="${f.to}"></label><label class="f" style="flex:1">Search paid to / narration / voucher no.<input name="q" value="${esc(f.q)}"></label><button class="btn ghost">Show</button></form>
  <div class="panel">${d.rows.length ? `<div class="tw"><table><tr><th>Date</th><th>Voucher</th><th>Paid to</th><th>Paid from</th><th>Narration</th><th class="r">Amount</th></tr>
   ${d.rows.map(r => `<tr class="click" data-go="jv-${r.id}"><td class="num" style="white-space:nowrap">${fd(r.date)}</td><td class="num">${esc(r.vno || '')}<div class="sub">${esc(r.vtype)}</div></td><td><b>${esc(r.paid_to)}</b>${r.group === 'vendor' ? ' <span class="pill p-enquiry">Vendor</span>' : ''}</td><td>${esc(r.paid_from)}</td><td class="sub">${esc(r.narration || '')}</td><td class="r num"><b>${inr2(r.amount)}</b></td></tr>`).join('')}
   <tr><td colspan="5"><b>Total (${d.rows.length})</b></td><td class="r num"><b>${inr2(d.rows.reduce((a, r) => a + +r.amount, 0))}</b></td></tr></table></div>` : blank('No payments in these dates.')}</div>`;
  view().querySelectorAll('[data-payt]').forEach(a => a.onclick = e => { e.preventDefault(); C.payf.group = a.dataset.payt; refresh(); });
  $('#payf').onsubmit = e => { e.preventDefault(); Object.assign(C.payf, Object.fromEntries(new FormData(e.target))); refresh(); };
};
routes.invnew = async () => routes.inv({ id: null, kind: location.hash.split('-')[1] || 'proforma' });
routes.inv = async ({ id, kind }) => {
  const m = await accMeta(true);
  let i, log = [];
  if (id) { const r = await api('inv_get', { id }); i = r.invoice; log = r.log; } else i = { kind: kind === 'tax' ? 'tax' : 'proforma', inv_date: B.today, client_id: '', project_id: '', place_state: m.company.state || 'Delhi', gst_rate: 18, lines: [], notes: '' };
  if (i.status && !INV_EDIT.includes(i.status)) { location.hash = '#invd-' + i.id; return; }
  if (!i.lines.length) i.lines = [{ desc: '', sac: m.company.sac || '998596', qty: 1, rate: '', tax: 1 }];
  C.inv = i; C.invlog = log; drawInv();
};
function drawInv() {
  const m = C.am, i = C.inv, id = i.id, last = [...(C.invlog || [])].reverse().find(l => ['hold', 'rejected'].includes(l.action));
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#invoices">← Invoices</a>${id ? ` · <a href="#invd-${id}">Details & history</a>` : ''}</div><h1>${id ? (i.status === 'requested' ? 'Prepare' : 'Edit') : 'New'} ${i.kind === 'tax' ? 'tax invoice' : 'proforma invoice'}${i.inv_no ? ' ' + esc(i.inv_no) : ''}</h1><p>It goes to admin for approval. The number is given when admin approves.</p></div>${id ? invPill(i) : ''}</div>
  ${i.request_note ? `<div class="alert"><b>Request from ${esc(i.requester || 'sales')}</b><span class="m">${esc(i.request_note)}</span></div>` : ''}
  ${last && ['on_hold', 'rejected'].includes(i.status) ? `<div class="alert bad"><b>Admin ${last.action === 'hold' ? 'needs more details' : 'rejected it'} (${esc(last.by)}, ${fd(last.at)})</b><span class="m">${esc(last.note || '')}</span></div>` : ''}
  <form class="panel" id="invform"><div class="grid g3">
   <label class="f">Date *<input type="date" name="inv_date" required value="${esc(i.inv_date)}"></label>
   <label class="f">Order<select name="project_id" id="inv-proj">${projOpts(m, i.project_id)}</select></label>
   <label class="f">Client *<select name="client_id" id="inv-client" required><option value="">Pick client</option>${m.clients.map(c => `<option value="${c.id}" ${+i.client_id === +c.id ? 'selected' : ''}>${esc(c.company)}</option>`).join('')}</select></label>
   <label class="f">Bill to (firm & GST)<select name="bill_gst_id" id="inv-bill">${billOpts(m, i.client_id, i.bill_gst_id)}</select>${i.bill_name && i.status && i.status !== 'draft' && i.status !== 'requested' ? `<span class="sub">On this invoice: ${esc(i.bill_name)}${i.bill_gstin ? ' · ' + esc(i.bill_gstin) : ''}</span>` : ''}</label>
   <label class="f">Place of supply (state) *<input name="place_state" list="states" required value="${esc(i.place_state)}"></label>
   ${(() => { const au = String(i.place_state || '').trim().toLowerCase() === String(m.company.state || '').trim().toLowerCase() ? 'cgst_sgst' : 'igst', md = i.gst_mode || au; return `<label class="f">GST type *<select name="gst_mode" ${md !== au ? 'data-touched="1"' : ''}><option value="cgst_sgst" ${md === 'cgst_sgst' ? 'selected' : ''}>CGST + SGST (within ${esc(m.company.state || 'Delhi')})</option><option value="igst" ${md === 'igst' ? 'selected' : ''}>IGST (other state)</option></select></label>`; })()}<datalist id="states">${STATES.map(x => `<option value="${x}">`).join('')}</datalist>
   <label class="f">GST rate (%)<input type="number" step="any" name="gst_rate" value="${num(i.gst_rate)}" data-invcalc></label>
   <div style="align-self:end"><button type="button" class="btn ghost sm" id="inv-fill">Fill lines from order</button></div></div>
   <div class="tw" style="margin-top:14px"><table id="invlines"><tr><th>Description</th><th style="width:100px">SAC</th><th style="width:80px">Qty</th><th style="width:130px">Rate (₹)</th><th style="width:60px">GST</th><th class="r" style="width:130px">Amount</th><th></th></tr>
    ${i.lines.map((l, k) => `<tr><td><input data-il="desc" value="${esc(l.desc)}"></td><td><input data-il="sac" value="${esc(l.sac || '')}"></td><td><input type="number" step="any" data-il="qty" value="${esc(l.qty)}" data-invcalc></td><td><input type="number" step="any" data-il="rate" value="${esc(l.rate)}" data-invcalc></td><td style="text-align:center"><input type="checkbox" data-il="tax" ${+l.tax || l.tax === undefined ? 'checked' : ''} data-invcalc></td><td class="r num" data-ilamt></td><td>${i.lines.length > 1 ? `<button type="button" class="btn link" data-ildel="${k}">✕</button>` : ''}</td></tr>`).join('')}</table></div>
   <div class="row" style="margin-top:6px"><button type="button" class="btn ghost sm" id="inv-addline">+ Add line</button></div>
   <div class="grid" style="margin-top:14px"><label class="f">Notes / terms on this invoice<textarea name="notes">${esc(i.notes || '')}</textarea></label><div>
    <div class="grid g3" style="margin-bottom:10px"><label class="f">Discount (₹, before GST)<input type="number" step="any" min="0" name="discount" value="${+i.discount ? esc(i.discount) : ''}" placeholder="0" data-invcalc></label>
     <label class="f">Round off<select name="round_mode" data-invcalc><option value="auto" ${i.round_mode !== 'none' ? 'selected' : ''}>To nearest rupee</option><option value="none" ${i.round_mode === 'none' ? 'selected' : ''}>No rounding</option></select></label>
     <label class="f">Want an exact grand total?<span style="display:flex;gap:6px"><input type="number" step="any" min="0" id="inv-target" placeholder="e.g. 2000000"><button type="button" class="btn ghost sm" id="inv-target-go">Set</button></span></label></div>
    <div class="inset" id="inv-tot"></div></div></div>
   <label class="f" style="margin-top:12px">Message for admin (optional)<input name="message" placeholder="${['on_hold', 'rejected'].includes(i.status) ? 'e.g. Corrected the rate as asked' : 'e.g. 50% advance as agreed with client'}"></label>
   <div class="row" style="margin-top:12px"><button class="btn ghost" data-invsave="draft">Save draft</button><button class="btn" data-invsave="submit">Send to admin for approval</button></div></form>`;
  invCalc();
}

// all roles: one invoice with its full history
routes.invd = async ({ id }) => {
  const { invoice: i, log, tax_child } = await api('inv_get', { id });
  const acc = B.acc, admin = isAdmin(), seller = B.records || admin;
  const back = acc ? '#invoices' : '#myinv';
  const acts = [];
  if (i.status === 'issued') acts.push(invDl(i), `<a class="btn wa sm" href="invoice.php?id=${i.id}">💬 Send to client</a>`);
  const who = +i.requested_by || +i.owner_id;
  if (admin && who && who !== +B.me.id && ['issued', 'on_hold', 'rejected'].includes(i.status)) acts.push(waBtn(phoneOf(who), `Hi ${firstName(who)}, ${invKind(i).toLowerCase()} ${i.inv_no || ''} for ${i.company} is ${i.status === 'issued' ? 'APPROVED ✅ — you can download and send it' : i.status === 'on_hold' ? 'ON HOLD — details needed' : 'REJECTED — needs correction'}${i.reason ? ': ' + i.reason : ''}.\nOpen: ${crmLink('#invd-' + i.id)}`, 'Notify ' + (firstName(who) || 'sales')));
  if (acc && !admin && i.status === 'pending') acts.push(waBtn(adminPhone(), `Hi, ${invKind(i).toLowerCase()} for ${i.company} is ready for your approval.\nOpen: ${crmLink('#invappr')}`, 'Remind admin'));
  else if (i.status !== 'cancelled') acts.push(`<a class="btn ghost sm" href="invoice.php?id=${i.id}" target="_blank" rel="noopener">Preview</a>`);
  if (acc && INV_EDIT.includes(i.status)) acts.push(`<a class="btn sm" href="#inv-${i.id}">${i.status === 'requested' ? 'Prepare invoice' : 'Edit & correct'}</a>`);
  if (i.status === 'issued' && i.kind === 'proforma' && !tax_child) acts.push(acc ? `<button class="btn ghost sm" data-invconv="${i.id}">Make tax invoice</button>` : `<button class="btn ghost sm" data-invreqtax="${i.id}">Request tax invoice</button>`);
  if (tax_child) acts.push(`<a class="btn ghost sm" href="#invd-${tax_child}">Open tax invoice</a>`);
  const canReply = i.status !== 'cancelled' && i.status !== 'issued';
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="${back}">← ${acc ? 'Invoices' : 'My invoices'}</a></div><h1>${invKind(i)} ${esc(i.inv_no || '')} · ${esc(i.company)}</h1><p>${esc(i.expo || 'No order linked')} · dated ${fd(i.inv_date)}${+i.version ? ` · version ${i.version}` : ''}${i.requester ? ` · requested by ${esc(i.requester)}` : ''}</p></div><div class="row" style="align-items:center">${invPill(i)}${acts.join('')}</div></div>
  ${i.status === 'pending' && admin ? `<form class="panel" data-invdec="${i.id}" style="border:2px solid var(--warn)"><h2>Your decision</h2><label class="f">Reason / details needed (needed for hold or reject)<textarea name="reason" placeholder="e.g. Rate should be ₹4,50,000 · Add PO number"></textarea></label>
    <div class="row" style="margin-top:10px"><button class="btn" data-iact="approve">Approve</button><button class="btn ghost" data-iact="hold">Put on hold — ask for details</button><button class="btn danger" data-iact="reject">Reject — send back for correction</button></div></form>` : ''}
  ${['on_hold', 'rejected'].includes(i.status) ? `<div class="alert bad"><b>${i.status === 'on_hold' ? 'Admin needs more details' : 'Admin rejected it'}</b><span class="m">${esc(i.reason || '')}${acc ? ' — correct it and send again.' : ' — add the details below for accounts.'}</span></div>` : ''}
  ${i.status === 'requested' && !acc ? `<div class="alert"><b>Waiting for accounts</b><span class="m">Accounts will prepare it and send it to admin.</span></div>` : ''}
  ${i.status === 'pending' && !admin ? `<div class="alert warn"><b>Waiting for admin approval</b><span class="m">You will be able to download it once approved.</span></div>` : ''}
  ${i.status === 'issued' ? `<div class="alert" style="background:var(--ok-bg);color:var(--ok)"><b>Approved${i.decided_by ? ` by ${esc(i.decided_by)} on ${fd(i.decided_at)}` : ''}</b><span class="m">Download the PDF and send it to the customer on email or WhatsApp.</span></div>` : ''}
  <div class="grid g2">
   <div class="panel"><h2>${+i.version ? 'Version ' + i.version : 'Draft'}</h2>${i.request_note ? `<div class="inset" style="margin-bottom:10px"><b>Sales request:</b> ${esc(i.request_note)}</div>` : ''}${invLinesTable(i)}</div>
   <div class="panel"><h2>History & changes</h2>${invTimeline(log)}
    ${canReply ? `<form class="inset" data-invreply="${i.id}" style="margin-top:12px"><label class="f">Add details / comment<textarea name="text" required placeholder="${acc ? 'Note for sales and admin' : 'Details for accounts and admin'}"></textarea></label><div style="margin-top:8px"><button class="btn sm">Send</button></div></form>` : ''}
    ${i.status === 'issued' && i.kind === 'proforma' && !tax_child && (acc || seller) ? `<details style="margin-top:12px"><summary class="btn link">Needs a correction?</summary><form class="inset" data-invcorr="${i.id}" style="margin-top:8px"><label class="f">What should change? *<textarea name="reason" required></textarea></label><div class="sub">The proforma goes back ${acc ? 'to you to correct' : 'to accounts'} and then to admin again. The number stays the same.</div><div style="margin-top:8px"><button class="btn sm">${acc ? 'Reopen for correction' : 'Ask for correction'}</button></div></form></details>` : ''}
    ${(admin && i.status !== 'cancelled') || (acc && ['requested', 'draft'].includes(i.status)) ? `<details style="margin-top:12px"><summary class="btn link">Cancel this ${i.kind === 'tax' ? 'invoice' : 'proforma'}</summary><form class="inset" data-invcan="${i.id}" style="margin-top:8px"><label class="f">Reason *<input name="reason" required></label>${i.status === 'issued' && i.kind === 'tax' ? '<div class="sub">The sale and GST will be reversed in the books.</div>' : ''}<div style="margin-top:8px"><button class="btn danger sm">Cancel it</button></div></form></details>` : ''}
   </div></div>`;
};

// admin: invoices waiting for approval
routes.invappr = async () => {
  const d = await api('inv_list', { group: 'pending' }); B.inv_pending = d.counts.pending; renderNav('invappr');
  const det = await Promise.all(d.invoices.map(i => api('inv_get', { id: i.id })));
  view().innerHTML = `<div class="head"><div><h1>Invoice approvals</h1><p>Prepared by accounts. Approve to give the number — then accounts and sales can download it.</p></div><a class="btn ghost" href="#invoices">All invoices</a></div>
  ${det.length ? det.map(({ invoice: i, log }) => { const sub = [...log].reverse().find(l => l.action === 'submitted') || {}; return `<div class="panel"><div class="ph"><h3>${invKind(i)} · ${esc(i.company)} <span class="sub">· ${esc(i.expo || '')} · V${i.version}</span></h3><b class="num">${inr2(i.total)}</b></div>
    <div class="sub">Requested by ${esc(i.requester || '—')} · sent by ${esc(sub.by || '—')} on ${sub.at ? fd(sub.at) : '—'}</div>
    ${i.request_note ? `<div class="inset" style="margin-top:8px"><b>Sales request:</b> ${esc(i.request_note)}</div>` : ''}
    ${sub.note ? `<div class="inset" style="margin-top:8px"><b>Accounts says:</b> ${esc(sub.note)}</div>` : ''}
    ${sub.changes && sub.changes.length ? `<div class="inset" style="margin-top:8px"><b>Changed since last version:</b><br>${sub.changes.map(esc).join('<br>')}</div>` : ''}
    <div style="margin-top:10px">${invLinesTable(i)}</div>
    <form data-invdec="${i.id}" style="margin-top:10px"><label class="f">Reason / details needed (for hold or reject)<input name="reason"></label>
     <div class="row" style="margin-top:8px"><button class="btn" data-iact="approve">Approve</button><button class="btn ghost" data-iact="hold">Hold</button><button class="btn danger" data-iact="reject">Reject</button><a class="btn ghost sm" href="invoice.php?id=${i.id}" target="_blank" rel="noopener">Preview</a><a class="btn link" href="#invd-${i.id}">Full history</a></div></form></div>`; }).join('') : `<div class="panel">${blank('Nothing waiting for approval.')}</div>`}`;
};

// sales: request invoices and download approved ones
routes.myinv = async () => {
  const d = await api('inv_mine'); B.inv_attention = d.invoices.filter(i => ['on_hold', 'rejected'].includes(i.status)).length; renderNav('myinv');
  const pre = C.invreq || {};
  view().innerHTML = `<div class="head"><div><h1>My invoices</h1><p>Ask accounts for a proforma or tax invoice. Once admin approves, download it here and send it to the customer.</p></div></div>
  <form class="panel" id="invreqf"><h2>Request an invoice</h2><div class="grid g3">
   <label class="f">Type *<select name="kind"><option value="proforma">Proforma invoice</option><option value="tax">Tax invoice</option></select></label>
   <label class="f">Order<select name="project_id"><option value="">— pick order —</option>${d.orders.map(o => `<option value="${o.id}" ${+pre.project_id === +o.id ? 'selected' : ''}>${esc(o.company + ' · ' + o.expo)}</option>`).join('')}</select></label>
   <label class="f">or Client (if no order)<select name="client_id"><option value="">—</option>${d.clients.map(c => `<option value="${c.id}">${esc(c.company)}</option>`).join('')}</select></label></div>
   <label class="f" style="margin-top:10px">What should be billed? *<textarea name="note" required placeholder="e.g. 50% advance of agreed amount · client GST no. · PO reference · any special terms"></textarea></label>
   <div style="margin-top:10px"><button class="btn">Send to accounts</button></div></form>
  <div class="panel"><h2>My requests & invoices</h2>${d.invoices.length ? `<div class="tw"><table><tr><th>Number</th><th>Type</th><th>Client · expo</th><th class="r">Total</th><th>Status</th><th></th></tr>
   ${d.invoices.map(i => `<tr class="click" data-go="invd-${i.id}"><td class="num"><b>${esc(i.inv_no || '—')}</b></td><td>${invKind(i)}</td><td>${esc(i.company)}<div class="sub">${esc(i.expo || '')}</div></td><td class="r num">${+i.total ? inr2(i.total) : '—'}</td><td>${invPill(i)}</td>
    <td class="r" style="white-space:nowrap">${i.status === 'issued' ? invDl(i) : ''}<a class="btn ghost sm" href="#invd-${i.id}">Details</a></td></tr>`).join('')}</table></div>` : blank('No invoice requests yet.')}</div>`;
};
function invAlert() { const n = B.inv_attention; if (!n) return; const w = $('.welcome'); if (w) w.insertAdjacentHTML('afterend', `<div class="alert warn"><b>${n} invoice${n > 1 ? 's need' : ' needs'} your attention</b><span class="m">Admin put it on hold or rejected it. <a href="#myinv">Open my invoices →</a></span></div>`); }

function billOpts(m, cid, sel) {
  const c = (m.clients || []).find(x => +x.id === +cid); if (!c) return '<option value="">— pick the client first —</option>';
  const st = g => GST_STATES[String(g || '').slice(0, 2)] || '', lab = (n, g) => `${esc(n)}${g ? ' · ' + esc(g) + (st(g) ? ' (' + esc(st(g)) + ')' : '') : ' · no GST'}`;
  return `<option value="" data-st="${esc(st(c.gst_no))}">${lab(c.company, c.gst_no)}</option>` + (m.client_gsts || []).filter(g => +g.client_id === +c.id).map(g => `<option value="${g.id}" data-st="${esc(st(g.gstin) || g.state || '')}" ${+sel === +g.id ? 'selected' : ''}>${lab(g.legal_name, g.gstin)}</option>`).join('');
}
function invCapture() { const f = $('#invform'); if (!f) return; const g = k => f.querySelector(`[name=${k}]`).value; Object.assign(C.inv, { inv_date: g('inv_date'), project_id: g('project_id'), client_id: g('client_id'), bill_gst_id: g('bill_gst_id'), place_state: g('place_state'), gst_mode: g('gst_mode'), gst_rate: g('gst_rate'), discount: g('discount'), round_mode: g('round_mode'), notes: g('notes'), lines: invLines() }); }
function invLines() { return [...document.querySelectorAll('#invlines tr')].slice(1).map(tr => { const g = k => tr.querySelector(`[data-il="${k}"]`); return { desc: g('desc').value, sac: g('sac').value, qty: g('qty').value, rate: g('rate').value, tax: g('tax').checked ? 1 : 0 }; }); }
function invBillState() { const o = $('#inv-bill')?.selectedOptions[0], ps = document.querySelector('#invform [name=place_state]'); if (o && o.dataset.st && ps) { ps.value = o.dataset.st; const gm = document.querySelector('#invform [name=gst_mode]'); if (gm) delete gm.dataset.touched; invCalc(); } }
function invCalc() {
  const box = $('#inv-tot'); if (!box) return;
  const rate = +document.querySelector('#invform [name=gst_rate]').value || 0, st = (document.querySelector('#invform [name=place_state]').value || '').trim().toLowerCase();
  const gm = document.querySelector('#invform [name=gst_mode]'), autoIgst = !!st && st !== String((C.am?.company?.state) || '').trim().toLowerCase();
  if (gm && !gm.dataset.touched) gm.value = autoIgst ? 'igst' : 'cgst_sgst';
  const igst = gm ? gm.value === 'igst' : autoIgst;
  let tx = 0, non = 0; [...document.querySelectorAll('#invlines tr')].slice(1).forEach((tr, k) => { const l = invLines()[k]; const a = (+l.qty || 0) * (+l.rate || 0); tr.querySelector('[data-ilamt]').textContent = inr2(a); l.tax ? tx += a : non += a; });
  const r2 = v => Math.round(v * 100) / 100, sub = r2(tx + non), disc = Math.max(0, +document.querySelector('#invform [name=discount]').value || 0), noRound = document.querySelector('#invform [name=round_mode]').value === 'none';
  C.invT = { tx0: tx, non0: non, rate };
  if (tx > 0) tx = r2(tx - disc); else non = r2(non - disc);
  const g = r2(tx * rate / 100), pre = r2(tx + non + g), ro = noRound ? 0 : r2(Math.round(pre) - pre), total = r2(pre + ro);
  box.innerHTML = `<div class="sum">${disc ? `<div class="l"><span>Total</span><span class="num">${inr2(sub)}</span></div><div class="l"><span>Less: discount</span><span class="num">− ${inr2(disc)}</span></div>` : ''}${disc && (tx < 0 || non < 0) ? '<div class="alert bad"><b>Discount is more than the amount</b></div>' : ''}<div class="l"><span>Taxable value</span><span class="num">${inr2(tx)}</span></div>${non ? `<div class="l"><span>Without GST</span><span class="num">${inr2(non)}</span></div>` : ''}
   ${igst ? `<div class="l"><span>IGST ${rate}%</span><span class="num">${inr2(g)}</span></div>` : `<div class="l"><span>CGST ${rate / 2}%</span><span class="num">${inr2(Math.round(g * 50) / 100)}</span></div><div class="l"><span>SGST ${rate / 2}%</span><span class="num">${inr2(g - Math.round(g * 50) / 100)}</span></div>`}
   ${ro ? `<div class="l"><span>Round off</span><span class="num">${ro < 0 ? '− ' : '+ '}${inr2(Math.abs(ro))}</span></div>` : ''}
   <div class="l tot big"><span>Grand total</span><span class="num">${inr2(total)}</span></div><div class="sub">${igst ? 'IGST' : 'CGST + SGST'}${igst !== autoIgst ? ' — chosen by you (place of supply suggests ' + (autoIgst ? 'IGST' : 'CGST + SGST') + ')' : ''}</div></div>`;
}

// ---------- expense approvals (accounts) ----------
const CLAIM_ST = { submitted: ['p-pending', 'waiting for accounts'], on_hold: ['p-quoted', 'more details needed'], approved: ['p-ok', 'approved'], rejected: ['p-bad', 'rejected'] };
const claimPill = c => `<span class="pill ${CLAIM_ST[c.status][0]}">${CLAIM_ST[c.status][1]}</span>`;
const claimThread = c => c.notes.filter(n => n.text).map(n => `<div class="sub" style="margin-top:4px"><b>${esc(n.by)}</b> · ${fd(n.at)} ${String(n.at).slice(11, 16)} · ${esc({ hold: 'asked for details', reply: 'replied', rejected: 'rejected', approved: 'approved', resubmitted: 'sent again' }[n.kind] || n.kind)}: ${esc(n.text)}</div>`).join('');
routes.claims = async () => {
  const f = C.clf || (C.clf = { status: 'submitted', q: '' });
  const [d, m] = await Promise.all([api('acc_claims', f), accMeta()]); B.claims_waiting = d.counts.submitted; renderNav('claims');
  const money = moneyOf(m);
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#acc">← Accounts</a></div><h1>Expense approvals</h1><p>Claims from sales and production. Approving posts the expense to the books.</p></div><a class="btn ghost" href="acc_export.php?r=claims&from=${m.company.books_from || ''}&to=${B.today}">⬇ Export claims</a></div>
  <div class="tabs" style="background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0 8px">${[['submitted', 'Waiting'], ['on_hold', 'On hold'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['all', 'All']].map(([k, l]) => `<a href="#claims" data-clt="${k}" class="${f.status === k ? 'on' : ''}">${l}${d.counts[k] ? ` <span class="badge" style="${k === 'submitted' ? '' : 'background:var(--navy-soft);color:var(--navy)'}">${d.counts[k]}</span>` : ''}</a>`).join('')}</div>
  ${d.claims.length ? d.claims.map(c => `<div class="panel"${c.dups && c.dups.length ? ' style="border-color:#e5484d"' : ''}><div class="ph"><h3>${esc(c.particular)} <span class="sub">· ${esc(c.category || '')}</span></h3><div class="row" style="gap:6px">${c.dups && c.dups.length ? '<span class="pill" style="background:#e5484d;color:#fff">Possible duplicate</span>' : ''}${claimPill(c)}</div></div>${dupTag(c.dups)}
    <div class="grid g3 sub"><div><b>Employee</b><br>${esc(c.user_name)} · ${esc(c.department)}</div><div><b>Date of expense</b><br>${fd(c.edate)}</div><div><b>Order</b><br>${c.expo ? esc(c.company + ' · ' + c.expo) : '—'}</div>
     <div><b>Unit rate × qty</b><br>${inr2(c.rate)} × ${num(c.qty)} = ${inr2(c.total)}</div><div><b>GST</b><br>${inr2(c.gst)}</div><div><b>Grand total</b><br><span style="font-size:15px;color:var(--ink)"><b>${inr2(c.grand)}</b></span></div></div>
    ${c.note ? `<p class="sub"><b>Note:</b> ${esc(c.note)}</p>` : ''}<div class="row" style="margin-top:8px"><span class="sub">Bill / proof:</span>${fileChips(c.files)}</div>${claimThread(c)}
    ${['submitted', 'on_hold'].includes(c.status) ? `<form class="inset" data-cdec="${c.id}" style="margin-top:12px"><div class="grid g3">
      <label class="f">Book under (expense head)<select name="account_id">${accOpts(expOf(m), d.cat_acc[c.category] || d.cat_acc.Other)}</select></label>
      <label class="f">Pay / reimburse<select name="pay_from"><option value="staff">Owe to ${esc(c.user_name)} (reimburse later)</option>${money.map(a => `<option value="${a.id}">Already paid from ${esc(a.name)}</option>`).join('')}</select></label>
      ${+c.gst ? `<label class="row f" style="align-self:end;gap:6px"><input type="checkbox" name="gst_credit" value="1"> Claim GST credit <select name="gst_mode" style="max-width:130px"><option value="cgst_sgst">CGST+SGST</option><option value="igst">IGST</option></select></label>` : ''}
      <label class="f wide">Reason / note <span class="sub" style="font-weight:400">(needed to reject or hold)</span><input name="reason"></label></div>
      <div class="row" style="margin-top:8px"><button class="btn sm" data-cact="approve">Approve & post</button><button class="btn ghost sm" data-cact="hold">Hold — ask for details</button><button class="btn danger sm" data-cact="reject">Reject</button></div></form>` : ''}
    ${c.status === 'approved' && c.journal_id ? `<div class="sub" style="margin-top:8px">Posted: <a href="#jv-${c.journal_id}">open voucher</a> · approved by ${esc(c.decided_by)} on ${fd(c.decided_at)}</div>` : ''}
    ${isAdmin() ? `<div class="row" style="margin-top:10px"><button class="btn ghost sm" data-caedit="${c.id}">Edit</button><button class="btn link" data-cadel="${c.id}" data-st="${c.status}">Delete</button></div>
     ${+C.caEdit === +c.id ? `<form class="inset" data-casave="${c.id}" style="margin-top:8px"><div class="grid g3">
      <label class="f wide">Particular *<input name="particular" required value="${esc(c.particular)}"></label><label class="f">Date *<input type="date" name="edate" required value="${c.edate}"></label>
      <label class="f">Category<select name="category">${Object.keys(m.claim_cats).map(k => `<option ${k === c.category ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></label>
      <label class="f">Unit rate *<input type="number" step="any" name="rate" required value="${num(c.rate)}"></label><label class="f">Qty<input type="number" step="any" name="qty" value="${num(c.qty)}"></label><label class="f">GST (₹)<input type="number" step="any" name="gst" value="${num(c.gst)}"></label>
      <label class="f">Order<select name="project_id">${projOpts(m, c.project_id)}</select></label><label class="f wide">Note<input name="note" value="${esc(c.note || '')}"></label></div>
      ${c.status === 'approved' ? '<div class="sub" style="margin-top:6px">Already in the books — the old voucher is reversed and a corrected one is posted automatically.</div>' : ''}
      <div class="row" style="margin-top:8px"><button class="btn sm">Save changes</button><button type="button" class="btn link" data-caedit="0">Close</button></div></form>` : ''}` : ''}</div>`).join('')
  : `<div class="panel">${blank('Nothing here.')}</div>`}`;
};

// ---------- post CRM entries ----------
routes.topost = async () => {
  const [d, m] = await Promise.all([api('acc_inbox'), accMeta()]); const money = moneyOf(m);
  const def = mode => (money.find(a => a.sub === (mode === 'Bank' || mode === 'UPI' || mode === 'Cheque' ? 'bank' : 'cash')) || money[0] || {}).id;
  const row = (t, x, who, cat) => `<tr><td class="num">${fd(x.pdate || x.edate)}</td><td>${esc(x.company)}<div class="sub">${esc(x.expo)}</div></td><td>${esc(who)}${x.dups && x.dups.length ? dupTag(x.dups) : ''}</td><td class="r num">${inr2(x.amount)}</td><td>${esc(x.mode || x.category || '')}</td>
    <td><select data-pm="${t}:${x.id}">${accOpts(money, def(x.mode))}${t !== 'cpay' ? partnerOpts(m) : ''}</select></td><td>${cat ? `<select data-pa="${t}:${x.id}">${accOpts(expOf(m), cat)}</select>` : ''}</td>
    <td class="r" style="white-space:nowrap"><button class="btn sm" data-post="${t}:${x.id}">Post</button><button class="btn link" data-postskip="${t}:${x.id}" title="Already entered in the books another way">Skip</button></td></tr>`;
  const sec = (title, list, head, fn) => `<div class="panel"><h2>${title} <span class="sub">(${list.length})</span></h2>${list.length ? `<div class="tw"><table><tr><th>Date</th><th>Client · expo</th><th>${head}</th><th class="r">Amount</th><th>Mode</th><th>Bank / cash</th><th>Expense head</th><th></th></tr>${list.map(fn).join('')}</table></div>` : '<div class="sub">Nothing to post.</div>'}</div>`;
  const fab = m.accounts.find(a => a.sub === 'fab')?.id, sub2 = { Flight: 'exp_travel', Train: 'exp_travel', Hotel: 'exp_hotel', Commute: 'exp_local', Food: 'exp_food', Courier: 'exp_courier' };
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#acc">← Accounts</a></div><h1>Post from orders</h1><p>Payments and expenses that sales recorded inside orders (from ${fd(d.books_from)}). Check each one and post it to the books.</p></div></div>
   ${sec('Received from clients', d.cpay, 'From', x => row('cpay', x, x.company, null))}
   ${sec('Paid to vendors', d.vpay, 'Vendor', x => row('vpay', x, x.vendor || '—', fab))}
   ${sec('Order expenses', d.pexp, 'Details', x => row('pexp', x, x.description || x.category, m.accounts.find(a => a.sub === (sub2[x.category] || 'exp_misc'))?.id))}`;
};

// ---------- books & reports ----------
const REPORTS = [['daybook', 'Day book'], ['ledger', 'Ledger'], ['cash', 'Cash book'], ['bank', 'Bank book'], ['petty', 'Petty cash'], ['trial', 'Trial balance'], ['pl', 'Profit & loss'], ['bs', 'Balance sheet'], ['gst', 'GST & TDS'], ['expenses', 'Expenses'], ['salary', 'Salary register'], ['parties', 'Outstanding'], ['claims', 'Expense claims']];
routes.books = async ({ id, tab }) => {
  const m = await accMeta(); const hashTab = location.hash.split('-')[1];
  const r = REPORTS.some(x => x[0] === hashTab) ? hashTab : (C.br || 'daybook'); C.br = r;
  const f = C.bf = Object.assign({ from: m.company.books_from || B.today.slice(0, 4) + '-04-01', to: B.today, account_id: '' }, C.bf || {});
  const asOf = ['trial', 'bs', 'parties'].includes(r), pick = r === 'ledger' ? m.accounts : ['bank', 'cash', 'petty'].includes(r) ? m.accounts.filter(a => a.sub === r) : null;
  if (pick && !pick.some(a => +a.id === +f.account_id)) f.account_id = pick[0]?.id || '';
  let rep, err = '';
  try { rep = (await api('acc_report', { r, ...f })).report; } catch (e) { err = e.message; }
  const qs = new URLSearchParams({ r, ...f }).toString();
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#acc">← Accounts</a></div><h1>Books & reports</h1></div>${rep ? `<a class="btn" href="acc_export.php?${qs}">⬇ Export to Excel</a>` : ''}</div>
  <div class="panel" style="padding-top:4px"><div class="tabs">${REPORTS.map(([k, l]) => `<a href="#books-${k}" class="${r === k ? 'on' : ''}">${l}</a>`).join('')}</div>
   <form class="row" id="bookf" style="align-items:flex-end;padding-top:14px">${pick ? `<label class="f" style="min-width:260px">${r === 'bank' ? 'Bank account' : r === 'ledger' ? 'Account' : 'Cash account'}<select name="account_id">${accOpts(pick, f.account_id)}</select></label>` : ''}
    ${asOf ? '' : `<label class="f">From<input type="date" name="from" value="${f.from}"></label>`}<label class="f">${asOf ? 'As on' : 'To'}<input type="date" name="to" value="${f.to}"></label><button class="btn ghost">Show</button></form></div>
  ${err ? `<div class="alert bad"><span class="m">${esc(err)}</span></div>` : `<div class="panel"><h2>${esc(rep.title)}</h2><div class="tw"><table class="rep"><tr>${rep.cols.map((c, i) => `<th class="${rep.num.includes(i) ? 'r' : ''}">${esc(c)}</th>`).join('')}</tr>
   ${rep.rows.map(x => `<tr class="${x.k.startsWith('j') ? 'click' : ''} rk-${x.k}" ${x.k.startsWith('j') ? `data-go="jv-${x.k.slice(1)}"` : ''}>${x.c.map((v, i) => `<td class="${rep.num.includes(i) ? 'r num' : /Dr$|Cr$|^0\.00$/.test(String(v)) ? 'r num' : ''}">${rep.num.includes(i) && v !== '' ? inr2(v) : esc(/^\d{4}-\d{2}-\d{2}$/.test(v) ? fd(v) : v)}</td>`).join('')}</tr>`).join('')}</table></div></div>`}`;
  $('#bookf').onsubmit = e => { e.preventDefault(); Object.assign(C.bf, Object.fromEntries(new FormData(e.target))); refresh(); };
};

// ---------- chart of accounts ----------
const SUBL = { bank: 'Bank', cash: 'Cash', petty: 'Petty cash', debtor: 'Client', creditor: 'Vendor', employee: 'Staff', gst_in_c: 'Input GST', gst_in_s: 'Input GST', gst_in_i: 'Input GST', gst_out_c: 'Output GST', gst_out_s: 'Output GST', gst_out_i: 'Output GST', tds_in: 'TDS', tds_out: 'TDS' };
routes.coa = async () => {
  const d = await api('acc_accounts'); const ed = C.coaEdit ? d.accounts.find(a => +a.id === +C.coaEdit) : null;
  const grp = { asset: 'Assets', liability: 'Liabilities', equity: 'Capital', income: 'Income', expense: 'Expenses' };
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#acc">← Accounts</a></div><h1>Chart of accounts</h1><p>Set opening balances here when you start. Client, vendor and staff accounts are created automatically.</p></div></div>
  ${ed ? `<form class="panel" id="coaform"><h3>Edit ${esc(ed.name)}</h3><div class="grid g3"><label class="f">Name *<input name="name" required value="${esc(ed.name)}"></label><label class="f">Code<input name="code" value="${esc(ed.code || '')}"></label>
    <label class="f">Opening balance (₹)<input type="number" step="any" name="opening" value="${Math.abs(+ed.opening) || ''}"></label><label class="f">Side<select name="opening_side"><option value="dr" ${+ed.opening >= 0 ? 'selected' : ''}>Debit</option><option value="cr" ${+ed.opening < 0 ? 'selected' : ''}>Credit</option></select></label>
    <label class="row f" style="align-self:end;gap:6px"><input type="checkbox" name="active" value="1" ${+ed.active ? 'checked' : ''}> Active</label></div><div class="row" style="margin-top:10px"><button class="btn">Save</button><button type="button" class="btn ghost" id="coa-cancel">Cancel</button></div></form>` : ''}
  <form class="panel" id="coanew"><h3>Add account</h3><div class="grid g3"><label class="f">Name *<input name="name" required placeholder="e.g. HDFC Bank, Office cleaning"></label><label class="f">Code<input name="code"></label>
   <label class="f">Type *<select name="type">${Object.entries(grp).map(([k, l]) => `<option value="${k}" ${k === 'expense' ? 'selected' : ''}>${l}</option>`).join('')}</select></label><label class="f">If asset: kind<select name="sub"><option value="">Normal</option><option value="bank">Bank account</option><option value="cash">Cash</option><option value="petty">Petty cash</option></select></label>
   <label class="f">Opening balance (₹)<input type="number" step="any" name="opening"></label><label class="f">Side<select name="opening_side"><option value="dr">Debit</option><option value="cr">Credit</option></select></label></div><div style="margin-top:10px"><button class="btn ghost">+ Add account</button></div></form>
  ${Object.entries(grp).map(([t, l]) => { const list = d.accounts.filter(a => a.type === t); return list.length ? `<div class="panel"><h2>${l}</h2><div class="tw"><table><tr><th>Code</th><th>Account</th><th>Kind</th><th class="r">Opening</th><th class="r">Balance today</th><th></th></tr>
   ${list.map(a => `<tr class="click" data-go="books-ledger" data-acc="${a.id}"><td class="num">${esc(a.code || '')}</td><td><b>${esc(a.name)}</b>${+a.active ? '' : ' <span class="sub">(inactive)</span>'}</td><td class="sub">${esc(SUBL[a.sub] || '')}</td><td class="r num">${+a.opening ? inr2(Math.abs(a.opening)) + (a.opening > 0 ? ' Dr' : ' Cr') : ''}</td><td class="r num">${+a.balance ? inr2(Math.abs(a.balance)) + (a.balance > 0 ? ' Dr' : ' Cr') : '—'}</td><td class="r"><button class="btn link" data-coaedit="${a.id}">Edit</button></td></tr>`).join('')}</table></div></div>` : ''; }).join('')}`;
};
// ---------- PAYROLL: monthly salary sheet (one click posts to the books) + each employee's salary history ----------
const ymLabel = ym => ym ? `${MON[+ym.slice(5, 7) - 1]} ${ym.slice(0, 4)}` : '';
const PAY_KIND = { joining: 'Joining salary', increment: 'Increment', promotion: 'Promotion', revision: 'Revision' };
routes.payroll = async () => {
  const ym = C.paym || B.today.slice(0, 7); C.paym = ym;
  const d = await api('acc_pay_sheet', { month: ym }); C.pay = d;
  const open = d.rows.filter(r => !r.posted && r.monthly > 0), done = d.rows.filter(r => r.posted), none = d.rows.filter(r => !r.posted && !(r.monthly > 0) && +r.active);
  const I = (r, k, v, extra = '') => `<input type="number" step="any" min="0" data-pr="${r.id}:${k}" value="${v === 0 || v === '' ? (k === 'fixed' ? 0 : '') : v}" style="width:100%;min-width:84px" ${extra}>`;
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#acc">← Accounts</a></div><h1>Payroll & salaries</h1><p>Check the sheet, then post every salary to the books in one click. Click a name to see their salary history, increments and bonuses.</p></div>
   <div class="row" style="align-items:flex-end"><label class="f">Salary month<input type="month" id="pay-m" value="${ym}"></label></div></div>
  ${open.length ? `<form class="panel" id="payf"><div class="ph"><h2>${ymLabel(ym)} — to be paid</h2><span class="sub">${d.days} days in the month</span></div>
   <div class="tw"><table class="paytab"><tr><th><input type="checkbox" id="pay-all" checked aria-label="Select all"></th><th>Employee</th><th class="r">Salary for the month</th><th class="r">Unpaid leave (days)</th><th class="r">Leave deduction</th><th class="r">Bonus</th><th class="r">Incentive</th><th class="r">Deductions <span class="sub">PF / ESI / advance</span></th><th class="r">TDS</th><th class="r">Net pay</th></tr>
   ${open.map(r => { const lop = Math.round(r.per_day * r.unpaid); return `<tr data-prow="${r.id}"><td><input type="checkbox" data-prsel="${r.id}" checked aria-label="Pay ${esc(r.name)}"></td>
    <td><a href="#payemp-${r.id}"><b>${esc(r.name)}</b></a><div class="sub">${esc(r.department)} · ${inr(r.monthly)}/month</div>${r.note ? `<div class="sub">${esc(r.note)}</div>` : ''}${r.absent ? `<div class="sub" style="color:var(--warn,#b26a00)">${r.absent} day(s) absent without leave</div>` : ''}${r.paid_extra ? `<div class="sub">Bonus/incentive already paid this month: ${inr(r.paid_extra)}</div>` : ''}</td>
    <td>${I(r, 'fixed', r.fixed)}</td><td>${I(r, 'lop_days', r.unpaid || '', `data-perday="${r.per_day}"`)}</td><td>${I(r, 'lop_amt', lop || '')}</td><td>${I(r, 'bonus', '')}</td><td>${I(r, 'incentive', '')}</td>
    <td>${I(r, 'deductions', '')}<input data-pr="${r.id}:deduction_note" placeholder="details" style="width:100%;margin-top:4px"></td><td>${I(r, 'tds', '')}</td><td class="r num"><b data-prnet="${r.id}"></b></td></tr>`; }).join('')}
   <tr class="tot"><td></td><td><b>Total</b></td><td colspan="7"></td><td class="r num"><b id="pay-tot"></b></td></tr></table></div>
   <div class="grid g3" style="margin-top:12px"><label class="f">Paid on *<input type="date" name="date" required value="${B.today}"></label><label class="f">Paid from *<select name="paid_from" required>${accOpts(d.money)}</select></label>
    <div style="align-self:end"><button class="btn" id="pay-post">Post salaries to books</button></div></div>
   <p class="sub">Each person gets a Salary voucher (SV) in the books: salary and leave deduction go to “Salaries & wages”, bonus and incentive to “Bonus & incentives”, deductions to “Salary deductions payable”, TDS to “TDS payable”.</p></form>`
   : `<div class="panel">${blank(done.length ? `All salaries for ${ymLabel(ym)} are posted.` : `No salaries to pay for ${ymLabel(ym)}. Set each person's monthly salary first (click their name below).`)}</div>`}
  ${done.length ? `<div class="panel"><h2>${ymLabel(ym)} — posted</h2><div class="tw"><table><tr><th>Employee</th><th class="r">Salary</th><th class="r">Leave deduction</th><th class="r">Bonus + incentive</th><th class="r">Deductions</th><th class="r">Net paid</th><th>Paid on</th><th>Voucher</th></tr>
   ${done.map(r => { const p = r.posted; return `<tr><td><a href="#payemp-${r.id}"><b>${esc(r.name)}</b></a></td><td class="r num">${inr2(p.fixed ?? p.gross)}</td><td class="r num">${+p.lop_amt ? inr2(p.lop_amt) + `<div class="sub">${num(p.lop_days)} day(s)</div>` : '—'}</td><td class="r num">${+p.bonus + +p.incentive ? inr2(+p.bonus + +p.incentive) : '—'}</td><td class="r num">${+p.deductions ? inr2(p.deductions) : '—'}</td><td class="r num"><b>${inr2(p.net)}</b></td><td class="num">${fd(p.paid_on)}</td><td>${p.journal_id ? `<a href="#jv-${p.journal_id}">${esc(p.vno || 'open')}</a>` : ''}</td></tr>`; }).join('')}
   <tr class="tot"><td><b>Total</b></td><td colspan="4"></td><td class="r num"><b>${inr2(done.reduce((a, r) => a + +r.posted.net, 0))}</b></td><td colspan="2"></td></tr></table></div>
   <p class="sub">To correct a posted salary, open its voucher and reverse it — the person then comes back on the sheet.</p></div>` : ''}
  ${none.length ? `<div class="panel"><h2>No salary set yet</h2><p class="sub" style="margin-top:0">Click a name to enter the joining salary.</p><div class="row" style="flex-wrap:wrap">${none.map(r => `<a class="chip" href="#payemp-${r.id}"><span>${esc(r.name)}</span></a>`).join('')}</div></div>` : ''}`;
  $('#pay-m').onchange = e => { if (e.target.value) { C.paym = e.target.value; refresh(); } };
  const f = $('#payf'); if (!f) return;
  const v = (id, k) => +(f.querySelector(`[data-pr="${id}:${k}"]`)?.value || 0);
  const calc = () => { let t = 0; open.forEach(r => { const net = v(r.id, 'fixed') - v(r.id, 'lop_amt') + v(r.id, 'bonus') + v(r.id, 'incentive') - v(r.id, 'deductions') - v(r.id, 'tds'); const on = f.querySelector(`[data-prsel="${r.id}"]`).checked;
    const b = f.querySelector(`[data-prnet="${r.id}"]`); b.textContent = inr2(net); b.style.color = net < 0 ? 'var(--bad,#c0392b)' : ''; f.querySelector(`[data-prow="${r.id}"]`).style.opacity = on ? '' : '.45'; if (on) t += net; });
    $('#pay-tot').textContent = inr2(t); const n = open.filter(r => f.querySelector(`[data-prsel="${r.id}"]`).checked).length; $('#pay-post').textContent = n ? `Post ${n} salar${n > 1 ? 'ies' : 'y'} to books (${inr2(t)})` : 'Tick at least one person'; $('#pay-post').disabled = !n; };
  f.addEventListener('input', e => { const ds = e.target.dataset.pr; if (ds && ds.endsWith(':lop_days')) { const id = ds.split(':')[0]; f.querySelector(`[data-pr="${id}:lop_amt"]`).value = Math.round(+e.target.dataset.perday * (+e.target.value || 0)) || ''; } calc(); });
  f.addEventListener('change', e => { if (e.target.id === 'pay-all') { f.querySelectorAll('[data-prsel]').forEach(c => c.checked = e.target.checked); } calc(); });
  calc();
  f.onsubmit = async e => {
    e.preventDefault(); const fm = new FormData(f);
    const rows = open.filter(r => f.querySelector(`[data-prsel="${r.id}"]`).checked).map(r => { const o = { user_id: r.id }; ['fixed', 'lop_days', 'lop_amt', 'bonus', 'incentive', 'deductions', 'tds', 'deduction_note'].forEach(k => o[k] = f.querySelector(`[data-pr="${r.id}:${k}"]`).value); return o; });
    if (!confirm(`Post ${rows.length} salar${rows.length > 1 ? 'ies' : 'y'} for ${ymLabel(ym)} to the books, paid on ${fd(fm.get('date'))}?`)) return;
    $('#pay-post').disabled = true;
    const r = await act(() => api('acc_pay_post', { month: ym, date: fm.get('date'), paid_from: fm.get('paid_from'), rows })).catch(() => null);
    if (r) { toast(`${r.posted} salar${r.posted > 1 ? 'ies' : 'y'} posted · ${inr2(r.total)}${r.skipped.length ? ' · skipped: ' + r.skipped.join(', ') : ''}`); refresh(); } else $('#pay-post').disabled = false;
  };
};

routes.payemp = async ({ id }) => {
  const d = await api('acc_pay_emp', { id }); const u = d.user, ed = C.payRate ? d.rates.find(r => +r.id === +C.payRate) : null;
  const act0 = d.paid.filter(p => !p.reversed_by), fy = act0.filter(p => p.month >= d.fy_from);
  const sum = (list, f) => list.reduce((a, p) => a + f(p), 0);
  const extras = act0.filter(p => +p.bonus > 0 || +p.incentive > 0);
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#payroll">← Payroll</a></div><h1>${esc(u.name)}</h1><p>${esc(u.designation || '')}${u.designation ? ' · ' : ''}${esc(u.department)} · joined ${fd(u.joined_on)}${+u.active ? '' : ' · <span class="pill p-off">disabled</span>'}</p></div>${isAdmin() ? `<a class="btn ghost" href="#team" id="pe-team">Edit joining date</a>` : ''}</div>
  <div class="kpis"><div class="kpi hl"><span>Current monthly salary</span><b>${d.current ? inr(d.current) : '—'}</b></div><div class="kpi"><span>Paid this financial year</span><b>${inr(sum(fy, p => +p.net))}</b><small>net, after deductions</small></div>
   <div class="kpi"><span>Bonus & incentive this year</span><b>${inr(sum(fy, p => +p.bonus + +p.incentive))}</b></div><div class="kpi"><span>With us since</span><b>${(() => { const a = new Date(u.joined_on + 'T00:00:00'), b = new Date(B.today + 'T00:00:00'); let m = (b.getFullYear() - a.getFullYear()) * 12 + b.getMonth() - a.getMonth(); if (b.getDate() < a.getDate()) m--; m = Math.max(0, m); return m >= 12 ? `${Math.floor(m / 12)} yr ${m % 12} mo` : `${m} month${m === 1 ? '' : 's'}`; })()}</b></div></div>
  <div class="grid">
   <div class="panel"><h2>Salary & increments</h2>${d.rates.length ? `<div class="tw"><table><tr><th>From</th><th class="r">Monthly salary</th><th class="r">Change</th><th>Type</th><th>Note</th><th></th></tr>${d.rates.map(r => `<tr><td class="num">${ymLabel(r.eff_month)}</td><td class="r num"><b>${inr(r.monthly)}</b></td><td class="r num">${r.change === null ? '—' : `${r.change >= 0 ? '+' : '−'}${inr(Math.abs(r.change))}<div class="sub">${r.pct >= 0 ? '+' : ''}${r.pct}%</div>`}</td><td>${esc(PAY_KIND[r.kind] || r.kind)}</td><td class="sub">${esc(r.note || '')}${r.by ? `<div>by ${esc(r.by)}</div>` : ''}</td><td class="r" style="white-space:nowrap"><button class="btn link" data-preedit="${r.id}">Edit</button> <button class="btn link" data-predel="${r.id}" aria-label="Remove">✕</button></td></tr>`).join('')}</table></div>` : '<div class="sub">No salary entered yet. Add the joining salary below.</div>'}
    <form class="grid g3 inset" id="pr-form" style="margin-top:12px"><input type="hidden" name="id" value="${ed ? ed.id : ''}"><label class="f">Type<select name="kind">${Object.entries(PAY_KIND).map(([k, l]) => `<option value="${k}" ${(ed ? ed.kind : d.rates.length ? 'increment' : 'joining') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
     <label class="f">Applies from month *<input type="month" name="eff_month" required value="${ed ? ed.eff_month : d.rates.length ? B.today.slice(0, 7) : (u.joined_on || B.today).slice(0, 7)}"></label><label class="f">New monthly salary (₹) *<input type="number" step="any" min="1" name="monthly" required value="${ed ? num(ed.monthly) : ''}"></label>
     <label class="f wide">Note<input name="note" placeholder="e.g. Annual increment, promoted to Senior Designer" value="${esc(ed?.note || '')}"></label><div class="row" style="align-self:end"><button class="btn sm">${ed ? 'Save changes' : d.rates.length ? '+ Add increment' : '+ Add joining salary'}</button>${ed ? '<button type="button" class="btn link" id="pr-cancel">Cancel</button>' : ''}</div></form></div>
   <form class="panel" id="px-form"><h2>Pay a bonus or incentive now</h2><p class="sub" style="margin-top:0">For a bonus or incentive paid on its own. To pay it with the salary, type it on the monthly sheet instead.</p>
    <div class="grid g3"><label class="f">Type<select name="kind"><option value="bonus">Bonus</option><option value="incentive">Incentive</option></select></label><label class="f">Amount (₹) *<input type="number" step="any" min="1" name="amount" required></label><label class="f">TDS (₹)<input type="number" step="any" min="0" name="tds"></label>
     <label class="f">For month<input type="month" name="month" value="${B.today.slice(0, 7)}"></label><label class="f">Paid on *<input type="date" name="date" required value="${B.today}"></label><label class="f">Paid from *<select name="paid_from" required>${accOpts(d.money)}</select></label>
     <label class="f wide">Note<input name="note" placeholder="e.g. Diwali bonus, incentive on Zak Glass order"></label></div><div style="margin-top:10px"><button class="btn sm">Pay & post to books</button></div></form>
  </div>
  <div class="panel"><h2>Bonus & incentives given</h2>${extras.length ? `<div class="tw"><table><tr><th>Month</th><th>Type</th><th class="r">Bonus</th><th class="r">Incentive</th><th>Note</th><th>Paid on</th><th>Voucher</th></tr>${extras.map(p => `<tr><td class="num">${ymLabel(p.month)}</td><td>${p.kind === 'salary' ? 'With salary' : 'Paid separately'}</td><td class="r num">${+p.bonus ? inr2(p.bonus) : '—'}</td><td class="r num">${+p.incentive ? inr2(p.incentive) : '—'}</td><td class="sub">${p.kind === 'salary' ? '' : esc(p.deduction_note || '')}</td><td class="num">${fd(p.paid_on)}</td><td>${p.journal_id ? `<a href="#jv-${p.journal_id}">${esc(p.vno || 'open')}</a>` : ''}</td></tr>`).join('')}
   <tr class="tot"><td colspan="2"><b>Total</b></td><td class="r num"><b>${inr2(sum(extras, p => +p.bonus))}</b></td><td class="r num"><b>${inr2(sum(extras, p => +p.incentive))}</b></td><td colspan="3"></td></tr></table></div>` : '<div class="sub">None yet.</div>'}</div>
  <div class="panel"><h2>Salary paid</h2>${d.paid.length ? `<div class="tw"><table><tr><th>Month</th><th>Type</th><th class="r">Salary</th><th class="r">Leave deduction</th><th class="r">Bonus + incentive</th><th class="r">Deductions</th><th class="r">Net paid</th><th>Paid on</th><th>Voucher</th></tr>${d.paid.map(p => `<tr style="${p.reversed_by ? 'opacity:.5;text-decoration:line-through' : ''}"><td class="num">${ymLabel(p.month)}</td><td>${cap(p.kind || 'salary')}${p.reversed_by ? ' <span class="pill p-off">reversed</span>' : ''}</td><td class="r num">${p.kind === 'salary' || !p.kind ? inr2(p.fixed ?? p.gross) : '—'}</td><td class="r num">${+p.lop_amt ? inr2(p.lop_amt) + `<div class="sub">${num(p.lop_days)} day(s)</div>` : '—'}</td><td class="r num">${+p.bonus + +p.incentive ? inr2(+p.bonus + +p.incentive) : '—'}</td><td class="r num">${+p.deductions ? inr2(p.deductions) : '—'}</td><td class="r num"><b>${inr2(p.net)}</b></td><td class="num">${fd(p.paid_on)}</td><td>${p.journal_id ? `<a href="#jv-${p.journal_id}">${esc(p.vno || 'open')}</a>` : ''}</td></tr>`).join('')}</table></div>` : '<div class="sub">Nothing paid yet.</div>'}</div>`;
  const pr = $('#pr-form');
  pr.onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('acc_pay_rate_save', { user_id: u.id, ...Object.fromEntries(new FormData(pr)) }), 'Saved').catch(() => null); if (ok) { C.payRate = null; refresh(); } };
  if ($('#pr-cancel')) $('#pr-cancel').onclick = () => { C.payRate = null; refresh(); };
  view().querySelectorAll('[data-preedit]').forEach(b => b.onclick = () => { C.payRate = b.dataset.preedit; refresh(); });
  view().querySelectorAll('[data-predel]').forEach(b => b.onclick = async () => { if (!confirm('Remove this salary line?')) return; await act(() => api('acc_pay_rate_del', { id: b.dataset.predel }), 'Removed'); refresh(); });
  $('#px-form').onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(e.target)); if (!confirm(`Pay ${cap(o.kind)} of ${inr2(o.amount)} to ${u.name} and post it to the books?`)) return; const ok = await act(() => api('acc_pay_extra', { user_id: u.id, ...o }), 'Paid & posted').catch(() => null); if (ok) refresh(); };
  if ($('#pe-team')) $('#pe-team').onclick = () => { C.editUser = u.id; };
};
// ---------- BUSINESS PARTNERS: orders done by partners, revenue / expense sharing, advances & settlements ----------
routes.partners = async () => {
  const d = await api('acc_partners'); const ed = C.ptEdit ? d.partners.find(x => +x.partner.id === +C.ptEdit)?.partner : null;
  const T = k => d.partners.reduce((a, x) => a + (+x.totals[k] || 0), 0);
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#acc">← Accounts</a></div><h1>Business partners</h1><p>Orders done by partners, their share of revenue and expenses, advances and payments — all in one place. Click a partner for the full account.</p></div></div>
   ${d.partners.length ? `<div class="panel"><div class="tw"><table><tr><th>Partner</th><th class="r">Revenue / expense share</th><th class="r">Orders</th><th class="r">Revenue</th><th class="r">Expenses</th><th class="r">Net share</th><th class="r">He paid himself</th><th class="r">Paid to him</th><th class="r">Balance due</th></tr>
    ${d.partners.map(({ partner: p, totals: t }) => `<tr class="click" data-go="partner-${p.id}" style="${+p.active ? '' : 'opacity:.55'}"><td><b>${esc(p.name)}</b>${+p.active ? '' : ' <span class="pill p-off">inactive</span>'}${p.phone ? `<div class="sub">${esc(p.phone)}</div>` : ''}</td><td class="r num" style="white-space:nowrap">${num(p.rev_pct)}% / ${num(p.exp_pct)}%</td><td class="r num">${t.projects}</td><td class="r num">${inr(t.revenue)}</td><td class="r num">${inr(t.costs)}</td><td class="r num"><b>${inr(t.net)}</b><div class="sub">${inr(t.rev_share)} − ${inr(t.exp_share)}</div></td><td class="r num">${inr(t.paid_by_partner)}</td><td class="r num">${inr(t.paid)}</td><td class="r num"><b style="color:${t.due < 0 ? 'var(--bad)' : 'inherit'}">${inr(Math.abs(t.due))}</b>${t.due < 0 ? '<div class="sub">advance with him</div>' : ''}</td></tr>`).join('')}
    ${d.partners.length > 1 ? `<tr class="tot"><td><b>Total</b></td><td></td><td class="r num">${T('projects')}</td><td class="r num">${inr(T('revenue'))}</td><td class="r num">${inr(T('costs'))}</td><td class="r num"><b>${inr(T('net'))}</b></td><td class="r num">${inr(T('paid_by_partner'))}</td><td class="r num">${inr(T('paid'))}</td><td class="r num"><b>${inr(T('due'))}</b></td></tr>` : ''}</table></div>
    <p class="sub">Revenue = order value before GST (stall + extras). Expenses = vendor payments + order expenses + losses. Net share = revenue × revenue % − expenses × expense %. Balance due = net share + expenses the partner paid himself − advances and payments made to him.</p></div>` : `<div class="panel">${blank('No business partners yet.' + (isAdmin() ? ' Add one below.' : ''))}</div>`}
   ${isAdmin() ? `<form class="panel" id="ptf"><h2>${ed ? 'Edit ' + esc(ed.name) : 'Add a business partner'}</h2><input type="hidden" name="id" value="${ed ? ed.id : ''}">
    <div class="grid g3"><label class="f">Partner name *<input name="name" required value="${esc(ed?.name || '')}"></label><label class="f">Phone<input name="phone" value="${esc(ed?.phone || '')}"></label><label class="f">Email<input name="email" type="email" value="${esc(ed?.email || '')}"></label>
     <label class="f">Partner's share of revenue (%) *<input name="rev_pct" type="number" step="any" min="0" max="100" required value="${ed ? num(ed.rev_pct) : 50}"></label><label class="f">Partner's share of expenses (%) *<input name="exp_pct" type="number" step="any" min="0" max="100" required value="${ed ? num(ed.exp_pct) : 50}"></label>
     ${ed ? `<label class="f">Status<select name="active"><option value="1" ${+ed.active ? 'selected' : ''}>Active</option><option value="0" ${+ed.active ? '' : 'selected'}>Inactive</option></select></label>` : ''}
     <label class="f wide">Note<input name="note" value="${esc(ed?.note || '')}" placeholder="e.g. Partnership agreement dated …"></label></div>
    <p class="sub">These % are the default for his orders. You can set a different % on any single order (order page → Business partner). Advances already given earlier: open the partner and record them with their old dates.</p>
    <div class="row"><button class="btn sm">${ed ? 'Save changes' : '+ Add partner'}</button>${ed ? '<button type="button" class="btn link" id="pt-cancel">Cancel</button>' : ''}</div></form>` : ''}`;
  if ($('#ptf')) { $('#ptf').onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('acc_partner_save', Object.fromEntries(new FormData(e.target))), 'Saved').catch(() => null); if (ok) { C.ptEdit = null; C.am = null; await reboot(); refresh(); } };
    if ($('#pt-cancel')) $('#pt-cancel').onclick = () => { C.ptEdit = null; refresh(); }; }
};

routes.partner = async ({ id }) => {
  const d = await api('acc_partner', { id }); const p = d.partner, t = d.totals;
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#partners">← Business partners</a></div><h1>${esc(p.name)}</h1><p>Shares ${num(p.rev_pct)}% of revenue and ${num(p.exp_pct)}% of expenses on his orders${p.phone ? ' · ' + esc(p.phone) : ''}${p.email ? ' · ' + esc(p.email) : ''}${p.note ? ' · ' + esc(p.note) : ''}</p></div>
   <div class="row">${isAdmin() ? `<button class="btn ghost" id="pt-edit">Edit partner / %</button>` : ''}<button class="btn ghost" id="pt-led">Ledger in books</button></div></div>
  ${(() => { const own = t.spent_list.filter(x => +x.shared), co = t.spent_list.filter(x => !+x.shared), S = a => a.reduce((v, x) => v + +x.amount, 0);
    const ownAmt = S(own), coAmt = S(co), myPart = own.reduce((v, x) => v + x.amount * x.shared / 100, 0), gross = t.net + myPart, first = esc(p.name.split(' ')[0]);
    const R = (k, v, cls, note, pk) => `<tr class="${cls || ''}${pk ? ' click' : ''}" ${pk ? `data-pk="${pk}"` : ''}><td>${k}${pk ? ' <span class="sub">›</span>' : ''}${note ? `<div class="sub">${note}</div>` : ''}</td><td class="r num">${v}</td></tr>`;
    return `<div class="kpis kclick"><div class="kpi" data-pk="share"><span>His share (won orders)</span><b>${inr(gross)}</b><small>${t.projects} won orders · billed ${inr(t.revenue)}</small></div>
   <div class="kpi" data-pk="adv"><span>Advance taken for himself</span><b>${inr(t.adv_share)}</b><small>against his share</small></div>
   <div class="kpi" data-pk="own"><span>Spent on his orders</span><b>${inr(ownAmt)}</b><small>he bears ${inr(myPart)} · company ${inr(ownAmt - myPart)}</small></div>
   <div class="kpi" data-pk="co"><span>Spent for the company</span><b>${inr(coAmt)}</b><small>other orders / general — company 100%</small></div>
   <div class="kpi hl" data-pk="stmt"><span>${t.due < 0 ? 'Advance with partner' : 'Company owes him'}</span><b>${inr(Math.abs(t.due))}</b><small>see statement below</small></div></div>
  <div id="pkdet"></div>
  <div class="panel" id="pt-stmt"><h2>Statement — ${esc(p.name)}</h2><div class="tw"><table class="stmt" style="max-width:720px">
   ${R('His share from won orders', inr2(gross), '', `${num(p.rev_pct)}% of revenue − ${num(p.exp_pct)}% of order costs (before the expenses below)`, 'share')}
   ${R('− Advance taken for himself', inr2(-t.adv_share), '', '', 'adv')}
   ${R(`− ${first}'s ${num(p.exp_pct)}% of expenses he paid on his own orders`, inr2(-myPart), '', `${inr(ownAmt)} spent on his orders; the company bears the other ${inr(ownAmt - myPart)}`, 'own')}
   ${R('<b>Total against his account</b>', '<b>' + inr2(-(t.adv_share + myPart)) + '</b>', 'tot')}
   <tr><td colspan="2" class="sub" style="padding-top:12px"><b>Money given for company expenses</b> ${inr(t.adv_exp)} — spent on his orders ${inr(ownAmt)} + for the company ${inr(coAmt)} = ${inr(ownAmt + coAmt)}</td></tr>
   ${t.exp_unspent > 0.5 ? R('− Expense money not yet accounted for (still with him)', inr2(-t.exp_unspent), '', 'enter the remaining expenses with “Paid from: ' + esc(p.name) + ' (partner)” to clear this', 'expmoney') : t.exp_unspent < -0.5 ? R('+ He spent more than the expense money given', inr2(-t.exp_unspent), '', 'the company owes this back to him') : ''}
   ${t.opening ? R('+ Opening balance', inr2(t.opening)) : ''}
   ${R(`<b>${t.due < 0 ? 'He owes the company' : 'Company owes him'}</b>`, '<b>' + inr2(Math.abs(t.due)) + '</b>', 'tot')}
  </table></div>${Math.abs(t.unposted) >= 1 ? `<p class="sub">${inr(t.unposted)} of share is not yet posted in the books — see “His orders”.</p>` : ''}</div>`; })()}
  ${Math.abs(t.books_balance + t.unposted - t.due) >= 1 ? `<div class="warnbox" style="margin-bottom:14px">⚠ His account in the books shows <b>${inr(t.books_balance)}</b>, which does not match this working by <b>${inr(t.books_balance + t.unposted - t.due)}</b>. Open “Ledger in books” to find the extra entry.</div>` : ''}
  <div class="panel"><div class="ph"><h2>His orders</h2></div>${d.projects.length ? `<div class="tw"><table><tr><th>Order</th><th class="r">Revenue</th><th class="r">Expenses</th><th class="r">Sharing</th><th class="r">Revenue share</th><th class="r">Expense share</th><th class="r">Net share</th><th class="r">He paid</th><th class="r">In books</th><th></th></tr>
   ${d.projects.map(r => `<tr style="${+r.counts ? '' : 'opacity:.6'}"><td><a href="#project-${r.id}-money"><b>${esc(r.company)}</b></a><div class="sub">${esc(r.expo)} · ${fd(r.start_date)} · ${esc(r.status)}${+r.counts ? '' : ' — <b>not won yet, not counted</b>'}</div></td><td class="r num">${inr(r.revenue)}<div class="sub">received ${inr(r.received)}</div></td><td class="r num">${inr(r.costs)}<div class="sub">vendor ${inr(r.vendor)}${r.expenses ? ' + other ' + inr(r.expenses) : ''}</div></td><td class="r num">${num(r.rev_pct)}% / ${num(r.exp_pct)}%</td><td class="r num">${inr(r.rev_share)}</td><td class="r num">${inr(r.exp_share)}</td><td class="r num"><b>${inr(r.net)}</b></td><td class="r num">${r.paid_by_partner ? inr(r.paid_by_partner) : '—'}</td><td class="r num">${inr(r.posted)}</td>
    <td class="r" style="white-space:nowrap">${Math.abs(r.to_post) >= 0.01 ? `<button class="btn sm" data-ptpost="${r.id}" data-amt="${r.to_post}">${r.posted ? 'Post change' : 'Post share'} ${inr(r.to_post)}</button>` : '<span class="pill p-ok">posted</span>'}</td></tr>`).join('')}
   <tr class="tot"><td><b>Total</b></td><td class="r num">${inr(t.revenue)}</td><td class="r num">${inr(t.costs)}</td><td></td><td class="r num">${inr(t.rev_share)}</td><td class="r num">${inr(t.exp_share)}</td><td class="r num"><b>${inr(t.net)}</b></td><td class="r num">${inr(t.paid_by_partner)}</td><td class="r num">${inr(t.posted)}</td><td></td></tr></table></div>
   <p class="sub">Post the share once an order is complete (or anytime — if costs change later, “Post change” books only the difference).</p>` : '<div class="sub">No orders marked for this partner yet.</div>'}
   <form class="row" id="pt-add" style="margin-top:12px;align-items:flex-end;flex-wrap:wrap"><label class="f" style="min-width:280px">Add an order to ${esc(p.name)}<select name="project_id" required><option value="">Pick the order</option>${d.free_projects.map(x => `<option value="${x.id}">${esc(x.company)} · ${esc(x.expo)}</option>`).join('')}</select></label>
    <label class="f" style="width:120px">Revenue %<input name="rev_pct" type="number" step="any" min="0" max="100" placeholder="${num(p.rev_pct)}"></label><label class="f" style="width:120px">Expense %<input name="exp_pct" type="number" step="any" min="0" max="100" placeholder="${num(p.exp_pct)}"></label><button class="btn ghost sm">Add order</button></form></div>
  ${t.spent_list.length ? `<div class="panel"><div class="ph"><h2>Company expenses paid from his advance</h2><span class="sub">reduce his advance, not added to his share</span></div><p class="sub" style="margin-top:0">These are the company's own expenses (they sit under company expense accounts in the books). He paid them out of the advance given to him, so they come off his advance — the rest of the advance is counted against his profit share.</p>
   <p class="sub">Pick the <b>order</b> each expense was for. If it is one of his orders, it is added to that order's costs and he bears his ${num(p.exp_pct)}% share; anything else (other orders, office, general) is 100% company expense.</p>
   <div class="tw"><table><tr><th>Date</th><th>Voucher</th><th>Details</th><th>For order</th><th>Who bears it</th><th class="r">Amount</th></tr>${t.spent_list.map(x => `<tr style="${t.spent_list.filter(y => y.jdate === x.jdate && Math.abs(y.amount - x.amount) < 0.01).length > 1 ? 'background:var(--warn-bg)' : ''}"><td class="num">${fd(x.jdate)}${t.spent_list.filter(y => y.jdate === x.jdate && Math.abs(y.amount - x.amount) < 0.01).length > 1 ? '<div class="sub" style="color:var(--warn)">possible duplicate</div>' : ''}</td><td><a href="#jv-${x.id}">${esc(x.vno)}</a></td><td>${esc(x.narration || '')}</td>
     <td>${x.ref_type === 'pclaim' ? `<span class="sub">${esc(x.order || 'general')}</span>` : `<select data-splink="${x.id}" style="min-width:220px"><option value="">— General company expense —</option><optgroup label="${esc(p.name)}'s orders">${d.projects.map(r => `<option value="${r.id}" ${+r.id === +x.project_id ? 'selected' : ''}>${esc(r.company)} · ${esc(r.expo)}</option>`).join('')}</optgroup><optgroup label="Company orders">${(x.project_id && !d.projects.some(r => +r.id === +x.project_id) ? `<option value="${x.project_id}" selected>${esc(x.order)}</option>` : '')}${d.free_projects.filter(r => +r.id !== +x.project_id).map(r => `<option value="${r.id}">${esc(r.company)} · ${esc(r.expo)}</option>`).join('')}</optgroup></select>`}</td>
     <td class="sub">${+x.shared ? `${esc(p.name.split(' ')[0])} ${num(x.shared)}% · company ${num(100 - x.shared)}%` : 'Company 100%'}</td><td class="r num">${inr2(x.amount)}${x.ref_type !== 'pclaim' ? `<div><button type="button" class="btn link sm" style="color:var(--bad)" data-sprm="${x.id}" data-amt="${x.amount}" data-vno="${esc(x.vno)}">Remove duplicate</button></div>` : ''}</td></tr>`).join('')}<tr class="tot"><td colspan="5"><b>Total used for company expenses</b></td><td class="r num"><b>${inr2(t.spent)}</b></td></tr></table></div></div>` : ''}
  ${d.recon ? (() => { const R = d.recon, sh = R.shares || [], bad = sh.filter(x => x.problem), cl = R.claims || [];
    const tbl = (head, rows) => `<div class="tw"><table><tr>${head.map(h => `<th${h[1] ? ' class="r"' : ''}>${h[0]}</th>`).join('')}</tr>${rows}</table></div>`;
    const sum = a => a.reduce((x, y) => x + (+y.amount || 0), 0);
    return `<details class="panel" id="pt-check" ${bad.length || (R.other || []).length ? 'open' : ''}><summary><h2 style="display:inline">🔎 Check his account</h2> <span class="sub">every entry, sorted — find wrong ones here</span></summary>
    <h3 style="margin-top:14px">1. Paid to him — ${inr(sum(R.pays))}</h3><p class="sub" style="margin-top:0">For each payment choose what it was for. Money for company expenses is settled by the expenses he enters (paid from his advance); the rest counts against his profit share.</p>
    ${tbl([['Date'], ['Voucher'], ['Details'], ['Amount', 1], ['What was it for?']], R.pays.map(x => `<tr><td class="num">${fd(x.jdate)}</td><td><a href="#jv-${x.id}">${esc(x.vno)}</a></td><td>${esc(x.narration || '')}</td><td class="r num">${inr2(x.amount)}</td><td><select data-pptag="${x.id}" style="min-width:200px"><option value="share">Advance against his share</option><option value="exp" ${x.tag === 'exp' ? 'selected' : ''}>Money for company expenses</option></select>
      ${x.tag === 'exp' ? `<div class="sub" style="margin-top:4px">${+x.booked ? `${inr(x.booked)} booked as expenses` : 'no expense booked from this yet'}${x.amount - x.booked > 0.5 ? ` · <button type="button" class="btn link sm" data-ppexp="${x.id}" data-left="${(x.amount - x.booked).toFixed(2)}" data-date="${x.jdate}" data-note="${esc((x.narration || '').replace(/^Advance paid to [^—]+— ?/, ''))}">+ Book ${inr(x.amount - x.booked)} as expense</button>` : ' ✓'}</div><div data-ppexpf="${x.id}"></div>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="sub">None</td></tr>')}
    <h3 style="margin-top:14px">2. Share posted to the books — ${inr(sum(sh))}</h3>${bad.length ? `<div class="warnbox">⚠ ${bad.length} posting${bad.length > 1 ? 's are' : ' is'} for orders that should not count (rejected or deleted after the share was posted). Click <b>Reverse this</b> on each red row.</div>` : ''}
    ${tbl([['Date'], ['Voucher'], ['Order'], ['Amount', 1]], sh.map(x => `<tr style="${x.problem ? 'background:var(--bad-bg)' : ''}"><td class="num">${fd(x.jdate)}</td><td><a href="#jv-${x.id}">${esc(x.vno)}</a></td><td>${x.project_id ? `<a href="#project-${x.project_id}-money">${esc(x.order)}</a>` : esc(x.order)}${x.problem ? `<div class="sub" style="color:var(--bad)">⚠ ${esc(x.problem)} — should be ₹0</div>` : ''}</td><td class="r num">${inr2(x.amount)}${x.problem ? `<div><button type="button" class="btn danger sm" style="margin-top:4px" data-shrev="${x.id}" data-why="${esc(x.problem)}" data-amt="${x.amount}">Reverse this</button></div>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="sub">None</td></tr>')}
    <h3 style="margin-top:14px">3. Company expenses paid from his advance — ${inr(t.spent)}</h3><p class="sub" style="margin-top:0">Listed above.</p>
    ${(R.other || []).length ? `<h3 style="margin-top:14px">4. Other entries on his account — ${inr(sum(R.other))}</h3><p class="sub" style="margin-top:0">These explain a mismatch with the books. Open each and check.</p>${tbl([['Date'], ['Voucher'], ['Details'], ['Amount', 1]], R.other.map(x => `<tr><td class="num">${fd(x.jdate)}</td><td><a href="#jv-${x.id}">${esc(x.vno)}</a></td><td>${esc(x.narration || '')}</td><td class="r num">${inr2(x.amount)}</td></tr>`).join(''))}` : ''}
    ${R.staff_name ? `<h3 style="margin-top:14px">${(R.other || []).length ? 5 : 4}. His expense claims as staff (${esc(R.staff_name)}) — ${inr(sum(cl))}</h3>
     <p class="sub" style="margin-top:0">Expenses he submitted in Expense approvals. If one was actually paid from the advance, click <b>Paid from advance</b>: it moves from his staff account to this partner account (it then shows under “company expenses paid from his advance”). Staff account now owes him <b>${inr(R.staff_balance)}</b>.</p>
     ${tbl([['Date'], ['Voucher'], ['Expense'], ['Amount', 1], ['']], cl.map(x => `<tr><td class="num">${fd(x.edate)}</td><td>${x.jid ? `<a href="#jv-${x.jid}">${esc(x.vno || '')}</a>` : ''}</td><td>${esc(x.particular)}</td><td class="r num">${inr2(x.amount)}</td><td class="r">${x.how === 'moved' ? '<span class="pill p-ok">from advance</span>' : x.how === 'staff' ? `<button type="button" class="btn ghost sm" data-ptclaim="${x.id}" data-amt="${x.amount}">Paid from advance</button>` : '<span class="sub">paid by company</span>'}</td></tr>`).join('') || '<tr><td colspan="5" class="sub">None</td></tr>')}` : ''}
    </details>`; })() : ''}
  <div class="grid">
   <form class="panel" id="pt-pay"><h2>Pay partner / record advance</h2>
    <div class="grid g3"><label class="f">Type<select name="kind"><option value="advance">Advance to partner</option><option value="settlement">Profit share payment</option><option value="refund">Partner returned money</option></select></label><label class="f">Date *<input type="date" name="date" required value="${B.today}"></label><label class="f">Amount (₹) *<input type="number" step="any" min="1" name="amount" required></label>
     <label class="f">Paid from / into *<select name="paid_from" required>${accOpts(d.money)}</select></label><label class="f">For order (optional)<select name="project_id"><option value="">— general —</option>${d.projects.map(r => `<option value="${r.id}">${esc(r.company)} · ${esc(r.expo)}</option>`).join('')}</select></label><label class="f">Note<input name="note" placeholder="e.g. UTR / cheque no."></label></div>
    <div style="margin-top:10px"><button class="btn sm">Save & post to books</button></div>
    <p class="sub">Company expenses he pays out of his advance (or his own pocket): enter them as usual (order expense or New entry) and choose <b>Paid by ${esc(p.name)} (partner)</b> in “Paid from”. The expense is booked to the company and comes off his advance.</p></form>
   <div class="panel"><h2>Account — date-wise</h2>${d.ledger.length ? `<div class="tw" style="max-height:460px;overflow:auto"><table><tr><th>Date</th><th>Details</th><th class="r">Paid to him</th><th class="r">Owed to him</th><th class="r">Balance</th></tr>${d.ledger.map(l => `<tr style="${l.reversed_by ? 'opacity:.5;text-decoration:line-through' : ''}"><td class="num">${l.jdate ? fd(l.jdate) : ''}${l.id ? `<div class="sub"><a href="#jv-${l.id}">${esc(l.vno)}</a></div>` : ''}</td><td>${esc(l.ref_type === 'ppay' && +l.cr ? 'Returned by partner' : l.kind)}<div class="sub">${esc(l.narration || '')}</div></td><td class="r num">${+l.dr ? inr2(l.dr) : ''}</td><td class="r num">${+l.cr ? inr2(l.cr) : ''}</td><td class="r num">${inr2(Math.abs(l.balance))} ${l.balance < 0 ? '<span class="sub">adv</span>' : ''}</td></tr>`).join('')}</table></div>
    <p class="sub">Balance = what we owe him from posted entries (“adv” = advance he holds). ${Math.abs(t.unposted) >= 1 ? `Plus ${inr(t.unposted)} share not yet posted.` : ''}</p>` : '<div class="sub">No entries yet.</div>'}</div></div>`;
  if ($('#pt-edit')) $('#pt-edit').onclick = () => { C.ptEdit = p.id; location.hash = '#partners'; };
  $('#pt-led').onclick = () => { C.am = null; C.br = 'ledger'; C.bf = Object.assign({}, C.bf || {}, { account_id: p.account_id }); location.hash = '#books-ledger'; };
  $('#pt-add').onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('acc_partner_tag', { partner_id: p.id, ...Object.fromEntries(new FormData(e.target)) }), 'Order added').catch(() => null); if (ok) refresh(); };
  $('#pt-pay').onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(e.target)); if (!confirm(`${{ advance: 'Record advance of', settlement: 'Record payment of', refund: 'Record money returned:' }[o.kind]} ${inr2(o.amount)} — ${p.name}?`)) return; const ok = await act(() => api('acc_partner_pay', { partner_id: p.id, ...o }), 'Posted to books').catch(() => null); if (ok) refresh(); };
  view().querySelectorAll('[data-sprm]').forEach(b => b.onclick = async () => { if (!confirm(`Remove ${b.dataset.vno} (${inr2(b.dataset.amt)}) as a duplicate? It is reversed in the books and taken off its order.`)) return; const ok = await act(() => api('acc_partner_spent_remove', { journal_id: b.dataset.sprm, reason: 'Duplicate of another expense entry' }), 'Removed').catch(() => null); if (ok) refresh(); });
  view().querySelectorAll('[data-shrev]').forEach(b => b.onclick = async () => { if (!confirm(`Reverse this share posting of ${inr2(b.dataset.amt)}? (${b.dataset.why})`)) return; const ok = await act(() => api('acc_reverse', { id: b.dataset.shrev, reason: 'Partner share posted for an order that ' + b.dataset.why.replace(/^order /, '') }), 'Reversed').catch(() => null); if (ok) refresh(); });
  view().querySelectorAll('[data-ppexp]').forEach(b => b.onclick = () => { const box = view().querySelector(`[data-ppexpf="${b.dataset.ppexp}"]`);
    box.innerHTML = `<form class="grid" style="grid-template-columns:1fr;gap:6px;margin-top:6px;min-width:280px"><label class="f">For order<select name="project_id"><option value="">— General company expense —</option><optgroup label="${esc(p.name)}'s orders">${d.projects.map(r => `<option value="${r.id}">${esc(r.company)} · ${esc(r.expo)}</option>`).join('')}</optgroup><optgroup label="Company orders">${d.free_projects.map(r => `<option value="${r.id}">${esc(r.company)} · ${esc(r.expo)}</option>`).join('')}</optgroup></select></label>
      <div class="row" style="gap:6px"><label class="f" style="flex:1">Amount<input type="number" step="any" min="1" name="amount" value="${b.dataset.left}" required></label><label class="f" style="flex:1">Type<select name="category">${['Other', 'Commute', 'Hotel', 'Food', 'Flight', 'Train', 'Courier'].map(c => `<option>${c}</option>`).join('')}</select></label></div>
      <label class="f">What was it for<input name="note" value="${b.dataset.note}"></label><div class="row"><button class="btn sm">Book expense</button><span class="sub">Part of it for another order? Book this part, then click + Book again.</span></div></form>`;
    box.querySelector('form').onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('acc_partner_pay_expense', { partner_id: p.id, journal_id: b.dataset.ppexp, date: b.dataset.date, ...Object.fromEntries(new FormData(e.target)) }), 'Expense booked').catch(() => null); if (ok) refresh(); }; });
  { const R2 = d.recon || {}, won = d.projects.filter(r => +r.counts), own = t.spent_list.filter(x => +x.shared), co = t.spent_list.filter(x => !+x.shared);
    const tags = (R2.pays || []); const advS = tags.filter(x => x.tag !== 'exp'), advE = tags.filter(x => x.tag === 'exp');
    const S = (a, k) => a.reduce((v, x) => v + (+x[k] || 0), 0);
    const tb = (head, rows, tot) => rows.length ? `<div class="tw tall"><table><tr>${head.map(h => `<th${h[1] ? ' class="r"' : ''}>${h[0]}</th>`).join('')}</tr>${rows.join('')}${tot ? `<tr class="tot">${tot}</tr>` : ''}</table></div>` : '<div class="empty">Nothing here yet.</div>';
    const jvRows = a => a.map(x => `<tr class="click" data-go="jv-${x.id}"><td class="num">${fd(x.jdate)}</td><td>${esc(x.vno)}</td><td>${esc(x.narration || '')}${x.order ? `<div class="sub">${esc(x.order)}</div>` : ''}</td><td class="r num">${inr2(x.amount)}</td></tr>`);
    const PK = {
      share: () => [`His share — ${won.length} won orders`, tb([['Order'], ['Expo date'], ['Billed (no GST)', 1], ['Costs', 1], ['Revenue share', 1], ['Expense share', 1], ['Net share', 1]],
        won.map(r => `<tr class="click" data-go="project-${r.id}-money"><td><b>${esc(r.company)}</b><div class="sub">${esc(r.expo)}</div></td><td class="num">${fd(r.start_date)}</td><td class="r num">${inr(r.revenue)}</td><td class="r num">${inr(r.costs)}</td><td class="r num">${inr(r.rev_share)}</td><td class="r num">${inr(r.exp_share)}</td><td class="r num"><b>${inr(r.net)}</b></td></tr>`),
        `<td colspan="2"><b>Total</b></td><td class="r num"><b>${inr(S(won, 'revenue'))}</b></td><td class="r num"><b>${inr(S(won, 'costs'))}</b></td><td class="r num"><b>${inr(S(won, 'rev_share'))}</b></td><td class="r num"><b>${inr(S(won, 'exp_share'))}</b></td><td class="r num"><b>${inr(S(won, 'net'))}</b></td>`)
        + '<p class="sub">Net share here already takes off his 50% of every cost on these orders (including the expenses he paid himself).</p>'],
      adv: () => ['Advance taken for himself', tb([['Date'], ['Voucher'], ['Details'], ['Amount', 1]], jvRows(advS), `<td colspan="3"><b>Total</b></td><td class="r num"><b>${inr2(S(advS, 'amount'))}</b></td>`)],
      own: () => ['Spent on his orders — he bears his share', tb([['Date'], ['Voucher'], ['Details · order'], ['Amount', 1]], jvRows(own), `<td colspan="3"><b>Total</b></td><td class="r num"><b>${inr2(S(own, 'amount'))}</b></td>`)],
      co: () => ['Spent for the company — company 100%', tb([['Date'], ['Voucher'], ['Details · order'], ['Amount', 1]], jvRows(co), `<td colspan="3"><b>Total</b></td><td class="r num"><b>${inr2(S(co, 'amount'))}</b></td>`)],
      expmoney: () => ['Money given for company expenses', tb([['Date'], ['Voucher'], ['Details'], ['Amount', 1]], jvRows(advE), `<td colspan="3"><b>Given ${inr2(S(advE, 'amount'))} − spent ${inr2(t.spent)}</b></td><td class="r num"><b>${inr2(t.exp_unspent)}</b></td>`)
        + (t.exp_unspent >= 1 && isAdmin() ? `<form id="pk-settle" class="inset" style="margin-top:12px"><h3 style="margin-top:0">Was the remaining ${inr(t.exp_unspent)} also spent on the company?</h3><p class="sub" style="margin-top:0">This books it as one company expense (company 100%, not shared by him), so it no longer shows as money with him.</p>
          <div class="grid g3"><label class="f">For order<select name="project_id"><option value="">— General company expense —</option>${d.free_projects.map(r => `<option value="${r.id}">${esc(r.company)} · ${esc(r.expo)}</option>`).join('')}</select></label><label class="f">Date<input type="date" name="date" value="${B.today}"></label><label class="f">Description<input name="note" value="Balance of expense money spent for the company"></label></div>
          <div class="row" style="margin-top:8px"><button class="btn">Yes — book ${inr(t.exp_unspent)} as company expense</button></div></form>` : '')],
    };
    const showP = k => { view().querySelectorAll('.kclick [data-pk]').forEach(x => x.classList.toggle('on', x.dataset.pk === k)); const box = $('#pkdet');
      if (k === 'stmt') { box.innerHTML = ''; $('#pt-stmt').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      if (!k || !PK[k]) { box.innerHTML = ''; return; } const [title, body] = PK[k]();
      box.innerHTML = `<div class="panel"><div class="ph"><h2>${title}</h2><button type="button" class="btn link sm" id="pkdet-x">Close ✕</button></div>${body}</div>`;
      $('#pkdet-x').onclick = () => showP(''); box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if ($('#pk-settle')) $('#pk-settle').onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('acc_partner_expmoney_settle', { partner_id: p.id, ...Object.fromEntries(new FormData(e.target)) }), 'Booked as company expense').catch(() => null); if (ok) refresh(); }; };
    view().querySelectorAll('[data-pk]').forEach(x => x.onclick = () => showP(x.classList.contains('on') ? '' : x.dataset.pk)); }
  view().querySelectorAll('[data-pptag]').forEach(sel => sel.onchange = async () => { const ok = await act(() => api('acc_partner_ppay_tag', { journal_id: sel.dataset.pptag, tag: sel.value }), 'Saved').catch(() => null); if (ok) refresh(); });
  view().querySelectorAll('[data-splink]').forEach(sel => sel.onchange = async () => { const ok = await act(() => api('acc_partner_spent_link', { partner_id: p.id, journal_id: sel.dataset.splink, project_id: sel.value }), 'Saved').catch(() => null); if (ok) refresh(); });
  view().querySelectorAll('[data-ptclaim]').forEach(b => b.onclick = async () => { if (!confirm(`Mark this ${inr2(b.dataset.amt)} expense as paid from ${p.name}'s advance? It moves from his staff account to his partner account.`)) return; const ok = await act(() => api('acc_partner_claim_move', { partner_id: p.id, claim_id: b.dataset.ptclaim }), 'Moved to his advance').catch(() => null); if (ok) refresh(); });
  view().querySelectorAll('[data-ptpost]').forEach(b => b.onclick = async () => { if (!confirm(`Post ${inr2(b.dataset.amt)} as ${p.name}'s share to the books (dated today)?`)) return; const ok = await act(() => api('acc_partner_post', { project_id: b.dataset.ptpost }), 'Share posted').catch(() => null); if (ok) refresh(); });
};
// ---------- vendor list: sales, operations, accounts and admin can add and correct vendors ----------
routes.vendors = async () => {
  const q = (C.vq || '').trim().toLowerCase(), ed = C.vEdit ? B.vendors.find(v => +v.id === +C.vEdit) : null;
  const list = B.vendors.filter(v => !q || [v.name, v.city, v.phone, v.email, v.notes].join(' ').toLowerCase().includes(q));
  view().innerHTML = `<div class="head"><div><h1>Vendors</h1><p>Fabricators, carpenters, printers, transporters and other suppliers. Vendors added here appear in every order's vendor quotes and in accounts.</p></div>${B.acc ? '<div class="row"><a class="btn" href="#vdash">Vendor dashboard — paid &amp; outstanding</a></div>' : ''}</div>
  <form class="panel" id="vform"><h2>${ed ? 'Edit ' + esc(ed.name) : 'Add a vendor'}</h2><input type="hidden" name="id" value="${ed ? ed.id : ''}">
   <div class="grid g3"><label class="f">Vendor name *<input name="name" required value="${esc(ed?.name || '')}"></label><label class="f">Phone *<input name="phone" type="tel" required value="${esc(ed?.phone || '')}"></label><label class="f">City *<input name="city" required value="${esc(ed?.city || '')}"></label>
    <label class="f">Email<input name="email" type="email" value="${esc(ed?.email || '')}"></label><label class="f wide">What they do / notes<input name="notes" value="${esc(ed?.notes || '')}" placeholder="e.g. Carpentry & laminate, flex printing, transport to Pragati Maidan"></label></div>
   <div class="row" style="margin-top:10px"><button class="btn sm">${ed ? 'Save changes' : '+ Add vendor'}</button>${ed ? '<button type="button" class="btn link" id="v-cancel">Cancel</button>' : ''}</div></form>
  <div class="panel"><div class="ph"><h2>${B.vendors.length} vendor${B.vendors.length === 1 ? '' : 's'}</h2><input id="vq" placeholder="Search name, city, work…" value="${esc(C.vq || '')}" style="max-width:260px"></div>
   ${list.length ? `<div class="tw"><table><tr><th>Vendor</th><th>Phone</th><th>City</th><th>Email</th><th>Work / notes</th><th></th></tr>${list.map(v => `<tr><td><b>${esc(v.name)}</b></td><td class="num">${esc(v.phone || '')}${v.phone ? ' ' + waBtn(v.phone, `Hello ${v.name}, `, 'WhatsApp') : ''}</td><td>${esc(v.city || '')}</td><td>${esc(v.email || '')}</td><td class="sub">${esc(v.notes || '')}</td>
    <td class="r" style="white-space:nowrap"><button class="btn link" data-vedit="${v.id}">Edit</button>${isAdmin() ? ` <button class="btn link" data-delvendor="${v.id}" aria-label="Remove ${esc(v.name)}">✕</button>` : ''}</td></tr>`).join('')}</table></div>` : blank(q ? 'No vendor matches this search.' : 'No vendors yet. Add the first one above.')}</div>`;
  const f = $('#vform');
  f.onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(f)); const ok = await act(() => api(o.id ? 'vendor_save' : 'vendor_add', o), o.id ? 'Vendor updated' : 'Vendor added').catch(() => null); if (ok) { C.vEdit = null; await reboot(); refresh(); } };
  if ($('#v-cancel')) $('#v-cancel').onclick = () => { C.vEdit = null; refresh(); };
  $('#vq').oninput = e => { C.vq = e.target.value; clearTimeout(C.vqT); C.vqT = setTimeout(() => { refresh().then(() => { const i = $('#vq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 250); };
  view().querySelectorAll('[data-vedit]').forEach(b => b.onclick = () => { C.vEdit = b.dataset.vedit; refresh().then(() => $('#vform').scrollIntoView({ behavior: 'smooth', block: 'start' })); });
};
// ---------- EXPO CALENDAR: AI reads expo pages and exhibitor lists; admin assigns expos to the team ----------
const xpDates = x => x.edate ? fd(x.edate) + (x.end_date && x.end_date !== x.edate ? ' – ' + fd(x.end_date) : '') : '<span class="sub">dates not known</span>';
const xpPlace = x => [x.venue, x.city, x.country && !/^india$/i.test(x.country) ? x.country : ''].filter(Boolean).map(esc).join(', ') || '—';
const xpWhen = x => { if (!x.edate) return ''; const end = x.end_date || x.edate; if (end < B.today) return '<span class="pill p-off">over</span>'; if (x.edate <= B.today) return '<span class="pill p-won">on now</span>';
  const d = Math.round((new Date(x.edate) - new Date(B.today)) / 864e5); return d <= 30 ? `<span class="pill p-quoted">in ${d} day${d === 1 ? '' : 's'}</span>` : d <= 90 ? `<span class="pill p-enquiry">in ${Math.round(d / 7)} weeks</span>` : ''; };
const XP_CITIES = [['Delhi NCR', /delhi|noida|gurugram|gurgaon|faridabad|ghaziabad|pragati maidan|bharat mandapam|yashobhoomi|dwarka|india expo (centre|mart)/i], ['Mumbai', /mumbai|bombay|goregaon|thane|nesco|jio world/i],
  ['Bengaluru', /bengaluru|bangalore|biec|ktpo/i], ['Chennai', /chennai|madras|chennai trade centre/i], ['Hyderabad', /hyderabad|secunderabad|hitex|hicc/i], ['Ahmedabad', /ahmedabad|gandhinagar|mahatma mandir/i], ['Pune', /pune|moshi/i], ['Kolkata', /kolkata|calcutta|biswa bangla/i]];
const xpCityGroup = x => { const t = [x.city, x.venue].filter(Boolean).join(' '); const m = XP_CITIES.find(([, r]) => r.test(t)); return m ? m[0] : 'Other'; };
const xpCity = x => { const g = xpCityGroup(x); return g === 'Other' ? (x.city || x.country || 'City not known') : g === 'Delhi NCR' && x.city && !/delhi/i.test(x.city) ? x.city + ' (NCR)' : x.city || g; };
// "Send to Zest CRM" bookmark: on any expo page it scrolls to load everything, then sends the page text (and its links) to the CRM tab it opens
function xpBookmarklet() {
  const base = location.origin + location.pathname.replace(/[^/]*$/, '') + 'index.php', org = location.origin;
  const js = `(()=>{const O=${JSON.stringify(org)},w=window.open(${JSON.stringify(base)}+'?src='+encodeURIComponent(location.href)+'#expocal-paste','_blank');(async()=>{let h=0;for(let i=0;i<8;i++){scrollTo(0,document.body.scrollHeight);await new Promise(r=>setTimeout(r,900));if(document.body.scrollHeight===h)break;h=document.body.scrollHeight}`
    + `const L=[...document.querySelectorAll('a[href^=http]')].slice(0,400).map(a=>(a.innerText||'').trim().slice(0,80)+' ['+a.href+']').join('\\n');const t='PAGE ADDRESS: '+location.href+'\\nPAGE TITLE: '+document.title+'\\n\\nPAGE TEXT:\\n'+document.body.innerText+'\\n\\nLINKS ON THE PAGE:\\n'+L;`
    + `let n=0;const s=setInterval(()=>{if(++n>60)return clearInterval(s);try{w.postMessage({zestPage:t,src:location.href},O)}catch(e){}},700);addEventListener('message',e=>{if(e.origin===O&&e.data==='zest-got')clearInterval(s)})})()})()`;
  return 'javascript:' + encodeURIComponent(js);
}
window.addEventListener('message', e => {
  const d = e.data; if (!d || typeof d.zestPage !== 'string' || !C.xadd || !C.xadd.fromBm) return;
  try { e.source.postMessage('zest-got', e.origin); } catch (_) { /* window closed */ }
  if (C.xadd.text) return;
  C.xadd.text = d.zestPage.slice(0, 500000); C.xadd.src = C.xadd.src || String(d.src || '').slice(0, 500);
  refresh().then(() => { const b = $('#xa-go'); if (b) b.click(); });
});
const xpBmHelp = () => `<details class="inset" style="margin-top:12px"><summary><b>Site won't open, or only part of the list comes through?</b> <span class="sub">— use the “Send to Zest CRM” bookmark button</span></summary>
  <ol class="alsteps" style="margin:10px 0 4px"><li>Show your bookmarks bar: press <b>Ctrl + Shift + B</b> in Chrome.</li><li>Drag this button onto the bookmarks bar: <a class="btn sm" href="${xpBookmarklet()}" id="xa-bm" title="Drag me to your bookmarks bar">⭐ Send to Zest CRM</a></li>
  <li>Open the expo or events page (e.g. ITPO events), wait for it to load, then click <b>⭐ Send to Zest CRM</b> on the bookmarks bar.</li><li>A CRM tab opens and the AI starts reading the whole page by itself — keep both tabs open until it finishes.</li></ol></details>`;
const xpMonth = k => new Date(k + '-01T00:00:00').toLocaleString('en-IN', { month: 'long', year: 'numeric' });
const xpProg = (el, t) => { if (el) el.innerHTML = t ? `<div class="inset" style="display:flex;gap:10px;align-items:center"><span class="xspin"></span><span>${t}</span></div>` : ''; };
let PDFJS = null;
async function pdfLib() { if (!PDFJS) { PDFJS = await import(new URL('assets/pdfjs/pdf.js?v=4.10.38', location.href).href); PDFJS.GlobalWorkerOptions.workerSrc = new URL('assets/pdfjs/pdf.worker.js?v=4.10.38', location.href).href; } return PDFJS; }
// a PDF exhibitor list → jobs for the AI: text of the pages (grouped), and photos of scanned pages
async function pdfJobs(fileId, prog) {
  const lib = await pdfLib(); const buf = await (await fetch('file.php?id=' + fileId + '&dl=1', { credentials: 'same-origin' })).arrayBuffer();
  const doc = await lib.getDocument({ data: buf, isEvalSupported: false }).promise; const n = doc.numPages, jobs = []; let txt = '', from = 1, imgs = [], imgFrom = 0;
  const flushT = to => { if (txt.trim()) jobs.push({ text: txt, label: `pages ${from}–${to}` }); txt = ''; from = to + 1; };
  const flushI = to => { if (imgs.length) jobs.push({ images: imgs, label: `pages ${imgFrom}–${to} (scanned)` }); imgs = []; };
  for (let i = 1; i <= Math.min(n, 400); i++) {
    prog(`Opening the PDF — page ${i} of ${n}…`);
    const pg = await doc.getPage(i), tc = await pg.getTextContent(); let lastY = null, s = '';
    for (const it of tc.items) { const y = it.transform ? Math.round(it.transform[5]) : null; if (lastY !== null && y !== null && Math.abs(y - lastY) > 2) s += '\n'; else if (s && !s.endsWith(' ')) s += ' '; s += it.str; lastY = y; if (it.hasEOL) { s += '\n'; lastY = null; } }
    if (s.replace(/\s/g, '').length < 40) {   // scanned page: send a picture of it
      const vp0 = pg.getViewport({ scale: 1 }), sc = Math.min(2.2, 1700 / vp0.width), vp = pg.getViewport({ scale: sc }), cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height;
      await pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise; if (!imgs.length) imgFrom = i; imgs.push(cv.toDataURL('image/jpeg', 0.82)); if (imgs.length >= 3) flushI(i); flushT(i - 1); from = i + 1; continue;
    }
    flushI(i - 1);
    if (txt.length + s.length > 24000) flushT(i - 1);
    txt += `\n--- page ${i} ---\n` + s;
  }
  flushT(Math.min(n, 400)); flushI(Math.min(n, 400));
  return { jobs, note: n > 400 ? `Only the first 400 of ${n} pages were read.` : '' };
}
// read an exhibitor list (file / link / pasted text) → rows, part by part, with progress
async function xpReadList(expoId, src, el) {
  const prog = t => xpProg(el, t); let jobs = [], note = '';
  prog('Getting the list ready…');
  if (src.text) jobs = src.text.match(/[\s\S]{1,24000}(\n|$)/g).map((t, i, a) => ({ text: t, label: a.length > 1 ? `part ${i + 1} of ${a.length}` : 'the whole list' }));
  else {
    const r = await api('xp_src', { expo_id: expoId, ...src });
    if (r.saved) toast(`Saved a copy of the file: ${r.saved}`);
    if (r.kind === 'pdf') ({ jobs, note } = await pdfJobs(r.file_id, prog));
    else if (r.kind === 'image') jobs = [{ file_id: r.file_id, label: 'the photo' }];
    else { jobs = r.parts.map((t, i) => ({ text: t, label: r.parts.length > 1 ? `part ${i + 1} of ${r.parts.length}` : 'the whole list' })); if (r.more) note = `The list was very long — only the first ${r.parts.length} parts were read.`; }
  }
  if (!jobs.length) throw new Error('No readable text or pages found in this list.');
  const seen = new Map(), errs = [];
  for (let i = 0; i < jobs.length; i++) {
    prog(`AI is reading ${jobs[i].label} (${i + 1} of ${jobs.length})… ${seen.size} exhibitors found so far. Keep this page open.`);
    try { const r = await api('xp_rows', { expo_id: expoId, label: jobs[i].label, text: jobs[i].text, images: jobs[i].images, file_id: jobs[i].file_id }); r.rows.forEach(x => { const k = x.company.toLowerCase(); if (!seen.has(k)) seen.set(k, x); }); }
    catch (e) { errs.push(`${jobs[i].label}: ${e.message}`); }
  }
  prog('');
  return { rows: [...seen.values()], errs, note };
}
function xpRowsPreview(rows, have) {
  const hv = new Set((have || []).map(x => x.company.toLowerCase()));
  return `<div class="panel" id="xr-prev" style="border-color:var(--gold)"><div class="ph"><h2>AI found ${rows.length} exhibitor${rows.length === 1 ? '' : 's'}</h2><label class="row" style="gap:6px"><input type="checkbox" id="xr-all" checked> Select all</label></div>
   <p class="sub" style="margin-top:0">Check the list, untick anything wrong, then add. Companies already in this expo are skipped automatically.</p>
   <div class="tw tall"><table><thead><tr><th></th><th>Company</th><th>Contact</th><th>Phone</th><th>Email</th><th>Hall / stall</th><th>City / country</th><th>Website · products</th></tr></thead>
   ${rows.map((x, i) => `<tr style="${hv.has(x.company.toLowerCase()) ? 'opacity:.5' : ''}"><td><input type="checkbox" data-xr="${i}" ${hv.has(x.company.toLowerCase()) ? '' : 'checked'}></td><td><b>${esc(x.company)}</b>${hv.has(x.company.toLowerCase()) ? '<div class="sub">already in this expo</div>' : ''}</td><td>${esc(x.person)}</td><td class="num">${esc(x.phone)}</td><td>${esc(x.email)}</td><td>${esc(x.stall)}</td><td>${esc(x.place)}</td><td class="sub">${esc([x.website, x.products].filter(Boolean).join(' · '))}</td></tr>`).join('')}</table></div>
   <div class="row" style="margin-top:10px"><button class="btn" id="xr-add">+ Add ticked exhibitors to this expo</button><button class="btn ghost" id="xr-cancel">Discard</button></div></div>`;
}

// typing an expo in by hand (same expo list the AI fills)
function xmDraw() {
  const box = $('#xm-box');
  box.innerHTML = `<form class="panel" id="xm-form" style="border:2px solid var(--gold,#e0a800)"><div class="ph"><h2>Add expo manually</h2><button type="button" class="btn link" id="xm-x">Close ✕</button></div>
   <div class="grid g3">
    <label class="f" style="grid-column:span 2">Expo name *<input name="name" required placeholder="e.g. IMTEX Forming 2027"></label>
    <label class="f">Industry / sector<input name="industry" placeholder="e.g. Machine tools"></label>
    <label class="f">Start date<input type="date" name="start_date"></label><label class="f">End date<input type="date" name="end_date"></label>
    <label class="f">Our plan<select name="focus">${xpFocusOpts('')}</select></label>
    <label class="f">Venue<input name="venue" placeholder="e.g. Bharat Mandapam"></label><label class="f">City<input name="city" placeholder="e.g. New Delhi"></label>
    <label class="f">Country<input name="country" value="India"></label>
    <label class="f">Halls<input name="halls" placeholder="e.g. Hall 2, 3 & 4"></label><label class="f">Organiser<input name="organiser"></label>
    <label class="f">Expo website<input name="website" placeholder="https://…"></label>
    <label class="f">Exhibitor list link<input name="exhibitor_list_url" placeholder="https://… (optional)"></label>
    <label class="f" style="grid-column:span 2">Notes / description<input name="description"></label></div>
   <div class="row" style="margin-top:10px"><button class="btn">Save expo</button><span class="sub">If this expo is already in the calendar, its empty details are filled in instead of making a copy.</span></div></form>`;
  $('#xm-x').onclick = () => { box.innerHTML = ''; };
  box.scrollIntoView({ behavior: 'smooth', block: 'start' }); $('#xm-form [name=name]').focus();
  $('#xm-form').onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(e.target)), focus = o.focus; delete o.focus;
    if (o.start_date && o.end_date && o.end_date < o.start_date) return toast('The end date is before the start date.', true);
    const r = await act(() => api('xp_save', { expos: [o] })).catch(() => null); if (!r || !r.ids.length) return;
    const id = r.ids[0]; if (focus) await api('xp_update', { id, fields: { focus } }).catch(() => null);
    toast(r.new ? 'Expo added' : 'This expo was already in the calendar — its details were updated'); location.hash = '#expo-' + id; };
}
// look-alike expos ("HPCI India" / "HPCI India 2027", same dates): keep one, merge the rest into it
async function xdDraw() {
  const box = $('#xd-box'); box.innerHTML = '<div class="panel"><p class="sub">Looking for duplicates…</p></div>';
  const d = await api('xp_dupes'); const dt = x => x.edate ? fd(x.edate) + (x.end_date && x.end_date !== x.edate ? ' – ' + fd(x.end_date) : '') : 'no date';
  box.innerHTML = `<div class="panel" style="border:2px solid var(--gold,#e0a800)"><div class="ph"><h2>🔍 Possible duplicate expos <span class="sub">(${d.groups.length})</span></h2><button class="btn link" id="xd-close">Close ✕</button></div>
   ${d.groups.length ? `<p class="sub" style="margin-top:0">Same expo under slightly different names. Pick the one to keep — the others are merged into it: their expo data, exhibitor rows, people assigned, files and links all move across, and empty details are filled in.</p>
    ${d.groups.map((g, gi) => `<div style="border-top:1px solid var(--line);padding:10px 0">${g.map((x, i) => `<label class="row" style="gap:8px;align-items:flex-start;padding:3px 0">
       <input type="radio" name="xd-${gi}" value="${x.id}" ${i === 0 ? 'checked' : ''} style="margin-top:4px"><span><b>${esc(x.name)}</b> <span class="sub">· ${dt(x)} · ${esc([x.venue, x.city].filter(Boolean).join(', ') || '—')}${x.organiser ? ' · ' + esc(x.organiser) : ''}</span>
       <div class="sub">${+x.n_rows} expo data entr${+x.n_rows === 1 ? 'y' : 'ies'} · ${+x.n_people} assigned${x.focus ? ' · ' + (x.focus === 'go' ? '🎯 attempting' : '⛔ not attempting') : ''}</div></span></label>`).join('')}
      <div class="row" style="gap:8px;margin-top:6px"><button class="btn sm" data-xdm="${gi}">Merge — keep the ticked one</button><button class="btn link sm" data-xdskip="${gi}">Not duplicates</button></div></div>`).join('')}`
    : '<p class="sub" style="margin:0">No duplicates found. 👍</p>'}</div>`;
  $('#xd-close').onclick = () => { box.innerHTML = ''; };
  box.querySelectorAll('[data-xdskip]').forEach(b => b.onclick = async () => { const g = d.groups[+b.dataset.xdskip]; await api('xp_not_dupes', { ids: g.map(x => x.id) }).catch(() => null); b.closest('div[style*="border-top"]').remove(); toast('OK — won’t suggest these again'); });
  box.querySelectorAll('[data-xdm]').forEach(b => b.onclick = async () => {
    const gi = +b.dataset.xdm, g = d.groups[gi], keep = +box.querySelector(`input[name="xd-${gi}"]:checked`).value, rest = g.filter(x => +x.id !== keep);
    if (!confirm(`Merge ${rest.map(x => '“' + x.name + '”').join(', ')} into “${g.find(x => +x.id === keep).name}”? This cannot be undone.`)) return;
    for (const x of rest) { const r = await api('expo_merge', { id: x.id, into: keep }).catch(e => { toast(e.message || 'Could not merge', true); return null; }); if (!r) return; }
    toast('Merged'); refresh().then(() => xdDraw()); });
}
// weekly re-reading of expo listing pages (runs from the server's cron job)
async function xwDraw() {
  const box = $('#xw-box'); if (!box) return; const w = await api('xp_watch'); const S = w.summary;
  box.innerHTML = `<div class="ph"><h2>🔁 Weekly auto-check <span class="sub">(${w.pages.length} page${w.pages.length === 1 ? '' : 's'})</span></h2>
     <button class="btn ghost sm" id="xw-now" ${w.running ? 'disabled' : ''}>${w.running ? `Checking… ${w.left} page${w.left === 1 ? '' : 's'} left` : 'Check now'}</button></div>
   <p class="sub" style="margin-top:0">Every Monday the CRM re-reads these events pages with the AI: new expos are added with a 🆕 tag, changed dates are moved, and admin gets a WhatsApp / email.
    Pages that list 2 or more expos are added here by themselves when you read them.</p>
   ${!w.cron_ok ? `<div class="alert warn"><b>The automatic run is not switched on yet</b><span class="m">${w.cron ? 'The server’s cron job last ran ' + esc(w.cron) + '.' : 'The server’s cron job has never run.'} Set it up once in Hostinger → Advanced → Cron Jobs (ask Claude for the steps). Until then nothing is checked by itself.</span></div>` : ''}
   ${!w.ai ? '<div class="alert warn"><b>AI key missing</b><span class="m">Add it in Settings → Business card reading.</span></div>' : ''}
   <div class="row" style="gap:18px;flex-wrap:wrap;margin-bottom:8px"><span><span class="sub">Next check:</span> <b>${esc(fd(w.next.slice(0, 10)))} ${esc(w.next.slice(11))}</b></span>
    ${S ? `<span><span class="sub">Last check ${esc(fd(S.at.slice(0, 10)))}:</span> <b>${S.new} new</b>, ${S.moved} date change${S.moved === 1 ? '' : 's'}${S.errors ? `, <span style="color:#b45309">${S.errors} page${S.errors === 1 ? '' : 's'} could not be read</span>` : ''}</span>` : ''}</div>
   ${w.pages.length ? `<div class="tw"><table><tr><th>Page</th><th>Last checked</th><th class="r">Expos on page</th><th class="r">New last time</th><th></th></tr>
    ${w.pages.map(p => `<tr><td style="max-width:520px;word-break:break-all"><a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.url)}</a>${p.err ? `<div class="sub" style="color:#b45309">⚠ ${esc(p.err)}</div>` : ''}</td>
     <td class="num">${p.last ? esc(fd(p.last.slice(0, 10))) : '<span class="sub">not yet</span>'}</td><td class="r num">${p.found ?? '—'}</td><td class="r num">${p.new ?? '—'}</td>
     <td class="r"><button class="btn link sm" data-xwdel="${esc(p.url)}" title="Stop checking this page">✕</button></td></tr>`).join('')}</table></div>` : '<p class="sub">No pages yet. Read an events page with “Add expos from web links”, or add one below.</p>'}
   <div class="row" style="gap:8px;margin-top:10px"><input id="xw-url" placeholder="https://… an events calendar page to check every week" style="flex:1;min-width:260px"><button class="btn ghost" id="xw-add">+ Watch this page</button></div>`;
  $('#xw-add').onclick = async () => { if (await act(() => api('xp_watch_add', { url: $('#xw-url').value }), 'Added — checked every week').catch(() => null)) xwDraw(); };
  $('#xw-now').onclick = async () => { if (await act(() => api('xp_watch_now', {}), w.cron_ok ? 'Started — it runs within 5 minutes, one page at a time' : 'Queued — it runs once the cron job is set up').catch(() => null)) xwDraw(); };
  box.querySelectorAll('[data-xwdel]').forEach(b => b.onclick = async () => { if (!confirm('Stop checking this page every week?')) return; if (await act(() => api('xp_watch_del', { url: b.dataset.xwdel }), 'Removed').catch(() => null)) xwDraw(); });
}
const XP_FOCUS = { go: '<span class="pill" style="background:#dcfce7;color:#166534">🎯 Attempting</span>', skip: '<span class="pill" style="background:#eee;color:#666">⛔ Not attempting</span>' };
const XP_FOCUS_ROW = { go: 'background:#effbf3;box-shadow:inset 4px 0 0 #16a34a', skip: 'opacity:.5;background:#f6f6f6' };
const xpFocusOpts = v => [['', '— decide —'], ['go', '🎯 Attempting'], ['skip', '⛔ Not attempting']].map(([k, l]) => `<option value="${k}" ${(v || '') === k ? 'selected' : ''}>${l}</option>`).join('');
document.addEventListener('click', async e => { const del = e.target.closest('[data-xdel]');
  if (del) { e.stopPropagation(); e.preventDefault(); const nm = del.closest('tr').querySelector('b').textContent;
    if (!confirm(`Delete “${nm}” from the expo calendar?\n\nIf it is a duplicate with exhibitor data, use “🔍 Find duplicates” → Merge instead, so nothing is lost.`)) return;
    if (await act(() => api('xp_del', { id: del.dataset.xdel }), 'Expo deleted').catch(() => null)) refresh(); return; }
  if (e.target.closest('[data-xfocus]')) e.stopPropagation(); const b = e.target.closest('[data-xfoc]'); if (b) { C.xf.focus = b.dataset.xfoc; refresh(); } }, true);
document.addEventListener('change', async e => { const t = e.target.closest('[data-xfocus]'); if (!t) return;
  const r = await act(() => api('xp_update', { id: t.dataset.xfocus, fields: { focus: t.value } }), t.value === 'go' ? 'Marked 🎯 attempting' : t.value === 'skip' ? 'Marked ⛔ not attempting' : 'Cleared').catch(() => null); if (r) refresh(); });
routes.expocal = async () => {
  const f = C.xf || (C.xf = { when: 'upcoming', q: '', india: 1 });
  const d = await api('xp_list', f);
  if (location.hash.startsWith('#expocal-paste')) { C.xadd = { mode: 'paste', src: new URLSearchParams(location.search).get('src') || '', fromBm: 1, text: '' }; history.replaceState(null, '', location.pathname + '#expocal'); }
  const A = C.xadd;   // the "add from links" panel state
  const cityN = {}; d.expos.forEach(x => { const c = xpCityGroup(x); cityN[c] = (cityN[c] || 0) + 1; });
  const isNew = x => !x.focus && x.found_auto && (Date.now() - new Date(x.found_auto.replace(' ', 'T')).getTime()) < 21 * 864e5;
  const fN = { go: 0, skip: 0, none: 0, new: 0 }; d.expos.forEach(x => { fN[x.focus || 'none']++; if (isNew(x)) fN.new++; });
  const list = d.expos.filter(x => (!f.city || xpCityGroup(x) === f.city) && (!f.focus || (f.focus === 'new' ? isNew(x) : (x.focus || 'none') === f.focus)));
  const byM = new Map(); list.forEach(x => { const k = x.edate ? x.edate.slice(0, 7) : 'zz'; if (!byM.has(k)) byM.set(k, []); byM.get(k).push(x); });
  const months = [...byM.entries()].sort((a, b) => f.when === 'past' ? (a[0] === 'zz' ? 1 : b[0] === 'zz' ? -1 : b[0].localeCompare(a[0])) : a[0].localeCompare(b[0]));
  C.xopen = C.xopen || new Set(); const open = new Set(C.xopen); if (!open.size && months.length) open.add(months[0][0]);
  view().innerHTML = `<div class="head"><div><h1>Expo calendar</h1><p>Major expos to target. Paste expo web links and the AI fills in the name, venue, dates and halls. Open an expo to add its exhibitor list and assign it to the team.</p></div>
   <div class="row"><button class="btn" id="xa-open">✨ Add expos from web links</button>${asAdmin('expocal') ? '<button class="btn ghost" id="xm-open">+ Add expo manually</button><button class="btn ghost" id="xd-open">🔍 Find duplicates</button>' : ''}</div></div>
   <div id="xm-box"></div><div id="xd-box"></div>
  ${A ? `<div class="panel" style="border-color:var(--gold)"><div class="ph"><h2>Add expos from web links</h2><button type="button" class="btn link sm" id="xa-x">Close ✕</button></div>
   <div class="tabs" style="margin-bottom:12px"><a href="#expocal" data-xamode="links" class="${A.mode !== 'paste' ? 'on' : ''}">Web links</a><a href="#expocal" data-xamode="paste" class="${A.mode === 'paste' ? 'on' : ''}">Paste page text</a></div>
   ${A.fromBm && !A.text ? '<div class="inset" style="display:flex;gap:10px;align-items:center;margin-bottom:10px"><span class="xspin"></span><span>Waiting for the page from your <b>⭐ Send to Zest CRM</b> bookmark… keep the expo page tab open. If nothing comes in 30 seconds, go to that page, press Ctrl+A then Ctrl+C, and paste below.</span></div>' : ''}
   ${A.mode === 'paste' ? `<label class="f">Page text <span class="sub" style="font-weight:400">open the expo page, press Ctrl+A then Ctrl+C, and paste here</span><textarea id="xa-text" style="min-height:160px">${esc(A.text || '')}</textarea></label>
     <label class="f" style="margin-top:8px">Page link (optional)<input id="xa-src" value="${esc(A.src || '')}" placeholder="https://…"></label>`
   : `<label class="f">Web links <span class="sub" style="font-weight:400">one per line — a single expo page, or an events calendar page that lists many expos</span><textarea id="xa-links" style="min-height:110px" placeholder="https://www.example-expo.com/&#10;https://www.organiser.com/events-calendar">${esc(A.links || '')}</textarea></label>`}
   ${A.mode !== 'paste' ? `<label class="row" style="gap:6px;margin-top:8px;font-size:13px"><input type="checkbox" id="xa-explore" ${A.explore !== false ? 'checked' : ''}> Also explore the website — follow its Events / Exhibition calendar / Upcoming shows pages <span class="sub">(up to 15 pages per website)</span></label>` : ''}
   <div class="row" style="margin-top:10px"><button class="btn" id="xa-go">✨ Read with AI</button><span class="sub">Each page takes 20–60 seconds — exploring a whole website can take several minutes. Only expos are picked up, not stand-alone conferences.</span></div>
   <div id="xa-prog" style="margin-top:10px"></div>
   ${xpBmHelp()}
   ${A.errs && A.errs.length ? `<div class="warnbox" style="margin-top:10px">${A.errs.map(e => `<div>⚠ ${esc(e)}</div>`).join('')}</div>` : ''}
   ${A.found ? (A.found.length ? `<h3 style="margin:14px 0 6px">Found ${A.found.length} expo${A.found.length === 1 ? '' : 's'} — tick the ones to save</h3>
    <div class="row" style="gap:12px;margin-bottom:6px"><label class="row" style="gap:6px"><input type="checkbox" id="xa-all"> Select all</label><span class="sub">Expos in India are ticked for you.</span></div>
    <div class="tw tall"><table><thead><tr><th></th><th>Expo</th><th>Dates</th><th>Venue</th><th>Halls</th><th>Industry</th><th></th></tr></thead>${A.found.map((x, i) => `<tr><td><input type="checkbox" data-xa="${i}" ${x.pick ? 'checked' : ''}></td>
     <td><b>${esc(x.name)}</b>${x.organiser ? `<div class="sub">${esc(x.organiser)}</div>` : ''}${/Alongside:/.test(x.description || '') ? `<div class="sub">🎤 ${esc(x.description.split('Alongside:').pop().trim())}</div>` : ''}${x.website ? `<div class="sub">${link(x.website)}</div>` : ''}</td><td class="num" style="white-space:nowrap">${x.start_date ? fd(x.start_date) + (x.end_date && x.end_date !== x.start_date ? ' – ' + fd(x.end_date) : '') : '<span class="sub">not given</span>'}</td>
     <td>${esc([x.venue, x.city, x.country].filter(Boolean).join(', ')) || '—'}</td><td>${esc(x.halls || '—')}</td><td class="sub">${esc(x.industry || '')}</td><td>${x.existing_id ? '<span class="pill p-off">already in list</span>' : '<span class="pill p-enquiry">new</span>'}</td></tr>`).join('')}</table></div>
    <div class="row" style="margin-top:10px"><button class="btn" id="xa-save">Save ticked expos</button><span class="sub">An expo already in the list only gets its missing details filled in.</span></div>` : '<p class="sub">No expos were found on that page.</p>') : ''}
   ${A.more && A.more.length ? `<div class="inset" style="margin-top:14px;border-color:var(--gold)"><b>More pages you can read</b> <span class="sub">— pages on other websites (e.g. a show's own site), or pages past the 15-page limit. Tick and read them to add more expos.</span>
    <div style="margin:8px 0;display:grid;gap:4px">${A.more.map((m, i) => `<label class="row" style="gap:6px;font-size:13px"><input type="checkbox" data-xm="${i}" ${m.pick ? 'checked' : ''}> ${esc(m.title || '')} <span class="sub">${esc(m.url)}</span></label>`).join('')}</div>
    <button class="btn ghost sm" id="xm-go">✨ Read ticked pages too</button><div id="xm-prog" style="margin-top:8px"></div></div>` : ''}
  </div>` : ''}
  <div class="panel"><div class="ph"><h2>${f.when === 'past' ? 'Past expos' : f.when === 'all' ? 'All expos' : 'Upcoming expos'} <span class="sub">(${list.length}${list.length !== d.expos.length ? ' of ' + d.expos.length : ''})</span></h2>
    <div class="row" style="gap:8px"><select id="xf-when" style="width:auto"><option value="upcoming" ${f.when === 'upcoming' ? 'selected' : ''}>Upcoming</option><option value="past" ${f.when === 'past' ? 'selected' : ''}>Past</option><option value="all" ${f.when === 'all' ? 'selected' : ''}>All</option></select>
    <label class="row" style="gap:6px;font-size:13px"><input type="checkbox" id="xf-india" ${f.india ? 'checked' : ''}> India only</label><input id="xf-q" placeholder="Search expo, industry, venue…" value="${esc(f.q)}" style="max-width:240px"></div></div>
   <div class="row" style="gap:6px;margin-bottom:12px;flex-wrap:wrap"><span class="sub" style="margin-right:2px"><b>City</b></span>
    ${[['', 'All cities', d.expos.length], ...XP_CITIES.map(([c]) => [c, c, cityN[c] || 0]), ['Other', 'Other cities', cityN.Other || 0]].filter(([k, , n]) => !k || n || f.city === k)
      .map(([k, l, n]) => `<button type="button" class="btn sm ${(f.city || '') === k ? '' : 'ghost'}" data-xcity="${esc(k)}">${esc(l)} <span style="opacity:.7">${n}</span></button>`).join('')}</div>
   <div class="row" style="gap:6px;margin:-4px 0 12px;flex-wrap:wrap"><span class="sub" style="margin-right:2px"><b>Plan</b></span>
    ${[['', 'All', d.expos.length], ['go', '🎯 Attempting', fN.go], ['skip', '⛔ Not attempting', fN.skip], ['none', 'Not decided', fN.none], ...(fN.new ? [['new', '🆕 New this week', fN.new]] : [])].map(([k, l, n]) => `<button type="button" class="btn sm ${(f.focus || '') === k ? '' : 'ghost'}" data-xfoc="${k}">${l} <span style="opacity:.7">${n}</span></button>`).join('')}</div>
   ${list.length ? months.map(([mk, rows]) => `<details class="xmon" data-xmon="${mk}" ${open.has(mk) ? 'open' : ''}><summary><span class="xm-name">${mk === 'zz' ? 'Dates not known yet' : xpMonth(mk)}</span><span class="pill p-enquiry">${rows.length} expo${rows.length === 1 ? '' : 's'}</span>${rows.some(x => x.focus === 'go') ? `<span class="pill" style="background:#dcfce7;color:#166534">🎯 ${rows.filter(x => x.focus === 'go').length} attempting</span>` : ''}
     <span class="sub">${[...new Set(rows.map(xpCity))].slice(0, 6).map(esc).join(' · ')}</span></summary>
     <div class="tw"><table><tr><th>Expo</th><th>Dates</th><th>City · venue</th><th>Industry / sector</th><th class="r">Exhibitors</th><th>Assigned to</th><th>Plan</th></tr>
     ${rows.map(x => `<tr class="click" data-go="expo-${x.id}" style="${XP_FOCUS_ROW[x.focus] || ''}"><td>${x.focus === 'go' ? '🎯 ' : ''}<b>${esc(x.name)}</b> ${isNew(x) ? '<span class="pill" style="background:#fff3c4;color:#8a5a00">🆕 New</span> ' : ''}${xpWhen(x)}${x.organiser ? `<div class="sub">${esc(x.organiser)}</div>` : ''}</td><td class="num" style="white-space:nowrap">${xpDates(x)}</td>
      <td><b style="font-weight:600">${esc(xpCity(x))}</b><div class="sub">${esc([x.venue, x.halls].filter(Boolean).join(' · '))}</div></td><td style="max-width:260px">${x.industry ? esc(x.industry) : '<span class="sub">—</span>'}</td>
      <td class="r num">${x.exhibitors || (x.lists ? '<span class="sub">list added</span>' : '—')}</td><td>${x.people.length ? x.people.map(p => `<span class="chip" style="margin:1px">${p.done ? '✓ ' : ''}${esc(p.name)}</span>`).join(' ') : '<span class="sub">—</span>'}</td>
      <td style="white-space:nowrap">${asAdmin('expocal') ? `<select data-xfocus="${x.id}" style="width:auto;padding:5px 6px;font-size:13px">${xpFocusOpts(x.focus)}</select> <button class="btn link sm" data-xdel="${x.id}" title="Delete this expo">🗑</button>` : (XP_FOCUS[x.focus] || '<span class="sub">—</span>')}</td></tr>`).join('')}</table></div></details>`).join('')
   : blank(f.q || f.city ? 'No expo matches this filter.' : 'No expos here yet. Use “Add expos from web links” to bring them in.')}
   <p class="sub">This is the same expo list used on orders and in Expo data, so expos typed there show up here too.</p></div>
  ${asAdmin('expocal') ? '<div class="panel" id="xw-box"><h2>🔁 Weekly auto-check</h2><p class="sub">Loading…</p></div>' : ''}`;
  if (asAdmin('expocal')) xwDraw();
  if ($('#xd-open')) $('#xd-open').onclick = () => xdDraw();
  if ($('#xm-open')) $('#xm-open').onclick = () => xmDraw();
  $('#xa-open').onclick = () => { C.xadd = C.xadd ? null : { mode: 'links' }; refresh(); };
  if (!A) { xpCalWire(f); return; }
  $('#xa-x').onclick = () => { C.xadd = null; refresh(); };
  if ($('#xa-bm')) $('#xa-bm').onclick = e => { e.preventDefault(); toast('Drag this button to your bookmarks bar — then click it on any expo page', true); };
  view().querySelectorAll('[data-xamode]').forEach(a => a.onclick = e => { e.preventDefault(); A.mode = a.dataset.xamode; refresh(); });
  if ($('#xa-all')) $('#xa-all').onchange = e => { A.found.forEach(x => x.pick = e.target.checked); view().querySelectorAll('[data-xa]').forEach(c => c.checked = e.target.checked); };
  view().querySelectorAll('[data-xa]').forEach(c => c.onchange = () => { A.found[+c.dataset.xa].pick = c.checked; });
  // reads web links; with "explore" on it also follows the same website's events / calendar / show pages (up to 15 pages per site).
  // Pages on other websites, and anything past the limit, are offered in the "More pages" box.
  const SITE_MAX = 15, hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch (e) { return ''; } };
  const siteOf = u => { const h = hostOf(u), p = h.split('.'); return p.slice(/\.(co|com|org|net|gov|ac)\.[a-z]{2}$/.test(h) ? -3 : -2).join('.'); };
  const readUrls = async (urls, found, el) => {
    A.done = A.done || []; const queue = urls.map(u => ({ url: /^https?:\/\//i.test(u) ? u : 'https://' + u, depth: 0 })), used = {}, queued = new Set(queue.map(q => q.url));
    while (queue.length) {
      const { url, depth, title } = queue.shift(), site = siteOf(url);
      if (A.done.includes(url)) continue;
      if ((used[site] || 0) >= SITE_MAX) { addMore([{ url, title }]); continue; }
      used[site] = (used[site] || 0) + 1;
      try {
        xpProg(el, `Reading ${esc(site)} — page ${used[site]}${A.explore !== false ? ` of up to ${SITE_MAX}` : ''}: ${esc(title || url)}… ${found.length} expo${found.length === 1 ? '' : 's'} found so far. Keep this page open.`);
        const pg = await api('xp_fetch', { url }); A.done.push(url, pg.url); let ai = [];
        for (let i = 0; i < pg.parts.length; i++) { const r = await api('xp_extract', { text: pg.parts[i], url: pg.url }); take(r.expos, found); ai = ai.concat(r.other_pages || []); }
        if (pg.more) A.errs.push(`${url}: the page was very long, only the first part was read.`);
        for (const c of [...ai, ...(pg.links || [])]) {   // the AI's picks first, then the site's own events / calendar links
          if (A.done.includes(c.url) || queued.has(c.url)) continue;
          if (A.explore !== false && siteOf(c.url) === site && depth < 3) { queue.push({ url: c.url, depth: depth + 1, title: c.title }); queued.add(c.url); }
          else if (ai.includes(c)) addMore([c]);
        }
      } catch (e) { if (depth === 0) A.errs.push(`${url}: ${e.message}`); }
    }
  };
  const key = x => [x.name, x.start_date, x.city].join('|').toLowerCase();
  const take = (list, found) => list.forEach(x => { if (!found.some(y => key(y) === key(x))) found.push({ ...x, pick: !x.existing_id && (!x.country || /india/i.test(x.country)) }); });
  const addMore = list => { A.more = A.more || []; (list || []).forEach(m => { if (!A.done.includes(m.url) && !A.more.some(y => y.url === m.url)) A.more.push({ ...m, pick: true }); }); };
  if ($('#xm-go')) $('#xm-go').onclick = async () => {
    const urls = A.more.filter(m => m.pick).map(m => m.url); if (!urls.length) return toast('Tick at least one page', true);
    $('#xm-go').disabled = true; A.errs = []; A.more = A.more.filter(m => !m.pick); const found = A.found || [];
    await readUrls(urls, found, $('#xm-prog')); A.found = found; xpProg($('#xm-prog'), ''); refresh();
  };
  view().querySelectorAll('[data-xm]').forEach(c => c.onchange = () => { A.more[+c.dataset.xm].pick = c.checked; });
  if ($('#xa-explore')) $('#xa-explore').onchange = e => { A.explore = e.target.checked; };
  $('#xa-go').onclick = async () => {
    const b = $('#xa-go'); b.disabled = true; A.errs = []; A.more = []; A.done = []; const found = []; const el = $('#xa-prog');
    try {
      if (A.mode === 'paste') {
        A.text = $('#xa-text').value; A.src = $('#xa-src').value.trim(); if (A.text.trim().length < 50) throw new Error('Paste the page text first.');
        const parts = A.text.match(/[\s\S]{1,14000}(\n|$)/g).map((p, i, a) => i ? a[i - 1].split('\n').slice(-6).join('\n') + '\n' + p : p);
        for (let i = 0; i < parts.length; i++) { xpProg(el, `AI is reading the pasted text${parts.length > 1 ? ` (part ${i + 1} of ${parts.length})` : ''}…`); const r = await api('xp_extract', { text: parts[i], url: A.src }); take(r.expos, found); addMore(r.other_pages); }
      } else {
        A.links = $('#xa-links').value; const urls = [...new Set(A.links.split(/\s+/).map(u => u.trim()).filter(u => /^(https?:\/\/)?[\w-]+(\.[\w-]+)+/i.test(u)))];
        if (!urls.length) throw new Error('Paste at least one web link.');
        await readUrls(urls, found, el);
      }
      A.found = found;
    } catch (e) { toast(e.message, true); }
    xpProg(el, ''); b.disabled = false; refresh();
  };
  if ($('#xa-save')) $('#xa-save').onclick = async () => {
    const pick = A.found.filter(x => x.pick); if (!pick.length) return toast('Tick at least one expo', true);
    const r = await act(() => api('xp_save', { expos: pick }), '').catch(() => null); if (!r) return;
    toast(`${r.new} new expo${r.new === 1 ? '' : 's'} added${r.updated ? `, ${r.updated} updated` : ''}${r.same ? `, ${r.same} already up to date` : ''}`);
    C.xadd = null; await reboot().catch(() => {}); refresh();
  };
  xpCalWire(f);
};
function xpCalWire(f) {
  view().querySelectorAll('[data-xcity]').forEach(b => b.onclick = () => { f.city = b.dataset.xcity; C.xopen = new Set(); refresh(); });
  view().querySelectorAll('[data-xmon]').forEach(dt => dt.addEventListener('toggle', () => { C.xopen = C.xopen || new Set(); if (!C.xopen.size) view().querySelectorAll('[data-xmon][open]').forEach(z => C.xopen.add(z.dataset.xmon)); dt.open ? C.xopen.add(dt.dataset.xmon) : C.xopen.delete(dt.dataset.xmon); }));
  $('#xf-when').onchange = e => { f.when = e.target.value; refresh(); };
  $('#xf-india').onchange = e => { f.india = e.target.checked ? 1 : 0; refresh(); };
  let t; $('#xf-q').oninput = e => { clearTimeout(t); t = setTimeout(() => { f.q = e.target.value.trim(); refresh().then(() => { const i = $('#xf-q'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }); }, 350); };
}

routes.expo = async ({ id }) => {
  const d = await api('xp_get', { id }), x = d.expo, admin = asAdmin('expocal'), mine = d.mine;
  const R = C.xrows && +C.xrows.id === +id ? C.xrows : null;   // AI result waiting to be added
  const people = (B.users || []).filter(u => +u.active && +u.id !== +B.me.id || d.people.some(p => +p.user_id === +u.id));
  const deps = [...new Set(people.map(u => u.department || 'Other'))].sort();
  const asg = new Set(d.people.map(p => +p.user_id)), first = d.people[0] || {};
  const F = (l, v) => v ? `<div class="l"><span>${l}</span><span style="text-align:right">${v}</span></div>` : '';
  const aiBtn = (k, v) => `<button class="btn ghost sm" data-xread="${k}" data-v="${v}">✨ Read with AI</button>`;
  const readable = n => /\.(pdf|xlsx|xlsm|csv|txt|docx|jpe?g|png|webp|gif|heic)$/i.test(n);
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#${admin ? 'expocal' : 'myexpos'}">← ${admin ? 'Expo calendar' : 'My expos'}</a></div><h1>${esc(x.name)} ${xpWhen(x)}</h1><p>${xpDates(x)} · ${xpPlace(x)}${x.halls ? ' · ' + esc(x.halls) : ''}</p></div>
   <div class="row">${x.website ? `<a class="btn ghost" href="${esc(x.website)}" target="_blank" rel="noopener">Expo website ↗</a>` : ''}${admin ? '<button class="btn ghost" id="xe-edit-open">Edit details</button><button class="btn link" id="xe-del-top" style="color:#b91c1c">🗑 Delete expo</button>' : ''}</div></div>
  ${mine ? `<div class="panel" style="border-color:${mine.done_at ? 'var(--ok)' : 'var(--gold)'}"><div class="ph"><h2>Your task on this expo</h2>${mine.done_at ? '<span class="pill p-won">done</span>' : mine.due ? `<span class="pill p-quoted">target ${fd(mine.due)}</span>` : ''}</div>
    ${mine.note ? `<p style="margin-top:0;white-space:pre-wrap">${esc(mine.note)}</p>` : '<p class="sub" style="margin-top:0">No instructions added.</p>'}
    <div class="row" style="align-items:flex-end;gap:8px"><label class="f" style="flex:1;min-width:220px">Your note to admin<input id="xm-note" value="${esc(mine.done_note || '')}" placeholder="e.g. Exhibitor list collected, 240 companies added"></label>
     <button class="btn ${mine.done_at ? 'ghost' : ''}" id="xm-done">${mine.done_at ? 'Mark as not done' : '✓ Mark my work done'}</button></div></div>` : ''}
  <div class="split"><div style="display:flex;flex-direction:column;gap:18px;min-width:0">
   <form class="panel" id="xe-edit" hidden><h2>Expo details</h2><div class="grid g3">
     ${[['name', 'Expo name *'], ['venue', 'Venue'], ['city', 'City'], ['country', 'Country'], ['halls', 'Halls'], ['organiser', 'Organiser'], ['industry', 'Industry / sectors'], ['website', 'Expo website'], ['list_url', 'Exhibitor list page']].map(([k, l]) => `<label class="f">${l}<input name="${k}" value="${esc(x[k] || '')}" ${k === 'name' ? 'required' : ''}></label>`).join('')}
     <label class="f">Starts<input type="date" name="edate" value="${esc(x.edate || '')}"></label><label class="f">Ends<input type="date" name="end_date" value="${esc(x.end_date || '')}"></label>
     <label class="f wide">Description<textarea name="description">${esc(x.description || '')}</textarea></label></div>
    <div class="row" style="margin-top:10px"><button class="btn">Save</button><button type="button" class="btn ghost" id="xe-edit-x">Cancel</button><span style="flex:1"></span><button type="button" class="btn link" id="xe-del">Delete expo</button></div></form>

   <div class="panel"><div class="ph"><h2>Exhibitor list</h2><span class="sub">PDF, Excel, Word, photo or web link — the AI turns it into exhibitor rows</span></div>
    ${d.files.length || d.links.length || x.list_url ? `<div class="tw"><table><tr><th>List</th><th>Added by</th><th></th></tr>
     ${x.list_url && !d.links.some(l => l.url === x.list_url) ? `<tr><td>🔗 ${link(x.list_url)}<div class="sub">exhibitor list page found by the AI</div></td><td class="sub">—</td><td class="r">${admin || mine ? `<button class="btn ghost sm" data-xlistpage="1">Use this link</button>` : ''}</td></tr>` : ''}
     ${d.files.map(f => `<tr><td>📄 <a href="file.php?id=${f.id}" target="_blank" rel="noopener">${esc(f.orig_name)}</a> <span class="sub">${Math.max(1, Math.round(f.size / 1024))} KB</span></td><td class="sub">${esc(f.by)} · ${fd(f.created_at.slice(0, 10))}</td><td class="r" style="white-space:nowrap">${readable(f.orig_name) ? aiBtn('file_id', f.id) : '<span class="sub">save as PDF to read</span>'}${admin || +f.uploaded_by === +B.me.id ? ` <button class="btn link" data-xfdel="${f.id}" aria-label="Remove">✕</button>` : ''}</td></tr>`).join('')}
     ${d.links.map(l => `<tr><td>🔗 ${link(l.url)}${l.label ? `<div class="sub">${esc(l.label)}</div>` : ''}</td><td class="sub">${esc(l.by)} · ${fd(l.created_at.slice(0, 10))}</td><td class="r" style="white-space:nowrap">${aiBtn('link_id', l.id)}${admin || +l.added_by === +B.me.id ? ` <button class="btn link" data-xldel="${l.id}" aria-label="Remove">✕</button>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="sub" style="margin-top:0">No exhibitor list yet.</p>'}
    <div class="row" style="margin-top:10px;gap:8px;align-items:flex-end;flex-wrap:wrap">${upBtn('expo', x.id, 'Upload list (PDF / Excel / Word / photo)', '.pdf,.xlsx,.xlsm,.csv,.txt,.docx,.doc,.xls,.jpg,.jpeg,.png,.webp,.heic')}
     <form class="row" id="xl-add" style="gap:6px;flex:1;min-width:260px"><input name="url" placeholder="or paste the exhibitor list web link" style="flex:1"><button class="btn ghost sm">+ Add link</button></form></div>
    <details style="margin-top:10px"><summary class="sub"><b>Paste list text</b> — for sites that block reading, copy the list and paste here</summary><textarea id="xl-text" style="min-height:120px;margin-top:6px"></textarea><div style="margin-top:6px"><button class="btn ghost sm" data-xread="text" data-v="1">✨ Read with AI</button></div></details>
    <div id="xr-prog" style="margin-top:10px"></div>
    ${R && R.errs.length ? `<div class="warnbox" style="margin-top:10px">${R.errs.map(e => `<div>⚠ ${esc(e)}</div>`).join('')}</div>` : ''}${R && R.note ? `<p class="sub">${esc(R.note)}</p>` : ''}</div>
   ${R ? (R.rows.length ? xpRowsPreview(R.rows, d.rows) : '<div class="panel"><p class="sub">The AI did not find any exhibitors in that list.</p></div>') : ''}

   <div class="panel"><div class="ph"><h2>Exhibitors <span class="sub">(${d.rows.length})</span></h2>${admin || (B.modules || []).some(m => ['leads', 'calls'].includes(m)) ? `<a class="btn ghost sm" href="#lexpo-${x.id}">Open in Expo data — edit, assign calls</a>` : ''}</div>
    ${d.rows.length ? `<div class="tw tall"><table><thead><tr><th>#</th><th>Company</th><th>Contact</th><th>Phone</th><th>Email</th><th>Details</th><th>Added by</th></tr></thead>${d.rows.map((r, i) => `<tr><td class="num">${i + 1}</td><td><b>${esc(r.company)}</b></td><td>${esc(r.person || '')}</td><td class="num" style="white-space:nowrap">${esc(r.phone || '')}${r.phone ? ` <a class="btn link wa-ico" href="${esc(waUrl(r.phone, ''))}" target="_blank" rel="noopener" title="WhatsApp">💬</a>` : ''}</td><td>${r.email ? `<a href="mailto:${esc(r.email)}">${esc(r.email)}</a>` : ''}</td><td class="sub">${esc(r.notes || '')}</td><td class="sub">${esc(r.by)}</td></tr>`).join('')}</table></div>`
     : '<p class="sub" style="margin-top:0">No exhibitors yet. Upload the exhibitor list above and click “Read with AI”.</p>'}</div>
  </div>
  <aside style="display:flex;flex-direction:column;gap:18px;min-width:0">
   <div class="panel" style="${x.focus === 'go' ? 'border:2px solid #16a34a;background:#effbf3' : x.focus === 'skip' ? 'background:#f6f6f6' : ''}"><h3>Our plan</h3>
    ${admin ? `<select data-xfocus="${x.id}">${xpFocusOpts(x.focus)}</select>` : (XP_FOCUS[x.focus] || '<span class="sub">Not decided yet</span>')}</div>
   <div class="panel sum" style="position:static"><h3>Expo details</h3>
    ${F('Dates', xpDates(x))}${F('Venue', esc(x.venue || ''))}${F('City', esc([x.city, x.country].filter(Boolean).join(', ')))}${F('Halls', esc(x.halls || ''))}${F('Organiser', esc(x.organiser || ''))}${F('Industry', esc(x.industry || ''))}
    ${F('Website', x.website ? link(x.website) : '')}${F('Read from', x.source_url ? link(x.source_url) : '')}
    ${x.description ? `<p class="sub" style="margin:8px 0 0">${esc(x.description)}</p>` : ''}
    ${d.orders.length ? `<h3 style="margin-top:14px">Our orders at this expo</h3>${d.orders.map(o => `<div class="l"><a href="#project-${o.id}">${esc(o.company)}</a><span class="pill p-${esc(o.status)}">${esc(o.status)}</span></div>`).join('')}` : ''}</div>
   <div class="panel"><h3>${admin ? 'Assign to the team' : 'Working on this expo'}</h3>
    ${d.people.length ? d.people.map(p => `<div class="l" style="display:flex;justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px solid var(--line)"><span><b>${esc(p.name)}</b><span class="sub"> · ${esc(p.department || '')}</span>${p.done_note ? `<div class="sub">“${esc(p.done_note)}”</div>` : ''}</span><span>${p.done_at ? '<span class="pill p-won">done</span>' : p.seen_at ? '<span class="pill p-quoted">working</span>' : '<span class="pill p-off">not opened</span>'}</span></div>`).join('') : '<p class="sub" style="margin-top:0">Nobody assigned yet.</p>'}
    ${admin ? `<form id="xa-form" style="margin-top:12px"><div class="sub" style="margin-bottom:6px"><b>Pick people</b> — tick or untick, then save</div>
     <div style="max-height:260px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:6px 10px">${deps.map(dp => `<div class="sub" style="margin:6px 0 2px"><b>${esc(dp)}</b></div>${people.filter(u => (u.department || 'Other') === dp).map(u => `<label class="row" style="gap:6px;font-size:13px;padding:2px 0"><input type="checkbox" name="u" value="${u.id}" ${asg.has(+u.id) ? 'checked' : ''}> ${esc(u.name)}${u.designation ? ` <span class="sub">· ${esc(u.designation)}</span>` : ''}</label>`).join('')}`).join('')}</div>
     <label class="f" style="margin-top:8px">What to do<textarea name="note" placeholder="e.g. Collect the full exhibitor list with phone numbers, then call the top 50">${esc(first.note || '')}</textarea></label>
     <label class="f" style="margin-top:8px">Target date<input type="date" name="due" value="${esc(first.due || '')}"></label>
     <button class="btn" style="margin-top:10px;width:100%;justify-content:center">Save assignment</button></form>` : ''}</div>
  </aside></div>`;

  // details: edit / delete
  if ($('#xe-edit-open')) {
    $('#xe-edit-open').onclick = () => { $('#xe-edit').hidden = false; $('#xe-edit').scrollIntoView({ behavior: 'smooth' }); };
    $('#xe-edit-x').onclick = () => { $('#xe-edit').hidden = true; };
    $('#xe-del-top').onclick = () => $('#xe-del').click();
    $('#xe-edit').onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('xp_update', { id: x.id, fields: Object.fromEntries(new FormData(e.target)) }), 'Saved').catch(() => null); if (ok) refresh(); };
    $('#xe-del').onclick = async () => { if (!confirm(`Delete “${x.name}” from the expo list? Its assignments and exhibitor-list files are removed too.`)) return; const ok = await act(() => api('xp_del', { id: x.id }), 'Expo deleted').catch(() => null); if (ok) location.hash = '#expocal'; };
  }
  // assignment
  if ($('#xa-form')) $('#xa-form').onsubmit = async e => { e.preventDefault(); const fd_ = new FormData(e.target);
    const ok = await act(() => api('xp_assign', { id: x.id, user_ids: fd_.getAll('u'), note: fd_.get('note'), due: fd_.get('due') }), 'Assignment saved').catch(() => null); if (ok) refresh(); };
  if ($('#xm-done')) $('#xm-done').onclick = async () => { const ok = await act(() => api('xp_done', { id: x.id, done: mine.done_at ? 0 : 1, note: $('#xm-note').value }), mine.done_at ? 'Marked as not done' : 'Marked done').catch(() => null); if (ok) { await reboot().catch(() => {}); refresh(); } };
  // exhibitor list sources
  $('#xl-add').onsubmit = async e => { e.preventDefault(); const url = e.target.url.value.trim(); if (!url) return; const ok = await act(() => api('xp_link_add', { id: x.id, url }), 'Link added').catch(() => null); if (ok) refresh(); };
  if ($('[data-xlistpage]')) $('[data-xlistpage]').onclick = async () => { const ok = await act(() => api('xp_link_add', { id: x.id, url: x.list_url, label: 'Exhibitor list page' }), 'Link added').catch(() => null); if (ok) refresh(); };
  view().querySelectorAll('[data-xldel]').forEach(b => b.onclick = async () => { if (!confirm('Remove this link?')) return; await act(() => api('xp_link_del', { id: b.dataset.xldel }), 'Removed').catch(() => null); refresh(); });
  view().querySelectorAll('[data-xfdel]').forEach(b => b.onclick = async () => { if (!confirm('Remove this file?')) return; await act(() => api('file_del', { id: b.dataset.xfdel }), 'Removed').catch(() => null); refresh(); });
  view().querySelectorAll('[data-xread]').forEach(b => b.onclick = async () => {
    const k = b.dataset.xread, src = k === 'text' ? { text: $('#xl-text').value } : { [k]: +b.dataset.v };
    if (k === 'text' && src.text.trim().length < 30) return toast('Paste the list text first', true);
    view().querySelectorAll('[data-xread]').forEach(z => z.disabled = true);
    try { const r = await xpReadList(x.id, src, $('#xr-prog')); C.xrows = { id: x.id, ...r }; refresh().then(() => $('#xr-prev') && $('#xr-prev').scrollIntoView({ behavior: 'smooth', block: 'start' })); }
    catch (e) { xpProg($('#xr-prog'), ''); toast(e.message, true); view().querySelectorAll('[data-xread]').forEach(z => z.disabled = false); }
  });
  if (R && $('#xr-add')) {
    $('#xr-all').onchange = e => view().querySelectorAll('[data-xr]').forEach(c => c.checked = e.target.checked);
    $('#xr-cancel').onclick = () => { C.xrows = null; refresh(); };
    $('#xr-add').onclick = async () => { const rows = [...view().querySelectorAll('[data-xr]:checked')].map(c => R.rows[+c.dataset.xr]); if (!rows.length) return toast('Tick at least one exhibitor', true);
      const r = await act(() => api('xp_rows_add', { expo_id: x.id, rows }), '').catch(() => null); if (!r) return;
      toast(`${r.added} exhibitor${r.added === 1 ? '' : 's'} added${r.skipped ? ` · ${r.skipped} already there` : ''}`); C.xrows = null; refresh(); };
  }
};

routes.myexpos = async () => {
  const d = await api('xp_mine');
  view().innerHTML = `<div class="head"><div><h1>My expos</h1><p>Expos admin has asked you to work on. Open one to see the details, add its exhibitor list and mark your work done.</p></div></div>
  <div class="panel">${d.expos.length ? `<div class="tw"><table><tr><th>Expo</th><th>Dates</th><th>Venue</th><th>What to do</th><th>Target</th><th class="r">Exhibitors</th><th>Status</th></tr>
   ${d.expos.map(x => `<tr class="click" data-go="expo-${x.id}" style="${x.done_at ? 'opacity:.65' : ''}"><td><b>${esc(x.name)}</b> ${xpWhen(x)}</td><td class="num" style="white-space:nowrap">${xpDates(x)}</td><td>${xpPlace(x)}${x.halls ? `<div class="sub">${esc(x.halls)}</div>` : ''}</td>
    <td class="sub" style="max-width:280px">${esc(x.a_note || '')}</td><td class="num">${x.due ? fd(x.due) : '—'}</td><td class="r num">${x.exhibitors}</td><td>${x.done_at ? '<span class="pill p-won">done</span>' : x.seen_at ? '<span class="pill p-quoted">working</span>' : '<span class="pill p-enquiry">new</span>'}</td></tr>`).join('')}</table></div>`
   : blank('No expos assigned to you yet.')}</div>`;
};

// ---------- vendor dashboard: agreed (chosen quote) · paid · outstanding ----------
const vStat = r => !r.live ? `<span class="sub">${esc(r.status)} — not counted</span>` : r.agreed === null ? '<span class="pill p-pending">no quote chosen</span>' : r.settled ? '<span class="pill p-ok">settled</span>' : r.outstanding > 0.5 ? `<span class="pill p-rejected">${inr(r.outstanding)} due</span>` : '<span class="pill p-ok">fully paid</span>';
routes.vdash = async () => {
  const d = await api('acc_vendors'), t = d.totals;
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#acc">← Accounts</a></div><h1>Vendor dashboard</h1><p>What we agreed with each vendor (the vendor quote chosen on the order), what we have paid, and what is still to pay. Click a vendor for order-by-order details.</p></div><div class="row"><a class="btn ghost" href="#vendors">Vendor list</a></div></div>
  <div class="kpis kclick"><div class="kpi hl" data-vk="out"><span>Outstanding to vendors</span><b>${inr(t.outstanding)}</b><small>${t.with_dues} vendor${t.with_dues === 1 ? '' : 's'} with dues</small></div>
   <div class="kpi" data-vk="agreed"><span>Agreed with vendors</span><b>${inr(t.agreed)}</b><small>chosen quotes on won orders</small></div>
   <div class="kpi" data-vk="paid"><span>Paid to vendors</span><b>${inr(t.paid)}</b><small>${d.payments.length} payment${d.payments.length === 1 ? '' : 's'} · ${t.orders} order${t.orders === 1 ? '' : 's'}</small></div>
   ${t.over > 0.5 ? `<div class="kpi" data-vk="over"><span>Paid more than agreed</span><b>${inr(t.over)}</b><small>check these orders</small></div>` : ''}</div>
  <p class="sub" style="margin:-6px 0 0">Click any box to see what makes up the figure.</p><div id="vkdet"></div>
  <div class="panel"><div class="ph"><h2>Vendors</h2><input id="vdq" placeholder="Search vendor…" value="${esc(C.vdq || '')}" style="max-width:240px"></div>
   ${d.vendors.length ? `<div class="tw"><table><tr><th>Vendor</th><th class="r">Orders</th><th class="r">Agreed</th><th class="r">Paid</th><th class="r">Outstanding</th><th>Last paid</th></tr>
   ${d.vendors.filter(x => !C.vdq || x.vendor.name.toLowerCase().includes(C.vdq.toLowerCase())).map(({ vendor: v, totals: x }) => `<tr class="click" data-go="vendor-${v.id}"><td><b>${esc(v.name)}</b>${v.city || v.notes ? `<div class="sub">${esc([v.city, v.notes].filter(Boolean).join(' · '))}</div>` : ''}</td><td class="r num">${x.orders}</td><td class="r num">${inr(x.agreed)}</td><td class="r num">${inr(x.paid)}</td>
     <td class="r num" style="${x.outstanding > 0.5 ? 'color:var(--bad);font-weight:700' : ''}">${x.outstanding > 0.5 ? inr(x.outstanding) : '<span class="pill p-ok">clear</span>'}${x.over > 0.5 ? `<div class="sub" style="color:var(--amb)">paid ${inr(x.over)} over</div>` : ''}</td><td class="num">${x.last ? fd(x.last) : '—'}</td></tr>`).join('')}
   <tr class="tot"><td><b>Total</b></td><td class="r num">${t.orders}</td><td class="r num">${inr(t.agreed)}</td><td class="r num">${inr(t.paid)}</td><td class="r num"><b>${inr(t.outstanding)}</b></td><td></td></tr></table></div>
   <p class="sub">Agreed = the vendor quote chosen on each won order. Outstanding = agreed − paid, for won orders not yet marked “vendor settled” or completed. Vendor payments come from each order's Payments &amp; costs tab and from accounts entries tagged to an order.${d.idle ? ` ${d.idle} vendor${d.idle === 1 ? ' has' : 's have'} no orders yet and ${d.idle === 1 ? 'is' : 'are'} not shown.` : ''}</p>` : blank('No vendor has been chosen or paid on any order yet.')}</div>`;
  const rowsOf = f => d.vendors.flatMap(x => x.orders.filter(f).map(r => ({ ...r, vendor: x.vendor.name })));
  const OT = (list, cols) => list.length ? `<div class="tw"><table><tr><th>Vendor</th><th>Order</th>${cols.map(c => `<th class="r">${c[0]}</th>`).join('')}</tr>${list.map(r => `<tr class="click" data-go="project-${r.project_id}-money"><td><b>${esc(r.vendor)}</b></td><td>${esc(r.company)}<div class="sub">${esc(r.expo)} · ${fd(r.start_date)}</div></td>${cols.map(c => `<td class="r num">${c[1](r)}</td>`).join('')}</tr>`).join('')}
    <tr class="tot"><td colspan="2"><b>Total</b></td>${cols.map(c => `<td class="r num"><b>${c[2] ? inr(list.reduce((a, r) => a + (+r[c[2]] || 0), 0)) : ''}</b></td>`).join('')}</tr></table></div>` : '<div class="sub">Nothing here.</div>';
  const VK = {
    out: () => ['Outstanding — orders with money still to pay', OT(rowsOf(r => r.outstanding > 0.5).sort((a, b) => b.outstanding - a.outstanding), [['Agreed', r => inr(r.agreed), 'agreed'], ['Paid', r => inr(r.paid), 'paid'], ['Outstanding', r => `<b style="color:var(--bad)">${inr(r.outstanding)}</b>`, 'outstanding']])],
    agreed: () => ['Agreed — chosen vendor quotes on won orders', OT(rowsOf(r => r.agreed !== null && (r.live || r.paid > 0)), [['Agreed', r => inr(r.agreed), 'agreed'], ['Paid', r => inr(r.paid), 'paid'], ['Status', r => vStat(r)]])],
    paid: () => ['Paid — every vendor payment', d.payments.length ? `<div class="tw"><table><tr><th>Date</th><th>Vendor</th><th>Order</th><th>Mode</th><th>Reference</th><th class="r">Amount</th></tr>${d.payments.map(x => `<tr class="click" data-go="project-${x.project_id}-money"><td class="num">${fd(x.pdate)}</td><td><b>${esc(x.vendor)}</b></td><td>${esc(x.company)}<div class="sub">${esc(x.expo)}</div></td><td>${esc(x.mode)}</td><td class="sub">${esc(x.reference || '')}</td><td class="r num">${inr(x.amount)}</td></tr>`).join('')}<tr class="tot"><td colspan="5"><b>Total</b></td><td class="r num"><b>${inr(d.payments.reduce((a, x) => a + +x.amount, 0))}</b></td></tr></table></div>` : '<div class="sub">No payments yet.</div>'],
    over: () => ['Paid more than agreed', OT(rowsOf(r => r.over > 0.5), [['Agreed', r => inr(r.agreed), 'agreed'], ['Paid', r => inr(r.paid), 'paid'], ['Over by', r => `<b style="color:var(--amb)">${inr(r.over)}</b>`, 'over']]) + '<p class="sub">Either the vendor quote on the order needs updating, or a payment was entered twice.</p>'],
  };
  const showV = k => { view().querySelectorAll('[data-vk]').forEach(x => x.classList.toggle('on', x.dataset.vk === k)); const box = $('#vkdet');
    if (!k || !VK[k]) { box.innerHTML = ''; return; } const [title, body] = VK[k]();
    box.innerHTML = `<div class="panel"><div class="ph"><h2>${title}</h2><button type="button" class="btn link sm" id="vkdet-x">Close ✕</button></div>${body}</div>`;
    $('#vkdet-x').onclick = () => { C.vdK = ''; showV(''); }; };
  view().querySelectorAll('[data-vk]').forEach(x => x.onclick = () => { C.vdK = C.vdK === x.dataset.vk ? '' : x.dataset.vk; showV(C.vdK); if (C.vdK) $('#vkdet').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  showV(C.vdK || '');
  $('#vdq').oninput = e => { C.vdq = e.target.value; clearTimeout(C.vdqT); C.vdqT = setTimeout(() => refresh().then(() => { const i = $('#vdq'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); }), 250); };
};
routes.vendor = async ({ id }) => {
  const d = await api('acc_vendor', { id }), v = d.vendor, t = d.totals;
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#vdash">← Vendor dashboard</a></div><h1>${esc(v.name)}</h1><p>${esc([v.city, v.phone, v.email, v.notes].filter(Boolean).join(' · ')) || 'Vendor'}</p></div>${v.phone ? `<div class="row">${waBtn(v.phone, '', 'WhatsApp')}</div>` : ''}</div>
  <div class="kpis kclick"><div class="kpi hl" data-vj="v-orders"><span>Outstanding</span><b>${inr(t.outstanding)}</b><small>still to pay</small></div>
   <div class="kpi" data-vj="v-orders"><span>Agreed</span><b>${inr(t.agreed)}</b><small>${t.orders} order${t.orders === 1 ? '' : 's'}</small></div>
   <div class="kpi" data-vj="v-pays"><span>Paid to vendor</span><b>${inr(t.paid)}</b><small>${t.last ? 'last on ' + fd(t.last) : 'nothing paid yet'}</small></div>
   ${t.over > 0.5 ? `<div class="kpi" data-vj="v-orders"><span>Paid more than agreed</span><b>${inr(t.over)}</b><small>check the orders below</small></div>` : ''}</div>
  <div class="panel" id="v-orders"><h2>Orders</h2>${d.orders.length ? `<div class="tw"><table><tr><th>Order</th><th>Status</th><th class="r">Agreed</th><th class="r">Paid</th><th class="r">Outstanding</th><th>Last paid</th></tr>
   ${d.orders.map(r => `<tr style="${r.live ? '' : 'opacity:.6'}"><td><a href="#project-${r.project_id}-money"><b>${esc(r.company)}</b></a><div class="sub">${esc(r.expo)}${r.location ? ', ' + esc(r.location) : ''} · ${fd(r.start_date)}</div></td><td>${vStat(r)}</td>
     <td class="r num">${r.agreed === null ? '—' : inr(r.agreed)}</td><td class="r num">${inr(r.paid)}${r.over > 0.5 ? `<div class="sub" style="color:var(--amb)">${inr(r.over)} over agreed</div>` : ''}</td><td class="r num" style="${r.outstanding > 0.5 ? 'color:var(--bad);font-weight:700' : ''}">${inr(r.outstanding)}</td><td class="num">${r.last ? fd(r.last) : '—'}</td></tr>`).join('')}
   <tr class="tot"><td><b>Total</b></td><td></td><td class="r num">${inr(t.agreed)}</td><td class="r num">${inr(t.paid)}</td><td class="r num"><b>${inr(t.outstanding)}</b></td><td></td></tr></table></div>
   <p class="sub">To record a payment, open the order (click its name) → Payments &amp; costs, or use + New entry → Payment to vendor. Tick “vendor settled” on the order when the final amount is paid even if it is less than agreed.</p>` : blank('No orders with this vendor yet.')}</div>
  <div class="panel" id="v-pays"><h2>Payments made</h2>${d.payments.length ? `<div class="tw"><table><tr><th>Date</th><th>Order</th><th>Mode</th><th>Reference</th><th class="r">Amount</th></tr>
   ${d.payments.map(x => `<tr><td class="num">${fd(x.pdate)}</td><td><a href="#project-${x.project_id}-money">${esc(x.company)}</a><div class="sub">${esc(x.expo)}</div></td><td>${esc(x.mode)}</td><td class="sub">${esc(x.reference || '')}</td><td class="r num">${inr(x.amount)}</td></tr>`).join('')}</table></div>` : '<div class="sub">No payments yet.</div>'}</div>`;
  view().querySelectorAll('[data-vj]').forEach(x => x.onclick = () => { const el = document.getElementById(x.dataset.vj); el.scrollIntoView({ behavior: 'smooth', block: 'start' }); el.animate([{ boxShadow: '0 0 0 3px var(--gold)' }, { boxShadow: '0 0 0 0 transparent' }], { duration: 1400 }); });
};
routes.accset = async () => {
  const m = await accMeta(true); const c = m.company;
  const F = (k, l, t = 'text') => `<label class="f">${l}<input name="${k}" type="${t}" value="${esc(c[k] || '')}"></label>`;
  view().innerHTML = `<div class="head"><div><div class="crumb"><a href="#acc">← Accounts</a></div><h1>Company & invoice settings</h1><p>Printed on every invoice and quotation.</p></div></div>
  <form class="panel" id="accsetf"><div class="grid g3">${F('name', 'Company name')}${F('gstin', 'GSTIN')}${F('pan', 'PAN')}${F('phone', 'Phone')}${F('email', 'Email')}${F('website', 'Website')}
   <label class="f">State (for CGST/SGST vs IGST)<input name="state" list="states" value="${esc(c.state || '')}"></label><datalist id="states">${STATES.map(x => `<option value="${x}">`).join('')}</datalist>${F('sac', 'Default SAC code')}
   ${F('bank_benef', 'Beneficiary name')}${F('bank_name', 'Bank name')}${F('bank_branch', 'Branch address')}${F('bank_acno', 'Bank account no.')}${F('bank_ifsc', 'IFSC')}${F('bank_swift', 'SWIFT code')}${F('bank_micr', 'MICR code')}${F('books_from', 'Books start date', 'date')}</div>
   <div class="grid" style="margin-top:12px"><label class="f">Address<textarea name="address">${esc(c.address || '')}</textarea></label><label class="f">Invoice terms<textarea name="terms">${esc(c.terms || '')}</textarea></label></div>
   <div style="margin-top:12px"><button class="btn">Save settings</button></div></form>`;
};

// ---------- my expenses (sales + production) ----------
routes.myexp = async () => {
  const d = await api('claim_mine'); B.claims_attention = d.claims.filter(c => ['on_hold', 'rejected'].includes(c.status)).length; renderNav('myexp');
  const ed = C.cledit ? d.claims.find(c => +c.id === +C.cledit) : null, x = ed || { edate: B.today, particular: '', category: d.cats[0], rate: '', qty: 1, gst: '', project_id: '', note: '' };
  const form = `<form class="panel" id="clform" ${ed ? `data-id="${ed.id}"` : ''}><h2>${ed ? 'Correct and send again' : 'Add an expense'}</h2>${ed && ed.reason ? `<div class="alert ${ed.status === 'rejected' ? 'bad' : 'warn'}" style="margin-bottom:10px"><span class="m"><b>Accounts:</b> ${esc(ed.reason)}</span></div>` : ''}
   <div class="grid g3"><label class="f">Date of expense *<input type="date" name="edate" required max="${B.today}" value="${esc(x.edate)}"></label><label class="f wide">Particular of expense *<input name="particular" required value="${esc(x.particular)}" placeholder="e.g. Flight Delhi–Bengaluru for site visit"></label>
    <label class="f">Category<select name="category">${d.cats.map(k => `<option ${k === x.category ? 'selected' : ''}>${esc(k)}</option>`).join('')}</select></label>
    <label class="f">Unit rate (₹) *<input type="number" step="any" name="rate" required value="${esc(x.rate)}" data-clc></label><label class="f">Qty<input type="number" step="any" name="qty" value="${esc(x.qty)}" data-clc></label>
    <label class="f">Total amount<input id="cl-total" readonly tabindex="-1"></label><label class="f">GST (₹, if any)<input type="number" step="any" name="gst" value="${esc(+x.gst ? x.gst : '')}" data-clc></label><label class="f">Grand total<input id="cl-grand" readonly tabindex="-1" style="font-weight:700"></label>
    <label class="f">Order (optional)<select name="project_id"><option value="">— not for an order —</option>${d.projects.map(p => `<option value="${p.id}" ${+p.id === +x.project_id ? 'selected' : ''}>${esc(p.company + ' · ' + p.expo)}</option>`).join('')}</select></label>
    <label class="f wide">Note<input name="note" value="${esc(x.note || '')}"></label>${ed ? '<label class="f wide">What did you change?<input name="reply"></label>' : ''}</div>
   <div class="row" style="margin-top:12px"><label class="up">⬆ Upload bill / proof (JPG, PNG, PDF, Excel)<input type="file" name="file" multiple accept=".jpg,.jpeg,.png,.webp,.heic,.pdf,.xlsx,.xls,.csv"></label>${ed ? fileChips(ed.files) : ''}<button class="btn">${ed ? 'Send again for approval' : 'Submit for approval'}</button>${ed ? '<button type="button" class="btn ghost" id="cl-cancel">Cancel</button>' : ''}</div></form>`;
  view().innerHTML = `<div class="head"><div><h1>My expenses</h1><p>Submit expenses with the bill. Accounts approves, rejects with a reason, or asks for more details.</p></div></div>${form}
  <div class="panel"><h2>My claims</h2>${d.claims.length ? d.claims.map(c => `<div class="inset" style="margin-bottom:10px"><div class="ph" style="margin-bottom:4px"><b>${esc(c.particular)}</b>${claimPill(c)}</div>
    <div class="sub">${fd(c.edate)} · ${esc(c.category || '')}${c.expo ? ' · ' + esc(c.company + ' · ' + c.expo) : ''} · ${inr2(c.rate)} × ${num(c.qty)}${+c.gst ? ' + GST ' + inr2(c.gst) : ''} = <b style="color:var(--ink)">${inr2(c.grand)}</b></div>
    <div class="row" style="margin-top:6px">${fileChips(c.files)}${c.status !== 'approved' ? upBtn('claim', c.id, 'Add bill') : ''}</div>${claimThread(c)}
    ${c.status === 'on_hold' ? `<form class="row" data-clreply="${c.id}" style="margin-top:8px"><input name="text" required placeholder="Give the details accounts asked for" style="flex:1"><button class="btn sm">Send details</button></form>` : ''}
    <div class="row" style="margin-top:6px">${['rejected', 'on_hold'].includes(c.status) ? `<button class="btn ghost sm" data-cledit="${c.id}">Edit & send again</button>` : ''}${c.status !== 'approved' ? `<button class="btn link" data-cldel="${c.id}">Delete</button>` : ''}</div></div>`).join('') : blank('No expenses submitted yet.')}</div>`;
  clCalc();
};
function clCalc() { const f = $('#clform'); if (!f) return; const v = k => +(f.querySelector(`[name=${k}]`).value) || 0; const t = v('rate') * (v('qty') || 1); $('#cl-total').value = inr2(t); $('#cl-grand').value = inr2(t + v('gst')); }

// ---------- TEAM: extra access for one person ----------
function grantPanel(u) {
  const g = u.gmap || {}, cat = C.gcat, today = B.today;
  const row = (k, l, pg) => { const on = k in g, t = (g[k] && g[k].until) || '', ed = g[k] && g[k].edit, over = t && t < today;
    return `<div class="row" style="justify-content:space-between;gap:10px;padding:8px 0;border-top:1px solid var(--line);flex-wrap:wrap">
      <label class="row" style="gap:8px;align-items:center;min-width:260px"><input type="checkbox" data-gk="${k}" ${on && !over ? 'checked' : ''}> ${esc(l)}${over ? ' <span class="sub">(ended ' + fd(t) + ')</span>' : ''}</label>
      ${pg ? `<label class="row sub" style="gap:6px;align-items:center" title="Without this they only see the page"><input type="checkbox" data-ge="${k}" ${ed ? 'checked' : ''}> Can edit</label>` : ''}
      <label class="row sub" style="gap:6px;align-items:center">Till <input type="date" data-gt="${k}" value="${over ? '' : esc(t)}" min="${today}" style="width:auto"> <span>(blank = no end)</span></label></div>`; };
  return `<div class="panel" style="border:2px solid var(--gold,#e0a800)"><h2>Extra access for ${esc(u.name)}</h2>
   <p class="sub" style="margin-top:0">Their own department stays as it is (${esc(u.department)}). Tick anything extra they should see. Add a “Till” date for temporary cover — it switches off by itself after that day.</p>
   <h3 style="margin:10px 0 2px">Single pages <span class="sub" style="font-weight:400">— view only, unless you tick “Can edit” (e.g. covering for someone on leave)</span></h3>${Object.entries(cat.pages).map(([k, l]) => row(k, l, 1)).join('')}
   <h3 style="margin:14px 0 2px">Whole department menus</h3>${Object.entries(cat.sections).filter(([k]) => k !== modOf(u.department)).map(([k, l]) => row(k, l)).join('')}
   <div class="row" style="margin-top:12px"><button class="btn" data-grantsave="${u.id}">Save access</button><button class="btn link" data-grantx="1">Cancel</button></div></div>`;
}
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-grantu],[data-grantsave],[data-grantx]'); if (!b) return;
  if (b.dataset.grantx) { $('#grant-box').innerHTML = ''; return; }
  if (b.dataset.grantu) { const u = C.team.users.find(x => +x.id === +b.dataset.grantu); $('#grant-box').innerHTML = grantPanel(u); $('#grant-box').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  const grants = {}; document.querySelectorAll('#grant-box [data-gk]').forEach(c => { if (c.checked) { const k = c.dataset.gk, e2 = document.querySelector(`#grant-box [data-ge="${k}"]`); grants[k] = { until: document.querySelector(`#grant-box [data-gt="${k}"]`).value || '', edit: e2 && e2.checked ? 1 : 0 }; } });
  const r = await act(() => api('user_grants', { id: b.dataset.grantsave, grants }), 'Access saved — they see it when they next open or refresh the CRM').catch(() => null);
  if (r) { $('#grant-box').innerHTML = ''; refresh(); }
});

// ---------- TEAM ----------
routes.team = async () => {
  const d = await api('users'); const ed = C.editUser ? d.users.find(u => +u.id === +C.editUser) : null; C.team = d;
  if (!C.gcat) C.gcat = await api('users', { catalog: 1 });
  const deptOpts = sel => B.departments.map(x => `<option ${x === sel ? 'selected' : ''}>${esc(x)}</option>`).join('');
  view().innerHTML = `
  <div class="head"><div><h1>Team</h1><p>Only admin sets role and department. The department decides the daily report format. Use <b>Access</b> to switch on extra menu items for one person — for good, or till a date (e.g. while someone is on leave).</p></div></div>
  <div id="grant-box"></div>
  <div class="panel"><div class="tw"><table><tr><th>Name</th><th>Login email</th><th>Designation</th><th>Department</th><th>Access</th><th>Joined</th><th>Status</th><th></th></tr>
   ${d.users.map(u => `<tr><td><b>${esc(u.name)}</b><div class="sub">${esc(u.phone || '')}</div>${u.rep_off_from && (!u.rep_off_till || u.rep_off_till >= B.today) ? `<span class="pill p-pending" title="Daily reports stopped">No daily report${u.rep_off_from > B.today ? ' from ' + fd(u.rep_off_from) : ''}${u.rep_off_till ? ' till ' + fd(u.rep_off_till) : ''}</span>` : ''}</td><td>${esc(u.email)}</td><td>${esc(u.designation || '')}</td><td>${esc(u.department)}${(u.extra || []).length ? `<div class="sub">+ ${u.extra.map(esc).join(', ')}</div>` : ''}</td><td>${u.role === 'admin' ? '<span class="pill p-enquiry">admin</span>' : MOD_LABEL[modOf(u.department)]}${Object.keys(u.gnow || {}).length ? `<div style="margin-top:4px">${Object.entries(u.gnow).map(([k, t]) => `<span class="pill" style="background:#fff7e0;color:#8a5a00;margin:2px 2px 0 0">+ ${esc(C.gcat ? (C.gcat.pages[k] || C.gcat.sections[k] || k) : k)}${C.gcat && C.gcat.pages[k] ? (t.edit ? ' · edit' : ' · view') : ''}${t.until ? ' · till ' + fd(t.until) : ''}</span>`).join('')}</div>` : ''}</td><td class="num">${fd(u.joined_on)}</td><td>${+u.active ? '<span class="pill p-ok">active</span>' : '<span class="pill p-off">disabled</span>'}</td><td class="r" style="white-space:nowrap"><button class="btn ghost sm" data-edituser="${u.id}">Edit</button>${u.role !== 'admin' ? ` <button class="btn ghost sm" data-grantu="${u.id}">Access</button>` : ''}${B.acc ? ` <a class="btn ghost sm" href="#payemp-${u.id}">Salary</a>` : ''}</td></tr>`).join('')}</table></div></div>
  <div class="panel"><h2>What each department works on</h2><p class="sub" style="margin-top:0">Decides the screens an employee gets as soon as their login is created. Everyone also has the daily report.</p>
   <div class="tw"><table><tr><th>Department</th><th>Works on</th><th class="r">People</th></tr>${B.departments.map(x => `<tr><td><b>${esc(x)}</b></td><td><select data-deptmod="${esc(x)}" aria-label="${esc(x)} works on">${Object.entries(MOD_LABEL).map(([k, l]) => `<option value="${k}" ${modOf(x) === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td><td class="r num">${d.users.filter(u => u.department === x && +u.active && u.role === 'employee').length}</td></tr>`).join('')}</table></div></div>
  <form class="panel" id="uform"><h2>${ed ? 'Edit ' + esc(ed.name) : 'Create employee login'}</h2>
   <div class="grid"><label class="f">Full name *<input name="name" required value="${esc(ed?.name)}"></label>
    <label class="f">Email (login ID) *<input name="email" type="email" ${ed ? 'disabled' : 'required'} value="${esc(ed?.email)}"></label>
    <label class="f">Designation<input name="designation" placeholder="e.g. Sales Executive" value="${esc(ed?.designation)}"></label>
    <label class="f">Main department *<select name="department">${deptOpts(ed?.department)}</select><span class="sub" style="font-weight:400">Decides the daily report format</span></label>
    <div class="f" style="grid-column:1/-1"><span>Also works in <span class="sub" style="font-weight:400">(optional — gives the screens of these departments too)</span></span><div class="row" style="gap:14px;flex-wrap:wrap;margin-top:6px">${B.departments.map(x => `<label style="display:flex;gap:6px;align-items:center;font-weight:400"><input type="checkbox" name="extra_depts" value="${esc(x)}" ${(ed?.extra || []).includes(x) ? 'checked' : ''}> ${esc(x)}</label>`).join('')}</div></div>
    <label class="f">Phone<input name="phone" value="${esc(ed?.phone)}"></label>
    <label class="f">Shift start <span class="sub" style="font-weight:400">(blank = company time)</span><input type="time" name="shift_start" value="${esc(ed?.shift_start || '')}"></label>
    <label class="f">Shift end<input type="time" name="shift_end" value="${esc(ed?.shift_end || '')}"></label>
    <label class="f">Access<select name="role"><option value="employee">Employee</option><option value="admin" ${ed?.role === 'admin' ? 'selected' : ''}>Admin (sees everything)</option><option value="auditor" ${ed?.role === 'auditor' ? 'selected' : ''}>Auditor (sees all accounts, changes nothing)</option></select></label>
    <label class="f">Date of joining<input type="date" name="joined_on" value="${esc(ed ? ed.joined_on || '' : B.today)}"></label>
    <label class="f">${ed ? 'New password (leave blank to keep)' : 'Password * (min 8)'}<input name="password" type="text" autocomplete="new-password" ${ed ? '' : 'required minlength="8"'}></label>
    ${ed ? `<label class="f">Status<select name="active"><option value="1">Active</option><option value="0" ${+ed.active ? '' : 'selected'}>Disabled (cannot sign in)</option></select></label>` : ''}
    ${ed && ed.role === 'employee' ? `<div class="f" style="grid-column:1/-1;border:1px solid var(--line);border-radius:10px;padding:10px 12px"><label style="display:flex;gap:8px;align-items:center;font-weight:600"><input type="checkbox" name="rep_off" value="1" id="repoff" ${ed.rep_off_from ? 'checked' : ''} style="width:auto"> Stop daily reports for ${esc(ed.name)}</label>
      <div class="row" id="repoffd" style="gap:10px;margin-top:8px;${ed.rep_off_from ? '' : 'display:none'}"><label class="f">From<input type="date" name="rep_off_from" value="${esc(ed.rep_off_from || B.today)}"></label><label class="f">Till <span class="sub" style="font-weight:400">(blank = until you switch it back on)</span><input type="date" name="rep_off_till" value="${esc(ed.rep_off_till || '')}"></label></div>
      <span class="sub" style="font-weight:400">They are not counted as “not received” and get no reminders on these days. They can still send a report if they want. Past days stay as they are.</span></div>` : ''}</div>
   <div class="row" style="margin-top:12px"><button class="btn">${ed ? 'Save changes' : 'Create login'}</button>${ed ? '<button type="button" class="btn ghost" id="ucancel">Cancel</button>' : ''}</div>
   <p class="sub">Share the email and password with the employee. They can change the password from Account.</p></form>`;
  $('#uform').onsubmit = async e => {
    e.preventDefault(); const fd0 = new FormData(e.target), o = Object.fromEntries(fd0); o.extra_depts = fd0.getAll('extra_depts'); if (ed) { o.id = ed.id; o.active = o.active === '1'; if ($('#repoff')) o.rep_off = $('#repoff').checked ? 1 : 0; }
    await act(() => api('user_save', o), ed ? 'Saved' : 'Login created'); C.editUser = null; await reboot(); refresh();
  };
  if ($('#ucancel')) $('#ucancel').onclick = () => { C.editUser = null; refresh(); };
  if ($('#repoff')) $('#repoff').onchange = e => { $('#repoffd').style.display = e.target.checked ? '' : 'none'; };
};

// ---------- REPORT FORMATS ----------
routes.formats = async () => {
  if (!C.tpls) C.tpls = JSON.parse(JSON.stringify(B.templates));
  const dept = C.fmDept && B.departments.includes(C.fmDept) ? C.fmDept : B.departments[0];
  C.fmDept = dept;
  const F = C.tpls[dept] || (C.tpls[dept] = [{ k: 'company', l: 'Company / client', t: 'text', req: 1 }, { k: 'brief', l: 'Work done', t: 'long' }]);
  const types = { text: 'Short text', long: 'Long text', number: 'Number', date: 'Date', select: 'Dropdown', file: 'File upload' };
  const dirty = JSON.stringify(C.tpls) !== JSON.stringify(B.templates);
  view().innerHTML = `
  <div class="head"><div><h1>Report formats</h1><p>Each department fills a different daily report. Saved changes apply from the next report.</p></div>
   <div class="row"><label class="f" style="min-width:200px">Department<select id="fm-dept">${B.departments.map(x => `<option ${x === dept ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></label></div></div>
  ${dirty ? '<div class="alert warn"><b>You have unsaved changes</b><div class="row"><button class="btn sm" id="fm-save">Save all formats</button><button class="btn ghost sm" id="fm-reset">Discard</button></div></div>' : ''}
  <div class="panel"><h2>${esc(dept)} — daily report fields</h2><div class="tw"><table><tr><th>#</th><th>Field</th><th>Type</th><th>Choices</th><th></th></tr>
   ${F.map((f, i) => `<tr><td>${i + 1}</td><td><b>${esc(f.l)}</b>${i === 0 ? ' <span class="sub">(required)</span>' : ''}</td><td>${types[f.t]}</td><td class="sub">${f.o ? esc(f.o.join(', ')) : ''}</td><td class="r">${i > 1 ? `<button class="btn link" data-fmup="${i}" title="Move up">↑</button>` : ''}${i > 0 ? `<button class="btn link" data-fmdel="${i}">Remove</button>` : ''}</td></tr>`).join('')}</table></div>
   <form class="grid g3 inset" id="fm-add" style="margin-top:12px"><label class="f">New field name<input name="l" required placeholder="e.g. Site visit done?"></label><label class="f">Type<select name="t">${Object.entries(types).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label><label class="f">Choices (dropdown only, comma separated)<input name="o" placeholder="Yes, No"></label><div style="align-self:end"><button class="btn ghost sm">+ Add field</button></div></form></div>
  <div class="panel"><h2>Preview — what ${esc(dept)} staff will see</h2><div class="grid g3">${F.map(f => fieldInput(f, 'pv', '')).join('')}</div>${F.find(f => f.t === 'file') ? `<div style="margin-top:8px"><span class="up">⬆ ${esc(F.find(f => f.t === 'file').l)}</span></div>` : ''}</div>
  <div class="panel"><h2>Departments</h2><div class="row">${B.departments.map(x => `<span class="chip"><span>${esc(x)}</span></span>`).join('')}</div>
   <form class="row" id="dep-add" style="margin-top:10px"><input name="d" placeholder="New department, e.g. Production" style="max-width:300px" required><button class="btn ghost sm">+ Add department</button></form></div>`;
  $('#fm-add').onsubmit = e => {
    e.preventDefault(); const o = Object.fromEntries(new FormData(e.target)); const l = o.l.trim(); if (!l) return;
    if (o.t === 'file' && F.some(f => f.t === 'file')) return toast('This format already has a file upload', true);
    const fld = { k: 'f' + Date.now().toString(36), l, t: o.t };
    if (o.t === 'select') { fld.o = o.o.split(',').map(x => x.trim()).filter(Boolean); if (!fld.o.length) return toast('Add the dropdown choices', true); }
    const fi = F.findIndex(f => f.t === 'file'); fi < 0 ? F.push(fld) : F.splice(fi, 0, fld); refresh();
  };
  $('#dep-add').onsubmit = async e => { e.preventDefault(); const v = new FormData(e.target).get('d').trim(); if (!v || B.departments.includes(v)) return; await act(() => api('settings_save', { departments: [...B.departments, v] }), 'Department added'); await reboot(); C.fmDept = v; refresh(); };
  if ($('#fm-save')) $('#fm-save').onclick = async () => { await act(() => api('settings_save', { templates: C.tpls }), 'Report formats saved'); await reboot(); C.tpls = null; refresh(); };
  if ($('#fm-reset')) $('#fm-reset').onclick = () => { C.tpls = null; refresh(); };
};

// ---------- SETTINGS ----------
routes.settings = async () => {
  const [d, st] = await Promise.all([api('settings'), api('storage')]);
  view().innerHTML = `
  <div class="head"><div><h1>Holidays & lists</h1><p>Reports are not expected on week-offs and declared holidays.</p></div></div>
  <div class="grid">
   <div class="panel"><h2>Weekly off</h2><div class="row">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((x, i) => `<label class="row" style="gap:4px"><input type="checkbox" data-woff="${i}" ${B.weekly_off.includes(i) ? 'checked' : ''}>${x}</label>`).join('')}</div>
    <h3 style="margin:16px 0 6px">Start tracking reports from</h3><div class="row"><input type="date" id="trackf" value="${esc(d.track_from)}" style="max-width:200px"><button class="btn ghost sm" id="trackf-save">Save</button></div></div>
   <div class="panel"><h2>Declared holidays</h2>${d.holidays.length ? `<div class="tw"><table>${d.holidays.map(h => `<tr><td class="num">${fd(h.hdate)}</td><td>${esc(h.reason)}</td><td class="r"><button class="btn link" data-delhol="${h.id}">✕</button></td></tr>`).join('')}</table></div>` : '<div class="sub">None yet.</div>'}
    <form class="grid g3" id="hol-add" style="margin-top:10px"><label class="f">Date<input type="date" name="hdate" required></label><label class="f">Reason<input name="reason" required placeholder="e.g. Diwali"></label><div style="align-self:end"><button class="btn ghost sm">+ Add holiday</button></div></form></div>
  </div>
  <div class="panel" id="expolist"><div class="ph"><h2>Expo list</h2><span class="sub">${(B.expos || []).length} expos</span></div>
   <p class="sub" style="margin-top:0">Add an expo once. Everyone can then pick it from the list when they type the expo name — dates and venue fill in by themselves. Expos typed on new orders are added here automatically.</p>
   <form class="grid g3 inset" id="ex-form"><input type="hidden" name="id"><label class="f">Expo name *<input name="name" required></label><label class="f">Start date<input type="date" name="edate"></label><label class="f">End date<input type="date" name="end_date"></label><label class="f">City<input name="city"></label><label class="f">Venue<input name="venue" placeholder="e.g. Bharat Mandapam"></label>
    <div class="row" style="align-self:end"><button class="btn ghost sm" id="ex-btn">+ Add expo</button><button type="button" class="btn link" id="ex-cancel" hidden>Cancel</button></div></form>
   ${(() => { const m = C.exMerge && (B.expos || []).find(x => +x.id === +C.exMerge); return m ? `<form class="inset" id="ex-mg" style="margin-top:10px;border-color:var(--navy-2)"><b>Merge “${esc(m.name)}”</b><p class="sub" style="margin:4px 0 8px">Pick the correct name to keep. Every order and expo data entry under “${esc(m.name)}” moves to it, and “${esc(m.name)}” is removed.</p>
    <div class="row" style="align-items:flex-end"><label class="f" style="min-width:260px">Keep this expo<select name="into" required><option value="">Select</option>${B.expos.filter(x => +x.id !== +m.id).map(x => `<option value="${x.id}">${esc(x.name)}${x.edate ? ' · ' + fd(x.edate) : ''}</option>`).join('')}</select></label><button class="btn sm">Merge</button><button type="button" class="btn link" id="ex-mg-x">Cancel</button></div></form>` : ''; })()}
   <div class="row" style="margin-top:10px"><input id="ex-q" placeholder="Search expos" style="max-width:260px"></div>
   <div class="tw" style="margin-top:8px;max-height:420px;overflow:auto"><table id="ex-tab"><tr><th>Expo</th><th>Dates</th><th>City</th><th>Venue</th><th></th></tr>${(B.expos || []).map(e => `<tr data-exrow="${esc((e.name + ' ' + (e.city || '') + ' ' + (e.venue || '')).toLowerCase())}"><td><b>${esc(e.name)}</b></td><td class="num">${e.edate ? fd(e.edate) + (e.end_date && e.end_date !== e.edate ? ' – ' + fd(e.end_date) : '') : '—'}</td><td>${esc(e.city || '')}</td><td>${esc(e.venue || '')}</td><td class="r" style="white-space:nowrap"><button class="btn link" data-exedit="${e.id}">Edit</button> <button class="btn link" data-exmerge="${e.id}">Merge</button> <button class="btn link" data-exdel="${e.id}" aria-label="Remove ${esc(e.name)}">✕</button></td></tr>`).join('') || '<tr><td colspan="5" class="sub">No expos yet.</td></tr>'}</table></div></div>
  <form class="panel" id="profset"><div class="ph"><h2>Company profile for new clients</h2>${B.profile?.file ? `<a class="btn link" href="profile.php" target="_blank" rel="noopener">Open the profile</a>` : ''}</div>
   <p class="sub" style="margin-top:0">Sales send this PDF from the New client form and each client's page — on WhatsApp or by email — with the message below. They can change the message for any client before sending.</p>
   <div class="row" style="align-items:center">${B.profile?.file ? `<span class="chip">📄 <span>${esc(B.profile.file.orig_name)}</span><span class="sub">· ${mb(B.profile.file.size)} · uploaded ${fd(B.profile.file.created_at)}</span></span>` : '<span class="pill p-bad">not uploaded yet</span>'}
    <label class="up">⬆ ${B.profile?.file ? 'Replace with a new PDF' : 'Upload the profile PDF'}<input type="file" id="prof-up" accept=".pdf,application/pdf"></label></div>
   <div style="height:10px"></div>
   <div class="grid"><label class="f">WhatsApp message<textarea name="wa" rows="12">${esc(B.profile?.msgs.wa || '')}</textarea></label>
    <div class="grid" style="grid-template-columns:1fr;gap:10px"><label class="f">Email subject<input name="subj" value="${esc(B.profile?.msgs.subj || '')}"></label><label class="f">Email message<textarea name="body" rows="9">${esc(B.profile?.msgs.body || '')}</textarea></label></div></div>
   <p class="sub">Filled in automatically: <b>{name}</b> contact person's first name · <b>{expo}</b> expo name · <b>{place}</b> expo venue / city (from the Expo list) · <b>{company}</b> · <b>{me}</b> sender's name · <b>{my_designation}</b> sender's designation · <b>{my_phone}</b> sender's phone (from Team) · <b>{link}</b> web link to the PDF (optional).</p>
   <div class="row"><button class="btn sm">Save messages</button><button type="button" class="btn link" id="prof-reset">Back to the standard messages</button></div></form>
  <form class="panel" id="smtpset"><h2>Email sending</h2><p class="sub" style="margin-top:0">Sales and admin send the company profile from <b>their own email</b> (the one they log in with). Set the company mail server here once; each person types their email password once (in the send box, or Account → Email sending).</p>
   <div class="grid g3"><label class="f">Email provider<select id="smtp-pre"><option value="">Pick to fill the servers</option><option value="smtp.hostinger.com|465|ssl|imap.hostinger.com">Hostinger email</option><option value="smtp.office365.com|587|tls|outlook.office365.com">Microsoft 365 / Outlook</option><option value="smtp.gmail.com|465|ssl|imap.gmail.com">Google Workspace / Gmail</option><option value="smtp.zoho.in|465|ssl|imap.zoho.in">Zoho Mail (India)</option><option value="smtpout.secureserver.net|465|ssl|imap.secureserver.net">GoDaddy email</option></select></label>
    <label class="f">Sending server (SMTP)<input name="host" value="${esc(d.smtp.host)}" placeholder="smtp.hostinger.com"></label><label class="f">Port<input name="port" type="number" value="${esc(d.smtp.port)}"></label>
    <label class="f">Security<select name="secure">${[['ssl', 'SSL (port 465)'], ['tls', 'STARTTLS (port 587)'], ['none', 'None']].map(([k, l]) => `<option value="${k}" ${d.smtp.secure === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="f">Sent-folder server (IMAP) <span class="sub" style="font-weight:400">keeps a copy in Sent</span><input name="imap_host" value="${esc(d.smtp.imap_host)}" placeholder="imap.hostinger.com"></label><label class="f">IMAP port<input name="imap_port" type="number" value="${esc(d.smtp.imap_port)}"></label></div>
   <div class="grid g3" style="margin-top:10px"><label class="f" style="grid-column:span 3">Always Cc when admin sends (separate with commas)<input name="cc_admin" value="${esc(d.smtp.cc.admin)}"></label>
    <label class="f" style="grid-column:span 3">Always Cc when anyone else in the team sends<input name="cc_team" value="${esc(d.smtp.cc.team)}"></label></div>
   <div class="row" style="margin-top:10px"><button class="btn sm">Save</button></div>
   ${d.smtp.people.length ? `<h3 style="margin:14px 0 6px">Who can send</h3><div class="row" style="flex-wrap:wrap">${d.smtp.people.map(x => `<span class="chip"><span>${esc(x.name)}</span><span class="sub">${esc(x.email)}</span>${x.ready ? '<span class="pill p-ok">connected</span>' : '<span class="pill p-pending">password not saved yet</span>'}</span>`).join('')}</div>` : ''}</form>
  <div class="grid">
   <div class="panel"><h2>Rejection reasons</h2>${B.reasons.map(r => `<div class="row" style="justify-content:space-between;padding:3px 0"><span>${esc(r.label)}</span><button class="btn link" data-delreason="${r.id}">✕</button></div>`).join('')}
    <form class="row" id="rs-add" style="margin-top:8px"><input name="label" placeholder="New reason" required style="flex:1"><button class="btn ghost sm">Add</button></form></div>
   <div class="panel"><h2>Vendors</h2>${B.vendors.length ? `<div class="tw"><table><tr><th>Vendor</th><th>Phone</th><th>City</th><th>Email</th><th></th></tr>${B.vendors.map(v => `<tr><td><b>${esc(v.name)}</b></td><td class="num">${esc(v.phone || '')}</td><td>${esc(v.city || '')}</td><td>${esc(v.email || '')}</td><td class="r"><button class="btn link" data-delvendor="${v.id}">✕</button></td></tr>`).join('')}</table></div>` : '<div class="sub">No vendors yet.</div>'}
    <form class="grid g3 inset" id="vd-add" style="margin-top:10px"><label class="f">Vendor name *<input name="name" required></label><label class="f">Phone *<input name="phone" type="tel" required></label><label class="f">City *<input name="city" required></label><label class="f">Email<input name="email" type="email"></label><div style="align-self:end"><button class="btn ghost sm">+ Add vendor</button></div></form></div>
  </div>
  <form class="panel" id="aiset"><h2>Business card reading</h2><p class="sub" style="margin-top:0">Photos of business cards are read automatically by an AI vision service (Anthropic Claude). Paste the API key from console.anthropic.com → API keys. The service bills a small amount per photo to your Anthropic account.</p>
   <div class="grid g3"><label class="f">API key ${d.cards_ai.has_key ? `<span class="pill p-ok">saved · ${esc(d.cards_ai.hint)}</span>` : '<span class="pill p-bad">not set</span>'}<input name="key" type="password" autocomplete="off" placeholder="${d.cards_ai.has_key ? 'Leave blank to keep the saved key' : 'sk-ant-…'}"></label>
    <label class="f">Model<input name="model" value="${esc(d.cards_ai.model)}"></label></div>
   <div class="row" style="margin-top:10px"><button class="btn sm">Save</button>${d.cards_ai.has_key ? '<button type="button" class="btn ghost sm" id="ai-test">Test connection</button><button type="button" class="btn link" id="ai-remove">Remove key</button>' : ''}</div></form>
  <form class="panel" id="qdefs"><h2>Quote template</h2><p class="sub" style="margin-top:0">Every generated quote starts with these. Sales can still change them on each quote. One point per line.</p>
   <div class="grid g3"><label class="f">Valid for (days)<input type="number" name="valid_days" min="1" value="${d.quote_defaults.valid_days}"></label><label class="f wide">Default scope of work<input name="scope" value="${esc(d.quote_defaults.scope)}"></label></div>
   <div class="grid" style="margin-top:10px">${[['payment_terms', 'Payment terms'], ['notes', 'Important notes & terms ({valid} = validity days)'], ['client_resp', 'Client responsibilities & ownership'], ['excludes', 'Quotation does not include']].map(([k, l]) => `<label class="f">${l}<textarea name="${k}" rows="${d.quote_defaults[k].length + 1}">${esc(d.quote_defaults[k].join('\n'))}</textarea></label>`).join('')}</div>
   <div style="margin-top:10px"><button class="btn sm">Save quote template</button> <span class="sub">Bank details & GSTIN: <a href="#accset">Company settings</a></span></div></form>
  <div class="panel" id="storage"><h2>Files & storage</h2><p class="sub" style="margin-top:0">Every upload is compressed automatically: photos, screenshots and the pictures inside PDF, Word, Excel and PowerPoint files. Text and drawings are not touched.</p>
   ${!st.tools.gd || !st.tools.zip ? `<div class="alert bad"><b>Compression tools missing on this server</b><span class="m">Ask hosting to enable the PHP "${!st.tools.gd ? 'gd' : ''}${!st.tools.gd && !st.tools.zip ? '" and "' : ''}${!st.tools.zip ? 'zip' : ''}" extension. Uploads still work, but are not compressed.</span></div>` : ''}
   <div class="kpis"><div class="kpi"><span>Files stored</span><b>${st.files}</b></div><div class="kpi"><span>Space used</span><b>${mb(st.size)}</b></div><div class="kpi hl"><span>Space saved by compression</span><b>${mb(st.saved)}</b></div><div class="kpi"><span>Largest upload allowed</span><b>${st.limit_mb} MB</b>${st.limit_mb < 50 ? '<small>hosting limit — can be raised in hPanel → PHP settings</small>' : ''}</div></div>
   <div class="row" style="align-items:flex-end;margin-top:12px"><label class="f">Picture quality<select id="fq">${Object.entries(st.levels).map(([k, v]) => `<option value="${k}" ${st.level === k ? 'selected' : ''}>${esc(v.label)} (up to ${v.max} px)</option>`).join('')}</select></label><button class="btn ghost sm" id="fq-save">Save</button>
    ${st.pending ? `<button class="btn sm" id="shr-run">Compress ${st.pending} older file${st.pending > 1 ? 's' : ''} now</button>` : '<span class="sub">All files are compressed.</span>'}</div>
   <div class="sub" id="shr-prog" style="margin-top:8px"></div></div>
  <div class="panel"><h2>Furniture & fixtures list</h2><p class="sub" style="margin-top:0">Shown as tick boxes on every production job.</p>
   <div class="row">${(B.furniture_items || []).map((x, i) => `<span class="chip"><span>${esc(x)}</span><button class="btn link" data-delfurn="${i}" aria-label="Remove ${esc(x)}">✕</button></span>`).join('')}</div>
   <form class="row" id="furn-add" style="margin-top:10px"><input name="item" placeholder="e.g. Podium" required style="max-width:260px"><button class="btn ghost sm">+ Add item</button></form></div>`;
  $('#furn-add').onsubmit = async e => { e.preventDefault(); const v = new FormData(e.target).get('item').trim(); if (!v) return; await act(() => api('settings_save', { furniture_items: [...B.furniture_items, v] }), 'Added'); await reboot(); refresh(); };
  const sub = (id, a, msg) => { $(id).onsubmit = async e => { e.preventDefault(); await act(() => api(a, Object.fromEntries(new FormData(e.target))), msg); await reboot(); refresh(); }; };
  const exf = $('#ex-form'), X = k => exf.querySelector(`[name="${k}"]`), exReset = () => { exf.reset(); X('id').value = ''; $('#ex-btn').textContent = '+ Add expo'; $('#ex-cancel').hidden = true; };
  exf.onsubmit = async e => { e.preventDefault(); const edit = !!X('id').value; const ok = await act(() => api('expo_save', Object.fromEntries(new FormData(exf))), edit ? 'Expo updated' : 'Expo added').catch(() => null); if (ok) { await reboot(); refresh(); } };
  $('#ex-cancel').onclick = exReset;
  if ($('#ex-mg')) { $('#ex-mg-x').onclick = () => { C.exMerge = null; refresh(); };
    $('#ex-mg').onsubmit = async e => { e.preventDefault(); const into = new FormData(e.target).get('into'); const k = B.expos.find(x => +x.id === +into), m = B.expos.find(x => +x.id === +C.exMerge);
      if (!confirm(`Merge “${m.name}” into “${k.name}”? Orders and expo data entries move to “${k.name}”.`)) return;
      const ok = await act(() => api('expo_merge', { id: C.exMerge, into }), 'Merged').catch(() => null); if (ok) { C.exMerge = null; await reboot(); refresh(); } }; }
  $('#ex-q').oninput = e => { const q = e.target.value.trim().toLowerCase(); document.querySelectorAll('[data-exrow]').forEach(r => r.hidden = q && !r.dataset.exrow.includes(q)); };
  $('#ex-tab').onclick = async e => {
    const ed = e.target.closest('[data-exedit]'), dl = e.target.closest('[data-exdel]'), mg = e.target.closest('[data-exmerge]');
    if (mg) { C.exMerge = mg.dataset.exmerge; await refresh(); $('#ex-mg').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    if (ed) { const x = B.expos.find(v => +v.id === +ed.dataset.exedit); if (!x) return; ['id', 'name', 'edate', 'end_date', 'city', 'venue'].forEach(k => X(k).value = x[k] || ''); $('#ex-btn').textContent = 'Save changes'; $('#ex-cancel').hidden = false; exf.scrollIntoView({ behavior: 'smooth', block: 'center' }); X('name').focus(); }
    if (dl) { const x = B.expos.find(v => +v.id === +dl.dataset.exdel); if (!x || !confirm(`Remove "${x.name}" from the expo list? Orders already saved keep their expo name.`)) return; const ok = await act(() => api('expo_del', { id: x.id }), 'Removed').catch(() => null); if (ok) { await reboot(); refresh(); } }
  };
  $('#smtp-pre').onchange = e => { const [h, p, x, im] = e.target.value.split('|'); if (!h) return; const f = $('#smtpset'), q = k => f.querySelector(`[name=${k}]`); q('host').value = h; q('port').value = p; q('secure').value = x; q('imap_host').value = im; q('imap_port').value = 993; };
  $('#smtpset').onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('settings_save', { smtp: Object.fromEntries(new FormData(e.target)) }), 'Email settings saved').catch(() => null); if (ok) { await reboot(); refresh(); } };
  $('#profset').onsubmit = async e => { e.preventDefault(); const ok = await act(() => api('settings_save', { profile_msgs: Object.fromEntries(new FormData(e.target)) }), 'Messages saved').catch(() => null); if (ok) { await reboot(); refresh(); } };
  $('#prof-reset').onclick = async () => { if (!confirm('Go back to the standard WhatsApp and email messages?')) return; await act(() => api('settings_save', { profile_msgs: { wa: '', subj: '', body: '' } }), 'Standard messages restored'); await reboot(); refresh(); };
  $('#prof-up').onchange = async e => { const f = e.target.files[0]; if (!f) return; toast('Uploading the profile…'); const ok = await act(() => upload('profile', 0, f), 'Company profile uploaded').catch(() => null); if (ok) { await reboot(); refresh(); } };
  sub('#hol-add', 'holiday_add', 'Holiday added'); sub('#rs-add', 'reason_add', 'Reason added'); sub('#vd-add', 'vendor_add', 'Vendor added');
  $('#trackf-save').onclick = async () => { await act(() => api('settings_save', { track_from: $('#trackf').value }), 'Saved'); };
  $('#aiset').onsubmit = async e => { e.preventDefault(); await act(() => api('cards_ai_save', Object.fromEntries(new FormData(e.target))), 'Saved'); refresh(); };
  if ($('#ai-test')) $('#ai-test').onclick = async () => { toast('Testing…'); await act(() => api('cards_ai_test'), 'Connected — card reading is working').catch(() => null); };
  if ($('#ai-remove')) $('#ai-remove').onclick = async () => { if (!confirm('Remove the key? Card photos will then need typing in.')) return; await act(() => api('cards_ai_save', { remove: 1 }), 'Key removed'); refresh(); };
  $('#qdefs').onsubmit = async e => { e.preventDefault(); await act(() => api('settings_save', { quote_defaults: Object.fromEntries(new FormData(e.target)) }), 'Quote template saved'); };
  $('#fq-save').onclick = async () => { await act(() => api('settings_save', { file_quality: $('#fq').value }), 'Saved — applies to new uploads'); await reboot(); };
  const run = $('#shr-run'); if (run) run.onclick = async () => {
    run.disabled = true; let saved = 0, left = st.pending;
    try { while (left > 0) { const r = await api('storage_shrink'); saved += r.saved; left = r.pending; $('#shr-prog').textContent = `Working… ${st.pending - left} of ${st.pending} done · ${mb(saved)} saved so far`; if (!r.done) break; } toast(`Done — ${mb(saved)} saved`); }
    catch (e) { toast(e.message, true); }
    await refresh(); $('#storage').scrollIntoView();
  };
};

// ---------- ACCOUNT ----------
routes.account = async () => {
  view().innerHTML = `<div class="head"><div><h1>Account</h1><p>${esc(B.me.name)} · ${esc(B.me.email)} · ${esc(B.me.department)}</p></div></div>
  <form class="panel" id="pw" style="max-width:520px"><h2>Change password</h2><div class="grid"><label class="f">Current password<input type="password" name="old" required autocomplete="current-password"></label><label class="f">New password (min 8)<input type="password" name="new" required minlength="8" autocomplete="new-password"></label></div><div style="margin-top:12px"><button class="btn">Update password</button></div></form>`;
  $('#pw').onsubmit = async e => { e.preventDefault(); await act(() => api('password', Object.fromEntries(new FormData(e.target))), 'Password updated'); e.target.reset(); };
  if (B.records && B.profile?.mail_server) {
    const box = document.createElement('form'); box.className = 'panel'; box.id = 'mailme'; box.style.maxWidth = '520px';
    box.innerHTML = `<h2>Email sending</h2><p class="sub" style="margin-top:0">Company profiles you send from the CRM go out from <b>${esc(B.me.email)}</b> and are saved in your Sent folder. ${B.profile.mail_ready ? '<span class="pill p-ok">connected</span>' : '<span class="pill p-pending">password not saved yet</span>'}</p>
     <div class="grid"><label class="f">${B.profile.mail_ready ? 'New email password (only if you changed it)' : 'Your email password'}<input type="password" name="pass" required autocomplete="current-password"></label></div>
     <div class="row" style="margin-top:10px"><button class="btn sm">Save & send me a test</button>${B.profile.mail_ready ? '<button type="button" class="btn link" id="mailme-rm">Remove</button>' : ''}</div>
     <p class="sub">This is your email password (Outlook / webmail), not the CRM password. It is stored encrypted and used only to send emails you choose to send.</p>`;
    view().appendChild(box);
    box.onsubmit = async e => { e.preventDefault(); toast('Checking your mailbox…'); const ok = await act(() => api('mail_me_save', { pass: new FormData(box).get('pass'), check: 1 }), 'Connected — a test email is in your inbox ✅').catch(() => null); if (ok) { await reboot(); refresh(); } };
    if ($('#mailme-rm')) $('#mailme-rm').onclick = async () => { await act(() => api('mail_me_save', { remove: 1 }), 'Removed'); await reboot(); refresh(); };
  }
};

// ---------- EVENTS ----------
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-cgedit],[data-cgx],[data-cgdel],[data-cedit],[data-cdel],[data-cnew],[data-cclose],[data-reft],[data-refadd],[data-refclose],[data-refreopen],[data-dokundo],[data-caedit],[data-cadel],[data-repedit],[data-repdel],[data-repadd],[data-reprm],[data-clt],[data-invt],[data-invreqtax],[data-invconv],[data-ildel],[data-post],[data-postskip],[data-coaedit],[data-cledit],[data-cldel],[data-adec],[data-acancel],[data-asent],[data-slt],[data-go],[data-ledit-open],[data-lcancel],[data-ldel],[data-delfurn],[data-editchild],[data-canceledit],[data-delchild],[data-delfile],[data-delcontact],[data-rmitem],[data-edituser],[data-fmdel],[data-fmup],[data-delhol],[data-delreason],[data-delvendor],button[id]');
  if (!t) return;
  const ds = t.dataset;
  try {
    if (ds.go && ds.acc && !e.target.closest('a,button,input,select,label')) { C.bf = Object.assign(C.bf || {}, { account_id: ds.acc }); C.br = 'ledger'; }
    if (ds.go) { if (e.target.closest('a,button,input,select,label')) return; location.hash = '#' + ds.go; return; }
    if (ds.coaedit) { e.stopPropagation(); C.coaEdit = +ds.coaedit; await refresh(); window.scrollTo(0, 0); return; }
    if (ds.cedit) { C.cedit = +ds.cedit; C.cnew = null; await refresh(); const fm = document.querySelector(`[data-cform="${ds.cedit}"]`); if (fm) fm.scrollIntoView({ block: 'center' }); return; }
    if (ds.cdel) { if (!confirm('Delete this contact?')) return; await act(() => api('card_del', { id: ds.cdel }), 'Contact deleted'); return refresh(); }
    if (ds.cnew !== undefined) { C.cnew = ds.cnew; C.cedit = null; await refresh(); $('#cadd').scrollIntoView({ block: 'start' }); return; }
    if (ds.cclose) { C.cedit = null; C.cnew = null; return refresh(); }
    if (ds.reft !== undefined) { e.preventDefault(); C.reff = { status: ds.reft }; return refresh(); }
    if (ds.refadd) { const r = C.refs.find(x => +x.id === +ds.refadd);
      newClient = { company: r.company, email: '', phone: r.phone, person: r.name, designation: '', city: '', location: '', gst_no: '', notes: `Referral lead from ${r.by_name}${r.area ? ' · Area: ' + r.area : ''}${r.note ? ' — ' + r.note : ''}`, owner_id: '', contacts: [], cards: [], briefs: [], gstcert: [],
        expo: { expo: '', location: '', start_date: '', area_sqm: '', space_type: '', sides_open: '', stall_no: '' }, ref_id: r.id };
      location.hash = '#newclient'; return; }
    if (ds.refclose) { const fm = document.querySelector(`[data-refclosef="${ds.refclose}"]`); fm.hidden = !fm.hidden; if (!fm.hidden) fm.querySelector('input').focus(); return; }
    if (ds.refreopen) { await act(() => api('ref_reopen', { id: ds.refreopen }), 'Reopened'); return refresh(); }
    if (ds.dokundo) { if (!confirm('Undo the customer approval of the design?')) return; await act(() => api('design_client_ok', { project_id: C.project.id, undo: 1 }), 'Undone'); return refresh(); }
    if (ds.caedit !== undefined) { C.caEdit = +ds.caedit; return refresh(); }
    if (ds.cadel) { if (!confirm(ds.st === 'approved' ? 'Delete this expense? It will also be removed from the books (reversed) and from the order.' : 'Delete this expense claim?')) return; await act(() => api('claim_admin_del', { id: ds.cadel }), 'Expense deleted'); await reboot(); return refresh(); }
    if (ds.repedit !== undefined) { C.repEdit = ds.repedit === '0' ? null : JSON.parse(JSON.stringify(C.repById[ds.repedit])); await refresh(); if (C.repEdit) window.scrollTo(0, 0); return; }
    if (ds.repdel) { if (!confirm('Delete this daily report? The employee will have to submit it again.')) return; await act(() => api('report_delete', { id: ds.repdel }), 'Report deleted'); C.repEdit = null; return refresh(); }
    if (ds.repadd !== undefined) { repCapture(); C.repEdit.items.push({}); return refresh(); }
    if (ds.reprm !== undefined) { repCapture(); C.repEdit.items.splice(+ds.reprm, 1); return refresh(); }
    if (ds.clt) { e.preventDefault(); C.clf = { ...(C.clf || {}), status: ds.clt }; return refresh(); }
    if (ds.invt) { e.preventDefault(); C.invf = { ...(C.invf || {}), group: ds.invt }; return refresh(); }
    if (ds.invreqtax) { const note = prompt('Anything accounts should know for the tax invoice?', 'Tax invoice as per approved proforma'); if (note === null) return; const r = await act(() => api('inv_request', { from_id: ds.invreqtax, note: note || 'Tax invoice as per approved proforma' }), 'Request sent to accounts'); location.hash = '#invd-' + r.id; return; }
    if (ds.invconv) { const r = await act(() => api('inv_convert', { id: ds.invconv }), 'Tax invoice draft created — send it to admin when ready'); location.hash = '#inv-' + r.id; return; }
    if (ds.ildel !== undefined) { invCapture(); C.inv.lines.splice(+ds.ildel, 1); return drawInv(); }
    if (ds.post || ds.postskip) { const key = ds.post || ds.postskip, [rt, rid] = key.split(':');
      const pm = document.querySelector(`[data-pm="${key}"]`), pa = document.querySelector(`[data-pa="${key}"]`);
      await act(() => api('acc_post_crm', { ref_type: rt, ref_id: rid, money_id: pm?.value, account_id: pa?.value, skip: ds.postskip ? 1 : 0 }), ds.post ? 'Posted to books' : 'Skipped'); return refresh(); }
    if (ds.cledit) { C.cledit = +ds.cledit; await refresh(); window.scrollTo(0, 0); return; }
    if (ds.cldel) { if (!confirm('Delete this expense claim?')) return; await act(() => api('claim_del', { id: ds.cldel }), 'Deleted'); return refresh(); }
    if (ds.slt) { e.preventDefault(); C.slog = { ...(C.slog || {}), status: ds.slt }; return refresh(); }
    if (ds.adec) { const [dec, id] = ds.adec.split(':'); const note = (document.querySelector(`[data-anote="${id}"]`) || {}).value || '';
      if (dec === 'rejected' && !note.trim()) { toast('Write what needs to change in the note box, then click Reject', true); const n = document.querySelector(`[data-anote="${id}"]`); if (n) n.focus(); return; }
      await act(() => api('appr_decide', { id, decision: dec, note }), dec === 'approved' ? 'Approved' : 'Rejected — sales will see your note'); await reboot(); return refresh(); }
    if (ds.acancel) { if (!confirm('Withdraw this approval request?')) return; await act(() => api('appr_cancel', { id: ds.acancel }), 'Withdrawn'); return refresh(); }
    if (ds.asent) { const on = (document.querySelector(`[data-sentdate="${ds.asent}"]`) || {}).value; await act(() => api('appr_sent', { id: ds.asent, sent_on: on }), 'Marked as sent to customer'); return refresh(); }
    if (ds.leditOpen) { C.leditId = +ds.leditOpen; await refresh(); const i = document.querySelector('form[data-ledit] [name=company]'); if (i) i.focus(); return; }
    if (ds.lcancel) { C.leditId = null; return refresh(); }
    if (ds.ldel) { if (!confirm('Delete this entry?')) return; await act(() => api('lead_del', { id: ds.ldel }), 'Deleted'); return refresh(); }
    if (ds.delfurn !== undefined) { const l = B.furniture_items.filter((_, i) => i !== +ds.delfurn); await act(() => api('settings_save', { furniture_items: l }), 'Removed'); await reboot(); return refresh(); }
    if (ds.editchild) { C.editing = ds.editchild; await refresh(); const f = document.querySelector(`form[data-edit="${ds.editchild}"] input, form[data-edit="${ds.editchild}"] select`); if (f) f.focus(); return; }
    if (ds.canceledit) { C.editing = null; return refresh(); }
    if (ds.delchild) { const [kind, id] = ds.delchild.split(':'); if (!confirm('Delete this entry?')) return; await act(() => api('child_del', { kind, id }), 'Deleted'); return refresh(); }
    if (ds.delfile) { if (!confirm('Remove this file?')) return; await act(() => api('file_del', { id: ds.delfile }), 'File removed'); return refresh(); }
    if (ds.cgedit !== undefined) { const g = (C.client.gsts || []).find(x => +x.id === +ds.cgedit) || {}; $('#cg-box').innerHTML = gstForm(g); $('#cg-form [name=legal_name]').focus(); return; }
    if (ds.cgx) return refresh();
    if (ds.cgdel) { if (!confirm('Remove this billing name / GST number? Invoices already made with it stay as they are.')) return; await act(() => api('client_gst_del', { id: ds.cgdel }), 'Removed'); return refresh(); }
    if (ds.delcontact) { if (!confirm('Remove this person?')) return; await act(() => api('contact_del', { id: ds.delcontact })); return refresh(); }
    if (ds.rmitem !== undefined) { draft.items.splice(+ds.rmitem, 1); draft.files.splice(+ds.rmitem, 1); return refresh(); }
    if (ds.edituser) { C.editUser = +ds.edituser; await refresh(); $('#uform').scrollIntoView({ behavior: 'smooth' }); return; }
    if (ds.fmdel) { C.tpls[C.fmDept].splice(+ds.fmdel, 1); return refresh(); }
    if (ds.fmup) { const F = C.tpls[C.fmDept], i = +ds.fmup; [F[i - 1], F[i]] = [F[i], F[i - 1]]; return refresh(); }
    if (ds.delhol) { await act(() => api('holiday_del', { id: ds.delhol })); return refresh(); }
    if (ds.delreason) { if (!confirm('Remove this reason from the list?')) return; await act(() => api('reason_del', { id: ds.delreason })); await reboot(); return refresh(); }
    if (ds.delvendor) { if (!confirm('Remove this vendor from the list? Past records stay.')) return; await act(() => api('vendor_del', { id: ds.delvendor })); await reboot(); return refresh(); }
    switch (t.id) {
      case 'nc-addc': newClient.contacts.push({ name: '', designation: '', phone: '', email: '' }); return refresh();
      case 'nc-save': {
        const n = newClient; if (!n.company.trim()) return toast('Enter the company name', true);
        if (handsOver() && !n.owner_id) return toast('Pick the sales person to hand this client to', true);
        if (Object.values(n.expo).some(v => String(v).trim()) && !n.expo.expo.trim()) return toast('Enter the expo name', true);
        t.disabled = true;
        const r = await act(() => api('client_save', { ...n, cards: undefined, briefs: undefined, gstcert: undefined })).catch(() => null);
        if (!r) { t.disabled = false; return; }
        if (n.cards.length) await act(() => uploadAll('card', r.id, n.cards)).catch(() => {});
        if (n.briefs.length) await act(() => uploadAll('brief', r.id, n.briefs)).catch(() => {});
        if (n.gstcert.length) await act(() => uploadAll('gstcert', r.id, n.gstcert)).catch(() => {});
        if (handsOver()) { const to = (B.handover || []).find(u => +u.id === +n.owner_id); newClient = null; toast(`Client added and handed to ${to ? to.name : 'sales'}`); window.scrollTo(0, 0); return refresh(); }
        newClient = null; toast(n.expo.expo.trim() ? 'Client and expo order saved' : 'Client saved'); if (n.ref_id) await reboot(); location.hash = '#client-' + r.id; return;
      }
      case 'dnq-open': $('#dnq-form').innerHTML = `<form class="panel" id="dnqf"><h3>Mark as “Do not quote”</h3><div class="grid"><label class="f">Reason<select name="reason" required>${B.reasons.map(r => `<option>${esc(r.label)}</option>`).join('')}</select></label><label class="f">What happened?<input name="note"></label></div><div class="row" style="margin-top:8px"><button class="btn danger">Confirm flag</button></div></form>`;
        $('#dnqf').onsubmit = async ev => { ev.preventDefault(); await act(() => api('dnq', { id: C.client.id, on: 1, ...Object.fromEntries(new FormData(ev.target)) }), 'Flagged: do not quote'); refresh(); }; return;
      case 'merge-open': { const all = (await api('clients', {})).clients.filter(x => +x.id !== +C.client.id);
        $('#merge-form').innerHTML = `<form class="panel" id="mgf"><h3>Merge a duplicate into ${esc(C.client.company)}</h3><p class="sub">Pick the duplicate entry. Its orders, payments, contacts, files, invoices and ledger move here, blank details here are filled from it, and then the duplicate is removed.</p>
          <label class="f">Duplicate entry<input name="dup" list="mg-list" placeholder="Type the company name" required autocomplete="off"><datalist id="mg-list">${all.map(x => `<option value="${esc(x.company)} · ${esc(x.city || '')} · #${x.id}">`).join('')}</datalist></label>
          <div class="row" style="margin-top:8px"><button class="btn">Next</button><button type="button" class="btn link" id="mg-x">Cancel</button></div><div id="mg-ok"></div></form>`;
        $('#mg-x').onclick = () => $('#merge-form').innerHTML = '';
        $('#mgf').onsubmit = ev => { ev.preventDefault(); const m = /#(\d+)\s*$/.exec(ev.target.dup.value); const dup = m && all.find(x => +x.id === +m[1]); if (!dup) return toast('Pick the company from the list', true);
          $('#mg-ok').innerHTML = `<div class="warnbox" style="margin-top:10px"><b>${esc(dup.company)}</b>${dup.city ? ' (' + esc(dup.city) + ')' : ''} will be merged into <b>${esc(C.client.company)}</b> and removed. This cannot be undone.${dup.gst_no && C.client.gst_no && dup.gst_no.replace(/\s/g, '').toUpperCase() === C.client.gst_no.replace(/\s/g, '').toUpperCase() ? '<div class="sub" style="margin-top:6px">Both have the same GSTIN — that is fine, merging goes ahead.</div>' : ''}
            <label class="row" style="margin-top:8px;gap:6px;align-items:center"><input type="checkbox" id="mg-bill" ${dup.gst_no && dup.gst_no.replace(/\s/g, '').toUpperCase() !== String(C.client.gst_no || '').replace(/\s/g, '').toUpperCase() ? 'checked' : ''}> Keep “${esc(dup.company)}”${dup.gst_no ? ' (GSTIN ' + esc(dup.gst_no) + ')' : ''} as another billing name of this client</label>
            <div class="row" style="margin-top:8px"><button type="button" class="btn danger" id="mg-go">Yes, merge</button></div></div>`;
          $('#mg-go').onclick = async () => { await act(() => api('client_merge', { keep: C.client.id, dup: dup.id, billing: $('#mg-bill').checked ? 1 : 0 }), 'Merged'); refresh(); }; }; return; }
      case 'client-del': if (!confirm(`Delete ${C.client.company} with all its orders, payments and files? This cannot be undone.`)) return; await act(() => api('client_del', { id: C.client.id }), 'Client deleted'); location.hash = '#clients'; return;
      case 'dnq-off': if (!confirm('Remove the do-not-quote flag?')) return; await act(() => api('dnq', { id: C.client.id, on: 0 }), 'Flag removed'); return refresh();
      case 'np-open': { const f = $('#np-form'); f.hidden = false; f.querySelector('[name=expo]').focus();
        f.querySelectorAll('[name=kind]').forEach(rb => rb.onchange = () => { const int = f.querySelector('[name=kind]:checked').value === 'interior';
          $('#np-int').hidden = !int; $('#np-expo').hidden = int; f.querySelector('[name=expo]').required = !int; f.querySelector('h3').textContent = int ? 'New commercial interior order' : 'New expo order';
          (int ? f.querySelector('[name=i_expo]') : f.querySelector('[name=expo]')).focus(); });
        return; }
      case 'np-cancel': $('#np-form').hidden = true; return;
      case 'ce-open': C.editClient = C.client.id; return refresh();
      case 'ce-cancel': C.editClient = null; return refresh();
      case 'ri-add': draft.items.push({}); draft.files.push([]); return refresh();
      case 'ri-submit': {
        const k0 = C.tpl[0]; const bad = draft.items.findIndex(x => !String(x[k0.k] || '').trim());
        if (bad >= 0) return toast(`Entry ${bad + 1}: please fill ${k0.l}`, true);
        $('#ri-confirm').innerHTML = `<div class="alert warn" style="margin-top:10px"><b>Submit ${draft.items.length} entr${draft.items.length > 1 ? 'ies' : 'y'}?</b><span class="m">After this you cannot edit today's report.</span><div class="row"><button class="btn" id="ri-final">Yes, submit</button><button class="btn ghost" id="ri-cancel">Go back</button></div></div>`; return;
      }
      case 'ri-cancel': $('#ri-confirm').innerHTML = ''; return;
      case 'jl-add': { const tb = $('#jl'); const tr = tb.rows[1].cloneNode(true); tr.querySelectorAll('input').forEach(i => i.value = ''); tr.querySelector('select').selectedIndex = 0; tb.tBodies[0].appendChild(tr); return; }
      case 'inv-target-go': {   // work out the discount that gives the grand total asked for
        const T = +($('#inv-target').value || 0), I = C.invT || {}; if (!T) return toast('Enter the grand total you want', true);
        const d = Math.round((I.tx0 > 0 ? I.tx0 - (T - I.non0) / (1 + I.rate / 100) : I.non0 - T) * 100) / 100;
        if (d < 0) return toast('That is more than the current total — raise a rate instead', true);
        if (d >= (I.tx0 > 0 ? I.tx0 : I.non0)) return toast('That total is too low', true);
        $('#invform [name=discount]').value = d || ''; $('#invform [name=round_mode]').value = 'auto'; invCalc(); return toast(`Discount set to ${inr2(d)}`);
      }
      case 'inv-addline': invCapture(); C.inv.lines.push({ desc: '', sac: C.am.company.sac || '998596', qty: 1, rate: '', tax: 1 }); return drawInv();
      case 'inv-fill': { invCapture(); const pid = C.inv.project_id; if (!pid) return toast('Pick the order first', true);
        const r = await act(() => api('inv_prefill', { project_id: pid })); Object.assign(C.inv, { client_id: r.client_id, gst_rate: r.gst_rate, lines: r.lines, discount: +r.discount || 0 }); return drawInv(); }
      case 'jv-rev-open': $('#jv-rev').hidden = false; $('#jv-edit') && ($('#jv-edit').hidden = true); return;
      case 'jv-edit-open': $('#jv-edit').hidden = false; $('#jv-rev').hidden = true; return;
      case 'coa-cancel': C.coaEdit = null; return refresh();
      case 'cl-cancel': C.cledit = null; return refresh();
      case 'lx-edit-open': $('#lx-edit').hidden = false; return;
      case 'lx-edit-cancel': $('#lx-edit').hidden = true; return;
      case 'lx-paste-go': {
        const lines = $('#lx-paste').value.split(/\r?\n/).map(l => l.split('\t').map(c => c.trim())).filter(r => r.some(Boolean));
        if (lines.length && /company/i.test(lines[0][0] || '')) lines.shift();
        if (!lines.length) return toast('Paste rows from Excel first', true);
        t.disabled = true;
        const r = await act(() => api('lead_bulk', { expo_id: C.lexpo.expo.id, rows: lines })).catch(() => null); t.disabled = false;
        if (r) { toast(`${r.added} added${r.skipped.length ? ` · ${r.skipped.length} already in list, skipped` : ''}`); refresh(); }
        return;
      }
      case 'ops-furn-add': { const v = ($('#ops-furn-new').value || '').trim(); if (!v) return; if (!C.ops.furniture.some(f => f.item.toLowerCase() === v.toLowerCase())) C.ops.furniture.push({ item: v, qty: 1 }); return drawOps(); }
      case 'ri-final': {
        t.disabled = true;
        const r = await act(() => api('report_submit', { items: draft.items })).catch(() => null);
        if (!r) { t.disabled = false; return; }
        for (let i = 0; i < r.item_ids.length; i++) if (draft.files[i] && draft.files[i].length) await act(() => uploadAll('ritem', r.item_ids[i], draft.files[i])).catch(() => {});
        draft = null; toast('Report submitted and locked'); return refresh();
      }
    }
  } catch (err) { /* toast already shown */ }
});

document.addEventListener('input', e => {
  const t = e.target, ds = t.dataset;
  if (ds.nc && newClient) { newClient[ds.nc] = t.value; if (['company', 'email', 'phone'].includes(ds.nc)) dupCheck(); }
  if (ds.ncc !== undefined) newClient.contacts[+ds.ncc][ds.k] = t.value;
  if (ds.nce && newClient) newClient.expo[ds.nce] = t.value;
  if (t.matches && t.matches(EXPO_INPUTS) && !t.matches('[data-pf]')) expoPicked(t);
  if (ds.ri !== undefined && ds.ri !== 'pv' && draft) draft.items[+ds.ri][ds.k] = t.value;
  if (ds.op && C.ops && ds.op !== 'vinyl_total') setPath(C.ops, ds.op, t.value);
  if (ds.sal !== undefined) { const f = t.form, v = k => +f.querySelector(`[name=${k}]`).value || 0; $('#sal-net').value = inr2(v('gross') - v('deductions') - v('tds')); }
  if (t.closest && t.closest('#invform')) { if (t.name === 'gst_mode') t.dataset.touched = '1'; invCalc(); }
  if (ds.clc !== undefined) clCalc();
  if (ds.jl) { let dr = 0, cr = 0; document.querySelectorAll('#jl [data-jl=dr]').forEach(i => dr += +i.value || 0); document.querySelectorAll('#jl [data-jl=cr]').forEach(i => cr += +i.value || 0); $('#jl-tot').textContent = `Debit ${inr2(dr)} · Credit ${inr2(cr)}${Math.abs(dr - cr) > 0.009 ? ' · not equal yet' : ' · balanced'}`; }
  if (ds.furnq !== undefined && C.ops) { const f = C.ops.furniture.find(x => x.item === ds.furnq); if (f) f.qty = t.value; }
  if (['agreed', 'gst_rate', 'gst_on', 'disc_val', 'disc_type', 'round_to'].includes(ds.pf) && C.project && $('#calc-total')) {
    const over = {}; ['agreed', 'gst_rate', 'gst_on', 'disc_val', 'disc_type', 'round_to'].forEach(k => { const el = document.querySelector(`[data-pf="${k}"]`); if (el) over[k] = el.value; });
    const c = calcBill(C.project, over); $('#calc-gst').value = inr2(c.gst); $('#calc-total').value = inr2(c.total);
    $('#calc-disc').textContent = c.disc ? '= ' + inr2(c.disc) + ' off · price after discount ' + inr2(c.base) : ''; $('#calc-ro').textContent = c.ro ? 'Round off ' + (c.ro > 0 ? '+ ' : '− ') + inr2(Math.abs(c.ro)) : '';
  }
});

document.addEventListener('change', async e => {
  const t = e.target, ds = t.dataset;
  try {
    if (ds.pf && C.project) {
      if (t.type === 'number' && t.value !== '' && isNaN(+t.value)) return;
      const fields = { [ds.pf]: t.value }, ex = ds.pf === 'expo' && expoFind(t.value), P = C.project;
      if (ex) { if (!P.location && expoPlace(ex)) fields.location = expoPlace(ex); if (!P.start_date && ex.edate) fields.start_date = ex.edate; if (!P.end_date && ex.end_date) fields.end_date = ex.end_date; }
      await act(() => api('project_save', { id: C.project.id, fields }), Object.keys(fields).length > 1 ? 'Saved — dates & place filled from the expo list' : 'Saved');
      if (ds.pf === 'expo' || ds.pf === 'location' || ds.pf.endsWith('_date')) reboot().catch(() => {});
      return refresh();
    }
    if (ds.vqsel) { await act(() => api('vq_select', { id: ds.vqsel }), 'Vendor chosen'); return refresh(); }
    if (ds.upload && t.files.length) { const files = [...t.files]; toast('Uploading…'); const note = await act(() => uploadAll(ds.upload, ds.eid, files)); toast(`${files.length} file(s) uploaded${note || ''}`); return refresh(); }
    if (t.id === 'nc-cards') { newClient.cards.push(...t.files); return refresh(); }
    if (t.id === 'nc-brief') { newClient.briefs.push(...t.files); return refresh(); }
    if (t.id === 'nc-gst') { newClient.gstcert = [...t.files]; return refresh(); }
    if (ds.rfile !== undefined) { draft.files[+ds.rfile].push(...t.files); return refresh(); }
    if (ds.woff !== undefined) { const i = +ds.woff; const w = t.checked ? [...B.weekly_off, i] : B.weekly_off.filter(x => x !== i); await act(() => api('settings_save', { weekly_off: w }), 'Weekly off saved'); await reboot(); return; }
    if (t.id === 'fm-dept') { C.fmDept = t.value; return refresh(); }
    if (t.id === 'rcp-proj') { const c = t.selectedOptions[0]?.dataset.client; if (c) $('#rcp-client').value = c; return; }
    if (t.id === 'inv-proj') { const c = t.selectedOptions[0]?.dataset.client; if (c) { $('#inv-client').value = c; $('#inv-bill').innerHTML = billOpts(C.am, c, 0); invBillState(); } return; }
    if (t.id === 'inv-client') { $('#inv-bill').innerHTML = billOpts(C.am, t.value, 0); invBillState(); return; }
    if (t.id === 'inv-bill') { invBillState(); return; }
    if (ds.deptmod !== undefined) { await act(() => api('settings_save', { dept_modules: { [ds.deptmod]: t.value } }), `${ds.deptmod}: ${MOD_LABEL[t.value]}`); await reboot(); return refresh(); }
    if (ds.dsrc && C.project) { const ok = await act(() => api('design_source', { project_id: C.project.id, source: ds.dsrc }), ds.dsrc === 'client' ? 'Marked: customer gives their own design' : 'Marked: Zest designs it').catch(() => null); return refresh(); }
    if (ds.jassign) { const [kind, pid] = ds.jassign.split(':'); await act(() => api(kind === 'designer' ? 'assign_designer' : 'assign_ops', { project_id: pid, user_id: t.value }), +t.value ? 'Assigned' : 'Unassigned'); return refresh(); }
    if (ds.assign && C.project) { await act(() => api(ds.assign === 'designer' ? 'assign_designer' : 'assign_ops', { project_id: C.project.id, user_id: t.value }), +t.value ? 'Assigned' : 'Unassigned'); return refresh(); }
    if (t.id === 'lxu') { C.lxu = t.value; return refresh(); }
    if (ds.furn !== undefined && C.ops) { const it = ds.furn; C.ops.furniture = t.checked ? [...C.ops.furniture.filter(f => f.item !== it), { item: it, qty: 1 }] : C.ops.furniture.filter(f => f.item !== it); return drawOps(); }
    if (ds.op === 'vinyl_total' && C.ops) { const nn = Math.max(0, Math.min(50, parseInt(t.value) || 0)); C.ops.vinyl_total = nn; const v = C.ops.vinyl.slice(0, nn); while (v.length < nn) v.push({ w: '', wu: 'ft', h: '', hu: 'ft' }); C.ops.vinyl = v; return drawOps(); }
    if (t.tagName === 'SELECT' && t.name === 'vendor_id') {
      // "+ Add new vendor…" shows a name box right under the dropdown
      const form = t.closest('form'), box = form.querySelector('.nv');
      if (t.value === '__new' && !box) {
        t.closest('.grid').insertAdjacentHTML('afterend', `<div class="nv" style="margin-top:10px"><div class="sub" style="margin-bottom:6px"><b>New vendor details</b></div><div class="grid g3">
          <label class="f">Vendor name *<input name="new_vendor" required placeholder="e.g. Metro Exhibits"></label>
          <label class="f">Phone *<input name="new_vendor_phone" type="tel" required></label>
          <label class="f">City *<input name="new_vendor_city" required></label>
          <label class="f">Email<input name="new_vendor_email" type="email"></label></div></div>`);
        form.querySelector('[name=new_vendor]').focus();
      }
      if (t.value !== '__new' && box) box.remove();
      return;
    }
  } catch (err) { /* shown */ }
});

document.addEventListener('submit', async e => {
  const f = e.target;
  if (f.id === 'accentry') {
    e.preventDefault(); const fdta = new FormData(f); const files = fdta.getAll('file').filter(x => x && x.size); fdta.delete('file');
    const data = { kind: f.dataset.kind, ...Object.fromEntries(fdta) };
    if (data.kind === 'expense' && !data.paid_from && !data.vendor_id) return toast('Pick where it was paid from, or the vendor it is owed to', true);
    if (data.kind === 'journal') data.lines = [...f.querySelectorAll('#jl tr')].slice(1).map(tr => ({ account_id: tr.querySelector('[data-jl=account_id]').value, dr: tr.querySelector('[data-jl=dr]').value, cr: tr.querySelector('[data-jl=cr]').value, memo: tr.querySelector('[data-jl=memo]').value }));
    const btn = f.querySelector('button:not([type=button])'); btn.disabled = true;
    try { const r = await act(() => api('acc_entry', data)); if (files.length) await act(() => uploadAll('voucher', r.id, files)); toast('Posted ' + r.vno); location.hash = '#jv-' + r.id; } catch { btn.disabled = false; }
    return;
  }
  if (f.id === 'jv-edit') {
    e.preventDefault(); const o = Object.fromEntries(new FormData(f));
    o.lines = [...f.querySelectorAll('#jl tr')].slice(1).map(tr => ({ account_id: tr.querySelector('[data-jl=account_id]').value, dr: tr.querySelector('[data-jl=dr]').value, cr: tr.querySelector('[data-jl=cr]').value, memo: tr.querySelector('[data-jl=memo]').value }));
    const r = await act(() => api('acc_edit', { id: C.jv.id, ...o }), 'Entry corrected').catch(() => null); if (r) location.hash = '#jv-' + r.id; return;
  }
  if (f.id === 'jv-rev') { e.preventDefault(); const r = await act(() => api('acc_reverse', { id: C.jv.id, ...Object.fromEntries(new FormData(f)) }), 'Reversed').catch(() => null); if (r) location.hash = '#jv-' + r.id; return; }
  if (f.id === 'invform') {
    e.preventDefault(); invCapture(); const how = e.submitter?.dataset.invsave || 'draft';
    const r = await act(() => api('inv_save', { ...C.inv, submit: how === 'submit' ? 1 : 0, message: f.querySelector('[name=message]').value }), how === 'submit' ? 'Sent to admin for approval' : 'Draft saved').catch(() => null); if (!r) return;
    await reboot(); location.hash = '#invd-' + r.id; return;
  }
  if (f.id === 'invreqf') {
    e.preventDefault(); const o = Object.fromEntries(new FormData(f));
    if (!o.project_id && !o.client_id) return toast('Pick the order or the client', true);
    const r = await act(() => api('inv_request', o), 'Request sent to accounts').catch(() => null); if (r) { C.invreq = null; location.hash = '#invd-' + r.id; } return;
  }
  if (f.dataset.invdec) {
    e.preventDefault(); const action = e.submitter?.dataset.iact; const reason = f.querySelector('[name=reason]').value;
    if (action !== 'approve' && !reason.trim()) return toast(action === 'hold' ? 'Write what details are needed' : 'Write why it is rejected', true);
    const r = await act(() => api('inv_decide', { id: f.dataset.invdec, action, reason }), action === 'approve' ? 'Approved' : action === 'hold' ? 'On hold — sent to accounts and sales' : 'Rejected — sent to accounts and sales').catch(() => null);
    if (r) { if (r.inv_no) toast('Approved · ' + r.inv_no); await reboot(); refresh(); } return;
  }
  if (f.dataset.invreply) { e.preventDefault(); const ok = await act(() => api('inv_reply', { id: f.dataset.invreply, text: f.querySelector('[name=text]').value }), 'Sent').catch(() => null); if (ok) refresh(); return; }
  if (f.dataset.invcorr) { e.preventDefault(); const ok = await act(() => api('inv_correct', { id: f.dataset.invcorr, reason: f.querySelector('[name=reason]').value }), 'Reopened for correction').catch(() => null); if (ok) { await reboot(); refresh(); } return; }
  if (f.dataset.invcan) { e.preventDefault(); const ok = await act(() => api('inv_cancel', { id: f.dataset.invcan, reason: f.querySelector('[name=reason]').value }), 'Cancelled').catch(() => null); if (ok) { await reboot(); refresh(); } return; }
  if (f.dataset.cform !== undefined) { e.preventDefault(); const id = +f.dataset.cform; const ok = await act(() => api('card_save', { id, ...Object.fromEntries(new FormData(f)) }), id ? 'Contact updated' : 'Contact added').catch(() => null);
    if (ok) { if (!id && ok.dup) toast('Already in contacts — the existing contact was updated'); C.cedit = null; C.cnew = null; refresh(); } return; }
  if (f.dataset.refclosef) { e.preventDefault(); const ok = await act(() => api('ref_close', { id: f.dataset.refclosef, reason: f.querySelector('[name=reason]').value }), 'Lead closed').catch(() => null); if (ok) { await reboot(); refresh(); } return; }
  if (f.dataset.refmove) { e.preventDefault(); const rr = (C.refs || []).find(x => +x.id === +f.dataset.refmove);
    if (rr && rr.client_id && !confirm(`This lead is already a client (${rr.client_company || rr.company}). The client and its open orders will move to the new person too. Continue?`)) return;
    const ok = await act(() => api('ref_save', { id: f.dataset.refmove, assigned_to: f.querySelector('[name=assigned_to]').value }), rr && rr.client_id ? 'Lead and client handed over' : 'Lead handed over').catch(() => null); if (ok) { await reboot(); refresh(); } return; }
  if (f.id === 'dokf') { e.preventDefault(); const o = Object.fromEntries(new FormData(f)); const ok = await act(() => api('design_client_ok', { project_id: C.project.id, approval_id: e.submitter?.name === 'nover' ? 0 : o.approval_id, on: o.on }), 'Marked: customer approved the design — Generate quote is now open').catch(() => null); if (ok) refresh(); return; }
  if (f.dataset.casave) { e.preventDefault(); const ok = await act(() => api('claim_admin_save', { id: f.dataset.casave, ...Object.fromEntries(new FormData(f)) }), 'Expense updated').catch(() => null); if (ok) { C.caEdit = null; refresh(); } return; }
  if (f.id === 'repeditf') { e.preventDefault(); repCapture(); const ok = await act(() => api('report_admin_save', { id: C.repEdit.id, items: C.repEdit.items }), 'Report updated').catch(() => null); if (ok) { C.repEdit = null; refresh(); } return; }
  if (f.dataset.cdec) {
    e.preventDefault(); const action = e.submitter?.dataset.cact; const o = Object.fromEntries(new FormData(f));
    if (action !== 'approve' && !(o.reason || '').trim()) return toast(action === 'reject' ? 'Write the reason for rejecting' : 'Write what details you need', true);
    const ok = await act(() => api('claim_decide', { id: f.dataset.cdec, action, ...o }), action === 'approve' ? 'Approved and posted to books' : action === 'hold' ? 'On hold — sent back for details' : 'Rejected — sent back with reason').catch(() => null); if (ok) { await reboot(); refresh(); } return;
  }
  if (f.id === 'coaform' || f.id === 'coanew') { e.preventDefault(); const o = Object.fromEntries(new FormData(f)); if (f.id === 'coaform') { o.id = C.coaEdit; o.active = o.active ? 1 : 0; }
    const ok = await act(() => api('acc_account_save', o), 'Saved').catch(() => null); if (ok) { C.coaEdit = null; C.am = null; refresh(); } return; }
  if (f.id === 'accsetf') { e.preventDefault(); const ok = await act(() => api('acc_company_save', Object.fromEntries(new FormData(f))), 'Settings saved').catch(() => null); if (ok) C.am = null; return; }
  if (f.id === 'clform') {
    e.preventDefault(); const fdta = new FormData(f); const files = fdta.getAll('file').filter(x => x && x.size); fdta.delete('file');
    const o = Object.fromEntries(fdta); if (f.dataset.id) o.id = f.dataset.id;
    if (!f.dataset.id && !files.length && !confirm('No bill attached. Submit without proof?')) return;
    const btn = f.querySelector('button:not([type=button])'); btn.disabled = true;
    try { const r = await act(() => api('claim_save', o)); if (files.length) await act(() => uploadAll('claim', r.id, files)); toast('Sent to accounts for approval'); C.cledit = null; await reboot(); refresh(); } catch { btn.disabled = false; }
    return;
  }
  if (f.dataset.clreply) { e.preventDefault(); const ok = await act(() => api('claim_reply', { id: f.dataset.clreply, ...Object.fromEntries(new FormData(f)) }), 'Details sent to accounts').catch(() => null); if (ok) { await reboot(); refresh(); } return; }
  if (f.dataset.areq && C.project) {
    e.preventDefault(); const fdta = new FormData(f); const files = fdta.getAll('file').filter(x => x && x.size); const reuse = fdta.getAll('reuse');
    if (!files.length && !reuse.length) return toast('Attach the ' + (f.dataset.areq === 'quote' ? 'quote' : 'design') + ' file first', true);
    const btn = f.querySelector('button:not([type=button])'); btn.disabled = true;
    try {
      const r = await act(() => api('appr_request', { project_id: C.project.id, kind: f.dataset.areq, amount: fdta.get('amount'), note: fdta.get('note'), reuse_file_ids: reuse }));
      if (files.length) await act(() => uploadAll('appr', r.id, files));
      toast(`V${r.version} sent to admin for approval`); refresh();
    } catch { btn.disabled = false; }
    return;
  }
  if (f.id === 'lead-add') {
    e.preventDefault(); const btn = f.querySelector('button'); btn.disabled = true;
    const r = await act(() => api('lead_add', { expo_id: C.lexpo.expo.id, ...Object.fromEntries(new FormData(f)) }), 'Added').catch(() => null);
    btn.disabled = false; if (!r) return;
    await refresh(); const i = $('#lead-add [name=company]'); if (i) { i.focus(); i.scrollIntoView({ block: 'center' }); } return;
  }
  if (f.dataset.ledit) { e.preventDefault(); const ok = await act(() => api('lead_update', { id: f.dataset.ledit, ...Object.fromEntries(new FormData(f)) }), 'Updated').catch(() => null); if (ok) { C.leditId = null; refresh(); } return; }
  if (f.id === 'lx-edit') { e.preventDefault(); const ok = await act(() => api('lexpo_save', { id: C.lexpo.expo.id, ...Object.fromEntries(new FormData(f)) }), 'Saved').catch(() => null); if (ok) refresh(); return; }
  if (f.dataset.dsave) { e.preventDefault(); const ok = await act(() => api('design_save', { id: f.dataset.dsave, ...Object.fromEntries(new FormData(f)) }), 'Saved').catch(() => null); if (ok) refresh(); return; }
  if (f.id === 'opsform') { e.preventDefault(); const ok = await act(() => api('ops_save', { id: f.dataset.pid, ops: C.ops }), 'Production details saved').catch(() => null); if (ok) refresh(); return; }
  if (f.dataset.edit && C.project) {
    e.preventDefault(); const [kind, id] = f.dataset.edit.split(':');
    const data = Object.fromEntries(new FormData(f)); if ('bank' in data) { data.amount = data.bank; delete data.bank; }   // client payment: in bank + TDS
    try { await act(() => api('child_update', { kind, id, data }), 'Updated'); C.editing = null; refresh(); } catch {}
    return;
  }
  if (f.dataset.add && C.project) {
    e.preventDefault();
    const fdta = new FormData(f); const files = fdta.getAll('file').filter(x => x && x.size); fdta.delete('file');
    const data = Object.fromEntries(fdta);
    const btn = f.querySelector('button:not([type=button])'); btn.disabled = true;
    try {
      if (data.vendor_id === '__new') {   // create the vendor first, then use it
        const v = await act(() => api('vendor_add', { name: (data.new_vendor || '').trim(), phone: data.new_vendor_phone, city: data.new_vendor_city, email: data.new_vendor_email }));
        data.vendor_id = v.id; ['new_vendor', 'new_vendor_phone', 'new_vendor_city', 'new_vendor_email'].forEach(k => delete data[k]); await reboot();
      }
      const r = await act(() => api('child_add', { project_id: C.project.id, kind: f.dataset.add, data }), 'Added');
      if (files.length) await act(() => uploadAll(f.dataset.add, r.id, files));
      refresh();
    } catch { btn.disabled = false; }
    return;
  }
  if (f.id === 'np-form') { e.preventDefault(); const o = Object.fromEntries(new FormData(f));
    if (o.kind === 'interior') { o.expo = o.i_expo; o.location = o.i_location; o.start_date = o.i_start_date; if (!(o.expo || '').trim() || !(o.location || '').trim()) return toast('Enter the project name and city.', true); }
    ['i_expo', 'i_location', 'i_start_date'].forEach(k => delete o[k]);
    const r = await act(() => api('project_create', { client_id: C.client.id, ...o }), 'Order created').catch(() => null); if (r) { reboot().catch(() => {}); } if (r) location.hash = `#project-${r.id}-expo`; return; }
  if (f.id === 'ce-form') { e.preventDefault(); const o = Object.fromEntries(new FormData(f)); o.id = C.client.id; o.move_orders = !!o.move_orders; await act(() => api('client_save', o), 'Saved').catch(() => null); C.editClient = null; return refresh(); }
  if (f.id === 'cg-form') { e.preventDefault(); const d = Object.fromEntries(new FormData(f));
    if (d.gstin.trim()) { const k = gstCheck(d.gstin); if (!k.ok) return toast(k.msg, true); }
    const r = await act(() => api('client_gst_save', { client_id: C.client.id, legal_name: d.legal_name, gstin: d.gstin, address: d.address, id: d.gid || undefined })).catch(() => null); if (!r) return;
    toast(r.also_on && r.also_on.length ? `Saved. Note: this GSTIN is also on ${r.also_on.map(x => x.company).join(', ')} — use “Merge duplicate” if it is the same client.` : 'Saved'); return refresh(); }
  if (f.id === 'ct-form') { e.preventDefault(); await act(() => api('contact_add', { client_id: C.client.id, ...Object.fromEntries(new FormData(f)) }), 'Added').catch(() => null); return refresh(); }
});

// ---------- start ----------
// phone: slide-in menu
document.addEventListener('click', e => {
  const mb = e.target.closest('#menuBtn');
  if (mb) { const o = document.body.classList.toggle('menu-open'); mb.setAttribute('aria-expanded', o); return; }
  if (document.body.classList.contains('menu-open') && (e.target.closest('#nav a') || !e.target.closest('#nav'))) document.body.classList.remove('menu-open');
});
async function reboot() { Object.assign(B, await api('boot')); B.weekly_off = (B.weekly_off || []).map(Number); }
(async () => {
  try { await reboot(); } catch (e) { view().innerHTML = `<div class="alert bad"><b>Could not start</b><span class="m">${esc(e.message)}</span></div>`; return; }
  window.addEventListener('hashchange', route);
  // opened fresh (app icon / new tab) on the home page after a power cut: go back to the page that still has unsaved typing
  try { const L = DS.get('zcrm-last:' + B.me.id), fresh = !sessionStorage.getItem('zcrm-started'); sessionStorage.setItem('zcrm-started', '1');
    if (fresh && (!location.hash || location.hash === '#home') && L && L.h && L.h !== '#home' && Date.now() - L.t < 12 * 36e5 && DS.get(draftKey(L.h))) { history.replaceState(null, '', L.h); } } catch (e) {}
  route();
})();
// ===== Office devices: laptops / tablets / phones handed to staff, their acknowledgement, surrender and replacement =====
const DV_ICON = { laptop: '💻', tablet: '📱', mobile: '📱', sim: '📶', other: '🔌' };
const dvPill = s => ({ stock: '<span class="pill" style="background:#e7f6ec;color:#166534">In office</span>', issued: '<span class="pill" style="background:#e8eefc;color:#1e3a8a">With staff</span>', retired: '<span class="pill" style="background:#f1f1f1;color:#555">Retired</span>', lost: '<span class="pill" style="background:#fde8e8;color:#991b1b">Lost</span>' })[s] || esc(s);
const dvAck = h => h.ack_at ? `<span style="color:#166534">✔ Acknowledged</span><div class="sub">${fd(h.ack_at)} ${String(h.ack_at).slice(11, 16)}</div>` : '<span style="color:#b45309">⏳ Waiting for acknowledgement</span>';
const dvOpts = (o, sel) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');
const dvToday = () => B.today || new Date().toISOString().slice(0, 10);

routes.devices = async () => {
  const d = await api('dev_list'); C.dv = d; B.dev_ack = d.devices.filter(x => x.holder && !x.holder.ack_at).length; renderNav('devices');
  const f = C.dvf || 'all', who = C.dvwho || '';
  const cnt = { all: d.devices.length, issued: 0, stock: 0, gone: 0 }; d.devices.forEach(x => x.status === 'issued' ? cnt.issued++ : x.status === 'stock' ? cnt.stock++ : cnt.gone++);
  let list = d.devices.filter(x => f === 'all' || (f === 'gone' ? ['retired', 'lost'].includes(x.status) : x.status === f));
  if (who) list = list.filter(x => x.history.some(h => +h.user_id === +who && (f === 'all' || !h.returned_on)));
  const uOpts = sel => `<option value="">— pick team member —</option>${d.users.map(u => `<option value="${u.id}" ${+sel === +u.id ? 'selected' : ''}>${esc(u.name)}${u.department ? ' · ' + esc(u.department) : ''}</option>`).join('')}`;
  const leftWith = d.devices.filter(x => x.holder && !x.holder.user_active);
  const T = [['all', 'All'], ['issued', 'With staff'], ['stock', 'In office'], ['gone', 'Retired / lost']];
  view().innerHTML = `<div class="head"><div><h1>Office devices</h1><p>Laptops, tablets, phones and SIMs given to the team — who has what, their acknowledgement, and every surrender or replacement.</p></div>
    <div class="row"><button class="btn" data-dv="add">+ Add device</button></div></div>
   <div class="kpis"><div class="kpi"><span>Devices</span><b>${cnt.all}</b></div><div class="kpi hl"><span>With staff</span><b>${cnt.issued}</b></div><div class="kpi"><span>In office</span><b>${cnt.stock}</b></div><div class="kpi"><span>Waiting acknowledgement</span><b>${B.dev_ack}</b></div></div>
   ${leftWith.length ? `<div class="alert bad"><b>Still with people who have left</b><span class="m">${leftWith.map(x => `${esc(x.holder.user)} — ${esc(x.name)}`).join(' · ')}. Collect these and record the surrender.</span></div>` : ''}
   <div id="dv-form"></div>
   <div class="row" style="margin:6px 0 10px;gap:10px;flex-wrap:wrap"><div class="tabs" style="background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:0 8px">${T.map(([k, l]) => `<a href="#devices" data-dvt="${k}" class="${f === k ? 'on' : ''}">${l} <span class="sub">${cnt[k]}</span></a>`).join('')}</div>
    <select id="dv-who" aria-label="Person" style="width:auto;min-width:220px;flex:0 0 auto"><option value="">Everyone</option>${d.users.map(u => `<option value="${u.id}" ${+who === +u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></div>
   <div class="panel">${list.length ? `<div class="tw"><table><tr><th>Device</th><th>Status</th><th>With</th><th>Acknowledgement</th><th></th></tr>
    ${list.map(x => { const h = x.holder, past = x.history.filter(y => y.returned_on);
      return `<tr><td><b>${DV_ICON[x.kind] || ''} ${esc(x.name)}</b><div class="sub">${esc(d.kinds[x.kind] || x.kind)}${x.serial ? ' · S/N ' + esc(x.serial) : ''}${x.imei ? ' · IMEI ' + esc(x.imei) : ''}</div>${x.accessories ? `<div class="sub">With: ${esc(x.accessories)}</div>` : ''}</td>
       <td>${dvPill(x.status)}</td>
       <td>${h ? `<b>${esc(h.user)}</b>${h.user_active ? '' : ' <span class="pill" style="background:#fde8e8;color:#991b1b">left</span>'}<div class="sub">since ${fd(h.issued_on)} · ${esc(d.conds[h.cond_out] || '')}</div>${h.replaces_id ? '<div class="sub">Replacement device</div>' : ''}` : '<span class="sub">—</span>'}</td>
       <td>${h ? dvAck(h) : ''}</td>
       <td style="white-space:nowrap;text-align:right">${h ? `<button class="btn ghost sm" data-dv="ret:${h.id}">Surrender</button> <button class="btn ghost sm" data-dv="rep:${h.id}">Replace</button> <button class="btn link sm" data-dv="edit:${x.id}">Edit</button>${h.ack_at ? '' : ` <button class="btn link sm" data-dv="undo:${h.id}">Undo</button>`}`
         : x.status === 'stock' ? `<button class="btn sm" data-dv="give:${x.id}">Give to…</button> <button class="btn link sm" data-dv="edit:${x.id}">Edit</button> <button class="btn link sm" data-dv="${x.history.length ? 'retire' : 'del'}:${x.id}">${x.history.length ? 'Retire' : 'Delete'}</button>`
         : `<button class="btn link sm" data-dv="back:${x.id}">Back to office</button> <button class="btn link sm" data-dv="edit:${x.id}">Edit</button>`}
         ${x.history.length ? `<div><button class="btn link sm" data-dv="hist:${x.id}">History (${x.history.length})</button></div>` : ''}</td></tr>
       <tr id="dvh-${x.id}" style="display:none"><td colspan="5" style="background:var(--bg,#f8fafc)">${x.history.map(y => `<div style="padding:4px 0"><b>${esc(y.user)}</b> · given ${fd(y.issued_on)}${y.by ? ' by ' + esc(y.by) : ''} (${esc(d.conds[y.cond_out] || '')})${y.accessories ? ' · with ' + esc(y.accessories) : ''}
         · ${y.ack_at ? 'acknowledged ' + fd(y.ack_at) : 'not acknowledged'}${y.returned_on ? ` · <b>${esc(y.end_label)}</b> ${fd(y.returned_on)}${y.cond_in ? ' (' + esc(d.conds[y.cond_in]) + ')' : ''}${y.return_note ? ' — ' + esc(y.return_note) : ''}` : ' · <b>still with them</b>'}</div>`).join('')}</td></tr>`; }).join('')}</table></div>`
    : `<p class="sub">${d.devices.length ? 'Nothing here.' : 'No devices yet. Use “+ Add device” to start the register.'}</p>`}</div>`;
  C.dvU = uOpts;
};

function dvForm(mode, id) {
  const d = C.dv, box = $('#dv-form'), x = d.devices.find(v => +v.id === +id), h = d.devices.map(v => v.history).flat().find(v => +v.id === +id);
  const stock = d.devices.filter(v => v.status === 'stock' && (!h || +v.id !== +h.device_id));
  const devFields = (v = {}, p = '') => `<label class="f">Type *<select name="${p}kind">${dvOpts(d.kinds, v.kind || 'laptop')}</select></label><label class="f">Make & model *<input name="${p}name" required placeholder="e.g. Lenovo IdeaPad 3" value="${esc(v.name || '')}"></label>
    <label class="f">Serial number<input name="${p}serial" value="${esc(v.serial || '')}"></label><label class="f">IMEI (phones)<input name="${p}imei" value="${esc(v.imei || '')}"></label>
    <label class="f">Bought on<input type="date" name="${p}bought_on" value="${esc(v.bought_on || '')}"></label><label class="f">Cost (₹)<input type="number" step="any" name="${p}cost" value="${esc(v.cost || '')}"></label>`;
  const handFields = (who, cond = 'good') => `${who === null ? '' : `<label class="f">Give to${who === 'req' ? ' *' : ' (optional)'}<select name="${who === 'req' ? 'user_id' : 'give_to'}" ${who === 'req' ? 'required' : ''}>${C.dvU('')}</select></label>`}
    <label class="f">Date given *<input type="date" name="issued_on" required value="${dvToday()}"></label><label class="f">Condition when given<select name="cond_out">${dvOpts(d.conds, cond)}</select></label>
    <label class="f">Given with (accessories)<input name="accessories" placeholder="e.g. charger, bag, mouse" value="${esc((x && x.accessories) || '')}"></label><label class="f">Note<input name="note"></label>`;
  const endFields = (why = 'returned') => `<label class="f">Date taken back *<input type="date" name="returned_on" required value="${dvToday()}"></label><label class="f">Reason *<select name="end_reason">${dvOpts(d.ends, why)}</select></label>
    <label class="f">Condition when taken back<select name="cond_in"><option value="">—</option>${dvOpts(d.conds, why === 'worn' ? 'worn' : '')}</select></label><label class="f">Note<input name="return_note" placeholder="e.g. screen cracked, charger missing"></label>`;
  const wrap = (t, body, btn, extra = '') => `<form class="panel" data-dvf="${mode}" data-id="${id || ''}"><h3>${t}</h3>${extra}<div class="grid g3">${body}</div><div class="row" style="margin-top:10px"><button class="btn">${btn}</button><button type="button" class="btn link" data-dv="x">Cancel</button></div></form>`;
  if (mode === 'add') box.innerHTML = wrap('Add a device', devFields() + `<label class="f">Already given with (accessories)<input name="accessories" placeholder="e.g. charger, bag"></label><label class="f">Notes<input name="notes"></label>`
    + `<label class="f">Give to (optional)<select name="give_to">${C.dvU('')}</select></label><label class="f">Date given<input type="date" name="issued_on" value="${dvToday()}"></label><label class="f">Condition when given<select name="cond_out">${dvOpts(d.conds, 'new')}</select></label>`, 'Save device');
  if (mode === 'edit') { const hh = x.holder;
    box.innerHTML = wrap('Edit ' + esc(x.name), devFields(x) + `<label class="f">Accessories (device)<input name="accessories" value="${esc(x.accessories || '')}"></label><label class="f">Notes<input name="notes" value="${esc(x.notes || '')}"></label>`
      + (hh ? `<div class="f" style="grid-column:1/-1;margin-top:6px"><b>Hand-over to ${esc(hh.user)}</b>${hh.ack_at ? ' <span class="sub">— changing the date, condition or accessories asks them to acknowledge again</span>' : ''}</div>
        <input type="hidden" name="h_id" value="${hh.id}"><label class="f">Date given<input type="date" name="h_issued_on" value="${esc(hh.issued_on)}"></label>
        <label class="f">Condition when given<select name="h_cond_out">${dvOpts(d.conds, hh.cond_out)}</select></label><label class="f">Given with (accessories)<input name="h_accessories" value="${esc(hh.accessories || '')}"></label>
        <label class="f">Note<input name="h_note" value="${esc(hh.note || '')}"></label>` : ''), 'Save'); }
  if (mode === 'give') box.innerHTML = wrap(`Give ${esc(x.name)} to a team member`, handFields('req'), 'Hand over', '<p class="sub" style="margin-top:0">They will be asked to acknowledge it when they next open the CRM.</p>');
  if (mode === 'ret') box.innerHTML = wrap(`Surrender — ${esc(h.user)} returns ${esc(d.devices.find(v => +v.id === +h.device_id).name)}`, endFields('returned'), 'Record surrender', '<p class="sub" style="margin-top:0">Returned / upgraded goes back to the office. Worn out / damaged is retired. Lost is marked lost.</p>');
  if (mode === 'rep') box.innerHTML = wrap(`Replace ${esc(d.devices.find(v => +v.id === +h.device_id).name)} for ${esc(h.user)}`,
    endFields('worn') + `<div class="f" style="grid-column:1/-1"><b>Replacement device</b></div>
     <label class="f">From the office<select name="new_device_id"><option value="">— or add a new one below —</option>${stock.map(v => `<option value="${v.id}">${esc(v.name)}${v.serial ? ' · ' + esc(v.serial) : ''}</option>`).join('')}</select></label>
     <label class="f">New: make & model<input name="new_name" placeholder="only if it is a new device"></label><label class="f">New: type<select name="new_kind">${dvOpts(d.kinds, d.devices.find(v => +v.id === +h.device_id).kind)}</select></label>
     <label class="f">New: serial<input name="new_serial"></label><label class="f">New: IMEI<input name="new_imei"></label><label class="f">New: cost (₹)<input type="number" step="any" name="new_cost"></label>
     <label class="f">Date given *<input type="date" name="issued_on" required value="${dvToday()}"></label><label class="f">Condition of replacement<select name="cond_out">${dvOpts(d.conds, 'new')}</select></label><label class="f">Given with<input name="accessories" placeholder="e.g. charger"></label>`,
    'Replace', `<p class="sub" style="margin-top:0">The old device is closed with the reason you pick, and the replacement is handed to ${esc(h.user)} — who acknowledges it again.</p>`);
  box.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

routes.mydevices = async () => {
  const d = await api('dev_mine'); const now = d.rows.filter(r => !r.returned_on), past = d.rows.filter(r => r.returned_on);
  B.dev_ack = now.filter(r => !r.ack_at).length; B.dev_mine = now.length; renderNav('mydevices');
  view().innerHTML = `<div class="head"><div><h1>My office devices</h1><p>Company devices given to you for official use.</p></div></div>
   ${now.map(r => `<div class="panel" style="${r.ack_at ? '' : 'border:2px solid #f59e0b'}"><h3>${DV_ICON[r.kind] || ''} ${esc(r.name)}</h3>
     <p class="sub" style="margin-top:0">${esc(d.kinds[r.kind] || r.kind)}${r.serial ? ' · S/N ' + esc(r.serial) : ''}${r.imei ? ' · IMEI ' + esc(r.imei) : ''} · given ${fd(r.issued_on)}${r.by ? ' by ' + esc(r.by) : ''} · condition: ${esc(d.conds[r.cond_out] || '')}${r.accessories ? ' · with ' + esc(r.accessories) : ''}${r.note ? ' · ' + esc(r.note) : ''}</p>
     ${r.ack_at ? `<p style="margin-bottom:0;color:#166534">✔ You acknowledged receiving this on ${fd(r.ack_at)} at ${String(r.ack_at).slice(11, 16)}.</p>`
       : `<form data-dvack="${r.id}"><div style="margin:8px 0;padding:12px 14px;border:1px solid var(--line);border-left:4px solid #f59e0b;border-radius:8px;background:var(--panel)">I, <b>${esc(d.me)}</b>, confirm that I have received the above ${esc((d.kinds[r.kind] || 'device').toLowerCase())}${r.accessories ? ' with ' + esc(r.accessories) : ''} from Zest Exhibitions on ${fd(r.issued_on)} in ${esc((d.conds[r.cond_out] || 'good').toLowerCase())} condition. It is company property for official use only. I will take care of it and return it when asked or when I leave the company.</div>
         <label class="row" style="gap:6px;align-items:center"><input type="checkbox" name="agree" required> I agree</label><div style="margin-top:8px"><button class="btn">Acknowledge receipt</button></div></form>`}</div>`).join('') || '<div class="panel"><p class="sub" style="margin:0">No company device is with you right now.</p></div>'}
   ${past.length ? `<div class="panel"><h3>Returned earlier</h3>${past.map(r => `<div style="padding:6px 0;border-top:1px solid var(--line)"><b>${esc(r.name)}</b><div class="sub">given ${fd(r.issued_on)} · ${esc(r.end_label || 'returned')} ${fd(r.returned_on)}${r.cond_in ? ' (' + esc(d.conds[r.cond_in]) + ')' : ''}</div></div>`).join('')}</div>` : ''}`;
};

document.addEventListener('click', async e => {
  const b = e.target.closest('[data-dv],[data-dvt]'); if (!b) return;
  if (b.dataset.dvt) { e.preventDefault(); C.dvf = b.dataset.dvt; return refresh(); }
  const [m, id] = b.dataset.dv.split(':');
  if (m === 'x') { $('#dv-form').innerHTML = ''; return; }
  if (m === 'hist') { const r = $('#dvh-' + id); r.style.display = r.style.display === 'none' ? '' : 'none'; return; }
  if (['add', 'edit', 'give', 'ret', 'rep'].includes(m)) return dvForm(m, id);
  if (m === 'undo') { if (!confirm('Remove this hand-over? Use this only if it was entered by mistake.')) return; await act(() => api('dev_undo', { id }), 'Removed'); return refresh(); }
  if (m === 'del') { if (!confirm('Delete this device from the list?')) return; await act(() => api('dev_del', { id }), 'Deleted'); return refresh(); }
  if (m === 'retire') { if (!confirm('Mark this device retired (no longer usable)?')) return; await act(() => api('dev_status', { id, status: 'retired' }), 'Retired'); return refresh(); }
  if (m === 'back') { await act(() => api('dev_status', { id, status: 'stock' }), 'Back in office'); return refresh(); }
});
document.addEventListener('change', e => { if (e.target.id === 'dv-who') { C.dvwho = e.target.value; refresh(); } });
document.addEventListener('submit', async e => {
  const f = e.target; if (!f.dataset || (!f.dataset.dvf && !f.dataset.dvack)) return; e.preventDefault();
  const o = Object.fromEntries(new FormData(f));
  if (f.dataset.dvack) { const r = await act(() => api('dev_ack', { id: f.dataset.dvack, agree: o.agree ? 1 : 0 }), 'Thank you — acknowledged').catch(() => null); if (r) refresh(); return; }
  const mode = f.dataset.dvf, id = f.getAttribute('data-id');
  const call = { add: () => api('dev_save', o), edit: async () => { const r = await api('dev_save', { ...o, id });
      if (o.h_id) { const q = await api('dev_issue_save', { id: o.h_id, issued_on: o.h_issued_on, cond_out: o.h_cond_out, accessories: o.h_accessories, note: o.h_note }); if (q.reack) toast('Saved — they will be asked to acknowledge again'); }
      return r; }, give: () => api('dev_give', { ...o, device_id: id }), ret: () => api('dev_return', { ...o, id }), rep: () => api('dev_replace', { ...o, id }) }[mode];
  const r = await act(call, { add: 'Device added', edit: 'Saved', give: 'Handed over — waiting for acknowledgement', ret: 'Surrender recorded', rep: 'Replacement given' }[mode]).catch(() => null);
  if (r) { $('#dv-form').innerHTML = ''; refresh(); }
});

// ===== Stall cost estimator: rate card (admin) + estimates (sales, production, admin) =====
const EST_LEN = { ft: 0.3048, in: 0.0254, m: 1, cm: 0.01, mm: 0.001 };
const EST_LU = [['ft', 'ft'], ['in', 'inch'], ['m', 'm'], ['cm', 'cm'], ['mm', 'mm']];
const EST_UNIT_SHORT = { sqft: 'sq ft', sqm: 'sq m', rft: 'running ft', rm: 'running m', nos: 'pcs', lot: 'lot' };
const estCan = () => isAdmin() || B.records || (B.modules || []).includes('ops') || hasGrant('estimates');
const estBasis = u => ({ sqft: 'area', sqm: 'area', rft: 'length', rm: 'length' })[u] || 'count';
// "6m", "10 ft", "8'6\"", "250cm", "6" (uses the unit picked) → [number, unit]
function estParse(txt, unit) {
  const t = String(txt || '').trim().toLowerCase().replace(/,/g, '.'); if (!t) return [0, unit];
  const fi = t.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*(\d+(?:\.\d+)?)\s*(?:"|in|inch|inches)?$/); if (fi) return [+fi[1] + +fi[2] / 12, 'ft'];
  const m = t.match(/^(\d*\.?\d+)\s*(mm|cm|mtrs?|meters?|metres?|m|ft|feet|foot|'|inch(?:es)?|in|")?$/); if (!m) return [NaN, unit];
  const u = m[2] ? ({ mm: 'mm', cm: 'cm', m: 'm', mtr: 'm', mtrs: 'm', meter: 'm', meters: 'm', metre: 'm', metres: 'm', ft: 'ft', feet: 'ft', foot: 'ft', "'": 'ft', in: 'in', inch: 'in', inches: 'in', '"': 'in' })[m[2]] : unit;
  return [+m[1], u];
}
function estQty(l) {
  const n = Math.max(0, +l.count || 0), M = (v, u) => Math.max(0, +v || 0) * (EST_LEN[u] || 1), b = estBasis(l.unit);
  if (b === 'area') { const a = M(l.l, l.lu) * M(l.h, l.hu); return (l.unit === 'sqft' ? a / 0.09290304 : a) * n; }
  if (b === 'length') { const x = M(l.l, l.lu); return (l.unit === 'rft' ? x / 0.3048 : x) * n; }
  return n;
}
const r2 = n => Math.round(n * 100) / 100;
function estTotals(E) {
  let sub = 0, w = 0; E.lines.forEach(l => { l.qty = Math.round(estQty(l) * 1000) / 1000; l.amount = r2(l.qty * (+l.rate || 0)); l.wastage_amt = r2(l.amount * (+l.wastage || 0) / 100); sub += l.amount; w += l.wastage_amt; });
  const m = r2((sub + w) * (+E.margin_pct || 0) / 100), total = r2(sub + w + m), mk = r2(total * (+E.markup_pct || 0) / 100);
  E.lines.forEach(l => { l.client_amt = r2((l.amount + l.wastage_amt) * (1 + (+E.margin_pct || 0) / 100) * (1 + (+E.markup_pct || 0) / 100)); });
  return { sub: r2(sub), w: r2(w), m, total, mk, client: r2(total + mk) };
}

routes.estimates = async () => {
  if (!estCan()) { location.hash = '#home'; return; }
  const d = await api('est_list'); renderNav('estimates');
  view().innerHTML = `<div class="head"><div><h1>Stall cost estimator</h1><p>Tentative cost of a stall from the company rate card — sizes in any unit, wastage and vendor margin included.</p></div>
    <div class="row">${asAdmin('estimates') ? '<a class="btn ghost" href="#ratecard">Rate card</a>' : ''}<a class="btn" href="#estimate-0">+ New estimate</a></div></div>
   <div class="panel">${d.rows.length ? `<div class="tw"><table><tr><th>Estimate</th><th>Client / order</th><th class="r">Stall</th><th class="r">Vendor cost</th><th class="r">Client price</th><th class="r">Zest profit</th><th>By</th><th>Updated</th></tr>
    ${d.rows.map(r => `<tr class="clk" data-href="#estimate-${r.id}"><td><a href="#estimate-${r.id}"><b>${esc(r.title)}</b></a></td><td>${esc(r.company || '—')}${r.expo ? `<div class="sub">${esc(r.expo)}</div>` : ''}</td>
      <td class="r num">${r.area_sqm ? (+r.area_sqm) + ' sq m' : '—'}</td><td class="r num">${inr(r.total)}<div class="sub">incl. ${+r.margin_pct}% vendor margin</div></td><td class="r num"><b>${inr(+r.client_total || r.total)}</b><div class="sub">${+r.markup_pct}% markup${+r.area_sqm ? ' · ' + inr(Math.round((+r.client_total || r.total) / r.area_sqm)) + '/sq m' : ''}</div></td><td class="r num">${inr((+r.client_total || r.total) - r.total)}</td>
      <td>${esc(r.by)}</td><td class="num">${fd(r.updated_at || r.created_at)}</td></tr>`).join('')}</table></div>` : '<p class="sub" style="margin:0">No estimates yet. Press “+ New estimate”.</p>'}</div>`;
};

routes.estimate = async ({ id }) => {
  if (!estCan()) { location.hash = '#home'; return; }
  const M = await api('est_meta'); C.em = M; renderNav('estimates');
  let E;
  if (C.estKeep) { E = C.estKeep; C.estKeep = null; }
  else if (+id) E = (await api('est_get', { id })).estimate;
  else E = { id: 0, title: '', client_id: '', project_id: '', area_sqm: '', margin_pct: M.cfg.margin, markup_pct: M.cfg.markup, notes: '', lines: [] };
  if (E.markup_pct === undefined || E.markup_pct === null) E.markup_pct = M.cfg.markup;
  E.lines = (E.lines || []).map(l => ({ ...l })); C.est = E;
  const unset = M.items.filter(i => !(+i.rate)).length;
  const cats = [...new Set(M.items.map(i => i.category || 'Other'))];
  const itemOpts = sel => `<option value="">— pick an item —</option>${cats.map(c => `<optgroup label="${esc(c)}">${M.items.filter(i => (i.category || 'Other') === c).map(i => `<option value="${i.id}" ${+sel === +i.id ? 'selected' : ''}>${esc(i.name)} — ${+i.rate ? inr(i.rate) : 'rate not set'} ${esc(M.units[i.unit] || '')}</option>`).join('')}</optgroup>`).join('')}<option value="custom" ${sel === 'custom' ? 'selected' : ''}>Other item (type it)</option>`;
  const lu = (k, v) => `<select data-ef="${k}" style="width:auto;padding:6px 4px">${EST_LU.map(([a, b]) => `<option value="${a}" ${a === v ? 'selected' : ''}>${b}</option>`).join('')}</select>`;
  const changed = E.lines.filter(l => { const it = M.items.find(i => +i.id === +l.item_id); return it && (+it.rate !== +l.rate || it.unit !== l.unit); }).length;
  view().innerHTML = `<div class="head"><div><h1>${+id ? esc(E.title) : 'New estimate'}</h1><p>${+id ? `By ${esc(E.by)} · ${fd(E.created_at)}${E.updated_at ? ' · last saved ' + fd(E.updated_at) + (E.upd_by && E.upd_by !== E.by ? ' by ' + esc(E.upd_by) : '') : ''}` : 'Type sizes in any unit — 6m, 10ft, 8\'6", 250cm. The CRM converts them to the rate’s unit.'}</p></div>
    <div class="row"><a class="btn ghost" href="#estimates">← All estimates</a>${asAdmin('estimates') ? '<a class="btn ghost" href="#ratecard">Rate card</a>' : ''}</div></div>
   ${unset ? `<div class="alert warn"><b>${unset} item${unset > 1 ? 's have' : ' has'} no rate yet</b><span class="m">${asAdmin('estimates') ? 'Fill them in the <a href="#ratecard">Rate card</a>.' : 'Ask admin to fill the rate card.'} Those lines will show ₹0.</span></div>` : ''}
   ${changed ? `<div class="alert warn"><b>Rates have changed since this estimate</b><span class="m">${changed} item${changed > 1 ? 's' : ''} now ha${changed > 1 ? 've' : 's'} a different rate. <button class="btn sm" data-est="latest">Use today’s rates</button></span></div>` : ''}
   <div class="panel"><div class="grid g3">
    <label class="f">Estimate name *<input id="est-title" value="${esc(E.title)}" placeholder="e.g. Acme — IMTEX 18 sq m"></label>
    <label class="f">Client<select id="est-client"><option value="">— optional —</option>${M.clients.map(c => `<option value="${c.id}" ${+c.id === +E.client_id ? 'selected' : ''}>${esc(c.company)}</option>`).join('')}</select></label>
    <label class="f">Order<select id="est-order"></select></label>
    <label class="f">Stall size (sq m)<input id="est-area" type="number" step="any" value="${esc(E.area_sqm ?? '')}"></label>
    <label class="f">Vendor margin %<input id="est-margin" type="number" step="any" value="${esc(E.margin_pct)}"></label>
    <label class="f">Zest markup %<input id="est-markup" type="number" step="any" value="${esc(E.markup_pct)}"></label>
    <label class="f">Notes<input id="est-notes" value="${esc(E.notes || '')}" placeholder="design ref, special items…"></label></div></div>
   <div class="panel"><h2>Items</h2>
    <div class="tw"><table id="est-tbl"><tr><th style="min-width:230px">Item</th><th>Size</th><th class="r">Count</th><th class="r">Quantity</th><th class="r">Rate</th><th class="r">Wastage</th><th class="r">Vendor cost</th><th class="r">Client price</th><th></th></tr>
    ${E.lines.map((l, i) => { const b = estBasis(l.unit), cust = !l.item_id && !l._pick;
      return `<tr data-ei="${i}"><td><select data-ef="item">${itemOpts(cust ? 'custom' : l._pick ? '' : l.item_id)}</select>${cust ? `<input data-ef="name" value="${esc(l.name)}" placeholder="Item name" style="margin-top:4px">
          <select data-ef="unit" style="margin-top:4px">${Object.entries(M.units).map(([k, v]) => `<option value="${k}" ${k === l.unit ? 'selected' : ''}>${v}</option>`).join('')}</select>` : ''}
          <input data-ef="note" value="${esc(l.note || '')}" placeholder="note (optional)" style="margin-top:4px;font-size:12px"></td>
        <td style="white-space:nowrap">${b === 'count' ? '<span class="sub">—</span>' : `<input data-ef="l" value="${esc(l.l || '')}" placeholder="${b === 'area' ? 'width' : 'length'}" style="width:74px">${lu('lu', l.lu)}${b === 'area' ? ` × <input data-ef="h" value="${esc(l.h || '')}" placeholder="height" style="width:74px">${lu('hu', l.hu)}` : ''}
          ${b === 'area' && +E.area_sqm ? `<div><button class="btn link sm" data-est="area:${i}">= stall area</button></div>` : ''}`}</td>
        <td class="r"><input data-ef="count" type="number" step="any" min="0" value="${esc(l.count)}" style="width:64px;text-align:right" title="${b === 'count' ? 'how many' : 'how many of this size'}"></td>
        <td class="r num" data-eo="qty"></td>
        <td class="r">${asAdmin('estimates') || cust ? `<input data-ef="rate" type="number" step="any" min="0" value="${esc(l.rate)}" style="width:90px;text-align:right">` : `<span class="num">${inr2(l.rate)}</span>`}<div class="sub">${esc(M.units[l.unit] || '')}</div></td>
        <td class="r"><input data-ef="wastage" type="number" step="any" min="0" max="100" value="${esc(l.wastage)}" style="width:56px;text-align:right">%</td>
        <td class="r num" data-eo="amt"></td><td class="r num" data-eo="cli"></td><td><button class="btn link sm" data-est="del:${i}" title="Remove">✕</button></td></tr>`; }).join('')}</table></div>
    <div class="row" style="margin-top:10px"><button class="btn ghost" data-est="add">+ Add item</button>${E.lines.length ? '' : '<button class="btn ghost" data-est="starter">+ Typical stall items</button>'}</div></div>
   <div class="panel" id="est-sum"></div>
   <div class="row" style="margin-bottom:30px"><button class="btn" data-est="save">Save estimate</button><button class="btn ghost" data-est="print">Print</button>${+id && (asAdmin('estimates') || +E.created_by === +B.me.id) ? '<button class="btn link" data-est="delete">Delete</button>' : ''}</div>`;
  estOrders(); estDraw();
};
function estOrders() {
  const E = C.est, sel = $('#est-order'); if (!sel) return;
  const os = C.em.orders.filter(o => +o.client_id === +E.client_id);
  sel.innerHTML = `<option value="">${E.client_id ? (os.length ? '— optional —' : 'no orders for this client') : 'pick the client first'}</option>${os.map(o => `<option value="${o.id}" ${+o.id === +E.project_id ? 'selected' : ''}>${esc(o.expo || 'Order')}${o.area_sqm ? ' · ' + (+o.area_sqm) + ' sq m' : ''}${o.start_date ? ' · ' + fd(o.start_date) : ''}</option>`).join('')}`;
}
function estDraw() {   // live sums without redrawing the inputs
  const E = C.est, t = estTotals(E), fq = v => (+v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  document.querySelectorAll('#est-tbl tr[data-ei]').forEach(tr => { const l = E.lines[+tr.dataset.ei]; if (!l) return;
    tr.querySelector('[data-eo=qty]').innerHTML = `${fq(l.qty)} <span class="sub">${EST_UNIT_SHORT[l.unit] || ''}</span>`;
    tr.querySelector('[data-eo=amt]').innerHTML = `<b>${inr2(l.amount)}</b>${l.wastage_amt ? `<div class="sub">+ ${inr2(l.wastage_amt)} wastage</div>` : ''}`;
    tr.querySelector('[data-eo=cli]').innerHTML = `<b style="color:#166534">${inr2(l.client_amt)}</b><div class="sub">incl. margins</div>`; });
  const a = +E.area_sqm;
  const prof = t.mk, pct = t.client ? Math.round(prof / t.client * 1000) / 10 : 0, per = v => a ? `<div class="sub">${inr2(r2(v / a))} per sq m</div>` : '';
  $('#est-sum').innerHTML = `<h2>Cost vs client price</h2>
   <div class="grid g3" style="gap:14px">
    <div class="panel" style="margin:0;border-top:4px solid #1e3a8a"><div class="sub" style="font-weight:700;letter-spacing:.06em">VENDOR COST</div>
     <table style="margin-top:6px"><tr><td>Items (material, labour, finish)</td><td class="r num">${inr2(t.sub)}</td></tr><tr><td>+ Wastage</td><td class="r num">${inr2(t.w)}</td></tr>
      <tr><td>+ Vendor margin (${+E.margin_pct || 0}%)</td><td class="r num">${inr2(t.m)}</td></tr><tr style="font-size:16px"><td><b>Vendor cost</b></td><td class="r num"><b>${inr2(t.total)}</b>${per(t.total)}</td></tr></table></div>
    <div class="panel" style="margin:0;border-top:4px solid #166534"><div class="sub" style="font-weight:700;letter-spacing:.06em">PRICE TO CLIENT</div>
     <table style="margin-top:6px"><tr><td>Vendor cost</td><td class="r num">${inr2(t.total)}</td></tr><tr><td>+ Zest markup (${+E.markup_pct || 0}%)</td><td class="r num">${inr2(t.mk)}</td></tr>
      <tr style="font-size:16px"><td><b>Client price</b> <span class="sub">before GST</span></td><td class="r num"><b style="color:#166534">${inr2(t.client)}</b>${per(t.client)}</td></tr>
      <tr><td class="sub">With 18% GST</td><td class="r num sub">${inr2(r2(t.client * 1.18))}</td></tr></table></div>
    <div class="panel" style="margin:0;border-top:4px solid #e0a800"><div class="sub" style="font-weight:700;letter-spacing:.06em">ZEST PROFIT</div>
     <div style="font-size:26px;font-weight:800;margin-top:10px">${inr2(prof)}</div><div class="sub">${pct}% of the client price${a ? ' · ' + inr2(r2(prof / a)) + ' per sq m' : ''}</div>
     <p class="sub" style="margin-bottom:0">Client price − vendor cost. Change “Zest markup %” above to see how the price and profit move.</p></div></div>
   <p class="sub" style="margin-bottom:0">A planning figure from the rate card — actual vendor quotes can vary a little.</p>`;
}
function estNewLine(it) { return it ? { item_id: +it.id, name: it.name, unit: it.unit, rate: +it.rate, wastage: +it.wastage, l: '', lu: 'ft', h: '', hu: 'ft', count: 1, note: '' } : { item_id: null, name: '', unit: 'sqft', rate: 0, wastage: 0, l: '', lu: 'ft', h: '', hu: 'ft', count: 1, note: '' }; }
function estRedraw() { const y = window.scrollY; C.est.title = $('#est-title').value; C.est.notes = $('#est-notes').value; C.estKeep = C.est; routes.estimate({ id: C.est.id }).then(() => window.scrollTo(0, y)); }

document.addEventListener('input', e => {
  const t = e.target, tr = t.closest('#est-tbl tr[data-ei]'), E = C.est; if (!E) return;
  if (t.id === 'est-margin') { E.margin_pct = t.value; return estDraw(); }
  if (t.id === 'est-markup') { E.markup_pct = t.value; return estDraw(); }
  if (t.id === 'est-area') { E.area_sqm = t.value; return estDraw(); }
  if (!tr || !t.dataset.ef || ['item', 'unit', 'lu', 'hu'].includes(t.dataset.ef)) return;
  const l = E.lines[+tr.dataset.ei], k = t.dataset.ef;
  if (k === 'l' || k === 'h') { const [v, u] = estParse(t.value, l[k + 'u']); t.style.borderColor = isNaN(v) ? '#dc2626' : ''; if (!isNaN(v)) { l[k] = v; if (u !== l[k + 'u']) { l[k + 'u'] = u; } } }
  else l[k] = t.value;
  estDraw();
});
document.addEventListener('change', e => {
  const t = e.target, E = C.est; if (!E || !document.getElementById('est-tbl')) return;
  if (t.id === 'est-client') { E.client_id = t.value; E.project_id = ''; return estOrders(); }
  if (t.id === 'est-order') { E.project_id = t.value; const o = C.em.orders.find(x => +x.id === +t.value); if (o) { if (o.area_sqm) { E.area_sqm = +o.area_sqm; $('#est-area').value = E.area_sqm; }
      if (!$('#est-title').value) { const c = C.em.clients.find(x => +x.id === +E.client_id); $('#est-title').value = `${c ? c.company + ' — ' : ''}${o.expo || ''}${o.area_sqm ? ' ' + (+o.area_sqm) + ' sq m' : ''}`; } estDraw(); } return; }
  const tr = t.closest('#est-tbl tr[data-ei]'); if (!tr || !t.dataset.ef) return;
  const i = +tr.dataset.ei, l = E.lines[i], k = t.dataset.ef;
  if (k === 'item') { if (t.value === 'custom') { E.lines[i] = { ...estNewLine(null), l: l.l, lu: l.lu, h: l.h, hu: l.hu, count: l.count }; } else { const it = C.em.items.find(x => +x.id === +t.value); if (it) E.lines[i] = { ...estNewLine(it), l: l.l, lu: l.lu, h: l.h, hu: l.hu, count: l.count || 1, note: l.note }; } return estRedraw(); }
  if (k === 'unit') { l.unit = t.value; return estRedraw(); }
  if (k === 'lu' || k === 'hu') { l[k] = t.value; return estDraw(); }
  if (k === 'l' || k === 'h') { const [v, u] = estParse(t.value, l[k + 'u']); if (!isNaN(v)) { l[k] = v; l[k + 'u'] = u; t.value = v; const s = tr.querySelector(`[data-ef=${k}u]`); if (s) s.value = u; } estDraw(); }
});
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-est]'); if (!b) return; const E = C.est; const [m, x] = b.dataset.est.split(':');
  if (m === 'add') { E.lines.push(estNewLine(null)); E.lines[E.lines.length - 1].item_id = null; E.lines[E.lines.length - 1]._pick = 1; return estRedraw(); }
  if (m === 'starter') { const want = /back wall|fascia|platform|carpet|storage|counter|spotlight|installation/i; C.em.items.filter(i => want.test(i.name)).forEach(it => E.lines.push(estNewLine(it))); return estRedraw(); }
  if (m === 'del') { E.lines.splice(+x, 1); return estRedraw(); }
  if (m === 'area') { const l = E.lines[+x]; l.l = +E.area_sqm; l.lu = 'm'; l.h = 1; l.hu = 'm'; return estRedraw(); }
  if (m === 'latest') { E.lines.forEach(l => { const it = C.em.items.find(i => +i.id === +l.item_id); if (it) { l.rate = +it.rate; l.unit = it.unit; } }); toast('Today’s rates applied — press Save to keep them'); return estRedraw(); }
  if (m === 'print') return window.print();
  if (m === 'delete') { if (!confirm('Delete this estimate?')) return; await act(() => api('est_del', { id: E.id }), 'Deleted'); location.hash = '#estimates'; return; }
  if (m === 'save') {
    const body = { id: E.id || undefined, title: $('#est-title').value, client_id: $('#est-client').value, project_id: $('#est-order').value, area_sqm: $('#est-area').value, margin_pct: $('#est-margin').value, markup_pct: $('#est-markup').value, notes: $('#est-notes').value,
      lines: E.lines.filter(l => l.name).map(l => ({ item_id: l.item_id, name: l.name, unit: l.unit, rate: l.rate, wastage: l.wastage, l: l.l, lu: l.lu, h: l.h, hu: l.hu, count: l.count, note: l.note })) };
    const r = await act(() => api('est_save', body), 'Estimate saved').catch(() => null); if (!r) return;
    if (!E.id) location.hash = '#estimate-' + r.id; else refresh();
  }
});

routes.ratecard = async () => {
  if (!asAdmin('estimates')) { location.hash = '#home'; return; }
  const M = await api('est_meta', { all: 1 }); C.rc = M; renderNav('estimates');
  const unset = M.items.filter(i => +i.active && !(+i.rate)).length;
  view().innerHTML = `<div class="head"><div><h1>Rate card</h1><p>Your rate for each stall component — material, labour and finish included. Sales and production estimates use these. Change any rate when market prices move.</p></div>
    <div class="row"><a class="btn ghost" href="#estimates">← Estimates</a></div></div>
   ${unset ? `<div class="alert warn"><b>${unset} item${unset > 1 ? 's' : ''} still at ₹0</b><span class="m">Fill the rates below, or untick “Use” for items you don’t need.</span></div>` : ''}
   <form class="panel" id="rc-form"><div class="row" style="gap:14px;align-items:end;flex-wrap:wrap"><label class="f" style="max-width:220px">Default vendor margin %<input name="margin" type="number" step="any" value="${esc(M.cfg.margin)}"></label><label class="f" style="max-width:220px">Default Zest markup %<input name="markup" type="number" step="any" value="${esc(M.cfg.markup)}"></label>
     <p class="sub" style="margin:0 0 8px">Wastage is added per item (industry practice: boards & laminate ~10%, flooring 10–12%, prints 5%, hired items 0%).</p></div>
    <div class="tw" style="margin-top:10px"><table id="rc-tbl"><tr><th>Use</th><th>Category</th><th style="min-width:260px">Component</th><th>Rate is</th><th class="r">Rate ₹</th><th class="r">Wastage %</th><th>Note</th></tr>
    ${M.items.map(i => rcRow(i, M)).join('')}</table></div>
    <div class="row" style="margin-top:10px"><button type="button" class="btn ghost" id="rc-add">+ Add component</button><button class="btn">Save rate card</button></div></form>`;
  $('#rc-add').onclick = () => $('#rc-tbl').insertAdjacentHTML('beforeend', rcRow({ id: '', category: '', name: '', unit: 'sqft', rate: '', wastage: 10, note: '', active: 1 }, M));
  $('#rc-form').onsubmit = async e => { e.preventDefault();
    const items = [...document.querySelectorAll('#rc-tbl tr[data-rc]')].map(tr => { const g = k => tr.querySelector(`[name=${k}]`); return { id: tr.dataset.rc, active: g('active').checked ? 1 : 0, category: g('category').value, name: g('name').value, unit: g('unit').value, rate: g('rate').value, wastage: g('wastage').value, note: g('note').value }; });
    if (await act(() => api('est_rates_save', { items, margin: e.target.margin.value, markup: e.target.markup.value }), 'Rate card saved').catch(() => null)) refresh(); };
};
function rcRow(i, M) {
  return `<tr data-rc="${i.id}"><td><input type="checkbox" name="active" ${+i.active ? 'checked' : ''}></td><td><input name="category" value="${esc(i.category || '')}" style="width:140px"></td><td><input name="name" value="${esc(i.name)}" placeholder="e.g. Back wall"></td>
    <td><select name="unit">${Object.entries(M.units).map(([k, v]) => `<option value="${k}" ${k === i.unit ? 'selected' : ''}>${v}</option>`).join('')}</select></td>
    <td class="r"><input name="rate" type="number" step="any" min="0" value="${esc(+i.rate ? i.rate : '')}" placeholder="0" style="width:100px;text-align:right${+i.active && !(+i.rate) && i.id ? ';border-color:#f59e0b' : ''}"></td>
    <td class="r"><input name="wastage" type="number" step="any" min="0" max="100" value="${esc(i.wastage)}" style="width:64px;text-align:right"></td><td><input name="note" value="${esc(i.note || '')}" placeholder="e.g. incl. material, labour, painting"></td></tr>`;
}

// delete an order entered by mistake (refused by the server if money is recorded against it)
document.addEventListener('click', async e => { if (!e.target.closest('#p-del')) return;
  const r = parseHash(); if (!confirm('Delete this order? Use this only for an order entered by mistake.\n\nIts quotes, revisions and files are removed too. This cannot be undone.')) return;
  const res = await act(() => api('project_del', { id: r.id }), 'Order deleted').catch(() => null); if (res) location.hash = '#client-' + res.client_id; });
// ===== Auditor: flag an error in the books (with how to correct it); admin sees and closes them =====
const AF_SEV = { high: ['High', '#991b1b', '#fee2e2'], medium: ['Medium', '#8a5a00', '#fff3c4'], low: ['Low', '#1e3a8a', '#e8eefc'] };
const AF_ST = { open: ['Open', '#b45309'], fixed: ['Fixed', '#166534'], noissue: ['Not an issue', '#555'] };
function afButton() {
  if (!isAuditor() || $('#af-fab')) return;
  document.body.insertAdjacentHTML('beforeend', `<button id="af-fab" class="btn" style="position:fixed;right:22px;bottom:110px;z-index:60;box-shadow:0 6px 18px rgba(0,0,0,.2)">🚩 Flag an issue</button>`);
  $('#af-fab').onclick = () => afForm();
}
function afForm() {
  const h1 = $('#view h1'), title = (h1 ? h1.textContent.trim() : document.title).slice(0, 190);
  document.body.insertAdjacentHTML('beforeend', `<div id="af-modal" style="position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:80;display:flex;align-items:center;justify-content:center;padding:14px">
   <form class="panel" id="af-form" style="max-width:640px;width:100%;margin:0;max-height:92vh;overflow:auto"><h2>🚩 Flag an issue for admin</h2>
    <p class="sub" style="margin-top:0">Page: <b>${esc(title)}</b> — the link is attached automatically.</p>
    <div class="grid g3"><label class="f" style="grid-column:span 2">Which entry / voucher / invoice <span class="sub" style="font-weight:400">(number, date, party)</span><input name="ref" placeholder="e.g. JV-0142 · 12 Dec · Hayaat Ali"></label>
     <label class="f">How serious<select name="severity"><option value="high">High — wrong figures / tax</option><option value="medium" selected>Medium</option><option value="low">Low — tidy-up</option></select></label></div>
    <label class="f">What is wrong *<textarea name="problem" rows="4" required placeholder="e.g. Receipt posted to Cash in hand but the client paid by bank (UTR in narration)."></textarea></label>
    <label class="f">How to correct it<textarea name="fix" rows="4" placeholder="Step by step, e.g. 1. Reverse JV-0142. 2. Re-post the receipt to 1100 · Bank - Current A/c with the same date."></textarea></label>
    <div class="row" style="margin-top:10px"><button class="btn">Send to admin</button><button type="button" class="btn link" id="af-x">Cancel</button></div></form></div>`);
  $('#af-x').onclick = () => $('#af-modal').remove();
  $('#af-form').onsubmit = async e => { e.preventDefault(); const o = Object.fromEntries(new FormData(e.target));
    const r = await act(() => api('audit_flag_save', { ...o, page_url: location.href, page_title: title }), 'Sent to admin — thank you').catch(() => null);
    if (r) { $('#af-modal').remove(); B.audit_open = (B.audit_open || 0) + 1; renderNav(parseHash().name); } };
}
routes.auditflags = async () => {
  if (!isAdmin() && !isAuditor()) { location.hash = '#home'; return; }
  const d = await api('audit_flags'); B.audit_open = d.rows.filter(x => x.status === 'open').length; renderNav('auditflags');
  const f = C.aff || 'open', list = d.rows.filter(x => f === 'all' || x.status === f), n = k => d.rows.filter(x => k === 'all' || x.status === k).length;
  view().innerHTML = `<div class="head"><div><h1>${isAdmin() ? 'Auditor flags' : 'My flags'}</h1><p>${isAdmin() ? 'Errors the auditor found in the books, with how to correct them. Fix the entry, then mark it fixed with a short note — the auditor sees your note.' : 'Issues you sent to admin and their replies. Use “🚩 Flag an issue” on any accounts page to add one.'}</p></div>
    ${isAuditor() ? '<div class="row"><button class="btn" id="af-new">🚩 Flag an issue</button></div>' : ''}</div>
   <div class="tabs" style="margin-bottom:12px">${[['open', 'Open'], ['fixed', 'Fixed'], ['noissue', 'Not an issue'], ['all', 'All']].map(([k, l]) => `<a href="#auditflags" data-aff="${k}" class="${f === k ? 'on' : ''}">${l} <span class="sub">${n(k)}</span></a>`).join('')}</div>
   ${list.length ? list.map(x => { const sv = AF_SEV[x.severity] || AF_SEV.medium, st = AF_ST[x.status] || AF_ST.open;
     return `<div class="panel" style="border-left:4px solid ${sv[1]}"><div class="row" style="justify-content:space-between;gap:8px;flex-wrap:wrap">
       <div><span class="pill" style="background:${sv[2]};color:${sv[1]}">${sv[0]}</span> <b>${esc(x.page_title || 'Accounts')}</b>${x.ref ? ` · ${esc(x.ref)}` : ''}</div>
       <div class="sub">${esc(x.by)} · ${fd(x.created_at)} ${String(x.created_at).slice(11, 16)} · <b style="color:${st[1]}">${st[0]}</b></div></div>
      <p style="margin:8px 0 4px;white-space:pre-wrap"><b>Issue:</b> ${esc(x.problem)}</p>
      ${x.fix ? `<p style="margin:4px 0;white-space:pre-wrap"><b>How to correct:</b> ${esc(x.fix)}</p>` : ''}
      ${x.page_url ? `<a class="sub" href="${esc(x.page_url)}">Open the page it is about →</a>` : ''}
      ${x.admin_note || x.status !== 'open' ? `<div class="inset" style="margin-top:8px"><b>Admin:</b> ${esc(x.admin_note || '—')}${x.res_by ? ` <span class="sub">· ${esc(x.res_by)}, ${fd(x.resolved_at)}</span>` : ''}</div>` : ''}
      ${isAdmin() ? `<div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap"><input data-afnote="${x.id}" placeholder="Note to the auditor (what you changed)" value="${esc(x.admin_note || '')}" style="flex:1;min-width:240px">
        ${x.status === 'open' ? `<button class="btn sm" data-afset="${x.id}:fixed">✓ Mark fixed</button><button class="btn ghost sm" data-afset="${x.id}:noissue">Not an issue</button>` : `<button class="btn ghost sm" data-afset="${x.id}:open">Reopen</button>`}</div>` : ''}</div>`; }).join('')
   : `<div class="panel"><p class="sub" style="margin:0">${f === 'open' ? 'No open flags. 👍' : 'Nothing here.'}</p></div>`}`;
  if ($('#af-new')) $('#af-new').onclick = () => afForm();
};
document.addEventListener('click', async e => {
  const t = e.target.closest('[data-aff]'); if (t) { e.preventDefault(); C.aff = t.dataset.aff; return refresh(); }
  const b = e.target.closest('[data-afset]'); if (!b) return; const [id, status] = b.dataset.afset.split(':');
  const note = (document.querySelector(`[data-afnote="${id}"]`) || {}).value || '';
  if (await act(() => api('audit_flag_update', { id, status, admin_note: note }), status === 'fixed' ? 'Marked fixed' : status === 'open' ? 'Reopened' : 'Marked not an issue').catch(() => null)) refresh();
});
setInterval(afButton, 1500);
})();
