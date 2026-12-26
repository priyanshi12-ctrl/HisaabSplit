// The printed bill that broke the reader, and the layouts around it.
//
// The bill: "Item / Price / Qty / Total" header, Panner Masala 1 → 180, Butter Naan 3 → 150,
// Sub Total 329.50, CGST 8.25, SGST 8.25, Round Off −0.50, printed as "Mode: Cash Total 346".
//
// BILL_RAW is that bill as OCR hands it over — every line of the page, in page order, including the
// shop name, the invoice and table lines, the phone number and the footer.
//
// The real reading of the real photo is in tests/bill-ocr.test.js ("HOTEL CITY LITE", "Item Price",
// "Panner masala 180 o1 %180", "Butter Naan X50 03 2150", an SGST whose amount the reader lost).
// It is uglier than anything written by hand would be, and it is the one that matters: it is why
// the % and the stray 2 and the missing amount are handled at all.
import { test } from 'node:test';
import assert from 'node:assert';
import { parseBillText, parseBillLine, isItemHeaderLine, headerColumns, numbersOnLine } from '../src/parser.js';
import { englishIsEnough } from '../src/ocr.js';
import { bootApp } from './helpers/dom.js';

const BILL_RAW = `SHREE PANEER PALACE
Name : Rahul
Invoice No : 1245
Table No 4   Date 21/12/26
Phone 98765 43210
GSTIN 10ABCDE1234F1Z5
Item            Price   Qty   Total
Panner Masala   180     1     180
Butter Naan     50      3     150
Sub Total       329.50
CGST 2.5%       8.25
SGST 2.5%       8.25
Round Off       -0.50
Mode: Cash Total 346
Thank You, Visit Again`;

// The same bill, as Tesseract actually handed it over: a real dump from the browser build, with
// its blank lines, its double spaces and its "F17Z5" for the GSTIN. This is the text the parser is
// fed on the device path, so the layout above and this dump are both tested.
const BILL_OCR = `SHREE PANEER PALACE

Name : Rahul

Invoice No : 1245

Table No 4 Date 21/12/26
Phone 98765 43210

GSTIN 10ABCDE1234F17Z5

Item Price Qty Total
Panner Masala 180 1 180
Butter Naan 50 3 150

Sub Total 329.50
CGST 2.5% 8.25
SGST 2.5% 8.25
Round Off -0.50
Mode: Cash Total 346

Thank You, Visit Again`;

const lineOf = (it) => (it.price == null ? null : Math.round(it.price * it.qty * 100) / 100);

test('the bill: only the two items, both priced, between the header and Sub Total', () => {
  const r = parseBillText(BILL_RAW);
  // and the same from the real OCR dump, line for line
  for (const text of [BILL_RAW, BILL_OCR]) {
    const d = parseBillText(text);
    assert.deepEqual(d.items.map(i => [i.name, i.qty, i.price]), [['Panner Masala', 1, 180], ['Butter Naan', 3, 50]], 'OCR dump');
    assert.equal(d.billTotal, 346);
    assert.deepEqual(d.extras.map(e => e.amount), [8.25, 8.25, -0.5]);
  }

  assert.equal(r.items.length, 2, 'the shop name, the invoice, the table, the phone and the footer are not items');
  assert.deepEqual(r.items.map(i => [i.name, i.qty, i.price, lineOf(i)]), [
    ['Panner Masala', 1, 180, 180],
    ['Butter Naan', 3, 50, 150],          // the quantity is the middle column, the price the first
  ]);
  assert.deepEqual(r.items.map(i => i.conf), ['ok', 'ok'], 'nothing here is a guess');
});

test('the bill: CGST, SGST, the round off and the total printed behind "Mode: Cash"', () => {
  const r = parseBillText(BILL_RAW);
  assert.deepEqual(r.extras.map(e => [e.label, e.amount]), [
    ['CGST', 8.25],
    ['SGST', 8.25],
    ['Round Off', -0.5],
  ]);
  assert.equal(r.billTotal, 346, '"Mode: Cash Total 346" is the bill total, not an item and not ₹40');
  // 330 + 8.25 + 8.25 − 0.50 is the printed 346, to the paisa
  const sum = r.items.reduce((s, i) => s + i.price * i.qty, 0) + r.extras.reduce((s, e) => s + e.amount, 0);
  assert.equal(Math.round(sum * 100) / 100, 346);
});

