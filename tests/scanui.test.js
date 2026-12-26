// The scanning screen, driven through the real src/main.js under jsdom: an AI scan whose lines can
// be edited, the fallback to the on-device reading, the switch that keeps photos on the device, and
// the photos that are refused before anything is read.
import { test } from 'node:test';
import assert from 'node:assert';
import { bootApp } from './helpers/dom.js';
import { resetScanGate } from '../src/scan.js';

// src/scan.js keeps one gate for the whole page (in flight, cooldown, count). A real page is one
// load; these are several loads in one process, so the gate is cleared before each scan.
const fresh = () => resetScanGate();

const bill = {
  ok: true, source: 'ai',
  items: [
    { name: 'Paneer Tikka', qty: 2, lineTotal: 240 },
    { name: 'Butter Naan', qty: 4, lineTotal: 240 },
  ],
  charges: [{ label: 'GST 5%', amount: 39 }],
  billTotal: 819, sum: 519, difference: 300, mismatch: true,
};

const photo = (bytes = 4000, type = 'image/jpeg') => new Blob([new Uint8Array(bytes)], { type });

// jsdom has no object URLs and no canvas; only the object URL is needed for the crop step
function stubUrls(app) {
  app.window.URL.createObjectURL = () => 'blob:fake-photo';
  app.window.URL.revokeObjectURL = () => {};
}

function answerWith(app, res) {
  const calls = [];
  class FakeResponse {
    constructor(r) { this.ok = r.ok; this.status = r.status; this._body = r.body; }
    async json() { return this._body; }
    async text() { return JSON.stringify(this._body); }
  }
  const impl = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    const r = typeof res === 'function' ? res(url, opts) : res;
    if (r instanceof Error) throw r;
    return new FakeResponse(r);
  };
  app.window.fetch = impl;
  globalThis.fetch = impl;
  return calls;
}

const rows = (app) => app.$$('#ocrReview .ocr-line');
const rowInputs = (app, i = 0) => {
  const li = rows(app)[i];
  return { name: li.querySelector('.ol-name'), qty: li.querySelector('.ol-qty'), price: li.querySelector('.ol-price'), del: li.querySelector('.ol-del') };
};

test('scan ui: an AI reading fills the bill and shows a review that can be corrected', async () => {
  const app = await bootApp(new Map());
  stubUrls(app);
  const calls = answerWith(app, { ok: true, status: 200, body: bill });

  fresh();
  await app.window.__hsPhoto.read(photo(), null, null);

  assert.equal(calls.length, 1, 'one photo, one scan');
  assert.equal(calls[0].url, '/api/scan');
  assert.match(calls[0].body.image, /^data:image\/jpeg;base64,/);

  // the lines are in the bill
  assert.equal(app.saved().items.length, 2);
  assert.equal(app.saved().extras.length, 1);
  assert.equal(app.saved().billTotal, 819, 'the printed total comes with the scan');
  assert.equal(app.saved().items[0].name, 'Paneer Tikka');
  assert.equal(app.saved().items[0].qty, 2);
  assert.equal(app.saved().items[0].price, 120, 'stored as a unit price, so the line adds up');

  // and in the review
  const box = app.$('#ocrReview');
  assert.equal(box.hidden, false);
  assert.match(app.text(box.querySelector('.ocr-source')), /Read by AI scanning/);
  assert.match(app.text(box.querySelector('.ocr-msg')), /₹519/);
  assert.match(app.text(box.querySelector('.ocr-msg')), /₹819/);
  assert.match(app.text(box.querySelector('.ocr-msg')), /₹300 unaccounted for/, 'the mismatch is flagged, not hidden');
  assert.equal(rows(app).length, 2);
  assert.equal(app.$$('#ocrReview .ocr-charge').length, 1);
  assert.match(app.text(box.querySelector('.ocr-sum')), /printed total ₹819/);
  // the bill's own note agrees with the review
  assert.match(app.text(app.$('#mismatchNote')), /The bill says ₹819 but the items add up to ₹519/);
  assert.deepEqual(app.errors, []);
});

