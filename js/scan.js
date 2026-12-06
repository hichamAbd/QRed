// Turns a photo into barcode results, and text into a QR code (both via the worker).
// On Android, Chrome's own barcode reader answers first; the worker (ZXing plus QRed's
// own readers) always runs too, and on iPhone it does all the work.

const MAX_SIDE = 2048;
let worker = null; let seq = 0; const pending = new Map();

function getWorker() {
  if (!worker) {
    worker = new Worker('js/decode-worker.js');
    worker.onmessage = (e) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      if (e.data.partial) { if (p.onPartial) p.onPartial(e.data); return; }
      pending.delete(e.data.id); p.resolve(e.data);
    };
    worker.onerror = () => { for (const [id, p] of pending) { pending.delete(id); p.resolve({ error: 'worker', results: [] }); } worker = null; };
  }
  return worker;
}
function ask(msg, transfer, onPartial) {
  return new Promise((resolve) => { const id = ++seq; pending.set(id, { resolve, onPartial }); getWorker().postMessage({ ...msg, id }, transfer || []); });
}
export function warmUp() { ask({ type: 'ping' }); }

async function loadBitmap(file) {
  if (self.createImageBitmap) {
    try { return await createImageBitmap(file); } catch (e) { /* fall back to <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.decoding = 'async'; img.src = url;
    await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}

const NATIVE_NAMES = { pdf417: 'PDF_417', qr_code: 'QR_CODE', data_matrix: 'DATA_MATRIX', aztec: 'AZTEC', code_128: 'CODE_128', code_39: 'CODE_39', code_93: 'CODE_93', codabar: 'CODABAR', ean_13: 'EAN_13', ean_8: 'EAN_8', itf: 'ITF', upc_a: 'UPC_A', upc_e: 'UPC_E' };
async function nativeDetect(source, w, h) {
  if (!('BarcodeDetector' in self)) return null;
  try {
    const formats = await self.BarcodeDetector.getSupportedFormats();
    if (!formats || !formats.length) return null;
    const found = await new self.BarcodeDetector({ formats }).detect(source);
    const seen = new Set(); const out = [];
    for (const b of found) {
      const format = NATIVE_NAMES[b.format] || String(b.format).toUpperCase();
      const key = format + '\u0000' + b.rawValue;
      if (seen.has(key) || !b.rawValue) continue;
      seen.add(key);
      out.push({ text: b.rawValue, format, native: true, points: (b.cornerPoints || []).map((p) => [p.x / w, p.y / h]) });
    }
    return out;
  } catch (e) { return null; }
}

// Reads every code in a photo. Returns {w, h, results}. onPartial(results) gets the
// first codes found while the search for more goes on.
export async function scanFile(file, onPartial) {
  const bmp = await loadBitmap(file);
  const w0 = bmp.width || bmp.naturalWidth; const h0 = bmp.height || bmp.naturalHeight;
  if (!w0 || !h0) throw new Error('image');
  const s = Math.min(1, MAX_SIDE / Math.max(w0, h0));
  const w = Math.round(w0 * s); const h = Math.round(h0 * s);
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  // Chrome's own reader (Android) answers first; the worker still looks for what it missed
  // (several codes on a page, kinds it doesn't know), and the two lists are merged.
  const native = (await nativeDetect(canvas, w, h)) || [];
  if (native.length && onPartial) onPartial(native);
  const rgba = ctx.getImageData(0, 0, w, h).data.buffer;
  const r = await ask({ type: 'decode', w, h, rgba }, [rgba], (m) => { if (onPartial) onPartial([...native, ...(m.results || [])]); });
  const seen = new Set(); const results = [];
  for (const x of [...native, ...(r.results || [])]) { const k = x.format + '\u0000' + x.text; if (!seen.has(k)) { seen.add(k); results.push(x); } }
  if (bmp.close) bmp.close();
  canvas.width = canvas.height = 0;
  return { w: w0, h: h0, results };
}

// QR code for Make. Returns {size, data} or {error}.
export function encodeQR(text) { return ask({ type: 'encode', text }); }
