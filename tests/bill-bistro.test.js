// The second photographed bill, as the phone's own reader handed it over.
//
// The paper: Blueleaf Bistro, 101 Riverfront Lane, table 13, six lines —
//   Masala Dosa 2 × 269, Veg Biryani 3 × 249, Paneer Butter Masala 1 × 295,
//   Veg Biryani 2 × 395, Hakka Noodles 2 × 439, Butter Naan 1 × 399,
//   Sub Total ₹3,647.00, CGST ₹328.23, SGST ₹328.23, Total ₹4,303.46.
//
// The reading is in tests/fixtures/bistro-ocr.txt, untouched: it is the dump of the browser's
// Tesseract on the real photo (WhatsApp Image 2026-12-25 at 14.48.23.jpeg), blank lines and all.
// Three things in it are worth naming, because each one broke a different part of the reader:
//   * the ₹ of every amount came through as an extra leading digit — ₹538.00 became 3538.00,
//     ₹3,647.00 became 23,647.00 — so no single line can be trusted on its own;
//   * the multiplier was read as « and as + ("2 « Veq Biryani", "2 + Hakka Noodles");
//   * the tax labels came through as "(651 (9%)" for CGST and "LOST (9%)" for SGST.
// There is no Item/Price/Qty/Total header on this bill, which is why the address, the customer and
// the payment mode used to land in the item list.
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseBillText } from '../src/parser.js';
import { bootApp } from './helpers/dom.js';

const BISTRO_OCR = readFileSync(fileURLToPath(new URL('./fixtures/bistro-ocr.txt', import.meta.url)), 'utf8');

const read = (text = BISTRO_OCR) => parseBillText(text);
const lines = (r) => r.items.map(i => [i.name, i.qty, i.price, Math.round(i.qty * i.price * 100) / 100]);

// ---- the bill on the paper ----

test('bistro: the photographed bill reads as the six lines on the paper', () => {
  const r = read();
  assert.deepEqual(lines(r), [
    ['Masala Dosa', 2, 269, 538],
    ['Veg Biryani', 3, 249, 747],
    ['Paneer Butter Masala', 1, 295, 295],
    ['Veg Biryani', 2, 395, 790],
    ['Hakka Noodles', 2, 439, 878],
    ['Butter Naan', 1, 399, 399],
  ]);
  assert.equal(r.items.reduce((a, i) => a + i.qty * i.price, 0), 3647, 'the lines add up to the printed Sub Total');
  assert.equal(r.printedSubtotal, 3647);
  assert.equal(r.billTotal, 4303.46);
  assert.deepEqual(r.extras.map(e => [e.label, e.amount]), [['CGST', 328.23], ['SGST', 328.23]]);
  assert.equal(Math.round((3647 + 328.23 + 328.23) * 100) / 100, 4303.46, 'items + charges is the printed Total');
});

test('bistro: no address, customer, payment, receipt or thank-you line becomes an item', () => {
  const names = read().items.map(i => i.name.toLowerCase());
  for (const never of ['riverfront', 'chennai', 'tamil nadu', 'aarav', 'cash', 'mode', 'receipt', 'bistro', 'thank', 'subtotal', 'lost', 'veq']) {
    assert.equal(names.some(n => n.includes(never)), false, `"${never}" is not an item`);
  }
  assert.equal(read().items.length, 6);
});

test('bistro: every line carries a real amount — nothing is left at "? ₹"', () => {
  for (const it of read().items) {
    assert.equal(typeof it.price, 'number', `${it.name} has a price`);
    assert.ok(it.price > 0 && it.price < 10000, `${it.name} is ₹${it.price}`);
  }
});

// ---- the four things that broke it ----

