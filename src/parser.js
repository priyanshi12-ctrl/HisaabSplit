// HisaabSplit — Hinglish bill & command parser. Deterministic, no API.
//
// Price model: on Indian bills the number printed on a line ("2 Paneer Tikka 240")
// is the LINE TOTAL. Items always store the UNIT price — line total / qty — so
// itemTotal() = unit price × qty reproduces the printed line exactly.
//
// Amounts: "1,000" is read as 1000 everywhere (commas are thousands marks, never a
// decimal point). Prices, quantities and amounts are never negative — a line or a
// spoken price with a minus sign is rejected (price unknown, or the line is ignored).
// The one exception is a discount, which is stored as a negative charge.

import { parseNonNegative } from './amount.js';

const HINDI_NUMS = {
  ek: 1, do: 2, teen: 3, tin: 3, char: 4, chaar: 4, paanch: 5, panch: 5,
  chhe: 6, cheh: 6, chhah: 6, saat: 7, aath: 8, nau: 9, das: 10,
  gyarah: 11, barah: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16,
  satrah: 17, atharah: 18, unnees: 19, bees: 20, bis: 20, pachchis: 25, pachis: 25,
  tees: 30, chalis: 40, chaalis: 40, pachaas: 50, pachas: 50, pachpan: 55,
  saath: 60, sath: 60, sattar: 70, assi: 80, nabbe: 90,
  sau: 100, hazaar: 1000, hazar: 1000,
};

