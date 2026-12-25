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
