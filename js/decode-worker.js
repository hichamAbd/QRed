// Reads barcodes off the main thread with zxing-cpp (WebAssembly) and ZXing-js (plus QRed's
// own readers for the kinds ZXing doesn't know), and draws QR codes for Make.
// Messages in:  {id, type:'decode', w, h, rgba (ArrayBuffer)}  ->  {id, partial?, results:[{text, format, points:[[u,v]...], via}]}
//               {id, type:'encode', text}                       ->  {id, size, data (Uint8Array 0/1)} or {id, error}
//               {id, type:'ping'}                               ->  {id, ok, cpp (zxing-cpp runs)}
// Points come back as fractions of the image width and height (0..1).
importScripts('vendor/zxing.js', 'extra-readers.js', 'qr-rescue.js');
const Z = self.ZXing;
const X = self.QRedExtra;
const ONE_D = new Set(['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'CODE_128', 'CODE_39', 'CODE_93', 'ITF', 'CODABAR', 'RSS_14', 'RSS_EXPANDED',
  'CODE_11', 'MSI', 'PLESSEY', 'INDUSTRIAL_25', 'IATA_25', 'POSTNET', 'RM4SCC', 'KIX', 'AUSPOST']);
const now = () => performance.now();

// ---------- zxing-cpp (WebAssembly) ----------
// The C++ ZXing (github.com/zxing-cpp/zxing-cpp, Apache 2.0) built for WebAssembly
// (vendor/zxing-cpp.wasm, see vendor/README.md): better finders than the JavaScript port,
// and fast. It reads first; ZXing-js and QRed's own readers then look for what it missed.
// If the phone can't run it, everything works as before with the JavaScript readers.
const CPP_FORMATS = 'QRCodeModel1,QRCodeModel2,DataMatrix,AztecCode,PDF417,CompactPDF417,MaxiCode,EAN13,EAN8,UPCA,UPCE,ISBN,Code128,Code39,Code93,ITF,Codabar,DataBar,DataBarExp,DataBarLtd';
const CPP = { mod: null, ex: null, fails: 0 };
const cppReady = (async () => {
  try {
    if (typeof WebAssembly !== 'object') return;
    const bytes = self.QRED_WASM || await (await fetch('vendor/zxing-cpp.wasm')).arrayBuffer();
    CPP.mod = await WebAssembly.compile(bytes);
    cppStart();
  } catch (e) { CPP.mod = null; CPP.ex = null; }
})();
function cppStart() {
  const wasi = { fd_close: () => 0, fd_seek: () => 0, fd_write: () => 0, poll_oneoff: () => 0, proc_exit: () => { throw new Error('exit'); } };
  const inst = new WebAssembly.Instance(CPP.mod, { wasi_snapshot_preview1: new Proxy(wasi, { get: (t, k) => t[k] || (() => 0) }) });
  inst.exports._initialize();
  CPP.ex = inst.exports;
}
function cppName(f) {
  if (f.startsWith('QR Code')) return 'QR_CODE';
  if (f === 'Data Matrix') return 'DATA_MATRIX';
  if (f.startsWith('Aztec')) return 'AZTEC';
  if (f.includes('PDF417')) return 'PDF_417';
  if (f === 'MaxiCode') return 'MAXICODE';
  if (f === 'EAN-13' || f === 'ISBN') return 'EAN_13';
  if (f === 'EAN-8') return 'EAN_8';
  if (f === 'UPC-A') return 'UPC_A';
  if (f === 'UPC-E') return 'UPC_E';
  if (f.startsWith('Code 128')) return 'CODE_128';
  if (f.startsWith('Code 39') || f === 'Code 32' || f === 'Pharmazentralnummer') return 'CODE_39';
  if (f === 'Code 93') return 'CODE_93';
  if (f.startsWith('ITF')) return 'ITF';
  if (f === 'Codabar') return 'CODABAR';
  if (f.startsWith('DataBar Exp')) return 'RSS_EXPANDED';
  if (f.startsWith('DataBar')) return 'RSS_14';
  return null;
}
// Same text conventions as the JavaScript readers, so the result cards don't change.
function cppResult(r) {
  let format = cppName(r.f); let text = r.t;
  if (!format) return null;
  if (format === 'EAN_13' && text.length === 13 && text[0] === '0') { format = 'UPC_A'; text = text.slice(1); }
  else if (format === 'UPC_E') text = r.e || (/^0\d{12}$/.test(text) ? text.slice(1) : text); // the 8 digits printed under it
  else if (format === 'RSS_14' && /^01\d{14}$/.test(text)) text = text.slice(2);
  else if (format === 'RSS_EXPANDED' && r.h) text = r.h;
  const pts = []; for (let i = 0; i < 8; i += 2) pts.push([r.p[i], r.p[i + 1]]);
  return { text, format, pts };
}
// Reads a luminance image with zxing-cpp. flags: 1 try harder, 2 turned, 4 inverted, 8 smaller copies, 32 denoise
function cppRead(L, flags, formats) {
  if (!CPP.ex) return null;
  const E = CPP.ex; const n = L.w * L.h;
  try {
    const p = E.zx_malloc(n); new Uint8Array(E.memory.buffer, p, n).set(L.lum);
    const fs = new TextEncoder().encode((formats || CPP_FORMATS) + '\0'); const fp = E.zx_malloc(fs.length);
    new Uint8Array(E.memory.buffer, fp, fs.length).set(fs);
    const rp = E.zx_read(p, L.w, L.h, flags, 0, fp);
    const m = new Uint8Array(E.memory.buffer); let e = rp; while (m[e]) e++;
    const json = new TextDecoder().decode(m.subarray(rp, e));
    E.zx_free(p); E.zx_free(fp);
    const r = JSON.parse(json);
    return Array.isArray(r) ? r.map(cppResult).filter(Boolean) : [];
  } catch (err) {
    // a crash inside the module: start a fresh copy (or give up on it after a few)
    CPP.ex = null;
    if (++CPP.fails < 4) try { cppStart(); } catch (e2) { CPP.ex = null; }
    return null;
  }
}
// Records what zxing-cpp found in L; returns how many were new.
function cppFind(L, flags, state, formats) {
  const t = now(); const res = cppRead(L, flags, formats); let added = 0;
  for (const r of res || []) if (record(state, r.text, r.format, r.pts, L, true)) added++;
  stat('cpp', t, added);
  return added;
}

// Readers: a quick one for most passes, a thorough one ("try harder") as a last resort,
// and a MaxiCode one used only on single patches. Micro QR is left out: in tests it
// "found" codes in bits of other codes (a Data Matrix read as Micro QR).
const readers = {};
function getReader(kind) {
  const k = kind || 'quick';
  if (!readers[k]) {
    const F = Z.BarcodeFormat; const hints = new Map();
    // UPC-E (weak check digit) only on patches that look like rows of bars: on a whole
    // photo it can "find" one in noise. PDF417 sits with both families (it looks like bars).
    const LIN = [F.EAN_13, F.EAN_8, F.UPC_A, F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR, F.RSS_14, F.RSS_EXPANDED];
    const MAT = [F.QR_CODE, F.DATA_MATRIX, F.AZTEC, F.PDF_417];
    if (k === 'maxi') { hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [F.MAXICODE]); hints.set(Z.DecodeHintType.PURE_BARCODE, true); }
    else hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, k === 'lin' || k === 'hardlin' ? [...LIN, F.UPC_E, F.PDF_417] : k === 'mat' ? MAT : [...MAT, ...LIN]);
    if (k === 'hard' || k === 'hardlin') hints.set(Z.DecodeHintType.TRY_HARDER, true);
    const r = new Z.MultiFormatReader(); r.setHints(hints); readers[k] = r;
  }
  return readers[k];
}

function decodeOnce(L, opts) {
  let src = new Z.RGBLuminanceSource(L.lum, L.w, L.h);
  if (opts.invert) src = new Z.InvertedLuminanceSource(src);
  const bin = opts.global ? new Z.GlobalHistogramBinarizer(src) : new Z.HybridBinarizer(src);
  const r = getReader(opts.hard ? (opts.only === 'lin' ? 'hardlin' : 'hard') : opts.maxi ? 'maxi' : opts.only || 'quick');
  // decodeWithState keeps the reader's settings (decode() without hints would clear them)
  try { return r.decodeWithState(new Z.BinaryBitmap(bin)); } catch (e) { return null; } finally { try { r.reset(); } catch (e) { /* ignore */ } }
}

