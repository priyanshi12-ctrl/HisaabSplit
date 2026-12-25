// HisaabSplit — saved bills: a small book of bills kept in this browser.
//
// The bill on screen lives under its own key ('hisaabsplit'), exactly as before; this book is a
// second key beside it, so adding saved bills cannot lose or overwrite the bill in progress, the
// UPI ID or the theme. Nothing is uploaded anywhere, and there is no account.

import { itemsSum } from './split.js';
import { normalizeState } from './state.js';
import { makeId } from './ids.js';

export const BILLS_KEY = 'hisaabsplit_bills';
export const BILLS_V = 1;
export const MAX_BILLS = 60;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function emptyBook() {
  return { v: BILLS_V, bills: [] };
}

/** cleanName(v) — a bill name as it is shown in the list: one line, 40 characters at most. */
export function cleanBillName(v) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, 40);
  return s || 'Bill';
}

/**
 * parseBook(raw) — the saved-bill book read from storage, or an empty one.
 * It never throws: a value that is not a book, or a bill that is not an object, is dropped,
 * and a book saved by a newer version is still read for what it does understand.
 */
export function parseBook(raw) {
  let p = null;
  try { p = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null; } catch { p = null; }
  if (!isPlainObject(p) || !Array.isArray(p.bills)) return emptyBook();
  const seen = new Set();
  const bills = [];
  for (const b of p.bills) {
    if (!isPlainObject(b) || !isPlainObject(b.bill)) continue;
    const id = typeof b.id === 'string' && b.id && !seen.has(b.id) ? b.id : makeId();
    if (seen.has(id)) continue;
    seen.add(id);
    const savedAt = typeof b.savedAt === 'number' && isFinite(b.savedAt) ? b.savedAt : 0;
    bills.push({ id, name: cleanBillName(b.name), savedAt, bill: b.bill });
  }
  return { v: BILLS_V, bills: bills.slice(0, MAX_BILLS) };
}

export function readBook(storage) {
  try { return parseBook(storage.getItem(BILLS_KEY)); } catch { return emptyBook(); }
}

export function writeBook(storage, book) {
  try { storage.setItem(BILLS_KEY, JSON.stringify(book)); return true; } catch { return false; }
}

/**
 * saveBill(book, { id, name, bill, now }) — put a copy of the bill in the book.
 * With an id that is already in the book the entry is replaced in place (a bill saved twice does
 * not appear twice); without one a new entry is made. Returns { book, id, created }.
 */
export function saveBill(book, { id, name, bill, now = Date.now() } = {}) {
  const base = isPlainObject(book) && Array.isArray(book.bills) ? book : emptyBook();
  const snapshot = snapshotOf(bill);
  const entry = { id: typeof id === 'string' && id ? id : makeId(), name: cleanBillName(name), savedAt: now, bill: snapshot };
  const at = base.bills.findIndex(b => b.id === entry.id);
  const bills = at >= 0
    ? base.bills.map((b, i) => (i === at ? entry : b))
    : [entry, ...base.bills].slice(0, MAX_BILLS);
  return { book: { v: BILLS_V, bills }, id: entry.id, created: at < 0 };
}

/** renameBill(book, id, name) — the same book with one entry renamed. */
export function renameBill(book, id, name) {
  const base = isPlainObject(book) && Array.isArray(book.bills) ? book : emptyBook();
  return { v: BILLS_V, bills: base.bills.map(b => (b.id === id ? { ...b, name: cleanBillName(name) } : b)) };
}

/** deleteBill(book, id) — the same book without one entry. */
export function deleteBill(book, id) {
  const base = isPlainObject(book) && Array.isArray(book.bills) ? book : emptyBook();
  return { v: BILLS_V, bills: base.bills.filter(b => b.id !== id) };
}

export function findBill(book, id) {
  const list = isPlainObject(book) && Array.isArray(book.bills) ? book.bills : [];
  return list.find(b => b.id === id) || null;
}

/** bookIsEmpty(book) — true when nothing has been saved yet. */
export function bookIsEmpty(book) {
  return !isPlainObject(book) || !Array.isArray(book.bills) || book.bills.length === 0;
}

// what is kept of the bill: everything the app uses, and nothing about where it was opened
function snapshotOf(bill) {
  const s = isPlainObject(bill) ? bill : {};
  const copy = JSON.parse(JSON.stringify({
    title: s.title, items: s.items || [], extras: s.extras || [], billTotal: s.billTotal ?? null,
    people: s.people || [], mode: s.mode, fixed: s.fixed || {}, paid: s.paid || {},
    payments: s.payments || {}, upi: s.upi, step: s.step,
  }));
  return copy;
}

/**
 * billFromSaved(entry) — a saved entry turned back into the bill on screen, made safe with the
 * same normalization a bill read from storage gets (ids repaired, amounts cleaned).
 * Returns { bill, id } where id is the book entry it came from, so saving again updates it.
 */
export function billFromSaved(entry, newId) {
  const bill = normalizeState(entry && entry.bill, newId);
  if (entry && typeof entry.id === 'string') bill.billId = entry.id;
  return bill;
}

/** billMeta(bill) — one short line for the saved list: people, total, and what it is. */
export function billMeta(bill) {
  const s = isPlainObject(bill) ? bill : {};
  const people = Array.isArray(s.people) ? s.people.length : 0;
  const items = Array.isArray(s.items) ? s.items.length : 0;
  const extras = Array.isArray(s.extras) ? s.extras : [];
  const total = s.billTotal != null && s.billTotal !== '' ? round2(s.billTotal) : round2(itemsSum(s.items || [], extras));
  const payments = isPlainObject(s.payments) ? Object.values(s.payments).reduce((a, list) => a + (Array.isArray(list) ? list.length : 0), 0) : 0;
  return { people, items, total, payments };
}

/** savedWhen(savedAt) — the date a bill was saved, for the list. */
export function savedWhen(savedAt) {
  if (!savedAt) return '';
  try {
    return new Date(savedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch { return ''; }
}
