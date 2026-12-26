import test from 'node:test';
import assert from 'node:assert';
import { parseBillText } from '../src/parser.js';

test('table bill with OCR errors', () => {
  const r = parseBillText(`HOTEL CITY LITE
Malad west Mumbai Maharashtra

++ RECEIPT --0+0-0--000

Name: RAINISH UPADHYAY Invoice No: 7723
Table: #98 Date: 12 Jul 2023

Item Price

Panner masala 180 o1 %180
Butter Naan X50 03 2150

Sub-Total: % 329.5
cGSsT: 2.5% &
8.25

sGsT: 2.5% &

Mode: Cash Total: % 346

**SAVE PAPER SAVE NATURE !!
YOU CAN NOW CALL US ON 1800 226344 (TOLL
FREE) FOR QUERIES/COMPLAINTS.

Time: 09:08`);
  assert.deepStrictEqual(r.items.map(i => [i.name, i.qty, i.price]), [['Panner Masala', 1, 180], ['Butter Naan', 3, 50]]);
  assert.deepStrictEqual(r.extras.map(e => e.amount), [8.25, 8.25, -0.5]);
  assert.strictEqual(r.billTotal, 346);
});

test('rupee sign read as a leading digit', () => {
  const r = parseBillText('2 x Chicken Biryani 7640.00\n1 x Dal Makhani 2260.00\n3 x Garlic Naan 7180.00\n2 x Gulab Jamun (2 pc) 7180.00\n2 x Mineral Water 280.00\nSUBTOTAL 71,340.00\nCGST (2.5%) 33.50\nSGST (2.5%) 733.50\nTOTAL 1,407.00');
  assert.deepStrictEqual(r.items.map(i => i.price * i.qty), [640, 260, 180, 180, 80]);
  assert.deepStrictEqual(r.extras.map(e => e.amount), [33.5, 33.5]);
});

// The ₹ next to a tax line is read as a stray X, %, & or a doubled letter — "CGST: 25% X",
// "SGST: 2.5% XX". Those crumbs are not words of the charge.
test('a charge label drops the stray letters the ₹ leaves behind', () => {
  const one = (line) => parseBillText(`Item Price\nX 10 1 10\nSub-Total: 10\n${line}\nMode: Cash Total: 18.25`).extras;
  assert.deepStrictEqual(one('CGST: 25% X 8.25').map(e => e.label), ['CGST']);
  assert.deepStrictEqual(one('SGST: 2.5% XX 8.25').map(e => e.label), ['SGST']);
  assert.deepStrictEqual(one('Service Charge 8.25').map(e => e.label), ['Service Charge'], 'a real word is untouched');
  assert.deepStrictEqual(one('Packing Charge & 8.25').map(e => e.label), ['Packing Charge']);
  assert.deepStrictEqual(one('Discount QQ 8.25').map(e => [e.label, e.amount]), [['Discount', -8.25]], 'and it stays a discount');
});
