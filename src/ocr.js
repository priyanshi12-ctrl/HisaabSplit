// Client-side bill OCR — tesseract.js loaded from CDN at runtime, local models when present.
//
// A phone photo of a bill is not something OCR reads well straight out of the camera: it is
// sideways half the time, 4000 px wide, and lit unevenly. So every photo is prepared first:
// orientation is taken from the EXIF tag, the long edge is capped, the image is turned to
// grey, contrast is stretched and a threshold is applied. The prepared image is then read
// twice — once with English only, once with English + Hindi — and the better reading wins,
// because a printed bill is mostly English while a handwritten one often mixes in Hindi.

const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.esm.min.js';
const LOCAL = { workerPath: '/ocr/worker.min.js', corePath: '/ocr/', langPath: '/ocr/lang' };

// The OCR engine and its language models can be shipped with the app (public/ocr/) so a scan works
// offline and does not download 9 MB from a CDN. They are gitignored, so a deployment that has not
// shipped them would answer 404 to the probe that looks for them — and that 404 showed up in the
// console of every scan. Asking is therefore opt-in: the dev server uses the local files because
// they are on disk, and a production build uses them only when the build was told to
// (VITE_OCR_LOCAL=1, which also means the files were shipped). Otherwise the CDN is used directly,
// with nothing probed and nothing logged.
export function localOcrEnabled(env = {}) {
  return Boolean(env && (env.VITE_OCR_LOCAL === '1' || env.DEV === true));
}
const ENV = (typeof import.meta !== 'undefined' && import.meta.env) || {};

// A bill is a single column of text lines, sometimes a table: page segmentation mode 4.
// (6, a uniform block, breaks bills with two columns such as "item ₹ / item ₹".)
export const BILL_PSM = 4;
// Long edge cap — enough for a bill, small enough for a phone to chew through.
export const MAX_EDGE = 1600;
// Contrast: grey levels are stretched around this percentile before thresholding.
export const CONTRAST_CLIP = 0.02;

let workerPromise = null;

/**
 * progressValue(p) — the 0..1 progress out of what Tesseract hands to its logger.
 * It sends an event object ({status, progress}), so reading it as a number printed
 * "Reading the bill… NaN%" for every photo. Returns null when there is no progress to show.
 */
export function progressValue(p) {
  const raw = typeof p === 'number' ? p : (p && typeof p.progress === 'number' ? p.progress : null);
  if (raw == null || !isFinite(raw)) return null;
  return Math.max(0, Math.min(1, raw));
}

async function loadTesseract() {
  const m = await import(/* @vite-ignore */ TESS_URL);
  const T = (m.default && m.default.createWorker) ? m.default : m;
  if (!T || !T.createWorker) throw new Error('tesseract load failed');
  return T;
}

// ---------------- what can be tested without a browser ----------------

/**
 * otsuThreshold(hist) — the grey level (0..255) that best separates paper from ink.
 * hist is a 256-entry count of grey levels. Returns 127 for an image with no contrast.
 */
export function otsuThreshold(hist) {
  const total = hist.reduce((a, b) => a + b, 0);
  if (!total) return 127;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, bestVar = -1;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > bestVar) { bestVar = between; best = t; }
  }
  return best;
}

/**
 * cropRect(sel, image) — the rectangle to cut out of the photo, in image pixels, clamped to
 * the image. sel is a selection in *display* pixels ({ x, y, w, h }) and image is
 * { width, height } of the displayed photo plus { naturalWidth, naturalHeight } of the file.
 * A selection smaller than a few pixels falls back to the whole photo.
 */
export function cropRect(sel, image) {
  const iw = image.naturalWidth || image.width || 0;
  const ih = image.naturalHeight || image.height || 0;
  const dw = image.width || iw;
  const dh = image.height || ih;
  if (!iw || !ih) return { x: 0, y: 0, w: 0, h: 0 };
  if (!sel || !dw || !dh) return { x: 0, y: 0, w: iw, h: ih };
  const sx = iw / dw;
  const sy = ih / dh;
  const x = Math.max(0, Math.min(iw - 1, Math.round(sel.x * sx)));
  const y = Math.max(0, Math.min(ih - 1, Math.round(sel.y * sy)));
  const w = Math.max(0, Math.min(iw - x, Math.round(sel.w * sx)));
  const h = Math.max(0, Math.min(ih - y, Math.round(sel.h * sy)));
  // a stray click is not a crop
  if (w < 8 || h < 8) return { x: 0, y: 0, w: iw, h: ih };
  return { x, y, w, h };
}