function toLum(rgba, w, h) {
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  return out;
}

// Area-average downscale (rows, then columns: each source pixel read twice). Each level
// knows how to map its points back to the photo (0..1).
function scaled(base, maxSide) {
  const s = Math.min(1, maxSide / Math.max(base.w, base.h));
  if (s >= 0.999) return { ...base };
  const w = Math.max(1, Math.round(base.w * s)); const h = Math.max(1, Math.round(base.h * s));
  const fx = base.w / w; const fy = base.h / h; const src = base.lum; const bw = base.w;
  const xa = new Int32Array(w); const xb = new Int32Array(w);
  for (let x = 0; x < w; x++) { xa[x] = Math.floor(x * fx); xb[x] = Math.max(xa[x] + 1, Math.min(bw, Math.floor((x + 1) * fx))); }
  const tmp = new Float32Array(w * base.h);
  for (let y = 0; y < base.h; y++) {
    const row = y * bw; const o = y * w;
    for (let x = 0; x < w; x++) { let t = 0; const b = xb[x]; for (let xx = xa[x]; xx < b; xx++) t += src[row + xx]; tmp[o + x] = t / (b - xa[x]); }
  }
  const out = new Uint8ClampedArray(w * h); const acc = new Float32Array(w);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * fy); const y1 = Math.max(y0 + 1, Math.min(base.h, Math.floor((y + 1) * fy)));
    acc.fill(0);
    for (let yy = y0; yy < y1; yy++) { const r = yy * w; for (let x = 0; x < w; x++) acc[x] += tmp[r + x]; }
    const n = y1 - y0; const o = y * w;
    for (let x = 0; x < w; x++) out[o + x] = acc[x] / n;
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

// Bilinear enlargement, for small codes (a module needs 2 or more pixels).
function enlarged(base, f) {
  if (f <= 1.01) return base;
  const w = Math.round(base.w * f); const h = Math.round(base.h * f); const out = new Uint8ClampedArray(w * h);
  const sx = (base.w - 1) / Math.max(1, w - 1); const sy = (base.h - 1) / Math.max(1, h - 1);
  for (let y = 0; y < h; y++) {
    const fy = y * sy; const y0 = Math.floor(fy); const y1 = Math.min(base.h - 1, y0 + 1); const ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = x * sx; const x0 = Math.floor(fx); const x1 = Math.min(base.w - 1, x0 + 1); const tx = fx - x0;
      const a = base.lum[y0 * base.w + x0]; const b = base.lum[y0 * base.w + x1]; const c = base.lum[y1 * base.w + x0]; const d = base.lum[y1 * base.w + x1];
      out[y * w + x] = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }
  }
  const bm = base.map;
  return { lum: out, w, h, map: (x, y) => bm(x * sx, y * sy) };
}
// A patch at a readable size: small patches are enlarged, big ones shrunk. "isolate"
// blanks everything outside the patch's own content, giving a code at its edge the
// quiet space ZXing wants even when a neighbour sits close by.
function patch(base, r, isolate) {
  const c = crop(base, r.x, r.y, r.w, r.h);
  if (isolate && r.inner) {
    const [ix0, iy0, ix1, iy1] = r.inner.map((v, i) => v - (i % 2 ? r.y : r.x));
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) if (x < ix0 || x >= ix1 || y < iy0 || y >= iy1) c.lum[y * c.w + x] = 255;
  }
  // size by the content (not by the quiet margin around it)
  const side = r.inner ? Math.max(r.inner[2] - r.inner[0], r.inner[3] - r.inner[1]) : Math.max(c.w, c.h);
  const f = Math.min(3.5, 600 / side, 1400 / Math.max(c.w, c.h));
  return f < 1 ? scaled(c, Math.max(c.w, c.h) * f) : enlarged(c, f);
}

// Sharper bars (blurry small 1D codes): each pixel pushed away from its left and right neighbours.
function sharpened(L) {
  const o = new Uint8ClampedArray(L.lum.length);
  for (let y = 0; y < L.h; y++) for (let x = 0; x < L.w; x++) {
    const i = y * L.w + x; const v = L.lum[i];
    o[i] = 2 * v - ((x > 0 ? L.lum[i - 1] : v) + (x < L.w - 1 ? L.lum[i + 1] : v)) / 2;
  }
  return { ...L, lum: o };
}
const thresholded = (L, t) => ({ ...L, lum: L.lum.map((v) => (v < t ? 0 : 255)) });
const inverted = (L) => ({ ...L, lum: L.lum.map((v) => 255 - v) });
self.QRedScaled = (L, m) => scaled(L, m); // for qr-rescue.js

// Box blur, three times (close to a Gaussian); edges repeat. Columns are summed row by
// row (running totals per column), which keeps memory access in order.
function blurred(src, w, h, r) {
  const n = 2 * r + 1; let a = Float32Array.from(src); let b = new Float32Array(src.length);
  const ix = new Int32Array(w + n + 1); for (let i = 0; i < ix.length; i++) ix[i] = Math.min(w - 1, Math.max(0, i - r - 1));
  const iy = new Int32Array(h + n + 1); for (let i = 0; i < iy.length; i++) iy[i] = Math.min(h - 1, Math.max(0, i - r - 1)) * w;
  const acc = new Float32Array(w);
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < h; y++) {
      const row = y * w; let t = 0;
      for (let k = 1; k <= n; k++) t += a[row + ix[k]];
      for (let x = 0; x < w; x++) { b[row + x] = t / n; t += a[row + ix[x + n + 1]] - a[row + ix[x + 1]]; }
    }
    acc.fill(0);
    for (let k = 1; k <= n; k++) { const row = iy[k]; for (let x = 0; x < w; x++) acc[x] += b[row + x]; }
    for (let y = 0; y < h; y++) {
      const row = y * w; const add = iy[y + n + 1]; const sub = iy[y + 1];
      for (let x = 0; x < w; x++) { a[row + x] = acc[x] / n; acc[x] += b[add + x] - b[sub + x]; }
    }
  }
  return a;
}
// Light evened out: each pixel placed between the darkest and brightest around it
// (shadows across a code, glare, grey on grey). Worked out on 4x4 blocks (brightest and
// darkest of each, so fine bars survive), spread over about r pixels, then smoothed.
function evened(L, r) {
  const B = 4; const W = L.w; const H = L.h; const lum = L.lum;
  const gw = Math.ceil(W / B); const gh = Math.ceil(H / B);
  const bmax = new Uint8Array(gw * gh); const bmin = new Uint8Array(gw * gh).fill(255);
  for (let y = 0; y < H; y++) {
    const row = (y >> 2) * gw; const off = y * W;
    for (let x = 0; x < W; x++) {
      const v = lum[off + x]; const k = row + (x >> 2);
      if (v > bmax[k]) bmax[k] = v;
      if (v < bmin[k]) bmin[k] = v;
    }
  }
  const rr = Math.max(1, Math.round(r / B));
  const spreadMax = (src) => {
    const t = new Uint8Array(src.length); const o = new Uint8Array(src.length);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      let m = 0; const e = Math.min(gw - 1, x + rr);
      for (let d = Math.max(0, x - rr); d <= e; d++) { const v = src[y * gw + d]; if (v > m) m = v; }
      t[y * gw + x] = m;
    }
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      let m = 0; const e = Math.min(gh - 1, y + rr);
      for (let d = Math.max(0, y - rr); d <= e; d++) { const v = t[d * gw + x]; if (v > m) m = v; }
      o[y * gw + x] = m;
    }
    return blurred(o, gw, gh, Math.max(1, rr >> 1));
  };
  const inv = (a) => a.map((v) => 255 - v);
  const hi = spreadMax(bmax); const loInv = spreadMax(inv(bmin)); // darkest = brightest of the inverse
  // bilinear back to full size, with per-column tables
  const x0s = new Int32Array(W); const x1s = new Int32Array(W); const txs = new Float32Array(W);
  for (let x = 0; x < W; x++) { const fx = Math.min(gw - 1, Math.max(0, x / B - 0.5)); x0s[x] = fx | 0; x1s[x] = Math.min(gw - 1, (fx | 0) + 1); txs[x] = fx - (fx | 0); }
  const o = new Uint8ClampedArray(lum.length);
  for (let y = 0; y < H; y++) {
    const fy = Math.min(gh - 1, Math.max(0, y / B - 0.5)); const y0 = fy | 0; const ty = fy - y0;
    const a = y0 * gw; const c = Math.min(gh - 1, y0 + 1) * gw; const off = y * W;
    for (let x = 0; x < W; x++) {
      const x0 = x0s[x]; const x1 = x1s[x]; const tx = txs[x];
      const hv = (hi[a + x0] + (hi[a + x1] - hi[a + x0]) * tx) * (1 - ty) + (hi[c + x0] + (hi[c + x1] - hi[c + x0]) * tx) * ty;
      const lv = 255 - ((loInv[a + x0] + (loInv[a + x1] - loInv[a + x0]) * tx) * (1 - ty) + (loInv[c + x0] + (loInv[c + x1] - loInv[c + x0]) * tx) * ty);
      const d = hv - lv; o[off + x] = d < 12 ? 255 : (255 * (lum[off + x] - lv)) / d;
    }
  }
  return { ...L, lum: o };
}
// Sharper copy (blurry photos): the difference from a blurred copy, added back 1.5 times.
function unsharp(L, r) {
  const b = blurred(L.lum, L.w, L.h, r); const o = new Uint8ClampedArray(L.lum.length);
  for (let i = 0; i < o.length; i++) o[i] = L.lum[i] + 1.5 * (L.lum[i] - b[i]);
  return { ...L, lum: o };
}

