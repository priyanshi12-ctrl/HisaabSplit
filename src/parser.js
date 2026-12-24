// HisaabSplit — Hinglish bill & command parser. Deterministic, no API.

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
  let s = ' ' + text.toLowerCase() + ' ';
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

const NOISE_RE = /^(welcome|thank\s*you|thanks?|visit again|bill\s*(no|number|#)?|invoice|date|time|table|token|cash\s*memo|receipt|phone|mobile|gstin|fssai|address|ph\.?|tel)[\s:.\-\d]*$/i;
const TOTAL_RE = /^(grand\s*total|total\s*amount|total|kul)\b/i;
const EXTRA_RE = /\b(gst|cgst|sgst|vat|tax|service\s*charge|service|packaging|packing|delivery|tip|discount|round\s*off|roundoff)\b/i;

// Parse one line like "2 Paneer Tikka 240", "Paneer Tikka x2 240", "PANEER TIKKA 120.00"
export function parseBillLine(raw) {
  let line = raw.replace(CLEAN_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!line) return null;
  line = hindiWordsToDigits(line);
  const nums = (line.match(/\d[\d,]*(\.\d+)?/g) || []).map(toNum).filter(n => n != null);
  if (!nums.length) return { name: titleCase(line), qty: 1, price: null, conf: 'low' };

  let qty = 1, price = null, namePart = line;
  const qtyLead = line.match(/^(\d{1,2})\s*[x×]?\s+(?=[a-zA-Z\u0900-\u097F])/i);
  const xMul = line.match(/[x×]\s*(\d{1,2})\b/i);

  if (nums.length >= 3 && nums[0] <= 30 && Math.abs(nums[0] * nums[1] - nums[2]) < 1.5) {
    qty = nums[0]; price = nums[2];
  } else if (xMul) {
    qty = parseInt(xMul[1], 10); price = nums[nums.length - 1];
  } else if (qtyLead && nums.length >= 2) {
    qty = parseInt(qtyLead[1], 10); price = nums[nums.length - 1];
  } else {
    price = nums[nums.length - 1];
  }
  namePart = line
    .replace(/\d[\d,]*(\.\d+)?/g, ' ')
    .replace(/[x×@]/gi, ' ')
    .replace(/\b(rs\.?|inr|rupees|rupaye|\/-)\b/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  if (!namePart) return null;
  return { name: titleCase(namePart), qty, price, conf: 'ok' };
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
    if (NOISE_RE.test(norm)) { ignored.push(line); continue; }
    const nums = (norm.match(/\d[\d,]*(\.\d+)?/g) || []).map(toNum).filter(n => n != null);
    if (TOTAL_RE.test(norm) && nums.length) { billTotal = nums[nums.length - 1]; continue; }
    if (EXTRA_RE.test(norm) && nums.length) {
      extras.push({ label: titleCase(norm.replace(/\d[\d,]*(\.\d+)?/g, ' ').replace(/%/g, '').trim()) || 'Charges', amount: nums[nums.length - 1] });
      continue;
    }
    const item = parseBillLine(line);
    if (item && (item.price != null || /[a-zA-Z\u0900-\u097F]/.test(item.name))) {
      if (item.price == null && items.length && !/[a-zA-Z]{3,}/.test(norm)) { ignored.push(line); continue; }
      items.push(item);
    } else ignored.push(line);
  }
  // if we found priced lines, price-less lines are headers/noise — not items
  if (items.some(it => it.price != null)) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].price == null) ignored.push(items.splice(i, 1)[0].name);
    }
  }
  return { items, billTotal, extras, ignored };
}

// Spoken/typed quick add: "2 paneer tikka 240 3 butter naan 180" -> multiple items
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
        // "2 chai 20 20" -> unit price repeat after qty item => line total = qty x unit
        const last = items[items.length - 1];
        if (pendingQty == null && last && last.qty > 1 && last.price === n) {
          last.price = Math.round(n * last.qty * 100) / 100;
        } else pendingQty = n;
        continue;
      }
      items.push({ name: titleCase(words.join(' ')), qty: pendingQty || 1, price: n, conf: 'ok' });
      words = []; pendingQty = null;
    } else {
      if (words.length && /^(aur|and|&)$/i.test(t) && false) continue;
      if (/^(aur|and)$/i.test(t) && words.length === 0) continue;
      words.push(t);
    }
  }
  if (words.length) {
    const nm = words.join(' ').replace(/^(aur|and)\s+/i, '');
    if (nm) items.push({ name: titleCase(nm), qty: pendingQty || 1, price: null, conf: 'low' });
  }
  return items.map(it => ({ ...it, name: it.name.replace(/\b(Aur|And)\b/g, '').replace(/\s+/g, ' ').trim() }));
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
