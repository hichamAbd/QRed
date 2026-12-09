// QRed: screens, result sheet, history, Make, install and update buttons.
import { parse, linkify, formatName, isLinear } from './parse.js';
import { scanFile, encodeQR, warmUp } from './scan.js';

const APP_VERSION = 4; // also in version.json and the cache name in sw.js: bump all three together
const LOOK = window.QRED_LOOK || 'ios';
const KEY = 'qred-history';
const MAX_HISTORY = 300;
const SHARE_ICON = LOOK === 'android' ? 'share-android' : 'share-ios';
const $ = (id) => document.getElementById(id);
const root = document.documentElement;

// ---------- tiny DOM helpers (never innerHTML with scanned text) ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs) { const el = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v); return el; }
function icon(name, cls = 'ic') { const s = svg('svg', { class: cls, 'aria-hidden': 'true' }); s.append(svg('use', { href: '#i-' + name })); return s; }
document.querySelectorAll('.ic-share use').forEach((u) => u.setAttribute('href', '#i-' + SHARE_ICON));

// ---------- history ----------
let history = load();
function load() { try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
function save() { try { localStorage.setItem(KEY, JSON.stringify(history.slice(0, MAX_HISTORY))); } catch { /* storage full or blocked */ } }
function addToHistory(text, format, made) {
  history = history.filter((x) => !(x.text === text && x.format === format && !!x.made === !!made));
  const item = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), t: Date.now(), text, format };
  if (made) item.made = 1;
  history.unshift(item);
  history = history.slice(0, MAX_HISTORY);
  save(); renderHistory(); renderLast();
  return item;
}
function removeFromHistory(id) {
  const i = history.findIndex((x) => x.id === id);
  if (i < 0) return;
  const [item] = history.splice(i, 1);
  save(); renderHistory(); renderLast();
  toast('Deleted', 'Undo', () => { history.splice(Math.min(i, history.length), 0, item); save(); renderHistory(); renderLast(); });
}
function when(t) {
  const d = new Date(t); const now = new Date();
  const hm = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 864e5);
  if (diff === 0) return 'Today, ' + hm;
  if (diff === 1) return 'Yesterday, ' + hm;
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ', ' + hm;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

function kicon(p) { return h('span', { class: 'kicon k-' + p.kind }, icon(p.icon)); }
function itemRow(item, onOpen) {
  const p = parse(item.text, item.format, LOOK);
  return h('button', { class: 'row', type: 'button', onclick: onOpen },
    kicon(p),
    h('span', { class: 'row-text' },
      h('span', { class: 'row-title' }, p.title || item.text.slice(0, 80) || p.label),
      h('span', { class: 'row-sub' }, p.label + ' · ' + when(item.t))),
    h('span', { class: 'row-end' }, item.made ? h('span', { class: 'tag' }, 'Made') : null, icon('chevron')));
}

// Swipe left to delete (both looks). A tap still opens the item.
let openSwipe = null;
function swipeable(item) {
  const row = itemRow(item, (e) => { if (row.dataset.swiped) { delete row.dataset.swiped; return; } if (openSwipe) { closeSwipe(); return; } openItem(item); });
  const del = h('button', { class: 'swipe-del', type: 'button', onclick: () => removeFromHistory(item.id) }, 'Delete');
  const wrap = h('div', { class: 'swipe' }, del, row);
  row.style.touchAction = 'pan-y';
  let x0 = 0; let y0 = 0; let dx = 0; let mode = null; let base = 0;
  const set = (x) => { row.style.transform = x ? `translateX(${x}px)` : ''; };
  row.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (openSwipe && openSwipe !== wrap) closeSwipe();
    x0 = e.clientX; y0 = e.clientY; dx = 0; mode = 'wait'; base = openSwipe === wrap ? -96 : 0;
  });
  row.addEventListener('pointermove', (e) => {
    if (!mode) return;
    const mx = e.clientX - x0; const my = e.clientY - y0;
    if (mode === 'wait') {
      if (Math.abs(mx) > 10 && Math.abs(mx) > Math.abs(my) * 1.2) { mode = 'drag'; row.classList.add('is-dragging'); try { row.setPointerCapture(e.pointerId); } catch { /* ignore */ } }
      else if (Math.abs(my) > 10) { mode = null; return; } else return;
    }
    dx = Math.min(0, base + mx); set(Math.max(dx, -wrap.offsetWidth));
  });
  const end = () => {
    if (mode === 'drag') {
      row.classList.remove('is-dragging'); row.dataset.swiped = '1';
      setTimeout(() => delete row.dataset.swiped, 350);
      if (dx < -wrap.offsetWidth * 0.55) { set(-wrap.offsetWidth); setTimeout(() => removeFromHistory(item.id), 180); openSwipe = null; }
      else if (dx < -44) { set(-96); openSwipe = wrap; wrap.close = () => set(0); }
      else { set(0); if (openSwipe === wrap) openSwipe = null; }
    }
    mode = null;
  };
  row.addEventListener('pointerup', end); row.addEventListener('pointercancel', end);
  return wrap;
}
function closeSwipe() { if (openSwipe && openSwipe.close) openSwipe.close(); openSwipe = null; }

