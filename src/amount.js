// Reading money typed or spoken by a person — one rule used everywhere in the app:
// "1,000" is one thousand, "1,00" is one hundred, "₹ 1,240.50" is 1240.5.
// Anything that is not a number returns null; a minus sign is kept in the number
// so each caller decides whether negatives are allowed (only discounts allow them).

export function parseAmount(v) {
  if (typeof v === 'number') return isFinite(v) ? v : null;
  let s = String(v ?? '').replace(/[₹,\s]/g, '');
  if (!s) return null;
  let sign = 1;
  if (s[0] === '-') { sign = -1; s = s.slice(1); }
  else if (s[0] === '+') s = s.slice(1);
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = sign * parseFloat(s);
  return isFinite(n) ? n : null;
}

// Accepts "1,000", "1,00", "10,00,000" — commas are grouping marks only, never the
// decimal point. "1,2" is 12 (a bill OCR'd as "1,2 40" is read as 12).
export const parseMoney = (v) => parseAmount(v);

// Prices, paid amounts and fixed amounts: a real number of ₹0 or more, else null.
export function parseNonNegative(v) {
  const n = parseAmount(v);
  return n != null && n >= 0 ? n : null;
}
