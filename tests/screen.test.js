// The settlement screen: a required UPI ID for every receiver, the pay link on screen, the
// warning before a summary is shared, and the fixed-mode labels with Clear.
import { test } from 'node:test';
import assert from 'node:assert';
import { bootApp, loadSample, typeValue, goStep, summaryWhatsappText } from './helpers/dom.js';

const recvInputs = (app) => app.$$('#receiverUpi .recv-upi');

test('screen: after the payer is known, each receiver gets a required UPI ID box', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'chai');                     // ₹225, Ravi + Sunita
  goStep(app, 4);
  assert.equal(app.$('#receiverUpi').hidden, true, 'nothing to receive before anyone has paid');

  // Sunita paid the whole bill, so both of Ravi's... no: Ravi owes her, she receives
  const rows = app.$$('#whoPaid .paid-amt');
  typeValue(app, rows[1], '225');
  assert.equal(app.$('#receiverUpi').hidden, false);
  const boxes = recvInputs(app);
  assert.equal(boxes.length, 1, 'only the person who receives money is asked');
  assert.match(app.text(app.$('#receiverUpi')), /Sunita/);
  assert.match(app.text(app.$('#receiverUpi')), /Missing — no pay link or QR for this person yet\./);
  assert.equal(app.$$('#receiverUpi .recv-row.missing').length, 1);
  assert.equal(boxes[0].getAttribute('placeholder'), 'name@bank — required');
  assert.match(boxes[0].getAttribute('aria-label'), /required/i);
  assert.deepEqual(app.errors, []);
});

test('screen: the ID entered for a receiver produces the pay link on screen and in the summary', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'chai');
  goStep(app, 4);
  typeValue(app, app.$$('#whoPaid .paid-amt')[1], '225');   // Sunita paid it all

  const before = summaryWhatsappText(app);
  assert.doesNotMatch(before, /Pay:/, 'no pay link without an ID');

  typeValue(app, recvInputs(app)[0], 'sunita@okhdfcbank');
  assert.equal(app.saved().people.find(p => p.name === 'Sunita').upi, 'sunita@okhdfcbank', 'saved');
  assert.equal(app.$$('#receiverUpi .recv-row.missing').length, 0);
  assert.match(app.text(app.$('#receiverUpi')), /Saved — used for this person only\./);

  const link = app.$('#resultSettle .pay-link');
  assert.ok(link, 'the pay link is printed on screen');
  assert.match(link.textContent, /^https:\/\/.+\/pay\.html\?/);
  const after = summaryWhatsappText(app);
  assert.match(after, /Pay: https:\/\//, 'and it is in the shared summary too');
  const warns = app.$$('#resultCards .share-warn');
  assert.ok(warns.length >= 1);
  assert.ok(warns.every(w => w.hidden), 'nothing to warn about now');
  assert.deepEqual(app.errors, []);
});

test('screen: sharing warns once when a receiver still has no UPI ID', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'chai');
  goStep(app, 4);
  typeValue(app, app.$$('#whoPaid .paid-amt')[1], '225');

  const card = app.$$('#resultCards .result-card').pop();
  const warn = card.querySelector('.share-warn');
  assert.equal(warn.hidden, false, 'the warning is visible from the start');
  assert.match(warn.textContent, /No UPI ID for Sunita yet/);
  assert.match(warn.textContent, /Share anyway\?/);

  const copyBtn = [...card.querySelectorAll('button')].find(b => /Copy summary/.test(b.textContent));
  await copyBtn.click();
  assert.match(copyBtn.textContent, /Copy anyway/, 'the first tap only warns');
  assert.equal(app.window.navigator.clipboard.written.length, 0, 'nothing was copied yet');
  await copyBtn.click();
  assert.equal(app.window.navigator.clipboard.written.length, 1, 'the second tap copies');
  assert.doesNotMatch(app.window.navigator.clipboard.written[0], /Pay:/);
  assert.deepEqual(app.errors, []);
});

