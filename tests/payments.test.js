// Repayments against a settlement: what is owed, what has been paid back, what is left,
// and every way a typed payment can be wrong.
import { test } from 'node:test';
import assert from 'node:assert';

import {
  paymentKey, transferStatus, addPayment, undoPayment, markFullyPaid, billTotals,
  withRemaining, applyRemaining, paymentsChangedWarning, normalizePayments, dropPersonPayments,
  dateLabel, todayISO, statusText, totalsText, PAY_NOTE, PENDING, PARTIAL, PAID,
} from '../src/payments.js';
import { normalizeState, emptyState, STATE_V } from '../src/state.js';
import { resultModel, summaryText } from '../src/views.js';
import { upiLink, payPageLink } from '../src/upi.js';

const ORIGIN = 'https://hisaabsplit.test';
const RAHUL = { id: 'a', name: 'Rahul', color: '#111' };
const PRIYA = { id: 'b', name: 'Priya', color: '#222', upi: 'priya@okhdfcbank' };

// Rahul owes Priya ₹300 — one transfer, with a pay link to Priya's own UPI ID.
const transfer = () => ({
  from: RAHUL, to: PRIYA, amount: 300, payee: 'Priya',
  upiLink: upiLink({ vpa: PRIYA.upi, payee: 'Priya', amount: 300, note: 'Dinner — settle up' }),
  payUrl: payPageLink(ORIGIN, { vpa: PRIYA.upi, payee: 'Priya', amount: 300, note: 'Dinner — settle up' }),
  needsReceiverUpi: false,
});

test('payments: a transfer starts pending with everything left', () => {
  const st = transferStatus(transfer(), {});
  assert.equal(st.owed, 300);
  assert.equal(st.paid, 0);
  assert.equal(st.remaining, 300);
  assert.equal(st.status, PENDING);
  assert.deepEqual(st.entries, []);
  assert.match(statusText(st), /₹300 to go/);
});

test('payments: a part payment makes it partial, and the remaining is exact', () => {
  const one = addPayment({}, transfer(), { amount: '120.50', date: '2026-12-20', id: 'p1' });
  assert.equal(one.ok, true);
  const st = transferStatus(transfer(), one.payments);
  assert.equal(st.paid, 120.5);
  assert.equal(st.remaining, 179.5);
  assert.equal(st.status, PARTIAL);
  assert.equal(st.entries.length, 1);
  assert.equal(st.entries[0].date, '2026-12-20');
  assert.equal(st.entries[0].owed, 300, 'what was owed when it was recorded is kept');
  assert.match(statusText(st), /₹120\.50 paid of ₹300 — ₹179\.50 left/);
});

test('payments: paying the rest by hand makes it paid, and nothing is left', () => {
  let p = addPayment({}, transfer(), { amount: 100 }).payments;
  p = addPayment(p, transfer(), { amount: 200 }).payments;
  const st = transferStatus(transfer(), p);
  assert.equal(st.status, PAID);
  assert.equal(st.remaining, 0);
  assert.equal(st.overpaidBy, 0);
  assert.equal(statusText(st), 'paid in full');
  assert.equal(withRemaining(transfer(), p), null, 'a paid transfer produces no payment request');
});

test('payments: zero, a negative amount, junk and more than is owed are all refused', () => {
  const base = {};
  const cases = [
    ['', /Enter the amount/],
    ['   ', /Enter the amount/],
    ['0', /more than ₹0/],
    ['-50', /more than ₹0/],
    ['abc', /Enter the amount/],
    ['301', /more than the ₹300 still owed/],
  ];
  for (const [typed, why] of cases) {
    const r = addPayment(base, transfer(), { amount: typed });
    assert.equal(r.ok, false, `"${typed}" must be refused`);
    assert.match(r.error, why);
    assert.deepEqual(r.payments, base, 'nothing is saved when a payment is refused');
  }
  // exactly what is owed is fine
  assert.equal(addPayment(base, transfer(), { amount: '300' }).ok, true);
});

test('payments: a second payment cannot push the total past what is owed', () => {
  const p = addPayment({}, transfer(), { amount: 250 }).payments;
  const over = addPayment(p, transfer(), { amount: 60 });
  assert.equal(over.ok, false);
  assert.match(over.error, /more than the ₹50 still owed/);
  assert.equal(addPayment(p, transfer(), { amount: 50 }).ok, true);
});

test('payments: undo takes back the most recent payment only', () => {
  let p = addPayment({}, transfer(), { amount: 100, date: '2026-12-01' }).payments;
  p = addPayment(p, transfer(), { amount: 50, date: '2026-12-02' }).payments;
  const back = undoPayment(p, transfer());
  assert.equal(back.ok, true);
  assert.equal(back.removed.amount, 50);
  assert.equal(transferStatus(transfer(), back.payments).paid, 100);
  const last = undoPayment(back.payments, transfer());
  assert.equal(last.ok, true);
  assert.equal(transferStatus(transfer(), last.payments).paid, 0);
  assert.deepEqual(last.payments, {}, 'the key is gone once nothing is left');
  const none = undoPayment({}, transfer());
  assert.equal(none.ok, false);
  assert.match(none.error, /no payment recorded/);
});