test('the bill: the printed Sub Total is kept, and it is not an item, not a charge, not the total', () => {
  const r = parseBillText(BILL_RAW);
  assert.equal(r.printedSubtotal, 329.5);
  assert.ok(!r.items.some(i => /sub/i.test(i.name)));
  assert.ok(!r.extras.some(e => /sub/i.test(e.label)));
  assert.equal(r.billTotal, 346, 'the Sub Total never becomes the total');
  // the paper's own inconsistency: the items add to 330, the Sub Total says 329.50
  const itemsSum = r.items.reduce((s, i) => s + i.price * i.qty, 0);
  assert.equal(itemsSum, 330);
  assert.equal(Math.round((itemsSum - r.printedSubtotal) * 100) / 100, 0.5, 'half a rupee, and it is the round off that settles it');
});

test('a rate is never money, wherever the amount is printed', () => {
  const cases = [
    ['CGST 2.5%       8.25', 8.25],
    ['CGST            8.25 2.5%', 8.25],
    ['CGST 2.5% 8.25', 8.25],
    ['SGST @2.5%  8.25', 8.25],
  ];
  for (const [line, amount] of cases) {
    const r = parseBillText(`Item Qty Total\n1 Thali 330\n${line}\nMode: Cash Total 346`);
    assert.deepEqual(r.extras.map(e => e.amount), [amount], line);
    assert.equal(r.items.length, 1, `${line}: the rate is not an item`);
  }
  // the amount wrapped onto the line below the rate
  const wrapped = parseBillText(`Item Qty Total\n1 Thali 330\nCGST 2.5%\n8.25\nSGST 2.5%\n8.25\nMode: Cash Total 346`);
  assert.deepEqual(wrapped.extras.map(e => [e.label, e.amount]), [['CGST', 8.25], ['SGST', 8.25]]);
  assert.equal(wrapped.items.length, 1, 'the wrapped amount is not an item either');
  assert.equal(wrapped.billTotal, 346);
  // and a line that is only a rate — a "%" the reader found on its own — is not an item
  const bare = parseBillText(`Item Qty Total\n1 Thali 330\nCGST\n2.5%\n8.25\nMode: Cash Total 346`);
  assert.deepEqual(bare.extras.map(e => [e.label, e.amount]), [['CGST', 8.25]]);
  assert.equal(bare.items.length, 1);
});

test('a header line is a header, and it fixes the column order', () => {
  assert.equal(isItemHeaderLine('Item            Price   Qty   Total'), true);
  assert.equal(isItemHeaderLine('ITEM QTY RATE AMOUNT'), true);
  assert.equal(isItemHeaderLine('S.No  Description  Qty  Rate  Amount'), true);
  assert.equal(isItemHeaderLine('Panner Masala   180     1     180'), false, 'an item row is not a header');
  assert.equal(isItemHeaderLine('Total'), false);
  assert.deepEqual(headerColumns('Item Price Qty Total'), ['name', 'price', 'qty', 'total']);
  assert.deepEqual(headerColumns('Item Qty Rate Amount'), ['name', 'qty', 'price', 'total']);

  // price before quantity vs quantity before price: the same numbers, the same answer
  const priceFirst = parseBillLine('Butter Naan     50      3     150', headerColumns('Item Price Qty Total'));
  const qtyFirst = parseBillLine('Butter Naan    3     50     150', headerColumns('Item Qty Rate Amount'));
  for (const it of [priceFirst, qtyFirst]) {
    assert.deepEqual([it.name, it.qty, it.price], ['Butter Naan', 3, 50]);
  }
  // a serial number in the first column is not a price
  const serial = parseBillLine('1 Panner Masala 180 1 180', headerColumns('S.No Item Price Qty Total'));
  assert.deepEqual([serial.name, serial.qty, serial.price], ['Panner Masala', 1, 180]);
});

