// HisaabSplit — repayments against a settlement.
//
// "Who paid the bill?" says who paid the restaurant. This is the other direction: what each
// person has actually sent the person they owe, in part or in full, and when. The two are
// deliberately kept apart — a bill can be fully paid by one person and still have every
// repayment outstanding.
//
// A payment is a promise the person using the app typed in by hand. Nothing here checks that
// the money moved: no bank, no UPI app, no server. Everything is stored in this browser only,
// and every function here is pure so it can be tested without one.

import { upiLink, payPageLink } from './upi.js';
import { inr } from './split.js';

export const PAY_KEY_SEP = '>';
export const PENDING = 'pending';
export const PARTIAL = 'partial';
export const PAID = 'paid';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isIsoDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

let payCounter = 0;
function newPaymentId() {
  payCounter += 1;
  return 'pay' + Date.now().toString(36) + '-' + payCounter.toString(36) + '-' + Math.random().toString(36).slice(2, 6);
}

/** todayISO() — today as yyyy-mm-dd in the device's own time zone (the date box's format). */
export function todayISO(now = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** paymentKey(fromId, toId) — how one transfer's payments are filed. */
export function paymentKey(fromId, toId) {
  return `${fromId}${PAY_KEY_SEP}${toId}`;
}

/**
 * normalizePayments(src, mapId) — a payments map made safe to use.
 * Keys are moved through mapId (the id repair done when a bill is loaded), entries with an
 * amount that is not more than zero are dropped, and nothing is invented.
 */
export function normalizePayments(src, mapId = (id) => id) {
  const out = {};
  if (!isPlainObject(src)) return out;
  for (const key of Object.keys(src)) {
    const parts = String(key).split(PAY_KEY_SEP);
    if (parts.length !== 2) continue;
    const from = mapId(parts[0]);
    const to = mapId(parts[1]);
    if (from == null || to == null || from === to) continue;
    const list = Array.isArray(src[key]) ? src[key] : [];
    const entries = [];
    for (const e of list) {
      if (!isPlainObject(e)) continue;
      const amount = round2(e.amount);
      if (!isFinite(amount) || amount <= 0) continue;      // zero and negative are never kept
      const entry = { id: typeof e.id === 'string' && e.id ? e.id : newPaymentId(), amount };
      if (isIsoDate(e.date)) entry.date = e.date;
      const owed = round2(e.owed);
      if (isFinite(owed) && owed > 0) entry.owed = owed;   // what was owed when it was recorded
      entries.push(entry);
    }
    if (entries.length) out[paymentKey(from, to)] = entries;
  }
  return out;
}

/** entriesFor(payments, key) — the recorded payments of one transfer, oldest first. */
export function entriesFor(payments, key) {
  const list = payments && Array.isArray(payments[key]) ? payments[key] : [];
  return list.filter(e => isPlainObject(e) && round2(e.amount) > 0);
}

/** paidTotal(payments, key) — how much of one transfer has been marked as paid. */
export function paidTotal(payments, key) {
  return round2(entriesFor(payments, key).reduce((a, e) => a + round2(e.amount), 0));
}

/**
 * transferStatus(transfer, payments) — paid, remaining and where one transfer stands.
 * Returns { key, owed, paid, remaining, status, entries, overpaidBy, changed }:
 *   status    'pending' | 'partial' | 'paid'
 *   overpaidBy how much more than the bill has been marked (never negative)
 *   changed    true when the bill was edited after the payment was recorded, so the amounts on
 *              screen were recalculated and deserve a second look
 */
export function transferStatus(transfer, payments) {
  const key = paymentKey(transfer.from.id, transfer.to.id);
  const entries = entriesFor(payments, key);
  const owed = round2(transfer.amount);
  const paid = round2(entries.reduce((a, e) => a + round2(e.amount), 0));
  const remaining = round2(Math.max(0, owed - paid));
  const status = paid <= 0 ? PENDING : remaining <= 0 ? PAID : PARTIAL;
  const overpaidBy = paid > owed ? round2(paid - owed) : 0;
  const changed = entries.some(e => e.owed != null && round2(e.owed) !== owed);
  return { key, owed, paid, remaining, status, entries, overpaidBy, changed };
}

// what a typed payment must be: a number of ₹0.01 or more, never more than what is left
function readPaymentAmount(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  const n = Number(String(raw).replace(/[₹,\s]/g, ''));
  return isFinite(n) ? round2(n) : null;
}

/**
 * addPayment(payments, transfer, { amount, date, id }) — one payment against one transfer.
 * Zero, a negative amount, something that is not a number, and anything above what is still
 * owed are all refused with a sentence saying why. Returns { ok, payments, entry, error }.
 */
export function addPayment(payments, transfer, { amount, date, id } = {}) {
  const st = transferStatus(transfer, payments);
  if (st.status === PAID) return { ok: false, error: 'This one is fully paid already — nothing left to mark.', payments };
  const typed = readPaymentAmount(amount);
  if (typed == null) return { ok: false, error: 'Enter the amount that was paid, in rupees.', payments };
  if (typed <= 0) return { ok: false, error: 'A payment has to be more than ₹0.', payments };
  if (typed > st.remaining) {
    return { ok: false, error: `That is more than the ${inr(st.remaining)} still owed here.`, payments };
  }
  const entry = { id: id || newPaymentId(), amount: typed, date: isIsoDate(date) ? date : todayISO(), owed: st.owed };
  const next = { ...(isPlainObject(payments) ? payments : {}) };
  next[st.key] = [...st.entries, entry];
  return { ok: true, payments: next, entry };
}

/** undoPayment(payments, transfer) — take back the most recent payment of one transfer. */
export function undoPayment(payments, transfer) {
  const st = transferStatus(transfer, payments);
  if (!st.entries.length) return { ok: false, error: 'There is no payment recorded here to undo.', payments };
  const removed = st.entries[st.entries.length - 1];
  const next = { ...(isPlainObject(payments) ? payments : {}) };
  const left = st.entries.slice(0, -1);
  if (left.length) next[st.key] = left;
  else delete next[st.key];
  return { ok: true, payments: next, removed };
}

/** markFullyPaid(payments, transfer, { date, id }) — mark whatever is left as paid, in one go. */
export function markFullyPaid(payments, transfer, { date, id } = {}) {
  const st = transferStatus(transfer, payments);
  if (st.status === PAID) return { ok: false, error: 'This one is fully paid already.', payments };
  return addPayment(payments, transfer, { amount: st.remaining, date, id });
}

/**
 * billTotals(transfers, payments) — the whole settlement in one line of numbers.
 * Returns { owed, paid, remaining, counts: { pending, partial, paid }, allPaid, anyPaid }.
 */
export function billTotals(transfers = [], payments = {}) {
  const counts = { pending: 0, partial: 0, paid: 0 };
  let owed = 0, paid = 0;
  for (const t of transfers || []) {
    const st = transferStatus(t, payments);
    owed = round2(owed + st.owed);
    paid = round2(paid + st.paid);
    counts[st.status] += 1;
  }
  const remaining = round2(Math.max(0, owed - paid));
  return { owed, paid, remaining, counts, allPaid: owed > 0 && remaining === 0, anyPaid: paid > 0 };
}

// a transfer's own UPI details, read back out of the link it already carries
function vpaOf(t) {
  const link = String(t.upiLink || t.payUrl || '');
  const q = link.indexOf('?');
  return q < 0 ? '' : (new URLSearchParams(link.slice(q + 1)).get('pa') || '');
}
function noteOf(t) {
  const link = String(t.payUrl || t.upiLink || '');
  const q = link.indexOf('?');
  return q < 0 ? '' : (new URLSearchParams(link.slice(q + 1)).get('tn') || '');
}
function originOf(url) {
  const s = String(url || '');
  const at = s.indexOf('/pay.html');
  return at < 0 ? '' : s.slice(0, at);
}

/**
 * withRemaining(transfer, payments) — the same transfer carrying only what is still owed, with
 * its UPI link, pay page link and QR rebuilt for that remaining amount. Returns null once
 * nothing is left to pay, so a fully paid transfer never produces a request for money.
 */
export function withRemaining(transfer, payments) {
  const st = transferStatus(transfer, payments);
  if (st.remaining <= 0) return null;
  const out = { ...transfer, amount: st.remaining, status: st.status, paid: st.paid, owed: st.owed };
  const vpa = vpaOf(transfer);
  if (vpa) {
    const note = noteOf(transfer);
    out.upiLink = upiLink({ vpa, payee: transfer.payee || transfer.to.name, amount: st.remaining, note });
    const origin = originOf(transfer.payUrl);
    out.payUrl = origin ? payPageLink(origin, { vpa, payee: transfer.payee || transfer.to.name, amount: st.remaining, note }) : null;
  }
  return out;
}

/**
 * applyRemaining(model, payments) — the model a message is built from once payments are known:
 * every transfer carries only its remaining amount, and a bill with nothing left to pay says so.
 */
export function applyRemaining(model, payments) {
  if (!model || model.phase !== 'settle') return model;
  const transfers = (model.transfers || []);
  const left = transfers.map(t => withRemaining(t, payments)).filter(Boolean);
  return {
    ...model,
    transfers: left,
    summary: {
      ...model.summary,
      settleLines: left.map(t => ({ from: t.from.name, to: t.to.name, amount: t.amount, link: t.payUrl })),
      repaidAll: transfers.length > 0 && left.length === 0,
    },
  };
}

/** dropPersonPayments(payments, personId) — the map without anything involving a removed person. */
export function dropPersonPayments(payments, personId) {
  const out = {};
  if (!isPlainObject(payments)) return out;
  for (const key of Object.keys(payments)) {
    const [from, to] = String(key).split(PAY_KEY_SEP);
    if (from === personId || to === personId) continue;
    out[key] = payments[key];
  }
  return out;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** dateLabel(iso) — a payment date as it is read on screen: "12 Dec 2026". */
export function dateLabel(iso) {
  if (!isIsoDate(iso)) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS[m - 1] || ''} ${y}`.replace(/\s+/g, ' ').trim();
}

/** paymentsChangedWarning(transfers, payments) — said when the bill was edited after payments. */
export function paymentsChangedWarning(transfers = [], payments = {}) {
  const changed = (transfers || []).some(t => transferStatus(t, payments).changed);
  if (!changed) return '';
  return 'The bill was edited after these payments were recorded. Everything is recalculated from the new amounts — check the payments below before sharing.';
}

// stated wherever payments can be recorded: by hand, unverified, and only in this browser
export const PAY_NOTE = 'Payments are marked by hand here — no bank or UPI app confirms them. They are saved only on this device.';

/** statusText(st) — the words next to one transfer. */
export function statusText(st) {
  if (st.status === PAID) return st.overpaidBy > 0 ? `paid in full — ${inr(st.overpaidBy)} over the bill` : 'paid in full';
  if (st.status === PARTIAL) return `${inr(st.paid)} paid of ${inr(st.owed)} — ${inr(st.remaining)} left`;
  return `${inr(st.remaining)} to go`;
}

/** totalsText(totals) — the whole settlement in one sentence. */
export function totalsText(totals) {
  const parts = [];
  if (totals.counts.paid) parts.push(`${totals.counts.paid} paid`);
  if (totals.counts.partial) parts.push(`${totals.counts.partial} partly paid`);
  if (totals.counts.pending) parts.push(`${totals.counts.pending} pending`);
  const head = totals.owed > 0
    ? `${inr(totals.paid)} of ${inr(totals.owed)} settled`
    : 'Nothing to settle';
  return totals.allPaid
    ? `${head} — everything is settled.`
    : `${head} · ${inr(totals.remaining)} left · ${parts.join(', ')}`;
}
