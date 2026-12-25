// UPI IDs per receiver, the warning before sharing, the photo review and the fixed-mode labels.
import { test } from 'node:test';
import assert from 'node:assert';

import { resultModel, receiverUpiRows, shareBlockWarning, ocrReview, fixedLabel, summaryText } from '../src/views.js';

const ORIGIN = 'https://hisaabsplit.test';
const P = (id, name, upi) => ({ id, name, color: '#333', ...(upi ? { upi } : {}) });

// Rahul and Priya both paid nothing; Aman paid the whole ₹300 bill, so both pay Aman.
const bill = (amanUpi, rahulUpi) => ({
  shares: [
    { person: P('a', 'Rahul'), amount: 100, lines: [] },
    { person: P('b', 'Priya'), amount: 100, lines: [] },
    { person: P('c', 'Aman', amanUpi), amount: 100, lines: [] },
  ],
  total: 300,
  people: [P('a', 'Rahul', rahulUpi), P('b', 'Priya'), P('c', 'Aman', amanUpi)],
});
const settled = (amanUpi) => resultModel({
  split: bill(amanUpi), paid: { c: '300' }, upi: '', title: 'Dinner', origin: ORIGIN,
});

test('receivers: a settled bill asks each receiver for their own UPI ID', () => {
  const m = settled('');
  assert.equal(m.phase, 'settle');
  const rows = receiverUpiRows(m);
  assert.equal(rows.length, 1, 'only Aman receives money');
  assert.equal(rows[0].person.name, 'Aman');
  assert.equal(rows[0].amount, 200, 'Rahul and Priya each owe ₹100');
  assert.equal(rows[0].missing, true);
  assert.equal(rows[0].typedInvalid, false, 'nothing typed is missing, not invalid');
  assert.deepEqual(rows[0].payers.sort(), ['Priya', 'Rahul']);
});

test('receivers: a valid UPI ID is not missing, a wrong-looking one is called out', () => {
  const ok = receiverUpiRows(settled('aman@okhdfcbank'));
  assert.equal(ok[0].missing, false);
  assert.equal(ok[0].valid, true);
  assert.equal(ok[0].upi, 'aman@okhdfcbank');

  const bad = receiverUpiRows(settled('aman@'));
  assert.equal(bad[0].missing, true);
  assert.equal(bad[0].typedInvalid, true, 'typed but unusable is a different message');
  assert.equal(bad[0].valid, false);
});

test('receivers: nothing is asked before the settlement, and never with no model', () => {
  const ask = resultModel({ split: bill('aman@okhdfcbank'), paid: {}, upi: '', title: 'Dinner', origin: ORIGIN });
  assert.equal(ask.phase, 'ask');
  assert.deepEqual(receiverUpiRows(ask), []);
  assert.deepEqual(receiverUpiRows(null), []);
});

test('sharing: no warning when every receiver has a usable UPI ID', () => {
  assert.equal(shareBlockWarning(settled('aman@okhdfcbank')), '');
  assert.equal(shareBlockWarning(null), '');
});

