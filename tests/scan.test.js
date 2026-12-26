// src/scan.js — the browser side of AI scanning: the switch, the size checks, the upload, and
// every way it is allowed to fail (each of which ends in the device reading instead).
import { test } from 'node:test';
import assert from 'node:assert';

import {
  SCAN_KEY, SCAN_ENDPOINT, SCAN_COOLDOWN_MS, SCAN_SESSION_MAX,
  aiScanOn, setAiScan, bytesOf, toDataUrl, compressPhoto, scanWithAI, resetScanGate,
} from '../src/scan.js';
import { SCAN_LIMITS } from '../src/scanparse.js';

const jpegBytes = 3000;
const dataUrl = (bytes = jpegBytes, type = 'image/jpeg') => `data:${type};base64,${Buffer.from('x'.repeat(bytes)).toString('base64')}`;

// a stand-in for a picked photo — FileReader in Node reads a Blob, so this behaves like the browser
const photo = (bytes = 3000, type = 'image/jpeg') => new Blob([new Uint8Array(bytes)], { type });

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}

const answer = {
  ok: true, source: 'ai',
  items: [{ name: 'Paneer Tikka', qty: 2, lineTotal: 240 }, { name: 'Naan', qty: 4, lineTotal: 240 }],
  charges: [{ label: 'GST 5%', amount: 39 }],
  billTotal: 819, sum: 519, difference: 300, mismatch: true,
};

function fakeFetch(res) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts });
    if (typeof res === 'function') return res(url, opts);
    return res;
  };
  impl.calls = calls;
  return impl;
}
const okRes = (body = answer) => ({ ok: true, status: 200, json: async () => body });

test('scan: AI scanning is on unless it was switched off, and the choice is remembered', () => {
  const store = memoryStorage();
  assert.equal(aiScanOn(store), true, 'on by default');
  assert.equal(aiScanOn(null), true, 'blocked storage still means on, and never throws');
  setAiScan(store, false);
  assert.equal(store.getItem(SCAN_KEY), 'off');
  assert.equal(aiScanOn(store), false);
  setAiScan(store, true);
  assert.equal(aiScanOn(store), true);
});

test('scan: a photo is posted to /api/scan and comes back as a review ready to edit', async () => {
  resetScanGate();
  const fetchImpl = fakeFetch(okRes());
  const out = await scanWithAI(photo(), { fetchImpl, now: 100000 });
  assert.equal(out.ok, true);
  assert.equal(out.source, 'ai');
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, SCAN_ENDPOINT);
  assert.equal(fetchImpl.calls[0].opts.method, 'POST');
  const sent = JSON.parse(fetchImpl.calls[0].opts.body);
  assert.match(sent.image, /^data:image\/jpeg;base64,/);
  assert.equal(sent.mediaType, 'image/jpeg');
  assert.ok(sent.image.length > 100, 'the photo really is in the body');
  // the review is the app's own model, so the total mismatch is already flagged
  assert.equal(out.review.count, 2);
  assert.equal(out.review.charges.length, 1);
  assert.equal(out.review.total, 819);
  assert.equal(out.review.matches, false);
  assert.match(out.review.message, /unaccounted for/);
  assert.equal(out.review.rows[0].unitPrice, 120);
});

test('scan: switched off means the photo never leaves the device', async () => {
  resetScanGate();
  const store = memoryStorage({ [SCAN_KEY]: 'off' });
  const fetchImpl = fakeFetch(okRes());
  const out = await scanWithAI(photo(), { fetchImpl, storage: store, now: 100000 });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'disabled');
  assert.equal(fetchImpl.calls.length, 0, 'nothing was uploaded');
  // force is only for a deliberate re-try, and is used by nothing in the app
  const forced = await scanWithAI(photo(), { fetchImpl, storage: store, now: 200000, force: true });
  assert.equal(forced.ok, true);
});

test('scan: a photo too big to upload, or one that cannot be prepared, is refused here', async () => {
  resetScanGate();
  const fetchImpl = fakeFetch(okRes());
  const big = new Blob([new Uint8Array(SCAN_LIMITS.maxImageBytes + 5000)], { type: 'image/jpeg' });
  const out = await scanWithAI(big, { fetchImpl, now: 100000 });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'too-big');
  assert.match(out.error, /too big to scan/);
  assert.equal(fetchImpl.calls.length, 0);

  // a blob FileReader cannot turn into a data URL
  const nothing = await scanWithAI({ type: 'image/jpeg' }, { fetchImpl, now: 200000 });
  assert.equal(nothing.ok, false);
  assert.equal(nothing.reason, 'unreadable');
});

test('scan: two scans at once are not allowed, and neither is a rapid second one', async () => {
  resetScanGate();
  const slow = fakeFetch(async () => { await new Promise(r => setTimeout(r, 30)); return okRes(); });
  const first = scanWithAI(photo(), { fetchImpl: slow, now: 100000 });
  const second = await scanWithAI(photo(), { fetchImpl: slow, now: 100000 });
  assert.equal(second.ok, false);
  assert.equal(second.reason, 'busy');
  assert.equal((await first).ok, true);
  const again = await scanWithAI(photo(), { fetchImpl: slow, now: 100000 + SCAN_COOLDOWN_MS - 1 });
  assert.equal(again.reason, 'cooldown');
  const later = await scanWithAI(photo(), { fetchImpl: slow, now: 100000 + SCAN_COOLDOWN_MS + 1 });
  assert.equal(later.ok, true);
});

