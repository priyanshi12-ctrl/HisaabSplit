// HisaabSplit — split computation and settlement. Pure functions, tested in tests/.
// All money maths is done in integer paise, so per-person shares always add up
// to the exact bill total — including shared items, taxes, service charge and rounding.

import { parseNonNegative } from './amount.js';

export function itemTotal(it) {
  const p = typeof it.price === 'number' && isFinite(it.price) ? it.price : 0;
  const q = it.qty && it.qty > 0 ? it.qty : 1;
  return p * q;
}

export function itemsSum(items, extras = []) {
  return items.reduce((s, it) => s + itemTotal(it), 0) + extras.reduce((s, e) => s + (e.amount || 0), 0);
}

export function inr(n) {
  const v = Math.round(n * 100) / 100;
  return '₹' + (Number.isInteger(v) ? v.toLocaleString('en-IN') : v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
}

// ---------- paise helpers ----------
const toPaise = (n) => Math.round((typeof n === 'number' && isFinite(n) ? n : 0) * 100);
const toRupees = (p) => p / 100;

// Split an integer amount of paise across ids. Remainder paise are handed out
// one-by-one to the first ids, so the parts always sum to the exact amount.
export function splitPaise(amountPaise, ids) {
  const out = {};
  if (!ids.length) return out;
  const n = ids.length;
  const base = Math.trunc(amountPaise / n);
  const rem = amountPaise - base * n;
  const step = rem >= 0 ? 1 : -1;
  for (let i = 0; i < n; i++) out[ids[i]] = base + (i < Math.abs(rem) ? step : 0);
  return out;
}

// The total that will actually be split: the printed bill total when we have
// one (so shares always match the bill), otherwise items + extras.
export function effectiveTotalPaise(items, extras = [], billTotal = null) {
  if (billTotal != null && isFinite(billTotal) && billTotal >= 0) return toPaise(billTotal);
  return toPaise(itemsSum(items, extras));
}

/**
 * computeSplit({ items, extras, people, mode, fixed, billTotal })
 * mode: 'equal' | 'items' | 'fixed'
 * items[].assignees: array of person ids (empty/undefined => everyone shares it)
 * fixed: { [personId]: amount } — fixed amounts; the remainder is split equally among the rest.
 * billTotal: printed bill total if known — shares are reconciled to it exactly.
 * Returns { shares: [{person, amount, lines:[{label, amount}]}], total, error? }
 * Guarantee (checked by tests): without error, sum of shares === total, to the paisa.
 */
export function computeSplit({ items, extras = [], people, mode, fixed = {}, billTotal = null }) {
  const totalPaise = effectiveTotalPaise(items, extras, billTotal);
  const total = toRupees(totalPaise);
  if (!people.length) return { shares: [], total, error: 'Add at least one name' };
  const allIds = people.map(p => p.id);
  const acc = Object.fromEntries(allIds.map(id => [id, { paise: 0, lines: [] }]));

  if (mode === 'equal') {
    const per = splitPaise(totalPaise, allIds);
    people.forEach(p => {
      acc[p.id].paise = per[p.id] || 0;
      acc[p.id].lines.push({ label: 'Equal share', amount: toRupees(per[p.id] || 0) });
    });
  } else if (mode === 'items') {
    // each item is shared by its assignees (or everyone); taxes/charges and any
    // bill-total adjustment are shared by everyone — paise-exact.
    const rows = [
      ...items.map(it => ({ label: `${it.name}${it.qty > 1 ? ' × ' + it.qty : ''}`, paise: toPaise(itemTotal(it)), assignees: it.assignees })),
      ...extras.map(e => ({ label: e.label || 'Charge', paise: toPaise(e.amount || 0), assignees: null })),
    ];
    const adj = totalPaise - toPaise(itemsSum(items, extras));
    if (adj !== 0) rows.push({ label: adj > 0 ? 'Extra to match the printed bill total' : 'Discount to match the printed bill total', paise: adj, assignees: null });
    for (const row of rows) {
      let who = (row.assignees && row.assignees.length) ? row.assignees.filter(id => acc[id]) : allIds;
      if (!who.length) who = allIds;
      const per = splitPaise(row.paise, who);
      for (const id of who) {
        acc[id].paise += per[id] || 0;
        acc[id].lines.push({ label: row.label + (who.length < allIds.length ? ` (÷${who.length})` : ''), amount: toRupees(per[id] || 0) });
      }
    }
  } else if (mode === 'fixed') {
    // a fixed amount is a typed or stored number of ₹0 or more; anything negative or
    // invalid is an error, never a silent negative share
    const isBlank = (p) => fixed[p.id] == null || String(fixed[p.id]).trim() === '';
    const isFixed = (p) => !isBlank(p);
    const bad = people.find(p => isFixed(p) && parseNonNegative(fixed[p.id]) == null);
    if (bad) return { shares: [], total, error: `${bad.name}'s fixed amount must be a number of ₹0 or more` };
    const fixedPeople = people.filter(isFixed);
    const fixedPaise = Object.fromEntries(fixedPeople.map(p => [p.id, toPaise(parseNonNegative(fixed[p.id]))]));
    const fixedSum = fixedPeople.reduce((s, p) => s + fixedPaise[p.id], 0);
    if (fixedSum > totalPaise) return { shares: [], total, error: `Fixed amounts total ${inr(toRupees(fixedSum))}, which is more than the bill of ${inr(total)}` };
    const rest = people.filter(p => !isFixed(p));
    const remaining = totalPaise - fixedSum;
    if (!rest.length && remaining !== 0) return { shares: [], total, error: `Everyone has a fixed amount, but they add up to ${inr(toRupees(fixedSum))} instead of ${inr(total)} — change one amount, or clear one field to split the rest` };
    const per = rest.length ? splitPaise(remaining, rest.map(p => p.id)) : {};
    people.forEach(p => {
      const fx = isFixed(p);
      acc[p.id].paise = fx ? fixedPaise[p.id] : (per[p.id] || 0);
      acc[p.id].lines.push({ label: fx ? 'Fixed amount' : 'Equal share of the rest', amount: toRupees(acc[p.id].paise) });
    });
  } else {
    return { shares: [], total, error: 'Unknown mode' };
  }

  // Final safety net: if anything ever drifts, correct it on the largest share
  // so the sum of shares is *always* exactly the total.
  const sumPaise = allIds.reduce((s, id) => s + acc[id].paise, 0);
  const drift = totalPaise - sumPaise;
  if (drift !== 0) {
    let big = allIds[0];
    allIds.forEach(id => { if (acc[id].paise > acc[big].paise) big = id; });
    acc[big].paise += drift;
    const lastLine = acc[big].lines[acc[big].lines.length - 1];
    if (lastLine) lastLine.amount = toRupees(toPaise(lastLine.amount) + drift);
    else acc[big].lines.push({ label: 'Rounding adjustment', amount: toRupees(drift) });
  }

  return { total, shares: people.map(p => ({ person: p, amount: toRupees(acc[p.id].paise), lines: acc[p.id].lines })) };
}

// ---------- who owes whom ----------

/**
 * computeBalances(shares, paid) — paid: { [personId]: rupees already paid }.
 * Returns [{ person, share, paid, net }] where net = paid − share (+ = should receive).
 */
export function computeBalances(shares, paid = {}) {
  return shares.map(s => {
    const shareP = toPaise(s.amount);
    // "1,000" is 1000; blank, negative or invalid counts as not paid (0)
    const v = parseNonNegative(paid[s.person.id]);
    const paidP = v == null ? 0 : toPaise(v);
    return { person: s.person, share: toRupees(shareP), paid: toRupees(paidP), net: toRupees(paidP - shareP) };
  });
}

/**
 * settle(balances) — returns [{ from, to, amount }]: who pays whom.
 * Greedy largest-debtor → largest-creditor matching, paise-exact. This clears
 * every balance in at most (people − 1) payments — the fewest you can guarantee.
 */
export function settle(balances) {
  const debtors = [], creditors = [];
  for (const b of balances) {
    const netP = toPaise(b.net);
    if (netP < 0) debtors.push({ person: b.person, paise: -netP });
    else if (netP > 0) creditors.push({ person: b.person, paise: netP });
  }
  debtors.sort((a, b) => b.paise - a.paise);
  creditors.sort((a, b) => b.paise - a.paise);
  const transfers = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amt = Math.min(debtors[i].paise, creditors[j].paise);
    if (amt > 0) transfers.push({ from: debtors[i].person, to: creditors[j].person, amount: toRupees(amt) });
    debtors[i].paise -= amt; creditors[j].paise -= amt;
    if (debtors[i].paise === 0) i++;
    if (creditors[j].paise === 0) j++;
  }
  return transfers;
}