/**
 * scoreBillText(text) — how much a reading looks like a bill. A line that ends in an amount
 * counts for the most, then amount-like numbers, then the words a bill prints ("total",
 * "gst", "bill"). Two readings of the same photo are compared with this.
 */
export function scoreBillText(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let score = 0;
  for (const line of lines) {
    const hasName = /[a-zA-Z\u0900-\u097F]{2,}/.test(line);
    const amounts = line.match(/\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?/g) || [];
    if (hasName && amounts.length) score += 3;
    score += Math.min(amounts.length, 3);
    if (/\b(total|grand total|sub ?total|gst|cgst|sgst|service charge|discount|bill)\b/i.test(line)) score += 2;
  }
  return score;
}

/**
 * englishIsEnough(text) — is this English-only reading already a whole printed bill? Then the second
 * pass (the Hindi model asked over the same photo) is not worth the time, and asking it can only
 * add noise to an English bill: it reads "Paneer" as Devanagari fragments and "₹" as "2".
 * True when the reading has no Devanagari, at least two lines that name something and end in an
 * amount, and a bill-sized score. A Hindi or Hinglish bill fails one of those and gets both passes.
 */
export function englishIsEnough(text) {
  const t = String(text || '');
  if (!t.trim() || /[\u0900-\u097F]/.test(t)) return false;
  const lines = t.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const priced = lines.filter(l => /[a-zA-Z]{3,}/.test(l) && /\d[\d,]*(?:\.\d+)?\s*$/.test(l)).length;
  return priced >= 2 && scoreBillText(t) >= 10;
}

/** pickBetterReadings({ eng, engHin }) — the reading with the higher bill score. */
export function pickBetterReadings(readings) {
  const eng = String(readings?.eng || '');
  const engHin = String(readings?.engHin || '');
  const sEng = scoreBillText(eng);
  const sEngHin = scoreBillText(engHin);
  // a tie goes to English + Hindi: it reads the English exactly as well, and the Hindi too
  const winner = sEngHin >= sEng ? 'eng+hin' : 'eng';
  return { text: winner === 'eng' ? eng : engHin, winner, engScore: sEng, engHinScore: sEngHin };
}

// ---------------- the browser side ----------------

