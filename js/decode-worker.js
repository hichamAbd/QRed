// Reads barcodes off the main thread with ZXing, and draws QR codes for Make.
// Messages in:  {id, type:'decode', w, h, rgba (ArrayBuffer)}  ->  {id, results:[{text, format, points:[[u,v]...]}]}
//               {id, type:'encode', text}                       ->  {id, size, data (Uint8Array 0/1)} or {id, error}
// Points come back as fractions of the image width and height (0..1).
importScripts('vendor/zxing.js');
const Z = self.ZXing;
const ONE_D = new Set(['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'CODE_128', 'CODE_39', 'CODE_93', 'ITF', 'CODABAR', 'RSS_14', 'RSS_EXPANDED']);
const now = () => performance.now();

// Two readers: a quick one for most passes, and a thorough one ("try harder") used only
// when the quick passes found nothing. Micro QR and MaxiCode are left out: in tests they
// "found" codes in bits of other codes (a Data Matrix read as Micro QR).
const readers = {};
function getReader(hard) {
  const k = hard ? 'hard' : 'quick';
  if (!readers[k]) {
    const F = Z.BarcodeFormat; const hints = new Map();
    hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [F.QR_CODE, F.DATA_MATRIX, F.AZTEC, F.PDF_417, F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E,
      F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR, F.RSS_14, F.RSS_EXPANDED]);
    if (hard) hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const r = new Z.MultiFormatReader(); r.setHints(hints); readers[k] = r;
  }
  return readers[k];
}

function decodeOnce(L, opts) {
  let src = new Z.RGBLuminanceSource(L.lum, L.w, L.h);
  if (opts.invert) src = new Z.InvertedLuminanceSource(src);
  const bin = opts.global ? new Z.GlobalHistogramBinarizer(src) : new Z.HybridBinarizer(src);
  const r = getReader(opts.hard);
  // decodeWithState keeps the reader's settings (decode() without hints would clear them)
  try { return r.decodeWithState(new Z.BinaryBitmap(bin)); } catch (e) { return null; } finally { try { r.reset(); } catch (e) { /* ignore */ } }
}

function toLum(rgba, w, h) {
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return out;
}

// Area-average downscale. Each level knows how to map its points back to the photo (0..1).
function scaled(base, maxSide) {
  const s = Math.min(1, maxSide / Math.max(base.w, base.h));
  if (s >= 0.999) return { ...base };
  const w = Math.max(1, Math.round(base.w * s)); const h = Math.max(1, Math.round(base.h * s));
  const out = new Uint8ClampedArray(w * h); const fx = base.w / w; const fy = base.h / h;
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * fy); const y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * fx); const x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let sum = 0; let n = 0;
      for (let yy = y0; yy < y1; yy++) { const row = yy * base.w; for (let xx = x0; xx < x1; xx++) { sum += base.lum[row + xx]; n++; } }
      out[y * w + x] = sum / n;
    }
  }
  const bm = base.map;
  return { lum: out, w, h, map: (x, y) => bm(x * fx, y * fy) };
}
function crop(base, x0, y0, cw, ch) {
  const out = new Uint8ClampedArray(cw * ch);
  for (let y = 0; y < ch; y++) out.set(base.lum.subarray((y0 + y) * base.w + x0, (y0 + y) * base.w + x0 + cw), y * cw);
  const bm = base.map;
  return { lum: out, w: cw, h: ch, map: (x, y) => bm(x + x0, y + y0) };
}
function rotated(base) {
  // 90 degrees clockwise: new (x, y) = old (y, h - 1 - x)
  const w = base.h; const h = base.w; const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = base.lum[(base.h - 1 - x) * base.w + y];
  const bm = base.map; const bh = base.h;
  return { lum: out, w, h, map: (x, y) => bm(y, bh - 1 - x) };
}

