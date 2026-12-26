// Reading a scanned bill: what the vision model is asked for, and what is accepted back.
//
// The model is asked for one small JSON object and nothing else. Everything it returns is then
// checked here, in one place, because a model will happily return "₹1,240/-", a quantity of 0, or
// a total that does not match its own lines. Nothing from the model is trusted: it is turned into
// plain items with unit prices, and the mismatch between the lines and the printed total is
// worked out again from scratch.
//
// This module is shared by api/scan.js (server side) and the browser, and it touches nothing
// except plain JavaScript — no DOM, no network.

export const SCAN_LIMITS = {
  maxImageBytes: 4 * 1024 * 1024,   // the compressed photo that may be uploaded
  maxSourceBytes: 15 * 1024 * 1024, // the original photo a phone may pick
  maxItems: 40,
  maxCharges: 10,
  maxNameLength: 40,
  maxQty: 99,
  scanEdge: 1600,                   // long edge the photo is compressed to before upload
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

/** SCAN_PROMPT — what the vision model is told. One JSON object, no prose, no totals guessed. */
export const SCAN_PROMPT = [
  'You read Indian restaurant and shop bills from a photo and return one JSON object.',
  'Return JSON only, with no explanation and no markdown fences, in exactly this shape:',
  '{"items":[{"name":"Paneer Tikka","qty":2,"lineTotal":240}],"charges":[{"label":"GST 5%","amount":39}],"billTotal":819}',
  'Rules:',
  '- one entry per printed line that is a thing being bought; name as printed, in Latin letters if the bill is in Latin letters',
  '- qty is a whole number, 1 when the bill does not print one',
  '- lineTotal is the amount printed for that whole line, in rupees, as a number, without the ₹ sign',
  '- charges are tax, service charge, packing, delivery, discount or round-off lines; a discount is a negative amount, and a round-off keeps the sign the bill prints ("Round Off -0.50" is -0.5)',
  '- billTotal is the printed grand total as a number, or null when no total is printed',
  '- never invent items or prices, never add up or correct the numbers: copy what is printed',
  '- read items only from the table between its header row (Item / Price / Qty / Total or similar) and the Sub Total line',
  '- skip the shop name, address, phone, GSTIN, bill number, date, table, cashier and thank-you lines',
  '- a rate printed with a % is not an amount: the amount is the rupees printed beside it or on the line below',
  '- the grand total may be printed behind a payment mode, like "Mode: Cash Total 346"',
  'If the photo is not a bill, or nothing is readable, return {"items":[],"charges":[],"billTotal":null}.',
].join('\n');

/** asAmount(v) — ₹1,240.50 / "1240.5" / "1,240/-" → 1240.5, anything else → null. */
export function asAmount(v) {
  if (typeof v === 'number') return isFinite(v) ? round2(v) : null;
  if (v == null) return null;
  let t = String(v).replace(/[₹,\s]/g, '').replace(/\/-$/, '').replace(/\$/, '');
  if (!t) return null;
  let sign = 1;
  if (t[0] === '-') { sign = -1; t = t.slice(1); } else if (t[0] === '+') { t = t.slice(1); }
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const n = sign * parseFloat(t);
  return isFinite(n) ? round2(n) : null;
}

/** asQty(v) — a whole count from 1 to SCAN_LIMITS.maxQty; missing, 0 or junk becomes 1. */
export function asQty(v) {
  const n = typeof v === 'number' ? v : asAmount(v);
  if (n == null || !isFinite(n) || n < 1) return 1;
  return Math.min(SCAN_LIMITS.maxQty, Math.floor(n));
}

/** cleanName(v) — one line, at most 40 characters; empty names are refused. */
export function cleanName(v) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, SCAN_LIMITS.maxNameLength);
  return s;
}

/**
 * parseScanJSON(raw) — the object out of whatever the model said.
 * Accepts an object, or a string that may carry ```json fences or a sentence around the JSON.
 * Returns null when there is no object in there.
 */
export function parseScanJSON(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) text = fenced[1].trim();
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first < 0 || last <= first) return null;
  const slice = text.slice(first, last + 1);
  try { return JSON.parse(slice); } catch { /* try the raw text below */ }
  try { return JSON.parse(text); } catch { return null; }
}

/**
 * validateScan(raw) — the model's answer turned into something the app can use.
 * Returns:
 *   { ok:true, items:[{name,qty,lineTotal,unitPrice}], charges:[{label,amount}], billTotal,
 *     sum, difference, mismatch, dropped, problems }
 *   { ok:false, reason, problems }
 * reason is 'empty' (a readable bill was not found) or 'shape' (not a JSON object at all).
 * Items with no name are dropped; a line with no readable amount keeps a null lineTotal so the
 * review can ask for it, at most SCAN_LIMITS.maxItems of them.
 */