test('scan ui: every line of the review can be edited, and the mismatch follows', async () => {
  const app = await bootApp(new Map());
  stubUrls(app);
  answerWith(app, { ok: true, status: 200, body: bill });
  fresh();
  await app.window.__hsPhoto.read(photo(), null, null);

  // the line total: ₹240 becomes ₹540, so the lines now match the printed total
  const first = rowInputs(app, 0);
  first.price.value = '540';
  app.fire(first.price, 'change');
  assert.equal(app.saved().items[0].price, 270, '₹540 over 2 pieces');
  assert.match(app.text(app.$('#ocrReview .ocr-msg')), /₹819 — matches the bill total|matches the bill total of ₹819/);

  // the quantity: 2 becomes 1, so the same unit price is one piece
  const again = rowInputs(app, 0);
  again.qty.value = '1';
  app.fire(again.qty, 'change');
  assert.equal(app.saved().items[0].qty, 1);
  assert.match(app.text(app.$('#ocrReview .ocr-msg')), /unaccounted for/);

  // the name
  const named = rowInputs(app, 0);
  named.name.value = 'Paneer Masala';
  app.fire(named.name, 'change');
  assert.equal(app.saved().items[0].name, 'Paneer Masala');

  // a charge
  const charge = app.$('#ocrReview .ocr-charge');
  const amountBox = charge.querySelector('.oc-amount');
  amountBox.value = '100';
  app.fire(amountBox, 'change');
  assert.equal(app.saved().extras[0].amount, 100);
  assert.match(app.text(app.$('#ocrReview .ocr-sum')), /charges ₹100/);

  // and a wrong entry is refused rather than written
  const bad = rowInputs(app, 0);
  bad.price.value = 'abc';
  app.fire(bad.price, 'change');
  assert.equal(app.saved().items[0].price, 270, 'the old value stands');
  assert.match(app.toast(), /must be a number/);
  assert.deepEqual(app.errors, []);
});

test('scan ui: a line can be deleted from the review, and from the bill', async () => {
  const app = await bootApp(new Map());
  stubUrls(app);
  answerWith(app, { ok: true, status: 200, body: bill });
  fresh();
  await app.window.__hsPhoto.read(photo(), null, null);
  assert.equal(app.saved().items.length, 2);
  rowInputs(app, 1).del.click();
  assert.equal(app.saved().items.length, 1);
  assert.equal(rows(app).length, 1);
  app.$$('#ocrReview .ocr-charge')[0].querySelector('.ol-del').click();
  assert.equal(app.saved().extras.length, 0);
  assert.deepEqual(app.errors, []);
});

test('scan ui: when the AI scan fails the photo is read on the device instead', async () => {
  const app = await bootApp(new Map());
  stubUrls(app);
  const calls = answerWith(app, { ok: false, status: 404, body: { error: 'Not found' } });
  const asked = [];
  app.window.__hsPhoto.setDeviceReader(async (blob, onProgress) => {
    asked.push(blob.size);
    if (onProgress) onProgress(0.5);
    return '2 Chai 40\n1 Bun Maska 20\nTotal 60';
  });

  fresh();
  await app.window.__hsPhoto.read(photo(), null, null);

  assert.equal(calls.length, 1, 'the AI scan was tried');
  assert.equal(asked.length, 1, 'and then the device read the same photo');
  assert.match(app.toast(), /Found 2 items|Reading the photo on your device/);
  assert.equal(app.saved().items.length, 2);
  assert.equal(app.saved().billTotal, 60);
  assert.match(app.text(app.$('#ocrReview .ocr-source')), /Read on your device/);
  assert.equal(app.$$('#ocrReview .ocr-line').length, 2);
  assert.deepEqual(app.errors, []);
});

test('scan ui: with AI scanning switched off no photo is uploaded at all', async () => {
  const app = await bootApp(new Map());
  stubUrls(app);
  const calls = answerWith(app, { ok: true, status: 200, body: bill });
  app.window.__hsPhoto.setDeviceReader(async () => '1 Chai 20\nTotal 20');

  const toggle = app.$('#scanAi');
  assert.equal(toggle.checked, true, 'on by default');
  assert.match(app.text(app.$('#scanNote')), /sends the photo to a scanning service/);
  toggle.checked = false;
  app.fire(toggle, 'change');
  assert.equal(app.store.get('hs-scan-ai'), 'off', 'the choice is remembered');
  assert.match(app.toast(), /photos are read on your device/);

  fresh();
  await app.window.__hsPhoto.read(photo(), null, null);
  assert.equal(calls.length, 0, 'nothing was sent anywhere');
  assert.equal(app.saved().items.length, 1);
  assert.match(app.text(app.$('#ocrReview .ocr-source')), /Read on your device/);
  assert.deepEqual(app.errors, []);
});