test('nothing outside the item table becomes an item, on a bill that has no header row either', () => {
  const r = parseBillText(`SHREE PANEER PALACE
Name : Rahul
Invoice No : 1245
Table No 4   Date 21/12/26
Phone 98765 43210
GSTIN 10ABCDE1234F1Z5
Item            Price   Qty   Total
Panner Masala   180     1     180
Butter Naan     50      3     150
Sub Total       329.50
Cashier : Suresh
Thank You, Visit Again`);
  assert.deepEqual(r.items.map(i => i.name), ['Panner Masala', 'Butter Naan']);
  assert.ok(r.ignored.some(l => /SHREE PANEER PALACE/.test(l)));
  assert.ok(r.ignored.some(l => /Cashier/.test(l)));
  assert.ok(r.ignored.some(l => /Thank You/.test(l)));
});

test('"Mode: Cash Total" and its cousins are the total, wherever the word sits', () => {
  const lines = ['Mode: Cash Total 346', 'Mode:Cash Total:346.00', 'Mode Cash Total  346', 'Grand Total 346', 'Total Amount 346'];
  for (const l of lines) {
    const r = parseBillText(`Item Qty Rate Amount\nPanner Masala 1 180 180\nButter Naan 3 50 150\n${l}`);
    assert.equal(r.billTotal, 346, l);
    assert.equal(r.items.length, 2, `${l}: the total line is not an item`);
  }
  // "Cash 346" with no "total" word is not the bill total — it is not claimed to be one
  const cash = parseBillText('1 Thali 330\nMode: Cash 346');
  assert.equal(cash.billTotal, null);
});

test('the ₹ read as a 2: the printed total wins and the line is flagged, never guessed', () => {
  // "₹180" came out as "2180" in the price column. The columns no longer multiply up to the line
  // total, so the line total is kept, the quantity is kept, and the line is marked.
  const r = parseBillText(`Item Price Qty Total\nPanner Masala 2180 1 180\nButter Naan 50 3 150\nTotal 346`);
  assert.deepEqual(r.items.map(i => [i.name, i.qty, i.price]), [['Panner Masala', 1, 180], ['Butter Naan', 3, 50]]);
  assert.equal(r.items[0].conf, 'low', 'the line is marked for a look');
  assert.match(r.items[0].flag, /qty/);
  assert.equal(lineOf(r.items[0]), 180, 'the line total is the bill\'s number, not the misread price');
  assert.equal(r.items[1].conf, 'ok', 'the line that adds up is not flagged');

  // the price column does not multiply up to the line total: 3 × 250 is not 150
  const bad = parseBillText(`Item Price Qty Total\nButter Naan 250 3 150\nTotal 150`);
  assert.deepEqual([bad.items[0].qty, bad.items[0].price], [3, 50], 'the printed line total is what the bill says');
  assert.equal(bad.items[0].conf, 'low');
  assert.match(bad.items[0].flag, /qty/);

  // a row that does add up is not flagged, in either column order
  const good = parseBillText(`Item Price Qty Total\nButter Naan 50 3 150\nTotal 150`);
  assert.equal(good.items[0].conf, 'ok');
  assert.equal(good.items[0].flag, undefined);
  const swapped = parseBillText(`Item Price Qty Total\nButter Naan 3 50 150\nTotal 150`);
  assert.deepEqual([swapped.items[0].qty, swapped.items[0].price], [3, 50], 'the numbers add up, so the row is read');

  // a stray digit that cannot be explained leaves the line total alone and marks the line
  const stray = parseBillText(`Item Price Qty Total\nPanner Masala 1 2 180\nTotal 180`);
  assert.equal(lineOf(stray.items[0]), 180);
  assert.equal(stray.items[0].conf, 'low');
});

