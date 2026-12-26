// BillBarabar — what the summary screen shows. Pure, so every rule is unit-tested.
//
// Three states of the result screen:
//   A. nobody has entered what they paid  -> list each share and ask "who paid?". Nobody is
//      asked to pay any UPI ID. A card carries a UPI link only when the UPI ID on it is the
//      card holder's OWN ID: the person whose own UPI ID is entered gets his own "receive my
//      share" link. "Your UPI ID" (the box at the top) is only ever used when it can be told
//      to be somebody's own ID: the same ID as one person's own UPI ID (it is then the ID on
//      that person's own card). Otherwise it is not used, and no payee name is ever guessed.
//   B. paid amounts are entered
//        - they must add up to the bill total; otherwise the shortfall / excess is
//          shown and settlement is blocked (never "All settled").
//        - when they match, only the settlement transfers are shown and shared, each with
//          its own pay link: made out to the person who receives the money, with that
//          person's OWN UPI ID (or "Your UPI ID" when it is the same ID). A receiver without
//          his own UPI ID gets no link, only a prompt to add it.

import { inr } from './split.js';
import { parseNonNegative } from './amount.js';
import { paidState } from './settle.js';
import { upiLink, payPageLink, whatsappText, UPI_RE } from './upi.js';

export const PAID_QUESTION = 'Who paid? Enter what each person paid under “Who paid?” below.';
// What the result screen says about UPI IDs. Kept here so the wording is tested.
export const UPI_OWNER_UNKNOWN = 'Whose UPI ID this is is not clear, so it is not used.';
export const UPI_MISSING = 'A pay link only ever uses the own UPI ID of the person who receives the money — add it under “Who paid?” below.';
export const UPI_ID_NOT_USED = 'The UPI ID at the top is not used here — a pay link only uses the own UPI ID of the person who receives the money, entered under “Who paid?” below.';
// "No UPI ID for NAME yet — ask them for their UPI ID, then enter it under “Who paid?” below."
export const upiMissingNote = (names) => {
  const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : String(names[0] || '');
  if (!list) return UPI_MISSING;
  return names.length > 1
    ? `No UPI ID for ${list} yet — ask them for their UPI IDs, then enter them under “Who paid?” below.`
    : `No UPI ID for ${list} yet — ask them for their UPI ID, then enter it under “Who paid?” below.`;
};
// "Your UPI ID" is the same ID as NAME's own UPI ID, so it is used on NAME's card only
export const upiOnOwnCard = (name) => `The UPI ID at the top is ${name}’s own UPI ID, so it is used on ${name}’s card only.`;
export const upiClashNote = (names) => `${names.join(' and ')} have entered the same UPI ID, so it is not used for pay links. Check the UPI IDs under “Who paid?”.`;

/**
 * resultModel({ split, paid, upi, title, origin, note })
 *   split  — the return value of computeSplit
 *   paid   — { [personId]: amount } typed under "Who paid?"
 *   upi    — "Your UPI ID": the UPI ID of the person who should receive the money. It is never
 *             put next to somebody it is not known to belong to. It is used for a person only when
 *             that person's own UPI ID is the same ID (entered under "Who paid?"). Nobody has said
 *             who paid: it is then the UPI ID on that person's own card. Amounts paid are entered:
 *             it is then the receiver's UPI ID when it is the receiver's own. Otherwise it is not
 *             used. Every payment link uses the own UPI ID of whoever receives the money; the UPI
 *             ID of one person is never used for another person.
 *   title  — bill title, used in the payment note
 *   origin — site origin for tappable https pay links
 *   note   — replaces the payment note shown in UPI apps (never used as a payee name)
 * Returns everything the screen needs:
 *   phase      — 'ask' (nobody has entered what they paid) | 'blocked' (amounts paid do not add
 *                up to the bill total) | 'settle' (they do)
 *   who        — { kind, text }: the line above the result (question, shortfall/excess, or summary)
 *   cards      — per-person share cards ('ask' and 'blocked' only):
 *                  { person, amount, lines, upiLink, payUrl, payee, ownId, self, fromTop, upiUnmatched }
 *                  ownId: this person's own UPI ID is entered (he receives the money)
 *                  self:  this card carries a link made out to the card holder himself
 *   transfers  — [{ from, to, amount, upiLink, payUrl, payee, needsReceiverUpi }] to make ('settle' only);
 *                  payee is always the name of the person who receives the money
 *   upiNotUsed — "Your UPI ID" is entered, but it is not the own UPI ID of anybody who is owed
 *                  money, so it is not used (once amounts paid are entered)
 *   upiUnusedAsk — (ask) "Your UPI ID" is entered, nobody has said who paid, and it is not on any
 *                  card: it is not used
 *   upiUnusedAsk — (ask) "Your UPI ID" is entered, nobody has said who paid, and it is not on any
 *                  card: it is not used
 *   payeeUnknown — a valid "Your UPI ID" is entered, nobody has said who paid, and it is not clear
 *                  whose it is (more than one share is above ₹0), so it is not used. A payee is
 *                  always the person who receives the money, by name, and no UPI ID is ever put
 *                  next to a payee it is not known to belong to.
 *   upiFromTop — (ask) the card that carries "Your UPI ID" because it is the same ID as the card
 *                  holder's own UPI ID, or null
 *   sharedUpi  — two people entered the same own UPI ID, so that ID is not used for anybody
 *   missingUpi — names of people who need a pay link but have no UPI ID to receive it on
 *   missingAskers — who to ask for that UPI ID: the receivers when that is known, else the people
 *                  who would have to pay
 *   receiverNames — names of the people who receive the money (as far as that is known)
 *   clashNames — when two people entered the same own UPI ID: their names; it is then not used
 *   summary    — what is shared on WhatsApp (see summaryText)
 */
