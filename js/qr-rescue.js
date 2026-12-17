// QRed's own QR finder, for codes both ZXings miss: a screen photographed at a steep angle,
// reflections across the code, low contrast, a corner square half hidden.
// 1. Black and white at a few window sizes; corner squares ("finders") found as a light ring
//    holding one dark centre, itself held by a dark ring (connected regions, so a finder
//    squashed by perspective or touched by a reflection still counts).
// 2. Three finders that make a corner: their ring corners and centres give a perspective map
//    from the code's grid to the photo (least squares), for each likely size.
// 3. Each square read at its centre (median of 9 points), black or white against the squares
//    around it (a reflection darkens or lightens a whole area, not one square); the fixed
//    patterns are restored, and the clean copy is read by zxing-cpp, whose error correction
//    decides: a wrong guess gives no result, never a wrong one.
// self.QRedRescue(base, readPure) -> [{text, pts:[[x,y]x4]}] in base pixels.
(function () {
  // dark = 1 where the pixel is darker than the mean of a win x win window by a little
  function integral(L) {
    const { w, h, lum } = L; const I = new Float64Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) { row += lum[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
    }
    return I;
  }
  function binarize(L, win, I) {
    const { w, h, lum } = L; I = I || integral(L);
    const out = new Uint8Array(w * h); const r = win >> 1; const W1 = w + 1;
    const xa = new Int32Array(w); const xb = new Int32Array(w);
    for (let x = 0; x < w; x++) { xa[x] = Math.max(0, x - r); xb[x] = Math.min(w, x + r + 1); }
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r) * W1; const y1 = Math.min(h, y + r + 1) * W1; const hh = (y1 - y0) / W1; const row = y * w;
      for (let x = 0; x < w; x++) {
        const a = xa[x]; const b = xb[x];
        const m = (I[y1 + b] - I[y0 + b] - I[y1 + a] + I[y0 + a]) / ((b - a) * hh);
        const t = m - (m * 0.03 > 2 ? m * 0.03 : 2);
        out[row + x] = lum[row + x] < t ? 1 : 0;
      }
    }
    return out;
  }
  // connected regions (4 neighbours) of equal colour; for each: area, sums, box, colour
  function regions(bin, w, h) {
    const lab = new Int32Array(w * h); const parent = [0];
    const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
    let n = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; const v = bin[i];
      const up = y > 0 && bin[i - w] === v ? lab[i - w] : 0; const left = x > 0 && bin[i - 1] === v ? lab[i - 1] : 0;
      if (!up && !left) { lab[i] = ++n; parent.push(n); } else if (up && left) {
        const a = find(up); const b = find(left); lab[i] = Math.min(a, b); if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      } else lab[i] = up || left;
    }
    const map = new Int32Array(n + 1); let m = 0;
    for (let k = 1; k <= n; k++) { const r = find(k); map[k] = r === k ? ++m : map[r]; }
    const R = []; for (let k = 0; k <= m; k++) R.push({ area: 0, sx: 0, sy: 0, x0: w, y0: h, x1: 0, y1: 0, dark: 0, border: false, nb: new Map() });
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; const k = map[lab[i]]; lab[i] = k; const r = R[k];
      r.area++; r.sx += x; r.sy += y; r.dark = bin[i];
      if (x < r.x0) r.x0 = x; if (x > r.x1) r.x1 = x; if (y < r.y0) r.y0 = y; if (y > r.y1) r.y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) r.border = true;
    }
    // neighbours (a region's touching regions, with how many pixel contacts), only for
    // regions not too big: a finder's parts are small next to the photo
    const small = (k) => R[k].area < w * h / 8;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; const a = lab[i];
      for (const j of [x + 1 < w ? i + 1 : -1, y + 1 < h ? i + w : -1]) {
        if (j < 0) continue; const b = lab[j]; if (a === b) continue;
        if (small(a)) R[a].nb.set(b, (R[a].nb.get(b) || 0) + 1);
        if (small(b)) R[b].nb.set(a, (R[b].nb.get(a) || 0) + 1);
      }
    }
    return { lab, R };
  }
  // finders: dark centre C inside light ring H inside dark ring
  function finders(L, bin) {
    const { w, h } = L; const { lab, R } = regions(bin, w, h); const out = [];
    for (let c = 1; c < R.length; c++) {
      const C = R[c]; if (!C.dark || C.area < 9 || C.border || C.area > w * h / 30) continue;
      // C's neighbours: one light ring, plus maybe tiny light specks inside it
      let hk = 0; let bad = false;
      for (const [k] of C.nb) { const K = R[k]; if (K.area > C.area * 0.15) { if (hk) { bad = true; break; } hk = k; } }
      if (bad || !hk) continue;
      const H = R[hk]; if (H.border || H.dark) continue;
      // H's neighbours: C, one dark ring (big contact), maybe small dark specks
      let ring = 0; let ok = true;
      for (const [k, contact] of H.nb) {
        if (k === c) continue; const K = R[k];
        if (K.area <= C.area * 0.15) continue;
        if (contact < 4) continue;
        if (ring) { ok = false; break; } ring = k;
      }
      if (!ok || !ring) continue;
      const ratio = C.area / (C.area + H.area); if (ratio < 0.16 || ratio > 0.6) continue;
      const bw = H.x1 - H.x0 + 1; const bh = H.y1 - H.y0 + 1; if (bw / bh > 4 || bh / bw > 4 || bw < 5 || bh < 5) continue;
      // centre and corners of the hole (H with C inside): orientation from second moments,
      // then the extreme points along the turned diagonals
      let mx = 0; let my = 0; let n = 0;
      for (let y = H.y0; y <= H.y1; y++) for (let x = H.x0; x <= H.x1; x++) { const k = lab[y * w + x]; if (k === hk || k === c) { mx += x; my += y; n++; } }
      mx /= n; my /= n; let sxx = 0; let syy = 0; let sxy = 0;
      for (let y = H.y0; y <= H.y1; y++) for (let x = H.x0; x <= H.x1; x++) { const k = lab[y * w + x]; if (k === hk || k === c) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); } }
      const best = [];
      for (const th of [0, Math.PI / 4]) {
        const ux = Math.cos(th); const uy = Math.sin(th); const ext = [[-Infinity], [-Infinity], [-Infinity], [-Infinity]];
        for (let y = H.y0; y <= H.y1; y++) for (let x = H.x0; x <= H.x1; x++) {
          const k = lab[y * w + x]; if (k !== hk && k !== c) continue;
          const a = (x - mx) * ux + (y - my) * uy; const b = -(x - mx) * uy + (y - my) * ux;
          const s = [a + b, a - b, -a - b, -a + b];
          for (let q = 0; q < 4; q++) if (s[q] > ext[q][0]) ext[q] = [s[q], x + 0.5, y + 0.5];
        }
        // a good corner set spans the region: pick the turn whose quad has the larger area
        const P = ext.map((e) => [e[1], e[2]]); let A = 0;
        for (let q = 0; q < 4; q++) { const p = P[q]; const r = P[(q + 1) % 4]; A += p[0] * r[1] - r[0] * p[1]; }
        best.push({ A: Math.abs(A) / 2, P });
      }
      const corners = best[0].A >= best[1].A ? best[0].P : best[1].P;
      out.push({ x: C.sx / C.area + 0.5, y: C.sy / C.area + 0.5, size: Math.sqrt(C.area + H.area), corners });
    }
    return out;
  }
  // least-squares perspective map grid (X,Y) -> image (x,y), from pairs [[X,Y,x,y]...]
  function homography(pairs) {
    const A = []; const b = [];
    for (const [X, Y, x, y] of pairs) {
      A.push([X, Y, 1, 0, 0, 0, -X * x, -Y * x]); b.push(x);
      A.push([0, 0, 0, X, Y, 1, -X * y, -Y * y]); b.push(y);
    }
    const M = Array.from({ length: 8 }, () => new Array(9).fill(0));
    for (let r = 0; r < A.length; r++) for (let i = 0; i < 8; i++) { for (let j = 0; j < 8; j++) M[i][j] += A[r][i] * A[r][j]; M[i][8] += A[r][i] * b[r]; }
    for (let i = 0; i < 8; i++) {
      let p = i; for (let r = i + 1; r < 8; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
      [M[i], M[p]] = [M[p], M[i]]; if (Math.abs(M[i][i]) < 1e-12) return null;
      for (let r = 0; r < 8; r++) if (r !== i) { const f = M[r][i] / M[i][i]; for (let j = i; j < 9; j++) M[r][j] -= f * M[i][j]; }
    }
    const hh = M.map((row, i) => row[8] / row[i]);
    return (X, Y) => { const d = hh[6] * X + hh[7] * Y + 1; return [(hh[0] * X + hh[1] * Y + hh[2]) / d, (hh[3] * X + hh[4] * Y + hh[5]) / d]; };
  }
  const FINDER = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
  // alignment square centres, versions 1-10 (bigger codes: no rescue)
  const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
  // the patterns every QR code has, put back
  function restore(m, N) {
    const put = (r0, c0) => { for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) m[r0 + r][c0 + c] = +FINDER[r][c]; };
    put(0, 0); put(0, N - 7); put(N - 7, 0);
    for (let i = 0; i < 8; i++) { m[7][i] = 0; m[i][7] = 0; m[7][N - 1 - i] = 0; m[i][N - 8] = 0; m[N - 8][i] = 0; m[N - 1 - i][7] = 0; }
    for (let i = 8; i < N - 8; i++) { m[6][i] = i % 2 ? 0 : 1; m[i][6] = i % 2 ? 0 : 1; }
    const v = (N - 17) / 4; const al = ALIGN[v] || []; const last = al[al.length - 1];
    for (const ar of al) for (const ac of al) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === last) || (ar === last && ac === 6)) continue; // under the finders
      for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) m[ar + r][ac + c] = Math.max(Math.abs(r), Math.abs(c)) === 1 ? 0 : 1;
    }
    m[N - 8][8] = 1; // the dark module
    return m;
  }
  // a clean copy of the matrix as a luminance image (3 px a square, 4 squares of quiet zone)
  function render(m, N, mirror) {
    const s = 3; const q = 4; const W = (N + 2 * q) * s; const lum = new Uint8ClampedArray(W * W).fill(255);
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      if (!(mirror ? m[c][r] : m[r][c])) continue;
      for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) lum[((q + r) * s + y) * W + (q + c) * s + x] = 0;
    }
    return { lum, w: W, h: W, map: (x, y) => [x, y] };
  }
  function sample(base, map, k, N) {
    const v = []; const bw = base.w; const bh = base.h; const L = base.lum;
    const at = (x, y) => {
      x *= k; y *= k; const x0 = Math.floor(x); const y0 = Math.floor(y);
      if (x0 < 0 || y0 < 0 || x0 >= bw - 1 || y0 >= bh - 1) return 255;
      const tx = x - x0; const ty = y - y0; const i = y0 * bw + x0;
      return (L[i] * (1 - tx) + L[i + 1] * tx) * (1 - ty) + (L[i + bw] * (1 - tx) + L[i + bw + 1] * tx) * ty;
    };
    for (let r = 0; r < N; r++) {
      const row = [];
      for (let c = 0; c < N; c++) {
        const s = [];
        for (const dy of [-0.22, 0, 0.22]) for (const dx of [-0.22, 0, 0.22]) { const [x, y] = map(c + 0.5 + dx, r + 0.5 + dy); s.push(at(x, y)); }
        s.sort((a, b) => a - b); row.push(s[4]);
      }
      v.push(row);
    }
    return v;
  }
  // black or white: against the mean of the k x k squares around (k = 0: one cut for all)
  function decide(v, N, k) {
    let cut = 0;
    if (!k) { const all = v.flat().sort((a, b) => a - b); cut = (all[Math.floor(all.length * 0.15)] + all[Math.floor(all.length * 0.85)]) / 2; }
    return v.map((row, r) => row.map((x, c) => {
      if (!k) return x < cut ? 1 : 0;
      let t = 0; let n = 0;
      for (let rr = Math.max(0, r - (k >> 1)); rr <= Math.min(N - 1, r + (k >> 1)); rr++) for (let cc = Math.max(0, c - (k >> 1)); cc <= Math.min(N - 1, c + (k >> 1)); cc++) { t += v[rr][cc]; n++; }
      return x < t / n ? 1 : 0;
    }));
  }
  function tryTriple(D, base, k, A, B, C, readPure) {
    // A = top-left (the corner), B = top-right, C = bottom-left
    const ux = B.x - A.x; const uy = B.y - A.y; const vx = C.x - A.x; const vy = C.y - A.y;
    const du = Math.hypot(ux, uy); const dv = Math.hypot(vx, vy);
    // module sizes along each side, from the hole widths (5 squares) of the finders there
    const span = (F, ex, ey) => { const p = F.corners.map(([x, y]) => (x - F.x) * ex + (y - F.y) * ey); return (Math.max(...p) - Math.min(...p)) / 5; };
    const mu = (span(A, ux / du, uy / du) + span(B, ux / du, uy / du)) / 2; const mv = (span(A, vx / dv, vy / dv) + span(C, vx / dv, vy / dv)) / 2;
    const est = ((du / mu + 7) + (dv / mv + 7)) / 2;
    const vers = []; for (let v = 1; v <= 10; v++) vers.push(v);
    vers.sort((p, q) => Math.abs(17 + 4 * p - est) - Math.abs(17 + 4 * q - est));
    for (const ver of vers.slice(0, 2)) {
      const N = 17 + 4 * ver; if (Math.abs(N - est) > 6) continue;
      // hole corners: in each finder, sorted by position along u then v
      const grid = (F, c0, r0) => {
        const s = F.corners.map(([x, y]) => ({ x, y, a: (x - A.x) * ux + (y - A.y) * uy, b: (x - A.x) * vx + (y - A.y) * vy }));
        const byA = s.slice().sort((p, q) => p.a - q.a); const left = byA.slice(0, 2).sort((p, q) => p.b - q.b); const right = byA.slice(2).sort((p, q) => p.b - q.b);
        const centre = [[c0 + 3.5, r0 + 3.5, F.x, F.y]];
        if (F.ghost) return centre.concat(centre, centre); // a guessed finder: only its centre counts
        return [[c0 + 1, r0 + 1, left[0]], [c0 + 6, r0 + 1, right[0]], [c0 + 6, r0 + 6, right[1]], [c0 + 1, r0 + 6, left[1]]].map(([X, Y, p]) => [X, Y, p.x, p.y]).concat(centre);
      };
      const pairs = grid(A, 0, 0).concat(grid(B, N - 7, 0), grid(C, 0, N - 7));
      let H = homography(pairs); if (!H) continue;
      // three finders leave the far corner to perspective guesswork: the small alignment
      // square near it (versions 2+) is looked for around where it should be; the best few
      // spots (and the guess itself) are each tried, the code's error correction picks
      const maps = [H];
      if (N >= 25) {
        const a = N - 6.5; const p0 = H(a, a); const px = H(a + 1, a); const py = H(a, a + 1);
        const ex = [px[0] - p0[0], px[1] - p0[1]]; const ey = [py[0] - p0[0], py[1] - p0[1]];
        const lumAt = (x, y) => { const X = Math.round(x * k); const Y = Math.round(y * k); return X < 0 || Y < 0 || X >= base.w || Y >= base.h ? 255 : base.lum[Y * base.w + X]; };
        const cell = (x, y) => { const s5 = [lumAt(x, y), lumAt(x - 0.2 * ex[0], y - 0.2 * ex[1]), lumAt(x + 0.2 * ex[0], y + 0.2 * ex[1]), lumAt(x - 0.2 * ey[0], y - 0.2 * ey[1]), lumAt(x + 0.2 * ey[0], y + 0.2 * ey[1])].sort((p, q) => p - q); return s5[2]; };
        const spots = [];
        for (let sy = -1.5; sy <= 1.5; sy += 0.5) for (let sx = -1.5; sx <= 1.5; sx += 0.5) {
          const cx = p0[0] + sx * ex[0] + sy * ey[0]; const cy = p0[1] + sx * ex[1] + sy * ey[1];
          let dk = 0; let lt = 0;
          for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) {
            const val = cell(cx + c * ex[0] + r * ey[0], cy + c * ex[1] + r * ey[1]);
            if (Math.max(Math.abs(r), Math.abs(c)) === 1) lt += val / 8; else dk += val / 17;
          }
          if (sx || sy) spots.push({ score: lt - dk, x: cx, y: cy });
        }
        spots.sort((p, q) => q.score - p.score);
        for (const sp of spots.slice(0, 5)) {
          if (sp.score < 8) break;
          const H2 = homography(pairs.concat([0, 1, 2, 3].map(() => [a, a, sp.x, sp.y]))); if (H2) maps.push(H2);
        }
      }
      // the finders seen and the timing rows must look right on this grid, or no decoding
      const plausible = (v) => {
        const m = decide(v, N, 5); let ok = 0; let n = 0;
        for (const [F, r0, c0] of [[A, 0, 0], [B, 0, N - 7], [C, N - 7, 0]]) {
          if (F.ghost) continue;
          for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) { n++; if (m[r0 + r][c0 + c] === +FINDER[r][c]) ok++; }
        }
        let t = 0; for (let i = 8; i < N - 8; i++) { if (m[6][i] === (i % 2 ? 0 : 1)) t++; if (m[i][6] === (i % 2 ? 0 : 1)) t++; }
        return ok / n > 0.8 && t / (2 * (N - 16)) > 0.6;
      };
      // a read counts once two different black-and-white versions of the grid give the same
      // text: one alone could be error correction landing on a wrong but valid message
      const votes = new Map();
      for (const M of maps) {
        const v = sample(base, M, k, N);
        if (!plausible(v)) continue;
        for (const kk of [5, 7, 0, 9]) {
          const m = restore(decide(v, N, kk), N); const sig = m.map((row) => row.join('')).join('');
          for (const mirror of [false, true]) {
            const r = readPure(render(m, N, mirror));
            if (!r || !r.length) continue;
            const t = r[0].text; const e = votes.get(t) || { sigs: new Set(), M };
            e.sigs.add(sig); votes.set(t, e);
            if (e.sigs.size >= 2) {
              const pts = [[0, 0], [N, 0], [N, N], [0, N]].map(([X, Y]) => { const [x, y] = e.M(X, Y); return [x * k, y * k]; });
              return { text: t, pts };
            }
            break; // the mirrored copy of the same grid adds nothing
          }
        }
      }
    }
    return null;
  }
  // a finder's two grid directions, one square long each (its hole is 5 squares wide)
  function axes(F) {
    const [c0, c1, c2, c3] = F.corners;
    const d1 = [(c0[0] - c3[0] + c1[0] - c2[0]) / 10, (c0[1] - c3[1] + c1[1] - c2[1]) / 10];
    const d2 = [(c0[0] - c1[0] + c3[0] - c2[0]) / 10, (c0[1] - c1[1] + c3[1] - c2[1]) / 10];
    return [d1, d2];
  }
  // a finder where one is hidden (glare, a reflection): F's shape moved to (x, y)
  const ghost = (F, x, y) => ({ x, y, size: F.size, corners: F.corners.map(([cx, cy]) => [cx - F.x + x, cy - F.y + y]), ghost: true });
  function cross(p, d, q, e) { // where the lines p + s d and q + t e meet
    const den = d[0] * e[1] - d[1] * e[0]; if (Math.abs(den) < 1e-9) return null;
    const s = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / den; return [p[0] + s * d[0], p[1] + s * d[1]];
  }
  // two finders seen, the third guessed: as the corner between them (they are top-right and
  // bottom-left) or beside one of them (they are a side of the code)
  function guesses(A, B) {
    const out = []; const AB = [B.x - A.x, B.y - A.y]; const len = Math.hypot(AB[0], AB[1]);
    for (const da of axes(A)) for (const db of axes(B)) {
      const X = cross([A.x, A.y], da, [B.x, B.y], db); if (!X) continue;
      const dA = Math.hypot(X[0] - A.x, X[1] - A.y); const dB = Math.hypot(X[0] - B.x, X[1] - B.y);
      if (dA < len * 0.4 || dB < len * 0.4 || dA > len * 1.2 || dB > len * 1.2) continue;
      out.push([ghost(dA < dB ? A : B, X[0], X[1]), A, B]); // [corner, other two]
    }
    for (const [P, Q] of [[A, B], [B, A]]) {
      // P is the corner; the third finder lies along P's axis most across AB, as far as Q
      const [d1, d2] = axes(P); const u = [AB[0] / len, AB[1] / len];
      const dd = Math.abs(d1[0] * u[0] + d1[1] * u[1]) / Math.hypot(...d1) < Math.abs(d2[0] * u[0] + d2[1] * u[1]) / Math.hypot(...d2) ? d1 : d2;
      const n = Math.hypot(dd[0], dd[1]);
      for (const sg of [1, -1]) out.push([P, Q, ghost(P, P.x + sg * dd[0] / n * len, P.y + sg * dd[1] / n * len)]);
    }
    return out;
  }
  function corner3(A, B, C) { // A the corner: B right of it, C below it (clockwise in the photo)
    const ax = B.x - A.x; const ay = B.y - A.y; const bx = C.x - A.x; const by = C.y - A.y;
    return ax * by - ay * bx > 0 ? [A, B, C] : [A, C, B];
  }
  self.QRedRescue = function (base, readPure, until) {
    const t0 = Date.now(); const D = (self.QRedScaled || ((b) => b))(base, 960); const k = base.w / D.w;
    const seen = new Set(); const found = []; const I = integral(D); const cache = {};
    const findersAt = (div) => cache[div] || (cache[div] = finders(D, binarize(D, Math.max(9, Math.round(Math.max(D.w, D.h) / div) | 1), I)));
    for (const div of [10, 18, 6]) {
      if (Date.now() > until) break;
      const F = findersAt(div).filter((f) => !found.some((g) => g.pts && inside(f, g.pts, k)));
      if (F.length < 3 || F.length > 30) continue;
      for (let i = 0; i < F.length; i++) for (let j = 0; j < F.length; j++) for (let l = j + 1; l < F.length; l++) {
        if (i === j || i === l || Date.now() > until) continue;
        const A = F[i]; const B = F[j]; const C = F[l];
        const s = [A.size, B.size, C.size]; if (Math.max(...s) / Math.min(...s) > 2.6) continue;
        // A is the corner: the two others at a roughly right angle as seen (perspective: 35-145 degrees)
        const ax = B.x - A.x; const ay = B.y - A.y; const bx = C.x - A.x; const by = C.y - A.y;
        const cos = (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by)); if (Math.abs(cos) > 0.82) continue;
        const d1 = Math.hypot(ax, ay); const d2 = Math.hypot(bx, by); if (d1 / d2 > 2.8 || d2 / d1 > 2.8) continue;
        if (Math.min(d1, d2) < A.size * 1.6) continue;
        // B to the right of the corner, C below it (clockwise): otherwise swap
        const cross = ax * by - ay * bx; const [P, Q] = cross > 0 ? [B, C] : [C, B];
        const key = [i, j, l].sort().join(','); if (seen.has(key + ',' + i)) continue; seen.add(key + ',' + i);
        const r = tryTriple(D, base, k, A, P, Q, readPure);
        if (r && !found.some((f) => f.text === r.text)) found.push(r);
      }
      if (found.length) break;
    }
    // only two finders to be seen (the third under a reflection or glare): guess it
    for (const div of found.length ? [] : [10, 18]) {
      if (Date.now() > until) break;
      const F = findersAt(div); if (F.length < 2 || F.length > 12) continue;
      for (let i = 0; i < F.length && !found.length; i++) for (let j = i + 1; j < F.length && !found.length; j++) {
        if (Date.now() > until) break;
        const A = F[i]; const B = F[j]; if (Math.max(A.size, B.size) / Math.min(A.size, B.size) > 2) continue;
        const d = Math.hypot(B.x - A.x, B.y - A.y); if (d < 1.6 * Math.max(A.size, B.size) || d > 12 * Math.max(A.size, B.size)) continue;
        for (const [P, Q, R] of guesses(A, B)) {
          const [X, Y, Z] = corner3(P, Q, R);
          const r = tryTriple(D, base, k, X, Y, Z, readPure);
          if (r) { found.push(r); break; }
        }
      }
    }
    self.QRED_RESCUE_MS = Date.now() - t0;
    return found;
  };
  function inside(f, pts, k) { // finder centre inside an already found code
    let c = false; const x = f.x * k; const y = f.y * k;
    for (let i = 0, j = 3; i < 4; j = i++) { const [xi, yi] = pts[i]; const [xj, yj] = pts[j]; if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c; }
    return c;
  }
})();