function renderHistory() {
  const list = $('history-list'); list.textContent = '';
  const q = $('history-search').value.trim().toLowerCase();
  const items = q ? history.filter((x) => { const p = parse(x.text, x.format, LOOK); return (x.text + ' ' + p.title + ' ' + p.label).toLowerCase().includes(q); }) : history;
  for (const item of items) list.append(swipeable(item));
  $('history-empty').hidden = history.length > 0;
  $('history-nomatch').hidden = !(history.length && q && !items.length);
  $('btn-clear').hidden = !history.length;
  $('history-search-wrap').hidden = history.length < 6 && !q;
}
function renderLast() {
  const last = history.find((x) => !x.made);
  $('last-scan').hidden = !last;
  const list = $('last-scan-list'); list.textContent = '';
  if (last) list.append(h('div', { class: 'swipe' }, itemRow(last, () => openItem(last))));
}
$('history-search').addEventListener('input', renderHistory);
$('btn-clear').addEventListener('click', confirmClear);
$('btn-clear-about').addEventListener('click', () => { closeSheet($('sheet-about')); setTimeout(confirmClear, 300); });
function confirmClear() {
  if (!history.length) { toast('History is already empty'); return; }
  $('confirm-text').textContent = `This deletes ${history.length === 1 ? 'the 1 code' : 'all ' + history.length + ' codes'} in your history from this phone.`;
  $('confirm-yes').onclick = () => {
    const before = history; history = []; save(); renderHistory(); renderLast(); closeSheet($('sheet-confirm'));
    toast('History cleared', 'Undo', () => { history = before; save(); renderHistory(); renderLast(); });
  };
  openSheet($('sheet-confirm'));
}

// ---------- tabs ----------
let activeTab = 'scan'; const scrollPos = {};
function showTab(name) {
  if (name === activeTab) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  scrollPos[activeTab] = window.scrollY;
  activeTab = name;
  for (const s of document.querySelectorAll('.tab')) { const on = s.id === 'tab-' + name; s.hidden = !on; s.classList.toggle('is-active', on); }
  for (const b of document.querySelectorAll('.tab-btn')) { const on = b.dataset.tab === name; b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on); }
  $('navbar-title').textContent = $('tab-' + name).dataset.title;
  closeSwipe();
  if (name === 'history') renderHistory();
  window.scrollTo(0, scrollPos[name] || 0);
  onScroll();
}
document.querySelectorAll('.tab-btn').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
let scrollTick = false;
function onScroll() {
  if (scrollTick) return; scrollTick = true;
  requestAnimationFrame(() => {
    scrollTick = false;
    const title = document.querySelector('.tab.is-active .large-title');
    const bar = $('navbar').offsetHeight;
    root.classList.toggle('is-scrolled', !!title && title.getBoundingClientRect().bottom < bar - 4);
  });
}
window.addEventListener('scroll', onScroll, { passive: true });

// ---------- sheets ----------
const stack = []; let ignorePop = 0;
function openSheet(el) {
  el.hidden = false; void el.offsetHeight; el.classList.add('is-open');
  stack.push(el);
  history_push(el.id);
  document.body.style.overflow = 'hidden';
}
function closeSheet(el, fromPop) {
  const i = stack.indexOf(el);
  if (i < 0) return;
  stack.splice(i, 1);
  el.classList.remove('is-open');
  setTimeout(() => { if (!el.classList.contains('is-open')) { el.hidden = true; if (el.id === 'sheet-result') clearPhoto(); } }, 460);
  if (!fromPop) { ignorePop++; window.history.back(); }
  if (!stack.length && $('fullscreen').hidden) document.body.style.overflow = '';
}
function history_push(id) { try { window.history.pushState({ qred: id }, ''); } catch { /* ignore */ } }
window.addEventListener('popstate', () => {
  if (ignorePop) { ignorePop--; return; }
  if (!$('fullscreen').hidden) { closeFullscreen(true); return; }
  const top = stack[stack.length - 1];
  if (top) closeSheet(top, true);
});
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-close]');
  if (c) { const s = c.closest('.sheet'); if (s) closeSheet(s); }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('fullscreen').hidden) closeFullscreen();
  else if (stack.length) closeSheet(stack[stack.length - 1]);
});

