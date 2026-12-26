// What comes back from a scanning service: the JSON shape, the numbers inside it, and the lines
// that have to be thrown away.
import { test } from 'node:test';
import assert from 'node:assert';

import {
  SCAN_LIMITS, SCAN_PROMPT, SCAN_NOTE, asAmount, asQty, cleanName, parseScanJSON,
  validateScan, scanSourceLabel,
} from '../src/scanparse.js';

const good = {
  items: [
    { name: '2 Paneer Tikka', qty: 2, lineTotal: 240 },
    { name: 'Butter Naan', qty: 4, lineTotal: 240 },
  ],
  charges: [{ label: 'GST 5%', amount: 39 }],
  billTotal: 819,
};

test('scan: a clean answer becomes lines with a unit price per piece', () => {
  const r = validateScan(good);
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].qty, 2);
  assert.equal(r.items[0].lineTotal, 240);
  assert.equal(r.items[0].unitPrice, 120, 'the line total is split over the pieces');
  assert.equal(r.items[1].unitPrice, 60);
  assert.deepEqual(r.charges, [{ label: 'GST 5%', amount: 39 }]);
  assert.equal(r.sum, 519);
  assert.equal(r.billTotal, 819);
  assert.equal(r.difference, 300);
  assert.equal(r.mismatch, true, 'the lines do not add up to the printed total');
});

test('scan: ₹ signs, thousands separators, /- and string numbers are all read', () => {
  const r = validateScan({
    items: [{ name: 'Thali', qty: '2', lineTotal: '₹1,240/-' }, { name: 'Chai', qty: 1, lineTotal: '20.5' }],
    charges: [], billTotal: '1,260.50',
  });
  assert.equal(r.ok, true);
  assert.equal(r.items[0].lineTotal, 1240);
  assert.equal(r.items[0].qty, 2);
  assert.equal(r.items[1].lineTotal, 20.5);
  assert.equal(r.billTotal, 1260.5);
  assert.equal(r.sum, 1260.5);
  assert.equal(r.mismatch, false, '₹1,260.50 is exactly the total');
  assert.equal(asAmount('abc'), null);
  assert.equal(asAmount(''), null);
  assert.equal(asAmount('12.345'), 12.35, 'rounded to the paisa');
});

test('scan: a quantity of 0, a negative count or junk becomes 1, and is capped', () => {
  assert.equal(asQty(0), 1);
  assert.equal(asQty(-3), 1);
  assert.equal(asQty('two'), 1);
  assert.equal(asQty(2.7), 2);
  assert.equal(asQty(5000), SCAN_LIMITS.maxQty);
  const r = validateScan({ items: [{ name: 'Chai', qty: 0, lineTotal: 40 }] });
  assert.equal(r.items[0].qty, 1, 'a bill with no quantity is one of the thing');
  assert.equal(r.items[0].unitPrice, 40);
});

test('scan: lines without a name are dropped, and a line with no amount is kept for fixing', () => {
  const r = validateScan({
    items: [{ name: '', qty: 1, lineTotal: 100 }, { qty: 1, lineTotal: 50 }, { name: 'Maggi' }, null],
  });
  assert.equal(r.ok, true);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].name, 'Maggi');
  assert.equal(r.items[0].lineTotal, null, 'no amount read — the review asks for it');
  assert.match(r.problems.join(' '), /3 lines could not be used/);
  assert.equal(r.dropped, 3);
});

test('scan: a discount always takes money off, however the model signed it', () => {
  const r = validateScan({
    items: [{ name: 'Thali', lineTotal: 300 }],
    charges: [{ label: 'Discount', amount: 50 }, { label: 'Service charge', amount: -40 }, { label: '', amount: 10 }, { label: 'Round off', amount: 0 }],
    billTotal: 210,
  });
  assert.deepEqual(r.charges, [{ label: 'Discount', amount: -50 }, { label: 'Service charge', amount: 40 }]);
  assert.equal(r.sum, 290, '300 − 50 + 40');
  assert.equal(r.difference, -80);
  assert.equal(r.mismatch, true);
});

test('scan: nothing readable is a refusal, not an empty bill', () => {
  for (const raw of [{ items: [] }, { items: [], charges: [], billTotal: null }, { lines: [] }]) {
    const r = validateScan(raw);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'empty');
  }
  const notJson = validateScan('I could not read this photo, sorry.');
  assert.equal(notJson.ok, false);
  assert.equal(notJson.reason, 'shape');
  assert.equal(validateScan(null).ok, false);
  assert.equal(validateScan(42).ok, false);
});

test('scan: JSON wrapped in fences or in a sentence is still found', () => {
  const wrapped = 'Sure! Here is the bill:\n```json\n{"items":[{"name":"Naan","qty":2,"lineTotal":80}],"charges":[],"billTotal":80}\n```\nHope that helps.';
  const r = validateScan(wrapped);
  assert.equal(r.ok, true);
  assert.equal(r.items[0].name, 'Naan');
  const sentence = 'The bill is {"items":[{"name":"Chai","lineTotal":20}],"billTotal":20} as printed.';
  assert.equal(validateScan(sentence).ok, true);
  assert.equal(parseScanJSON('no json here'), null);
});

test('scan: a missing printed total is normal and never called a mismatch', () => {
  const r = validateScan({ items: [{ name: 'Chai', lineTotal: 20 }] });
  assert.equal(r.ok, true);
  assert.equal(r.billTotal, null);
  assert.equal(r.difference, null);
  assert.equal(r.mismatch, false, 'with no printed total there is nothing to disagree with');
  const junkTotal = validateScan({ items: [{ name: 'Chai', lineTotal: 20 }], billTotal: 'eight hundred' });
  assert.equal(junkTotal.billTotal, null);
  assert.match(junkTotal.problems.join(' '), /printed total was not a number/);
});