export function resultModel({ split, paid = {}, upi = '', title = 'Bill', origin = '', note = null }) {
  const shares = split.shares || [];
  const total = split.total || 0;
  const vpaOk = UPI_RE.test(String(upi || '').trim());
  // only a UPI ID in the standard shape is ever put into a link. It is the ID of the person
  // who receives the money when "Who paid?" is in — it is then never used for anybody else.
  const state = paidState(shares, paid, total);
  // "Your UPI ID" — in the standard shape, or null. Whether it is used is decided below.
  const topVpa = vpaOk ? String(upi).trim() : null;
  const validUpi = (v) => (v != null && UPI_RE.test(String(v).trim()) ? String(v).trim() : null);
  const upiOf = (p) => validUpi(p.upi);   // a person's OWN UPI ID (entered under "Who paid?"), or null

  // ---- own UPI IDs (entered under "Who paid?") ----
  // Two people with the same own UPI ID: it cannot be told whose it is, so that ID is not
  // used for anybody.
  const ownIds = shares.map(s => ({ person: s.person, vpa: upiOf(s.person) })).filter(o => o.vpa);
  const ownIdsClash = new Set(ownIds.map(o => o.vpa)).size < ownIds.length;
  const clashNames = ownIdsClash ? ownIds.map(o => o.person.name) : [];
  const ownUpiId = (p) => (ownIdsClash ? null : upiOf(p));
  const findOwnId = (vpa) => (ownIdsClash ? null : (ownIds.find(o => o.vpa === vpa) || null));

  // ---- who receives the money, as far as that is known (their names are `receiverNames`) ----
  //   - the amounts paid add up: whoever is owed money (a balance of exactly 0 means the
  //     person paid his own share: nothing to receive)
  //   - nobody has said who paid and one person's own UPI ID is entered and nobody else's:
  //     that person paid
  //   - nobody has said who paid and "Your UPI ID" is the same ID as one person's own UPI ID:
  //     that person
  //   - a single-person bill with nothing else known: that person
  //   - a single-person bill with "Your UPI ID" entered: that person
  const saidWhoPaid = state.entered || Object.keys(paid || {}).length > 0;
  const ownReceivers = !saidWhoPaid && ownIds.length === 1 && !ownIdsClash ? [ownIds[0].person] : [];
  const receivers = state.entered
    ? (state.matches ? state.balances.filter(b => b.net > 0).map(b => b.person) : [])
    : ownReceivers;
  const ownMatch0 = topVpa ? findOwnId(topVpa) : null;
  const matchReceiver = ownMatch0 && !saidWhoPaid ? [ownMatch0.person] : [];
  // a single-person bill: "Your UPI ID" is that person's own ID
  const singleBill = !saidWhoPaid && shares.length === 1 && shares[0].amount > 0 ? shares[0].person : null;
  const singleTop = topVpa && !ownIds.length ? singleBill : null;
  const singleReceivers = !ownIds.length ? (singleBill ? [singleBill] : []) : [];
  const knownReceivers = receivers.length ? receivers : (matchReceiver.length ? matchReceiver : singleReceivers);
  // ---- "Your UPI ID" (the box at the top) ----
  // It is used for a person only when it can be told to be his:
  //   - it is the same ID as somebody's own UPI ID -> that person
  //       nobody has said who paid: it is the UPI ID on that person's own card
  //       amounts paid are entered: it is the receiver's UPI ID when he is owed money
  // In every other case it is not used: nobody is ever given a link with an ID that is not
  // known to be his, and no payee name is ever guessed.
  const ownMatch = ownMatch0;
  const topPerson = !state.entered && ownMatch ? ownMatch.person : null;
  // entered, but it cannot be told whose it is / it is not the own ID of anybody who receives money
  const upiUnmatched = !!topVpa && !ownMatch;
  // sharedUpi: two people entered the same own UPI ID, so it is not used for anybody
  const sharedUpi = ownIdsClash;
  // the payment note names the receiver and the bill — never used as a payee name
  const billNote = note || (ownMatch ? `Share for ${title} — pay to ${ownMatch.person.name}` : `Share for ${title}`);
  const shareLines = shares.map(s => `${s.person.name}: ${inr(s.amount)}`);

  // ---- who paid ----
  let who;
  if (!state.entered) who = { kind: 'ask', text: PAID_QUESTION };
  else if (!state.matches) who = { kind: state.difference > 0 ? 'short' : 'excess', text: state.message, difference: state.difference };
  else if (!state.transfers.length) who = { kind: 'even', text: `Amounts paid match the bill total of ${inr(total)} — everyone has paid their share. Nothing to settle.` };
  else {
    const payers = state.balances.filter(b => b.paid > 0).map(b => b.person.name);
    const n = state.transfers.length;
    who = { kind: 'settled', text: `Amounts paid match the bill total of ${inr(total)}.` + (payers.length === 1 ? ` ${payers[0]} paid the bill — ${n === 1 ? '1 payment will square everyone up.' : `${n} payments will square everyone up.`}` : ` ${n === 1 ? '1 payment will square everyone up.' : `${n} payments will square everyone up.`}`) };
  }

  // ---- per-person share cards (state A) ----
  const receiverNames = knownReceivers.map(p => p.name);
  const missingAskers = receiverNames.length ? receiverNames
    : shares.filter(s => !ownUpiId(s.person) && s.amount > 0).map(s => s.person.name);

  // Nobody is asked to pay any UPI ID. A card carries a link only when the UPI ID on it is
  // the card holder's OWN ID — the link is made out to him, with his own ID. A card never
  // carries the UPI ID of another person.

  const cardFor = (s) => {
    const ownUpi = ownUpiId(s.person);
    const ownUpiTyped = s.person.upi != null && String(s.person.upi).trim() !== '';
    const isTopPerson = topPerson != null && topPerson.id === s.person.id;
    const vpa = ownUpi || (isTopPerson && !ownIdsClash ? topVpa : null);
    const args = vpa ? { vpa, payee: s.person.name, amount: s.amount, note: billNote } : null;
    return {
      person: s.person,
      amount: s.amount,
      lines: (s.lines || []).slice(0, 4),
      upiLink: args ? upiLink(args) : null,
      payUrl: args ? payPageLink(origin, args) : null,
      // the payee of the link is the person this card is for — never the bill title
      payee: args ? s.person.name : null,
      // this person's own UPI ID is entered -> he receives the money, is not asked to pay,
      // and the link on his card is for the money coming to him
      ownId: !!ownUpi,
      // this card carries a link made out to the card holder himself
      self: !!args,
      // true when the UPI ID on this card is "Your UPI ID" and not an ID typed in for this person
      // true when the link on this card is made with the ID typed in "Your UPI ID" at the top
      // (that includes the case where it is this person's own UPI ID as well)
      fromTop: !!args && !!topVpa && vpa === topVpa && !ownIdsClash,
      // "Your UPI ID" is entered, but it cannot be matched to a person (and this person has no own ID)
      upiUnmatched: !args && !ownUpiTyped && upiUnmatched,
    };
  };

  if (!state.entered) {
    const cards = shares.map(cardFor);
    // who would receive money but has no UPI ID to receive it on
    const missingUpi = cards.filter(c => !c.self && c.amount > 0 && receiverNames.includes(c.person.name)).map(c => c.person.name);
    // "Your UPI ID" is on the cards (it is somebody's own ID, or a single-person bill)
    const upiFromTop = cards.find(c => c.fromTop) || null;
    // "Your UPI ID" is entered but it is not on any card: it is not used
    const upiUnusedAsk = !!topVpa && !upiFromTop;
    // the UPI ID at the top is entered and it is not known to be anybody's: every card that
    // would need it says so
    if (upiUnmatched) cards.forEach(c => { c.upiUnmatched = !c.upiLink && !(c.person.upi != null && String(c.person.upi).trim() !== ''); });
    return {
      phase: 'ask', total, state, who, cards, transfers: [],
      // a UPI ID is entered, nobody has said who paid, and it cannot be told whose it is
      receivers: knownReceivers, payeeUnknown: upiUnmatched, upiFromTop, sharedUpi, upiNotUsed: false, upiUnusedAsk, missingUpi, receiverNames, missingAskers,
      clashNames,
      summary: { title, lines: shareLines, question: PAID_QUESTION },
    };
  }

  if (!state.matches) {
    // settlement blocked: shares are still listed, but nobody is asked to pay
    const cards = shares.map(s => ({ person: s.person, amount: s.amount, lines: (s.lines || []).slice(0, 4), upiLink: null, payUrl: null, payee: null, ownId: false, self: false, fromTop: false, upiUnmatched: false }));
    return {
      phase: 'blocked', total, state, who, cards, transfers: [],
      receivers: [], payeeUnknown: false, upiFromTop: null, sharedUpi, upiNotUsed: upiUnmatched, upiUnusedAsk: upiUnmatched, missingUpi: [], missingAskers: [],
      receiverNames: [], clashNames: ownIdsClash ? ownIds.map(o => o.person.name) : [],
      summary: { title, lines: shareLines, question: state.message },
    };
  }

  // ---- settlement transfers (state B, paid amounts match) ----
  // Each transfer goes to its own receiver and carries a link made out to that person, with the
  // receiver's OWN UPI ID (entered under "Who paid?"). The UPI ID of one person is never used
  // for another person, and "Your UPI ID" is not used at all unless it is the receiver's own ID.
  const transfers = state.transfers.map(t => {
    const hasOwnUpi = t.to.upi != null && String(t.to.upi).trim() !== '';
    const ownUpi = ownUpiId(t.to);
    const args = ownUpi ? { vpa: ownUpi, payee: t.to.name, amount: t.amount, note: `${title} — settle up` } : null;
    return {
      from: t.from, to: t.to, amount: t.amount,
      upiLink: args ? upiLink(args) : null,
      payUrl: args ? payPageLink(origin, args) : null,
      // the payee is the person who receives the money — never the bill title
      payee: t.to.name,
      // no link: the receiver's own UPI ID is missing (or not in the standard shape)
      needsReceiverUpi: !args && !ownIdsClash,
    };
  });
  // who receives money and has no UPI ID to receive it on
  const missingUpi = receivers.filter(p => !ownUpiId(p)).map(p => p.name);
  return {
    phase: 'settle', total, state, who, cards: [], transfers,
    // the UPI ID at the top is not the own ID of anybody who receives money, so it is not used
    payeeUnknown: false, upiFromTop: null, sharedUpi, upiNotUsed: upiUnmatched, upiUnusedAsk: false, missingUpi,
    missingAskers: missingUpi, receiverNames: receivers.map(p => p.name), receivers,
    clashNames,
    summary: {
      title,
      lines: shareLines,
      // same shares in the shape whatsappText expects (listed, without their own pay links)
      shares: shares.map(s => ({ person: s.person, amount: s.amount })),
      settleLines: transfers.map(t => ({ from: t.from.name, to: t.to.name, amount: t.amount, link: t.payUrl })),
      even: !transfers.length,
    },
  };
}

