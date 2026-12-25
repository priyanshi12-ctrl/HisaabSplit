// The result screen with repayments: an "Add payment" box for every person who owes, the status,
// the remaining amount in the pay link and the reminder, the saved bills, and a reload.
import { test } from 'node:test';
import assert from 'node:assert';
import { bootApp, loadSample, typeValue, goStep, addItem, summaryWhatsappText } from './helpers/dom.js';

// chai sample: ₹225 for Ravi and Sunita; Sunita paid it all, so Ravi owes her ₹112.50
async function chaiOwed(store = new Map()) {
  const app = await bootApp(store);
  loadSample(app, 'chai');
  goStep(app, 4);
  typeValue(app, app.$$('#whoPaid .paid-amt')[1], '225');
  // Sunita's own UPI ID, so there is a pay link to check the remaining amount on
  typeValue(app, app.$('#receiverUpi .recv-upi'), 'sunita@okhdfcbank');
  return app;
}

const track = (app, i = 0) => app.$$('#settleList .settle-item')[i].querySelector('.pay-track');
const typed = (app, i = 0) => track(app, i).querySelector('.pay-input');
const addBtn = (app, i = 0) => [...track(app, i).querySelectorAll('button')].find(b => /Add (another )?payment/.test(b.textContent));
const markBtn = (app, i = 0) => [...track(app, i).querySelectorAll('button')].find(b => /Mark fully paid/.test(b.textContent));
const undoBtn = (app, i = 0) => [...track(app, i).querySelectorAll('button')].find(b => b.textContent === 'Undo');

