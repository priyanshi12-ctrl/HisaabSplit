// HisaabSplit — Hinglish bill & command parser. Deterministic, no API.
//
// Price model: on Indian bills the number printed on a line ("2 Paneer Tikka 240")
// is the LINE TOTAL. Items always store the UNIT price — line total / qty — so
// itemTotal() = unit price × qty reproduces the printed line exactly.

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

function toNum(s) {
  const n = parseFloat(String(s).replace(/[,₹]/g, ''));
  return isNaN(n) ? null : n;
}

const round2 = (n) => Math.round(n * 100) / 100;

const NOISE_RE = /^(welcome|thank\s*you|thanks?|visit again|bill\s*(no|number|#)?|invoice|date|time|table|token|cash\s*memo|receipt|phone|mobile|gstin|fssai|address|ph\.?|tel)[\s:.\-\d]*$/i;
// lines that carry an actual date or time — "Table 4  Date 21/12/26" — are never items
const DATE_RE = /\b\d{1,4}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/;
const TIME_RE = /\b\d{1,2}:\d{2}\b/;
const SUBTOTAL_RE = /\bsub[\s-]*tot(al)?\b/i;
const TOTAL_RE = /^(grand\s*total|total\s*amount|total|kul|amount\s*payable|net\s*total|bill\s*amount|balance\s*due)\b/i;
const EXTRA_RE = /\b(gst|cgst|sgst|vat|tax|service\s*charge|service|packaging|packing|delivery|tip|discount|round\s*off|roundoff)\b/i;

// Parse one line like "2 Paneer Tikka 240", "Paneer Tikka x2 240", "PANEER TIKKA 120.00"
// The printed number is the line total; the returned price is the UNIT price (total / qty).
export function parseBillLine(raw) {
  let line = raw.replace(CLEAN_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!line) return null;
  line = hindiWordsToDigits(line);
  const nums = (line.match(/\d[\d,]*(\.\d+)?/g) || []).map(toNum).filter(n => n != null);
  if (!nums.length) return { name: titleCase(line), qty: 1, price: null, conf: 'low' };

  let qty = 1, unit = null, total = null;
  const qtyLead = line.match(/^(\d{1,2})\s*[x×]?\s+(?=[a-zA-Z\u0900-\u097F])/i);
  const xMul = line.match(/[x×]\s*(\d{1,2})\b/i);

  if (nums.length >= 3 && nums[0] <= 30 && Math.abs(nums[0] * nums[1] - nums[2]) < 1.5) {
    // "2 chai 20 40" — explicit qty × unit (= line total)
    qty = nums[0]; unit = nums[1];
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
    if (nums.length >= 2) total = nums[nums.length - 1];
    // "2 Chai" with no price -> qty known, price unknown
  } else {
    total = nums[nums.length - 1];
  }
  const price = unit != null ? round2(unit) : (total != null ? round2(total / qty) : null);

  const namePart = line
    .replace(/\d[\d,]*(\.\d+)?/g, ' ')
    .replace(/[x×@]/gi, ' ')
    .replace(/\b(rs\.?|inr|rupees|rupaye|\/-)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!namePart) return null;
  return { name: titleCase(namePart), qty, price, conf: price == null ? 'low' : 'ok' };
}

// Full bill text -> { items, billTotal, extras, ignored }
export function parseBillText(text) {
  const items = [], ignored = [];
  let billTotal = null;
  const extras = [];
  const rawLines = String(text).split(/\n+/);
  const lines = [];
  for (const rl of rawLines) {
    // split "a 10, b 20" only when every comma-piece has a number
    const parts = rl.split(/[,;]/);
    if (parts.length > 1 && parts.every(p => /\d/.test(p) && /[a-zA-Z\u0900-\u097F]/.test(p))) {
      lines.push(...parts);
    } else lines.push(rl);
  }
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const norm = line.replace(CLEAN_RE, ' ').trim();
    if (NOISE_RE.test(norm) || DATE_RE.test(norm) || TIME_RE.test(norm)) { ignored.push(line); continue; }
    if (SUBTOTAL_RE.test(norm)) { ignored.push(line); continue; } // "Sub Total" is not an item and not the final total
    const nums = (norm.match(/\d[\d,]*(\.\d+)?/g) || []).map(toNum).filter(n => n != null);
    if (TOTAL_RE.test(norm) && nums.length) { billTotal = nums[nums.length - 1]; continue; }
    if (EXTRA_RE.test(norm) && nums.length) {
      let amount = nums[nums.length - 1];
      const label = titleCase(norm.replace(/\d[\d,]*(\.\d+)?/g, ' ').replace(/%/g, '').trim()) || 'Charges';
      // discounts always reduce the bill; an explicit minus sign does too ("Round Off -2")
      if (/\bdiscount\b/i.test(norm) || /[-−]\s*\d/.test(norm)) amount = -Math.abs(amount);
      extras.push({ label, amount });
      continue;
    }
    const item = parseBillLine(line);
    if (item && (item.price != null || /[a-zA-Z\u0900-\u097F]/.test(item.name))) {
      if (item.price == null && items.length && !/[a-zA-Z]{3,}/.test(norm)) { ignored.push(line); continue; }
      items.push(item);
    } else ignored.push(line);
  }
  // if we found priced lines, price-less lines before the first or after the last
  // priced line are headers/noise (shop name etc.) — not items
  if (items.some(it => it.price != null)) {
    let first = items.findIndex(it => it.price != null);
    let last = items.length - 1 - [...items].reverse().findIndex(it => it.price != null);
    const kept = [];
    items.forEach((it, idx) => {
      if (it.price == null && (idx < first || idx > last)) ignored.push(it.name);
      else kept.push(it);
    });
    items.length = 0;
    items.push(...kept);
  }
  return { items, billTotal, extras, ignored };
}

// Spoken/typed quick add: "2 paneer tikka 240, 3 butter naan 180" -> multiple items.
// A spoken price is the LINE TOTAL ("2 naan 80" -> two naan for ₹80) and the
// stored price is the unit price. If the speaker says the number twice after a
// quantity ("do chai bees bees" -> "2 chai 20 20"), it was the unit price, so
// the line total is unit × qty.
export function parseSpokenItems(text) {
  let s = hindiWordsToDigits(String(text));
  s = s.replace(/\b(rupaye|rupees|rs\.?|inr)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const tokens = s.split(' ').filter(Boolean);
  const items = [];
  let words = [], pendingQty = null;
  const isNum = (t) => /^\d+(\.\d+)?$/.test(t);
  for (const t of tokens) {
    if (isNum(t)) {
      const n = parseFloat(t);
      if (!words.length) {
        const last = items[items.length - 1];
        if (pendingQty == null && last && last.qty > 1 && last._stated === n) {
          last._unit = n; last._stated = null;   // unit price said twice
        } else pendingQty = n;
        continue;
      }
      items.push({ name: titleCase(words.join(' ')), qty: pendingQty || 1, _stated: n, _unit: null });
      words = []; pendingQty = null;
    } else {
      if (/^(aur|and)$/i.test(t) && words.length === 0) continue;
      words.push(t);
    }
  }
  if (words.length) {
    const nm = words.join(' ').replace(/^(aur|and)\s+/i, '');
    if (nm) items.push({ name: titleCase(nm), qty: pendingQty || 1, _stated: null, _unit: null });
  }
  return items.map(it => {
    const qty = it.qty || 1;
    let price = null;
    if (it._unit != null) price = round2(it._unit);
    else if (it._stated != null) price = round2(it._stated / qty);
    const name = it.name.replace(/\b(Aur|And)\b/g, '').replace(/\s+/g, ' ').trim();
    return { name, qty, price, conf: price == null ? 'low' : 'ok' };
  });
}

// "Rahul, Priya aur Aman ko add karo" -> names
export function parsePeopleCommand(text) {
  let s = hindiWordsToDigits(String(text));
  s = s.replace(/\b(ko|ke|ki|naam|naam:|add|jodo|jod|karo|kar|karna|log|logo|logoan|include|aur|and|&|please|plz|bhi|hai|hain|the|tha|thi|ye|yeh)\b/gi, ' ');
  s = s.replace(/[,;.!]+/g, ' ');
  return s.split(/\s+/).filter(w => w && /[a-zA-Z\u0900-\u097F]/.test(w) && w.length > 1)
    .map(w => titleCase(w));
}

// Split command parsing -> intents
export function parseSplitCommand(text, people, items) {
  const s = hindiWordsToDigits(String(text)).toLowerCase();
  const findPeople = () => people.filter(p => s.includes(p.name.toLowerCase()) || s.split(/\s+/).includes(p.name.toLowerCase().slice(0, 4))).map(p => p.id);
  const wantsEqual = /\b(barabar|barabar|equal|equally|same|sab\s*me)\b/.test(s);
  const ids = findPeople();

  // "<name...> <amount>" -> fixed
  const amtMatch = s.match(/(\d+(\.\d+)?)/);
  if (amtMatch && ids.length && !items.some(it => matchItem(s, it))) {
    return { type: 'fixed', personIds: ids, amount: parseFloat(amtMatch[1]) };
  }
  // item assignment
  const matchedItems = items.filter(it => matchItem(s, it));
  if (matchedItems.length && (ids.length || /\b(sab|sabne|everyone|all)\b/.test(s))) {
    const target = /\b(sab|sabne|everyone|all)\b/.test(s) ? people.map(p => p.id) : ids;
    return { type: 'assign', itemIds: matchedItems.map(it => it.id), personIds: target };
  }
  if (wantsEqual && !ids.length && !matchedItems.length) return { type: 'equal' };
  if (wantsEqual && ids.length) return { type: 'equal' };
  if (amtMatch && !ids.length) return { type: 'unknown' };
  return { type: 'unknown' };
}

function matchItem(s, item) {
  const words = item.name.toLowerCase().split(/\s+/).filter(w => w.length > 2);
  return words.some(w => s.includes(w));
}