// Which person "Your UPI ID" can be told to belong to. null = cannot be told.
//   - exactly one person's own UPI ID is the same ID   -> that person
//   - exactly one share is above ₹0 -> that person (he owes, so he is the one to pay)
//   - several owe -> null: the ID could belong to any of them, so no payee name is
//     guessed (the bill title is NOT a payee name)
export function upiOwnerOf(shares, state, vpa) {
  const same = shares.filter(s => s.person.upi && String(s.person.upi).trim() === String(vpa).trim());
  if (same.length === 1) return same[0].person;
  if (same.length > 1) return null;
  // once paid amounts are entered this function has nothing to say (resultModel decides)
  if (state && state.entered) return null;
  // the only person who owes something
  const owing = shares.filter(s => s.amount > 0);
  return owing.length === 1 ? owing[0].person : null;
}

// The text shared on WhatsApp / copied as the summary — it follows the phase.
export function summaryText(model) {
  const { title, lines } = model.summary;
  const head = `${title} — split summary\n${lines.join('\n')}`;
  if (model.phase === 'ask') return `${head}\n\n${model.summary.question}\n\n— BillBarabar`;
  if (model.phase === 'blocked') return `${head}\n\n${model.summary.question}\n\n— BillBarabar`;
  if (model.summary.even) return `${head}\n\nAmounts paid match the bill total of ${inr(model.total)} — everyone has paid their share. Nothing to settle.\n\n— BillBarabar`;
  // every settlement payment has been marked as paid by hand: there is nothing left to ask for
  if (model.summary.repaidAll) return `${head}\n\nEvery settlement payment has been marked as paid — nothing is left to send.\n\n— BillBarabar`;
  // settlement: the shares for reference, then only the transfers to make, each with its own link
  return whatsappText({ title, shares: model.summary.shares, payerVpa: null, inrFmt: inr, settleLines: model.summary.settleLines });
}