test('scan ui: a photo that cannot be read is refused before the crop step, by name', async () => {
  const app = await bootApp(new Map());
  stubUrls(app);

  const big = new Blob([new Uint8Array(16 * 1024 * 1024)], { type: 'image/jpeg' });
  app.window.__hsPhoto.pick(big);
  assert.match(app.toast(), /please use one under 15 MB/);
  assert.equal(app.$('#cropModal').hidden, true);

  const pdf = new Blob([new Uint8Array(10)], { type: 'application/pdf' });
  app.window.__hsPhoto.pick(pdf);
  assert.match(app.toast(), /not a photo/);

  const heic = new Blob([new Uint8Array(10)], { type: 'image/heic' });
  app.window.__hsPhoto.pick(heic);
  assert.match(app.toast(), /HEIC/);

  const fine = new Blob([new Uint8Array(5000)], { type: 'image/jpeg' });
  app.window.__hsPhoto.pick(fine);
  assert.equal(app.$('#cropModal').hidden, false, 'a real photo goes on to the crop step');
  assert.deepEqual(app.errors, []);
});

test('scan ui: a second AI reading replaces the bill instead of adding to the first', async () => {
  const app = await bootApp(new Map());
  stubUrls(app);
  let round = 0;
  answerWith(app, () => {
    round += 1;
    return round === 1
      ? { ok: true, status: 200, body: { ok: true, source: 'ai', items: [{ name: 'Masala Dosa', qty: 2, lineTotal: 538 }, { name: 'Filter Coffee', qty: 1, lineTotal: 40 }], charges: [], billTotal: 578, problems: [] } }
      : { ok: true, status: 200, body: { ok: true, source: 'ai', items: [{ name: 'Butter Naan', qty: 3, lineTotal: 150 }], charges: [], billTotal: 150, problems: [] } };
  });

  fresh();
  await app.window.__hsPhoto.read(photo(), null, null);
  assert.deepEqual(app.saved().items.map(i => i.name), ['Masala Dosa', 'Filter Coffee']);

  fresh();
  await app.window.__hsPhoto.read(photo(), null, null);
  assert.deepEqual(app.saved().items.map(i => i.name), ['Butter Naan'], 'the first bill is gone, not appended to');
  assert.equal(app.saved().billTotal, 150);
  assert.deepEqual(app.errors, []);
});

test('scan ui: an AI reading that is a few paise off the printed total gets the round-off line', async () => {
  const app = await bootApp(new Map());
  stubUrls(app);
  answerWith(app, { ok: true, status: 200, body: {
    ok: true, source: 'ai',
    items: [{ name: 'Panner Masala', qty: 1, lineTotal: 180 }, { name: 'Butter Naan', qty: 3, lineTotal: 150 }],
    charges: [{ label: 'CGST', amount: 8.25 }, { label: 'SGST', amount: 8.25 }],
    billTotal: 346, sum: 346.5, difference: -0.5, mismatch: false,
  } });
  fresh();
  await app.window.__hsPhoto.read(photo(), null, null);

  assert.deepEqual(app.saved().extras.map(e => [e.label, e.amount]), [['CGST', 8.25], ['SGST', 8.25], ['Round Off', -0.5]]);
  assert.match(app.text(app.$('#ocrReview .ocr-msg')), /matches the bill total of ₹346/);
  assert.deepEqual(app.errors, []);
});

test('scan ui: a failed AI reading says why, and Try AI again re-reads the same photo', async () => {
  const app = await bootApp(new Map());
  stubUrls(app);
  let attempt = 0;
  const calls = answerWith(app, () => {
    attempt += 1;
    return attempt === 1
      ? { ok: false, status: 429, body: { ok: false, error: 'Too many scans — try again in a minute.' } }
      : { ok: true, status: 200, body: { ok: true, source: 'ai', items: [{ name: 'Surf N Turf', qty: 1, lineTotal: 360 }], charges: [], billTotal: 360 } };
  });
  app.window.__hsPhoto.setDeviceReader(async () => 'PH: 080 41440067\nTIN 28081176093');

  fresh();
  await app.window.__hsPhoto.read(photo(), null, null);

  const fail = app.$('#ocrReview .ocr-ai-fail');
  assert.ok(fail, 'the reason stays on screen, not only in a toast');
  assert.match(app.text(fail), /could not read this photo/i);
  assert.match(app.text(fail), /Too many scans/);
  assert.ok(app.$('#btnRetryAi'), 'and there is a way to try again');

  app.$('#btnRetryAi').click();
  for (let i = 0; i < 40 && calls.length < 2; i += 1) await new Promise(r => setTimeout(r, 25));

  assert.equal(calls.length, 2, 'the same photo was sent again');
  assert.match(app.text(app.$('#ocrReview .ocr-source')), /AI scanning/i);
  assert.deepEqual(app.saved().items.map(i => i.name), ['Surf N Turf']);
  assert.equal(app.$('#ocrReview .ocr-ai-fail'), null, 'the warning goes once AI has read it');
  assert.deepEqual(app.errors, []);
});
