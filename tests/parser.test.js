import { test } from 'node:test';
import assert from 'node:assert';
import { hindiWordsToDigits, parseBillLine, parseBillText, parseSpokenItems, parsePeopleCommand, parseSplitCommand } from '../src/parser.js';

test('hindi number words', () => {
  assert.equal(hindiWordsToDigits('do sau chalis'), '240');
  assert.equal(hindiWordsToDigits('dhai sau'), '250');
  assert.equal(hindiWordsToDigits('do chai bees bees'), '2 chai 20 20');
  assert.equal(hindiWordsToDigits('ek sau bees'), '120');
});

test('bill lines', () => {
  assert.deepEqual(parseBillLine('2 Paneer Tikka 240'), { name: 'Paneer Tikka', qty: 2, price: 240, conf: 'ok' });
  assert.deepEqual(parseBillLine('Butter Naan x4 240'), { name: 'Butter Naan', qty: 4, price: 240, conf: 'ok' });
  assert.deepEqual(parseBillLine('DAL MAKHANI 180.00'), { name: 'Dal Makhani', qty: 1, price: 180, conf: 'ok' });
  assert.deepEqual(parseBillLine('2 chai 20 40'), { name: 'Chai', qty: 2, price: 40, conf: 'ok' });
});

test('full bill with total, gst, noise', () => {
  const r = parseBillText(`HOTEL ANNAPURNA\nTable 4\n2 Paneer Tikka 240\n4 Butter Naan 240\nGST 5% 39\nTotal 819\nThank you`);
  assert.equal(r.items.length, 2);
  assert.equal(r.billTotal, 819);
  assert.equal(r.extras.length, 1);
  assert.equal(r.extras[0].amount, 39);
});

test('hinglish kul total', () => {
  const r = parseBillText('gupta chai stall\n6 chai 60\nkul 225');
  assert.equal(r.billTotal, 225);
});

test('spoken items', () => {
  const items = parseSpokenItems('2 paneer tikka 240 3 butter naan 180');
  assert.equal(items.length, 2);
  assert.deepEqual([items[0].name, items[0].qty, items[0].price], ['Paneer Tikka', 2, 240]);
  assert.deepEqual([items[1].name, items[1].qty, items[1].price], ['Butter Naan', 3, 180]);
  const h = parseSpokenItems('do chai bees bees, bun maska chalis');
  assert.equal(h.length, 2);
  assert.deepEqual([h[0].name, h[0].qty, h[0].price], ['Chai', 2, 40]);
  assert.deepEqual([h[1].name, h[1].qty, h[1].price], ['Bun Maska', 1, 40]);
});

test('people command', () => {
  assert.deepEqual(parsePeopleCommand('Rahul, Priya aur Aman ko add karo'), ['Rahul', 'Priya', 'Aman']);
});

test('split commands', () => {
  const people = [{ id: 'a', name: 'Rahul' }, { id: 'b', name: 'Priya' }];
  const items = [{ id: 'i1', name: 'Paneer Tikka' }, { id: 'i2', name: 'Naan' }];
  assert.equal(parseSplitCommand('sab barabar', people, items).type, 'equal');
  const f = parseSplitCommand('Rahul 400 baaki barabar', people, items);
  assert.equal(f.type, 'fixed');
  assert.equal(f.amount, 400);
  assert.deepEqual(f.personIds, ['a']);
  const a = parseSplitCommand('paneer Rahul aur Priya', people, items);
  assert.equal(a.type, 'assign');
  assert.deepEqual(a.itemIds, ['i1']);
  assert.deepEqual(a.personIds, ['a', 'b']);
});
