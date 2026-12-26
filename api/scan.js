// POST /api/scan — read a bill photo with a vision model.
//
// The browser sends the compressed photo as a data URL; this function asks a vision model for one
// JSON object (items, quantities, line totals, charges, printed total), checks that answer here
// with the same validator the browser uses, and returns it. The API key lives only in the
// environment (VISION_API_KEY, or OPENAI_API_KEY); it is never sent to the browser and never
// logged. Nothing is stored: the photo is forwarded, read, and dropped.
//
// Limits: only POST, only a JPEG/PNG/WebP photo up to 4 MB, and a fixed number of scans per IP
// per window. The rate count is kept in this instance's memory — serverless instances are thrown
// away and several may run at once, so it slows abuse down rather than stopping it; for a hard
// limit put a firewall rule or Vercel's own rate limiting in front of this route.
//
// Environment:
//   VISION_API_KEY   the key (required — the route answers 503 without it)
//   VISION_MODEL     model name, default gpt-4o-mini
//   VISION_API_URL   chat-completions style endpoint, default OpenAI's
//   SCAN_MAX_PER_WINDOW  scans allowed per IP per window, default 8
//   SCAN_WINDOW_MS       window length in ms, default 600000 (10 minutes)

import { SCAN_LIMITS, SCAN_PROMPT, validateScan } from '../src/scanparse.js';

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const DEFAULT_URL = 'https://api.openai.com/v1/chat/completions';
const DEFAULT_MODEL = 'gpt-4o-mini';
// Two tries, each short. Seen in the wild: roughly one scan in ten comes back with nothing at all
// from the provider (a hung request, a 503 under load) and then answers in a second on the next
// attempt. One silent retry inside the same function keeps that invisible to the person, and the
// two attempts together still finish inside the browser's own 25 s wait.
const UPSTREAM_TIMEOUT_MS = 11000;
const UPSTREAM_ATTEMPTS = 2;
// The photo may be 4 MB; base64 makes that ~5.4 MB, and the JSON wrapper adds a little more. A body
// bigger than this is refused before anything is parsed, so a huge request cannot be used to make
// the function allocate memory it did not agree to.
const MAX_BODY_BYTES = 6 * 1024 * 1024;

// ip -> [timestamps]. Memory only, on purpose: no database, nothing to leak.
const hits = new Map();

export function resetRateLimit() { hits.clear(); }

function config(env = process.env) {
  const perWindow = Number(env.SCAN_MAX_PER_WINDOW);
  const windowMs = Number(env.SCAN_WINDOW_MS);
  return {
    key: env.VISION_API_KEY || env.OPENAI_API_KEY || '',
    model: env.VISION_MODEL || DEFAULT_MODEL,
    url: env.VISION_API_URL || DEFAULT_URL,
    maxPerWindow: isFinite(perWindow) && perWindow > 0 ? Math.floor(perWindow) : 8,
    windowMs: isFinite(windowMs) && windowMs > 0 ? Math.floor(windowMs) : 10 * 60 * 1000,
  };
}

/** rateLimited(ip, cfg, now) — true when this IP has had its scans for this window. */
export function rateLimited(ip, cfg, now = Date.now()) {
  const list = (hits.get(ip) || []).filter(t => now - t < cfg.windowMs);
  if (list.length >= cfg.maxPerWindow) {
    hits.set(ip, list);
    return Math.round((cfg.windowMs - (now - list[0])) / 1000);
  }
  list.push(now);
  hits.set(ip, list);
  return 0;
}

/** clientIp(req) — the first hop of x-forwarded-for, which is what Vercel puts in front. */
export function clientIp(req) {
  const fwd = String((req.headers && (req.headers['x-forwarded-for'] || req.headers['X-Forwarded-For'])) || '');
  const first = fwd.split(',')[0].trim();
  if (first) return first;
  const real = String((req.headers && (req.headers['x-real-ip'] || req.headers['X-Real-Ip'])) || '');
  return real || 'unknown';
}

/** readImage(body) — { base64, mediaType, bytes } out of a data URL or a bare base64 string. */
export function readImage(body) {
  const raw = body && (body.image ?? body.dataUrl ?? body.base64);
  if (typeof raw !== 'string' || !raw.trim()) return { error: 'No photo was sent.' };
  const s = raw.trim();
  let mediaType = typeof body.mediaType === 'string' ? body.mediaType.toLowerCase() : '';
  let base64 = s;
  const m = s.match(/^data:([a-z0-9.+/-]+);base64,(.*)$/i);
  if (m) {
    mediaType = m[1].toLowerCase();
    base64 = m[2];
  }
  if (!ALLOWED_TYPES.includes(mediaType)) {
    return { error: `Only JPEG, PNG or WebP photos can be scanned (got ${mediaType || 'no type'}).` };
  }
  if (!/^[A-Za-z0-9+/=\s]+$/.test(base64)) return { error: 'The photo was not valid base64.' };
  const clean = base64.replace(/\s+/g, '');
  const bytes = Math.floor((clean.length * 3) / 4) - (clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0);
  if (!bytes) return { error: 'The photo was empty.' };
  if (bytes > SCAN_LIMITS.maxImageBytes) {
    return { error: `That photo is ${(bytes / (1024 * 1024)).toFixed(1)} MB — the limit for scanning is 4 MB.` };
  }
  return { base64: clean, mediaType, bytes };
}