test('bistro: the ₹ read as a digit is undone from the printed Sub Total and Total', () => {
  const r = read();
  assert.equal(r.repaired, true, 'the reading had to be rescaled, and says so');
  // as read: 3538, 1747, 1295, 2790, 2878, 1399 — each one digit too long
  const asRead = [3538, 1747, 1295, 2790, 2878, 1399];
  assert.equal(asRead.reduce((a, b) => a + b, 0), 13647, 'the digits the camera saw');
  // ...and one digit off every line is exactly the printed Sub Total
  assert.equal(asRead.map(withoutFirstDigit).reduce((a, b) => a + b, 0), 3647);
});

// "3538" with its first digit taken off is 538 — the same operation the parser performs
const withoutFirstDigit = (v) => Number(String(v).slice(1));

test('bistro: the repair only happens when the bill reconciles — a bill that already adds up is left alone', () => {
  const clean = `SHREE PANEER PALACE
Item            Price   Qty   Total
Panner Masala   180     1     180
Butter Naan     50      3     150
Sub Total       329.50
CGST 2.5%       8.25
SGST 2.5%       8.25
Round Off       -0.50
Mode: Cash Total 346`;
  const r = read(clean);
  assert.notEqual(r.repaired, true, 'nothing was rewritten');
  assert.deepEqual(lines(r), [['Panner Masala', 1, 180, 180], ['Butter Naan', 3, 50, 150]]);
  assert.equal(r.billTotal, 346);
});

test('bistro: a misread amount that the totals cannot prove is never silently rewritten', () => {
  // the ₹ read as a 2 in the price column, and nothing on the bill to check it against
  const r = read(`Cafe Nine
Item Price Qty Total
Panner Masala 2180 1 180
Butter Naan 50 3 150
Mode: Cash Total 330`);
  assert.notEqual(r.repaired, true);
  assert.equal(r.items[0].price, 180, 'the line total is kept whole and the line is flagged instead');
});

test('bistro: «, » , + and * are the multiplier, not part of the dish', () => {
  for (const sep of ['x', '×', '«', '»', '+', '*']) {
    const r = read(`Dosa Corner\n2 ${sep} Masala Dosa 538.00\n1 ${sep} Filter Coffee 40.00\nSUBTOTAL : 578.00\nTOTAL: 578.00`);
    assert.deepEqual(lines(r), [['Masala Dosa', 2, 269, 538], ['Filter Coffee', 1, 40, 40]], `separator ${sep}`);
  }
});

test('bistro: a name wrapped onto the next line belongs to the line above it', () => {
  const r = read();
  assert.equal(r.items[2].name, 'Paneer Butter Masala', 'the "Masala" below joined the line above');
  assert.equal(r.items.some(i => i.name === 'Masala'), false, 'and did not become a dish of its own');
});

test('bistro: two spellings of one dish are read as one name, and both rows stay', () => {
  const r = read();
  const biryani = r.items.filter(i => /biryani/i.test(i.name));
  assert.equal(biryani.length, 2, 'two orders of biryani, as printed');
  assert.deepEqual(biryani.map(i => i.name), ['Veg Biryani', 'Veg Biryani'], '"Veq" is "Veg"');
  assert.deepEqual(biryani.map(i => [i.qty, i.price]), [[3, 249], [2, 395]], 'the rows were not merged');
});

test('bistro: mangled tax labels are still taxes — two lines at one rate are CGST and SGST', () => {
  const r = read();
  assert.deepEqual(r.extras.map(e => e.label), ['CGST', 'SGST']);
  assert.deepEqual(r.extras.map(e => e.amount), [328.23, 328.23]);
});

test('bistro: a single unreadable tax line is named by its rate, never by the OCR crumbs', () => {
  const r = read(`Cafe Nine
Item Price Qty Total
Panner Masala 180 1 180
Sub Total 180
LOST (9%); 16.20
Mode: Cash Total 196.20`);
  assert.deepEqual(r.extras.map(e => [e.label, e.amount]), [['GST 9%', 16.2]], 'not "Lost 16.20"');
});

