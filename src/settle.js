// HisaabSplit — what happens after the split: who paid what, and who should pay whom.
// Pure functions, tested in tests/. Money maths is in integer paise so the paid
// amounts are always compared with the bill total exactly.

import { computeBalances, settle, inr } from './split.js';
import { parseNonNegative } from './amount.js';

const toPaise = (n) => Math.round((typeof n === 'number' && isFinite(n) ? n : 0) * 100);
const toRupees = (p) => p / 100;

/**
 * paidState(shares, paid, total) — the state of "who paid", in paise-exact rupees.
 *   paid: { [personId]: amount } — numbers or typed strings like "1,000"; anything
 *         blank, negative or invalid counts as not entered (0).
 * Returns {
 *   entered     — at least one paid amount was entered,
 *   total       — the bill total that is being split,
 *   paidTotal   — sum of what people paid,
 *   difference  — total − paidTotal (+ shortfall, − excess, 0 exact),
 *   matches     — entered && difference === 0 (settlement is allowed only then),
 *   balances,   — from computeBalances (share, paid, net per person)
 *   transfers,  — who pays whom (only when the paid amounts match the total, else []),
 *   message     — '' | a line saying how much is short / extra and why settlement is blocked
 * }
 */
export function paidState(shares, paid = {}, total = 0) {
  const clean = {};
  for (const s of shares) {
    const v = parseNonNegative(paid[s.person.id]);
    if (v != null) clean[s.person.id] = v;
  }
  const balances = computeBalances(shares, clean);
  const entered = Object.keys(clean).length > 0;
  const totalP = toPaise(total);
  const paidP = balances.reduce((sum, b) => sum + toPaise(b.paid), 0);
  const differenceP = totalP - paidP;
  const matches = entered && differenceP === 0;

  let message = '';
  if (entered && differenceP > 0) {
    message = 'Payments entered add up to ' + inr(toRupees(paidP)) + ' but the bill is ' + inr(toRupees(totalP)) + ' — ' + inr(toRupees(differenceP)) + ' short. Settlement is blocked until the amounts paid add up to the bill total.';
  } else if (entered && differenceP < 0) {
    message = 'Payments entered add up to ' + inr(toRupees(paidP)) + ' but the bill is ' + inr(toRupees(totalP)) + ' — ' + inr(toRupees(-differenceP)) + ' extra. Settlement is blocked until the amounts paid add up to the bill total.';
  }
  const transfers = matches ? settle(balances) : [];
  return { entered, total: toRupees(totalP), paidTotal: toRupees(paidP), difference: toRupees(differenceP), matches, balances, transfers, message };
}
