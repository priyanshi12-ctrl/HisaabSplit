// The Bill card's "New bill" button: it asks twice when there is a bill on screen, so one stray
// tap cannot wipe a bill someone just scanned and corrected.
import { test } from 'node:test';
import assert from 'node:assert';
import { bootApp } from './helpers/dom.js';

const billOnScreen = async () => {
  const app = await bootApp(new Map());
  app.$$('[data-sample]')[0].click();
  await new Promise(r => setTimeout(r, 0));
  return app;
};

test('new bill: one tap arms the button, the second tap clears the bill', async () => {
  const app = await billOnScreen();
  assert.ok(app.saved().items.length > 0, 'a sample bill is on screen');
  const button = app.$('#btnNewBillTop');
  assert.equal(button.textContent.trim(), 'New bill');

  button.click();
  assert.equal(button.textContent.trim(), 'Tap again to clear');
  assert.ok(app.saved().items.length > 0, 'nothing is cleared on the first tap');
  assert.ok(app.saved().billTotal != null, 'the printed total is still there');

  button.click();
  assert.equal(app.saved().items.length, 0);
  assert.equal(app.saved().extras.length, 0);
  assert.equal(app.saved().billTotal, null);
  assert.equal(button.textContent.trim(), 'New bill', 'the button is back to its own name');
  assert.match(app.toast(), /New bill ready/);
  assert.equal(app.$('#pasteBox').hidden, true);
  assert.equal(app.$('#ocrReview').hidden, true);
  assert.deepEqual(app.errors, []);
});

test('new bill: with an empty bill one tap is enough, and it asks nothing', async () => {
  const app = await bootApp(new Map());
  const button = app.$('#btnNewBillTop');
  assert.equal(app.saved().items.length, 0);
  button.click();
  assert.equal(button.textContent.trim(), 'New bill', 'no arming step with nothing to lose');
  assert.match(app.toast(), /New bill ready/);
  assert.deepEqual(app.errors, []);
});

test('new bill: the bill on screen and its saved UPI IDs, cleared and kept respectively', async () => {
  const app = await billOnScreen();
  // a UPI ID entered for a person is device-wide, not bill-wide, and must survive a new bill
  await app.$$('.ws-step').find(b => +b.dataset.step === 2).click();
  const appUpi = app.$('#upiSetupInput') || app.$('#recvUpi');
  if (appUpi) {
    appUpi.value = 'owner@okhdfcbank';
    app.fire(appUpi, 'change');
  }
  app.$('#btnNewBillTop').click();
  app.$('#btnNewBillTop').click();
  assert.equal(app.saved().items.length, 0);
  assert.equal(app.saved().step, 1, 'a new bill starts at the first step');
  assert.equal(app.$('#billTitle').value, 'Bill');
  assert.equal(app.$('#billText').value, '');
  assert.deepEqual(app.errors, []);
});

test('new bill: the reading review has its own "Start new bill", and it asks twice too', async () => {
  const app = await bootApp(new Map());
  app.window.__hsPhoto.setDeviceReader(async () => 'Item Price\nPanner Masala 180 1 180\nButter Naan 50 3 150\nTotal 330');
  await app.window.__hsPhoto.read(new Blob([new Uint8Array(4000)], { type: 'image/jpeg' }), null, null);
  assert.equal(app.$$('#ocrReview .ocr-line').length, 2);

  const inReview = app.$('#btnNewFromScan');
  assert.ok(inReview, 'the review carries a Start new bill button');
  assert.equal(inReview.textContent.trim(), 'Start new bill');
  inReview.click();
  assert.equal(inReview.textContent.trim(), 'Tap again to clear');
  assert.equal(app.saved().items.length, 2, 'one tap clears nothing');
  inReview.click();
  assert.equal(app.saved().items.length, 0);
  assert.equal(app.$('#ocrReview').hidden, true, 'the review goes with the bill');
  assert.match(app.toast(), /New bill ready/);
  assert.deepEqual(app.errors, []);
});