test('other layouts still read: no header, quantity first, "x3", one price only', () => {
  const noHeader = parseBillText('gupta chai stall\n6 chai 60\nkul 66');
  assert.deepEqual(noHeader.items.map(i => [i.name, i.qty, i.price]), [['Chai', 6, 10]]);
  assert.equal(noHeader.billTotal, 66);

  const x3 = parseBillText('Butter Naan x3 150\nTotal 150');
  assert.deepEqual([x3.items[0].qty, x3.items[0].price], [3, 50]);

  const qtyFirst = parseBillText('Item Qty Rate Amount\nPanner Masala 1 180 180\nButter Naan 3 50 150\nMode: Cash Total 346');
  assert.deepEqual(qtyFirst.items.map(i => [i.name, i.qty, i.price]), [['Panner Masala', 1, 180], ['Butter Naan', 3, 50]]);

  const onePrice = parseBillText('2 Paneer Tikka 240\n4 Butter Naan 240\nTotal 480');
  assert.deepEqual(onePrice.items.map(i => [i.name, i.qty, i.price]), [['Paneer Tikka', 2, 120], ['Butter Naan', 4, 60]]);
});

test('numbersOnLine: rates are skipped, signs are read from the line', () => {
  assert.deepEqual(numbersOnLine('CGST 2.5% 8.25'), [8.25]);
  assert.deepEqual(numbersOnLine('SGST 8.25 2.5%'), [8.25]);
  assert.deepEqual(numbersOnLine('Round Off -0.50'), [0.5]);
  assert.deepEqual(numbersOnLine('Sub Total 1,329.50'), [1329.5]);
  assert.deepEqual(numbersOnLine('Mode: Cash Total 346'), [346]);
});

test('englishIsEnough: an English bill is read once, a Hinglish one gets both passes', () => {
  assert.equal(englishIsEnough(BILL_RAW), true, 'a clean printed English bill needs no second pass');
  assert.equal(englishIsEnough('1 थाली 100\n2 चाय 40\nकुल 140'), false, 'Devanagari: the Hindi pass is worth it');
  assert.equal(englishIsEnough(''), false);
  assert.equal(englishIsEnough('SLX 8'), false, 'a reading that is not a bill yet gets the second pass');
});

// ---- the same bill, through the screen ----

test('screen: the bill read on the device lands as 2 lines, 3 charges and a total that agrees', async () => {
  const app = await bootApp(new Map());
  app.window.__hsPhoto.setDeviceReader(async () => BILL_RAW);
  await app.window.__hsPhoto.read(new Blob([new Uint8Array(4000)], { type: 'image/jpeg' }), null, null);

  assert.equal(app.saved().items.length, 2);
  assert.deepEqual(app.saved().items.map(i => [i.name, i.qty, i.price]), [['Panner Masala', 1, 180], ['Butter Naan', 3, 50]]);
  assert.deepEqual(app.saved().extras.map(e => [e.label, e.amount]), [['CGST', 8.25], ['SGST', 8.25], ['Round Off', -0.5]]);
  assert.equal(app.saved().billTotal, 346);
  const msg = app.text(app.$('#ocrReview .ocr-msg'));
  assert.match(msg, /₹346/, msg);
  assert.match(msg, /matches the bill total/, 'nothing unaccounted for: 330 + 16.50 − 0.50 is 346');
  assert.equal(app.$$('#ocrReview .ocr-line').length, 2);
  assert.match(app.text(app.$('#ocrReview .ocr-source')), /on your device/);
  assert.deepEqual(app.errors, []);
});