// Paints over a found code so the next pass can find another one.
function mask(L, pts, format) {
  if (!pts.length) return;
  const xs = pts.map((p) => p[0]); const ys = pts.map((p) => p[1]);
  let x0 = Math.min(...xs); let x1 = Math.max(...xs); let y0 = Math.min(...ys); let y1 = Math.max(...ys);
  if (ONE_D.has(format)) {
    const len = Math.max(x1 - x0, y1 - y0, 24);
    if (x1 - x0 >= y1 - y0) { const cy = (y0 + y1) / 2; y0 = cy - len * 0.5; y1 = cy + len * 0.5; x0 -= len * 0.1; x1 += len * 0.1; }
    else { const cx = (x0 + x1) / 2; x0 = cx - len * 0.5; x1 = cx + len * 0.5; y0 -= len * 0.1; y1 += len * 0.1; }
  } else {
    const size = Math.max(x1 - x0, y1 - y0, 12);
    const pad = format === 'QR_CODE' ? size * 0.36 : size * 0.15;
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  }
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(L.w, Math.ceil(x1)); y1 = Math.min(L.h, Math.ceil(y1));
  for (let y = y0; y < y1; y++) L.lum.fill(255, y * L.w + x0, y * L.w + x1);
}

function findAll(L, opts, state) {
  const work = { ...L, lum: L.lum.slice() };
  let repeats = 0;
  for (let k = 0; k < 12 && now() < state.end; k++) {
    const r = decodeOnce(work, opts);
    if (!r) break;
    const format = Z.BarcodeFormat[r.getBarcodeFormat()];
    const pts = (r.getResultPoints() || []).filter(Boolean).map((p) => [p.getX(), p.getY()]);
    const key = format + '\u0000' + r.getText();
    if (!state.keys.has(key)) {
      state.keys.add(key);
      const norm = pts.map(([x, y]) => L.map(x, y));
      state.found.push({ text: r.getText(), format, points: norm });
      // hide it in the full picture too, so the tiles that follow look for other codes
      if (state.base && norm.length) mask(state.base, norm.map(([u, v]) => [u * state.base.w, v * state.base.h]), format);
    } else if (++repeats > 2) break;
    if (!pts.length) break;
    mask(work, pts, format);
  }
}

// Busy patches (lots of sharp light/dark edges) that may hold a code not found yet.
// Found codes are already painted white, so this points at what is left.
function candidates(L, maxN) {
  const { lum, w, h } = L;
  const cs = Math.max(16, Math.round(Math.max(w, h) / 64));
  const gw = Math.ceil(w / cs); const gh = Math.ceil(h / cs);
  const dens = new Float32Array(gw * gh); const cnt = new Float32Array(gw * gh);
  for (let y = 0; y < h - 2; y += 2) {
    const row = y * w; const cy = ((y / cs) | 0) * gw;
    for (let x = 0; x < w - 2; x += 2) {
      const v = lum[row + x]; const c = cy + ((x / cs) | 0);
      cnt[c]++;
      if (Math.abs(v - lum[row + x + 2]) > 48) dens[c]++;
      if (Math.abs(v - lum[row + 2 * w + x]) > 48) dens[c]++;
    }
  }
  const on = new Uint8Array(gw * gh);
  for (let i = 0; i < on.length; i++) on[i] = cnt[i] && dens[i] / cnt[i] > 0.16 ? 1 : 0;
  const seen = new Uint8Array(gw * gh); const boxes = [];
  for (let i = 0; i < on.length; i++) {
    if (!on[i] || seen[i]) continue;
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1, n = 0, score = 0; const stack = [i]; seen[i] = 1;
    while (stack.length) {
      const j = stack.pop(); const x = j % gw; const y = (j / gw) | 0;
      n++; score += dens[j] / cnt[j];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const k of [j - 1, j + 1, j - gw, j + gw]) {
        if (k < 0 || k >= on.length || seen[k] || !on[k]) continue;
        if ((k === j - 1 && x === 0) || (k === j + 1 && x === gw - 1)) continue;
        seen[k] = 1; stack.push(k);
      }
    }
    if (n >= 3) boxes.push({ x0: x0 * cs, y0: y0 * cs, x1: (x1 + 1) * cs, y1: (y1 + 1) * cs, score });
  }
  boxes.sort((a, b) => b.score - a.score);
  return boxes.slice(0, maxN).map((b) => {
    const side = Math.max(b.x1 - b.x0, b.y1 - b.y0) * 1.5 + cs * 2;
    const cx = (b.x0 + b.x1) / 2; const cy = (b.y0 + b.y1) / 2;
    const x = Math.max(0, Math.round(cx - side / 2)); const y = Math.max(0, Math.round(cy - side / 2));
    return { x, y, w: Math.min(w - x, Math.round(side)), h: Math.min(h - y, Math.round(side)) };
  });
}

