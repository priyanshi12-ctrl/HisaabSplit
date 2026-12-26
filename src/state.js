// HisaabSplit — saved bill state: shape, loading from localStorage, saving.
// Pure except for the storage object passed in, so it is tested without a browser.

import { makeId, repairIds } from './ids.js';
import { parseNonNegative } from './amount.js';
import { UPI_RE } from './upi.js';
import { normalizePayments } from './payments.js';

// Bump when the saved shape changes in a way old bills cannot survive.
// v:3 — ids are unique per page load (older versions restarted the counter on
// every reload and could save the same id twice) and fixed / paid amounts are
// always non-negative numbers or blank. Older saved bills are discarded.
// Payments and the saved-bill id were added without changing the version: a bill saved
// before them still loads, and simply starts with no payments and no saved copy.
export const STATE_V = 3;
export const STORAGE_KEY = 'hisaabsplit';

export function emptyState() {
  return {
    v: STATE_V, title: 'Bill', items: [], extras: [], billTotal: null, people: [],
    mode: 'equal', fixed: {}, paid: {}, upi: '', step: 1,
    // repayments against the settlement, kept apart from `paid` (who paid the bill) —
    // see payments.js. Keyed "fromPersonId>toPersonId".
    payments: {},
    // the entry in the saved-bill book this bill came from, so saving it again updates it
    billId: '',
  };
}

const MODES = ['equal', 'items', 'fixed'];
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const round2 = (n) => Math.round(n * 100) / 100;

// keep only entries that belong to the given people, as clean numbers or text
function cleanAmounts(src, personIds) {
  const out = {};
  if (!isPlainObject(src)) return out;
  for (const id of Object.keys(src)) {
    if (!personIds.has(id)) continue;
    const raw = src[id];
    if (raw == null) continue;
    if (String(raw).trim() === '') { out[id] = ''; continue; }
    const n = parseNonNegative(raw);
    if (n != null) out[id] = typeof raw === 'number' ? round2(n) : String(raw).trim();
  }
  return out;
}

// an amount typed into a box: cleared when blank, non-negative number when valid, null when rejected
export function readAmountInput(raw) {
  if (raw == null || String(raw).trim() === '') return { empty: true, value: null };
  const n = parseNonNegative(raw);
  return n == null ? { empty: false, value: null } : { empty: false, value: round2(n) };
}

/**
 * normalizeState(saved, newId) — a saved bill made safe to use: defaults for anything
 * missing, ids repaired (see repairIds), prices / paid / fixed amounts that are negative
 * or invalid dropped, unknown modes and steps corrected. Returns a new state object.
 */