test('bistro: the percentage on a tax line is never read as the amount', () => {
  const r = read();
  assert.equal(r.extras.every(e => e.amount !== 9 && e.amount !== 18), true);
});

// ---- the same reading, through the screen ----

test('screen: the Blueleaf bill lands as six lines, two taxes and a total that agrees', async () => {
  const app = await bootApp(new Map());
  app.window.__hsPhoto.setDeviceReader(async () => BISTRO_OCR);
  await app.window.__hsPhoto.read(new Blob([new Uint8Array(4000)], { type: 'image/jpeg' }), null, null);

  assert.deepEqual(app.saved().items.map(i => [i.name, i.qty, i.price]), [
    ['Masala Dosa', 2, 269],
    ['Veg Biryani', 3, 249],
    ['Paneer Butter Masala', 1, 295],
    ['Veg Biryani', 2, 395],
    ['Hakka Noodles', 2, 439],
    ['Butter Naan', 1, 399],
  ]);
  assert.deepEqual(app.saved().extras.map(e => [e.label, e.amount]), [['CGST', 328.23], ['SGST', 328.23]]);
  assert.equal(app.saved().billTotal, 4303.46);

  const box = app.$('#ocrReview');
  assert.equal(box.hidden, false);
  assert.match(app.text(box.querySelector('.ocr-msg')), /matches the bill total of ₹4,303\.46/);
  assert.equal(app.$$('#ocrReview .ocr-line').length, 6, 'the address, the customer and the payment mode are not items');
  assert.equal(app.$$('#ocrReview .ocr-charge').length, 2);
  assert.equal(app.$$('#ocrReview .ocr-line.flagged').length, 0, 'nothing here is a guess any more');
  // and the person is told the amounts were rescaled
  assert.match(app.text(box.querySelector('.ocr-note')), /₹ sign came through as a digit/);
  assert.deepEqual(app.errors, []);
});

test('screen: a bill that added up already shows no rescaling note', async () => {
  const app = await bootApp(new Map());
  app.window.__hsPhoto.setDeviceReader(async () => `Dosa Corner
Item Price Qty Total
Masala Dosa 269 2 538
Filter Coffee 40 1 40
Sub Total 578
CGST 9% 52.02
SGST 9% 52.02
Mode: Cash Total 682.04`);
  await app.window.__hsPhoto.read(new Blob([new Uint8Array(4000)], { type: 'image/jpeg' }), null, null);

  assert.equal(app.saved().billTotal, 682.04);
  assert.match(app.text(app.$('#ocrReview .ocr-msg')), /matches the bill total of ₹682\.04/);
  assert.equal(app.$('#ocrReview .ocr-note'), null, 'nothing was rewritten, so nothing is claimed');
  assert.deepEqual(app.errors, []);
});

// ---- the shape that bit us while this fix was being written ----

test('bistro: a stray line under the last item is not the second half of its name', () => {
  // the HOTEL CITY LITE photo: the reader drops an address line right after "Butter Naan"
  const r = read(`HOTEL CITY LITE
Malad west Mumbai Maharashtra
Item Price
Panner masala 180 o1 %180
Butter Naan X50 03 2150
Himes Gaon
Sub-Total: % 329.5
cGSsT: 2.5% &
8.25
Mode: Cash Total: % 346`);
  assert.deepEqual(lines(r), [['Panner Masala', 1, 180, 180], ['Butter Naan', 3, 50, 150]]);
  assert.equal(r.billTotal, 346);
});

test('bistro: a name wrapped under the last item still joins it, and the table closes after', () => {
  const r = read(`Dosa Corner
2 x Masala Dosa 538.00
1 x Filter Coffee 40.00
SUBTOTAL : 578.00
TOTAL: 578.00`);
  assert.deepEqual(r.items.map(i => [i.name, i.qty * i.price]), [['Masala Dosa', 538], ['Filter Coffee', 40]]);
  assert.equal(r.billTotal, 578);
});