test('repay: every person who owes gets an amount box, a date, and a way to mark it paid', async () => {
  const app = await chaiOwed();
  assert.equal(app.$$('#settleList .settle-item').length, 1, 'one person owes');
  const t = track(app);
  assert.ok(t.querySelector('.pay-input'), 'an amount box');
  assert.equal(t.querySelector('.pay-date').type, 'date', 'a date box, filled with today');
  assert.match(t.querySelector('.pay-date').value, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(addBtn(app) && markBtn(app), 'Add payment and Mark fully paid');
  assert.equal(undoBtn(app), undefined, 'nothing to undo yet');
  assert.match(app.text(t), /₹112\.50 to go/);
  assert.equal(app.$$('#settleList .settle-item.st-pending').length, 1);
  // the note says plainly how these payments are known
  const note = app.text(app.$('#payNote'));
  assert.match(note, /marked by hand/);
  assert.match(note, /no bank or UPI app confirms them/);
  assert.match(note, /saved only on this device/);
  assert.deepEqual(app.errors, []);
});

test('repay: a part payment is saved, shown, and only the rest is asked for', async () => {
  const app = await chaiOwed();
  typeValue(app, typed(app), '50');
  addBtn(app).click();

  assert.equal(Object.keys(app.saved().payments).length, 1, 'saved with the bill');
  const saved = Object.values(app.saved().payments).flat();
  assert.equal(saved.length, 1);
  assert.equal(saved[0].amount, 50);

  const t = track(app);
  assert.match(app.text(t), /₹50 paid of ₹112\.50 — ₹62\.50 left/);
  assert.equal(app.$$('#settleList .settle-item.st-partial').length, 1);
  assert.match(app.text(t.querySelector('.pay-entries')), /— ₹50/);

  // the pay link, the QR and the reminder all ask for the ₹62.50 that is left
  const link = app.$('#settleList .pay-link');
  assert.ok(link, 'the pay link is still there');
  assert.equal(new URLSearchParams(link.textContent.split('?')[1]).get('am'), '62.50');
  const upiHref = app.$('#settleList a[href^="upi:"]').getAttribute('href');
  assert.equal(new URLSearchParams(upiHref.split('?')[1]).get('am'), '62.50');
  const remind = app.$$('#settleList a').find(a => /wa\.me/.test(a.href));
  const msg = decodeURIComponent(remind.href.split('text=')[1]);
  assert.match(msg, /62\.50/);
  assert.doesNotMatch(msg, /112\.50/);
  // the shared summary carries the rest too
  assert.match(summaryWhatsappText(app), /Ravi pays Sunita ₹62\.50/);
  assert.equal(app.toast(), 'Ravi paid ₹50 — ₹62.50 left');

  // the status line above the list counts it
  assert.match(app.text(app.$('#payTotals')), /₹50 of ₹112\.50 settled/);
  assert.deepEqual(app.errors, []);
});

test('repay: zero, a negative amount and more than is owed are refused, and nothing is saved', async () => {
  const app = await chaiOwed();
  const { payments } = app.saved();
  for (const [typedAmount, why] of [['0', /more than ₹0/], ['-20', /more than ₹0/], ['500', /more than the ₹112\.50 still owed/], ['', /Enter the amount/]]) {
    typeValue(app, typed(app), typedAmount);
    addBtn(app).click();
    assert.match(app.toast(), why, `"${typedAmount}" is refused with a reason`);
  }
  assert.deepEqual(app.saved().payments, payments, 'no payment was written');
  assert.equal(app.$$('#settleList .settle-item.st-partial').length, 0);
  assert.match(app.text(app.$('#settleList')), /₹112\.50 to go/);
  assert.deepEqual(app.errors, []);
});

test('repay: Mark fully paid closes the request, and Undo brings it back', async () => {
  const app = await chaiOwed();
  markBtn(app).click();
  assert.match(app.toast(), /marked as paying the rest — ₹112\.50/);
  assert.match(app.text(track(app)), /paid in full/);
  assert.equal(app.$$('#settleList .settle-item.st-paid').length, 1);
  assert.equal(app.$('#settleList .pay-link'), null, 'no pay link when nothing is owed');
  assert.equal(app.$$('#settleList a[href^="upi:"]').length, 0);
  assert.equal(app.$$('#settleList a[href^="https://wa.me/"]').length, 0, 'and no reminder either');
  assert.match(app.text(app.$('#settleList')), /Paid in full — nothing left to ask for\./);
  assert.doesNotMatch(summaryWhatsappText(app), /Ravi pays Sunita/);
  assert.match(summaryWhatsappText(app), /Every settlement payment has been marked as paid/);
  assert.match(app.text(app.$('#payTotals')), /everything is settled/);

  undoBtn(app).click();
  assert.match(app.toast(), /Undone — ₹112\.50 is owed again/);
  assert.match(app.text(track(app)), /₹112\.50 to go/);
  assert.ok(app.$('#settleList .pay-link'), 'the pay link is back');
  assert.deepEqual(app.saved().payments, {}, 'and nothing is left in storage');
  assert.deepEqual(app.errors, []);
});

test('repay: two part payments add up, and the third is refused once the rest is settled', async () => {
  const app = await chaiOwed();
  typeValue(app, typed(app), '100');
  addBtn(app).click();
  typeValue(app, typed(app), '12.50');
  addBtn(app).click();
  assert.match(app.text(track(app)), /paid in full/);
  assert.equal(app.$$('#settleList .settle-item.st-paid').length, 1);
  assert.equal(app.$$('#settleList .pay-entries .pay-entry').length, 2);

  // a bill that changes after a payment is called out, and the numbers follow the new bill
  goStep(app, 1);
  typeValue(app, app.$('#billTotalInput'), '300');   // the bill grows to ₹300
  goStep(app, 4);
  typeValue(app, app.$$('#whoPaid .paid-amt')[1], '300');  // and Sunita still paid it all
  assert.match(app.text(app.$('#payTotals')), /edited after these payments were recorded/);
  assert.match(app.text(app.$('#payTotals')), /recalculated/);
  const st = app.text(app.$('#settleList'));
  assert.match(st, /₹112\.50 paid of ₹150 — ₹37\.50 left/, 'the larger bill leaves ₹37.50 to pay');
  assert.equal(app.$$('#settleList .settle-item.st-partial').length, 1);
  const link = app.$('#settleList .pay-link');
  assert.equal(new URLSearchParams(link.textContent.split('?')[1]).get('am'), '37.50', 'and the link carries the new remaining');
  assert.deepEqual(app.errors, []);
});

test('repay: repayments are kept apart from "Who paid the bill?"', async () => {
  const app = await chaiOwed();
  typeValue(app, typed(app), '50');
  addBtn(app).click();
  // what Sunita paid towards the bill itself is unchanged by a repayment
  assert.equal(app.$$('#whoPaid .paid-amt')[1].value, '225');
  assert.equal(app.$$('#whoPaid .paid-amt')[0].value, '');
  assert.deepEqual(Object.values(app.saved().paid), ['225'], 'the bill itself is unchanged');
  assert.match(app.text(app.$('#panel-4')), /This is who paid the bill, not what anyone has paid back/);
  assert.deepEqual(app.errors, []);
});

test('repay: a marked payment survives a reload', async () => {
  const store = new Map();
  const app = await chaiOwed(store);
  typeValue(app, typed(app), '50');
  addBtn(app).click();

  const again = await bootApp(store);          // a real refresh: same localStorage, fresh page
  goStep(again, 4);
  assert.match(again.text(track(again)), /₹50 paid of ₹112\.50 — ₹62\.50 left/);
  const remind = again.$$('#settleList a').find(a => /wa\.me/.test(a.href));
  assert.match(decodeURIComponent(remind.href.split('text=')[1]), /62\.50/);
  assert.deepEqual(again.errors, []);
});

test('repay: Save bill writes a copy under its own key and leaves the bill in progress alone', async () => {
  const store = new Map();
  const app = await chaiOwed(store);
  typeValue(app, typed(app), '50');
  addBtn(app).click();
  const before = app.saved();

  app.$('#btnSaveBill').click();
  assert.equal(app.toast(), 'Saved “Gupta Chai Stall” on this device');
  assert.equal(app.$('#billsCount').textContent, '1');
  assert.match(app.text(app.$('#savedNote')), /Saved “Gupta Chai Stall” on this device/);

  const book = JSON.parse(store.get('hisaabsplit_bills'));
  assert.equal(book.bills.length, 1);
  assert.equal(book.bills[0].name, 'Gupta Chai Stall');
  assert.equal(book.bills[0].bill.payments && Object.values(book.bills[0].bill.payments).flat()[0].amount, 50, 'the copy carries the payment');
  // the bill on screen is unchanged, still the same bill, and still saved under the old key
  const after = app.saved();
  assert.equal(after.title, before.title);
  assert.deepEqual(after.people, before.people);
  assert.equal(after.billId, book.bills[0].id, 'the bill now knows which copy it is');

  // saving again updates that copy instead of making a second one
  app.$('#btnSaveBill').click();
  assert.equal(JSON.parse(store.get('hisaabsplit_bills')).bills.length, 1);
  assert.equal(app.$('#billsCount').textContent, '1');
  assert.deepEqual(app.errors, []);
});

test('repay: saved bills can be opened, renamed and deleted', async () => {
  const store = new Map();
  const app = await chaiOwed(store);
  typeValue(app, typed(app), '50');
  addBtn(app).click();
  app.$('#btnSaveBill').click();

  // a second bill, so opening one is visible
  app.$('#btnNew').click();
  assert.equal(app.saved().billId, '', 'a new bill is not a saved one');
  addItem(app, 'Thali', '250');
  app.$('#btnSaveBill').click();
  assert.equal(app.$('#billsCount').textContent, '2');

  app.$('#btnOpenBills').click();
  assert.equal(app.$('#billsPanel').hidden, false);
  assert.equal(app.$('#btnOpenBills').getAttribute('aria-expanded'), 'true');
  const rows = () => app.$$('#billsPanel .bill-item');
  assert.equal(rows().length, 2);
  assert.match(app.text(rows()[0]), /0 people · ₹250/);
  assert.equal(rows()[0].querySelector('.bill-name').value, 'Bill', 'the second bill was saved as “Bill”');

  // rename the first (the chai bill)
  const chaiRow = rows().find(r => r.querySelector('.bill-name').value === 'Gupta Chai Stall');
  const nameBox = chaiRow.querySelector('.bill-name');
  typeValue(app, nameBox, 'Friday chai');
  assert.equal(JSON.parse(store.get('hisaabsplit_bills')).bills.find(b => b.id !== app.saved().billId).name, 'Friday chai');

  // open it: a bill on screen that was saved is replaced without a second tap
  const open = [...chaiRow.querySelectorAll('button')].find(b => b.textContent === 'Open');
  open.click();
  assert.match(app.toast(), /Opened “Friday chai”/);
  assert.equal(app.saved().title, 'Gupta Chai Stall', 'the bill itself came back');
  assert.equal(app.saved().people.length, 2);
  assert.equal(Object.values(app.saved().payments).flat()[0].amount, 50, 'with its payment');
  assert.equal(app.$$('#settleList .settle-item.st-partial').length, 1, 'and the screen shows it');

  // delete: the first tap only warns, the second removes the copy
  app.$('#btnOpenBills').click();
  const row = app.$$('#billsPanel .bill-item').find(r => r.querySelector('.bill-name').value === 'Friday chai');
  const del = [...row.querySelectorAll('button')].find(b => b.textContent === 'Delete');
  del.click();
  assert.match(app.toast(), /Tap Delete again/);
  assert.equal(app.$$('#billsPanel .bill-item').length, 2, 'nothing deleted yet');
  del.click();
  assert.equal(app.$$('#billsPanel .bill-item').length, 1);
  assert.equal(JSON.parse(store.get('hisaabsplit_bills')).bills.length, 1);
  assert.equal(app.$('#billsCount').textContent, '1');
  assert.equal(app.saved().title, 'Gupta Chai Stall', 'the open bill is not touched by deleting a saved copy');
  assert.deepEqual(app.errors, []);
});

test('repay: an unsaved bill on screen needs a second tap before a saved one replaces it', async () => {
  const store = new Map();
  const app = await chaiOwed(store);
  app.$('#btnSaveBill').click();
  app.$('#btnNew').click();
  addItem(app, 'Thali', '250');            // now on screen: an unsaved bill
  app.$('#btnOpenBills').click();
  const row = app.$$('#billsPanel .bill-item')[0];
  const open = [...row.querySelectorAll('button')].find(b => b.textContent === 'Open');
  open.click();
  assert.match(app.toast(), /not saved — tap Open again/);
  assert.equal(app.saved().title, 'Bill', 'still the bill on screen');
  open.click();
  assert.match(app.toast(), /Opened “Gupta Chai Stall”/);
  assert.equal(app.saved().title, 'Gupta Chai Stall');
  assert.deepEqual(app.errors, []);
});

test('repay: a reload shows the saved bills list, and old saved data still loads', async () => {
  const store = new Map();
  const app = await chaiOwed(store);
  app.$('#btnSaveBill').click();

  // an old bill saved before payments existed, under the original key
  const old = { v: 3, title: 'Old dinner', items: [{ id: 'i9', name: 'Thali', price: 400 }], extras: [], billTotal: null, people: [{ id: 'p1', name: 'Rahul' }, { id: 'p2', name: 'Priya' }], mode: 'equal', fixed: {}, paid: { p2: '400' }, upi: '', step: 4 };
  const fresh = await bootApp(store, { saved: old });
  assert.equal(fresh.$('#billsCount').textContent, '1', 'the saved copy survived the reload');
  fresh.$('#btnOpenBills').click();
  assert.equal(fresh.$$('#billsPanel .bill-item').length, 1);
  assert.match(fresh.text(fresh.$('#billsPanel')), /2 people · ₹225/);

  // the old bill still loads with no payments, and a payment can be added to it straight away
  goStep(fresh, 4);
  assert.deepEqual(fresh.saved().payments, {});
  assert.ok(fresh.$$('#settleList .pay-input').length >= 1, 'the old bill gets the new boxes');
  assert.deepEqual(fresh.errors, []);
});

test('repay: the payments note is spelled out, and only in the settlement', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'chai');
  goStep(app, 4);
  assert.equal(app.$('#payNote').hidden, true, 'nothing to explain before anyone has paid');
  assert.equal(app.$('#payTotals').hidden, true);
  typeValue(app, app.$$('#whoPaid .paid-amt')[1], '225');
  assert.equal(app.$('#payNote').hidden, false);
  assert.match(app.text(app.$('#payNote')), /Payments are marked by hand/);
  assert.match(app.text(app.$('#payNote')), /no bank or UPI app confirms them/);
  assert.match(app.text(app.$('#payNote')), /saved only on this device/);
  assert.deepEqual(app.errors, []);
});