export function validateScan(raw) {
  const problems = [];
  const data = parseScanJSON(raw);
  if (!data) return { ok: false, reason: 'shape', problems: ['The answer was not JSON.'] };

  const rawItems = Array.isArray(data.items) ? data.items : (Array.isArray(data.lines) ? data.lines : []);
  if (!Array.isArray(data.items) && rawItems.length) problems.push('Read the lines from a "lines" list.');

  let dropped = 0;
  const items = [];
  for (const it of rawItems) {
    if (items.length >= SCAN_LIMITS.maxItems) { dropped += 1; continue; }
    const source = it && typeof it === 'object' ? it : { name: it };
    const name = cleanName(source.name ?? source.item ?? source.label);
    if (!name) { dropped += 1; continue; }
    const qty = asQty(source.qty ?? source.quantity ?? source.count);
    const lineTotal = asAmount(source.lineTotal ?? source.total ?? source.amount ?? source.price);
    items.push({ name, qty, lineTotal, unitPrice: lineTotal == null ? null : round3(lineTotal / qty) });
  }

  const rawCharges = Array.isArray(data.charges) ? data.charges : (Array.isArray(data.extras) ? data.extras : []);
  const charges = [];
  for (const c of rawCharges) {
    if (charges.length >= SCAN_LIMITS.maxCharges) { dropped += 1; continue; }
    const source = c && typeof c === 'object' ? c : { label: c };
    const label = cleanName(source.label ?? source.name);
    const amount = asAmount(source.amount ?? source.value ?? source.total);
    if (!label || amount == null || amount === 0) { dropped += 1; continue; }
    // a discount always takes money off, and anything else always adds — however it was signed
    // a discount always takes money off; a round-off may genuinely be printed negative ("Round Off
    // -0.50") and is kept as it was read; anything else adds
    const roundOff = /round\s*off|roundoff/i.test(label);
    const signed = /\bdiscount\b/i.test(label) ? -Math.abs(amount) : (roundOff ? amount : Math.abs(amount));
    charges.push({ label, amount: signed });
  }

  let billTotal = asAmount(data.billTotal ?? data.total ?? data.grandTotal);
  if (billTotal != null && billTotal < 0) billTotal = null;
  if (billTotal == null && (data.billTotal === undefined || data.billTotal === null)) {
    // a null total is normal: many bills do not print one
  } else if (billTotal == null) {
    problems.push('The printed total was not a number, so it was ignored.');
  }

  if (!items.length) {
    return { ok: false, reason: 'empty', problems: problems.concat(['No item lines were found in the photo.']) };
  }
  if (dropped) problems.push(dropped === 1 ? '1 line could not be used and was left out.' : `${dropped} lines could not be used and were left out.`);

  // Prices that already include the tax. A pharmacy bill prints "MRP inclusive of GST" and then
  // lists CGST/SGST underneath: the printed line amounts already add up to the printed total, and
  // only adding those tax lines pushes the bill over it. The bill's own arithmetic proves which
  // it is — items alone = total, items + tax ≠ total — so the tax lines are kept for the record
  // but are not added a second time.
  const itemsSum = round2(items.reduce((a, i) => a + (i.lineTotal || 0), 0));
  const chargesSum = round2(charges.reduce((a, c) => a + c.amount, 0));
  const included = [];
  if (billTotal != null && charges.length
      && charges.every(c => c.amount > 0)
      && Math.abs(round2(itemsSum - billTotal)) < 1
      && Math.abs(round2(itemsSum + chargesSum - billTotal)) >= 1) {
    included.push(...charges.splice(0, charges.length));
  }

  const sum = round2(itemsSum + charges.reduce((a, c) => a + c.amount, 0));
  const difference = billTotal == null ? null : round2(billTotal - sum);
  const mismatch = difference != null && Math.abs(difference) >= 1;

  return { ok: true, items, charges, included, billTotal, sum, difference, mismatch, dropped, problems };
}

/** scanSourceLabel(kind) — what the review says about where the reading came from. */
export function scanSourceLabel(kind) {
  return kind === 'ai'
    ? 'Read by AI scanning — check every line before you split'
    : 'Read on your device — check every line before you split';
}

/** SCAN_NOTE — the sentence shown next to the scanning controls, and in the privacy text. */
export const SCAN_NOTE = 'AI scanning sends the photo to a scanning service; the photo is not stored by HisaabSplit. Turn it off and photos are read on your device only.';