// Paints over a found code so the next pass can find another one.
function mask(L, pts, format, grow = 1) {
  if (!pts.length) return;
  const xs = pts.map((p) => p[0]); const ys = pts.map((p) => p[1]);
  let x0 = Math.min(...xs); let x1 = Math.max(...xs); let y0 = Math.min(...ys); let y1 = Math.max(...ys);
  if (pts.length === 2 && ONE_D.has(format)) {
    // a 1D result only gives two points on one row: paint a band about as tall as such
    // codes usually are (not more, or a close neighbour above or below goes too)
    const len = Math.max(x1 - x0, y1 - y0, 24);
    const b = 0.2 * grow;
    if (x1 - x0 >= y1 - y0) { const cy = (y0 + y1) / 2; y0 = cy - len * b; y1 = cy + len * b; x0 -= len * 0.05; x1 += len * 0.05; }
    else { const cx = (x0 + x1) / 2; x0 = cx - len * b; x1 = cx + len * b; y0 -= len * 0.05; y1 += len * 0.05; }
  } else {
    // QR points are the centres of its corner squares, 3.5 modules in from the edge
    const size = Math.max(x1 - x0, y1 - y0, 12);
    // ('corners': zxing-cpp gives the code's own corners, so only its quiet space is added)
    const pad = (format === 'QR_CODE' ? size * 0.27 : format === 'corners' ? size * 0.1 : size * 0.06) * grow;
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  }
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(L.w, Math.ceil(x1)); y1 = Math.min(L.h, Math.ceil(y1));
  for (let y = y0; y < y1; y++) L.lum.fill(255, y * L.w + x0, y * L.w + x1);
}

