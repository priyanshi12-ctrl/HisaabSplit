import { test } from 'node:test';
import assert from 'node:assert';
import { computeSplit, computeBalances, settle } from '../src/split.js';

const P = (id, name) => ({ id, name });
const A = P('a', 'Rahul'), B = P('b', 'Priya'), C = P('c', 'Aman'), D = P('d', 'Meera');

test('single payer: everyone owes the payer, fewest payments', () => {
  const shares = [A, B, C].map(p => ({ person: p, amount: 100, lines: [] }));
  const balances = computeBalances(shares, { a: '300' });
  const t = settle(balances);
  assert.equal(t.length, 2);
  assert.deepEqual(t.map(x => [x.from.id, x.to.id, x.amount]), [['b', 'a', 100], ['c', 'a', 100]]);
});

test('multiple payers settle with minimum transfers', () => {
  const shares = [A, B, C].map(p => ({ person: p, amount: 100, lines: [] }));
  const balances = computeBalances(shares, { a: '150', b: '150' });
  const t = settle(balances);
  assert.equal(t.length, 2);                      // c pays a and b — never more than people−1
  assert.ok(t.every(x => x.from.id === 'c'));
  assert.equal(t.reduce((s, x) => s + Math.round(x.amount * 100), 0), 10000);
});

test('transfers always zero out every balance, to the paisa', () => {
  const items = [{ id: 'i1', name: 'Thali', qty: 1, price: 100 }];
  const r = computeSplit({ items, people: [A, B, C], mode: 'equal' }); // 33.34/33.33/33.33
  const balances = computeBalances(r.shares, { a: '100' });
  const t = settle(balances);
  const pos = { a: 10000, b: 0, c: 0 };           // cash each person is out of pocket
  const owed = Object.fromEntries(balances.map(b => [b.person.id, Math.round(b.share * 100)]));
  t.forEach(x => { pos[x.from.id] += Math.round(x.amount * 100); pos[x.to.id] -= Math.round(x.amount * 100); });
  for (const id of ['a', 'b', 'c']) assert.equal(pos[id], owed[id]);
});

test('already settled — no transfers', () => {
  const shares = [A, B].map(p => ({ person: p, amount: 50, lines: [] }));
  const t = settle(computeBalances(shares, { a: '50', b: '50' }));
  assert.equal(t.length, 0);
});

test('four people, messy payers — at most three payments', () => {
  const shares = [A, B, C, D].map((p, i) => ({ person: p, amount: [120, 80, 150, 50][i], lines: [] }));
  const balances = computeBalances(shares, { a: '200', c: '200' });
  const t = settle(balances);
  assert.ok(t.length <= 3);
  // conservation: total transferred equals total owed by debtors
  const owed = balances.filter(b => b.net < 0).reduce((s, b) => s + Math.round(-b.net * 100), 0);
  const moved = t.reduce((s, x) => s + Math.round(x.amount * 100), 0);
  assert.equal(owed, moved);
});

test('blank or invalid paid amounts count as zero', () => {
  const shares = [A, B].map(p => ({ person: p, amount: 50, lines: [] }));
  const balances = computeBalances(shares, { a: '', b: 'abc' });
  assert.deepEqual(balances.map(b => b.paid), [0, 0]);
});