test('scan: a page is not allowed to scan without end', async () => {
  resetScanGate();
  const fetchImpl = fakeFetch(okRes());
  let now = 0;
  for (let i = 0; i < SCAN_SESSION_MAX; i++) {
    now += SCAN_COOLDOWN_MS + 10;
    assert.equal((await scanWithAI(photo(), { fetchImpl, now })).ok, true, `scan ${i + 1}`);
  }
  now += SCAN_COOLDOWN_MS + 10;
  const out = await scanWithAI(photo(), { fetchImpl, now });
  assert.equal(out.ok, false);
  assert.equal(out.reason, 'cooldown');
  assert.match(out.error, /Too many scans/);
});

test('scan: every failure the server can answer is a reason the caller can fall back from', async () => {
  const cases = [
    [{ ok: false, status: 404, json: async () => ({ error: 'Not found' }) }, 'http', /Not found/],
    [{ ok: false, status: 500, json: async () => ({}) }, 'http', /answered 500/],
    [{ ok: false, status: 429, json: async () => ({ error: 'Too many scans' }) }, 'rate', /Too many scans/],
    [{ ok: false, status: 422, json: async () => ({ ok: false, code: 'no-items', error: 'No item lines were found in the photo.' }) }, 'no-items', /No item lines/],
    [{ ok: false, status: 503, json: async () => ({ ok: false, code: 'unconfigured', error: 'AI scanning is not set up on this deployment.' }) }, 'http', /not set up/],
    [{ ok: true, status: 200, json: async () => ({ ok: true, items: [] }) }, 'bad-answer', /did not return a bill/],
    [{ ok: true, status: 200, json: async () => { throw new Error('not json'); } }, 'bad-answer', /did not return a bill/],
  ];
  for (const [res, reason, why] of cases) {
    resetScanGate();
    const out = await scanWithAI(photo(), { fetchImpl: fakeFetch(res), now: 100000 });
    assert.equal(out.ok, false, String(reason));
    assert.equal(out.reason, reason);
    assert.match(out.error, why);
  }
});

test('scan: a timeout and a dead network end the same way — the device reads the photo', async () => {
  resetScanGate();
  const abort = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
  const timedOut = await scanWithAI(photo(), { fetchImpl: fakeFetch(abort), now: 100000 });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.reason, 'timeout');
  assert.match(timedOut.error, /took too long/);

  resetScanGate();
  const dead = await scanWithAI(photo(), { fetchImpl: fakeFetch(async () => { throw new Error('offline'); }), now: 200000 });
  assert.equal(dead.ok, false);
  assert.equal(dead.reason, 'network');
  assert.match(dead.error, /could not be reached/);

  resetScanGate();
  const noFetch = await scanWithAI(photo(), { fetchImpl: null, now: 300000 });
  assert.equal(noFetch.ok, false);
  assert.equal(noFetch.reason, 'network');
});

test('scan: bytesOf counts what a data URL really carries', () => {
  assert.equal(bytesOf(dataUrl(1000)), 1000);
  assert.equal(bytesOf(`data:image/png;base64,${Buffer.from('abc').toString('base64')}`), 3);
  assert.equal(bytesOf(''), 0);
  assert.equal(bytesOf('not-a-data-url'), 0);
});

test('scan: without a canvas (a test runner, an old browser) the photo is sent as it is', async () => {
  const blob = photo(500);
  const out = await compressPhoto(blob, { maxEdge: 1600 });
  assert.equal(out.blob, blob, 'nothing to shrink with, so nothing is lost');
  assert.equal(out.mediaType, 'image/jpeg');
});

test('scan: a file can always be turned into a data URL', async () => {
  const url = await toDataUrl(photo(200));
  assert.match(url, /^data:image\/jpeg;base64,/);
  assert.equal(bytesOf(url), 200);
  assert.equal(await toDataUrl('data:image/png;base64,AAA'), 'data:image/png;base64,AAA', 'a string is left alone');
});

// "Try AI again" is a person asking for one scan, not a page scanning in a loop: the cooldown and
// the per-page count are for the loop, and neither may swallow the retry.
test('a forced scan ignores the cooldown and the per-page count, but not a scan already running', async () => {
  const okBody = { ok: true, source: 'ai', items: [{ name: 'Tea', qty: 1, lineTotal: 20 }], charges: [], billTotal: 20 };
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => okBody });
  const storage = { getItem: () => 'on', setItem: () => {} };

  resetScanGate();
  assert.equal((await scanWithAI(photo(), { fetchImpl, storage, now: 1000 })).ok, true);
  assert.equal((await scanWithAI(photo(), { fetchImpl, storage, now: 1100 })).reason, 'cooldown');
  assert.equal((await scanWithAI(photo(), { fetchImpl, storage, now: 1100, force: true })).ok, true);
});