// Records a code once; returns true if it is new.
// Short reads of kinds with weak or no check digits are usually bits of something else
// (seen on photos with no code at all: a 4-digit ITF, a 1-letter Code 39, a 3-letter
// Codabar; and a slanted ITF read only in part).
function gs1Check(d) {
  let t = 0; for (let i = d.length - 2, w = 3; i >= 0; i--, w = 4 - w) t += +d[i] * w;
  return (10 - (t % 10)) % 10 === +d[d.length - 1];
}
function plausible(format, text) {
  if (format === 'ITF') return /^\d+$/.test(text) && text.length >= 6 && text.length % 2 === 0;
  if (format === 'CODE_39' || format === 'CODE_93') return text.trim().length >= 3;
  if (format === 'CODABAR') return text.replace(/^[A-DTN*E]/i, '').replace(/[A-DTN*E]$/i, '').length >= 4;
  return true;
}
// Kinds with no fixed length and no check digit (ITF, Code 39, Codabar) can be read in part
// when the reader's row crosses a slanted code from its top edge to its bottom edge. The
// bars there must run across the row that read them (their edges' direction, from the
// structure tensor of the spot, within about 17 degrees: beyond that a row can leave the
// bars before their end on codes about 3 times as long as tall).
const VARLEN = new Set(['ITF', 'CODE_39', 'CODABAR']);
function acrossBars(state, pts, L) {
  const B = state.base; if (!B || pts.length < 2) return true;
  const P = pts.map(([x, y]) => { const [u, v] = L.map(x, y); return [u * B.w, v * B.h]; });
  const dx = P[1][0] - P[0][0]; const dy = P[1][1] - P[0][1]; const len = Math.hypot(dx, dy);
  if (len < 16) return true;
  const xs = P.map((p) => p[0]); const ys = P.map((p) => p[1]); const m = len * 0.08;
  const x0 = Math.max(1, Math.floor(Math.min(...xs) - m)); const x1 = Math.min(B.w - 2, Math.ceil(Math.max(...xs) + m));
  const y0 = Math.max(1, Math.floor(Math.min(...ys) - m)); const y1 = Math.min(B.h - 2, Math.ceil(Math.max(...ys) + m));
  let jxx = 0; let jyy = 0; let jxy = 0; const lum = B.lum; const w = B.w;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * w + x; const gx = lum[i + 1] - lum[i - 1]; const gy = lum[i + w] - lum[i - w];
    jxx += gx * gx; jyy += gy * gy; jxy += gx * gy;
  }
  if (jxx + jyy === 0 || Math.hypot(jxx - jyy, 2 * jxy) / (jxx + jyy) < 0.3) return true; // no clear direction: can't tell
  const th = 0.5 * Math.atan2(2 * jxy, jxx - jyy); let d = Math.abs(th - Math.atan2(dy, dx)) % Math.PI;
  if (d > Math.PI / 2) d = Math.PI - d;
  return d < 0.3;
}
// Kinds whose check digit is weak or missing: when one comes from a reworked copy of the
// photo (light evened out, sharpened, a cut-out turned upright) or from ZXing-js's EAN-8
// and UPC-E readers (their usual false finds), a second, different look at the same spot
// must give the same text.
const WEAK_1D = new Set(['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'ITF', 'CODABAR', 'CODE_39']);
const CPP_OF = { EAN_13: 'EAN13,UPCA', EAN_8: 'EAN8', UPC_A: 'UPCA,EAN13', UPC_E: 'UPCE', ITF: 'ITF', CODABAR: 'Codabar', CODE_39: 'Code39' };
const AGAIN = [(E) => E, (E) => unsharp(E, 1), (E) => evened(E, 6)];
function readAgain(format, text, pts, L, variants) {
  if (!CPP.ex || pts.length < 2) return true;
  const xs = pts.map((p) => p[0]); const ys = pts.map((p) => p[1]);
  const len = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 20);
  const x0 = Math.max(0, Math.floor(Math.min(...xs) - len * 0.3)); const x1 = Math.min(L.w, Math.ceil(Math.max(...xs) + len * 0.3));
  const y0 = Math.max(0, Math.floor(Math.min(...ys) - len * 0.4)); const y1 = Math.min(L.h, Math.ceil(Math.max(...ys) + len * 0.4));
  if (x1 - x0 < 8 || y1 - y0 < 8) return false;
  const C = crop(L, x0, y0, x1 - x0, y1 - y0); const E = C.w < 300 ? enlarged(C, 300 / C.w) : C;
  for (const v of variants) {
    const r = cppRead(v(E), 1 | 2 | 4, CPP_OF[format]);
    if (!r) return true; // zxing-cpp crashed: keep the read
    if (r.some((x) => x.text === text)) return true;
  }
  return false;
}
// The same code read by both ZXings can come in two spellings (UPC-A as EAN-13 with a
// leading 0; DataBar with or without brackets and separators): one key for both.
function keyOf(format, text) {
  if (format === 'EAN_13' || format === 'UPC_A') return 'EANUPC\u0000' + text.replace(/^0+/, '');
  if (format === 'RSS_14' || format === 'RSS_EXPANDED') return format + '\u0000' + text.replace(/[()\x1d]/g, '').replace(/^01(?=\d{14}$)/, '');
  return format + '\u0000' + text;
}
function record(state, text, format, pts, L, corners) {
  const key = keyOf(format, text);
  if (state.keys.has(key)) return false;
  if (!plausible(format, text)) return false;
  if (VARLEN.has(format) && !acrossBars(state, pts, L)) return false;
  const chk = state.check; // {from, variants}: set while reworked copies are read
  if (WEAK_1D.has(format) && (chk || (!corners && (format === 'EAN_8' || format === 'UPC_E')))) {
    if (!readAgain(format, text, pts, (chk && chk.from) || L, chk ? chk.variants : AGAIN.slice(0, 1))) return false;
  }
  state.keys.add(key);
  const norm = pts.map(([x, y]) => L.map(x, y));
  state.found.push({ text, format, points: norm, cpp: !!corners, via: state.stage }); // via: which step found it (tests)
  // hide it in the full picture too, so the passes that follow look for other codes
  if (state.base && norm.length) {
    let px = norm.map(([u, v]) => [u * state.base.w, v * state.base.h]);
    // a 1D code's corners can hug the few rows it was read on: paint the usual band instead
    if (corners && ONE_D.has(format) && px.length === 4) px = [[(px[0][0] + px[3][0]) / 2, (px[0][1] + px[3][1]) / 2], [(px[1][0] + px[2][0]) / 2, (px[1][1] + px[2][1]) / 2]];
    mask(state.base, px, corners && !ONE_D.has(format) ? 'corners' : format);
  }
  return true;
}

function findAll(L, opts, state) {
  const work = { ...L, lum: L.lum.slice() };
  let repeats = 0; let added = 0; const seen = {};
  for (let k = 0; k < 16 && now() < state.end; k++) {
    const r = decodeOnce(work, opts);
    if (!r) break;
    const format = Z.BarcodeFormat[r.getBarcodeFormat()];
    const pts = (r.getResultPoints() || []).filter(Boolean).map((p) => [p.getX(), p.getY()]);
    const key = keyOf(format, r.getText());
    if (record(state, r.getText(), format, pts, L)) added++;
    else if (++repeats > 5) break;
    if (!pts.length) break;
    // the same code again: its paint wasn't big enough, so paint a bigger patch
    seen[key] = (seen[key] || 0) + 1;
    mask(work, pts, format, seen[key]);
  }
  return added;
}

// ---------- Barcodes at any angle ----------
// Both ZXings read 1D codes along rows (and turned a quarter). A barcode photographed at
// 30 degrees, in a shadow or light on dark is often missed. Here: find areas full of
// parallel edges (structure tensor on small blocks), group neighbouring blocks with the
// same angle, cut each group out of the photo turned upright (bars vertical), and read it
// plain, with the light evened out, and inverted.
function barAreas(S) {
  const B = 8; const gw = Math.floor(S.w / B); const gh = Math.floor(S.h / B); const n = gw * gh;
  const jxx = new Float32Array(n); const jyy = new Float32Array(n); const jxy = new Float32Array(n);
  const lum = S.lum; const w = S.w;
  for (let y = 1; y < gh * B - 1; y++) {
    const row = (y / B | 0) * gw;
    for (let x = 1; x < gw * B - 1; x++) {
      const i = y * w + x; const gx = lum[i + 1] - lum[i - 1]; const gy = lum[i + w] - lum[i - w];
      const k = row + (x / B | 0); jxx[k] += gx * gx; jyy[k] += gy * gy; jxy[k] += gx * gy;
    }
  }
  const ang = new Float32Array(n); const ok = new Uint8Array(n); const strength = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const e = jxx[k] + jyy[k]; if (e < 60 * B * B) continue;
    const d = Math.hypot(jxx[k] - jyy[k], 2 * jxy[k]); const coh = d / e;
    if (coh < 0.72) continue;
    ok[k] = 1; ang[k] = 0.5 * Math.atan2(2 * jxy[k], jxx[k] - jyy[k]); strength[k] = e * coh;
  }
  const close = (a, b) => { let d = Math.abs(a - b) % Math.PI; if (d > Math.PI / 2) d = Math.PI - d; return d < 0.26; };
  const seen = new Uint8Array(n); const groups = [];
  for (let k0 = 0; k0 < n; k0++) {
    if (!ok[k0] || seen[k0]) continue;
    const stack = [k0]; seen[k0] = 1; const cells = [];
    while (stack.length) {
      const k = stack.pop(); cells.push(k); const cx = k % gw; const cy = (k / gw) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx; const y = cy + dy; if (x < 0 || y < 0 || x >= gw || y >= gh) continue;
        const kk = y * gw + x; if (ok[kk] && !seen[kk] && close(ang[kk], ang[k])) { seen[kk] = 1; stack.push(kk); }
      }
    }
    if (cells.length < 5) continue;
    // mean angle (doubled, so 179 and 1 degree agree)
    let sx = 0; let sy = 0; let st = 0;
    for (const k of cells) { sx += Math.cos(2 * ang[k]) * strength[k]; sy += Math.sin(2 * ang[k]) * strength[k]; st += strength[k]; }
    const th = 0.5 * Math.atan2(sy, sx); const ux = Math.cos(th); const uy = Math.sin(th);
    let a0 = Infinity; let a1 = -Infinity; let b0 = Infinity; let b1 = -Infinity;
    for (const k of cells) {
      const px = (k % gw + 0.5) * B; const py = (((k / gw) | 0) + 0.5) * B;
      const a = px * ux + py * uy; const b = -px * uy + py * ux;
      if (a < a0) a0 = a; if (a > a1) a1 = a; if (b < b0) b0 = b; if (b > b1) b1 = b;
    }
    const len = a1 - a0 + B; const hgt = b1 - b0 + B;
    if (len < 3 * B || hgt < 2 * B) continue;
    groups.push({ th, a0: a0 - B / 2, a1: a1 + B / 2, b0: b0 - B / 2, b1: b1 + B / 2, score: st, cells: cells.length });
  }
  groups.sort((p, q) => q.score - p.score);
  return groups.slice(0, 14);
}
// The group cut out of the full photo, turned so its bars stand upright. Returns a
// luminance image whose map() leads back to the photo.
function uprightCut(base, g, k) {
  const ux = Math.cos(g.th); const uy = Math.sin(g.th);
  const len = (g.a1 - g.a0) * k; const hgt = (g.b1 - g.b0) * k;
  const m = 0.14 * len + 6 * k; // quiet space at both ends (codes are cut out a little short)
  const A0 = g.a0 * k - m; const B0 = g.b0 * k - 0.1 * hgt;
  let W = Math.round(len + 2 * m); let H = Math.round(hgt * 1.2);
  const s = Math.min(1, 1800 / W, 420 / Math.max(1, H) * 1.5); W = Math.max(8, Math.round(W * s)); H = Math.max(8, Math.min(Math.round(H * s), 420));
  const step = 1 / s; const out = new Uint8ClampedArray(W * H); const bw = base.w; const bh = base.h; const L = base.lum;
  for (let y = 0; y < H; y++) {
    const b = B0 + y * step * (hgt * 1.2 / Math.max(1, H * step));
    for (let x = 0; x < W; x++) {
      const a = A0 + x * step;
      const px = a * ux - b * uy; const py = a * uy + b * ux;
      const x0 = Math.floor(px); const y0 = Math.floor(py);
      if (x0 < 0 || y0 < 0 || x0 >= bw - 1 || y0 >= bh - 1) { out[y * W + x] = 255; continue; }
      const tx = px - x0; const ty = py - y0; const i = y0 * bw + x0;
      out[y * W + x] = (L[i] * (1 - tx) + L[i + 1] * tx) * (1 - ty) + (L[i + bw] * (1 - tx) + L[i + bw + 1] * tx) * ty;
    }
  }
  const sy = hgt * 1.2 / Math.max(1, H);
  return { lum: out, w: W, h: H, map: (x, y) => { const a = A0 + x * step; const b = B0 + y * sy; return base.map(a * ux - b * uy, a * uy + b * ux); } };
}
// Light evened out along the bars' row: each pixel against the brightest and darkest
// nearby (a shadow across a code otherwise hides half of it).
function flattened(L) {
  const o = new Uint8ClampedArray(L.lum.length); const r = Math.max(6, Math.round(L.w / 24));
  for (let y = 0; y < L.h; y++) {
    const row = L.lum.subarray(y * L.w, (y + 1) * L.w);
    for (let x = 0; x < L.w; x++) {
      let lo = 255; let hi = 0;
      for (let j = Math.max(0, x - r); j <= Math.min(L.w - 1, x + r); j += 2) { const v = row[j]; if (v < lo) lo = v; if (v > hi) hi = v; }
      o[y * L.w + x] = hi - lo < 12 ? 255 : (255 * (row[x] - lo)) / (hi - lo);
    }
  }
  return { ...L, lum: o };
}
const LIN_CPP = 'EAN13,EAN8,UPCA,UPCE,ISBN,Code128,Code39,Code93,ITF,Codabar,DataBar,DataBarExp,DataBarLtd';
// Rows of bars, not some other pattern: across the middle rows, enough light/dark changes.
// Returns the average bar or space width (0 if not bars).
function barsLike(C) {
  let good = 0; let runs = 0;
  for (const f of [0.3, 0.5, 0.7]) {
    const row = C.lum.subarray(Math.floor(C.h * f) * C.w, Math.floor(C.h * f) * C.w + C.w);
    let lo = 255; let hi = 0; for (const v of row) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (hi - lo < 25) continue;
    const t = (hi + lo) / 2; const hy = (hi - lo) * 0.12; let dark = row[0] < t; let n = 0;
    for (const v of row) { if (dark && v > t + hy) { dark = false; n++; } else if (!dark && v < t - hy) { dark = true; n++; } }
    if (n >= 18) { good++; runs = Math.max(runs, C.w / n); }
  }
  return good >= 2 ? runs : 0;
}
// Wider copy (bars only a pixel or so wide: readers measure whole pixels).
function widened(L, f) {
  const w = Math.round(L.w * f); const out = new Uint8ClampedArray(w * L.h); const sx = (L.w - 1) / (w - 1);
  for (let y = 0; y < L.h; y++) {
    const row = y * L.w; const o = y * w;
    for (let x = 0; x < w; x++) { const fx = x * sx; const x0 = fx | 0; const x1 = Math.min(L.w - 1, x0 + 1); const t = fx - x0; out[o + x] = L.lum[row + x0] * (1 - t) + L.lum[row + x1] * t; }
  }
  const m = L.map; return { lum: out, w, h: L.h, map: (x, y) => m(x * sx, y) };
}
function readBarAreas(base, full, state, flush) {
  // found on base (found codes already painted out), cut out of the full photo
  const t = now(); const S = scaled(base, 2048); const k = full.w / S.w;
  const groups = barAreas(S); stat('barareas', t, 0);
  const until = Math.min(state.end, now() + 1500);
  for (const g of groups) {
    if (now() > until) return;
    const t1 = now(); let C = uprightCut(full, g, k); let added = 0;
    const run = barsLike(C);
    if (!run) { stat('notbars', t1, 0); continue; }
    const wide = run < 2.6 && C.w < 1200;
    if (wide) C = widened(C, run < 1.8 ? 3 : 2);
    // reads from anything but the plain cut must be confirmed by a second look
    const plainCheck = wide ? { from: C, variants: AGAIN } : null; const check = { from: C, variants: AGAIN };
    if (CPP.ex) {
      state.check = plainCheck; added = cppFind(C, 1 | 4, state, LIN_CPP);
      state.check = check;
      if (!added) { const F = flattened(C); added = cppFind(F, 1, state, LIN_CPP); if (!added) added = cppFind(inverted(F), 1, state, LIN_CPP); }
    }
    state.check = plainCheck;
    if (!added) added = findAll(C, { only: 'lin' }, state);
    state.check = check;
    if (!added) { const F = flattened(C); added = findAll(F, { only: 'lin' }, state); if (!added) added = findAll(F, { only: 'lin', invert: true }, state); }
    state.check = null;
    stat('bars', t1, added);
    if (added) flush();
  }
}