// ---------- toast ----------
let toastTimer = null;
function toast(text, action, onAction) {
  const t = $('toast'); $('toast-text').textContent = text;
  const a = $('toast-action');
  a.hidden = !action; t.classList.toggle('has-action', !!action);
  if (action) { a.textContent = action; a.onclick = () => { t.hidden = true; onAction(); }; }
  t.hidden = false; t.style.animation = 'none'; void t.offsetHeight; t.style.animation = '';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, action ? 5000 : 2200);
}

// ---------- copy and share ----------
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = h('textarea', { readonly: true }); ta.value = text;
    ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.opacity = '0';
    document.body.append(ta); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false; try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove(); return ok;
  }
}
function buzz() { try { navigator.vibrate && navigator.vibrate(12); } catch { /* ignore */ } }
function flash(btn, label) {
  const span = btn.querySelector('span'); const use = btn.querySelector('use');
  const old = span ? span.textContent : ''; const oldIcon = use ? use.getAttribute('href') : '';
  if (span) span.textContent = label; if (use) use.setAttribute('href', '#i-check');
  btn.classList.add('is-done'); buzz();
  clearTimeout(btn._t); btn._t = setTimeout(() => { if (span) span.textContent = old; if (use) use.setAttribute('href', oldIcon); btn.classList.remove('is-done'); }, 1600);
}
async function doCopy(btn, text, label = 'Copied') {
  if (await copyText(text)) { if (btn) flash(btn, label); else toast(label); } else toast('Couldn’t copy. Press and hold the text to copy it.');
}
async function doShare(data) {
  if (navigator.share) { try { await navigator.share(data); } catch { /* cancelled */ } return; }
  await copyText(data.url || data.text || ''); toast('Copied: sharing isn’t available in this browser');
}
function saveFile(f) {
  const url = URL.createObjectURL(new Blob([f.content], { type: f.type + ';charset=utf-8' }));
  const a = h('a', { href: url, download: f.name }); document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------- scanning ----------
$('btn-camera').addEventListener('click', () => $('in-camera').click());
$('btn-photos').addEventListener('click', () => $('in-photos').click());
for (const id of ['in-camera', 'in-photos']) {
  $(id).addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) runScan(f, id === 'in-camera' ? 'camera' : 'photos'); });
}
let photoUrl = null; let scanSeq = 0;
function clearPhoto() { if (photoUrl) { URL.revokeObjectURL(photoUrl); photoUrl = null; } }

async function runScan(file, source) {
  const mySeq = ++scanSeq;
  clearPhoto();
  photoUrl = URL.createObjectURL(file);
  const model = { photo: photoUrl, source, state: 'reading', results: [] };
  renderResult(model);
  if (!$('sheet-result').classList.contains('is-open')) openSheet($('sheet-result'));
  const seen = new Set();
  const take = (list) => {
    const fresh = list.filter((x) => !seen.has(x.format + '\u0000' + x.text));
    for (const x of fresh) seen.add(x.format + '\u0000' + x.text);
    if (!fresh.length) return false;
    model.results.push(...fresh.map((x) => ({ ...x, parsed: parse(x.text, x.format, LOOK) })));
    model.results.sort(readingOrder);
    for (const x of [...fresh].reverse()) addToHistory(x.text, x.format, false);
    return true;
  };
  try {
    const r = await scanFile(file, (partial) => {
      if (mySeq !== scanSeq || !take(partial)) return;
      model.state = 'done'; model.more = true; buzz(); renderResult(model, true);
    });
    if (mySeq !== scanSeq) return;
    const hadAny = model.results.length > 0;
    const added = take(r.results);
    if (!hadAny && added) buzz();
    model.more = false;
    model.state = model.results.length ? 'done' : 'none';
    if (added || !hadAny) renderResult(model, true);
    else { const m = $('result-body').querySelector('.more'); if (m) m.remove(); }
  } catch (e) {
    if (mySeq !== scanSeq) return;
    model.more = false; model.state = model.results.length ? 'done' : e && e.reader ? 'crash' : 'error';
    model.detail = e && e.message ? String(e.message).slice(0, 160) : '';
    renderResult(model, true);
  }
}
// top to bottom, then left to right (codes on about the same line count as one line)
function readingOrder(a, b) {
  const c = (r) => (r.points && r.points.length ? [r.points.reduce((s, p) => s + p[0], 0) / r.points.length, r.points.reduce((s, p) => s + p[1], 0) / r.points.length] : [2, 2]);
  const [ax, ay] = c(a); const [bx, by] = c(b);
  return Math.abs(ay - by) > 0.035 ? ay - by : ax - bx;
}
function openItem(item) {
  clearPhoto();
  renderResult({ state: 'done', results: [{ text: item.text, format: item.format, parsed: parse(item.text, item.format, LOOK) }], item });
  openSheet($('sheet-result'));
}