test('screen: a line the reader could not make add up is marked, and editing it clears the mark', async () => {
  const app = await bootApp(new Map());
  // the price column came out as 2180 — the ₹ of ₹180 read as a 2
  app.window.__hsPhoto.setDeviceReader(async () => 'Item Price Qty Total\nPanner Masala 2180 1 180\nButter Naan 50 3 150\nMode: Cash Total 330');
  await app.window.__hsPhoto.read(new Blob([new Uint8Array(4000)], { type: 'image/jpeg' }), null, null);

  const marked = app.$$('#ocrReview .ocr-line.flagged');
  assert.equal(marked.length, 1, 'only the line that does not add up is marked');
  assert.match(app.text(marked[0].querySelector('.ol-why')), /price × qty ≠ line total/);
  assert.equal(app.$$('#ocrReview .ocr-line').length, 2);
  assert.equal(app.saved().items[0].price, 180, 'the line total is kept whole');

  // the reviewer answers it: a quantity of 1 is confirmed, and the mark goes
  const qty = marked[0].querySelector('.ol-qty');
  qty.value = '1';
  app.fire(qty, 'change');
  assert.equal(app.$$('#ocrReview .ocr-line.flagged').length, 0);
  assert.equal(app.saved().items[0].flag, undefined);
  assert.equal(app.saved().items[0].conf, 'ok');
  assert.deepEqual(app.errors, []);
});

// ---- the real reading of the real photo, through the screen ----
// The same text as tests/bill-ocr.test.js, which checks the parse alone.
const REAL_BILL_OCR = `HOTEL CITY LITE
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

Time: 09:08`;

test('screen: the real photo reading lands as the bill on the paper', async () => {
  const app = await bootApp(new Map());
  app.window.__hsPhoto.setDeviceReader(async () => REAL_BILL_OCR);
  await app.window.__hsPhoto.read(new Blob([new Uint8Array(4000)], { type: 'image/jpeg' }), null, null);

  assert.deepEqual(app.saved().items.map(i => [i.name, i.qty, i.price, i.qty * i.price]), [
    ['Panner Masala', 1, 180, 180],
    ['Butter Naan', 3, 50, 150],
  ]);
  // SGST was dropped by the reader; it is copied from CGST because the rates match
  assert.deepEqual(app.saved().extras.map(e => [e.label, e.amount]), [['CGST', 8.25], ['SGST', 8.25], ['Round Off', -0.5]]);
  assert.equal(app.saved().billTotal, 346);
  const box = app.$('#ocrReview');
  assert.equal(box.hidden, false);
  assert.match(app.text(box.querySelector('.ocr-msg')), /matches the bill total of ₹346/);
  assert.equal(app.$$('#ocrReview .ocr-line').length, 2, 'the shop name, the toll-free line and the time are not items');
  assert.equal(app.$$('#ocrReview .ocr-charge').length, 3);
  assert.equal(app.$$('#ocrReview .ocr-line.flagged').length, 0, 'nothing here is a guess any more');
  assert.deepEqual(app.errors, []);
});

// A dhaba bill prints "Total Qty: 9" above the real total. The on-device reader mangled the
// "Total Invoice Value" line beyond recognition, so the only line still matching a total was the
// quantity count — and the app took ₹9 as the bill total for a ₹1,981 bill. A quantity line is
// never a money total; if nothing else names the total, it is better to have none.
test('a "Total Qty" line is never read as the bill total', () => {
  const bill = [
    'CHICKEN DRUMS OF HEAVEN 1 339.00',
    'PIND SPL TAWA 549.00',
    'BUTTER ROTI 6 252.00',
    'Total Qty: 9',
    'SubTotal: 1715.00',
    'GST @5% 94.34',
    'Round Off: 0.00',
    'Total Invoice Value: 1981',
    'PAY:1981',
  ].join('\n');
  const r = parseBillText(bill);
  assert.equal(r.billTotal, 1981, 'the printed total, not the quantity count');
  assert.ok(!r.items.some(it => /qty/i.test(it.name)), 'no item is made out of the quantity line');

  const noRealTotal = parseBillText('CHAIRS 2 400\nTotal Qty: 9');
  assert.equal(noRealTotal.billTotal, null, 'with no other total printed, there is no total');
});

// "PAY:1981" is how a small shop prints what it wants, without the word total anywhere.
test('a "PAY:" line is taken as the bill total', () => {
  const r = parseBillText('CHAIRS 2 400\nPAY:880');
  assert.equal(r.billTotal, 880);
});