// Splits what is left of the photo into separate patches (each code, often with its
// caption). Steps: mark dark pixels; erase long thin lines (table borders, frames) so
// they can't join codes together; mark the cells of a coarse grid that hold several
// light/dark edges; then cut the page along empty rows and columns, again and again
// ("XY cut"). Found codes are already painted white, so this points at what is left.
function regions(L) {
  const { lum, w, h } = L;
  // dark pixels, against the local brightness (32 px blocks)
  const B = 32; const bw = Math.ceil(w / B); const bh = Math.ceil(h / B); const mean = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    let s = 0; let n = 0;
    for (let y = by * B; y < Math.min(h, by * B + B); y += 2) for (let x = bx * B; x < Math.min(w, bx * B + B); x += 2) { s += lum[y * w + x]; n++; }
    mean[by * bw + bx] = s / n;
  }
  // dark: clearly darker than around it; ink: even a little darker (faint grey lines)
  const dark = new Uint8Array(w * h); const ink = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const m = mean[((y / B) | 0) * bw + ((x / B) | 0)];
    const v = lum[y * w + x];
    dark[y * w + x] = v < 70 || v < Math.min(m - 25, m * 0.8) ? 1 : 0;
    ink[y * w + x] = v < Math.max(m, 200) - 14 ? 1 : 0;
  }
  // erase long thin lines (found on the untouched map first, so crossings don't break them):
  // table borders, frames, the edge of a sheet of paper. Thin means at most ~3% of its
  // length thick (the solid edge of a big Data Matrix stays). Faint grey lines are found
  // on the "ink" map, the edge of a sheet on the "dark" map. Lines standing in a row of
  // other lines close by are the bars of a big barcode, and they stay.
  const minH = Math.max(60, w * 0.22); const minV = Math.max(60, h * 0.22);
  const line = new Uint8Array(w * h);
  // thickness measured at nine uneven points along the line, keeping a low one
  // (some points fall on crossings with other lines)
  const FR = [0.07, 0.18, 0.29, 0.41, 0.53, 0.62, 0.74, 0.83, 0.94];
  const low = (a) => a.sort((p, q) => p - q)[2];
  const near = Math.max(25, Math.round(Math.max(w, h) * 0.012));
  for (const M of [ink, dark]) {
    const thickV = (x, y) => { let t = 1; for (let k = y - 1; k >= 0 && M[k * w + x]; k--) t++; for (let k = y + 1; k < h && M[k * w + x]; k++) t++; return t; };
    const thickH = (x, y) => { let t = 1; for (let k = x - 1; k >= 0 && M[y * w + k]; k--) t++; for (let k = x + 1; k < w && M[y * w + k]; k++) t++; return t; };
    const hRuns = []; const vRuns = [];
    for (let y = 0; y < h; y++) {
      let x = 0;
      while (x < w) {
        if (!M[y * w + x]) { x++; continue; }
        let e = x; while (e < w && M[y * w + e]) e++;
        if (e - x >= minH && low(FR.map((k) => thickV(x + Math.round((e - x - 1) * k), y))) <= Math.max(4, (e - x) * 0.03)) hRuns.push([y, x, e]);
        x = e;
      }
    }
    for (let x = 0; x < w; x++) {
      let y = 0;
      while (y < h) {
        if (!M[y * w + x]) { y++; continue; }
        let e = y; while (e < h && M[e * w + x]) e++;
        if (e - y >= minV && low(FR.map((k) => thickH(x, y + Math.round((e - y - 1) * k)))) <= Math.max(4, (e - y) * 0.03)) vRuns.push([x, y, e]);
        y = e;
      }
    }
    // group runs by position (touching rows or columns make one line) and keep lone lines
    const lone = (runs, size) => {
      const has = new Uint8Array(size); for (const r of runs) has[r[0]] = 1;
      const grp = new Int32Array(size).fill(-1); const groups = [];
      for (let i = 0; i < size; i++) if (has[i]) { if (i > 0 && has[i - 1]) grp[i] = grp[i - 1]; else { groups.push([i, i]); grp[i] = groups.length - 1; } groups[grp[i]][1] = i; }
      const ok = groups.map((g, k) => { const prev = groups[k - 1]; const next = groups[k + 1]; return !(prev && g[0] - prev[1] <= near) && !(next && next[0] - g[1] <= near); });
      return runs.filter((r) => ok[grp[r[0]]]);
    };
    for (const [y, x, e] of lone(hRuns, h)) line.fill(1, y * w + x, y * w + e);
    for (const [x, y, e] of lone(vRuns, w)) for (let k = y; k < e; k++) line[k * w + x] = 1;
  }
  // widen by a pixel (anti-aliased edges), then erase
  for (let i = 0; i < line.length; i++) if (line[i] === 1) { if (i % w) line[i - 1] = line[i - 1] || 2; if ((i + 1) % w) line[i + 1] = line[i + 1] || 2; if (i >= w) line[i - w] = line[i - w] || 2; if (i + w < line.length) line[i + w] = line[i + w] || 2; }
  for (let i = 0; i < dark.length; i++) if (line[i]) dark[i] = 0;
  // edge-dense cells
  const cs = Math.max(4, Math.min(16, Math.round(Math.max(w, h) / 200)));
  const gw = Math.ceil(w / cs); const gh = Math.ceil(h / cs);
  const hx = new Float32Array(gw * gh); const vy = new Float32Array(gw * gh); const ink2 = new Float32Array(gw * gh);
  for (let y = 0; y < h - 1; y++) {
    const row = y * w; const cy = ((y / cs) | 0) * gw;
    for (let x = 0; x < w - 1; x++) {
      const d = dark[row + x]; const c = cy + ((x / cs) | 0);
      ink2[c] += d;
      if (d !== dark[row + x + 1]) hx[c]++;
      if (d !== dark[row + w + x]) vy[c]++;
    }
  }
  // a cell counts if it holds some dark pixels with an edge, or is mostly dark (inside a thick bar)
  // a cell counts if it holds some dark pixels with an edge; a mostly dark cell without
  // edges counts only between such cells on its row (inside a thick bar), so a dark
  // table top or background around a sheet of paper doesn't swallow everything
  const on = new Uint8Array(gw * gh);
  for (let i = 0; i < on.length; i++) on[i] = ink2[i] >= cs * cs * 0.08 && (hx[i] + vy[i]) >= 1 ? 1 : 0;
  const edgeOn = on.slice();
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const i = y * gw + x;
    if (on[i] || ink2[i] < cs * cs * 0.5) continue;
    let l = false; let r = false;
    for (let k = 1; k <= 3; k++) { if (x - k >= 0 && edgeOn[i - k]) l = true; if (x + k < gw && edgeOn[i + k]) r = true; }
    if (l && r) on[i] = 1;
  }
  // bridge gaps of up to two cells on a row (bars with wide spaces stay in one piece)
  for (let y = 0; y < gh; y++) for (let x = 1; x < gw - 1; x++) {
    const i = y * gw + x;
    if (on[i] || !on[i - 1]) continue;
    if (on[i + 1] === 1) on[i] = 2;
    else if (x + 2 < gw && !on[i + 1] && on[i + 2] === 1) { on[i] = 2; on[i + 1] = 2; }
  }
  const rowHas = (y, x0, x1) => { for (let x = x0; x < x1; x++) if (on[y * gw + x]) return true; return false; };
  const colHas = (x, y0, y1) => { for (let y = y0; y < y1; y++) if (on[y * gw + x]) return true; return false; };
  const leaves = [];
  const cut = (x0, y0, x1, y1, depth) => {
    while (y0 < y1 && !rowHas(y0, x0, x1)) y0++;
    while (y1 > y0 && !rowHas(y1 - 1, x0, x1)) y1--;
    while (x0 < x1 && !colHas(x0, y0, y1)) x0++;
    while (x1 > x0 && !colHas(x1 - 1, y0, y1)) x1--;
    if (x1 - x0 < 2 || y1 - y0 < 2) return;
    if (depth > 40) { leaves.push([x0, y0, x1, y1]); return; }
    // rows first: any empty row splits
    let start = y0; let split = false;
    for (let y = y0; y < y1; y++) {
      if (!rowHas(y, x0, x1)) { if (y > start) { if (start !== y0 || true) { split = true; } } }
    }
    if (split) {
      let s = y0;
      for (let y = y0; y <= y1; y++) {
        if (y === y1 || !rowHas(y, x0, x1)) { if (y > s) cut(x0, s, x1, y, depth + 1); s = y + 1; }
      }
      return;
    }
    // then columns: a gap of 2 or more empty columns splits
    const parts = []; let s = x0; let gap = 0;
    for (let x = x0; x <= x1; x++) {
      const empty = x === x1 || !colHas(x, y0, y1);
      if (empty) { gap++; if (x === x1 || gap === 2) { if (x - gap + 1 > s) parts.push([s, x - gap + 1]); } }
      else { if (gap >= 2) s = x; gap = 0; }
    }
    if (parts.length > 1) { for (const [a, b] of parts) cut(a, y0, b, y1, depth + 1); return; }
    leaves.push([x0, y0, x1, y1]);
  };
  if (self.QRED_DEBUG) self.QRED_DEBUG({ dark, w, h, on, gw, gh, cs });
  cut(0, 0, gw, gh, 0);
  // glue back pieces of one code that a wide space split: side by side, mostly level,
  // and closer than half their height
  let pieces = leaves.map(([x0, y0, x1, y1]) => ({ x0, y0, x1, y1 }));
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < pieces.length; i++) for (let j = 0; j < pieces.length; j++) {
      if (i === j) continue;
      const a = pieces[i]; const b = pieces[j];
      if (b.x0 < a.x1) continue; // b must be to the right of a
      const gap = b.x0 - a.x1; const ha = a.y1 - a.y0; const hb = b.y1 - b.y0;
      const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (overlap >= 0.6 * Math.min(ha, hb) && Math.min(ha, hb) >= 0.5 * Math.max(ha, hb) && gap <= 0.5 * Math.min(ha, hb)) {
        pieces[i] = { x0: a.x0, y0: Math.min(a.y0, b.y0), x1: b.x1, y1: Math.max(a.y1, b.y1) };
        pieces.splice(j, 1); changed = true; break outer;
      }
    }
  }
  const boxes = pieces.map(({ x0, y0, x1, y1 }) => {
    const bx0 = x0 * cs; const by0 = y0 * cs; const bx1 = Math.min(w, x1 * cs); const by1 = Math.min(h, y1 * cs);
    const mx = Math.max(3 * cs, (bx1 - bx0) * 0.18); const my = Math.max(2 * cs, (by1 - by0) * 0.15);
    const x = Math.max(0, Math.round(bx0 - mx)); const y = Math.max(0, Math.round(by0 - my));
    return { x, y, w: Math.min(w, Math.round(bx1 + mx)) - x, h: Math.min(h, Math.round(by1 + my)) - y, area: (bx1 - bx0) * (by1 - by0), inner: [bx0, by0, bx1, by1] };
  }).filter((b) => b.w >= 24 && b.h >= 12);
  // What each patch looks like, from its dark pixels: rows of bars (a 1D code: many
  // edges along a row, and each row like the next), the same turned a quarter, a
  // block (2D code), or something else (mostly captions and text).
  for (const b of boxes) {
    const [x0, y0, x1, y1] = b.inner; const bw = x1 - x0; const bh = y1 - y0;
    // rows of bars: many edges, and the same as the row two pixels down
    let rows = 0; let barRows = 0; let cols = 0; let barCols = 0; let H = 0; let V = 0; let inkN = 0; let tot = 0;
    for (let y = y0; y < y1 - 2; y += 2) {
      let t = 0; let same = 0;
      for (let x = x0; x < x1 - 1; x++) { const d = dark[y * w + x]; inkN += d; tot++; if (d !== dark[y * w + x + 1]) t++; if (d === dark[(y + 2) * w + x]) same++; }
      rows++; H += t; if (t >= 6 && same >= 0.93 * (x1 - x0 - 1)) barRows++;
    }
    for (let x = x0; x < x1 - 2; x += 2) {
      let t = 0; let same = 0;
      for (let y = y0; y < y1 - 1; y++) { const d = dark[y * w + x]; if (d !== dark[(y + 1) * w + x]) t++; if (d === dark[y * w + x + 2]) same++; }
      cols++; V += t; if (t >= 6 && same >= 0.93 * (y1 - y0 - 1)) barCols++;
    }
    H /= Math.max(1, rows); V /= Math.max(1, cols);
    const ink = inkN / Math.max(1, tot); const aspect = bw / Math.max(1, bh);
    b.kind = barRows >= Math.max(3, rows * 0.3) && barRows / rows >= barCols / Math.max(1, cols) ? 'linH'
      : barCols >= Math.max(3, cols * 0.3) ? 'linV'
        : H >= 5 && V >= 5 && aspect <= 4 && aspect >= 0.25 && ink >= 0.18 ? 'mat' : 'other';
  }
  boxes.sort((a, b) => (a.kind === 'other') - (b.kind === 'other') || b.area - a.area);
  return { boxes: boxes.slice(0, 120), line };
}

