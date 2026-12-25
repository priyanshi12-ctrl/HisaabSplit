// Saved bills: the book of bills kept in this browser, on its own key, next to the bill in progress.
import { test } from 'node:test';
import assert from 'node:assert';

import {
  BILLS_KEY, MAX_BILLS, emptyBook, parseBook, saveBill, renameBill, deleteBill, findBill,
  bookIsEmpty, billMeta, billFromSaved, cleanBillName, savedWhen,
} from '../src/bills.js';
import { STATE_V } from '../src/state.js';

const bill = (title, total, extra = {}) => ({
  v: STATE_V, title, items: [{ id: 'i1', name: 'Chai', price: total }], extras: [], billTotal: null,
  people: [{ id: 'a', name: 'Rahul' }, { id: 'b', name: 'Priya' }], mode: 'equal',
  fixed: {}, paid: { b: String(total) }, upi: '', step: 4, payments: {}, billId: '', ...extra,
});

test('bills: an empty or broken book is read as empty, never as an error', () => {
  for (const raw of [null, undefined, '', 'not json', '[]', '{}', '{"bills":5}', 42]) {
    const b = parseBook(raw);
    assert.deepEqual(b, emptyBook());
    assert.equal(bookIsEmpty(b), true);
  }
  assert.deepEqual(parseBook('{"v":99,"bills":[]}'), { v: 1, bills: [] });
});

test('bills: saving keeps one entry, and saving the same bill again updates it in place', () => {
  let book = emptyBook();
  const first = saveBill(book, { name: 'Chai run', bill: bill('Chai run', 225), now: 1000 });
  book = first.book;
  assert.equal(first.created, true);
  assert.equal(book.bills.length, 1);
  assert.equal(book.bills[0].name, 'Chai run');
  assert.equal(book.bills[0].savedAt, 1000);

  // same id: replaced, not duplicated
  const again = saveBill(book, { id: first.id, name: 'Chai run 2', bill: bill('Chai run 2', 300), now: 2000 });
  book = again.book;
  assert.equal(again.created, false);
  assert.equal(book.bills.length, 1);
  assert.equal(book.bills[0].id, first.id);
  assert.equal(book.bills[0].name, 'Chai run 2');
  assert.equal(book.bills[0].bill.title, 'Chai run 2');
  assert.equal(book.bills[0].savedAt, 2000);

  // a different bill is a second entry, newest first
  const second = saveBill(book, { name: 'Thali', bill: bill('Thali', 500), now: 3000 });
  assert.equal(second.book.bills.length, 2);
  assert.equal(second.book.bills[0].name, 'Thali');
  assert.equal(second.book.bills[1].name, 'Chai run 2');
});

test('bills: the copy is a snapshot — later edits to the bill do not change what was saved', () => {
  const live = bill('Chai', 225);
  let book = saveBill(emptyBook(), { name: 'Chai', bill: live }).book;
  live.title = 'changed later';
  live.people.push({ id: 'c', name: 'Aman' });
  assert.equal(book.bills[0].bill.title, 'Chai');
  assert.equal(book.bills[0].bill.people.length, 2);
});

test('bills: rename, delete and find', () => {
  let book = saveBill(emptyBook(), { name: 'One', bill: bill('One', 100) }).book;
  const { id } = book.bills[0];
  book = saveBill(book, { name: 'Two', bill: bill('Two', 200) }).book;
  assert.equal(book.bills.length, 2);

  book = renameBill(book, id, '  One   renamed  ');
  assert.equal(findBill(book, id).name, 'One renamed', 'spaces are tidied');
  book = renameBill(book, id, '');
  assert.equal(findBill(book, id).name, 'Bill', 'an empty name falls back, so a row is never nameless');

  const left = deleteBill(book, id);
  assert.equal(left.bills.length, 1);
  assert.equal(findBill(left, id), null);
  assert.deepEqual(deleteBill(left, 'nope').bills, left.bills, 'deleting an unknown id changes nothing');
});

test('bills: names are kept short and on one line', () => {
  assert.equal(cleanBillName('  a\n\nb  '), 'a b');
  assert.equal(cleanBillName(null), 'Bill');
  assert.equal(cleanBillName('x'.repeat(80)).length, 40);
});

test('bills: opening a saved bill brings back everything, payments included', () => {
  const saved = bill('Dinner', 600, {
    paid: { b: '600' },
    payments: { 'a>b': [{ id: 'p1', amount: 50, date: '2026-12-01', owed: 300 }] },
  });
  const book = saveBill(emptyBook(), { name: 'Dinner', bill: saved }).book;
  const back = billFromSaved(book.bills[0]);
  assert.equal(back.title, 'Dinner');
  assert.equal(back.people.length, 2);
  assert.equal(back.payments['a>b'][0].amount, 50, 'a marked payment comes back with the bill');
  assert.equal(back.billId, book.bills[0].id, 'and the bill knows which saved copy it came from');
  assert.equal(back.v, STATE_V);
});

test('bills: a broken saved entry becomes a usable bill instead of breaking the page', () => {
  const back = billFromSaved({ id: 'e1', name: 'Broken', bill: { v: STATE_V, people: 'no', items: 5 } });
  assert.deepEqual(back.people, []);
  assert.deepEqual(back.items, []);
  assert.equal(back.billId, 'e1');
});

test('bills: the list line shows people, total and how many payments are marked', () => {
  const saved = bill('Dinner', 600, { payments: { 'a>b': [{ id: 'p1', amount: 50 }, { id: 'p2', amount: 25 }] } });
  const meta = billMeta(saved);
  assert.equal(meta.people, 2);
  assert.equal(meta.total, 600);
  assert.equal(meta.payments, 2);
  // without an entered total, the items add up
  const noTotal = billMeta({ items: [{ id: 'i1', name: 'A', price: 120 }, { id: 'i2', name: 'B', price: 80 }], people: [{ id: 'a' }] });
  assert.equal(noTotal.total, 200);
  assert.equal(noTotal.people, 1);
  assert.equal(savedWhen(0), '');
});

test('bills: an entry without an id gets one, and the book stays bounded', () => {
  const parsed = parseBook(JSON.stringify({ v: 1, bills: [{ name: 'No id', bill: bill('x', 1) }, { name: 'Also dud', bill: bill('y', 2) }] }));
  assert.equal(parsed.bills.length, 2);
  const ids = parsed.bills.map(b => b.id);
  assert.ok(ids.every(id => typeof id === 'string' && id.length > 0));
  assert.notEqual(ids[0], ids[1], 'two entries never share an id');

  let book = emptyBook();
  for (let i = 0; i < MAX_BILLS + 5; i++) book = saveBill(book, { name: `B${i}`, bill: bill(`B${i}`, i + 1), now: i }).book;
  assert.equal(book.bills.length, MAX_BILLS, 'the oldest copies are dropped, the book does not grow without end');
  assert.equal(book.bills[0].name, `B${MAX_BILLS + 4}`, 'and the newest is kept');
  // reading the stored value keeps it bounded too
  assert.equal(parseBook(JSON.stringify(book)).bills.length, MAX_BILLS);
});

test('bills: the key is its own, so the bill on screen is never overwritten', () => {
  assert.equal(BILLS_KEY, 'hisaabsplit_bills');
  assert.notEqual(BILLS_KEY, 'hisaabsplit');
});
