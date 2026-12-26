// AI bill scanning, browser side.
//
// The photo is compressed here first (long edge 1600 px, JPEG) so the upload stays small and the
// phone's data plan is not spent sending a 6 MB photo. It is then posted to /api/scan, which is a
// Vercel function holding the vision-model key; the browser never sees that key.
//
// AI scanning is only ever an attempt. Every way it can fail — the switch is off, the site is
// hosted without the function, the network is down, the request is slow, the answer is not a
// bill — comes back as { ok:false, reason }, and the caller then reads the photo on the device
// with Tesseract. Nothing here throws for an expected failure.

import { SCAN_LIMITS } from './scanparse.js';
import { scanReview } from './views.js';

export const SCAN_KEY = 'hs-scan-ai';          // 'off' keeps every photo on the device
export const SCAN_ENDPOINT = '/api/scan';
export const SCAN_TIMEOUT_MS = 25000;
export const SCAN_COOLDOWN_MS = 2500;          // between two scans from this tab
export const SCAN_SESSION_MAX = 20;            // scans per page load, a guard against a loop

let inFlight = false;
let lastAt = 0;
let count = 0;

/** resetScanGate() — for tests: forget the in-flight flag, the cooldown and the count. */
export function resetScanGate() { inFlight = false; lastAt = 0; count = 0; }

/** aiScanOn(storage) — true unless the person turned AI scanning off. On by default. */
export function aiScanOn(storage) {
  try { return storage.getItem(SCAN_KEY) !== 'off'; } catch { return true; }
}

/** setAiScan(storage, on) — remember the choice (never throws when storage is blocked). */
export function setAiScan(storage, on) {
  try { storage.setItem(SCAN_KEY, on ? 'on' : 'off'); return true; } catch { return false; }
}

/** bytesOf(dataUrl) — the size of the image a data URL carries. */
export function bytesOf(dataUrl) {
  const s = String(dataUrl || '');
  const comma = s.indexOf(',');
  if (comma < 0) return 0;
  const b64 = s.slice(comma + 1).replace(/\s+/g, '');
  return Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0);
}

/**
 * toDataUrl(blob) — a blob as a base64 data URL.
 * Read through blob.arrayBuffer() where that exists (every current browser, and Node), with
 * FileReader kept as the older-Safari path. Returns '' when the blob cannot be read at all.
 */
export async function toDataUrl(blob) {
  if (typeof blob === 'string') return blob;
  if (blob && typeof blob.arrayBuffer === 'function') {
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      const type = (blob.type || 'image/jpeg').toLowerCase();
      return `data:${type};base64,${btoa(binary)}`;
    } catch { /* fall through to FileReader */ }
  }
  if (typeof FileReader === 'undefined') return '';
  return await new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => resolve('');
    r.readAsDataURL(blob);
  });
}

/**
 * compressPhoto(blob, { maxEdge, quality }) — the photo as a small JPEG.
 * Returns { blob, mediaType }. In a browser without canvas (or with a blob it cannot decode —
 * HEIC, a PDF) the original blob is handed back untouched and the server does the size check.
 */
export async function compressPhoto(blob, { maxEdge = SCAN_LIMITS.scanEdge, quality = 0.82 } = {}) {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') {
    return { blob, mediaType: (blob && blob.type) || 'image/jpeg' };
  }
  let bitmap;
  try { bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch { return { blob, mediaType: (blob && blob.type) || 'image/jpeg' }; }
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width || 1, bitmap.height || 1));
    const w = Math.max(1, Math.round((bitmap.width || 1) * scale));
    const h = Math.max(1, Math.round((bitmap.height || 1) * scale));
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { blob, mediaType: (blob && blob.type) || 'image/jpeg' };
    // a white background, so a transparent PNG does not arrive as black
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    const out = typeof canvas.convertToBlob === 'function'
      ? await canvas.convertToBlob({ type: 'image/jpeg', quality })
      : await new Promise((resolve) => canvas.toBlob((b) => resolve(b || null), 'image/jpeg', quality));
    if (!out) return { blob, mediaType: (blob && blob.type) || 'image/jpeg' };
    return { blob: out, mediaType: 'image/jpeg' };
  } finally {
    try { bitmap.close?.(); } catch { /* older browsers */ }
  }
}