test('scan: the total is compared to the paisa, and a difference under ₹1 is not a mismatch', () => {
  const exact = validateScan({ items: [{ name: 'A', lineTotal: 100 }], charges: [{ label: 'GST', amount: 5 }], billTotal: 105 });
  assert.equal(exact.mismatch, false);
  assert.equal(exact.difference, 0);
  const rounded = validateScan({ items: [{ name: 'A', lineTotal: 100 }], billTotal: 100.5 });
  assert.equal(rounded.mismatch, false, 'half a rupee is rounding, not a missing line');
  const off = validateScan({ items: [{ name: 'A', lineTotal: 100 }], billTotal: 101 });
  assert.equal(off.mismatch, true);
});

test('scan: a very long answer is cut down, never unbounded', () => {
  const many = Array.from({ length: SCAN_LIMITS.maxItems + 12 }, (_, i) => ({ name: `Item ${i}`, lineTotal: 10 }));
  const r = validateScan({ items: many });
  assert.equal(r.items.length, SCAN_LIMITS.maxItems);
  assert.equal(r.dropped, 12);
  const longName = validateScan({ items: [{ name: 'x'.repeat(200), lineTotal: 5 }] });
  assert.equal(longName.items[0].name.length, SCAN_LIMITS.maxNameLength);
  assert.equal(cleanName('  a\n\nb  '), 'a b');
});

test('scan: alternative field names a model may use are understood', () => {
  const r = validateScan({
    lines: [{ item: 'Fish Thali', quantity: 2, amount: 700 }],
    extras: [{ name: 'Service Charge', value: 150 }],
    total: 850,
  });
  assert.equal(r.ok, true);
  assert.equal(r.items[0].name, 'Fish Thali');
  assert.equal(r.items[0].qty, 2);
  assert.equal(r.items[0].lineTotal, 700);
  assert.deepEqual(r.charges, [{ label: 'Service Charge', amount: 150 }]);
  assert.equal(r.billTotal, 850);
  assert.equal(r.mismatch, false);
});

test('scan: the prompt asks for one JSON object and forbids inventing numbers', () => {
  assert.match(SCAN_PROMPT, /Return JSON only/);
  assert.match(SCAN_PROMPT, /lineTotal/);
  assert.match(SCAN_PROMPT, /negative amount/);
  assert.match(SCAN_PROMPT, /never invent/);
  // the same rules the on-device reader follows, so both readings of one bill agree
  assert.match(SCAN_PROMPT, /between its header row/);
  assert.match(SCAN_PROMPT, /Sub Total/);
  assert.match(SCAN_PROMPT, /a % is not an amount/);
  assert.match(SCAN_PROMPT, /Mode: Cash Total/);
  assert.match(SCAN_NOTE, /sends the photo to a scanning service/);
  assert.match(scanSourceLabel('ai'), /AI scanning/);
  assert.match(scanSourceLabel('device'), /on your device/);
});

// The AI path had the same bug the saved-data repair had: a round-off printed negative lost its
// sign on the way in, which then added ₹0.50 to a bill that rounded down.
test('scan answer: a negative round-off keeps its sign, a discount still always takes money off', () => {
  const one = (label, amount, total = 200) => validateScan(JSON.stringify({
    items: [{ name: 'Thali', qty: 1, lineTotal: 200 }],
    charges: [{ label, amount }],
    billTotal: total,
  }));
  assert.equal(one('Round Off', -0.5).charges[0].amount, -0.5);
  assert.equal(one('Round Off', 0.5).charges[0].amount, 0.5, 'a positive round-off stays positive');
  assert.equal(one('Discount', 50).charges[0].amount, -50, 'a discount is always negative');
  assert.equal(one('CGST 9%', 18, 218).charges[0].amount, 18, 'a tax is always positive');
});

// A pharmacy bill prints "MRP inclusive of GST" and then lists the GST underneath. The printed
// line amounts already add up to the printed total; adding those tax lines again would overshoot
// by exactly the tax. The bill's own arithmetic says which it is.
test('scan answer: tax already inside the printed prices is not added a second time', () => {
  const inclusive = validateScan(JSON.stringify({
    items: [{ name: 'Paracetamol', qty: 2, lineTotal: 63 }, { name: 'Tablets B', qty: 1, lineTotal: 126 }, { name: 'Thermometer', qty: 1, lineTotal: 210 }],
    charges: [{ label: 'CGST 6%', amount: 9.5 }, { label: 'SGST 6%', amount: 9.5 }],
    billTotal: 399,
  }));
  assert.equal(inclusive.ok, true);
  assert.deepEqual(inclusive.charges, [], 'the tax is inside the prices, so it is not added');
  assert.equal(inclusive.included.length, 2, 'but it is still reported');
  assert.equal(inclusive.sum, 399);
  assert.equal(inclusive.mismatch, false);

  const additive = validateScan(JSON.stringify({
    items: [{ name: 'Masala Dosa', qty: 2, lineTotal: 538 }],
    charges: [{ label: 'CGST 9%', amount: 48.42 }],
    billTotal: 586.42,
  }));
  assert.equal(additive.charges.length, 1, 'tax on top of the prices still counts');
  assert.equal(additive.mismatch, false);
});