// The `pn` (payee name) of a UPI / pay-page link, or '' when the link has none.
export function payeeNameOf(link) {
  const s = String(link || '');
  const q = s.indexOf('?');
  if (q < 0) return '';
  return new URLSearchParams(s.slice(q + 1)).get('pn') || '';
}

// The one-person WhatsApp text for a share card. The UPI ID in it is the payee's own — and
// the person who receives the money is never asked to pay it to himself: without a pay link
// the message is only the share itself.
export function shareMessage(card, title, inrFmt = inr) {
  const who = `${card.person.name}, your share for ${title} is ${inrFmt(card.amount)}.`;
  if (!card.payUrl) return `${who}\n— BillBarabar`;
  const payee = card.payee || payeeNameOf(card.payUrl);
  return `${who}\nPay here (to ${payee}): ${card.payUrl}\n— BillBarabar`;
}

// The one-person WhatsApp text for a settlement transfer. It only ever carries the
// link of that transfer, so the payer is asked once, to the right person.
export function transferMessage(t, title, inrFmt = inr) {
  const who = `${t.from.name}, please pay ${inrFmt(t.amount)} to ${t.to.name} for ${title}.`;
  if (!t.payUrl) return `${who}\n— BillBarabar`;
  return `${who}\nPay here (to ${t.to.name}): ${t.payUrl}\n— BillBarabar`;
}

