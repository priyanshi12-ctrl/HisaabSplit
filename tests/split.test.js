import { test } from 'node:test';
import assert from 'node:assert';
import { computeSplit, itemsSum, splitPaise, inr } from '../src/split.js';
import { upiLink, payPageLink, whatsappText, UPI_RE } from '../src/upi.js';

const people = [{ id: 'a', name: 'Rahul' }, { id: 'b', name: 'Priya' }, { id: 'c', name: 'Aman' }];
const items = [
  { id: 'i1', name: 'Paneer', qty: 2, price: 200 },
  { id: 'i2', name: 'Naan', qty: 4, price: 30 },
];
const sum = (shares) => shares.reduce((s, x) => s + Math.round(x.amount * 100), 0);

test('items sum', () => {
  assert.equal(itemsSum(items), 520);
});

test('equal split adds up exactly', () => {
  const r = computeSplit({ items, people, mode: 'equal' });
  assert.equal(r.total, 520);
  assert.equal(sum(r.shares), 52000);
});

test('equal split with ugly rounding is paise-exact', () => {
  const it = [{ id: 'x', name: 'Thali', qty: 1, price: 100 }];
  const r = computeSplit({ items: it, people, mode: 'equal' });
  assert.equal(r.total, 100);
  assert.equal(sum(r.shares), 10000);              // 33.34 + 33.33 + 33.33
  const amounts = r.shares.map(s => s.amount).sort();
  assert.deepEqual(amounts, [33.33, 33.33, 33.34]);
});

test('item-wise assignment with shared items and tax adds up exactly', () => {
  const it = [
    { ...items[0], assignees: ['a', 'b'] },       // paneer 400 shared by a+b
    { ...items[1], assignees: [] },               // naan 120 shared by all
  ];
  const extras = [{ label: 'GST 5%', amount: 26 }, { label: 'Service charge', amount: 13 }];
  const r = computeSplit({ items: it, extras, people, mode: 'items' });
  assert.equal(r.total, 559);
  assert.equal(sum(r.shares), 55900);
  const by = Object.fromEntries(r.shares.map(s => [s.person.id, s.amount]));
  // a: 200 (paneer) + 40 (naan) + 8.67 (gst) + 4.34 (service) = 253.01
  assert.equal(by.a, 253.01);
  assert.equal(by.b, 253);
  assert.equal(by.c, 52.99);
  assert.equal(sum(r.shares), 55900);
});

test('printed bill total wins — shares reconciled to it exactly', () => {
  // items add to 520 but the printed bill says 537.50
  const r = computeSplit({ items, people, mode: 'items', billTotal: 537.5 });
  assert.equal(r.total, 537.5);
  assert.equal(sum(r.shares), 53750);
  assert.ok(r.shares.some(s => s.lines.some(l => /match the printed bill total/.test(l.label))));
});

test('printed bill total lower than items — discount adjustment, still exact', () => {
  const r = computeSplit({ items, people, mode: 'equal', billTotal: 500 });
  assert.equal(r.total, 500);
  assert.equal(sum(r.shares), 50000);
});

test('fixed split — rest shared exactly', () => {
  const r = computeSplit({ items, people, mode: 'fixed', fixed: { a: 400 } });
  const by = Object.fromEntries(r.shares.map(s => [s.person.id, s.amount]));
  assert.equal(by.a, 400);
  assert.equal(by.b + by.c, 120);
  assert.equal(sum(r.shares), 52000);
});

test('fixed amounts overflowing the total error out', () => {
  const r = computeSplit({ items, people, mode: 'fixed', fixed: { a: 900 } });
  assert.ok(r.error);
});

test('everyone fixed but amounts mismatch the total — error, never a wrong split', () => {
  const r = computeSplit({ items, people, mode: 'fixed', fixed: { a: 100, b: 100, c: 100 } });
  assert.ok(r.error);
  const ok = computeSplit({ items, people, mode: 'fixed', fixed: { a: 100, b: 200, c: 220 } });
  assert.ok(!ok.error);
  assert.equal(sum(ok.shares), 52000);
});

test('splitPaise distributes remainder paise fairly and exactly', () => {
  assert.deepEqual(splitPaise(100, ['a', 'b', 'c']), { a: 34, b: 33, c: 33 });
  assert.deepEqual(splitPaise(-100, ['a', 'b', 'c']), { a: -34, b: -33, c: -33 });
  assert.deepEqual(splitPaise(1, ['a', 'b']), { a: 1, b: 0 });
});

test('no people is a friendly error', () => {
  const r = computeSplit({ items, people: [], mode: 'equal' });
  assert.ok(r.error);
});

test('upi link', () => {
  assert.ok(UPI_RE.test('rahul@okhdfcbank'));
  assert.ok(!UPI_RE.test('not-an-upi'));
  const l = upiLink({ vpa: 'rahul@okhdfcbank', payee: 'Goa trip', amount: 240.5, note: 'bill' });
  assert.ok(l.startsWith('upi://pay?'));
  assert.ok(l.includes('am=240.50'));
  assert.ok(l.includes('pa=rahul%40okhdfcbank'));
});

test('pay page link is https and carries the payment', () => {
  const l = payPageLink('https://hisaabsplit.vercel.app', { vpa: 'rahul@okhdfcbank', payee: 'Rahul', amount: 99.5, note: 'Dinner' });
  assert.ok(l.startsWith('https://hisaabsplit.vercel.app/pay.html?'));
  assert.ok(l.includes('am=99.50'));
  assert.ok(l.includes('pa=rahul%40okhdfcbank'));
});

test('whatsapp text carries tappable pay links and settle lines', () => {
  const shares = [{ person: { id: 'a', name: 'Rahul' }, amount: 100 }];
  // before anyone has said who paid: the share line carries its own tappable pay link
  const t = whatsappText({ title: 'Dinner', shares, payerVpa: 'r@okhdfc', inrFmt: inr, payLinks: { a: 'https://x/pay.html?pa=r' } });
  assert.ok(t.includes('https://x/pay.html?pa=r'));
  assert.ok(t.includes('Rahul: ₹100'));
  // once settlement lines are known they are in the message
  const s = whatsappText({ title: 'Dinner', shares, payerVpa: 'r@okhdfc', inrFmt: inr, payLinks: { a: 'https://x/pay.html?pa=r' }, settleLines: ['Rahul → Priya: ₹50'] });
  assert.ok(s.includes('Rahul → Priya: ₹50'));
});