test('payments: mark fully paid fills in exactly what is left', () => {
  const p = addPayment({}, transfer(), { amount: 99.99, date: '2026-12-05' }).payments;
  const done = markFullyPaid(p, transfer(), { date: '2026-12-06' });
  assert.equal(done.ok, true);
  assert.equal(done.entry.amount, 200.01);
  const st = transferStatus(transfer(), done.payments);
  assert.equal(st.status, PAID);
  assert.equal(st.paid, 300);
  assert.equal(markFullyPaid(done.payments, transfer()).ok, false, 'already paid cannot be marked again');
});

test('payments: the summary of a whole bill counts pending, partial and paid', () => {
  const second = { from: { id: 'c', name: 'Aman' }, to: PRIYA, amount: 100, upiLink: null, payUrl: null };
  const third = { from: { id: 'd', name: 'Neha' }, to: PRIYA, amount: 50, upiLink: null, payUrl: null };
  let p = addPayment({}, transfer(), { amount: 300 }).payments;      // Rahul paid
  p = addPayment(p, second, { amount: 40 }).payments;                // Aman partly
  const totals = billTotals([transfer(), second, third], p);
  assert.equal(totals.owed, 450);
  assert.equal(totals.paid, 340);
  assert.equal(totals.remaining, 110);
  assert.deepEqual(totals.counts, { pending: 1, partial: 1, paid: 1 });
  assert.equal(totals.allPaid, false);
  assert.match(totalsText(totals), /₹340 of ₹450 settled · ₹110 left · 1 paid, 1 partly paid, 1 pending/);
  // everything paid
  const all = billTotals([transfer()], addPayment({}, transfer(), { amount: 300 }).payments);
  assert.equal(all.allPaid, true);
  assert.match(totalsText(all), /everything is settled/);
});

test('payments: the pay link and QR carry only what is left', () => {
  const p = addPayment({}, transfer(), { amount: 120 }).payments;
  const left = withRemaining(transfer(), p);
  assert.equal(left.amount, 180);
  const upiAm = new URLSearchParams(left.upiLink.split('?')[1]).get('am');
  const pageAm = new URLSearchParams(left.payUrl.split('?')[1]).get('am');
  assert.equal(upiAm, '180.00');
  assert.equal(pageAm, '180.00');
  assert.match(left.payUrl, /^https:\/\/hisaabsplit\.test\/pay\.html\?/);
  assert.equal(new URLSearchParams(left.payUrl.split('?')[1]).get('pa'), 'priya@okhdfcbank');
  // with nothing paid, the remaining is the whole amount
  assert.equal(withRemaining(transfer(), {}).amount, 300);
});

test('payments: the shared summary lists only what is still to be paid', () => {
  const shares = [
    { person: RAHUL, amount: 300, lines: [] },
    { person: PRIYA, amount: 300, lines: [] },
  ];
  const model = resultModel({ split: { shares, total: 600 }, paid: { b: '600' }, upi: '', title: 'Dinner', origin: ORIGIN });
  assert.equal(model.phase, 'settle');
  assert.equal(model.transfers.length, 1);
  const t = model.transfers[0];
  const p = addPayment({}, t, { amount: 200 }).payments;
  const shared = applyRemaining(model, p);
  assert.equal(shared.transfers.length, 1);
  assert.equal(shared.transfers[0].amount, 100, 'the message asks for ₹100, not ₹300');
  const text = summaryText(shared);
  assert.match(text, /Rahul pays Priya ₹100/);
  assert.doesNotMatch(text, /Rahul pays Priya ₹300/);
  assert.match(text, /am=100\.00/);
  assert.match(text, /Pay: https:\/\/hisaabsplit\.test\/pay\.html/);

  // everything paid: nothing is asked for, and the message says so
  const done = applyRemaining(model, addPayment({}, t, { amount: 300 }).payments);
  assert.equal(done.transfers.length, 0);
  const doneText = summaryText(done);
  assert.doesNotMatch(doneText, /Rahul pays/);
  assert.doesNotMatch(doneText, /Pay: /);
  assert.match(doneText, /Every settlement payment has been marked as paid — nothing is left to send\./);
});

test('payments: a non-settlement model is left alone', () => {
  const ask = { phase: 'ask', transfers: [], summary: { title: 'X', lines: [] } };
  assert.equal(applyRemaining(ask, {}), ask);
  assert.equal(applyRemaining(null, {}), null);
});