// A price typed into a box: a non-negative number, or null when it is negative or not a number.
// The one place where a typed price becomes an item price — used by the add-item form.
export function typedPrice(raw) {
  return parseNonNegative(raw);
}

// ---------------- receivers and the UPI ID each one needs ----------------

/**
 * receiverUpiRows(model) — settlement is shown: one row per person who has to receive money.
 * Each row carries the amount coming to that person and their own UPI ID, so the screen can
 * ask for it where it matters instead of burying it in the "who paid" rows.
 * Returns [{ person, amount, payers, upi, valid, missing, typedInvalid }], [] before settlement.
 */
export function receiverUpiRows(model) {
  if (!model || model.phase !== 'settle') return [];
  const rows = new Map();
  for (const t of model.transfers || []) {
    const id = t.to.id;
    const row = rows.get(id) || { person: t.to, amount: 0, payers: [] };
    row.amount = Math.round((row.amount + t.amount) * 100) / 100;
    row.payers.push(t.from.name);
    rows.set(id, row);
  }
  for (const b of (model.state && model.state.balances) || []) {
    if (b.net > 0 && !rows.has(b.person.id)) rows.set(b.person.id, { person: b.person, amount: b.net, payers: [] });
  }
  return [...rows.values()].map(r => {
    const upi = String(r.person.upi == null ? '' : r.person.upi).trim();
    const valid = UPI_RE.test(upi);
    return { ...r, upi, valid, missing: !valid, typedInvalid: upi !== '' && !valid };
  });
}