// One patch: ZXing first; then turned a quarter (upright 1D codes), MaxiCode, "try harder",
// and QRed's own readers (Code 11, MSI, Plessey, 2 of 5, postal codes).
const STATS = self.QRED_STATS = {};
function stat(k, t, ok) { const s = STATS[k] || (STATS[k] = { n: 0, ms: 0, ok: 0 }); s.n++; s.ms += now() - t; if (ok) s.ok += ok; }

// Square windows sliding along a long patch (2D codes side by side on one row: ZXing's
// Aztec and Data Matrix finders look near the middle of what they are given).
function windows(r) {
  const out = []; const long = Math.max(r.w, r.h); const short = Math.min(r.w, r.h);
  if (long < short * 2.2) return out;
  // squares for QR, Aztec, Data Matrix; wider ones for PDF417 (about 3 times as wide as tall)
  for (const k of [1.3, 2.8]) {
    const size = Math.round(short * k); if (size >= long) continue;
    const stepW = Math.max(4, Math.round(size * 0.33));
    for (let p = 0; p + size * 0.6 < long; p += stepW) {
      if (r.w >= r.h) out.push({ x: r.x + p, y: r.y, w: Math.min(size, r.x + r.w - (r.x + p)), h: r.h });
      else out.push({ x: r.x, y: r.y + p, w: r.w, h: Math.min(size, r.y + r.h - (r.y + p)) });
    }
  }
  return out;
}