/**
 * scanWithAI(blob, opts) — ask /api/scan about a photo.
 * opts: { fetchImpl, endpoint, timeoutMs, now, storage, force }
 * Returns { ok:true, source:'ai', review, raw } or { ok:false, reason, error }.
 * reason: 'disabled' (switch off), 'cooldown', 'busy', 'too-big', 'unreadable' (no data URL),
 * 'http' (server said no — 404 means this host has no scanning function), 'rate' (429),
 * 'timeout', 'network', 'no-items', 'bad-answer'.
 */
export async function scanWithAI(blob, opts = {}) {
  const {
    fetchImpl = typeof fetch === 'function' ? fetch : null,
    endpoint = SCAN_ENDPOINT,
    timeoutMs = SCAN_TIMEOUT_MS,
    now = Date.now(),
    storage = safeStorage(),
    force = false,
  } = opts;

  if (!force && !aiScanOn(storage)) return { ok: false, reason: 'disabled', error: 'AI scanning is switched off.' };
  if (!fetchImpl) return { ok: false, reason: 'network', error: 'No network here.' };
  if (inFlight) return { ok: false, reason: 'busy', error: 'A scan is already running.' };
  // The cooldown and the per-page count are a guard against a page that scans in a loop. A person
  // pressing "Try AI again" is not a loop: they saw the failure and asked for this one scan.
  if (!force) {
    if (count >= SCAN_SESSION_MAX) return { ok: false, reason: 'cooldown', error: 'Too many scans in one go — reload the page.' };
    if (lastAt && now - lastAt < SCAN_COOLDOWN_MS) return { ok: false, reason: 'cooldown', error: 'Just a moment — try again in a second.' };
  }

  const started = now;
  inFlight = true;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const shrunk = await compressPhoto(blob);
    const dataUrl = await toDataUrl(shrunk.blob);
    if (!dataUrl || !dataUrl.startsWith('data:')) return { ok: false, reason: 'unreadable', error: 'That photo could not be prepared for scanning.' };
    const bytes = bytesOf(dataUrl);
    if (bytes > SCAN_LIMITS.maxImageBytes) return { ok: false, reason: 'too-big', error: `The photo is ${(bytes / (1024 * 1024)).toFixed(1)} MB after shrinking — too big to scan.` };

    count += 1;
    lastAt = started;
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: dataUrl, mediaType: shrunk.mediaType }),
      signal: controller ? controller.signal : undefined,
    });

    let body = null;
    try { body = await res.json(); } catch { body = null; }

    if (!res.ok) {
      const reason = res.status === 429 ? 'rate' : res.status === 422 ? 'no-items' : 'http';
      return { ok: false, reason, error: (body && body.error) || `Scanning answered ${res.status}.` };
    }
    if (!body || body.ok !== true || !Array.isArray(body.items) || !body.items.length) {
      return { ok: false, reason: 'bad-answer', error: (body && body.error) || 'The scan did not return a bill.' };
    }

    const review = scanReview({
      source: 'ai',
      items: body.items.map((i, n) => ({ id: i.id || `ai-${n}`, name: i.name, qty: i.qty, lineTotal: i.lineTotal })),
      charges: (body.charges || []).map((c, n) => ({ id: c.id || `aic-${n}`, label: c.label, amount: c.amount })),
      billTotal: body.billTotal == null ? null : body.billTotal,
    });
    return { ok: true, source: 'ai', review, raw: body };
  } catch (e) {
    const aborted = e && (e.name === 'AbortError' || e.name === 'TimeoutError');
    return {
      ok: false,
      reason: aborted ? 'timeout' : 'network',
      error: aborted ? 'The scanning service took too long.' : 'The scanning service could not be reached.',
    };
  } finally {
    if (timer) clearTimeout(timer);
    inFlight = false;
  }
}

function safeStorage() {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}
