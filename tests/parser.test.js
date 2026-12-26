import { test } from 'node:test';
import assert from 'node:assert';
import { hindiWordsToDigits, parseBillLine, parseBillText, parseSpokenItems, parsePeopleCommand, parseSplitCommand } from '../src/parser.js';

test('hindi number words', () => {
  assert.equal(hindiWordsToDigits('do sau chalis'), '240');
  assert.equal(hindiWordsToDigits('dhai sau'), '250');
  assert.equal(hindiWordsToDigits('do chai bees bees'), '2 chai 20 20');
  assert.equal(hindiWordsToDigits('ek sau bees'), '120');
});

test('commas are stripped before parsing', () => {
  assert.equal(hindiWordsToDigits('1,240'), '1240');            // thousands joined
  assert.equal(hindiWordsToDigits('paneer tikka 240, 3 butter'), 'paneer tikka 240 3 butter');
});

// The printed number on a bill line is the LINE TOTAL; price stored is UNIT price.
test('bill lines', () => {
  assert.deepEqual(parseBillLine('2 Paneer Tikka 240'), { name: 'Paneer Tikka', qty: 2, price: 120, conf: 'ok' });
  assert.deepEqual(parseBillLine('Butter Naan x4 240'), { name: 'Butter Naan', qty: 4, price: 60, conf: 'ok' });
  assert.deepEqual(parseBillLine('DAL MAKHANI 180.00'), { name: 'Dal Makhani', qty: 1, price: 180, conf: 'ok' });
  assert.deepEqual(parseBillLine('2 chai 20 40'), { name: 'Chai', qty: 2, price: 20, conf: 'ok' });
  assert.deepEqual(parseBillLine('Chai x2'), { name: 'Chai', qty: 2, price: null, conf: 'low' });
  assert.deepEqual(parseBillLine('2 Chai'), { name: 'Chai', qty: 2, price: null, conf: 'low' });
});

test('full bill with total, gst, noise', () => {
  const r = parseBillText(`HOTEL ANNAPURNA\nTable 4\n2 Paneer Tikka 240\n4 Butter Naan 240\nGST 5% 39\nTotal 819\nThank you`);
  assert.equal(r.items.length, 2);                 // shop name is not an item
  assert.equal(r.billTotal, 819);
  assert.equal(r.extras.length, 1);
  assert.equal(r.extras[0].amount, 39);
});

test('dates, sub totals and times are not items', () => {
  const r = parseBillText('Table 4  Date 21/12/26\nTime 20:11\n1 Thali 100\nSub Total 100\nTotal 100');
  assert.equal(r.items.length, 1);
  assert.deepEqual([r.items[0].name, r.items[0].price], ['Thali', 100]);
  assert.equal(r.billTotal, 100);
});

test('discount is subtracted, not added', () => {
  const r = parseBillText('1 Thali 500\nGST 5% 25\nDiscount 75\nTotal 450');
  const extraSum = r.extras.reduce((s, e) => s + e.amount, 0);
  assert.equal(extraSum, -50);                     // +25 −75
  const neg = parseBillText('1 Thali 500\nDiscount -50\nTotal 450');
  assert.equal(neg.extras[0].amount, -50);
});

test('hinglish kul total', () => {
  const r = parseBillText('gupta chai stall\n6 chai 60\nkul 225');
  assert.equal(r.billTotal, 225);
});

// A spoken price is the line total ("2 naan 80" = two naan for ₹80).
test('spoken items', () => {
  const items = parseSpokenItems('2 paneer tikka 240 3 butter naan 180');
  assert.equal(items.length, 2);
  assert.deepEqual([items[0].name, items[0].qty, items[0].price], ['Paneer Tikka', 2, 120]);
  assert.deepEqual([items[1].name, items[1].qty, items[1].price], ['Butter Naan', 3, 60]);
  const h = parseSpokenItems('do chai bees bees, bun maska chalis');
  assert.equal(h.length, 2);
  // "bees bees" repeats the unit price: 2 chai at ₹20 each
  assert.deepEqual([h[0].name, h[0].qty, h[0].price], ['Chai', 2, 20]);
  assert.deepEqual([h[1].name, h[1].qty, h[1].price], ['Bun Maska', 1, 40]);
});

test('spoken "2 naan 80" is ₹80 for the line, not ₹160', () => {
  const items = parseSpokenItems('2 naan 80');
  assert.deepEqual(items, [{ name: 'Naan', qty: 2, price: 40, conf: 'ok' }]);
});

test('spoken commas do not glue into names', () => {
  const items = parseSpokenItems('2 paneer tikka 240, 3 butter naan 180');
  assert.equal(items.length, 2);
  assert.equal(items[0].name, 'Paneer Tikka');     // not "Paneer Tikka 240,"
  assert.equal(items[1].name, 'Butter Naan');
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
  // the command must say the item's name in full ("paneer tikka Rahul aur Priya");
  // a single word of the item name is not a match any more — see tests/regressions.test.js
  const a = parseSplitCommand('paneer tikka Rahul aur Priya', people, items);
  assert.equal(a.type, 'assign');
  assert.deepEqual(a.itemIds, ['i1']);
  assert.deepEqual(a.personIds, ['a', 'b']);
  assert.equal(parseSplitCommand('paneer Rahul aur Priya', people, items).type, 'unknown');
});

// A real phone photo of THE LOCAL DINERS bill (10-year-old print, small JPEG) that the on-device
// reader could not make out. Every row it produced was letterhead: the address, the shop's phone
// and its TIN, priced at ₹41,44,0067 and ₹2,80,81,176.93 — a ₹28-crore "bill".
const letterheadOnly = `THE LOCAL CINERS
$2075, 4th Cross, 2no Bioch,
HRBR Layout .Kaiyan Napar.
BANGALORE-56C 43
. PM: 080 41440067
- VIN: 28081176093
kh CASH/BILL

TNO Date Tne

HGS es -~ Se = ==

~ 015 06/06/2015 2, zd

Price Qty To: .. R:

33. 0
170. a0`;

test('a photo the reader could not make out yields no items, not the letterhead', () => {
  const r = parseBillText(letterheadOnly);
  assert.deepEqual(r.items, [], 'the address, phone and TIN are not things being bought');
  assert.equal(r.billTotal, null);
  assert.ok(r.ignored.length > 0, 'what was dropped is still listed');
});

test('a phone number or a tax number is never a price', () => {
  const r = parseBillText('CUCUMBER MINT 170\nPH: 080 41440067\nTIN 28081176093');
  assert.deepEqual(r.items.map(i => [i.name, i.price]), [['Cucumber Mint', 170]]);
});

test('an address line is dropped, a shop above the priced lines already was', () => {
  const r = parseBillText('Hrbr Layout .Kaiyan Napar 250\nVeg Biryani 249');
  assert.deepEqual(r.items.map(i => i.name), ['Veg Biryani']);
});