// Replace spoken hindi number-words with digits. "do sau chalis" -> "2 sau 40" -> 240
export function hindiWordsToDigits(text) {
  // strip punctuation first: "1,240" -> "1240" (thousands), "240, 3" -> "240 3"
  let s = ' ' + String(text).replace(/(\d),(?=\d)/g, '$1').replace(/[,;]+/g, ' ').toLowerCase() + ' ';
  s = s.replace(/dedh\s+sau/g, ' 150 ').replace(/dhai\s+sau|dhaai\s+sau/g, ' 250 ').replace(/sadhe\s+sau/g, ' 150 ');
  s = s.replace(/sadhe\s+([a-z]+)/g, (m, w) => (HINDI_NUMS[w] != null ? String(HINDI_NUMS[w] + 0.5) : m));
  // [num] sau [num]
  const toks = s.trim().split(/\s+/);
  const out = [];
  let i = 0;
  const val = (t) => {
    if (/^\d+(\.\d+)?$/.test(t)) return parseFloat(t);
    const k = t.replace(/[^a-z]/g, '');
    return HINDI_NUMS[k] != null ? HINDI_NUMS[k] : null;
  };
  while (i < toks.length) {
    const t = toks[i], v = val(t);
    const nxt = toks[i + 1] != null ? toks[i + 1].replace(/[^a-z]/g, '') : null;
    if (v != null && nxt === 'sau') {
      let total = v * 100;
      if (toks[i + 2] != null && val(toks[i + 2]) != null && val(toks[i + 2]) < 100) { total += val(toks[i + 2]); i += 3; }
      else i += 2;
      out.push(String(total));
    } else if (nxt === 'sau' && (v == null)) {
      // "sau" alone handled below
      out.push(t); i++;
    } else if (t.replace(/[^a-z]/g, '') === 'sau') {
      // "sau bees" -> 120
      let total = 100;
      if (toks[i + 1] != null && val(toks[i + 1]) != null && val(toks[i + 1]) < 100) { total += val(toks[i + 1]); i += 2; }
      else i += 1;
      out.push(String(total));
    } else if (v != null && nxt === 'hazaar') {
      out.push(String(v * 1000)); i += 2;
    } else if (t.replace(/[^a-z]/g, '') === 'hazaar' || t.replace(/[^a-z]/g, '') === 'hazar') {
      out.push('1000'); i++;
    } else if (v != null && /[a-z]/.test(t)) {
      out.push(String(v)); i++;
    } else { out.push(t); i++; }
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

const CLEAN_RE = /[|•·_]+/g;

function titleCase(s) {
  return s.split(' ').filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

const NOISE_RE = /^(welcome|thank\s*you|thanks?|visit again|bill\s*(no|number|#)?|invoice|date|time|table|token|cash\s*memo|receipt|phone|mobile|gstin|fssai|address|ph\.?|tel)[\s:.\-\d]*$/i;
// lines that carry an actual date or time — "Table 4  Date 21/12/26" — are never items
const DATE_RE = /\b\d{1,4}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/;
const TIME_RE = /\b\d{1,2}:\d{2}\b/;
const SUBTOTAL_RE = /\bsub[\s-]*tot(al)?\b/i;
const TOTAL_RE = /^(grand\s*total|total\s*amount|total|kul|amount\s*payable|net\s*total|bill\s*amount|balance\s*due)\b/i;
const EXTRA_RE = /\b(gst|cgst|sgst|vat|tax|service\s*charge|service|packaging|packing|delivery|tip|discount|round\s*off|roundoff)\b/i;
// the word "total" anywhere on a line: "Mode: Cash Total 346" is the bill total, not an item
const TOTAL_WORD_RE = /\btotal\b/i;
// "PAY: 1981", "Pay 1981" — the amount the shop actually wants
const PAY_RE = /^\s*pay\b\s*[:\-]?\s*₹?\s*\d/i;
// a rate printed with a percent sign — "CGST 2.5%" is a rate, never an amount
const PCT_RE = /\d(?:[\d,]*\.?\d*)?\s*%/;
// footer / header text a bill prints: never an item
// a line that starts with a quantity and a multiplier: "2 x Masala Dosa ₹538.00", "1 + Butter Naan"
const QTY_X_RE = /^\s*\d{1,2}\s*[x×«»+*]\s+\S/i;
const FOOTER_RE = /^(thank\s*you|thanks|visit\s*again|please\s*visit|cashier|steward|waiter|server|captain|mode\s*[:\-]?\s*(cash|card|upi|online)|payment\s*mode|customer\s*(copy|name)|duplicate\s*copy|\*+)\b/i;
const CONTACT_RE = /\b(?:ph|phone|mob|mobile|tel|contact|gstin|fssai|invoice|inv|bill\s*no|table|token)\b/i;

// a printed or spoken money amount: never negative
function toMoney(s) {
  return parseNonNegative(s);
}

// "-20", "−20", "- 20" — an amount written with a minus sign
const NEG_AMOUNT_RE = /[-−]\s*\d/;

const round2 = (n) => Math.round(n * 100) / 100;
const tidy = (n) => round2(n * 1000) / 1000;   // drops float noise from total / qty, keeps clean 3-decimal unit prices

/**
 * numbersOnLine(norm) — every amount on a line, in order, with a rate written as a percentage
 * left out. "CGST 2.5% 8.25" has one amount (8.25) and one rate; "SGST 8.25 2.5%" the same.
 * This is what stops a rate from ever being charged as money.
 */
export function numbersOnLine(norm) {
  const re = /([-\u2212]\s*)?\d[\d,]*(?:\.\d+)?\s*%?/g;
  const out = [];
  let m;
  while ((m = re.exec(String(norm))) !== null) {
    if (/%/.test(m[0])) continue;                       // a rate, not an amount
    // the sign is read from the line, not from the number: "-50" is the amount 50 written negative
    const v = toMoney(m[0].replace(/%/g, '').replace(/^\s*[-\u2212]\s*/, ''));
    if (v != null) out.push(v);
  }
  return out;
}

/**
 * isItemHeaderLine(norm) — the table header a printed bill puts above its items:
 * "Item Price Qty Total", "ITEM QTY RATE AMOUNT", "S.No Description Rate Qty Amount".
 * When a bill has one, only the lines between it and Sub Total / Total are items.
 */
export function isItemHeaderLine(norm) {
  const words = String(norm).toLowerCase().replace(/[^a-z%\s]/g, ' ').split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 9) return false;
  const nameCol = words.some(w => ['item', 'items', 'description', 'particulars', 'product', 'menu', 'name'].includes(w));
  const cols = ['price', 'rate', 'qty', 'quantity', 'amount', 'total'].filter(c => words.some(w => w === c || w === c + 's'));
  // OCR often drops the right-hand headings, leaving just "Item Price"
  return nameCol && (cols.length >= 2 || (words.length === 2 && /^items?$/.test(words[0]) && cols.length === 1));
}

/**
 * headerColumns(norm) — the column order of a printed table header, so a row can be read column by
 * column instead of by guessing which number is the quantity: "Item Price Qty Total" and
 * "Item Qty Rate Amount" print the same three numbers in a different order.
 */
export function headerColumns(norm) {
  const words = String(norm).toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  const cols = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (['item', 'items', 'description', 'particulars', 'product', 'menu', 'of', 'the'].includes(w)) cols.push('name');
    else if (['price', 'rate'].includes(w)) cols.push('price');
    else if (['qty', 'quantity', 'qnty', 'nos'].includes(w)) cols.push('qty');
    else if (['total', 'amount', 'amt', 'value'].includes(w)) cols.push('total');
    else if (['s', 'sno', 'sr', 'sl', 'slno', 'sno.', 'srno'].includes(w) && !(w === 's' && words[i + 1] === 'no')) cols.push('sno');
  }
  return cols;
}

const isAmountOnlyLine = (norm) => /^[\s\d.,:;=_\-\u2212\u20b9()]*$/.test(norm) && /\d/.test(norm);

// Parse one line like "2 Paneer Tikka 240", "Paneer Tikka x2 240", "PANEER TIKKA 120.00"
// The printed number is the line total; the returned price is the UNIT price (total / qty).
export function parseBillLine(raw, cols) {
  let line = raw.replace(CLEAN_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!line) return null;
  // a number written with a minus sign is not a valid price ("Thali -5", "-5 Thali"):
  // keep the item name, leave the price blank. (hindiWordsToDigits must not see the
  // minus sign, or it would split "-5" into "-" and "5".) A round-off line is
  // handled as a charge in parseBillText, not here.
  if ((NEG_AMOUNT_RE.test(line) || /^\s*-\s*\d/.test(line)) && !EXTRA_RE.test(line)) {
    const cleanName = line.replace(/[-−]\s*\d[\d,]*(\.\d+)?/g, ' ').replace(/\s+/g, ' ').trim();
    const nameOnly = titleCase(hindiWordsToDigits(cleanName).replace(/\d[\d,]*(\.\d+)?/g, ' ').replace(/[x×@]/gi, ' ').replace(/\s+/g, ' ').trim());
    if (!nameOnly) return null;
    const leadQty = cleanName.match(/^(\d{1,2})\s*[x×]?\s+(?=[a-zA-Z\u0900-\u097F])/i) || cleanName.match(/[x×]\s*(\d{1,2})\b/i);
    return { name: nameOnly, qty: leadQty ? parseInt(leadQty[1], 10) : 1, price: null, conf: 'low' };
  }
  line = hindiWordsToDigits(line);
  const nums = (line.match(/\d[\d,]*(\.\d+)?/g) || []).map(toMoney).filter(n => n != null);
  if (!nums.length) return { name: titleCase(dropOcrTail(line)) || titleCase(line), qty: 1, price: null, conf: 'low' };

  let qty = 1, unit = null, total = null, mismatch = false, byColumn = false;

  // a printed header gives the column order: read the row position by position
  const kinds = Array.isArray(cols) ? cols.filter(k => k !== 'name') : [];
  if (kinds.length) {
    let row = nums.slice();
    // a serial number in front of the first column is not a price
    if (row.length === kinds.length + 1 && row[0] <= 99) row = row.slice(1);
    if (row.length === kinds.length) {
      byColumn = true;
      qty = 1;
      kinds.forEach((k, idx) => {
        if (k === 'price') unit = row[idx];
        else if (k === 'qty') qty = Math.max(1, Math.round(row[idx]));
        else if (k === 'total') total = row[idx];
      });
      if (total == null && unit != null) total = round2(unit * qty);
      // the printed price and the printed line total must agree with the quantity.
      // When they do not, one of them was misread (typically the ₹, read as a 2): the line total
      // is the number the bill is built on, so it is kept and the line is marked for a look.
      if (unit != null && total != null && Math.abs(unit * qty - total) >= 1) {
        // the columns do not add up. Either the row was printed in another order, or one number
        // was misread. First ask whether the row's own numbers can make the printed line total
        // (3, 50, 150 → 3 × 50 = 150): a real answer, not a guess. If none can, the line total
        // stands, the quantity stays as printed, and the line is flagged for a look.
        const others = row.filter((_, idx) => kinds[idx] !== 'total');
        let fixed = null;
        for (const a of others) for (const b of others) {
          if (a === b || fixed) continue;
          if (Number.isInteger(a) && a >= 1 && a <= 30 && Math.abs(b * a - total) < 1) fixed = { qty: a, unit: b };
        }
        if (fixed) { qty = fixed.qty; unit = fixed.unit; } else { mismatch = true; unit = null; }
      }
      // a quantity of 50 is a price: two columns the other way round, and the row still adds up
      if (total != null && unit != null && (!Number.isInteger(qty) || qty > 30)
        && Number.isInteger(unit) && unit >= 1 && unit <= 30 && Math.abs(unit * qty - total) < 1) {
        const swap = qty; qty = unit; unit = swap;
      }
      if (unit == null && total != null) unit = null;
    }
  }
  // the multiplier is printed as x — OCR reads it as ×, «, », + or *
  const qtyLead = line.match(/^(\d{1,2})\s*[x×«»+*]?\s+(?=[a-zA-Z\u0900-\u097F])/i);
  const xMul = line.match(/[x×«»+*]\s*(\d{1,2})\b/i);

  if (byColumn) {
    // decided above, column by column
  } else if (nums.length >= 3 && nums[0] <= 30 && Math.abs(nums[0] * nums[1] - nums[2]) < 1.5) {
    // "2 chai 20 40" — explicit qty × unit (= line total)
    qty = nums[0]; unit = nums[1];
  } else if (nums.length >= 3 && nums.slice(0, -1).some((a, i, arr) => arr.some((b, j) => j > i && Math.abs(a * b - nums[nums.length - 1]) < 1))) {
    // no header, but the numbers multiply up: "Butter Naan 50 3 150" is 3 × ₹50 —
    // the quantity is the small whole number of the pair, the other one the price
    const lineTotal = nums[nums.length - 1];
    let found = null;
    nums.slice(0, -1).forEach((a, i, arr) => arr.slice(i + 1).forEach(b => {
      if (found || Math.abs(a * b - lineTotal) >= 1) return;
      const aQty = Number.isInteger(a) && a >= 1 && a <= 30;
      const bQty = Number.isInteger(b) && b >= 1 && b <= 30;
      if (aQty && !bQty) found = { qty: a, unit: b };
      else if (bQty && !aQty) found = { qty: b, unit: a };
      else if (aQty && bQty) found = { qty: a, unit: b };
    }));
    if (found) { qty = found.qty; unit = found.unit; total = lineTotal; }
    else { total = lineTotal; }
  } else if (xMul) {
    // "Butter Naan x4 240" — the x-number is the qty, the other number is the line total
    qty = parseInt(xMul[1], 10);
    const rest = nums.slice();
    const xi = rest.indexOf(qty);
    if (xi >= 0) rest.splice(xi, 1);
    if (rest.length) total = rest[rest.length - 1];
  } else if (qtyLead) {
    // "2 Paneer Tikka 240" — leading number is the qty, trailing number is the line total
    qty = parseInt(qtyLead[1], 10);
    if (nums.length >= 2) {
      total = nums[nums.length - 1];
      // a number printed between the quantity and the line total is a unit price: it must
      // multiply up to that total. "3 250 150" is 3 × 250 = 750, not 150 — the ₹ was misread
      // as a digit, or the columns did not line up. Keep the total and mark the line, never guess.
      const middles = nums.slice(1, -1);
      if (middles.length && !middles.some(m => Math.abs(m * qty - total) < 1)) mismatch = true;
    }
    // "2 Chai" with no price -> qty known, price unknown
  } else {
    total = nums[nums.length - 1];
  }
  const price = unit != null ? tidy(unit) : (total != null ? tidy(total / qty) : null);

  const namePart = dropOcrTail(line
    .replace(/\d[\d,]*(\.\d+)?/g, ' ')
    .replace(/[x×@«»+*]/gi, ' ')
    .replace(/\b(rs\.?|inr|rupees|rupaye|\/-)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim());
  if (!namePart) return null;
  const out = { name: titleCase(namePart), qty, price, conf: price == null || mismatch ? 'low' : 'ok' };
  if (mismatch) out.flag = 'price × qty ≠ line total';
  return out;
}

// OCR leaves crumbs after a name: "Panner masala 180 o1L x180" reads the name as "Panner Masala
// O L", "Butter Naan %50" as "Butter Naan %". A line of single letters and stray symbols at the
// end of a name is that crumb, never a word of the dish, so it is dropped — the middle of a name
// is never touched.
function dropOcrTail(name) {
  let s = String(name).trim();
  // repeat: a crumb can be several tokens long ("o1L", "O L", "%")
  for (let i = 0; i < 6; i++) {
    const next = s
      .replace(/[^\p{L}\p{M}\s]+$/u, '')                       // trailing symbols: % & ₹ . , :
      .replace(/\s+[a-zA-Z](?![a-zA-Z])$/u, '')                  // a single trailing letter
      .replace(/\s+[a-zA-Z][^\p{L}\p{M}]+$/u, '')               // a letter followed by crumbs
      .trim();
    if (next === s) break;
    s = next;
  }
  return s;
}

// A "name price qty total" row as OCR reads it: ₹ turns into %, X, & or a leading 2,
// and 0 into o. Accepted only when price x qty proves the total.
function tableRow(norm) {
  const m = norm.match(/^(.*?[a-zA-Z\u0900-\u097F].*?)\s+[\u20b9%X&]?\s*(\d+(?:\.\d+)?)\s+([0-9oO]{1,2})\s+[\u20b9%X&]?\s*(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const price = Number(m[2]), qty = Number(m[3].replace(/o/gi, '0')), total = m[4];
  const want = round2(price * qty);
  if (!qty || qty > 30 || !(Number(total) === want || (/^[27]/.test(total) && Number(total.slice(1)) === want))) return null;
  return { name: titleCase(m[1].trim()), qty, price, conf: 'ok' };
}

// OCR reads \u20b9 as a leading 2 or 7 (\u20b9180 -> 7180). Strip it only when the bill's own
// Sub Total (or the twin GST line) proves the result.
function fixRupeeAsDigit(items, extras, subtotal) {
  const strip = (n) => (/^[27]\d/.test(String(n)) ? Number(String(n).slice(1)) : null);
  const c = extras.find(e => /cgst/i.test(e.label)), s = extras.find(e => /sgst/i.test(e.label));
  if (c && s) {
    if (strip(s.amount) === c.amount) s.amount = c.amount;
    else if (strip(c.amount) === s.amount) c.amount = s.amount;
  }
  if (subtotal == null || !items.length || items.length > 16 || items.some(i => i.price == null)) return;
  const totals = items.map(i => round2(i.price * i.qty));
  for (const want of [subtotal, strip(subtotal)]) {
    if (want == null) continue;
    const found = [];
    for (let mask = 0; mask < (1 << items.length); mask++) {
      const next = totals.map((t, k) => ((mask >> k) & 1 ? strip(t) : t));
      if (next.every(v => v != null) && Math.abs(next.reduce((a, b) => a + b, 0) - want) < 0.05) found.push(next);
    }
    if (found.length !== 1) continue;   // none, or ambiguous: leave it for the person
    found[0].forEach((t, k) => {
      if (t === totals[k]) return;
      items[k].price = tidy(t / items[k].qty); items[k].conf = 'ok'; delete items[k].flag;
    });
    return;
  }
}

// Full bill text -> { items, billTotal, extras, ignored, printedSubtotal }
//
// A printed bill is a table with a life of its own around it: shop name, GSTIN, invoice number,
// table and date, a header row, the items, Sub Total, the taxes, a round-off, then the total —
// often printed as "Mode: Cash Total 346" — and a thank-you line. Only the lines between the
// item header row and Sub Total / Total are items. Everything else is read for its meaning
// (a total, a charge) or ignored, never guessed into a line the user has to delete.
export function parseBillText(text) {
  const items = [], ignored = [], extras = [];
  let billTotal = null, printedSubtotal = null;
  const rawLines = String(text).split(/\n+/);
  const lines = [];
  for (const rl of rawLines) {
    // split "a 10, b 20" only when every comma-piece has a number
    const parts = rl.split(/[,;]/);
    if (parts.length > 1 && parts.every(p => /\d/.test(p) && /[a-zA-Z\u0900-\u097F]/.test(p))) {
      lines.push(...parts);
    } else lines.push(rl);
  }
  const norms = lines.map(l => l.replace(CLEAN_RE, ' ').replace(/(\d),\s+(?=\d{3}\.\d\d)/g, '$1').replace(/\b([cs])gs{1,2}t\b/gi, (m, a) => a.toUpperCase() + 'GST').trim());

  // the table: the header row, and the line that closes it
  const headIdx = norms.findIndex(n => isItemHeaderLine(n));
  let sectionEnd = Infinity;
  if (headIdx >= 0) {
    for (let i = headIdx + 1; i < norms.length; i++) {
      const n = norms[i];
      if (SUBTOTAL_RE.test(n) || TOTAL_WORD_RE.test(n) || TOTAL_RE.test(n)) { sectionEnd = i; break; }
    }
  }
  // A bill with no header row often prints its items as "2 x Masala Dosa ₹538.00" all the way
  // down. When two or more lines look like that, they are the table: the address, the customer,
  // the payment mode and the thank-you lines cannot become items.
  const looksQtyX = (n) => QTY_X_RE.test(n) && /\d[\d.,]*\s*$/.test(n);
  const xZone = headIdx < 0 && norms.filter(looksQtyX).length >= 2;
  const itemZone = (i) => (headIdx >= 0 ? i > headIdx && i < sectionEnd : xZone ? looksQtyX(norms[i]) : true);
  const cols = headIdx >= 0 ? headerColumns(norms[headIdx]) : null;

  // a charge whose amount wrapped onto the line below it — "CGST 2.5%" / "8.25"
  let pending = null;
  const rated = [];   // GST lines with their rate, to recover an amount OCR lost

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const norm = norms[i];
    if (i === headIdx) { ignored.push(line); continue; }
    if (NOISE_RE.test(norm) || DATE_RE.test(norm) || TIME_RE.test(norm)) { ignored.push(line); continue; }
    // a line that is nothing but a rate — the "%" half of a charge printed on its own line
    if (PCT_RE.test(norm) && !/[a-zA-Z\u0900-\u097F]/.test(norm.replace(/%/g, ''))
      && !/\d/.test(norm.replace(/\d+(?:\.\d+)?\s*%/g, ''))) { ignored.push(line); continue; }
    if (pending && !/[a-zA-Z\u0900-\u097F]{2,}/.test(norm)) {
      const only = numbersOnLine(norm);
      if (!only.length) { ignored.push(line); continue; }
    }

    // the amount of the charge above, on its own line
    if (pending && isAmountOnlyLine(norm)) {
      const ns = numbersOnLine(norm);
      if (ns.length) { extras.push({ label: pending.label, amount: chargeAmount(pending.label, ns[ns.length - 1], NEG_AMOUNT_RE.test(norm)) }); pending = null; ignored.push(line); continue; }
    }

    const nums = numbersOnLine(norm);
    const hasMinus = NEG_AMOUNT_RE.test(norm) && !/^\s*-\s*\d/.test(norm);

    if (SUBTOTAL_RE.test(norm)) {
      // "Sub Total" is neither an item nor the final total, but it is what the table adds up to
      if (nums.length && !hasMinus) printedSubtotal = nums[nums.length - 1];
      ignored.push(line); continue;
    }

    // "Total Qty: 9" counts what was sold, it is not what the bill costs. Reading it as the
    // total made a ₹1,981 bill look like a ₹9 one when the real total line was too mangled by the
    // on-device reader to be recognised.
    if (/\b(qty|qnty|quantity|quantities|items?|pax|covers)\b/i.test(norm) && !PAY_RE.test(norm)) {
      ignored.push(line); continue;
    }

    if (PAY_RE.test(norm) && nums.length && !hasMinus) {
      // "PAY:1981" — a shop printing the amount to be paid names it more plainly than "total"
      billTotal = nums[nums.length - 1]; pending = null; continue;
    }

    if ((TOTAL_WORD_RE.test(norm) || TOTAL_RE.test(norm)) && nums.length) {
      // "Total 346", "Grand Total: 346.00", "Mode: Cash Total 346"
      if (hasMinus) { ignored.push(line); continue; }
      billTotal = nums[nums.length - 1]; pending = null; continue;
    }

    if (EXTRA_RE.test(norm) && nums.length) {
      const label = chargeLabel(norm);
      extras.push({ label, amount: chargeAmount(norm, nums[nums.length - 1], hasMinus) });
      pending = null; continue;
    }

    if (EXTRA_RE.test(norm) && !nums.length) {
      // "CGST 2.5%", "SGST @2.5%", or just "CGST" — the rate is never the amount, and the
      // amount may be printed on either of the next lines
      pending = { label: chargeLabel(norm) };
      const rate = norm.match(/(\d+(?:\.\d+)?)\s*%/);
      if (rate) rated.push({ label: pending.label, rate: rate[1] });
      ignored.push(line); continue;
    }

    if (FOOTER_RE.test(norm) || CONTACT_RE.test(norm)) { ignored.push(line); continue; }

    // A wrapped item name: "1 x Paneer Butter 1295.00" then "Masala" on the line below. Only in a
    // "qty x name amount" table, only under an item line, and only when the table carries on (or
    // closes) underneath it — a stray address line under the last item is not a dish.
    const lastItem = items[items.length - 1];
    if (lastItem && xZone && isContinuation(norm)) {
      let prev = '', next = '';
      for (let k = i - 1; k >= 0 && !prev; k--) prev = norms[k].trim();
      for (let k = i + 1; k < norms.length && !next; k++) next = norms[k].trim();
      const tableGoesOn = looksQtyX(next) || SUBTOTAL_RE.test(next) || TOTAL_WORD_RE.test(next) || EXTRA_RE.test(next);
      if (looksQtyX(prev) && tableGoesOn) {
        lastItem.name = titleCase(`${lastItem.name} ${norm}`);
        continue;
      }
    }

    // everything between SUBTOTAL and TOTAL that carries money is a charge, whatever the reader
    // made of its label — the CGST line on the photographed bill came out as "(651 (9%):"
    if (printedSubtotal != null && billTotal == null && nums.length) {
      const pct = norm.match(/(\d+(?:\.\d+)?)\s*%/);
      extras.push({ label: chargeLabel(norm), amount: chargeAmount(norm, nums[nums.length - 1], hasMinus), _pct: pct ? pct[1] : null });
      continue;
    }

    if (!itemZone(i)) { ignored.push(line); continue; }

    const qtyFirst = cols && cols.includes('qty') && cols.includes('price') && cols.indexOf('qty') < cols.indexOf('price');
    const item = (headIdx >= 0 && !qtyFirst && tableRow(norm)) || parseBillLine(line, cols && cols.filter(c => c !== 'name').length > 1 ? cols : null);
    // a line whose price was rejected for being negative ("Thali -5", "-5 Thali") still becomes
    // an item — with no price — as long as something in it is a name. A line that is only a
    // negative amount ("-5") is not an item.
    if (item && (item.price != null || /[a-zA-Z\u0900-\u097F]/.test(item.name))) {
      const rejectedPrice = item.price == null && NEG_AMOUNT_RE.test(line);   // "Thali -5", "-5 Thali"
      if (rejectedPrice) item.rejectedFrom = line;
      if (item.price == null && !rejectedPrice && items.length && !/[a-zA-Z]{3,}/.test(norm)) { ignored.push(line); continue; }
      items.push(item);
    } else ignored.push(line);
  }
  // A tax line whose label the reader mangled — "(651 (9%)" for CGST, "LOST (9%)" for SGST — is
  // still a tax line: two lines at the same rate on an Indian bill are CGST and SGST.
  const taxish = extras.filter(e => e._pct && !/^(cgst|sgst|gst|vat|tax)\b/i.test(String(e.label || '').trim()));
  if (taxish.length) {
    const rates = taxish.map(e => e._pct);
    const sameRate = rates.every(r => r === rates[0]);
    taxish.forEach((e, k) => {
      if (taxish.length === 2 && sameRate) e.label = k === 0 ? 'CGST' : 'SGST';
      else e.label = `GST ${e._pct}%`;
    });
  }

  // CGST and SGST are always equal at the same rate: fill in the one OCR dropped
  const find = (re) => extras.find(e => re.test(e.label));
  for (const [miss, other] of [[/sgst/i, /cgst/i], [/cgst/i, /sgst/i]]) {
    const lost = rated.find(r => miss.test(r.label));
    const twin = rated.find(r => other.test(r.label));
    if (lost && twin && lost.rate === twin.rate && !find(miss) && find(other)) extras.push({ label: lost.label, amount: find(other).amount });
  }
  // a printed total a few paise off the sum is the bill's own round-off
  if (headIdx >= 0 && printedSubtotal != null && billTotal != null && extras.length && items.every(i => i.price != null)) {
    const diff = round2(billTotal - items.reduce((a, i) => a + i.price * i.qty, 0) - extras.reduce((a, e) => a + e.amount, 0));
    if (diff !== 0 && Math.abs(diff) < 1) extras.push({ label: 'Round Off', amount: diff });
  }
  fixRupeeAsDigit(items, extras, printedSubtotal);
  // if we found priced lines, price-less lines before the first or after the last
  // priced line are headers/noise (shop name etc.) — not items
  const isNegativeLine = (it) => it.price == null && NEG_AMOUNT_RE.test(it.rejectedFrom || '');
  if (items.some(it => it.price != null)) {
    const first = items.findIndex(it => it.price != null);
    const last = items.length - 1 - [...items].reverse().findIndex(it => it.price != null);
    const kept = [];
    items.forEach((it, idx) => {
      // the shop name above / below the priced lines is noise — but a line with a negative
      // amount ("-5 Thali") stays visible as an item whose price has to be entered by hand
      if (it.price == null && (idx < first || idx > last) && !isNegativeLine(it)) ignored.push(it.name);
      else kept.push(it);
    });
    items.length = 0;
    items.push(...kept);
  }
  dropLetterhead(items, ignored);
  // A photo the OCR could not really read leaves a pile of name-only rows ("Tno Date Tne") and no
  // amount anywhere on the bill. Nothing on it was priced, no total was printed, no charge was
  // found: that is not a bill, and five empty lines are not a reading worth showing. Say so with
  // an empty list and let the app offer the clearer photo, the text box or the voice instead.
  if (items.length && !items.some(it => it.price != null && it.price > 0) && billTotal == null && !extras.length) {
    for (const it of items) if (it.name) ignored.push(it.name);
    items.length = 0;
  }
  unifyNearNames(items);
  // The rupee sign read as a digit: on the photographed bill every printed amount came back with
  // one extra leading digit (₹538.00 -> 3538.00, ₹3,647.00 -> 23,647.00). No single line can prove
  // that, but the bill's own arithmetic can: dropping one leading digit from every amount makes
  // items = Sub Total and items + charges = Total. Only then is the repair applied.
  if (billTotal != null || printedSubtotal != null) {
    const fixed = repairLeadingDigits(items, extras, printedSubtotal, billTotal);
    if (fixed) {
      items.length = 0; items.push(...fixed.items);
      extras.length = 0; extras.push(...fixed.extras);
      printedSubtotal = fixed.printedSubtotal; billTotal = fixed.billTotal;
    }
  }
  for (const e of extras) delete e._pct;
  // the marker is only used inside this function
  return { items: items.map(({ rejectedFrom, ...it }) => it), billTotal, printedSubtotal, extras, ignored, repaired: extras.some(e => e.repaired) || items.some(i => i.repaired) };
}

// "Veg Biryani" on one line and "Veq Biryani" on the next are one dish, not two: two names that
// differ by a single character are the same name, and the spelling used more often on the bill
// wins. The rows stay separate — only the name is unified.
// A photographed bill opens with the shop's own details — name, address, phone, tax number — and
// OCR happily reads those rows as things being bought: "Hrbr Layout .kaiyan Napar" × 1, and a
// "TIN" line priced at ₹2,80,81,176.93. No dish costs a phone number, so a line whose amount runs
// to seven digits or more is not money at all (phone, TIN, GSTIN, bill number), and a line made of
// address words belongs to the letterhead. Both are dropped before the bill is built; what was
// dropped is kept in `ignored` so the person can see nothing vanished silently.
const LETTERHEAD_RE = new RegExp([
  '\\bcross\\b', '\\blayout\\b', '\\bnagar\\b', '\\bblock\\b', '\\broad\\b', '\\bstreet\\b',
  '\\bfloor\\b', '\\bplot\\b', '\\bsector\\b', '\\bcolony\\b', '\\bnear\\b', '\\bopp\\b',
  '\\bph\\b', '\\btel\\b', '\\bmob(?:ile)?\\b', '\\bmobile\\b', '\\btin\\b', '\\bgstin\\b',
  '\\bcin\\b', '\\bcashier\\b', '\\bwaiter\\b', '\\bsteward\\b', '\\bcash\\s*/\\s*bill\\b',
  '\\bbill\\s*no\\b', '\\bthank\\s*you\\b', '\\bvisit\\s*again\\b',
].join('|'), 'i');

// ₹10,00,000 and up on a single printed line is a phone number or a tax number, never a dish
const NOT_MONEY_ABOVE = 1000000;

function dropLetterhead(items, ignored) {
  if (!items.length) return;
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const it = items[i];
    const name = String(it.name || '');
    const price = it.price == null ? (it.lineTotal == null ? null : it.lineTotal * it.qty) : it.price * it.qty;
    const phonePriced = price != null && Math.abs(price) >= NOT_MONEY_ABOVE;
    if (phonePriced || LETTERHEAD_RE.test(name)) {
      if (name) ignored.push(name);
      items.splice(i, 1);
    }
  }
}

function unifyNearNames(items) {
  const oneApart = (a, b) => {
    a = a.toLowerCase(); b = b.toLowerCase();
    if (a === b) return false;
    if (a.length === b.length) {
      let diff = 0;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && ++diff > 1) return false;
      return diff === 1;
    }
    if (Math.abs(a.length - b.length) !== 1) return false;
    const [s, l] = a.length < b.length ? [a, b] : [b, a];
    let i = 0, j = 0, skip = 0;
    while (i < s.length && j < l.length) {
      if (s[i] === l[j]) { i++; j++; continue; }
      if (++skip > 1) return false;
      j++;
    }
    return true;
  };
  const counts = new Map();
  for (const it of items) counts.set(it.name.toLowerCase(), (counts.get(it.name.toLowerCase()) || 0) + 1);
  const canon = [];   // [{ name, key }] in the order they were seen
  for (const it of items) {
    const key = it.name.toLowerCase();
    const twin = canon.find(c => oneApart(c.key, key));
    if (!twin) { canon.push({ name: it.name, key }); continue; }
    const twinCount = counts.get(twin.key) || 0, myCount = counts.get(key) || 0;
    if (myCount > twinCount) { twin.name = it.name; twin.key = key; }
    it.name = twin.name;
  }
}

// drop the first digit of an amount, in paise, so "3538.00" -> "538.00"
function dropFirstDigit(v) {
  if (v == null || !Number.isFinite(v) || v <= 0) return null;
  const paise = String(Math.round(v * 100));
  if (paise.length < 4) return null;
  const rest = Number(paise.slice(1)) / 100;
  return rest > 0 ? round2(rest) : null;
}

// Search the two readings of the bill — as read, and with one leading digit taken off every
// amount — for the one that reconciles with the printed Sub Total and Total. Returns null unless
// exactly one non-trivial combination reconciles and the bill as read does not already reconcile.
function repairLeadingDigits(items, extras, printedSubtotal, billTotal) {
  if (!items.length || items.some(i => i.price == null)) return null;
  const lineTotals = items.map(i => round2(i.price * i.qty));
  const chargeAmts = extras.map(e => e.amount);
  const pick = (v, strip) => (strip ? (dropFirstDigit(v) ?? v) : v);
  const sumOf = (arr, strip) => round2(arr.reduce((a, v) => a + pick(v, strip), 0));
  const close = (a, b) => Math.abs(a - b) <= 0.01;
  const solves = (fi, fc, fs, ft) => {
    const S = sumOf(lineTotals, fi), C = sumOf(chargeAmts, fc);
    const sub = pick(printedSubtotal, fs), tot = pick(billTotal, ft);
    if (sub == null && tot == null) return false;
    if (sub != null && !close(S, sub)) return false;
    if (tot != null && !close(S + C, tot)) return false;
    return true;
  };
  if (solves(false, false, false, false)) return null;   // the bill as read already adds up
  const hits = [];
  for (const fi of [false, true]) for (const fc of [false, true]) for (const fs of [false, true]) for (const ft of [false, true]) {
    if (!fi && !fc && !fs && !ft) continue;
    if (solves(fi, fc, fs, ft)) hits.push({ fi, fc, fs, ft, cost: [fi, fc, fs, ft].filter(Boolean).length });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.cost - b.cost);
  if (hits.length > 1 && hits[1].cost === hits[0].cost) return null;   // ambiguous: never guess
  const h = hits[0];
  const nextItems = items.map((it, k) => {
    if (!h.fi) return it;
    const total = dropFirstDigit(lineTotals[k]);
    if (total == null) return it;
    return { ...it, price: tidyPrice(total / it.qty), repaired: true };
  });
  const nextExtras = extras.map((e, k) => (h.fc && dropFirstDigit(chargeAmts[k]) != null ? { ...e, amount: dropFirstDigit(chargeAmts[k]), repaired: true } : e));
  return { items: nextItems, extras: nextExtras, printedSubtotal: h.fs ? dropFirstDigit(printedSubtotal) : printedSubtotal, billTotal: h.ft ? dropFirstDigit(billTotal) : billTotal };
}

// 538 / 2 -> 269, 747 / 3 -> 249 (never 249.00000000000003)
function tidyPrice(v) { return round2(v); }

// a line that carries no money and is short enough to be the second half of the name above it
function isContinuation(norm) {
  const n = String(norm).trim();
  if (!n || /\d/.test(n)) return false;
  if (!/^[a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s.&'-]*$/.test(n)) return false;
  const words = n.split(/\s+/);
  if (words.length > 4) return false;
  return !(NOISE_RE.test(n) || FOOTER_RE.test(n) || CONTACT_RE.test(n) || EXTRA_RE.test(n) || SUBTOTAL_RE.test(n) || TOTAL_WORD_RE.test(n));
}

// the label of a charge line: its words, without the numbers and the rate
function chargeLabel(norm) {
  const words = String(norm)
    .replace(/\d[\d,]*(\.\d+)?/g, ' ')          // the amount and the rate
    .replace(/%/g, ' ')
    .replace(/[^a-zA-Z\u0900-\u097F\s]/g, ' ')    // "@", ":", "-", brackets — not part of a name
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+([A-Za-z])\1+$/, '');    // "SGST XX": the ₹ read as a doubled letter
  // the ₹ is read as a stray X, %, & or a single letter next to the words — "CGST: 2.5% X" —
  // so the same crumb-trimmer the item names use finishes the label
  return dropOcrTail(titleCase(words)) || 'Charges';
}

// a charge is never below ₹0 — except a discount or a round-off, which the bill prints negative
function chargeAmount(labelOrNorm, amount, hasMinus) {
  const text = String(labelOrNorm || '');
  if (/\bdiscount\b/i.test(text)) return -Math.abs(amount);
  if (hasMinus && /round\s*off|roundoff/i.test(text)) return -Math.abs(amount);
  return Math.abs(amount);
}

// Spoken/typed quick add: "2 paneer tikka 240, 3 butter naan 180" -> multiple items.
// A spoken price is the LINE TOTAL ("2 naan 80" -> two naan for ₹80) and the
// stored price is the unit price. If the speaker says the number twice after a
// quantity ("do chai bees bees" -> "2 chai 20 20"), it was the unit price, so
// the line total is unit × qty. "1,000" is one thousand. A spoken price with a
// minus sign ("chai -20") is rejected: the item is kept with no price.
export function parseSpokenItems(text) {
  // Mark every "-20" / "− 20" with a private-use character before comma stripping,
  // so it can never be glued to the item name or read as a price.
  const NEG_MARK = '\uE000';
  let src = ' ' + String(text).replace(/[-−]\s*(?=\d)/g, NEG_MARK + ' ') + ' ';
  src = src.replace(/\b(rupaye|rupees|rs\.?|inr)\b/gi, ' ');
  let s = hindiWordsToDigits(src);
  const tokens = s.split(' ').map(t => t.replace(/^[.,!?]+|[.,!?]+$/g, '')).filter(Boolean);

  const items = [];
  // minusBefore: the next number follows a minus sign. minusInItem: a minus sign was said since
  // the last item was finished — it only ever cancels the price of THAT item.
  let words = [], pendingQty = null, minusBefore = false, minusInItem = false;
  const isNum = (t) => /^\d+(\.\d+)?$/.test(t);
  const finishItem = (stated, unit) => {
    const nm = words.join(' ').replace(/^(aur|and)\s+/i, '').trim();
    if (nm) items.push({ name: titleCase(nm), qty: pendingQty || 1, _stated: stated, _unit: unit });
    words = []; pendingQty = null;
  };
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t === NEG_MARK) { minusBefore = true; minusInItem = true; continue; }
    if (isNum(t)) {
      if (minusBefore) { minusBefore = false; continue; }    // the amount after a minus sign is thrown away
      const n = toMoney(t);
      if (n == null) continue;
      if (!words.length) {
        const last = items[items.length - 1];
        if (pendingQty == null && last && last.qty > 1 && last._stated === n && !minusInItem) {
          last._unit = n; last._stated = null;   // unit price said twice
        } else if (minusInItem && last && pendingQty == null && last._stated != null && !words.length) {
          last._stated = null;                   // "thali 1000 -5": the corrected (negative) price is not trusted
        } else pendingQty = n;
        minusInItem = false;
        continue;
      }
      finishItem(minusInItem ? null : n, null);   // "chai -20 40": a minus was said, so no price is trusted
      minusInItem = false;
    } else {
      if (/^(aur|and)$/i.test(t) && words.length === 0) continue;
      words.push(t);
    }
  }
  if (words.length) finishItem(null, null);
  return items.map(it => {
    const qty = it.qty || 1;
    let price = null;
    if (it._unit != null) price = tidy(it._unit);
    else if (it._stated != null) price = tidy(it._stated / qty);
    const name = it.name.replace(/\b(Aur|And)\b/g, '').replace(/\s+/g, ' ').trim();
    return { name, qty, price, conf: price == null ? 'low' : 'ok' };
  });
}

// "Rahul, Priya aur Aman ko add karo" -> names
export function parsePeopleCommand(text) {
  let s = hindiWordsToDigits(String(text));
  s = s.replace(/\b(ko|ke|ki|naam|naam:|add|jodo|jod|karo|kar|karna|log|logo|logoan|include|aur|and|&|please|plz|bhi|hai|hain|the|tha|thi|ye|yeh)\b/gi, ' ');
  s = s.replace(/[,;.!]+/g, ' ');
  return s.split(/\s+/).filter(w => w && !w.includes('\uE000') && /[a-zA-Z\u0900-\u097F]/.test(w) && w.length > 1)
    .map(w => titleCase(w));
}

// Split command parsing -> intents.
// Names and item names are matched as WHOLE WORDS only: "Ram" never matches "Raman",
// and "raman 400" is Raman's fixed amount even when the bill has "Ram Ladoo".
export function parseSplitCommand(text, people, items) {
  // "-400" -> "\uE000400": a minus sign in front of an amount is kept so it can be rejected.
  // Punctuation around words ("ram, 250.") is turned into a space; a dot inside a number stays.
  // "1,000" is one thousand — the comma goes before words are split, so it is never two amounts.
  // Punctuation around words ("ram, 250.") is turned into a space; a dot inside a number stays.
  const raw = String(text)
    .replace(/[-−]\s*(?=\d)/g, '\uE000')
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/[,;!?]+/g, ' ')
    .replace(/\.(?!\d)/g, ' ');
  const s = hindiWordsToDigits(raw).toLowerCase();
  const tokens = s.split(/\s+/).map(w => w.replace(/^[^\p{L}\p{M}\p{N}\uE000]+|[^\p{L}\p{M}\p{N}\uE000.]+$/gu, '')).filter(Boolean);
  const tokenSet = new Set(tokens);
  const plainNums = tokens.filter(t => /^\d+(\.\d+)?$/.test(t));
  const signedNums = tokens.filter(t => /^\uE000?\d+(\.\d+)?$/.test(t));

  // a name matches only when every word of the name is spoken, as a whole word
  const nameWords = (name) => String(name).toLowerCase().trim().split(/\s+/).filter(Boolean);
  // an item matches only when every word of its name is spoken, as a whole word (words shorter
  // than 3 letters, like "of" or "x", are skipped unless they are all there is)
  const itemWords = (name) => {
    const all = nameWords(name);
    const long = all.filter(w => w.length > 2);
    return long.length ? long : all;
  };
  const spokenItems = items.filter(it => {
    const ws = itemWords(it.name);
    return ws.length > 0 && ws.every(w => tokenSet.has(w));
  });
  // "ram ladoo raman" — "Ram Ladoo" contains the word "ram", so in that command the word
  // belongs to the item. A person whose EVERY word is inside a spoken item's name is not
  // matched by those words alone (a longer name like "Ram Kumar" still matches).
  const wordsInsideItem = new Set(spokenItems.flatMap(it => itemWords(it.name)));
  const hasName = (p) => {
    const ws = nameWords(p.name);
    if (!ws.length || !ws.every(w => tokenSet.has(w))) return false;
    return !ws.every(w => wordsInsideItem.has(w));
  };
  const ids = people.filter(hasName).map(p => p.id);

  const wantsEqual = /\b(barabar|equal|equally|same)\b/.test(s) || /\bsab\s*me(in)?\b/.test(s);
  const wantsAll = /\b(sab|sabne|sabhi|everyone|all)\b/.test(s);

  // an amount said together with a spoken item is part of that item's name
  // ("ram ladoo 500") — a fixed amount only exists in a command without an item
  const matchedItems = signedNums.length ? [] : spokenItems;

  // "<name...> <amount>" -> fixed amount for the people named
  if (signedNums.length && ids.length && !spokenItems.length) {
    // "raman -400" — a negative fixed amount is not accepted
    if (!plainNums.length || /^\uE000/.test(signedNums[0])) return { type: 'unknown' };
    // "raman 1,000": hindiWordsToDigits removed the comma, the amount itself is 1000
    const amount = parseNonNegative(plainNums[0].replace(/\D/g, ''));
    if (amount == null) return { type: 'unknown' };
    return { type: 'fixed', personIds: ids, amount };
  }
  // item assignment: "<item> <name...>" / "<item> sab"
  if (matchedItems.length && (ids.length || wantsAll)) {
    const target = wantsAll ? people.map(p => p.id) : ids;
    return { type: 'assign', itemIds: matchedItems.map(it => it.id), personIds: target };
  }
  if (wantsEqual && !ids.length && !matchedItems.length) return { type: 'equal' };
  if (wantsEqual && ids.length) return { type: 'equal' };
  return { type: 'unknown' };
}