/**
 * shareBlockWarning(model) — what to warn about before a summary is shared or copied, or ''.
 * A pay link needs the receiver's own UPI ID; without it the message goes out with a payment
 * that has no link, so the person sharing is warned first.
 */
export function shareBlockWarning(model) {
  if (!model) return '';
  if (model.clashNames && model.clashNames.length) {
    return `${model.clashNames.join(' and ')} have entered the same UPI ID, so no pay link is made for them. Fix the UPI IDs below before sharing.`;
  }
  const missing = receiverUpiRows(model).filter(r => r.missing).map(r => r.person.name);
  if (!missing.length) return '';
  const list = missing.length > 1 ? missing.slice(0, -1).join(', ') + ' and ' + missing[missing.length - 1] : missing[0];
  return missing.length > 1
    ? `No UPI ID for ${list} yet, so their pay links are missing from this message. Share anyway?`
    : `No UPI ID for ${list} yet, so the pay link is missing from this message. Share anyway?`;
}

// ---------------- what the photo read, against the printed total ----------------

/**
 * ocrReview(items, billTotal, inrFmt) — the lines a photo produced, checked against the
 * printed bill total, with the lines that need a human marked.
 * Returns { rows, count, sum, total, difference, matches, flagged, message }:
 *   rows   — [{ id, name, qty, price, amount, flagged, reason }]
 *   flagged— how many lines have no price or a ₹0 price
 *   message— one sentence for the screen (always something to say)
 */
export function ocrReview(items = [], billTotal = null, inrFmt = inr) {
  const rows = (items || []).map(it => {
    const price = typeof it.price === 'number' && isFinite(it.price) ? it.price : null;
    const qty = Number(it.qty) > 0 ? Number(it.qty) : 1;
    const amount = price == null ? 0 : Math.round(price * qty * 100) / 100;
    const flagged = price == null || price === 0;
    return {
      id: it.id, name: it.name, qty, price, amount, flagged,
      reason: price == null ? 'no price read — type it in' : price === 0 ? 'price read as ₹0 — check it' : '',
    };
  });
  const sum = Math.round(rows.reduce((a, r) => a + r.amount, 0) * 100) / 100;
  const hasTotal = billTotal != null && billTotal !== '' && isFinite(Number(billTotal));
  const total = hasTotal ? Math.round(Number(billTotal) * 100) / 100 : null;
  const difference = total == null ? null : Math.round((total - sum) * 100) / 100;
  const matches = difference != null && Math.abs(difference) < 1;
  const flagged = rows.filter(r => r.flagged).length;
  const n = rows.length;
  const lines = `${n} ${n === 1 ? 'line' : 'lines'}`;
  let message;
  if (!n) message = 'Nothing was read from the photo — try a closer, straighter picture, or type the lines.';
  else if (total == null) message = `Read ${lines} totalling ${inrFmt(sum)}. No printed total was found — check each line.`;
  else if (matches) message = `Read ${lines} totalling ${inrFmt(sum)} — matches the bill total of ${inrFmt(total)}.`;
  else if (difference > 0) message = `Read ${lines} totalling ${inrFmt(sum)} but the bill says ${inrFmt(total)} — ${inrFmt(difference)} unaccounted for. Fix the lines marked below.`;
  else message = `Read ${lines} totalling ${inrFmt(sum)} but the bill says ${inrFmt(total)} — ${inrFmt(-difference)} too much. Fix the lines marked below.`;
  return { rows, count: n, sum, total, difference, matches, flagged, message };
}

// ---------------- fixed amounts ----------------

/** fixedLabel(amount, inrFmt) — the tag next to a person in fixed mode, or '' when they have none. */
export function fixedLabel(amount, inrFmt = inr) {
  if (amount == null || amount === '') return '';
  const n = Number(amount);
  if (!isFinite(n) || n < 0) return '';
  return `fixed ${inrFmt(n)}`;
}

/**
 * scanReview({ source, items, charges, billTotal }) — the lines a scan produced, ready to be
 * checked and edited. It is the same arithmetic as ocrReview, with three additions the AI path
 * needs: charges are counted in the total, every line keeps its quantity so it can be edited, and
 * the source of the reading is named, because "read by AI" and "read on your device" are not the
 * same promise.
 * rows: [{ id, name, qty, unitPrice, lineTotal, flagged, reason }]
 * charges: [{ id, label, amount }]
 */