// Reading the patches, cheapest tries first so most codes show up quickly:
// 1) ZXing on each patch alone (neighbours blanked), told which family to look for;
// 2) patches still empty that look like codes: with neighbours, turned a quarter,
//    MaxiCode, QRed's own readers, windows along long 2D rows;
// 3) if time remains: ZXing "try harder" on the 1D-looking ones.
function readPatches(base, boxes, state, flush) {
  // 1D readers on captions can "find" an EAN-8 in letters, so text-like patches get the 2D readers only
  const fam = (r) => (r.kind === 'linH' || r.kind === 'linV' ? 'lin' : 'mat');
  const left = [];
  for (const r of boxes) {
    if (now() > state.end) return;
    const t = now();
    const P = patch(base, r, true);
    let added = CPP.ex ? cppFind(P, 1 | 2 | 4, state) : 0;
    if (!added) added = findAll(r.kind === 'linV' ? rotated(P) : P, { only: fam(r) }, state);
    if (!added) added = findAll(r.kind === 'linV' ? rotated(P) : P, { only: fam(r), invert: true }, state); // light on dark
    if (!added && r.kind === 'other' && Math.max(r.w, r.h) > 3 * Math.min(r.w, r.h) && Math.min(r.inner[3] - r.inner[1], r.inner[2] - r.inner[0]) < 24) { stat('skip', t, 0); continue; }
    stat('quick', t, added);
    if (!added) left.push(r);
    flush();
  }
  const still = [];
  for (const r of left) {
    if (now() > state.end) return;
    const lin = r.kind === 'linH' || r.kind === 'linV';
    const P = patch(base, r, true); const turn = (L) => (r.kind === 'linV' ? rotated(L) : L);
    let t = now(); let added = findAll(patch(base, r), { only: fam(r) }, state); stat('plain', t, added);
    // a patch can hold both kinds (a 1D code next to something else): try the other family
    // too, except 1D readers on text-like patches
    if (!added && r.kind !== 'other') { t = now(); added = findAll(P, { only: lin ? 'mat' : 'lin' }, state); stat('otherfam', t, added); }
    if (!added && lin) {
      // sharper bars, then a crisp black-and-white copy (thin bars blurred into grey)
      t = now(); added = findAll(turn(sharpened(P)), { only: 'lin' }, state);
      if (!added) added = findAll(turn(thresholded(P, 128)), { only: 'lin' }, state);
      stat('sharp', t, added);
    }
    if (!added && r.kind === 'mat' && CPP.ex) {
      // other sizes (zxing-cpp is fast and not picky: two tries replace ZXing-js's nine)
      t = now(); const c = crop(base, r.x, r.y, r.w, r.h);
      const side = Math.max(r.inner[2] - r.inner[0], r.inner[3] - r.inner[1]); const f = Math.min(3.5, 600 / side);
      for (const g2 of [f * 0.6, f * 1.5]) {
        if (added || g2 * Math.max(c.w, c.h) > 1600) continue;
        added = cppFind(g2 > 1 ? enlarged(c, g2) : scaled(c, Math.max(c.w, c.h) * g2), 1 | 2 | 4 | 32, state);
      }
      stat('resize', t, added);
    } else if (!added && r.kind === 'mat') {
      // ZXing's 2D finders are picky about the exact size: other sizes and crisp copies
      t = now(); const c = crop(base, r.x, r.y, r.w, r.h);
      const side = Math.max(r.inner[2] - r.inner[0], r.inner[3] - r.inner[1]); const f = Math.min(3.5, 600 / side);
      for (const k of [0.72, 1.3, 1.5]) {
        const g2 = f * k; if (g2 * Math.max(c.w, c.h) > 1400) continue;
        const E = g2 > 1 ? enlarged(c, g2) : scaled(c, Math.max(c.w, c.h) * g2);
        for (const T of [0, 90, 128]) { if (added || now() > state.end) break; added = findAll(T ? thresholded(E, T) : E, { only: 'mat' }, state); }
        if (added) break;
      }
      if (!added) added = findAll(thresholded(P, 90), { only: 'mat' }, state);
      stat('resize', t, added);
    }
    if (!added && r.kind === 'linH') { t = now(); added = findAll(rotated(P), { only: 'lin' }, state); stat('rot', t, added); }
    if (!added && !lin && !CPP.ex) { t = now(); added = findAll(P, { maxi: true }, state); stat('maxi', t, added); }
    if (!added && X && lin) {
      t = now();
      for (const L of r.kind === 'linV' ? [rotated(P)] : [P]) {
        for (const res of X.read(L)) if (record(state, res.text, res.format, res.points, L)) added++;
        if (added) break;
      }
      stat('extra', t, added);
    }
    // windows: for rows tall enough to hold a 2D code (not for lines of text)
    const shortSide = Math.min(r.inner[2] - r.inner[0], r.inner[3] - r.inner[1]);
    if (!added && (!lin || r.w > 2.2 * r.h) && shortSide >= (r.kind === 'other' ? 64 : 40)) {
      t = now();
      for (const wdw of windows(r).slice(0, 32)) {
        if (now() > state.end) break;
        added += CPP.ex ? cppFind(patch(base, wdw), 1 | 2 | 4, state) : findAll(patch(base, wdw), { only: 'mat' }, state);
      }
      stat('win', t, added);
    }
    if (!added && lin) still.push(r);
    flush();
  }
  // (ZXing "try harder" on each patch was tried: seconds of work for no extra codes.)
  void still;
}