/** providerBody(cfg, image) — the request the vision model is asked with. */
export function providerBody(cfg, image) {
  return {
    model: cfg.model,
    temperature: 0,
    max_tokens: 900,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SCAN_PROMPT },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Read this bill and return the JSON object.' },
          { type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.base64}` } },
        ],
      },
    ],
  };
}

/** answerText(payload) — the model's text out of an OpenAI-style response. */
export function answerText(payload) {
  const choice = payload && Array.isArray(payload.choices) ? payload.choices[0] : null;
  const content = choice && choice.message ? choice.message.content : null;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map(part => (typeof part === 'string' ? part : (part && part.text) || '')).join('');
  }
  return '';
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  const json = (status, body) => { res.status(status).json(body); };

  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { json(405, { ok: false, code: 'method', error: 'Use POST.' }); return; }

  const cfg = config();
  if (!cfg.key) {
    json(503, { ok: false, code: 'unconfigured', error: 'AI scanning is not set up on this deployment.' });
    return;
  }

  const type = String((req.headers && (req.headers['content-type'] || req.headers['Content-Type'])) || '').toLowerCase();
  if (type && !type.startsWith('application/json')) {
    json(415, { ok: false, code: 'type', error: 'Send the photo as JSON.' });
    return;
  }
  const declared = Number((req.headers && (req.headers['content-length'] || req.headers['Content-Length'])) || 0);
  if (isFinite(declared) && declared > MAX_BODY_BYTES) {
    json(413, { ok: false, code: 'too-large', error: 'That request is too big. The photo limit is 4 MB.' });
    return;
  }
  if (typeof req.body === 'string' && req.body.length > MAX_BODY_BYTES) {
    json(413, { ok: false, code: 'too-large', error: 'That request is too big. The photo limit is 4 MB.' });
    return;
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { json(400, { ok: false, code: 'body', error: 'The request was not JSON.' }); return; }
  }
  if (!body || typeof body !== 'object') { json(400, { ok: false, code: 'body', error: 'The request was empty.' }); return; }

  const image = readImage(body);
  if (image.error) { json(400, { ok: false, code: 'image', error: image.error }); return; }

  const ip = clientIp(req);
  const retryAfter = rateLimited(ip, cfg);
  if (retryAfter) {
    res.setHeader('Retry-After', String(retryAfter));
    json(429, { ok: false, code: 'rate', error: `Too many scans — try again in ${Math.ceil(retryAfter / 60)} minute(s).` });
    return;
  }

  const payloadText = JSON.stringify(providerBody(cfg, image));
  let upstream = null;
  let refused = null;      // a 5xx answer, kept so the reply can name its status
  let lastError = null;
  let timedOut = false;
  for (let attempt = 0; attempt < UPSTREAM_ATTEMPTS && !upstream; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const answer = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
        body: payloadText,
        signal: controller.signal,
      });
      clearTimeout(timer);
      // 4xx is the provider saying no to this request (a bad key, an image it will not take):
      // asking again would only say no again, so it goes straight back
      if (answer.ok || answer.status < 500) { upstream = answer; break; }
      refused = answer;
    } catch (e) {
      clearTimeout(timer);
      timedOut = !!(e && (e.name === 'AbortError' || e.name === 'TimeoutError'));
      lastError = e;
    }
  }
  if (!upstream) {
    if (refused) {
      let detail = '';
      try { detail = (await refused.text()).slice(0, 400); } catch { detail = ''; }
      console.error('scan: provider error', refused.status, detail);
      json(502, { ok: false, code: 'upstream', error: `The scanning service refused the request (${refused.status}).` });
      return;
    }
    json(504, {
      ok: false,
      code: timedOut ? 'timeout' : 'network',
      error: timedOut ? 'The scanning service took too long.' : 'The scanning service could not be reached.',
    });
    return;
  }

  if (!upstream.ok) {
    // the provider's message can name the key or the account — it stays in the log, not the reply
    let detail = '';
    try { detail = (await upstream.text()).slice(0, 400); } catch { detail = ''; }
    console.error('scan: provider error', upstream.status, detail);
    json(502, { ok: false, code: 'upstream', error: `The scanning service refused the request (${upstream.status}).` });
    return;
  }

  let payload;
  try { payload = await upstream.json(); } catch { payload = null; }
  const text = answerText(payload);
  if (!text.trim()) {
    json(502, { ok: false, code: 'empty', error: 'The scanning service sent nothing back.' });
    return;
  }

  const checked = validateScan(text);
  if (!checked.ok) {
    json(422, {
      ok: false,
      code: checked.reason === 'shape' ? 'unreadable' : 'no-items',
      error: checked.reason === 'shape' ? 'The scanning service sent an answer that was not a bill.' : 'No item lines were found in the photo.',
      problems: checked.problems,
    });
    return;
  }

  json(200, {
    ok: true,
    source: 'ai',
    model: cfg.model,
    items: checked.items,
    charges: checked.charges,
    billTotal: checked.billTotal,
    sum: checked.sum,
    difference: checked.difference,
    mismatch: checked.mismatch,
    dropped: checked.dropped,
    problems: checked.problems,
  });
}