// Accented letters: many codes hold UTF-8 bytes that get read as Latin-1 ("CafÃ©").
// If the whole text is Latin-1 and its bytes are valid UTF-8, read it as UTF-8.
function fixText(t) {
  if (!/[\u00c2-\u00f4][\u0080-\u00bf]/.test(t) || /[^\u0000-\u00ff]/.test(t)) return t;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(t, (c) => c.charCodeAt(0))); } catch (e) { return t; }
}
const out = (state) => state.found.map((r) => ({ ...r, text: fixText(r.text) }));

// Two phases: the quick passes answer fast; then overlapping tiles look for small
// codes and for more codes in a busy photo (ZXing's Data Matrix and Aztec readers
// look near the middle of the picture, so tiles help them too).
function decode(msg, post) {
  const t0 = now();
  const state = { found: [], keys: new Set(), end: t0 + 8000 };
  const W = msg.w; const H = msg.h;
  const base = { lum: toLum(new Uint8ClampedArray(msg.rgba), W, H), w: W, h: H, map: (x, y) => [x / W, y / H] };
  const L1 = scaled(base, 1280);
  state.base = base;
  findAll(L1, {}, state);
  if (base.w > L1.w * 1.2 || base.h > L1.h * 1.2) findAll(base, {}, state);
  if (!state.found.length) {
    findAll(L1, { global: true }, state);
    if (!state.found.length) findAll(L1, { invert: true }, state);
    if (!state.found.length) findAll(scaled(base, 800), {}, state);
    if (!state.found.length) findAll(rotated(L1), {}, state);
    if (!state.found.length) findAll(L1, { hard: true }, state);
  }
  if (state.found.length) post(out(state), false);
  // Codes still hidden in the photo: look at busy patches first, then at overlapping quarters.
  for (const c of candidates(base, 8)) {
    if (now() > state.end) break;
    if (c.w < 40 || c.h < 40) continue;
    findAll(scaled(crop(base, c.x, c.y, c.w, c.h), 1000), {}, state);
  }
  if (Math.max(base.w, base.h) >= 900 && now() - t0 < 2500) {
    const tw = Math.round(base.w * 0.6); const th = Math.round(base.h * 0.6);
    for (const [fx, fy] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) {
      if (now() > state.end) break;
      findAll(scaled(crop(base, Math.round((base.w - tw) * fx), Math.round((base.h - th) * fy), tw, th), 1100), {}, state);
    }
  }
  return out(state);
}

function encode(text) {
  const hints = new Map();
  // eslint-disable-next-line no-control-regex
  if (/[^\x00-\x7f]/.test(text)) hints.set(Z.EncodeHintType.CHARACTER_SET, 'UTF-8');
  const qr = Z.QRCodeEncoder.encode(text, Z.QRCodeErrorCorrectionLevel.M, hints);
  const m = qr.getMatrix(); const size = m.getWidth();
  const data = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) data[y * size + x] = m.get(x, y) === 1 ? 1 : 0;
  return { size, data };
}

self.onmessage = (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'decode') {
      const results = decode(msg, (partial) => self.postMessage({ id: msg.id, partial: true, results: partial }));
      self.postMessage({ id: msg.id, results });
    }
    else if (msg.type === 'encode') { const r = encode(msg.text); self.postMessage({ id: msg.id, size: r.size, data: r.data }, [r.data.buffer]); }
    else if (msg.type === 'ping') self.postMessage({ id: msg.id, ok: true });
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err && err.message || err), results: [] });
  }
};