export function normalizeState(saved, newId = makeId) {
  const S = emptyState();
  if (!isPlainObject(saved)) return S;
  S.title = (typeof saved.title === 'string' && saved.title.trim()) ? saved.title : 'Bill';
  S.upi = typeof saved.upi === 'string' ? saved.upi.trim() : '';
  S.mode = MODES.includes(saved.mode) ? saved.mode : 'equal';
  S.step = [1, 2, 3, 4].includes(saved.step) ? saved.step : 1;
  if (parseNonNegative(saved.billTotal) != null && saved.billTotal !== '') S.billTotal = round2(parseNonNegative(saved.billTotal));

  // work on a copy so the caller's object is not changed. The person ids are noted first:
  // repairing an id has to carry the payments filed under it along.
  const savedPeople = Array.isArray(saved.people) ? saved.people : [];
  const before = savedPeople.map(p => (isPlainObject(p) && typeof p.id === 'string' && p.id ? p.id : null));
  const src = repairIds({
    people: saved.people, items: saved.items, extras: saved.extras,
    fixed: saved.fixed, paid: saved.paid,
  }, newId);
  const personIds = new Set(src.people.map(p => p.id));
  const idMap = new Map();
  before.forEach((old, i) => { if (old != null && !idMap.has(old) && src.people[i]) idMap.set(old, src.people[i].id); });
  const mapPersonId = (id) => (idMap.has(id) ? idMap.get(id) : (personIds.has(id) ? id : null));

  S.people = src.people.map(p => ({
    id: p.id,
    name: (typeof p.name === 'string' && p.name.trim()) ? p.name.trim().slice(0, 20) : 'Guest',
    color: (typeof p.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(p.color.trim())) ? p.color.trim() : '#e7b72e',
    ...(typeof p.upi === 'string' ? { upi: p.upi.trim() } : {}),
  }));

  S.items = src.items.map(it => {
    const price = parseNonNegative(it.price);
    const qty = Math.floor(parseNonNegative(it.qty));
    const assignees = Array.isArray(it.assignees) ? [...new Set(it.assignees.filter(id => personIds.has(id)))] : undefined;
    return {
      id: it.id,
      name: (typeof it.name === 'string' && it.name.trim()) ? it.name.trim() : 'Item',
      qty: qty != null && qty >= 1 ? qty : 1,
      price: price == null ? null : round2(price),
      conf: (price == null || it.conf === 'low') ? 'low' : 'ok',
      ...(assignees ? { assignees } : {}),
    };
  });

  S.extras = src.extras.map(ex => {
    const label = (typeof ex.label === 'string' && ex.label.trim()) ? ex.label.trim().slice(0, 30) : 'Charge';
    const isDiscount = /\bdiscount\b/i.test(label);
    // only a discount or a round-off can be negative
    const roundDown = /round\s*off/i.test(label) && Number(ex.amount) < 0;
    const amount = isDiscount || roundDown ? parseDiscountAmount(ex.amount) : parseNonNegative(ex.amount);
    return { id: ex.id, label, amount: amount == null ? 0 : round2(amount) };
  });

  const fixed = cleanAmounts(src.fixed, personIds);
  const paid = cleanAmounts(src.paid, personIds);
  S.fixed = fixed;
  S.paid = paid;
  // payments keep only what belongs to people still in the bill, with an amount above zero
  S.payments = normalizePayments(saved.payments, mapPersonId);
  S.billId = typeof saved.billId === 'string' ? saved.billId : '';
  return S;
}

// discounts are the one place a minus sign is allowed: "-50" -> -50, "50" -> -50
export function parseDiscountAmount(v) {
  if (typeof v === 'number') return isFinite(v) && v !== 0 ? -Math.abs(v) : (isFinite(v) ? 0 : null);
  let s = String(v ?? '').replace(/[₹,\s]/g, '');
  let sign = 1;
  if (s[0] === '-') { sign = -1; s = s.slice(1); } else if (s[0] === '+') s = s.slice(1);
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return null;
  const n = parseFloat(s);
  if (!isFinite(n)) return null;
  return sign < 0 ? -n : n;
}

/**
 * loadState(raw) — what to show for a value read from storage.
 *   raw: the stored string, or null when nothing was saved.
 * Only a bill saved by the current version is used, and it is normalized first.
 * Anything older is discarded (older bills used a broken price model and reused ids);
 * the UPI ID is kept because it is not bill data.
 */
export function loadState(raw) {
  let p = null;
  try { p = raw ? JSON.parse(raw) : null; } catch { p = null; }
  if (!isPlainObject(p)) return emptyState();
  if (p.v !== STATE_V) {
    const S = emptyState();
    if (typeof p.upi === 'string' && p.upi.trim()) S.upi = p.upi.trim();
    return S;
  }
  return normalizeState(p);
}

export function saveState(storage, S) {
  try { storage.setItem(STORAGE_KEY, JSON.stringify(S)); return true; } catch { return false; }
}

export function readSaved(storage) {
  try { return storage.getItem(STORAGE_KEY); } catch { return null; }
}

export const isValidUpi = (v) => UPI_RE.test(String(v ?? '').trim());