test('sharing: a missing UPI ID warns before the summary goes out, by name', () => {
  const w = shareBlockWarning(settled(''));
  assert.match(w, /Aman/);
  assert.match(w, /pay link is missing/);
  assert.match(w, /Share anyway\?$/);
  // the summary really does go out without that link
  assert.doesNotMatch(summaryText(settled('')), /Pay:/);
  assert.match(summaryText(settled('aman@okhdfcbank')), /Pay: https:\/\//);
});

test('sharing: two receivers with no UPI ID are both named', () => {
  const split = {
    shares: [
      { person: P('a', 'Rahul'), amount: 100, lines: [] },
      { person: P('b', 'Priya'), amount: 100, lines: [] },
      { person: P('c', 'Aman'), amount: 100, lines: [] },
    ],
    total: 600,
  };
  const m = resultModel({ split, paid: { a: '300', b: '300' }, upi: 'aman@okhdfcbank', title: 'Trip', origin: ORIGIN });
  const rows = receiverUpiRows(m);
  assert.ok(rows.length >= 1);
  const w = shareBlockWarning(m);
  assert.ok(rows.filter(r => r.missing).length > 1, 'both receivers are missing an ID here');
  assert.match(w, /No UPI ID for Rahul and Priya yet/);
  assert.match(w, /their pay links are missing/);
});

test('the summary carries every pay link for the receivers that have an ID', () => {
  const t = summaryText(settled('aman@okhdfcbank'));
  const links = t.match(/https?:\/\/\S+/g) || [];
  assert.ok(links.length >= 1);
  assert.ok(links.every(l => /pay\.html/.test(l)), 'every link is a pay page link: ' + links.join(' '));
  // one payment per payer, both pointing at the same receiver
  assert.equal(links.length, 2);
});

// ---- the photo review ----
test('review: lines with no price are flagged, and the gap from the printed total is shown', () => {
  const r = ocrReview([
    { id: 'i1', name: 'Paneer Tikka', qty: 1, price: 280 },
    { id: 'i2', name: 'Naan', qty: 2, price: null },
    { id: 'i3', name: 'Chai', qty: 1, price: 40 },
  ], 400);
  assert.equal(r.count, 3);
  assert.equal(r.sum, 320);
  assert.equal(r.total, 400);
  assert.equal(r.difference, 80);
  assert.equal(r.matches, false);
  assert.equal(r.flagged, 1);
  assert.equal(r.rows[1].flagged, true);
  assert.match(r.rows[1].reason, /no price/);
  assert.match(r.message, /₹80 unaccounted/);
  assert.match(r.message, /Fix the lines marked below/);
});

test('review: a reading that matches the printed total says so', () => {
  const r = ocrReview([
    { id: 'i1', name: 'Thali', qty: 1, price: 250 },
    { id: 'i2', name: 'Lassi', qty: 2, price: 75 },
  ], 400);
  assert.equal(r.sum, 400);
  assert.equal(r.matches, true);
  assert.equal(r.flagged, 0);
  assert.match(r.message, /matches the bill total/);
});

test('review: a zero price, a bill that reads too high, and an empty reading', () => {
  const zero = ocrReview([{ id: 'i1', name: 'Naan', qty: 1, price: 0 }], 80);
  assert.equal(zero.rows[0].flagged, true);
  assert.match(zero.rows[0].reason, /₹0/);
  assert.equal(zero.difference, 80);

  const over = ocrReview([{ id: 'i1', name: 'Thali', qty: 1, price: 500 }], 400);
  assert.equal(over.difference, -100);
  assert.match(over.message, /₹100 too much/);

  const none = ocrReview([], 400);
  assert.equal(none.count, 0);
  assert.match(none.message, /Nothing was read/);

  const noTotal = ocrReview([{ id: 'i1', name: 'Chai', qty: 1, price: 20 }], null);
  assert.equal(noTotal.total, null);
  assert.equal(noTotal.difference, null);
  assert.match(noTotal.message, /No printed total/);
});

test('review: quantity multiplies the line, and a bad qty counts as one', () => {
  const r = ocrReview([{ id: 'i1', name: 'Naan', qty: 3, price: 40 }, { id: 'i2', name: 'Chai', qty: 0, price: 20 }], 140);
  assert.equal(r.rows[0].amount, 120);
  assert.equal(r.rows[1].qty, 1);
  assert.equal(r.sum, 140);
  assert.equal(r.matches, true);
});

// ---- fixed mode labels ----
test('fixed: the label says the amount, and says nothing when there is none', () => {
  assert.equal(fixedLabel(500, n => '₹' + n), 'fixed ₹500');
  assert.equal(fixedLabel(0, n => '₹' + n), 'fixed ₹0', '₹0 is a real choice — this person pays nothing');
  assert.equal(fixedLabel(null), '');
  assert.equal(fixedLabel(''), '');
  assert.equal(fixedLabel(undefined), '');
  assert.equal(fixedLabel(-5), '', 'a negative fixed amount is not accepted');
  assert.match(fixedLabel(1250), /fixed ₹1,250|fixed ₹1250/);
});