function photoView(model) {
  const img = h('img', { src: model.photo, alt: 'Your photo' });
  const wrap = h('div', { class: 'photo-wrap' }, img);
  const pts = model.results.filter((r) => r.points && r.points.length);
  if (pts.length) {
    const s = svg('svg', { viewBox: '0 0 1000 1000', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    wrap.append(s);
    const draw = () => {
      const iw = img.naturalWidth || 1; const ih = img.naturalHeight || 1;
      model.results.forEach((r, i) => {
        if (!r.points || !r.points.length) return;
        const poly = outline(r, iw, ih);
        s.append(svg('polygon', { points: poly.map(([x, y]) => `${(x * 1000).toFixed(1)},${(y * 1000).toFixed(1)}`).join(' ') }));
        if (model.results.length > 1) {
          const cx = poly.reduce((a, p) => a + p[0], 0) / poly.length; const cy = poly.reduce((a, p) => a + p[1], 0) / poly.length;
          const b = h('span', { class: 'photo-badge' }, String(i + 1));
          b.style.left = (cx * 100) + '%'; b.style.top = (cy * 100) + '%';
          wrap.append(b);
        }
      });
    };
    if (img.complete && img.naturalWidth) draw(); else img.addEventListener('load', draw, { once: true });
  }
  return h('div', { class: 'photo' }, wrap);
}
// A box around a found code, in 0..1 photo coordinates.
function outline(r, iw, ih) {
  let p = r.points.map(([x, y]) => [x * iw, y * ih]);
  let grow = 1.08;
  if (p.length === 2) {
    const [a, b] = p; const dx = b[0] - a[0]; const dy = b[1] - a[1]; const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len * len * 0.28; const ny = dx / len * len * 0.28;
    p = [[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]];
    grow = 1.1;
  } else if (r.format === 'QR_CODE' && !r.native && p.length >= 3) {
    // ZXing gives the centres of the three corner squares (bottom-left, top-left, top-right)
    const [bl, tl, tr] = p; p = [tl, tr, [tr[0] + bl[0] - tl[0], tr[1] + bl[1] - tl[1]], bl]; grow = 1.42;
  }
  if (p.length > 2) {
    const cx = p.reduce((a, q) => a + q[0], 0) / p.length; const cy = p.reduce((a, q) => a + q[1], 0) / p.length;
    p.sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    p = p.map(([x, y]) => [cx + (x - cx) * grow, cy + (y - cy) * grow]);
  }
  return p.map(([x, y]) => [Math.min(1, Math.max(0, x / iw)), Math.min(1, Math.max(0, y / ih))]);
}

function renderResult(model, keepScroll) {
  const body = $('result-body'); const top = body.scrollTop; body.textContent = '';
  const n = model.results.length;
  const title = model.state === 'reading' ? 'Reading…' : model.state === 'done' ? (n > 1 ? `${n} codes` : model.results[0].parsed.label) : model.state === 'crash' ? 'Something went wrong' : 'No code found';
  $('result-heading').textContent = title;
  if (model.photo) body.append(photoView(model));
  if (model.state === 'reading') {
    body.append(h('div', { class: 'reading', role: 'status' }, h('div', { class: 'spinner' }), 'Looking for codes…'));
  } else if (model.state === 'none' || model.state === 'error' || model.state === 'crash') {
    const head = { none: 'No code found', error: 'This photo couldn’t be opened', crash: 'QRed couldn’t read this photo' }[model.state];
    const tip = { none: 'Try again a little closer, with the code flat, in focus and well lit.', error: 'Try another photo, or take a new one.', crash: 'The reader stopped before it finished. Close QRed completely, open it again and retry.' }[model.state];
    body.append(h('div', { class: 'none-found' },
      h('h3', null, head),
      h('p', null, tip),
      model.state === 'crash' && model.detail ? h('p', { class: 'crash-detail' }, 'Details: ' + model.detail) : null,
      h('div', { class: 'actions-stack' },
        h('button', { class: 'btn btn-primary btn-lg', type: 'button', onclick: () => $('in-camera').click() }, icon('camera'), h('span', null, 'Take another photo')),
        h('button', { class: 'btn btn-tinted btn-lg', type: 'button', onclick: () => $('in-photos').click() }, icon('photo'), h('span', null, 'Choose from Photos')))));
  } else {
    if (n > 1) body.append(h('p', { class: 'found-count' }, `${n} codes found in this photo.`));
    model.results.forEach((r, i) => body.append(resultCard(r.parsed, i, n, model.item)));
    if (model.more) body.append(h('div', { class: 'more', role: 'status' }, h('span', { class: 'spinner spinner-sm' }), 'Looking for more codes in this photo\u2026'));
  }
  body.scrollTop = keepScroll ? top : 0;
}

function resultCard(p, i, n, item) {
  const card = h('article', { class: 'rcard' });
  card.append(h('div', { class: 'rcard-head' },
    n > 1 ? h('span', { class: 'rcard-num' }, String(i + 1)) : null,
    kicon(p),
    h('div', { class: 'rcard-headtext' },
      h('div', { class: 'rcard-kind' }, `${p.label} · ${formatName(p.format)}`),
      p.kind !== 'text' ? h('h3', { class: 'rcard-title' }, p.title) : null)));
  if (p.url) card.append(urlBox(p.url));
  for (const w of p.warnings) card.append(h('div', { class: 'warn' }, icon('warn'), h('span', null, w)));
  if (p.fields.length) card.append(fieldList(p.fields));
  if (p.note) card.append(h('p', { class: 'note' }, p.note));
  if (p.actions.length) card.append(actionList(p.actions));
  const chars = [...p.text].length;
  card.append(h('div', { class: 'tb-label' }, h('span', null, 'Text'), h('span', null, chars === 1 ? '1 character' : `${chars} characters`)));
  card.append(textBox(p.text, isLinear(p.format)));
  const copyBtn = h('button', { class: 'btn btn-tinted', type: 'button' }, icon('copy'), h('span', null, 'Copy'));
  copyBtn.addEventListener('click', () => doCopy(copyBtn, p.text));
  const shareBtn = h('button', { class: 'btn btn-tinted', type: 'button', onclick: () => doShare(p.kind === 'url' ? { url: p.url.href } : { text: p.text }) }, icon(SHARE_ICON), h('span', null, 'Share'));
  card.append(h('div', { class: 'copy-row' }, copyBtn, shareBtn));
  if (item) {
    card.append(h('div', { class: 'delete-row' }, h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { closeSheet($('sheet-result')); setTimeout(() => removeFromHistory(item.id), 250); } }, icon('trash'), h('span', null, 'Delete from history'))));
  }
  return card;
}
function urlBox(u) {
  return h('div', { class: 'urlbox' },
    u.scheme + '://', u.user, h('span', { class: 'u-host' }, u.sub), h('span', { class: 'u-domain' }, u.domain), u.port, u.rest);
}
const isWeb = (href) => /^https?:/i.test(href);
function linkEl(href, cls, ...kids) {
  return h('a', { href, class: cls, target: isWeb(href) ? '_blank' : null, rel: isWeb(href) ? 'noopener noreferrer' : null }, ...kids);
}
function fieldList(fields) {
  const box = h('div', { class: 'fields' });
  for (const f of fields) {
    const value = h('div', { class: 'frow-value' + (f.mono ? ' mono' : '') });
    let shown = !f.secret;
    const paint = () => { value.textContent = ''; value.append(shown ? (f.href ? linkEl(f.href, null, f.value) : f.value) : '•'.repeat(Math.min(12, f.value.length))); };
    paint();
    const btns = h('div', { class: 'frow-btns' });
    if (f.secret) {
      const eye = h('button', { class: 'mini-btn', type: 'button', 'aria-label': 'Show ' + f.label }, icon('eye'));
      eye.addEventListener('click', () => { shown = !shown; paint(); eye.setAttribute('aria-label', (shown ? 'Hide ' : 'Show ') + f.label); });
      btns.append(eye);
    }
    if (f.copy) {
      const c = h('button', { class: 'mini-btn', type: 'button', 'aria-label': 'Copy ' + f.label }, icon('copy'));
      c.addEventListener('click', () => doCopy(c, f.copyValue || f.value));
      btns.append(c);
    }
    box.append(h('div', { class: 'frow' }, h('div', null, h('div', { class: 'frow-label' }, f.label), value), btns));
  }
  return box;
}
function actionList(actions) {
  const box = h('div', { class: 'ractions' });
  actions.forEach((a, i) => {
    const cls = 'btn ' + (a.primary || (i === 0 && !actions.some((x) => x.primary)) ? 'btn-primary' : 'btn-tinted btn-sm');
    const kids = [icon(a.icon || 'external'), h('span', null, a.label)];
    if (a.href) box.append(linkEl(a.href, cls, ...kids));
    else if (a.copy !== undefined) { const b = h('button', { class: cls, type: 'button' }, ...kids); b.addEventListener('click', () => doCopy(b, a.copy)); box.append(b); }
    else if (a.file) box.append(h('button', { class: cls, type: 'button', onclick: () => saveFile(a.file) }, ...kids));
  });
  return box;
}
function textBox(text, barcode) {
  const pre = h('div', { class: 'textbox', tabindex: '0' });
  // in a 1D barcode a run of digits is a number, not a phone number
  for (const seg of linkify(text, { noPhones: barcode })) {
    if (seg.t === 'text') {
      // show invisible control characters (GS1 separators) as a small symbol
      const parts = seg.v.split(/([\x00-\x08\x0b-\x1f])/);
      for (const part of parts) {
        if (!part) continue;
        if (/^[\x00-\x08\x0b-\x1f]$/.test(part)) pre.append(h('span', { class: 'ctl', title: 'Separator' }, String.fromCharCode(0x2400 + part.charCodeAt(0))));
        else pre.append(part);
      }
    } else pre.append(linkEl(seg.href, null, seg.v));
  }
  return pre;
}

