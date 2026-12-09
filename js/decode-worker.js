// Reads barcodes off the main thread with ZXing (plus QRed's own readers for the kinds
// ZXing doesn't know), and draws QR codes for Make.
// Messages in:  {id, type:'decode', w, h, rgba (ArrayBuffer)}  ->  {id, partial?, results:[{text, format, points:[[u,v]...]}]}
//               {id, type:'encode', text}                       ->  {id, size, data (Uint8Array 0/1)} or {id, error}
// Points come back as fractions of the image width and height (0..1).
importScripts('vendor/zxing.js', 'extra-readers.js');
const Z = self.ZXing;
const X = self.QRedExtra;
const ONE_D = new Set(['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'CODE_128', 'CODE_39', 'CODE_93', 'ITF', 'CODABAR', 'RSS_14', 'RSS_EXPANDED',
  'CODE_11', 'MSI', 'PLESSEY', 'INDUSTRIAL_25', 'IATA_25', 'POSTNET', 'RM4SCC', 'KIX', 'AUSPOST']);
const now = () => performance.now();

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
    const pad = (format === 'QR_CODE' ? size * 0.27 : size * 0.06) * grow;
    x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  }
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(L.w, Math.ceil(x1)); y1 = Math.min(L.h, Math.ceil(y1));
  for (let y = y0; y < y1; y++) L.lum.fill(255, y * L.w + x0, y * L.w + x1);
}

// Records a code once; returns true if it is new.
function record(state, text, format, pts, L) {
  const key = format + '\u0000' + text;
  if (state.keys.has(key)) return false;
  state.keys.add(key);
  const norm = pts.map(([x, y]) => L.map(x, y));
  state.found.push({ text, format, points: norm });
  // hide it in the full picture too, so the passes that follow look for other codes
  if (state.base && norm.length) mask(state.base, norm.map(([u, v]) => [u * state.base.w, v * state.base.h]), format);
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
    const key = format + '\u0000' + r.getText();
    if (record(state, r.getText(), format, pts, L)) added++;
    else if (++repeats > 5) break;
    if (!pts.length) break;
    // the same code again: its paint wasn't big enough, so paint a bigger patch
    seen[key] = (seen[key] || 0) + 1;
    mask(work, pts, format, seen[key]);
  }
  return added;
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
    let added = findAll(r.kind === 'linV' ? rotated(P) : P, { only: fam(r) }, state);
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
    if (!added && r.kind === 'mat') {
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
    if (!added && !lin) { t = now(); added = findAll(P, { maxi: true }, state); stat('maxi', t, added); }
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
      for (const wdw of windows(r).slice(0, 32)) { if (now() > state.end) break; added += findAll(patch(base, wdw), { only: 'mat' }, state); }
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
const out = (state) => state.found.map((r) => ({ ...r, text: r.format === 'CODE_39' ? code39Full(r.text) : fixText(r.text) }));

// The quick passes answer fast; then the photo is split into patches, each read on its
// own (several codes, small codes, kinds ZXing doesn't know). New codes are sent as found.
function decode(msg, post) {
  const t0 = now();
  const state = { found: [], keys: new Set(), end: t0 + 15000 };
  const W = msg.w; const H = msg.h;
  const base = { lum: toLum(new Uint8ClampedArray(msg.rgba), W, H), w: W, h: H, map: (x, y) => [x / W, y / H] };
  let tq = now(); const L1 = scaled(base, 1280);
  state.base = base;
  findAll(L1, {}, state); stat('L1', tq, 0); tq = now();
  if (base.w > L1.w * 1.2 || base.h > L1.h * 1.2) findAll(base, {}, state);
  stat('full', tq, 0);
  // light codes on a dark background (screens, dark menus and labels): always looked for,
  // even when a dark-on-light code was already found
  findAll(L1, { invert: true }, state);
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
  readPatches(clean, seg.boxes, state, () => flush(false));
  state.base = base;
  if (!state.found.length && now() < state.end) {
    findAll(scaled(base, 800), {}, state);
    if (!state.found.length) findAll(L1, { hard: true }, state);
  }
  if (Math.max(base.w, base.h) >= 1400 && now() - t0 < 4000) {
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
