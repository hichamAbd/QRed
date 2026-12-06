// QRed's own readers for barcodes ZXing doesn't know:
//   1D: Code 11, MSI Plessey, Plessey, Industrial (Standard) 2 of 5, IATA 2 of 5
//   postal: POSTNET and PLANET (US), Royal Mail 4-State (UK), Australia Post
// QRedExtra.read(L) takes a patch {lum, w, h} with the bars upright and returns
// [{text, format, points}] (points in the patch's own pixels).
// 1D results must come out the same on at least two rows, and the codes with a check
// digit or CRC must pass it, so random stripes don't turn into a "code".
(function () {
  // ---------- rows of bars, measured to a fraction of a pixel ----------
  function rowRuns(L, y) {
    const r = L.lum.subarray(y * L.w, (y + 1) * L.w);
    const s = Array.from(r).sort((a, b) => a - b);
    const lo = s[Math.floor(s.length * 0.05)]; const hi = s[Math.floor(s.length * 0.95)];
    if (hi - lo < 50) return null;
    const t = (lo + hi) / 2;
    const edges = []; // positions where the row crosses the threshold
    for (let x = 0; x < L.w - 1; x++) {
      const a = r[x] - t; const b = r[x + 1] - t;
      if ((a < 0) !== (b < 0)) edges.push(x + a / (a - b));
    }
    if (edges.length < 10) return null;
    const runs = []; // {dark, w, x}: the run between two crossings, dark if its middle is
    for (let i = 0; i < edges.length - 1; i++) runs.push({ dark: r[Math.round((edges[i] + edges[i + 1]) / 2)] < t, w: edges[i + 1] - edges[i], x: edges[i] });
    return { runs, start: edges[0], end: edges[edges.length - 1] };
  }
  // The same row measured by how dark each pixel is: a bar thinner than a pixel only turns
  // a pixel grey and never crosses the threshold, but its darkness still adds up to its width.
  // Bars are found between the row's light peaks, spaces between its dark peaks.
  function rowRunsCoverage(L, y) {
    const r = L.lum.subarray(y * L.w, (y + 1) * L.w);
    const s = Array.from(r).sort((a, b) => a - b);
    const lo = s[Math.floor(s.length * 0.03)]; const hi = s[Math.floor(s.length * 0.97)];
    if (hi - lo < 50) return null;
    const d = Array.from(r, (v) => Math.min(1, Math.max(0, (hi - v) / (hi - lo))));
    const delta = 0.07; const ext = []; // alternating light (max) and dark (min) peaks
    let lookFor = d[0] > 0.5 ? 'light' : 'dark'; let cand = 0;
    for (let x = 1; x < d.length; x++) {
      if (lookFor === 'dark') { if (d[x] > d[cand]) cand = x; else if (d[cand] - d[x] > delta) { ext.push({ x: cand, dark: true }); lookFor = 'light'; cand = x; } }
      else { if (d[x] < d[cand]) cand = x; else if (d[x] - d[cand] > delta) { ext.push({ x: cand, dark: false }); lookFor = 'dark'; cand = x; } }
    }
    const runs = [];
    for (let i = 1; i < ext.length - 1; i++) {
      const a = ext[i - 1].x; const b = ext[i + 1].x; const dark = ext[i].dark;
      let wsum = 0;
      for (let x = a + 1; x < b; x++) wsum += dark ? d[x] : 1 - d[x];
      wsum += 0.5 * (dark ? d[a] + d[b] : 2 - d[a] - d[b]);
      runs.push({ dark, w: wsum, x: (a + ext[i].x) / 2 });
    }
    if (runs.length < 10) return null;
    return { runs };
  }

  // pieces of a row between quiet zones (light runs much wider than the typical run)
  function segments(rr) {
    const ws = rr.runs.map((r) => r.w).sort((a, b) => a - b);
    const med = ws[Math.floor(ws.length / 2)] || 1;
    const out = []; let cur = [];
    for (const r of rr.runs) {
      if (!r.dark && r.w > Math.max(6 * med, 8)) { if (cur.length) out.push(cur); cur = []; continue; }
      if (!cur.length && !r.dark) continue;
      cur.push(r);
    }
    if (cur.length) out.push(cur);
    return out.map((seg) => { while (seg.length && !seg[seg.length - 1].dark) seg.pop(); return seg; }).filter((seg) => seg.length >= 9);
  }
  // narrow (0) or wide (1): the split of the sorted widths into two groups that are each
  // as tight as possible (pixel rounding makes a narrow bar 1 or 2 px, a wide one 3 or 4)
  function binarize(ws) {
    const s = [...ws].sort((a, b) => a - b); const n = s.length;
    const pre = [0]; const pre2 = [0];
    for (const v of s) { pre.push(pre[pre.length - 1] + v); pre2.push(pre2[pre2.length - 1] + v * v); }
    const sse = (i, j) => { const k = j - i; if (!k) return 0; const m = (pre[j] - pre[i]) / k; return pre2[j] - pre2[i] - k * m * m; };
    let best = Infinity; let at = -1;
    for (let i = 1; i < n; i++) { if (s[i] === s[i - 1]) continue; const e = sse(0, i) + sse(i, n); if (e < best) { best = e; at = i; } }
    if (at < 0) return { bits: ws.map(() => 0), ok: false, narrow: s[0] };
    const nm = (pre[at]) / at; const wm = (pre[n] - pre[at]) / (n - at);
    const t = (s[at - 1] + s[at]) / 2;
    const ok = wm / nm >= 1.7 && s[at] / s[at - 1] >= 1.25 && s[n - 1] < wm * 1.8 && s[0] > nm * 0.4;
    return { bits: ws.map((v) => (v > t ? 1 : 0)), ok, narrow: nm, wide: wm };
  }

  // Bars and spaces sized separately (ink spreads: printed bars come out fatter or thinner
  // than the spaces between them).
  function binarize2(seg) {
    const bi = []; const si = [];
    seg.forEach((r, i) => (r.dark ? bi : si).push(i));
    const b = binarize(bi.map((i) => seg[i].w)); const sp = binarize(si.map((i) => seg[i].w));
    const bits = new Array(seg.length);
    bi.forEach((i, k) => { bits[i] = b.bits[k]; }); si.forEach((i, k) => { bits[i] = sp.bits[k]; });
    return { bits, ok: b.ok && sp.ok };
  }
  // try the joint sizing first, then bars and spaces apart
  function sizings(seg) { const a = binarize(seg.map((r) => r.w)); const b = binarize2(seg); return [a, b].filter((x) => x.ok); }

  // ---------- Code 11 ----------
  const C11 = { '00001': '0', '10001': '1', '01001': '2', '11000': '3', '00101': '4', '10100': '5', '01100': '6', '00011': '7', '10010': '8', '10000': '9', '00100': '-', '00110': '*' };
  const c11v = (c) => (c === '-' ? 10 : +c);
  function c11check(data, maxW) {
    let s = 0; let w = 1;
    for (let i = data.length - 1; i >= 0; i--) { s += c11v(data[i]) * w; w = w === maxW ? 1 : w + 1; }
    const v = s % 11; return v === 10 ? '-' : String(v);
  }
  function code11(seg) {
    if ((seg.length + 1) % 6) return null;
    for (const b of sizings(seg)) { const r = code11Bits(b.bits, seg.length); if (r) return r; }
    return null;
  }
  function code11Bits(bits, n) {
    const b = { bits };
    let s = '';
    for (let i = 0; i < n; i += 6) {
      const ch = C11[b.bits.slice(i, i + 5).join('')]; if (!ch) return null;
      if (i + 5 < n && b.bits[i + 5]) return null; // gap between characters is narrow
      s += ch;
    }
    if (s[0] !== '*' || s[s.length - 1] !== '*') return null;
    const d = s.slice(1, -1);
    if (d.length < 3 || d.includes('*')) return null;
    const a = d.slice(0, -2); const ck = d.slice(-2);
    if (a.length >= 1 && c11check(a, 10) === ck[0] && c11check(a + ck[0], 9) === ck[1]) return a;
    const a1 = d.slice(0, -1);
    if (c11check(a1, 10) === d.slice(-1)) return a1;
    return { text: d, format: 'CODE_11', unchecked: true }; // many printers leave the check digits out
  }

  // ---------- MSI Plessey ----------
  function luhn(d) { let s = 0; for (let i = 0; i < d.length; i++) { let v = +d[d.length - 1 - i]; if (i % 2 === 0) { v *= 2; if (v > 9) v -= 9; } s += v; } return (10 - (s % 10)) % 10; }
  function msi(seg) {
    if (seg.length < 13 || (seg.length - 5) % 8) return null;
    for (const b of sizings(seg)) { const r = msiBits(b.bits, seg.length); if (r) return r; }
    return null;
  }
  function msiBits(bit, n0) {
    if (!(bit[0] === 1 && bit[1] === 0)) return null; // start: wide bar, narrow space
    const n = n0;
    if (!(bit[n - 3] === 0 && bit[n - 2] === 1 && bit[n - 1] === 0)) return null; // stop: narrow, wide, narrow
    let digits = '';
    for (let i = 2; i < n - 3; i += 8) {
      let v = 0;
      for (let k = 0; k < 4; k++) {
        const bb = bit[i + 2 * k]; const sp = bit[i + 2 * k + 1];
        if (bb === sp) return null; // a bit is either wide bar + narrow space, or the other way
        v = v * 2 + bb;
      }
      if (v > 9) return null;
      digits += v;
    }
    if (digits.length < 2) return null;
    const body = digits.slice(0, -1);
    if (luhn(body) === +digits.slice(-1)) return body; // with its usual check digit
    return { text: digits, format: 'MSI', unchecked: true };
  }

  // ---------- Plessey (UK) ----------
  const PLESSEY_GRID = [1, 1, 1, 1, 0, 1, 0, 0, 1];
  function plessey(seg) {
    for (const b of sizings(seg)) { const r = plesseyBits(b.bits, seg.length); if (r) return r; }
    return null;
  }
  function plesseyBits(bb0, n) {
    const b = { bits: bb0 }; const seg = { length: n };
    const bits = [];
    for (let i = 0; i + 1 < seg.length; i += 2) {
      const bb = b.bits[i]; const sp = b.bits[i + 1];
      if (bb === sp) break; // the end pattern starts with a wide bar and a wide space
      bits.push(bb);
    }
    if (bits.length < 4 + 4 + 8) return null;
    if (bits.slice(0, 4).join('') !== '1101') return null;
    for (let nd = Math.floor((bits.length - 12) / 4); nd >= 1; nd--) {
      const data = bits.slice(4, 4 + nd * 4); const crc = bits.slice(4 + nd * 4, 12 + nd * 4);
      if (crc.length < 8) continue;
      const chk = [...data, 0, 0, 0, 0, 0, 0, 0, 0];
      for (let i = 0; i < data.length; i++) if (chk[i]) for (let j = 0; j < 9; j++) chk[i + j] ^= PLESSEY_GRID[j];
      if (chk.slice(data.length).join('') !== crc.join('')) continue;
      let s = '';
      for (let i = 0; i < nd; i++) { const v = data[i * 4] + 2 * data[i * 4 + 1] + 4 * data[i * 4 + 2] + 8 * data[i * 4 + 3]; s += v.toString(16).toUpperCase(); }
      return s;
    }
    return null;
  }

  // ---------- 2 of 5 with the information in the bars only ----------
  const T25 = { '00110': '0', '10001': '1', '01001': '2', '11000': '3', '00101': '4', '10100': '5', '01100': '6', '00011': '7', '10010': '8', '01010': '9' };
  function bars25(seg) {
    const bars = seg.filter((r) => r.dark).map((r) => r.w); const spaces = seg.filter((r) => !r.dark).map((r) => r.w);
    const b = binarize(bars); if (!b.ok) return null;
    if (spaces.some((v) => v > b.narrow * 1.9)) return null; // spaces all narrow
    const k = b.bits.join('');
    let start = null; let stop = null; let fmt = null;
    if (k.startsWith('110') && k.endsWith('101')) { start = 3; stop = 3; fmt = 'INDUSTRIAL_25'; }
    else if (k.startsWith('00') && k.endsWith('10')) { start = 2; stop = 2; fmt = 'IATA_25'; }
    if (!fmt) return null;
    const mid = k.slice(start, k.length - stop);
    if (!mid.length || mid.length % 5) return null;
    let s = '';
    for (let i = 0; i < mid.length; i += 5) { const ch = T25[mid.slice(i, i + 5)]; if (!ch) return null; s += ch; }
    return s.length >= 2 ? { text: s, format: fmt, unchecked: true } : null;
  }

  const LINEAR = [
    { format: 'CODE_11', fn: code11 },
    { format: 'MSI', fn: msi },
    { format: 'PLESSEY', fn: plessey },
    { format: '25', fn: bars25 },
  ];
  function readLinear(L) {
    const votes = new Map();
    const rows = [];
    for (let k = 0; k < 9; k++) rows.push(Math.round(L.h * (0.3 + k * 0.05)));
    for (const y of rows) for (const measure of [rowRuns, rowRunsCoverage]) {
      const rr = measure(L, y); if (!rr) continue;
      for (const whole of segments(rr)) {
        // also without a stray mark at either end (a bit of caption or border left over)
        const tries = [whole];
        if (whole.length > 11) tries.push(whole.slice(2), whole.slice(0, -2), whole.slice(2, -2));
        for (const seg of tries) for (const dir of [seg, [...seg].reverse()]) {
          for (const d of LINEAR) {
            let res = d.fn(dir); if (!res) continue;
            if (typeof res === 'string') res = { text: res, format: d.format };
            const key = res.format + '\u0000' + res.text;
            const v = votes.get(key) || { ...res, n: 0, rows: new Set(), y, x0: Math.min(seg[0].x, seg[seg.length - 1].x), x1: Math.max(seg[0].x + seg[0].w, seg[seg.length - 1].x + seg[seg.length - 1].w) };
            v.rows.add(y); v.n = v.rows.size; votes.set(key, v);
          }
        }
      }
    }
    // codes without a check digit must agree on three rows, others on two
    return [...votes.values()].filter((v) => v.n >= (v.unchecked ? 3 : 2)).map((v) => ({ text: v.text, format: v.format, points: [[v.x0, v.y], [v.x1, v.y]] }));
  }

  // ---------- postal codes: bars of different heights ----------
  function readPostal(L) {
    const s = Array.from(L.lum).sort((a, b) => a - b);
    const lo = s[Math.floor(s.length * 0.03)]; const hi = s[Math.floor(s.length * 0.97)];
    if (hi - lo < 60) return [];
    const t = (lo + hi) / 2; const W = L.w; const H = L.h;
    // each column's longest dark run
    const top = new Int32Array(W).fill(-1); const bot = new Int32Array(W).fill(-1);
    for (let x = 0; x < W; x++) {
      let best = 0; let y = 0;
      while (y < H) {
        if (L.lum[y * W + x] >= t) { y++; continue; }
        let e = y; while (e < H && L.lum[e * W + x] < t) e++;
        if (e - y > best) { best = e - y; top[x] = y; bot[x] = e - 1; }
        y = e;
      }
      if (best < 3) top[x] = bot[x] = -1;
    }
    const bars = [];
    for (let x = 0; x < W;) {
      if (top[x] < 0) { x++; continue; }
      let e = x; let t0 = 1e9; let b0 = -1;
      while (e < W && top[e] >= 0) { t0 = Math.min(t0, top[e]); b0 = Math.max(b0, bot[e]); e++; }
      bars.push({ x0: x, x1: e, top: t0, bot: b0 });
      x = e;
    }
    if (bars.length < 20) return [];
    // keep the longest run of evenly spaced bars of similar width
    const ws = bars.map((b) => b.x1 - b.x0).sort((a, b) => a - b); const mw = ws[Math.floor(ws.length / 2)];
    const good = bars.filter((b) => b.x1 - b.x0 <= mw * 2.2 + 1);
    const gaps = []; for (let i = 1; i < good.length; i++) gaps.push(good[i].x0 - good[i - 1].x0);
    const sg = [...gaps].sort((a, b) => a - b); const mg = sg[Math.floor(sg.length / 2)];
    let runs = []; let cur = [good[0]];
    for (let i = 1; i < good.length; i++) { const g = good[i].x0 - good[i - 1].x0; if (g > mg * 0.6 && g < mg * 1.5) cur.push(good[i]); else { runs.push(cur); cur = [good[i]]; } }
    runs.push(cur);
    runs = runs.filter((r) => r.length >= 20);
    const out = [];
    for (const run of runs) {
      const tops = run.map((b) => b.top); const bots = run.map((b) => b.bot);
      const hgt = Math.max(...bots) - Math.min(...tops) + 1;
      const split = (v) => { const a = Math.min(...v); const b = Math.max(...v); return { lo: a, hi: b, mid: (a + b) / 2, spread: b - a }; };
      const T = split(tops); const B = split(bots);
      const asc = run.map((b) => (T.spread > hgt * 0.2 ? b.top < T.mid : true));
      const desc = run.map((b) => (B.spread > hgt * 0.2 ? b.bot > B.mid : true));
      const pts = [[run[0].x0, (T.lo + B.hi) / 2], [run[run.length - 1].x1, (T.lo + B.hi) / 2]];
      if (B.spread <= hgt * 0.2 && T.spread > hgt * 0.2) {
        const r = postnet(asc.map((v) => (v ? 1 : 0)));
        if (r) out.push({ ...r, points: pts });
      } else if (B.spread > hgt * 0.2 && T.spread > hgt * 0.2) {
        const st = run.map((b, i) => (asc[i] && desc[i] ? 'F' : asc[i] ? 'A' : desc[i] ? 'D' : 'T'));
        const r = rm4scc(st) || auspost(st) || rm4scc([...st].reverse().map(flip)) || auspost([...st].reverse().map(flip));
        if (r) out.push({ ...r, points: pts });
      }
    }
    return out;
  }
  const flip = (c) => (c === 'A' ? 'D' : c === 'D' ? 'A' : c); // read upside down

  const PN = ['11000', '00011', '00101', '00110', '01001', '01010', '01100', '10001', '10010', '10100'];
  function postnet(bits) {
    for (const b of [bits, [...bits].reverse()]) {
      if (b[0] !== 1 || b[b.length - 1] !== 1 || (b.length - 2) % 5) continue;
      const body = b.slice(1, -1).join('');
      let digits = ''; let planet = '';
      for (let i = 0; i < body.length; i += 5) {
        const g = body.slice(i, i + 5);
        const d = PN.indexOf(g); digits += d >= 0 ? d : '?';
        const p = PN.indexOf(g.replace(/./g, (c) => (c === '1' ? '0' : '1'))); planet += p >= 0 ? p : '?';
      }
      const sum = (s) => [...s].reduce((a, c) => a + +c, 0);
      if (!digits.includes('?') && digits.length >= 6 && sum(digits) % 10 === 0) return { text: digits.slice(0, -1), format: 'POSTNET' };
      if (!planet.includes('?') && planet.length >= 12 && sum(planet) % 10 === 0) return { text: planet.slice(0, -1), format: 'PLANET' };
    }
    return null;
  }

  // Royal Mail 4-State: a start bar, 4 bars per character, a check character, a stop bar.
  const RM_PAT = ['0011', '0101', '0110', '1001', '1010', '1100'];
  const RM_CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  function rm4scc(st) {
    if (st.length < 2 + 4 * 2 || (st.length - 2) % 4) return null;
    if (st[0] !== 'A' || st[st.length - 1] !== 'F') return null;
    const body = st.slice(1, -1);
    for (const topIsRow of [true, false]) {
      let s = ''; let rs = 0; let cs = 0; const vals = [];
      let bad = false;
      for (let i = 0; i < body.length; i += 4) {
        const g = body.slice(i, i + 4);
        const tp = g.map((c) => (c === 'F' || c === 'A' ? 1 : 0)).join('');
        const bp = g.map((c) => (c === 'F' || c === 'D' ? 1 : 0)).join('');
        const r = RM_PAT.indexOf(topIsRow ? tp : bp); const c = RM_PAT.indexOf(topIsRow ? bp : tp);
        if (r < 0 || c < 0) { bad = true; break; }
        vals.push([r + 1, c + 1]); s += RM_CH[r * 6 + c];
      }
      if (bad || s.length < 2) continue;
      for (const [r, c] of vals.slice(0, -1)) { rs += r; cs += c; }
      const cr = rs % 6 || 6; const cc = cs % 6 || 6;
      if (RM_CH[(cr - 1) * 6 + (cc - 1)] === s.slice(-1)) return { text: s.slice(0, -1), format: 'RM4SCC' };
    }
    return null;
  }

  // Australia Post: start and stop "AT", then the FCC (2 digits) and the DPID (8 digits), two bars a digit.
  const AU_N = ['00', '01', '02', '10', '11', '12', '20', '21', '22', '30'];
  const AU_V = { F: '0', A: '1', D: '2', T: '3' };
  function auspost(st) {
    if (![37, 52, 67].includes(st.length)) return null;
    const v = st.map((c) => AU_V[c]).join('');
    if (v.slice(0, 2) !== '13' || v.slice(-2) !== '13') return null;
    let digits = ''; let pad = false;
    for (let i = 2; i < 22; i += 2) {
      const pair = v.slice(i, i + 2);
      if (pair === '33' && digits.length >= 2) { pad = true; continue; } // tracker bars fill a short DPID
      const d = AU_N.indexOf(pair); if (d < 0 || pad) return null; digits += d;
    }
    const fcc = digits.slice(0, 2);
    if (!['11', '45', '59', '62', '87', '92'].includes(fcc)) return null;
    return { text: digits, format: 'AUSPOST' };
  }

  self.QRedExtra = {
    read(L) {
      const out = readLinear(L);
      return out.length ? out : readPostal(L);
    },
  };
})();