test('screen: fixed mode labels who is on a fixed amount and Clear starts over', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'chai');                     // Ravi + Sunita
  goStep(app, 3);
  app.$$('#modeSwitch button, .mode-btn, [data-mode="fixed"]').find(b => /fixed/i.test(b.textContent)).click();

  const inputs = app.$$('#panel-3 .fixed-row input');
  assert.equal(inputs.length, 2);
  assert.match(app.text(app.$('#panel-3')), /splits the rest/, 'nobody is fixed yet');
  typeValue(app, inputs[0], '100');
  assert.match(app.text(app.$('#panel-3 .fixed-row')), /fixed ₹100/);
  assert.match(app.text(app.$('#panel-3 .fixed-bar')), /1 of 2 on a fixed amount — Ravi fixed ₹100/);
  assert.equal(app.saved().fixed[app.saved().people[0].id], 100);

  const clear = [...app.$$('#panel-3 .fixed-bar button')].find(b => /Clear/.test(b.textContent));
  assert.ok(clear, 'there is a Clear button');
  clear.click();
  assert.deepEqual(app.saved().fixed, {}, 'the fixed amounts are gone');
  assert.match(app.text(app.$('#panel-3')), /splits the rest/);
  assert.equal(app.$$('#panel-3 .fixed-bar').length, 0);
  assert.match(app.toast(), /cleared/);
  assert.deepEqual(app.errors, []);
});

test('screen: the photo can come from the camera or the gallery, and there is a crop step', async () => {
  const app = await bootApp(new Map());
  const cam = app.$('#fileInput'), gal = app.$('#galleryInput');
  assert.ok(cam && gal, 'both file inputs exist');
  assert.equal(cam.getAttribute('capture'), 'environment', 'the camera button opens the camera');
  assert.equal(gal.hasAttribute('capture'), false, 'the gallery button opens the photo library');
  assert.match(cam.getAttribute('accept'), /image/);
  assert.match(gal.getAttribute('accept'), /image/);

  assert.ok(app.$('#btnPhoto'), 'take a photo');
  const galBtn = app.$('#btnGallery');
  assert.ok(galBtn, 'or pick one from the gallery');
  assert.match(app.text(galBtn), /gallery/i);

  assert.equal(app.$('#cropModal').hidden, true, 'the crop step waits until a photo is chosen');
  for (const id of ['#cropImg', '#cropBox', '#cropRead', '#cropFull', '#cropCancel']) assert.ok(app.$(id), id + ' exists');
  assert.match(app.text(app.$('#cropRead')), /Read the selection/);
  assert.match(app.text(app.$('#cropFull')), /Read the whole photo/);

  // the review table starts empty and is not in the way
  assert.equal(app.$('#ocrReview').hidden, true);
  assert.deepEqual(app.errors, []);
});

// "Next: who was there?" swapped the panel and left the viewport wherever it happened to be — the
// page had got shorter above it, so people landed on the marketing sections. The step change now
// brings the app card back under the sticky header.
test('a step change brings the app card back into view, and loading the page does not', async () => {
  const calls = [];
  const app = await bootApp(new Map());
  app.window.scrollTo = (...args) => { calls.push(args[0]); };
  assert.deepEqual(calls, [], 'booting the app does not scroll anywhere');

  // a bill with one line — editing the same screen must not move the page
  app.window.document.querySelector('#itemName').value = 'Chai';
  app.window.document.querySelector('#itemPrice').value = '20';
  app.window.document.querySelector('#addItemForm').dispatchEvent(new app.window.Event('submit'));
  assert.deepEqual(calls, [], 'adding an item does not scroll the page away');

  app.window.document.querySelector('#toStep2').click();
  assert.equal(calls.length, 1, 'one scroll when the step changes');

  calls.length = 0;
  app.window.document.querySelector('.ws-step[data-step="2"]').click();
  assert.equal(calls.length, 0, 'asking for the step you are already on does not scroll');
  assert.deepEqual(app.errors, []);
});