let canvasCache = null;
function makeCanvas(w, h) {
  if (typeof document === 'undefined') return null;
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

/**
 * preprocessPhoto(file) — the pixels OCR actually gets: orientation fixed, long edge capped,
 * grey, contrast stretched, thresholded. Returns a Blob (PNG), or the original file when the
 * browser cannot do it (very old browsers, no canvas) — OCR then runs on the raw photo.
 */
export async function preprocessPhoto(file, opts = {}) {
  const maxEdge = opts.maxEdge || MAX_EDGE;
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') return file;
  let bitmap;
  try {
    // imageOrientation: 'from-image' applies the EXIF rotation, so a sideways photo is upright
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    return file;
  }
  try {
    // small screenshots are enlarged: at their own size the \u20b9 is read as a digit
    const long = Math.max(bitmap.width, bitmap.height);
    const scale = long < 1200 ? Math.min(4, 2800 / long) : Math.min(1, maxEdge / long);
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = makeCanvas(w, h);
    if (!canvas) return file;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    const data = img.data;
    const hist = new Array(256).fill(0);
    const grey = new Uint8ClampedArray(w * h);
    for (let i = 0, p = 0; i < data.length; i += 4, p++) {
      // luma, then a gentle contrast stretch around the paper white
      const g = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      grey[p] = g;
      hist[g]++;
    }
    const cut = otsuThreshold(hist);
    // ink stays black, paper goes white — OCR likes flat, high-contrast paper
    for (let p = 0, i = 0; p < grey.length; p++, i += 4) {
      const v = grey[p] > cut ? 255 : 0;
      data[i] = data[i + 1] = data[i + 2] = v;
      data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    if (typeof canvas.convertToBlob === 'function') return await canvas.convertToBlob({ type: 'image/png' });
    return await new Promise(resolve => canvas.toBlob(b => resolve(b || file), 'image/png'));
  } finally {
    try { bitmap.close?.(); } catch {}
  }
}

/**
 * cropPhoto(file, rect) — cut the chosen rectangle out of the file (in image pixels, see
 * cropRect) and return a PNG Blob. Returns the file itself when this is not possible.
 */
export async function cropPhoto(file, rect) {
  if (!rect || typeof document === 'undefined' || typeof createImageBitmap === 'undefined') return file;
  // an empty rectangle means the size was lost on the way here — read the whole photo rather
  // than hand Tesseract a 0×0 canvas (which is what used to make a cropped read fail silently)
  if (!(rect.w >= 8) || !(rect.h >= 8)) return file;
  let bitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { return file; }
  try {
    const canvas = makeCanvas(rect.w, rect.h);
    if (!canvas) return file;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
    if (typeof canvas.convertToBlob === 'function') return await canvas.convertToBlob({ type: 'image/png' });
    return await new Promise(resolve => canvas.toBlob(b => resolve(b || file), 'image/png'));
  } finally {
    try { bitmap.close?.(); } catch {}
  }
}

function createWorkerWith(Tesseract, langs, logger) {
  const local = canvasCache === true ? LOCAL : {};
  return Tesseract.createWorker(langs, 1, { ...local, logger }).catch(() =>
    Tesseract.createWorker(langs, 1, { logger })
  );
}

async function getWorker(logger) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const Tesseract = await loadTesseract();
      let localOk = false;
      if (localOcrEnabled(ENV)) {
        try { localOk = (await fetch('/ocr/worker.min.js', { method: 'HEAD' })).ok; } catch {}
      }
      canvasCache = localOk;
      const worker = await createWorkerWith(Tesseract, ['eng', 'hin'], logger);
      try { await worker.setParameters({ tessedit_pageseg_mode: String(BILL_PSM) }); } catch {}
      return worker;
    })();
  }
  return workerPromise;
}

/**
 * ocrImage(file, onProgress, opts) — read a bill from a photo.
 * Runs the English-only reading and the English + Hindi reading on the same prepared image
 * and keeps the better one (see pickBetterReadings). onProgress gets 0..1.
 * Returns the text, or '' when nothing was read.
 */
export async function ocrImage(file, onProgress, opts = {}) {
  // the worker reports progress as {status, progress} objects, not as a plain number
  const step = (from, to) => (p) => {
    const v = progressValue(p);
    if (v == null) return;
    onProgress?.(from + (to - from) * v);
  };
  const prepared = opts.skipPreprocess ? file : await preprocessPhoto(file, opts);
  let worker;
  try { worker = await getWorker(step(0, 0.1)); } catch (e) { workerPromise = null; throw e; }
  try { await worker.setParameters({ tessedit_pageseg_mode: String(BILL_PSM) }); } catch {}
  const recognize = async () => (await worker.recognize(prepared)).data.text || '';
  const useLangs = async (langs) => {
    if (typeof worker.reinitialize !== 'function') return false;
    await worker.reinitialize(langs, 1);
    try { await worker.setParameters({ tessedit_pageseg_mode: String(BILL_PSM) }); } catch {}
    return true;
  };
  // English first: a printed English bill reads cleanly that way, and the Hindi model only has
  // things to misread on it (₹ becomes 2, "Paneer" becomes Devanagari fragments).
  let eng = '';
  try {
    await useLangs('eng');
    eng = await recognize();
  } catch (e) { workerPromise = null; throw e; }
  let engHin = '';
  if (!englishIsEnough(eng)) {
    try {
      await useLangs(['eng', 'hin']);
      engHin = await recognize();
    } catch { engHin = ''; }
  }
  // leave the worker ready for the next photo
  try { await useLangs(['eng', 'hin']); } catch {}
  onProgress?.(1);
  if (!engHin) return eng;
  return pickBetterReadings({ eng, engHin }).text;
}