export function scanReview({ source = 'ai', items = [], charges = [], billTotal = null, repaired = false } = {}, inrFmt = inr) {
  const rows = (items || []).map(it => {
    const qty = Number(it.qty) > 0 ? Number(it.qty) : 1;
    const lineTotal = it.lineTotal == null || it.lineTotal === '' ? null : Number(it.lineTotal);
    const amount = lineTotal == null || !isFinite(lineTotal) ? 0 : Math.round(lineTotal * 100) / 100;
    // the reader marks a line it could not make add up (a price and a quantity that do not
    // multiply to the printed line total); it stays marked here until someone edits it
    const doubtful = it.flag || (it.conf === 'low' && amount !== 0);
    const flagged = lineTotal == null || !isFinite(lineTotal) || amount === 0 || Boolean(it.flag);
    return {
      id: it.id,
      name: it.name,
      qty,
      lineTotal: amount,
      unitPrice: amount === 0 ? null : Math.round((amount / qty) * 1000) / 1000,
      flagged,
      reason: lineTotal == null || !isFinite(lineTotal)
        ? 'no amount read — type it in'
        : amount === 0 ? 'read as ₹0 — check it'
          : it.flag ? `${it.flag} — check it`
            : doubtful ? 'check this line' : '',
    };
  });
  const chargeRows = (charges || []).map(c => ({
    id: c.id,
    label: c.label,
    amount: Math.round((Number(c.amount) || 0) * 100) / 100,
  }));
  const itemsSum = Math.round(rows.reduce((a, r) => a + r.lineTotal, 0) * 100) / 100;
  const chargesSum = Math.round(chargeRows.reduce((a, c) => a + c.amount, 0) * 100) / 100;
  const sum = Math.round((itemsSum + chargesSum) * 100) / 100;
  const hasTotal = billTotal != null && billTotal !== '' && isFinite(Number(billTotal));
  const total = hasTotal ? Math.round(Number(billTotal) * 100) / 100 : null;
  const difference = total == null ? null : Math.round((total - sum) * 100) / 100;
  const matches = difference != null && Math.abs(difference) < 1;
  const flagged = rows.filter(r => r.flagged).length;
  const n = rows.length;
  const lines = `${n} ${n === 1 ? 'line' : 'lines'}`;
  const chargeNote = chargeRows.length
    ? ` plus ${chargeRows.length} ${chargeRows.length === 1 ? 'charge' : 'charges'} of ${inrFmt(chargesSum)}`
    : '';
  let message;
  if (!chargeRows.length) {
    // no charges: the wording is ocrReview's, so the device reading and the AI reading of the
    // same bill say exactly the same thing
    message = ocrReview(rows.map(r => ({ id: r.id, name: r.name, qty: r.qty, price: r.unitPrice })), total, inrFmt).message;
  } else if (!n) message = 'Nothing was read from the photo — try a closer, straighter picture, or type the lines.';
  else if (total == null) message = `Read ${lines}${chargeNote} totalling ${inrFmt(sum)}. No printed total was found — check each line.`;
  else if (matches) message = `Read ${lines}${chargeNote} totalling ${inrFmt(sum)} — matches the bill total of ${inrFmt(total)}.`;
  else if (difference > 0) message = `Read ${lines}${chargeNote} totalling ${inrFmt(sum)} but the bill says ${inrFmt(total)} — ${inrFmt(difference)} unaccounted for. Fix the lines marked below.`;
  else message = `Read ${lines}${chargeNote} totalling ${inrFmt(sum)} but the bill says ${inrFmt(total)} — ${inrFmt(-difference)} too much. Fix the lines marked below.`;
  // a reading that had to be rescaled is said out loud: the amounts on screen are right, but
  // they are not the digits the camera saw, and the person checking the lines deserves to know
  const note = repaired && n
    ? 'The ₹ sign came through as a digit on this photo, so every amount was one digit too long — each line was corrected against the printed Sub Total and Total.'
    : '';
  return { source, rows, charges: chargeRows, count: n, itemsSum, chargesSum, sum, total, difference, matches, flagged, message, note };
}