// ---------- Make ----------
let makeMode = 'text'; let current = null; let makeTimer = null; let makeSeq = 0;
document.querySelectorAll('.segmented button').forEach((b) => b.addEventListener('click', () => {
  makeMode = b.dataset.mode;
  document.querySelectorAll('.segmented button').forEach((x) => x.setAttribute('aria-selected', x === b));
  $('make-text-card').hidden = makeMode !== 'text'; $('make-wifi-card').hidden = makeMode !== 'wifi';
  scheduleMake(0);
}));
for (const id of ['make-text', 'wifi-ssid', 'wifi-pass', 'wifi-sec', 'wifi-hidden']) {
  $(id).addEventListener('input', () => scheduleMake());
  $(id).addEventListener('change', () => scheduleMake());
}
$('make-text').addEventListener('input', () => { const t = $('make-text'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + 'px'; });
const wifiEsc = (s) => s.replace(/([\\;,:"])/g, '\\$1');
function payload() {
  if (makeMode === 'text') { const t = $('make-text').value; return t.trim() ? { text: t.replace(/\s+$/, ''), caption: t.trim() } : null; }
  const ssid = $('wifi-ssid').value; if (!ssid) return null;
  const sec = $('wifi-sec').value; const pass = $('wifi-pass').value;
  const text = `WIFI:T:${sec};S:${wifiEsc(ssid)};${sec !== 'nopass' ? `P:${wifiEsc(pass)};` : ''}${$('wifi-hidden').checked ? 'H:true;' : ''};`;
  return { text, caption: 'Wi-Fi: ' + ssid, ssid };
}
function scheduleMake(delay = 140) { clearTimeout(makeTimer); makeTimer = setTimeout(updateMake, delay); }
async function updateMake() {
  const p = payload(); const seq = ++makeSeq;
  const hint = $('qr-hint'); hint.classList.remove('is-error');
  const setReady = (on) => { $('btn-make-share').disabled = !on; $('btn-make-full').disabled = !on; };
  if (!p) {
    current = null; setReady(false); $('qr-card').classList.add('is-empty'); drawPlaceholder();
    hint.textContent = makeMode === 'wifi' ? 'Type the network name to make a code.' : 'Type something to make a code.';
    return;
  }
  const r = await encodeQR(p.text);
  if (seq !== makeSeq) return;
  if (r.error) {
    current = null; setReady(false); $('qr-card').classList.add('is-empty');
    hint.textContent = 'Too long for one QR code. Shorten the text.'; hint.classList.add('is-error');
    return;
  }
  current = { ...p, size: r.size, data: r.data };
  drawQR($('qr-svg'), current, 2);
  $('qr-card').classList.remove('is-empty'); setReady(true);
  const chars = [...p.text].length;
  hint.textContent = makeMode === 'wifi' ? `Point a phone’s camera at it to join “${p.ssid}”.` : `${chars} ${chars === 1 ? 'character' : 'characters'}`;
}
function qrPath(q) {
  let d = '';
  for (let y = 0; y < q.size; y++) {
    let x = 0;
    while (x < q.size) {
      if (q.data[y * q.size + x]) { let e = x; while (e < q.size && q.data[y * q.size + e]) e++; d += `M${x} ${y}h${e - x}v1h-${e - x}z`; x = e; } else x++;
    }
  }
  return d;
}
function drawQR(el, q, quiet) {
  el.setAttribute('viewBox', `${-quiet} ${-quiet} ${q.size + quiet * 2} ${q.size + quiet * 2}`);
  el.textContent = ''; el.append(svg('path', { d: qrPath(q) }));
}
function drawPlaceholder() {
  // a faint made-up code so the empty card reads as "a code goes here"
  const size = 25; const data = new Uint8Array(size * size);
  let s = 7;
  for (let i = 0; i < data.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; data[i] = (s >> 16) & 1; }
  const finder = (ox, oy) => {
    for (let y = -1; y <= 7; y++) for (let x = -1; x <= 7; x++) {
      const X = ox + x; const Y = oy + y;
      if (X < 0 || Y < 0 || X >= size || Y >= size) continue;
      const inside = x >= 0 && x <= 6 && y >= 0 && y <= 6;
      data[Y * size + X] = (inside && (x === 0 || y === 0 || x === 6 || y === 6)) || (x >= 2 && x <= 4 && y >= 2 && y <= 4) ? 1 : 0;
    }
  };
  finder(0, 0); finder(size - 7, 0); finder(0, size - 7);
  drawQR($('qr-svg'), { size, data }, 2);
}
async function qrPng(q) {
  const quiet = 4; const n = q.size + quiet * 2; const scale = Math.max(4, Math.floor(1200 / n));
  const c = document.createElement('canvas'); c.width = c.height = n * scale;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.fillStyle = '#000';
  for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) if (q.data[y * q.size + x]) ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
  return new Promise((res) => c.toBlob(res, 'image/png'));
}
$('btn-make-share').addEventListener('click', async () => {
  if (!current) return;
  const q = current;
  addToHistory(q.text, 'QR_CODE', true);
  const blob = await qrPng(q);
  const file = new File([blob], 'QR code.png', { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch { /* cancelled */ } return; }
  saveFile({ content: blob, name: 'QR code.png', type: 'image/png' });
});
$('btn-make-full').addEventListener('click', () => {
  if (!current) return;
  addToHistory(current.text, 'QR_CODE', true);
  drawQR($('fs-svg'), current, 4);
  $('fs-text').textContent = current.caption;
  $('fullscreen').hidden = false; document.body.style.overflow = 'hidden';
  history_push('fullscreen');
});
function closeFullscreen(fromPop) {
  if ($('fullscreen').hidden) return;
  $('fullscreen').hidden = true;
  if (!stack.length) document.body.style.overflow = '';
  if (!fromPop) { ignorePop++; window.history.back(); }
}
$('fs-close').addEventListener('click', () => closeFullscreen());

// ---------- about and updates ----------
$('btn-about').addEventListener('click', () => { $('update-status').hidden = true; openSheet($('sheet-about')); });
$('about-version').textContent = 'Version ' + APP_VERSION;
let updating = false;
$('btn-update').addEventListener('click', checkUpdates);
async function checkUpdates() {
  const st = $('update-status'); st.hidden = false; st.textContent = 'Checking…';
  let info;
  try {
    const r = await fetch('version.json', { cache: 'no-store' });
    if (!r.ok) throw new Error('http');
    info = await r.json();
  } catch {
    st.textContent = 'You’re offline. Try again when you’re connected.'; return;
  }
  st.textContent = '';
  if (!(info.version > APP_VERSION)) { st.append(`You have the latest version (${APP_VERSION}).`); return; }
  const btn = h('button', { class: 'btn btn-primary', type: 'button', onclick: applyUpdate }, 'Update');
  st.append(h('strong', null, `Version ${info.version} is available.`), info.notes ? ' ' + info.notes : '', btn);
}
async function applyUpdate() {
  const st = $('update-status'); st.textContent = 'Updating…';
  updating = true;
  const reg = navigator.serviceWorker && await navigator.serviceWorker.getRegistration();
  if (!reg) { location.reload(); return; }
  try { await reg.update(); } catch { st.textContent = 'You’re offline. Try again when you’re connected.'; updating = false; return; }
  const sw = reg.waiting || reg.installing;
  if (!sw) { location.reload(); return; }
  const go = () => sw.postMessage('skipWaiting');
  if (sw.state === 'installed') go();
  else sw.addEventListener('statechange', () => { if (sw.state === 'installed') go(); });
  setTimeout(() => location.reload(), 8000);
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (updating) location.reload(); });
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}

// ---------- add to home screen ----------
let installPrompt = null; let installed = false;
const isStandalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
function updateInstall() { $('btn-install').hidden = isStandalone() || installed; }
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; updateInstall(); });
window.addEventListener('appinstalled', () => { installPrompt = null; installed = true; updateInstall(); });
$('btn-install').addEventListener('click', async () => {
  if (installPrompt) {
    installPrompt.prompt();
    try { const c = await installPrompt.userChoice; if (c.outcome === 'accepted') { installed = true; updateInstall(); } } catch { /* ignore */ }
    installPrompt = null; return;
  }
  renderInstall(); openSheet($('sheet-install'));
});
const glyph = (name) => h('span', { class: 'glyph' }, icon(name));
function renderInstall() {
  const b = $('install-body'); b.textContent = '';
  const ua = navigator.userAgent;
  if (root.classList.contains('is-ios-device') || (LOOK === 'ios' && /Mac/.test(ua) && navigator.maxTouchPoints > 1)) {
    b.append(h('ol', { class: 'steps' },
      h('li', null, h('span', null, 'Tap the ', glyph('dots'), ' button next to the address bar.')),
      h('li', null, h('span', null, 'Tap ', h('b', null, 'Share'), ' ', glyph('share-ios'), '.')),
      h('li', null, h('span', null, 'Scroll down and tap ', h('b', null, 'Add to Home Screen'), ' ', glyph('plus-square'), '.')),
      h('li', null, h('span', null, 'Leave ', h('b', null, 'Open as Web App'), ' on, then tap ', h('b', null, 'Add'), '.'))));
    const copy = h('button', { class: 'btn btn-tinted', type: 'button' }, icon('copy'), h('span', null, 'Copy link'));
    copy.addEventListener('click', () => doCopy(copy, location.href.split('?')[0]));
    b.append(h('div', { class: 'install-foot' }, 'Don’t see Share? Open this page in Safari.', copy));
  } else if (/SamsungBrowser/.test(ua)) {
    b.append(h('ol', { class: 'steps' },
      h('li', null, h('span', null, 'Tap the menu ', glyph('menu'), ' at the bottom.')),
      h('li', null, h('span', null, 'Tap ', h('b', null, 'Add page to'), '.')),
      h('li', null, h('span', null, 'Tap ', h('b', null, 'Home screen'), ', then ', h('b', null, 'Add'), '.'))));
  } else if (/Android/.test(ua)) {
    b.append(h('ol', { class: 'steps' },
      h('li', null, h('span', null, 'Tap ', glyph('kebab'), ' at the top right.')),
      h('li', null, h('span', null, 'Tap ', h('b', null, 'Add to home screen'), ' or ', h('b', null, 'Install app'), '.')),
      h('li', null, h('span', null, 'Tap ', h('b', null, 'Install'), '.'))));
  } else {
    b.append(h('ol', { class: 'steps' },
      h('li', null, h('span', null, 'In Chrome or Edge, click the install icon at the right of the address bar.')),
      h('li', null, h('span', null, 'In Safari on a Mac, choose ', h('b', null, 'File'), ', then ', h('b', null, 'Add to Dock'), '.'))));
  }
}

// ---------- start ----------
renderHistory(); renderLast(); updateInstall(); updateMake(); onScroll();
if ('requestIdleCallback' in window) requestIdleCallback(() => warmUp(), { timeout: 2500 }); else setTimeout(warmUp, 1200);
window.QRED = { version: APP_VERSION, look: LOOK, reader: warmUp }; // for tests