// Accented letters: many codes hold UTF-8 bytes that get read as Latin-1 ("CafÃ©").
// If the whole text is Latin-1 and its bytes are valid UTF-8, read it as UTF-8.
function fixText(t) {
  if (!/[Â-ô][\u0080-¿]/.test(t) || /[^\u0000-ÿ]/.test(t)) return t;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(t, (c) => c.charCodeAt(0))); } catch (e) { return t; }
}
// Code 39 "full ASCII": +A means a, %U means NUL... Used when every pair is valid.
function code39Full(t) {
  if (!/[+$%/][A-Z]/.test(t)) return t;
  let out = '';
  for (let i = 0; i < t.length; i++) {
    const c = t[i]; const n = t[i + 1];
    if ('+$%/'.includes(c) && n && /[A-Z]/.test(n)) {
      const k = n.charCodeAt(0);
      if (c === '+') out += String.fromCharCode(k + 32);
      else if (c === '$') out += String.fromCharCode(k - 64);
      else if (c === '/') { if (k <= 79) out += String.fromCharCode(k - 32); else if (n === 'Z') out += ':'; else return t; }
      else { // %
        if (k <= 69) out += String.fromCharCode(k - 38); else if (k <= 74) out += String.fromCharCode(k - 11);
        else if (k <= 79) out += String.fromCharCode(k + 16); else if (k <= 84) out += String.fromCharCode(k + 43); else out += String.fromCharCode(127);
      }
      i++;
    } else out += c;
  }
  return out;
}
const out = (state) => state.found.map((r) => ({ ...r, text: r.format === 'CODE_39' && !r.cpp ? code39Full(r.text) : fixText(r.text) }));
// (the unsharp passes record under 'evened' too)

// The quick passes answer fast; then the photo is split into patches, each read on its
// own (several codes, small codes, kinds ZXing doesn't know). New codes are sent as found.
function decode(msg, post) {
  const t0 = now();
  const state = { found: [], keys: new Set(), end: t0 + 15000 };
  const W = msg.w; const H = msg.h;
  // full: the photo as sent (up to 4096 px); base: at most 2048 px, for most passes
  const full = { lum: toLum(new Uint8ClampedArray(msg.rgba), W, H), w: W, h: H, map: (x, y) => [x / W, y / H] };
  const base = Math.max(W, H) > 2100 ? scaled(full, 2048) : full;
  state.base = base;
  // zxing-cpp first, on the whole photo at full size: turned, inverted (light on dark) and
  // smaller copies included
  if (CPP.ex) {
    state.stage = 'cpp';
    // the 2048 px copy first (quick: most codes are big enough there), then the full photo
    // for small codes (a 12 MP photo with every option takes zxing-cpp 2 s; this, under 1 s)
    cppFind(base, 1 | 2 | 4 | 8, state);
    if (state.found.length) post(out(state));
    if (full !== base) { cppFind(full, 1, state); if (state.found.length) post(out(state)); }
    // light on dark: zxing-cpp's own inverted try misses 1D codes and PDF417
    const n0 = state.found.length; cppFind(inverted(base), 1 | 2 | 8, state);
    if (state.found.length > n0) post(out(state));
  }
  let sent0 = state.found.length;
  state.stage = 'bars';
  readBarAreas(base, full, state, () => { if (state.found.length > sent0) { post(out(state)); sent0 = state.found.length; } });
  if (CPP.ex && !state.found.length) {
    // QRed's own QR finder (qr-rescue.js): steep angles, reflections, a corner square half hidden
    state.stage = 'rescue'; const t = now();
    const res = self.QRedRescue(base, (L) => cppRead(L, 16 | 1, 'QRCodeModel1,QRCodeModel2'), Date.now() + 1500);
    for (const r of res) record(state, r.text, 'QR_CODE', r.pts, base, true);
    stat('rescue', t, res.length);
    if (res.length) post(out(state));
  }
  if (CPP.ex && !state.found.length) {
    // nothing yet: light evened out (shadow, glare, grey on grey), then sharper copies (blur)
    state.stage = 'evened'; state.check = { from: base, variants: AGAIN };
    let t = now(); cppFind(evened(base, 15), 1 | 2 | 8, state); stat('evened', t, 0);
    t = now();
    for (const r of [1, 2]) if (!state.found.length) cppFind(unsharp(base, r), 1 | 2 | 4 | 8, state);
    stat('unsharp', t, 0); state.check = null;
    if (state.found.length) post(out(state));
  }

  let tq = now(); const L1 = scaled(base, 1280);
  state.stage = 'quick';
  findAll(L1, {}, state); stat('L1', tq, 0); tq = now();
  // (with zxing-cpp, the full size and light on dark were read already, by it)
  if (!CPP.ex && (base.w > L1.w * 1.2 || base.h > L1.h * 1.2)) findAll(base, {}, state);
  stat('full', tq, 0);
  // light codes on a dark background (screens, dark menus and labels): always looked for,
  // even when a dark-on-light code was already found
  if (!CPP.ex) findAll(L1, { invert: true }, state);
  if (!state.found.length) {
    findAll(L1, { global: true }, state);
    if (!state.found.length) findAll(L1, { invert: true, global: true }, state);
    if (!state.found.length) findAll(rotated(L1), {}, state);
  }
  let sent = 0; let lastPost = 0;
  const flush = (force) => { if (state.found.length > sent && (force || now() - lastPost > 350)) { post(out(state)); sent = state.found.length; lastPost = now(); } };
  flush(true);
  // patches are read from a copy with table lines and frames erased: a border right
  // next to a barcode leaves it no quiet space, and ZXing then skips it
  // (worked out on a copy of at most 2048 px; boxes and lines scaled back if it was smaller)
  const t0r = now(); const small = scaled(base, 2048); const k = base.w / small.w;
  const seg = regions(small); stat('regions', t0r, 0);
  if (k > 1.001) for (const b of seg.boxes) {
    for (const key of ['x', 'y', 'w', 'h']) b[key] = Math.round(b[key] * k);
    b.inner = b.inner.map((v) => Math.round(v * k)); b.w = Math.min(b.w, base.w - b.x); b.h = Math.min(b.h, base.h - b.y);
  }
  const clean = { ...base, lum: base.lum.slice() };
  for (let y = 0; y < base.h; y++) {
    const sy = Math.min(small.h - 1, Math.floor(y / k)) * small.w;
    for (let x = 0; x < base.w; x++) if (seg.line[sy + Math.min(small.w - 1, Math.floor(x / k))]) clean.lum[y * base.w + x] = 255;
  }
  state.base = clean; // codes found from here on are painted out of the clean copy
  if (self.QRED_BOXES) self.QRED_BOXES(seg.boxes);
  state.stage = 'patches';
  readPatches(clean, seg.boxes, state, () => flush(false));
  state.base = base;
  if (!state.found.length && now() < state.end) {
    state.stage = 'last'; state.check = { from: null, variants: AGAIN }; // last tries on an empty photo: where false finds live
    findAll(scaled(base, 800), {}, state);
    if (!state.found.length) findAll(L1, { hard: true }, state);
    state.check = null;
  }
  // overlapping parts of the photo, each read at a size where a small code is big enough
  if (Math.max(base.w, base.h) >= 1400 && now() - t0 < 4000) {
    state.stage = 'parts';
    const src = CPP.ex ? full : base;
    const tw = Math.round(src.w * 0.6); const th = Math.round(src.h * 0.6);
    for (const [fx, fy] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) {
      if (now() > state.end) break;
      const part = crop(src, Math.round((src.w - tw) * fx), Math.round((src.h - th) * fy), tw, th);
      if (CPP.ex) cppFind(part, 1 | 2 | 4, state); else findAll(scaled(part, 1100), {}, state);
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

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === 'decode') await cppReady;
    if (msg.type === 'decode') {
      const results = decode(msg, (partial) => self.postMessage({ id: msg.id, partial: true, results: partial }));
      self.postMessage({ id: msg.id, results });
    }
    else if (msg.type === 'encode') { const r = encode(msg.text); self.postMessage({ id: msg.id, size: r.size, data: r.data }, [r.data.buffer]); }
    else if (msg.type === 'ping') { await cppReady; self.postMessage({ id: msg.id, ok: true, cpp: !!CPP.ex }); }
  } catch (err) {
    self.postMessage({ id: msg.id, error: String(err && err.message || err), results: [] });
  }
};