test('payments: editing the bill after a payment is flagged, not silently swallowed', () => {
  const p = addPayment({}, transfer(), { amount: 100 }).payments;
  assert.equal(paymentsChangedWarning([transfer()], p), '', 'nothing changed yet');
  const bigger = { ...transfer(), amount: 400 };
  assert.notEqual(paymentsChangedWarning([bigger], p), '');
  assert.match(paymentsChangedWarning([bigger], p), /edited after these payments were recorded/);
  // the amounts really are recalculated from the new bill
  const st = transferStatus(bigger, p);
  assert.equal(st.owed, 400);
  assert.equal(st.remaining, 300);
  assert.equal(st.changed, true);
  // a smaller bill leaves the payment too large: it is shown as paid with the excess stated
  const smaller = { ...transfer(), amount: 60 };
  const stSmall = transferStatus(smaller, p);
  assert.equal(stSmall.status, PAID);
  assert.equal(stSmall.overpaidBy, 40);
  assert.match(statusText(stSmall), /₹40 over the bill/);
});

test('payments: what is loaded from storage keeps only real payments', () => {
  const raw = {
    [paymentKey('a', 'b')]: [
      { id: 'p1', amount: 100, date: '2026-12-01', owed: 300 },
      { id: 'p2', amount: 0 },                    // zero is dropped
      { id: 'p3', amount: -20 },                   // negative is dropped
      { id: 'p4', amount: 'abc' },                 // junk is dropped
      'junk',
      { id: 'p5', amount: 5, date: 'not-a-date' }, // kept, without a date
    ],
    [paymentKey('a', 'a')]: [{ id: 'p6', amount: 10 }],   // paying yourself is not a payment
    'nonsense': [],
    bogus: [{ id: 'p7', amount: 10 }],
  };
  const out = normalizePayments(raw);
  assert.equal(Object.keys(out).length, 1);
  assert.deepEqual(out[paymentKey('a', 'b')].map(e => e.amount), [100, 5]);
  assert.equal(out[paymentKey('a', 'b')][1].date, undefined);
  assert.equal(normalizePayments(null) && typeof normalizePayments(null), 'object');
  assert.deepEqual(normalizePayments(undefined), {});
});

test('payments: removing a person removes the payments they were part of', () => {
  const p = addPayment({}, transfer(), { amount: 10 }).payments;
  assert.deepEqual(dropPersonPayments(p, 'z'), p, 'unrelated people keep theirs');
  assert.deepEqual(dropPersonPayments(p, 'a'), {});
  assert.deepEqual(dropPersonPayments(p, 'b'), {});
});

test('payments: a saved bill keeps them, and ids that get repaired carry them along', () => {
  // two people who were saved with the same id: the repair gives the second a new one, and the
  // payment has to follow the person it belongs to
  const saved = {
    v: STATE_V, title: 'Dinner', items: [], extras: [], billTotal: 600, mode: 'equal',
    people: [{ id: 'dup', name: 'Rahul' }, { id: 'dup', name: 'Priya', upi: 'priya@okhdfcbank' }],
    fixed: {}, paid: { dup: '600' }, upi: '', step: 4,
    payments: { [paymentKey('dup', 'dup')]: [{ id: 'p1', amount: 50 }] },
  };
  const S = normalizeState(saved);
  assert.equal(S.people.length, 2);
  const [a, b] = S.people.map(p => p.id);
  assert.notEqual(a, b, 'the duplicate id was repaired');
  // a payment between two people who had the same id becomes a payment to the first of them
  const keys = Object.keys(S.payments);
  assert.equal(keys.length, 0, 'a person paying themselves is dropped, and that is what a duplicate id meant');
  // a real payment between two different people survives, filed under the repaired ids
  const S2 = normalizeState({
    ...saved,
    people: [{ id: 'x', name: 'Rahul' }, { id: 'y', name: 'Priya' }],
    paid: {},
    payments: { [paymentKey('x', 'y')]: [{ id: 'p1', amount: 50, date: '2026-12-01' }] },
  });
  assert.deepEqual(Object.keys(S2.payments), [paymentKey('x', 'y')]);
  assert.equal(S2.payments[paymentKey('x', 'y')][0].amount, 50);
});

test('payments: a bill saved before payments existed still loads, with none', () => {
  const S = normalizeState({ v: STATE_V, title: 'Old', items: [], people: [{ id: 'a', name: 'Rahul' }], paid: {} });
  assert.deepEqual(S.payments, {});
  assert.equal(S.billId, '');
  assert.deepEqual(emptyState().payments, {});
});

test('payments: dates are read as they are written, and today is today', () => {
  assert.equal(dateLabel('2026-12-05'), '5 Dec 2026');
  assert.equal(dateLabel(''), '');
  assert.equal(dateLabel('junk'), '');
  assert.match(todayISO(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(todayISO(new Date(2026, 0, 9)), '2026-01-09');
  assert.match(PAY_NOTE, /marked by hand/);
  assert.match(PAY_NOTE, /only on this device/);
  assert.match(PAY_NOTE, /no bank or UPI app confirms them/);
});
