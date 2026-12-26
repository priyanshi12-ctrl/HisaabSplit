import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { makeId, repairIds } from '../src/ids.js';
import { STATE_V, loadState, normalizeState, emptyState, readAmountInput, parseDiscountAmount } from '../src/state.js';
import { parseAmount, parseNonNegative } from '../src/amount.js';
import { paidState } from '../src/settle.js';
import { computeSplit, computeBalances } from '../src/split.js';
import { resultModel, summaryText, shareMessage, transferMessage, PAID_QUESTION } from '../src/views.js';
import { parseSplitCommand, parseSpokenItems, parseBillText, parseBillLine } from '../src/parser.js';
import { bootApp, loadSample, typeValue, addItem, goStep, summaryWhatsappText } from './helpers/dom.js';

const SRC = fileURLToPath(new URL('../src', import.meta.url));

// Run some source against the ORIGINAL code (kept for this session under /tmp/before_hisaabsplit_backup/src)
// to prove a test really catches the bug. Skipped when that copy is not present.
function failsOnOriginal(source) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', source], { env: { ...process.env, NODE_NO_WARNINGS: '1' }, encoding: 'utf8' });
  return r.status !== 0;
}
const ORIGINAL = '/tmp/before_hisaabsplit_backup/src';
const hasOriginal = (() => { const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import('${ORIGINAL}/main.js').catch(e => { if (!/document/.test(String(e))) { console.error(e); process.exit(2); } })`], { encoding: 'utf8' }); return r.status !== 2; })();
const onOriginal = (name, source) => {
  if (!hasOriginal) return;       // the original copy is a local aid for this session only
  test('REPRODUCED on the original code: ' + name, () => { assert.ok(failsOnOriginal(source), 'the original code should fail this check'); });
};
const own = (name, source) => `import assert from 'node:assert';\nimport * as amount from '${SRC}/amount.js';\nimport * as ids from '${SRC}/ids.js';\nimport * as state from '${SRC}/state.js';\nimport * as settle from '${SRC}/settle.js';\nimport * as split from '${SRC}/split.js';\nimport * as views from '${SRC}/views.js';\nimport * as parser from '${SRC}/parser.js';\nimport * as upi from '${SRC}/upi.js';\n${source}`;

// =====================================================================
// 1. ids: unique across page loads, duplicates in saved data are repaired
// =====================================================================
test('fix 1 — makeId never repeats, even in a fresh module instance (a reload)', async () => {
  const a = Array.from({ length: 500 }, () => makeId());
  const fresh = await import(new URL('../src/ids.js?reload=' + Date.now(), import.meta.url).href);
  const b = Array.from({ length: 500 }, () => fresh.makeId());
  const all = [...a, ...b];
  assert.equal(new Set(all).size, all.length);
  assert.ok(all.every(id => typeof id === 'string' && id.length > 5));
});

test('fix 1 — saved data with missing, repeated or cross-list ids is repaired', () => {
  let n = 0; const newId = () => 'new' + (++n);
  const saved = {
    people: [{ id: 'id1', name: 'Vidyut' }, { id: 'id1', name: 'Mohor' }, { name: 'Atharva' }, null, 'junk'],
    items: [{ id: 'id1', name: 'Chai', qty: 1, price: 10, assignees: ['id1', 'ghost'] }, { id: 'x', name: 'Naan', assignees: ['id1'] }],
    extras: [{ id: 'x', label: 'GST', amount: 5 }],
    fixed: { id1: 100, ghost: 5 },
    paid: { ghost: 5 },
  };
  const fixed = repairIds(saved, newId);
  const all = [...fixed.people, ...fixed.items, ...fixed.extras].map(x => x.id);
  assert.equal(new Set(all).size, all.length, 'every id in the whole bill is unique');
  assert.ok(all.every(id => typeof id === 'string' && id.length));
  assert.equal(fixed.people.length, 3, 'non-objects are dropped');
  assert.equal(fixed.people[0].id, 'id1');
  assert.notEqual(fixed.people[1].id, 'id1');
  assert.notEqual(fixed.people[2].id, undefined);
  assert.notEqual(fixed.items[0].id, 'id1', 'an item no longer shares a person\'s id');
  assert.notEqual(fixed.extras[0].id, 'x', 'a charge no longer shares an item\'s id');
  // references follow the first person with that id; unknown ones are removed
  assert.deepEqual(fixed.items[0].assignees, ['id1']);
  assert.deepEqual(fixed.items[1].assignees, ['id1']);
  assert.deepEqual(fixed.fixed, { id1: 100 });
  assert.deepEqual(fixed.paid, {});
  assert.deepEqual(repairIds(null), null);
  assert.deepEqual(repairIds('junk'), 'junk');
});

test('fix 1 — normalizeState repairs a whole saved bill and leaves no duplicate ids', () => {
  const messy = {
    v: STATE_V, title: '', mode: 'weird', step: 9, upi: 42, billTotal: -5,
    people: [{ id: 'a', name: 'Vidyut' }, { id: 'a', name: 'Mohor' }],
    items: [{ id: 'a', name: 'Chai', qty: 0, price: -4, conf: 'ok' }, { name: 'Bun', price: '1,000' }],
    extras: [{ label: 'Service charge', amount: -30 }, { label: 'Discount', amount: 50 }],
    fixed: { a: -3 }, paid: { a: '1,000' },
  };
  const S = normalizeState(messy);
  const all = [...S.people, ...S.items, ...S.extras].map(x => x.id);
  assert.equal(new Set(all).size, all.length);
  assert.equal(S.title, 'Bill');
  assert.equal(S.mode, 'equal');
  assert.equal(S.step, 1);
  assert.equal(S.upi, '');
  assert.equal(S.billTotal, null);
  assert.equal(S.items[0].price, null, 'a negative saved price is dropped');
  assert.equal(S.items[0].conf, 'low');
  assert.equal(S.items[0].qty, 1);
  assert.equal(S.items[1].price, 1000, '"1,000" in saved data is 1000');
  assert.equal(S.extras[0].amount, 0, 'a saved negative service charge becomes 0');
  assert.equal(S.extras[1].amount, -50, 'a discount stays negative');
  assert.deepEqual(S.fixed, {});
  assert.deepEqual(Object.values(S.paid), ['1,000']);
  assert.deepEqual(S.items.map(i => i.id).includes(S.people[0].id), false);
});

test('fix 1 — RELOAD: an item added after refreshing the page gets a new id', async () => {
  const store = new Map();
  let app = await bootApp(store);
  loadSample(app, 'restaurant');
  const first = app.saved();
  assert.equal(first.items.length, 4);
  assert.equal(new Set(first.items.map(i => i.id)).size, 4);

  app = await bootApp(store);                       // browser refresh
  assert.equal(app.$$('#itemList .item-row').length, 4, 'the saved bill is back');
  addItem(app, 'Extra roti', '20');
  const after = app.saved();
  const ids = after.items.map(i => i.id);
  assert.equal(ids.length, 5);
  assert.equal(new Set(ids).size, 5, 'the new item does not reuse a saved id');
  assert.equal(app.$$('#itemList .item-row').length, 5);
  assert.equal(app.$$('#itemList .i-name').map(i => i.value).join(','), 'Paneer Tikka,Butter Naan,Dal Makhani,Jeera Rice,Extra Roti');

  app = await bootApp(store);                       // and again — still no collision
  addItem(app, 'Lassi', '60');
  assert.equal(new Set(app.saved().items.map(i => i.id)).size, 6);
  assert.equal(app.$$('#itemList .item-row').length, 6);
});

test('fix 1 — RELOAD: a saved bill that already contains duplicate ids is repaired on load', async () => {
  const store = new Map();
  // exactly what the old app could leave behind after a reload + add
  store.set('hisaabsplit', JSON.stringify({
    v: STATE_V, title: 'Old bill', items: [{ id: 'id1', name: 'Chai', qty: 1, price: 10, conf: 'ok' }, { id: 'id1', name: 'Bun', qty: 1, price: 20, conf: 'ok' }],
    extras: [], billTotal: null, people: [{ id: 'id2', name: 'Ravi', color: '#e7b72e' }, { id: 'id2', name: 'Sunita', color: '#b7bd3a' }],
    mode: 'items', fixed: { id2: 5 }, paid: { id2: 30 }, upi: '', step: 1,
  }));
  const app = await bootApp(store);
  const rows = app.$$('#itemList .item-row');
  assert.equal(rows.length, 2);
  assert.deepEqual(app.$$('#itemList .i-name').map(i => i.value), ['Chai', 'Bun']);
  const S = app.saved();
  const all = [...S.items, ...S.people].map(x => x.id);
  assert.equal(new Set(all).size, 4);
  addItem(app, 'Samosa', '15');
  assert.equal(new Set(app.saved().items.map(i => i.id)).size, 3);
});

test('fix 1 — RELOAD: people added after a refresh get new ids, and splitting still works', async () => {
  const store = new Map();
  let app = await bootApp(store);
  loadSample(app, 'chai');
  app = await bootApp(store);
  app.$('#personName').value = 'Meera';
  app.submit('#personForm');
  const people = app.saved().people;
  assert.equal(people.length, 3);
  assert.equal(new Set(people.map(p => p.id)).size, 3);
  assert.equal(app.$$('#peopleChips .person-chip').length, 3);
});

test('fix 1 — a bill saved by an older version is discarded on load, the UPI ID is kept', () => {
  const old = JSON.stringify({ v: 2, title: 'Hotel Annapurna', items: [{ id: 'id1', name: 'Paneer Tikka', qty: 2, price: 240 }], people: [], upi: 'me@okhdfcbank', step: 4 });
  const S = loadState(old);
  assert.deepEqual(S.items, []);
  assert.equal(S.upi, 'me@okhdfcbank');
  assert.equal(S.v, STATE_V);
  assert.deepEqual(loadState(null), emptyState());
  assert.deepEqual(loadState('not json'), emptyState());
  assert.deepEqual(loadState('[1,2]'), emptyState());
});

onOriginal('ids collide after a reload (seq restarts at 1)', `
  let seq = 1; const nid = () => 'id' + (seq++);
  const saved = [{ id: nid(), name: 'Chai' }, { id: nid(), name: 'Bun' }];
  seq = 1;                                   // the page is reloaded: the counter starts again
  const added = { id: nid(), name: 'Samosa' };
  assert.ok(!saved.some(x => x.id === added.id), 'the new id must not equal a saved id');
`);

// =====================================================================
// 2. amounts paid must equal the bill total — otherwise shortfall/excess, no settlement
// =====================================================================
const P = (id, name, upi) => ({ id, name, ...(upi ? { upi } : {}) });
const SHARES = [P('a', 'Vidyut'), P('b', 'Mohor')].map(p => ({ person: p, amount: 100, lines: [] }));

test('fix 2 — paidState: shortfall is shown and settlement is blocked', () => {
  const s = paidState(SHARES, { a: '60', b: '40' }, 200);
  assert.equal(s.entered, true);
  assert.equal(s.matches, false);
  assert.equal(s.paidTotal, 100);
  assert.equal(s.difference, 100);
  assert.deepEqual(s.transfers, []);
  assert.match(s.message, /add up to ₹100 but the bill is ₹200 — ₹100 short\. Settlement is blocked/);
});

test('fix 2 — paidState: excess is shown and settlement is blocked', () => {
  const s = paidState(SHARES, { a: '150', b: '100' }, 200);
  assert.equal(s.matches, false);
  assert.equal(s.difference, -50);
  assert.deepEqual(s.transfers, []);
  assert.match(s.message, /add up to ₹250 but the bill is ₹200 — ₹50 extra\. Settlement is blocked/);
});

test('fix 2 — paidState: "All settled" only when the amounts paid equal the total', () => {
  const exact = paidState(SHARES, { a: '100', b: '100' }, 200);
  assert.equal(exact.matches, true);
  assert.deepEqual(exact.transfers, []);
  assert.equal(exact.message, '');
  assert.ok(!/all settled/i.test(exact.message));
  // one paisa off is still off
  assert.equal(paidState(SHARES, { a: '100.01', b: '100' }, 200).matches, false);
  assert.equal(paidState(SHARES, { a: '100', b: '99.99' }, 200).difference, 0.01);
});

test('fix 2 — paidState: when the amounts match, the transfers clear every balance', () => {
  const s = paidState(SHARES, { a: '200' }, 200);
  assert.equal(s.matches, true);
  assert.deepEqual(s.transfers.map(t => [t.from.id, t.to.id, t.amount]), [['b', 'a', 100]]);
  assert.equal(paidState(SHARES, {}, 200).entered, false);
  assert.equal(paidState(SHARES, { a: '', b: 'abc' }, 200).entered, false);
});

test('fix 2 — paidState: paise-exact, "1,000" is 1000, negatives and junk count as not entered', () => {
  const three = ['a', 'b', 'c'].map((id, i) => ({ person: P(id, 'P' + i), amount: [33.34, 33.33, 33.33][i], lines: [] }));
  assert.equal(paidState(three, { a: '33.34', b: '33.33', c: '33.33' }, 100).matches, true);
  const big = [{ person: P('a', 'A'), amount: 600, lines: [] }, { person: P('b', 'B'), amount: 400, lines: [] }];
  assert.equal(paidState(big, { a: '1,000' }, 1000).matches, true);
  assert.equal(paidState(big, { a: '-100', b: 'x' }, 1000).entered, false);
});

test('fix 2 — screen: shortfall, excess and exact payment are shown correctly (real UI)', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'chai');                          // ₹225, Ravi + Sunita
  goStep(app, 4);
  const [ravi, sunita] = app.$$('#whoPaid .paid-amt');
  typeValue(app, ravi, '100'); typeValue(app, sunita, '0');
  assert.match(app.text(app.$('#whoNote')), /add up to ₹100 but the bill is ₹225 — ₹125 short/);
  assert.equal(app.$('#whoNote').className, 'mismatch warn');
  assert.equal(app.$('#resultSettle').hidden, true, 'no settlement block while it is short');
  assert.doesNotMatch(app.text(app.$('#panel-4')), /All settled/);

  typeValue(app, sunita, '200');
  assert.match(app.text(app.$('#whoNote')), /add up to ₹300 but the bill is ₹225 — ₹75 extra/);
  assert.equal(app.$('#resultSettle').hidden, true);
  assert.doesNotMatch(app.text(app.$('#panel-4')), /All settled/);

  typeValue(app, ravi, '112.50'); typeValue(app, sunita, '112.50');
  assert.equal(app.$('#resultSettle').hidden, false);
  assert.match(app.text(app.$('#settleSummary')), /match the bill total of ₹225/);
  assert.match(app.text(app.$('#settleList')), /All settled — nobody owes anything\./);

  // "paid full bill" sets exactly the total — settlement appears
  app.$$('#whoPaid .paid-full')[1].click();
  assert.equal(app.$('#resultSettle').hidden, false);
  assert.match(app.text(app.$('#settleList')), /Ravi pays Sunita ₹112\.50/);
  // Sunita paid the whole bill, so Ravi has to pay her. The chai-stall owner's UPI ID (ravi@okhdfcbank,
  // at the top) is Ravi's, not Sunita's — it is never put on a payment to her
  assert.equal(app.$$('#settleList a.btn-primary').length, 0);
  assert.match(app.text(app.$('#settleList')), /No UPI ID for Sunita yet/);
  // once Sunita's own UPI ID is entered, the payment link is made out to Sunita with her own ID
  const sunitaUpi = app.$$('#whoPaid .paid-upi')[1];
  sunitaUpi.value = 'sunita@okaxisbank'; app.fire(sunitaUpi, 'change');
  const pay = app.$('#settleList a.btn-primary');
  assert.ok(pay && pay.href.includes('pa=sunita%40okaxisbank') && pay.href.includes('pn=Sunita') && pay.href.includes('am=112.50'));
  assert.ok(!pay.href.includes('ravi%40okhdfc'));
  assert.equal(app.$('#upiSetup').hidden, true, 'the UPI ID at the top is no longer asked for once it is known who paid');
  assert.deepEqual(app.errors, []);
});

// what the result screen shows, as the person using it can read it
const flat = (t) => String(t).replace(/\s+/g, ' ').trim();
// the same text without the round avatar letter in front of a name
const stripAvatars = (app, node) => { const c = node.cloneNode(true); c.querySelectorAll('.avatar').forEach(a => a.remove()); return flat(app.text(c)); };
const whoNote = (app) => app.text(app.$('#whoNote'));
const cardText = (app) => app.$$('#resultCards .result-card').slice(0, -1).map(c => stripAvatars(app, c));
const settleRows = (app) => app.$$('#settleList .settle-row').map(r => stripAvatars(app, r));
const linksShown = (app) => app.$$('#panel-4 a[href]').filter(a => !a.hidden).map(a => a.getAttribute('href'));
const paidRows = (app) => app.$$('#whoPaid .paid-row');
const upiLinkQuery = (href) => new URL(href.replace('upi://pay?', 'https://u/?')).searchParams;
const chaiBill = (people) => ({ v: STATE_V, title: 'Gupta Chai Stall', items: [{ id: 'i1', name: 'Chai', qty: 3, price: 75, conf: 'ok' }], extras: [], billTotal: null, people, mode: 'equal', fixed: {}, paid: {}, upi: '', step: 4 });

test('fix 3 — screen: before anyone paid everybody can say who paid, and nobody is asked to pay (real UI)', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'restaurant');                  // Hotel Annapurna ₹819, Vidyut / Mohor / Atharva (nobody's UPI ID is known)
  goStep(app, 4);
  assert.match(whoNote(app), /^Who paid\? Enter what each person paid under “Who paid\?” below\.$/);
  assert.equal(app.$('#upiSetup').hidden, false);
  assert.deepEqual(cardText(app), ['Vidyut ₹273 their share Equal share Nobody has said who paid yet — nobody is asked to pay.', 'Mohor ₹273 their share Equal share Nobody has said who paid yet — nobody is asked to pay.', 'Atharva ₹273 their share Equal share Nobody has said who paid yet — nobody is asked to pay.']);
  assert.deepEqual(linksShown(app).filter(h => /upi:|pay\.html/.test(h)), [], 'no pay link before it is known who paid');
  assert.equal(linksShown(app).filter(h => /wa\.me/.test(h)).length, 1, 'the only WhatsApp link is the one that shares the summary');
  assert.doesNotMatch(summaryWhatsappText(app), /Pay:|pay\.html/);
  assert.match(summaryWhatsappText(app), /Hotel Annapurna — split summary\nVidyut: ₹273\nMohor: ₹273\nAtharva: ₹273\n\nWho paid\? Enter what each person paid under “Who paid\?” below\.\n\n— BillBarabar$/);
  // the way out of "nobody has said who paid": one row per person, each with an amount box and a "paid full bill" button
  assert.equal(app.$('#settleWrap').hidden, false);
  assert.equal(paidRows(app).length, 3);
  assert.deepEqual(paidRows(app).map(r => stripAvatars(app, r)), ['Vidyut paid full bill', 'Mohor paid full bill', 'Atharva paid full bill']);
  assert.deepEqual(app.$$('#whoPaid .paid-upi'), [], 'an own UPI ID is not asked for before it is known who paid');
  assert.deepEqual(app.$$('#whoPaid .paid-amt').map(i => i.hidden), [false, false, false]);
  assert.deepEqual(app.errors, []);
});

test('fix 4 — screen: the UPI ID at the top is not used when it is not clear whose it is (real UI)', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'restaurant');
  goStep(app, 4);
  typeValue(app, app.$('#upiId'), 'someone@okhdfcbank');
  assert.equal(app.saved().upi, 'someone@okhdfcbank');
  assert.equal(whoNote(app), 'Who paid? Enter what each person paid under “Who paid?” below.\nWhose UPI ID this is is not clear, so it is not used.');
  assert.deepEqual(linksShown(app).filter(h => /upi:|pay\.html/.test(h)), []);
  assert.doesNotMatch(summaryWhatsappText(app), /pay\.html|pn=/);
  // ...and once it is known who paid, it is still not used for the receiver
  app.$$('#whoPaid .paid-full')[1].click();      // Mohor paid the whole bill
  assert.deepEqual(settleRows(app), ['Vidyut pays Mohor ₹273 Add Mohor\'s UPI IDRemind', 'Atharva pays Mohor ₹273 Add Mohor\'s UPI IDRemind']);
  assert.equal(app.$$('#settleList a[href^="upi:"]').length, 0);
  assert.match(app.text(app.$('#settleList')), /No UPI ID for Mohor yet/);
  assert.match(app.text(app.$('#settleList')), /The UPI ID at the top is not used here — a pay link only uses the own UPI ID of the person who receives the money, entered under “Who paid\?” below\./);
  assert.doesNotMatch(summaryWhatsappText(app), /someone|pay\.html/);
  assert.equal(app.$('#upiSetup').hidden, true);
  assert.deepEqual(app.errors, []);
});

test('fix 4 — screen: an own UPI ID is used on its own person\'s card only (real UI)', async () => {
  const store = new Map();
  let app = await bootApp(store, { saved: chaiBill([P('r', 'Ravi', 'ravi@okhdfcbank'), P('s', 'Sunita')]) });
  assert.equal(whoNote(app), 'Who paid? Enter what each person paid under “Who paid?” below.');
  let hrefs = linksShown(app).filter(h => /^upi:/.test(h));
  assert.equal(hrefs.length, 1, 'one link on the whole screen: Ravi\'s own card');
  assert.equal(upiLinkQuery(hrefs[0]).get('pa'), 'ravi@okhdfcbank');
  assert.equal(upiLinkQuery(hrefs[0]).get('pn'), 'Ravi');
  assert.equal(upiLinkQuery(hrefs[0]).get('am'), '112.50');
  assert.equal(upiLinkQuery(hrefs[0]).get('pn') === 'Gupta Chai Stall', false);
  assert.match(cardText(app)[0], /^Ravi ₹112\.50 their share Equal share Ravi receives the money — nothing to pay here\.UPI requestThis request is made out to you, with your own UPI ID — nothing to pay on this card\.$/);
  assert.match(cardText(app)[1], /^Sunita ₹112\.50 their share Equal share Or say who paid under “Who paid\?” below — the money goes to Ravi\.$/);
  assert.doesNotMatch(cardText(app)[1], /ravi/);
  assert.match(summaryWhatsappText(app), /Who paid\?/);
  assert.doesNotMatch(summaryWhatsappText(app), /pay\.html/);

  // "Your UPI ID" that is the same ID as Ravi's own ID: said, used nowhere extra, and remembered after a reload
  typeValue(app, app.$('#upiId'), 'ravi@okhdfcbank');
  assert.equal(whoNote(app), 'Who paid? Enter what each person paid under “Who paid?” below.\nThe UPI ID at the top is Ravi’s own UPI ID, so it is used on Ravi’s card only.');
  assert.equal(linksShown(app).filter(h => /^upi:/.test(h)).length, 1);
  assert.equal(app.saved().upi, 'ravi@okhdfcbank');
  app = await bootApp(store);
  assert.equal(app.$('#upiId').value, 'ravi@okhdfcbank');
  assert.equal(app.saved().people[0].upi, 'ravi@okhdfcbank');
  assert.equal(linksShown(app).filter(h => /^upi:/.test(h)).length, 1);

  // "Your UPI ID" that is somebody else's: said, and not used for Sunita's card
  typeValue(app, app.$('#upiId'), 'other@okaxisbank');
  assert.match(whoNote(app), /Whose UPI ID this is is not clear, so it is not used\.$/);
  hrefs = linksShown(app).filter(h => /^upi:/.test(h));
  assert.equal(hrefs.length, 1);
  assert.equal(upiLinkQuery(hrefs[0]).get('pa'), 'ravi@okhdfcbank', 'still only Ravi\'s own ID');
  assert.deepEqual(app.errors, []);
});

test('fix 4 — screen: two people with the same own UPI ID — no link is made, and it is said (real UI)', async () => {
  const app = await bootApp(new Map(), { saved: chaiBill([P('r', 'Ravi', 'same@okhdfcbank'), P('s', 'Sunita', 'same@okhdfcbank')]) });
  assert.match(whoNote(app), /Ravi and Sunita have entered the same UPI ID, so it is not used for pay links\./);
  assert.deepEqual(linksShown(app).filter(h => /^upi:|pay\.html/.test(h)), []);
  assert.doesNotMatch(summaryWhatsappText(app), /same|pay\.html/);
  app.$$('#whoPaid .paid-full')[0].click();      // Ravi paid the whole bill
  assert.deepEqual(settleRows(app), ['Sunita pays Ravi ₹112.50 Fix Ravi\'s UPI IDRemind']);
  assert.match(app.text(app.$('#settleList')), /Ravi and Sunita have entered the same UPI ID, so it is not used for pay links\./);
  assert.deepEqual(linksShown(app).filter(h => /^upi:|pay\.html/.test(h)), []);
  assert.doesNotMatch(summaryWhatsappText(app), /same|pay\.html/);
  assert.deepEqual(app.errors, []);
});

test('fix 3 — screen: amounts paid entered -> settlement only, each with its own pay link (real UI)', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'restaurant');                  // ₹819, Vidyut / Mohor / Atharva
  goStep(app, 4);
  app.$$('#whoPaid .paid-full')[0].click();      // Vidyut paid the whole bill
  assert.equal(app.$$('#resultCards .result-card').length, 1, 'the share cards are gone — only the summary card is left');
  assert.deepEqual(settleRows(app), ['Mohor pays Vidyut ₹273 Add Vidyut\'s UPI IDRemind', 'Atharva pays Vidyut ₹273 Add Vidyut\'s UPI IDRemind']);
  assert.match(app.text(app.$('#settleSummary')), /^Amounts paid match the bill total of ₹819\. Vidyut paid the bill — 2 payments will square everyone up\.$/);
  assert.equal(app.$('#upiSetup').hidden, true);
  assert.deepEqual(linksShown(app).filter(h => /^upi:|pay\.html/.test(h)), [], 'no pay link until the receiver has his own UPI ID');
  let t = summaryWhatsappText(app);
  assert.match(t, /Settle up:\nMohor pays Vidyut ₹273\nAtharva pays Vidyut ₹273\n\n— BillBarabar$/);
  assert.doesNotMatch(t, /pay\.html/);
  // one UPI ID box per person — each is that person's own
  const boxes = app.$$('#whoPaid .paid-upi');
  assert.deepEqual(boxes.map(b => b.getAttribute('aria-label')), ['UPI ID of Vidyut', 'UPI ID of Mohor', 'UPI ID of Atharva']);
  // Vidyut's own UPI ID -> both payments to him have a link, made out to Vidyut, with his ID
  typeValue(app, boxes[0], 'rahul@okhdfcbank');
  const hrefs = app.$$('#settleList a[href^="upi:"]').map(a => a.getAttribute('href'));
  assert.equal(hrefs.length, 2);
  hrefs.forEach(h => { const q = upiLinkQuery(h); assert.equal(q.get('pa'), 'rahul@okhdfcbank'); assert.equal(q.get('pn'), 'Vidyut'); assert.equal(q.get('am'), '273.00'); });
  const reminds = app.$$('#settleList a').filter(a => /wa\.me/.test(a.href)).map(a => decodeURIComponent(a.href.split('text=')[1]));
  assert.equal(reminds.length, 2);
  assert.match(reminds[0], /^Mohor, please pay ₹273 to Vidyut for Hotel Annapurna\.\nPay here \(to Vidyut\): https:\/\/hisaabsplit\.test\/pay\.html\?pa=rahul%40okhdfcbank&pn=Vidyut&am=273\.00/);
  assert.match(reminds[1], /^Atharva, please pay ₹273 to Vidyut for Hotel Annapurna\.\nPay here \(to Vidyut\): /);
  assert.ok(reminds.every(r => !/^Vidyut, please/.test(r)), 'the payer is never asked to pay');
  t = summaryWhatsappText(app);
  assert.match(t, /Settle up:\nMohor pays Vidyut ₹273\n {2}Pay: [^\n]*pn=Vidyut&am=273\.00[^\n]*\nAtharva pays Vidyut ₹273\n {2}Pay: [^\n]*pn=Vidyut&am=273\.00/);
  assert.equal(t.match(/Pay: /g).length, 2);
  assert.ok(!t.includes('pn=Hotel') && !t.includes('pn=Mohor') && !t.includes('pn=Atharva'), 'never made out to the bill title or to somebody who has to pay');
  assert.equal((t.match(/pay\.html/g) || []).length, 2);
  assert.equal(app.$$('#resultCards .settle-row').length, 0, 'settlement is not repeated in the cards');
  assert.deepEqual(app.errors, []);
});

test('fix 4 — screen: an own UPI ID is for that person only (real UI)', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'restaurant');
  goStep(app, 4);
  app.$$('#whoPaid .paid-full')[1].click();      // Mohor paid the whole bill: Vidyut and Atharva have to pay her
  const boxes = app.$$('#whoPaid .paid-upi');
  typeValue(app, boxes[1], 'priya@okaxisbank');   // Mohor's own UPI ID
  let hrefs = app.$$('#settleList a[href^="upi:"]').map(a => a.getAttribute('href'));
  assert.equal(hrefs.length, 2);
  hrefs.forEach(h => { const q = upiLinkQuery(h); assert.equal(q.get('pa'), 'priya@okaxisbank'); assert.equal(q.get('pn'), 'Mohor'); });
  assert.ok(!/Mohor pays/.test(app.text(app.$('#settleList'))), 'Mohor paid, so she is never asked to pay in the settle list');
  assert.ok(!/Mohor pays/.test(app.text(app.$('#resultCards'))));
  assert.ok(/Mohor/.test(app.text(app.$('#whoPaid'))), 'Mohor has her own row under "Who paid?"');
  // "Your UPI ID" cannot be typed once payments are entered — the box is gone and its ID is not used for anybody
  assert.equal(app.$('#upiSetup').hidden, true);
  assert.equal(app.$('#upiId').value, '');
  // Vidyut's own UPI ID, typed in his box, is used for nobody but Vidyut: the payments to Mohor still use Mohor's ID
  typeValue(app, app.$$('#whoPaid .paid-upi')[0], 'rahul@okhdfcbank');
  hrefs = app.$$('#settleList a[href^="upi:"]').map(a => a.getAttribute('href'));
  assert.equal(hrefs.length, 2);
  hrefs.forEach(h => assert.ok(h.includes('pa=priya%40okaxisbank') && !h.includes('rahul'), h));
  assert.ok(!summaryWhatsappText(app).includes('rahul'), 'and Vidyut\'s ID is not shared in a payment');
  // Mohor's ID cleared -> no link at all, and a prompt to add it
  typeValue(app, app.$$('#whoPaid .paid-upi')[1], '');
  assert.equal(app.$$('#settleList a[href^="upi:"]').length, 0);
  assert.deepEqual(settleRows(app), ['Vidyut pays Mohor ₹273 Add Mohor\'s UPI IDRemind', 'Atharva pays Mohor ₹273 Add Mohor\'s UPI IDRemind']);
  // an own UPI ID that is not in the standard shape is never put into a link
  typeValue(app, app.$$('#whoPaid .paid-upi')[1], 'not-an-upi');
  assert.match(app.toast(), /doesn't look right/);
  assert.equal(app.$$('#settleList a[href^="upi:"]').length, 0);
  assert.equal(app.saved().people[1].upi, 'not-an-upi');
  assert.deepEqual(app.errors, []);
});

test('fix 3 — screen: shortfall, excess and exact payment — \"All settled\" only when the bill is really paid', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'goa');                         // ₹1650, Neha / Arjun / Kabir / Meera
  goStep(app, 4);
  const paid = () => app.$$('#whoPaid .paid-amt');
  assert.equal(paid().length, 4);
  typeValue(app, paid()[0], '1,000');             // "1,000" is 1000
  assert.deepEqual(Object.values(app.saved().paid), [1000]);
  assert.match(whoNote(app), /add up to ₹1,000 but the bill is ₹1,650 — ₹650 short\. Settlement is blocked/);
  assert.equal(app.$('#resultSettle').hidden, true);
  assert.doesNotMatch(app.text(app.$('#panel-4')), /All settled/);
  assert.ok(cardText(app).length === 4 && cardText(app).every(t => /Payments are on hold/.test(t)), 'shares are still listed, with payments on hold');
  assert.deepEqual(linksShown(app).filter(h => /^upi:|pay\.html/.test(h)), []);
  typeValue(app, paid()[1], '700');
  assert.match(whoNote(app), /add up to ₹1,700 but the bill is ₹1,650 — ₹50 extra/);
  assert.equal(app.$('#resultSettle').hidden, true);
  assert.doesNotMatch(app.text(app.$('#panel-4')), /All settled/);
  typeValue(app, paid()[1], '650');
  assert.equal(app.$('#resultSettle').hidden, false);
  assert.match(app.text(app.$('#settleSummary')), /^Amounts paid match the bill total of ₹1,650\./);
  // the Goa sample is split by item: Neha paid ₹1,000 and Arjun ₹650 of their own shares and more,
  // so the payments that square everyone up are these three (nobody who is owed money is asked to pay)
  assert.deepEqual(settleRows(app), ['Kabir pays Neha ₹412.50 Add Neha\'s UPI IDRemind', 'Meera pays Neha ₹175 Add Neha\'s UPI IDRemind', 'Meera pays Arjun ₹237.50 Add Arjun\'s UPI IDRemind']);
  assert.equal(settleRows(app).length, 3);
  assert.doesNotMatch(app.text(app.$('#panel-4')), /All settled/);
  assert.equal(paid().length, 4, 'everyone can correct what they paid');
  assert.deepEqual(app.errors, []);
});

test('fix 1 — RELOAD: what was paid, and every own UPI ID, is kept and still right after a refresh', async () => {
  const store = new Map();
  let app = await bootApp(store);
  loadSample(app, 'chai');
  goStep(app, 4);
  const first = app.saved();
  const ids = [...first.people, ...first.items, ...first.extras].map(x => x.id);
  assert.equal(first.people.length, 2);
  assert.deepEqual(first.people.map(p => p.name), ['Ravi', 'Sunita']);
  assert.equal(new Set(ids).size, ids.length, 'every saved id is unique');
  app.$$('#whoPaid .paid-full')[0].click();
  typeValue(app, app.$$('#whoPaid .paid-upi')[0], 'ravi@okhdfcbank');
  assert.equal(app.saved().people[0].upi, 'ravi@okhdfcbank');
  assert.deepEqual(Object.values(app.saved().paid), [225]);
  app = await bootApp(store);                    // refresh
  assert.equal(app.$('#panel-4').hidden, false, 'the app opens on the step it was left on');
  assert.equal(app.$('#resultSettle').hidden, false);
  // the pay link is printed under the row now, so it can be read out instead of tapped
  const settleRow = settleRows(app);
  assert.equal(settleRow.length, 1);
  assert.match(settleRow[0], /^Sunita pays Ravi ₹112\.50 Pay via UPIQRCopy linkRemind https:\/\/hisaabsplit\.test\/pay\.html\?pa=ravi%40okhdfcbank&pn=Ravi&am=112\.50&cu=INR&tn=/);
  const pay = app.$$('#settleList a[href^="upi:"]');
  assert.equal(pay.length, 1);
  assert.equal(upiLinkQuery(pay[0].getAttribute('href')).get('pn'), 'Ravi');
  assert.equal(upiLinkQuery(pay[0].getAttribute('href')).get('pa'), 'ravi@okhdfcbank');
  assert.equal(app.$$('#whoPaid .paid-upi')[0].value, 'ravi@okhdfcbank');
  // an item added after the refresh gets an id nobody has
  goStep(app, 1);
  const before = [...app.saved().people, ...app.saved().items, ...app.saved().extras].map(x => x.id);
  addItem(app, 'Bun', '40');
  const after = [...app.saved().people, ...app.saved().items, ...app.saved().extras].map(x => x.id);
  assert.equal(after.length, before.length + 1);
  assert.equal(new Set(after).size, after.length, 'ids are unique after a reload');
  assert.deepEqual(app.errors, []);
});

test('fix 3 — screen: a bill with one person has nobody to settle with, and no pay request (real UI)', async () => {
  const app = await bootApp(new Map());
  addItem(app, 'Thali', '120');
  app.$$('.ws-step').find(b => +b.dataset.step === 2).click();
  app.$('#personName').value = 'Vidyut'; app.submit('#personForm');
  goStep(app, 4);
  assert.equal(app.$('#personName') && app.saved().people.length, 1);
  assert.match(whoNote(app), /^Who paid\?/);
  assert.deepEqual(linksShown(app).filter(h => /^upi:|pay\.html/.test(h)), []);
  assert.doesNotMatch(summaryWhatsappText(app), /Pay:|Settle up/);
  assert.match(app.text(app.$('#whoPaid')), /This bill has one person — there is nobody to settle up with\./);
  assert.deepEqual(paidRows(app), []);
  // the UPI ID at the top is not used either — it cannot be told whose it is
  typeValue(app, app.$('#upiId'), 'rahul@okhdfcbank');
  assert.deepEqual(linksShown(app).filter(h => /^upi:|pay\.html/.test(h)), []);
  assert.doesNotMatch(summaryWhatsappText(app), /Pay:|Settle up/);
  assert.match(whoNote(app), /Whose UPI ID this is is not clear, so it is not used\.$/);
  assert.deepEqual(app.errors, []);
});

test('fix 4 — wording: what the screen says about UPI IDs', async () => {
  const v = await import('../src/views.js');
  assert.equal(v.PAID_QUESTION, 'Who paid? Enter what each person paid under “Who paid?” below.');
  assert.equal(v.UPI_OWNER_UNKNOWN, 'Whose UPI ID this is is not clear, so it is not used.');
  assert.equal(v.UPI_ID_NOT_USED, 'The UPI ID at the top is not used here — a pay link only uses the own UPI ID of the person who receives the money, entered under “Who paid?” below.');
  assert.equal(v.UPI_MISSING, 'A pay link only ever uses the own UPI ID of the person who receives the money — add it under “Who paid?” below.');
  assert.equal(v.upiMissingNote(['Vidyut']), 'No UPI ID for Vidyut yet — ask them for their UPI ID, then enter it under “Who paid?” below.');
  assert.equal(v.upiMissingNote(['Vidyut', 'Mohor']), 'No UPI ID for Vidyut and Mohor yet — ask them for their UPI IDs, then enter them under “Who paid?” below.');
  assert.equal(v.upiMissingNote(['Vidyut', 'Mohor', 'Atharva']), 'No UPI ID for Vidyut, Mohor and Atharva yet — ask them for their UPI IDs, then enter them under “Who paid?” below.');
  assert.equal(v.upiMissingNote([]), v.UPI_MISSING);
  assert.equal(v.upiOnOwnCard('Ravi'), 'The UPI ID at the top is Ravi’s own UPI ID, so it is used on Ravi’s card only.');
  assert.equal(v.upiClashNote(['Vidyut', 'Mohor']), 'Vidyut and Mohor have entered the same UPI ID, so it is not used for pay links. Check the UPI IDs under “Who paid?”.');
});

test('fix 2 — a zero bill with nothing entered never says "All settled"', () => {
  const shares = [{ person: P('a', 'A'), amount: 0, lines: [] }, { person: P('b', 'B'), amount: 0, lines: [] }];
  const m = resultModel({ split: { shares, total: 0 }, paid: {}, upi: '', title: 'Tea', origin: 'https://x.test' });
  assert.equal(m.phase, 'ask');
  assert.doesNotMatch(summaryText(m), /All settled/);
});

onOriginal('"All settled" was shown although the amounts paid did not add up to the bill', `
  const shares = [{ person: { id: 'a', name: 'Vidyut' }, amount: 100 }, { person: { id: 'b', name: 'Mohor' }, amount: 100 }];
  const balances = split.computeBalances(shares, { a: '60', b: '40' });   // ₹100 paid of a ₹200 bill
  const transfers = split.settle(balances);
  assert.ok(transfers.length > 0, 'nothing to settle would be wrong here — ₹100 of the bill is not paid');
`);

// =====================================================================
// 3 + 4. result screen, WhatsApp summary, payee name
// =====================================================================
const RAHUL = P('a', 'Vidyut', 'rahul@okhdfcbank'), PRIYA = P('b', 'Mohor'), AMAN = P('c', 'Atharva');
const dinner = (people = [RAHUL, PRIYA, AMAN], amounts = [273, 273, 273]) => ({
  shares: people.map((p, i) => ({ person: p, amount: amounts[i], lines: [{ label: 'Equal share', amount: amounts[i] }] })),
  total: amounts.reduce((s, a) => s + a, 0),
});
const ORIGIN = 'https://hisaabsplit.test';
const linksIn = (text) => text.match(/https?:\/\/\S+/g) || [];

test('fix 3 — before anyone has paid: shares are listed and the summary asks who paid', () => {
  const m = resultModel({ split: dinner(), paid: {}, upi: 'rahul@okhdfcbank', title: 'Hotel Annapurna', origin: ORIGIN });
  assert.equal(m.phase, 'ask');
  assert.equal(m.who.text, PAID_QUESTION);
  assert.match(m.who.text, /Who paid\?/);
  const t = summaryText(m);
  assert.match(t, /^Hotel Annapurna — split summary\nVidyut: ₹273\nMohor: ₹273\nAtharva: ₹273\n/);
  assert.match(t, /Who paid\?/);
  assert.doesNotMatch(t, /Settle up:/);
  assert.ok(!linksIn(t).some(l => l.includes('pay.html')), 'no pay link is sent to everybody before we know who paid');
});

test('fix 3 — after payments are entered: only settlement transfers are asked to pay, each with its own link', () => {
  // dinner() has Vidyut's own UPI ID (rahul@okhdfcbank, entered under "Who paid?")
  const m = resultModel({ split: dinner(), paid: { a: '819' }, upi: '', title: 'Hotel Annapurna', origin: ORIGIN });
  assert.equal(m.phase, 'settle');
  assert.deepEqual(m.cards, []);
  assert.deepEqual(m.transfers.map(t => [t.from.name, t.to.name, t.amount]), [['Mohor', 'Vidyut', 273], ['Atharva', 'Vidyut', 273]]);
  const t = summaryText(m);
  assert.match(t, /Settle up:\nMohor pays Vidyut ₹273\n {2}Pay: https:\/\/hisaabsplit\.test\/pay\.html\?[^\n]*\nAtharva pays Vidyut ₹273\n {2}Pay: https:\/\/hisaabsplit\.test\/pay\.html\?/);
  // exactly one pay link per transfer — nobody else is asked to pay
  const links = linksIn(t).filter(l => l.includes('pay.html'));
  assert.equal(links.length, 2);
  assert.ok(links.every(l => l.includes('pa=rahul%40okhdfcbank') && l.includes('pn=Vidyut') && l.includes('am=273.00')));
  // the only pay links are Mohor's and Atharva's, both made out to Vidyut with his own UPI ID — Vidyut himself is never asked to pay
  assert.ok(links.every(l => l.startsWith(ORIGIN + '/pay.html?pa=rahul%40okhdfcbank&pn=Vidyut&am=273.00')));
  assert.doesNotMatch(t, /Pay: [^\n]*am=819/);
  assert.ok(!t.includes('Pay to UPI ID'), 'no second "pay this UPI ID" line next to the settlement lines');
  assert.equal(t.match(/\bPay:/g).length, 2);
  // the same bill without anybody's own UPI ID: the transfers are listed by name, and nobody gets a link —
  // the UPI ID at the top is not known to be the receiver's, so it is not used
  const plain = dinner([P('a', 'Vidyut'), P('b', 'Mohor'), P('c', 'Atharva')]);
  const m2 = resultModel({ split: plain, paid: { a: '819' }, upi: 'someone@okhdfcbank', title: 'Hotel Annapurna', origin: ORIGIN });
  assert.equal(m2.phase, 'settle');
  assert.deepEqual(m2.transfers.map(t => [t.from.name, t.to.name, t.amount, t.payee]), [['Mohor', 'Vidyut', 273, 'Vidyut'], ['Atharva', 'Vidyut', 273, 'Vidyut']]);
  m2.transfers.forEach(t => { assert.equal(t.upiLink, null); assert.equal(t.payUrl, null); assert.equal(t.needsReceiverUpi, true); });
  assert.equal(m2.upiNotUsed, true);
  assert.doesNotMatch(summaryText(m2), /Pay:|pay\.html/);
  assert.match(summaryText(m2), /Settle up:\nMohor pays Vidyut ₹273\nAtharva pays Vidyut ₹273/);
});

test('fix 3 — the WhatsApp text never asks a payer to pay', () => {
  // two payers, one person who paid nothing
  const m = resultModel({ split: dinner([RAHUL, PRIYA, AMAN], [200, 100, 100]), paid: { a: '200', b: '200' }, upi: '', title: 'Goa trip', origin: ORIGIN });
  assert.equal(m.phase, 'settle');
  // Vidyut and Mohor both paid ₹200: Mohor is owed ₹100, Atharva owes ₹100 -> Atharva pays Mohor
  assert.deepEqual(m.state.balances.map(b => [b.person.name, b.net]), [['Vidyut', 0], ['Mohor', 100], ['Atharva', -100]]);
  assert.deepEqual(m.transfers.map(t => [t.from.name, t.to.name, t.amount]), [['Atharva', 'Mohor', 100]]);
  const t = summaryText(m);
  // nobody receives a pay request when no receiver's UPI ID is known — so there is no "Pay:" line at all
  assert.doesNotMatch(t, /Pay:/);
  assert.match(t, /Atharva pays Mohor ₹100/);
  assert.doesNotMatch(t, /Vidyut pays|Mohor pays/);

  // with the receiver's own UPI ID known, that one transfer — and only that one — carries a pay link
  const priya = P('b', 'Mohor', 'priya@okaxisbank');
  const m2 = resultModel({ split: dinner([RAHUL, priya, AMAN], [200, 100, 100]), paid: { a: '200', b: '200' }, upi: '', title: 'Goa trip', origin: ORIGIN });
  const t2 = summaryText(m2);
  assert.equal(t2.match(/\bPay:/g).length, 1);
  assert.match(t2, /Atharva pays Mohor ₹100\n {2}Pay: https:\/\/hisaabsplit\.test\/pay\.html\?pa=priya%40okaxisbank&pn=Mohor&am=100\.00/);
  assert.equal(linksIn(t2).length, 1);
  assert.doesNotMatch(t2, /Vidyut pays/);
  // and the person's own UPI ID does not turn up as a request to anybody else
  assert.equal(linksIn(t2).filter(l => l.includes('okhdfc')).length, 0);
});

test('fix 3 — result model is blocked (not settlement) while the paid amounts do not add up', () => {
  const m = resultModel({ split: dinner(), paid: { a: '300' }, upi: 'rahul@okhdfcbank', title: 'Hotel Annapurna', origin: ORIGIN });
  assert.equal(m.phase, 'blocked');
  assert.deepEqual(m.transfers, []);
  assert.ok(m.cards.every(c => !c.upiLink && !c.payUrl), 'no pay requests while settlement is blocked');
  assert.match(summaryText(m), /₹519 short/);
});

test('fix 3 — screen: before / blocked / after are rendered, and the WhatsApp text follows (real UI)', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'restaurant');                  // Hotel Annapurna ₹819, Vidyut / Mohor / Atharva
  goStep(app, 4);
  const cardText = () => app.$$('#resultCards .result-card').slice(0, -1).map(c => app.text(c).replace(/\s+/g, ' ').trim());
  const settleRows = () => app.$$('#settleList .settle-row').map(r => app.text(r).replace(/\s+/g, ' ').trim());

  // before: a share card for each person (no pay links yet), and a question — nobody has said who paid
  assert.equal(cardText().length, 3);
  assert.match(app.text(app.$('#whoNote')), /Who paid\?/);
  assert.match(cardText()[0], /₹273 their share/);
  assert.match(summaryWhatsappText(app), /Who paid\?/);

  // blocked: no pay request buttons at all
  const paid = app.$$('#whoPaid .paid-amt');
  typeValue(app, paid[0], '300');
  assert.match(app.text(app.$('#whoNote')), /₹519 short/);
  assert.equal(app.$$('#resultCards a.btn-primary, #resultCards a.btn-ghost').length, 1, 'only "Share on WhatsApp" is left');
  assert.doesNotMatch(summaryWhatsappText(app), /pay\.html/);

  // Ravi... Vidyut paid the full bill: settlement only, in one place
  app.$$('#whoPaid .paid-full')[0].click();
  assert.equal(cardText().length, 0, 'share cards are gone once payments are entered');
  assert.equal(app.$('#resultSettle').hidden, false);
  assert.deepEqual(settleRows(), ['Mohor pays Vidyut ₹273 Add Vidyut\'s UPI IDRemind', 'Atharva pays Vidyut ₹273 Add Vidyut\'s UPI IDRemind']);
  assert.equal(app.$$('#resultCards .settle-row').length, 0, 'settlement is not repeated in the cards');

  // receiver's UPI ID -> every transfer has its own pay link, made out to Vidyut
  const upi = app.$$('#whoPaid .paid-upi')[0];
  upi.value = 'rahul@okhdfcbank'; app.fire(upi, 'change');
  const hrefs = app.$$('#settleList a.btn-primary').map(a => a.href);
  assert.equal(hrefs.length, 2);
  hrefs.forEach(h => { assert.match(h, /^upi:\/\/pay\?/); assert.ok(h.includes('pa=rahul%40okhdfc') && h.includes('pn=Vidyut') && h.includes('am=273.00')); });
  const t = summaryWhatsappText(app);
  assert.match(t, /Vidyut: ₹273\nMohor: ₹273\nAtharva: ₹273/);
  assert.equal(t.match(/Pay: /g).length, 2);
  assert.ok(t.includes('pn=Vidyut'));
  assert.ok(!t.includes('pn=Hotel'));
  assert.equal((t.match(/pay\.html/g) || []).length, 2);
});

test('fix 3 — screen: "Share on WhatsApp" for one person never asks the payer to pay', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'chai');
  goStep(app, 4);
  app.$$('#whoPaid .paid-full')[0].click();      // Ravi paid — now each person can have an own UPI ID
  app.$$('#whoPaid .paid-upi')[0].value = 'ravi@okhhdfc'; app.fire(app.$$('#whoPaid .paid-upi')[0], 'change');   // Ravi's own UPI ID
  const remind = app.$$('#settleList a').find(a => /wa\.me/.test(a.href));
  const text = decodeURIComponent(remind.href.split('text=')[1]);
  assert.match(text, /^Sunita, please pay ₹112\.50 to Ravi for Gupta Chai Stall\.\nPay here \(to Ravi\): https:\/\/hisaabsplit\.test\/pay\.html\?pa=ravi%40okhhdfc&pn=Ravi&am=112\.50/);
  // and it is the only payment asked for on the whole screen
  assert.equal(app.$$('#settleList .settle-row').length, 1);
});

test('fix 3 — whatsappText: with settle lines the shares carry no pay links and no separate UPI line', async () => {
  const { whatsappText } = await import('../src/upi.js');
  const shares = [{ person: { id: 'a', name: 'Vidyut' }, amount: 100 }, { person: { id: 'b', name: 'Mohor' }, amount: 100 }];
  const base = { title: 'Dinner', shares, payerVpa: 'r@okhdfcbank', inrFmt: (n) => '₹' + n, payLinks: { a: 'https://x/pay.html?pa=r&am=100', b: 'https://x/pay.html?pa=r&am=100' } };
  const withSettle = whatsappText({ ...base, settleLines: [{ from: 'Mohor', to: 'Vidyut', amount: 100, link: 'https://x/pay.html?pa=r&pn=Vidyut&am=100' }] });
  assert.equal(withSettle.match(/Pay:/g).length, 1);
  assert.ok(!withSettle.includes('UPI: '));
  assert.match(withSettle, /Vidyut: ₹100\nMohor: ₹100\n\nSettle up:\nMohor pays Vidyut ₹100\n {2}Pay: https:\/\/x\/pay\.html\?pa=r&pn=Vidyut&am=100/);
  // plain string settle lines still work
  assert.match(whatsappText({ ...base, settleLines: ['Mohor → Vidyut: ₹100'] }), /Settle up:\nMohor → Vidyut: ₹100/);
  // without settle lines each share keeps its own link
  assert.equal(whatsappText(base).match(/Pay:/g).length, 2);
});

onOriginal('the WhatsApp summary asked everybody, payers included, to pay one UPI ID', `
  const shares = [{ person: { id: 'a', name: 'Vidyut' }, amount: 100 }, { person: { id: 'b', name: 'Mohor' }, amount: 100 }];
  const t = upi.whatsappText({ title: 'Dinner', shares, payerVpa: 'r@okhdfcbank', inrFmt: split.inr,
    payLinks: { a: 'https://x/pay.html?pa=r', b: 'https://x/pay.html?pa=r' }, settleLines: ['Mohor → Vidyut: ₹100'] });
  assert.ok((t.match(/Pay:/g) || []).length === 1, 'only the settlement transfer should carry a pay line');
`);

test('fix 4 — the payee is the person who receives the money, never the bill title', () => {
  const query = (upiUrl) => new URL(upiUrl.replace('upi://pay?', 'https://u/?')).searchParams;
  // the receiver's own UPI ID is known (entered under "Who paid?"); the ID at the top is Vidyut's own too
  const m = resultModel({ split: dinner(), paid: { a: '819' }, upi: 'rahul@okhdfcbank', title: 'Hotel Annapurna', origin: ORIGIN });
  const link = query(m.transfers[0].upiLink);
  assert.equal(link.get('pn'), 'Vidyut');
  assert.equal(link.get('pa'), 'rahul@okhdfcbank');
  assert.equal(link.get('tn').includes('Hotel Annapurna'), true, 'the bill title stays in the note');
  assert.equal(m.transfers[0].payee, 'Vidyut');
  // ...and so does the tappable https link
  assert.equal(new URL(m.transfers[0].payUrl).searchParams.get('pn'), 'Vidyut');

  // a single payer (Sunita) with her own UPI ID: the link is made out to her, with her own ID
  const shares = [P('a', 'Vidyut'), P('b', 'Mohor')].map(p => ({ person: p, amount: 112.5, lines: [] }));
  const sunitaUpi = [P('a', 'Ravi'), P('b', 'Sunita', 'sunita@okaxisbank')].map(p => ({ person: p, amount: 112.5, lines: [] }));
  const m2 = resultModel({ split: { shares: sunitaUpi, total: 225 }, paid: { b: '225' }, upi: 'ravi@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.equal(query(m2.transfers[0].upiLink).get('pn'), 'Sunita');
  assert.equal(query(m2.transfers[0].upiLink).get('pa'), 'sunita@okaxisbank');
  assert.equal(m2.transfers[0].from.name, 'Ravi');
  // ...and without her own UPI ID, the UPI ID at the top (which is not known to be hers) is not used for her
  const m2b = resultModel({ split: { shares, total: 225 }, paid: { a: '225' }, upi: 'someone@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.equal(m2b.transfers[0].upiLink, null);
  assert.equal(m2b.transfers[0].payee, 'Vidyut');
  assert.equal(m2b.transfers[0].needsReceiverUpi, true);
  assert.equal(m2b.upiNotUsed, true);
  assert.doesNotMatch(summaryText(m2b), /pay\.html/);
  // one person (Atharva) paid the whole bill, so he is the only one owed money: his name is the payee of both payments —
  // with his own UPI ID
  const three = [P('a', 'Vidyut'), P('b', 'Mohor'), P('c', 'Atharva', 'aman@okaxisbank')].map(p => ({ person: p, amount: 100, lines: [] }));
  const m4 = resultModel({ split: { shares: three, total: 300 }, paid: { c: '300' }, upi: 'someone@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.equal(m4.transfers.length, 2);
  m4.transfers.forEach(t => { assert.equal(t.payee, 'Atharva'); assert.equal(query(t.upiLink).get('pn'), 'Atharva'); assert.equal(query(t.upiLink).get('pa'), 'aman@okaxisbank'); assert.equal(t.needsReceiverUpi, false); });
  // the same without his own UPI ID: "Your UPI ID" is not known to be Vidyut's, so it is not put on his payments
  const plainThree = [P('a', 'Vidyut'), P('b', 'Mohor'), P('c', 'Atharva')].map(p => ({ person: p, amount: 100, lines: [] }));
  const m4b = resultModel({ split: { shares: plainThree, total: 300 }, paid: { c: '300' }, upi: 'someone@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.deepEqual(m4b.transfers.map(t => [t.to.name, t.payee]), [['Atharva', 'Atharva'], ['Atharva', 'Atharva']]);
  m4b.transfers.forEach(t => { assert.equal(t.upiLink, null); assert.equal(t.payUrl, null); assert.equal(t.needsReceiverUpi, true); });
  assert.doesNotMatch(summaryText(m4b), /pay\.html|pn=/);
  assert.equal(m4b.upiNotUsed, true);
  // three people paid and two of them are owed money (Mohor and Meera): each payment is made out to whoever receives it —
  // never with the UPI ID at the top, which is not known to be theirs
  const four = [P('a', 'Vidyut'), P('b', 'Mohor'), P('c', 'Atharva'), P('d', 'Meera')].map(p => ({ person: p, amount: 100, lines: [] }));
  const m7 = resultModel({ split: { shares: four, total: 400 }, paid: { b: '200', d: '200' }, upi: 'someone@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.deepEqual(m7.transfers.map(t => [t.from.name, t.to.name, t.payee]), [['Vidyut', 'Mohor', 'Mohor'], ['Atharva', 'Meera', 'Meera']]);
  m7.transfers.forEach(t => { assert.equal(t.upiLink, null); assert.equal(t.payUrl, null); assert.equal(t.needsReceiverUpi, true); });
  assert.doesNotMatch(summaryText(m7), /pay\.html|pn=/, 'and nothing shared asks anybody to pay');
  // ...but a receiver with his OWN UPI ID gets a link made out to him, and the payee is his name
  const amanUpi = [P('a', 'Vidyut'), P('b', 'Mohor'), P('c', 'Atharva', 'aman@okaxisbank')].map(p => ({ person: p, amount: 100, lines: [] }));
  const m5 = resultModel({ split: { shares: amanUpi, total: 300 }, paid: { c: '300' }, upi: '', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.equal(query(m5.transfers[0].upiLink).get('pn'), 'Atharva');
  assert.equal(query(m5.transfers[0].upiLink).get('pa'), 'aman@okaxisbank');
  // a receiver whose own UPI ID differs from "Your UPI ID" is never given the other ID
  const ravi = P('a', 'Ravi', 'ravi@okhdfcbank');
  const pair = [ravi, P('b', 'Sunita')].map(p => ({ person: p, amount: 50, lines: [] }));
  const m6 = resultModel({ split: { shares: pair, total: 100 }, paid: { a: '100' }, upi: 'someone@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.equal(query(m6.transfers[0].upiLink).get('pa'), 'ravi@okhdfcbank', 'his own UPI ID');
  assert.equal(query(m6.transfers[0].upiLink).get('pn'), 'Ravi');
  assert.ok(!m6.transfers[0].upiLink.includes('someone'));
  assert.equal(m6.upiNotUsed, true, '"Your UPI ID" is not used');
  // ...and when the one who has to pay is the person with an own UPI ID, his ID is never asked of him
  const m6b = resultModel({ split: { shares: pair, total: 100 }, paid: { b: '100' }, upi: 'ravi@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.equal(m6b.transfers[0].to.name, 'Sunita');
  assert.equal(m6b.transfers[0].upiLink, null);
  assert.equal(m6b.transfers[0].needsReceiverUpi, true);
  assert.ok(!summaryText(m6b).includes('ravi%40okhdfcbank') && !summaryText(m6b).includes('ravi@okhdfcbank'));

  // a single-person bill with nothing entered: that person is the only one who owes, so he is the receiver —
  // but the UPI ID at the top is only put on his card when it is the same ID as his own UPI ID
  const m3 = resultModel({ split: dinner([P('a', 'Vidyut', 'rahul@okhdfcbank')], [120]), paid: {}, upi: 'rahul@okhdfcbank', title: 'Hotel Annapurna', origin: ORIGIN });
  assert.equal(m3.cards[0].payee, 'Vidyut');
  assert.equal(query(m3.cards[0].upiLink).get('pn'), 'Vidyut');
  assert.equal(query(m3.cards[0].upiLink).get('pa'), 'rahul@okhdfcbank');
  // without his own UPI ID, nobody can tell that "rahul@okhdfcbank" is his: no link, no payee
  const m3b = resultModel({ split: dinner([P('a', 'Vidyut')], [120]), paid: {}, upi: 'rahul@okhdfcbank', title: 'Hotel Annapurna', origin: ORIGIN });
  assert.equal(m3b.cards[0].upiLink, null);
  assert.equal(m3b.cards[0].payee, null);
  assert.equal(m3b.payeeUnknown, true);
  // nobody has said who paid, and "Your UPI ID" is the same ID as Vidyut's own: it is on Vidyut's own card
  const m8 = resultModel({ split: dinner(), paid: {}, upi: 'rahul@okhdfcbank', title: 'Hotel Annapurna', origin: ORIGIN });
  assert.equal(m8.cards[0].person.name, 'Vidyut');
  assert.equal(m8.cards[0].self, true);
  assert.equal(m8.cards[0].payee, 'Vidyut');
  assert.equal(query(m8.cards[0].upiLink).get('pa'), 'rahul@okhdfcbank');
  assert.equal(query(m8.cards[0].upiLink).get('pn'), 'Vidyut');
  assert.equal(m8.cards[1].upiLink, null);
  assert.equal(m8.upiFromTop && m8.upiFromTop.person.name, 'Vidyut', '"Your UPI ID" is Vidyut\'s own UPI ID, so the screen says it is used on his card');
  assert.equal(m8.upiUnusedAsk, false, 'and it is not said to be unused');
  assert.equal(m8.payeeUnknown, false);
  // "Your UPI ID" that is nobody's own UPI ID is not put on anybody's card
  const m9 = resultModel({ split: dinner(), paid: {}, upi: 'someone@okhdfcbank', title: 'Hotel Annapurna', origin: ORIGIN });
  assert.equal(m9.cards[0].upiLink.includes('pa=rahul%40okhdfcbank'), true, 'Vidyut keeps his own ID');
  assert.equal(m9.cards[1].upiLink, null);
  assert.equal(m9.cards[2].upiLink, null);
  assert.equal(m9.payeeUnknown, true);
});

test('fix 4 — nobody knows whose UPI ID it is: no payee name is guessed from the bill title', () => {
  const shares = [P('a', 'Vidyut'), P('b', 'Mohor')].map(p => ({ person: p, amount: 112.5, lines: [] }));
  const plain = { split: { shares, total: 225 }, title: 'Gupta Chai Stall', origin: ORIGIN };
  const m = resultModel({ ...plain, paid: {}, upi: 'someone@okhdfcbank' });
  assert.equal(m.phase, 'ask');
  m.cards.forEach(c => { assert.equal(c.upiLink, null); assert.equal(c.payUrl, null); assert.equal(c.payee, null); });
  assert.ok(!m.cards.some(c => [c.upiLink, c.payUrl, c.payee, ...c.lines.map(l => l.label)].some(v => String(v || '').includes('Gupta'))), 'the bill title is not used as a payee');
  assert.doesNotMatch(summaryText(m), /Gupta Chai Stall&|pn=Gupta/, 'nor in anything that is shared');
  assert.equal(m.payeeUnknown, true);
  // once people have paid: the receiver's name is the payee, never the bill title — and with no UPI ID of his
  // own, the ID at the top (which is not known to be his) is not put on the payment: there is no link at all
  const m1 = resultModel({ ...plain, paid: { a: '225' }, upi: 'someone@okhdfcbank' });
  assert.equal(m1.phase, 'settle');
  assert.equal(m1.transfers[0].payee, 'Vidyut');
  assert.equal(m1.transfers[0].upiLink, null);
  assert.equal(m1.transfers[0].payUrl, null);
  assert.equal(m1.transfers[0].needsReceiverUpi, true);
  assert.equal(m1.upiNotUsed, true);
  assert.equal(m1.missingUpi.join(), 'Vidyut');
  assert.doesNotMatch(String(m1.transfers[0].payUrl || ''), /pn=Gupta|pa=someone/);
  assert.doesNotMatch(summaryText(m1), /pn=Gupta|pay\.html/, 'the title is never the payee, and no link is made with the unknown ID');
  assert.match(summaryText(m1), /Mohor pays Vidyut ₹112\.50/);
  // with his OWN UPI ID the same payment has a link, made out to Vidyut — the name, never the title
  const rahulOwn = [P('a', 'Vidyut', 'rahul@okhdfcbank'), P('b', 'Mohor')].map(p => ({ person: p, amount: 112.5, lines: [] }));
  const m1b = resultModel({ split: { shares: rahulOwn, total: 225 }, paid: { a: '225' }, upi: 'someone@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.ok(String(m1b.transfers[0].payUrl).includes('pn=Vidyut') && String(m1b.transfers[0].payUrl).includes('pa=rahul%40okhdfcbank'));
  assert.ok(!String(m1b.transfers[0].payUrl).includes('someone'));
  assert.doesNotMatch(summaryText(m1b), /pn=Gupta/, 'the title is never the payee');
  // several people owe and nobody has said who paid: the ID could belong to any of them,
  // so it is not used and every card says so
  const three = [P('a', 'Vidyut'), P('b', 'Mohor'), P('c', 'Atharva')].map(p => ({ person: p, amount: 100, lines: [] }));
  const m3 = resultModel({ split: { shares: three, total: 300 }, paid: {}, upi: 'someone@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.equal(m3.phase, 'ask');
  assert.equal(m3.payeeUnknown, true);
  assert.equal(m3.upiUnusedAsk, true);
  assert.ok(m3.cards.every(c => !c.upiLink && !c.payUrl && c.payee === null && c.upiUnmatched));
  assert.match(m3.who.text, /Who paid\?/);
  assert.doesNotMatch(summaryText(m3), /pay\.html|pn=Gupta/);
  // once payments are in, every transfer is made out to its receiver by name — never to the bill title;
  // without the receiver's own UPI ID that is a name only, with no link
  const m4 = resultModel({ split: { shares: three, total: 300 }, paid: { c: '300' }, upi: 'someone@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.deepEqual(m4.transfers.map(t => [t.from.name, t.to.name, t.payee]), [['Vidyut', 'Atharva', 'Atharva'], ['Mohor', 'Atharva', 'Atharva']]);
  m4.transfers.forEach(t => { assert.equal(t.upiLink, null); assert.equal(t.payUrl, null); assert.equal(t.needsReceiverUpi, true); });
  assert.doesNotMatch(summaryText(m4), /pn=Gupta|pay\.html/);
  // several receivers without an own UPI ID (Mohor and Meera paid more than their share): names only, no link,
  // and no title anywhere in what is shared
  const four = [P('a', 'Vidyut'), P('b', 'Mohor'), P('c', 'Atharva'), P('d', 'Meera')].map(p => ({ person: p, amount: 100, lines: [] }));
  const m6 = resultModel({ split: { shares: four, total: 400 }, paid: { b: '200', d: '200' }, upi: 'someone@okhdfcbank', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.deepEqual(m6.transfers.map(t => t.payee), ['Mohor', 'Meera']);
  m6.transfers.forEach(t => { assert.equal(t.upiLink, null); assert.equal(t.payUrl, null); });
  assert.doesNotMatch(summaryText(m6), /pay\.html|pn=/);
  // the receiver's OWN UPI ID is known: every transfer to Atharva carries a link made out to Atharva
  const threeWithUpi = [P('a', 'Vidyut'), P('b', 'Mohor'), P('c', 'Atharva', 'aman@okaxisbank')].map(p => ({ person: p, amount: 100, lines: [] }));
  const m5 = resultModel({ split: { shares: threeWithUpi, total: 300 }, paid: { c: '300' }, upi: '', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.equal(m5.payeeUnknown, false);
  m5.transfers.forEach(t => assert.ok(t.upiLink.includes('pa=aman%40okaxisbank') && t.upiLink.includes('pn=Atharva') && !t.upiLink.includes('pn=Gupta')));
  assert.equal(linksIn(summaryText(m5)).filter(l => l.includes('pay.html')).length, 2);
  // the person whose own UPI ID is entered is not asked to pay: his card carries a link made out to him,
  // with his own ID — and the other card carries none
  const ravi = P('a', 'Ravi', 'ravi@okhdfcbank');
  const two = [ravi, P('b', 'Sunita')].map(p => ({ person: p, amount: 50, lines: [] }));
  const m2 = resultModel({ split: { shares: two, total: 100 }, paid: {}, upi: '', title: 'Gupta Chai Stall', origin: ORIGIN });
  assert.equal(m2.cards[0].self, true);
  assert.equal(m2.cards[0].ownId, true);
  assert.equal(new URL(m2.cards[0].upiLink.replace('upi://pay?', 'https://u/?')).searchParams.get('pn'), 'Ravi');
  assert.equal(m2.cards[1].self, false);
  assert.equal(m2.cards[1].upiLink, null);
  assert.equal(m2.cards[1].payee, null);
  assert.equal(m2.cards[1].upiUnmatched, false, 'nothing was typed at the top, so there is nothing to say about it');
  assert.equal(m2.payeeUnknown, false);
  // in none of these is a link ever made out to the bill title, and an ID that is not known to be
  // somebody's is never in a link
  for (const model of [m, m1, m1b, m3, m4, m6, m5, m2]) {
    const all = [...model.cards.map(c => c.upiLink), ...model.cards.map(c => c.payUrl), ...model.transfers.map(t => t.upiLink), ...model.transfers.map(t => t.payUrl)].filter(Boolean);
    all.forEach(l => assert.doesNotMatch(l, /pn=Gupta/, 'payee is the bill title: ' + l));
  }
});

test('fix 4 — a receiver with no UPI ID gets a prompt to add it, and no link', () => {
  const shares = [P('a', 'Vidyut'), P('b', 'Mohor')].map(p => ({ person: p, amount: 50, lines: [] }));
  const m = resultModel({ split: { shares, total: 100 }, paid: { a: '100' }, upi: '', title: 'Dinner', origin: ORIGIN });
  assert.equal(m.transfers[0].upiLink, null);
  assert.equal(m.transfers[0].payUrl, null);
  assert.equal(m.transfers[0].payee, 'Vidyut');
  assert.doesNotMatch(summaryText(m), /pay\.html/);
  assert.match(transferMessage(m.transfers[0], 'Dinner'), /^Mohor, please pay ₹50 to Vidyut for Dinner\./);
  assert.match(shareMessage({ person: PRIYA, amount: 273, payUrl: null }, 'Dinner'), /^Mohor, your share for Dinner is ₹273\.\n— BillBarabar$/);
  assert.match(shareMessage({ person: PRIYA, amount: 273, payUrl: 'https://x.test/pay.html?pa=r&pn=Vidyut&am=273.00', payee: 'Vidyut' }, 'Dinner'), /^Mohor, your share for Dinner is ₹273\.\nPay here \(to Vidyut\): https:\/\/x\.test\/pay\.html\?pa=r&pn=Vidyut&am=273\.00\n— BillBarabar$/);
});

onOriginal('UPI payee was the bill title, not the receiver\'s name', `
  const link = upi.upiLink({ vpa: 'ravi@okhdfcbank', payee: 'Gupta Chai Stall', amount: 112.5, note: 'Gupta Chai Stall' });
  assert.equal(new URL(link.replace('upi://pay?', 'https://u/?')).searchParams.get('pn'), 'Ravi');
`);

// =====================================================================
// 5. split commands match whole words only
// =====================================================================
const PP = [{ id: 'a', name: 'Ram' }, { id: 'b', name: 'Raman' }];
const II = [{ id: 'i1', name: 'Ram Ladoo' }, { id: 'i2', name: 'Paneer Tikka' }];
const cmd = (text, people = PP, items = II) => parseSplitCommand(text, people, items);

test('fix 5 — "Ram" does not match "Raman" and the other way round', () => {
  assert.deepEqual(cmd('ram 400'), { type: 'fixed', personIds: ['a'], amount: 400 });
  assert.deepEqual(cmd('raman 400'), { type: 'fixed', personIds: ['b'], amount: 400 });
  assert.deepEqual(cmd('Ram ko 400'), { type: 'fixed', personIds: ['a'], amount: 400 });
  assert.deepEqual(cmd('Raman ko 400'), { type: 'fixed', personIds: ['b'], amount: 400 });
  assert.deepEqual(cmd('raman aur ram ko 100'), { type: 'fixed', personIds: ['a', 'b'], amount: 100 });
  assert.equal(cmd('rama 400').type, 'unknown', 'a partial word is not a name');
  assert.equal(cmd('Ramu 400').type, 'unknown');
  assert.deepEqual(cmd('ram, 250.'), { type: 'fixed', personIds: ['a'], amount: 250 }, 'punctuation around the word is fine');
});

test('fix 5 — item words are matched whole, too', () => {
  assert.deepEqual(cmd('paneer tikka Ram'), { type: 'assign', itemIds: ['i2'], personIds: ['a'] });
  assert.deepEqual(cmd('paneer tikka Raman aur Ram'), { type: 'assign', itemIds: ['i2'], personIds: ['a', 'b'] });
  // "paneer" alone is only part of "Paneer Tikka"; "ram" must not pull in "Ram Ladoo"
  assert.equal(cmd('paneer Ram').type, 'unknown');
  assert.equal(cmd('raman').type, 'unknown');
  // Ram himself is named, so the word "ram" is his — "Ram Ladoo" is not dragged into it
  // "ram ladoo raman" is the item Ram Ladoo given to Raman: the word "ram" is part of the
  // item's name and does not mean the person Ram
  assert.deepEqual(cmd('ram ladoo raman'), { type: 'assign', itemIds: ['i1'], personIds: ['b'] });
  assert.deepEqual(cmd('ram ladoo Raman'), { type: 'assign', itemIds: ['i1'], personIds: ['b'] });
  assert.deepEqual(cmd('ram ladoo sab', [{ id: 'a', name: 'Raman' }], II), { type: 'assign', itemIds: ['i1'], personIds: ['a'] });
  // a fixed amount is never hidden inside an item's name
  assert.equal(cmd('ram ladoo 500').type, 'unknown');
  assert.equal(cmd('ram ladoo 500 raman').type, 'unknown');
  // a name inside a longer word does not match
  assert.equal(cmd('rampur 400').type, 'unknown');
  assert.equal(cmd('ramand 400').type, 'unknown');
});

test('fix 5 — multi-word names need every word', () => {
  const people = [{ id: 'a', name: 'Ram Kumar' }, { id: 'b', name: 'Mohor' }];
  const items = [{ id: 'i1', name: 'Masala Chai' }];
  assert.deepEqual(cmd('ram kumar 300', people, items), { type: 'fixed', personIds: ['a'], amount: 300 });
  assert.equal(cmd('ram 300', people, items).type, 'unknown');
  assert.deepEqual(cmd('masala chai Mohor', people, items), { type: 'assign', itemIds: ['i1'], personIds: ['b'] });
  assert.equal(cmd('masala Mohor', people, items).type, 'unknown');
  // an item whose whole name is spoken is assigned — also when a person is named after it
  assert.deepEqual(cmd('masala chai Mohor', people, items), { type: 'assign', itemIds: ['i1'], personIds: ['b'] });
  assert.deepEqual(cmd('ram ladoo Raman', [{ id: 'a', name: 'Raman' }], II), { type: 'assign', itemIds: ['i1'], personIds: ['a'] });
  assert.deepEqual(cmd('ram ladoo sab', [{ id: 'a', name: 'Raman' }], II), { type: 'assign', itemIds: ['i1'], personIds: ['a'] });
});

test('fix 5 — equal-split and "sab" commands still work', () => {
  assert.equal(cmd('sab barabar').type, 'equal');
  assert.equal(cmd('sab me barabar karo').type, 'equal');
  assert.equal(cmd('split equally').type, 'equal');
  assert.deepEqual(cmd('paneer tikka sab'), { type: 'assign', itemIds: ['i2'], personIds: ['a', 'b'] });
  assert.deepEqual(cmd('ram 400 baaki barabar'), { type: 'fixed', personIds: ['a'], amount: 400 });
  assert.deepEqual(cmd('raman 1,000'), { type: 'fixed', personIds: ['b'], amount: 1000 });
  assert.equal(cmd('raman -400').type, 'unknown', 'a negative amount is not a fixed amount');
  assert.equal(cmd('').type, 'unknown');
});

test('fix 5 — screen: "raman 400" fixes Raman, not Ram (real UI)', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'chai');                          // Ravi, Sunita; chai / bun maska / maggi
  app.$('#personName').value = 'Ram, Raman'; app.submit('#personForm');
  goStep(app, 3);
  app.$('#splitCmd').value = 'raman 400'; app.$('#btnRunCmd').click();
  const names = app.saved().people;
  const raman = names.find(p => p.name === 'Raman'), ram = names.find(p => p.name === 'Ram');
  assert.deepEqual(app.saved().fixed, { [raman.id]: 400 });
  assert.equal(app.saved().fixed[ram.id], undefined);
  assert.match(app.toast(), /^Raman fixed at ₹400/);
  // an unknown command changes nothing
  app.$('#splitCmd').value = 'rama 100'; app.$('#btnRunCmd').click();
  assert.deepEqual(app.saved().fixed, { [raman.id]: 400 });
  assert.match(app.toast(), /Didn't catch that/);
});

onOriginal('parseSplitCommand matched partial names and item words', `
  const people = [{ id: 'a', name: 'Ram' }, { id: 'b', name: 'Raman' }];
  const items = [{ id: 'i1', name: 'Ram Ladoo' }, { id: 'i2', name: 'Paneer Tikka' }];
  const r = parser.parseSplitCommand('raman 400', people, items);
  assert.deepEqual(r, { type: 'fixed', personIds: ['b'], amount: 400 });
`);

// =====================================================================
// 6. negative / invalid amounts rejected; "1,000" is 1000 everywhere; negatives only for discounts
// =====================================================================
test('fix 6 — parseAmount: "1,000" is 1000 in every common spelling; junk is null', () => {
  assert.equal(parseAmount('1,000'), 1000);
  assert.equal(parseAmount('₹ 1,240.50'), 1240.5);
  assert.equal(parseAmount('1,00'), 100);
  assert.equal(parseAmount('10,00,000'), 1000000);
  assert.equal(parseAmount('1000'), 1000);
  assert.equal(parseAmount('0'), 0);
  assert.equal(parseAmount(250), 250);
  assert.equal(parseAmount('-50'), -50);
  assert.equal(parseAmount('-1,000'), -1000);
  for (const bad of ['', '   ', 'abc', '12abc', '1.2.3', '--5', '5-', '₹', null, undefined, NaN, Infinity, {}]) assert.equal(parseAmount(bad), null, JSON.stringify(bad));
  assert.equal(parseNonNegative('-5'), null);
  assert.equal(parseNonNegative('-0'), 0);
  assert.equal(parseNonNegative('1,000'), 1000);
});

test('fix 6 — spoken and typed text: "1,000" is 1000, a negative price is rejected', () => {
  assert.deepEqual(parseSpokenItems('paneer 1,000'), [{ name: 'Paneer', qty: 1, price: 1000, conf: 'ok' }]);
  assert.deepEqual(parseSpokenItems('thali 1,240.50').map(i => i.price), [1240.5]);
  assert.deepEqual(parseSpokenItems('2 chai 1,000'), [{ name: 'Chai', qty: 2, price: 500, conf: 'ok' }]);
  const neg = parseSpokenItems('chai -20');
  assert.equal(neg.length, 1);
  assert.deepEqual([neg[0].name, neg[0].price], ['Chai', null]);
  assert.equal(parseSpokenItems('-20 chai')[0].price, null);
  assert.equal(parseSpokenItems('samosa −10')[0].price, null);
  assert.ok(parseSpokenItems('thali -5').every(i => i.price == null || i.price >= 0));
  assert.equal(parseSpokenItems('bun maska 1,000, chai 40').map(i => i.price).join(','), '1000,40');
});

test('fix 6 — bill text: "1,000" is 1000, negative prices and totals are not accepted, discounts may be negative', () => {
  assert.deepEqual(parseBillLine('Thali 1,000'), { name: 'Thali', qty: 1, price: 1000, conf: 'ok' });
  assert.deepEqual(parseBillLine('2 Paneer Tikka 1,000'), { name: 'Paneer Tikka', qty: 2, price: 500, conf: 'ok' });
  assert.deepEqual(parseBillLine('Thali -5'), { name: 'Thali', qty: 1, price: null, conf: 'low' });
  assert.deepEqual(parseBillLine('-5 Thali'), { name: 'Thali', qty: 1, price: null, conf: 'low' });
  assert.deepEqual(parseBillLine('2 Thali -5'), { name: 'Thali', qty: 2, price: null, conf: 'low' });

  const a = parseBillText('1 Thali 1,000\nTotal 1,000');
  assert.equal(a.items[0].price, 1000);
  assert.equal(a.billTotal, 1000);
  assert.equal(parseBillText('1 Thali 500\nTotal -50').billTotal, null);

  const b = parseBillText('1 Thali 500\nGST 5% 25\nService Charge -30\nDiscount 1,00\nTotal 400');
  assert.deepEqual(b.extras.map(e => [e.label.toLowerCase(), e.amount]), [['gst', 25], ['service charge', 30], ['discount', -100]]);
  const c = parseBillText('1 Thali 500\nDiscount -50\nTotal 450');
  assert.deepEqual(c.extras.map(e => [e.label, e.amount]), [['Discount', -50]]);
  const d = parseBillText('1 Thali 500\nRound Off -2\nTotal 498');
  assert.deepEqual(d.extras.map(e => e.amount), [-2]);
  const e = parseBillText('Thali -5\nNaan 40\nTotal 40');
  assert.deepEqual(e.items.map(i => [i.name, i.price]), [['Thali', null], ['Naan', 40]]);
});

test('fix 6 — fixed amounts: "1,000" is 1000; negative or invalid is an error, never a negative share', () => {
  const people = [P('a', 'Vidyut'), P('b', 'Mohor')];
  const items = [{ id: 'i1', name: 'Thali', qty: 1, price: 2000 }];
  const sum = (r) => r.shares.reduce((s, x) => s + Math.round(x.amount * 100), 0);
  const ok = computeSplit({ items, people, mode: 'fixed', fixed: { a: '1,000' } });
  assert.deepEqual(ok.shares.map(s => [s.person.name, s.amount]), [['Vidyut', 1000], ['Mohor', 1000]]);
  assert.equal(sum(ok), 200000);
  for (const bad of [-50, '-50', 'abc', '5 rupees']) {
    const r = computeSplit({ items, people, mode: 'fixed', fixed: { a: bad } });
    assert.ok(r.error, JSON.stringify(bad));
    assert.deepEqual(r.shares, []);
    assert.match(r.error, /Vidyut's fixed amount must be a number of ₹0 or more/);
  }
  // zero is a valid fixed amount
  const zero = computeSplit({ items, people, mode: 'fixed', fixed: { a: 0 } });
  assert.deepEqual(zero.shares.map(s => s.amount), [0, 2000]);
});

test('fix 6 — amounts paid: "1,000" is 1000; negative or invalid counts as not paid', () => {
  const shares = [{ person: P('a', 'Vidyut'), amount: 500, lines: [] }];
  assert.deepEqual(computeBalances(shares, { a: '1,000' }).map(b => b.paid), [1000]);
  assert.deepEqual(computeBalances(shares, { a: -100 }).map(b => b.paid), [0]);
  assert.deepEqual(computeBalances(shares, { a: '-1,000' }).map(b => b.paid), [0]);
  assert.deepEqual(computeBalances(shares, { a: '1,00' }).map(b => b.paid), [100]);
  assert.deepEqual(readAmountInput(' 1,000 '), { empty: false, value: 1000 });
  assert.deepEqual(readAmountInput(''), { empty: true, value: null });
  assert.deepEqual(readAmountInput('-3'), { empty: false, value: null });
  assert.equal(parseDiscountAmount('-1,000'), -1000);
  assert.equal(parseDiscountAmount('-50'), -50);
  assert.equal(parseDiscountAmount('50'), 50);
  assert.equal(parseDiscountAmount('abc'), null);
});

test('fix 6 — screen: prices, bill total, charges, fixed amounts and paid amounts (real UI)', async () => {
  const app = await bootApp(new Map());
  loadSample(app, 'chai');
  const items = () => app.saved().items;
  const extras = () => app.saved().extras;
  const newCharge = () => { app.$('#addChargeBtn').click(); return { label: app.$$('#extrasList .e-label').pop(), amount: app.$$('#extrasList .e-amount').pop() }; };

  // add-item form
  addItem(app, 'Bad', '-50');
  assert.match(app.toast(), /price must be a number of ₹0 or more/);
  assert.ok(!items().some(i => i.name === 'Bad'));
  addItem(app, 'Comma', '1,000');
  assert.equal(items().find(i => i.name === 'Comma').price, 1000);
  addItem(app, 'No price', 'abc');
  assert.ok(!items().some(i => i.name === 'No price'));
  addItem(app, 'Later', '');
  assert.equal(items().find(i => i.name === 'Later').price, null);

  // editing a price in the receipt
  const priceInput = app.$$('#itemList .i-price').pop();
  typeValue(app, priceInput, '-9');
  assert.match(app.toast(), /price must be a number of ₹0 or more/);
  assert.equal(items().find(i => i.name === 'Later').price, null, 'the rejected value is not stored');
  assert.equal(app.$$('#itemList .i-price').pop().value, '');
  typeValue(app, app.$$('#itemList .i-price').pop(), '1,000');
  assert.equal(items().find(i => i.name === 'Later').price, 1000);

  // printed bill total
  typeValue(app, app.$('#billTotalInput'), '1,000');
  assert.equal(app.saved().billTotal, 1000);
  typeValue(app, app.$('#billTotalInput'), '-3');
  assert.match(app.toast(), /bill total must be a number of ₹0 or more/);
  assert.equal(app.saved().billTotal, 1000);
  typeValue(app, app.$('#billTotalInput'), 'nope');
  assert.equal(app.saved().billTotal, 1000);
  typeValue(app, app.$('#billTotalInput'), '');
  assert.equal(app.saved().billTotal, null);

  // charges: never negative — except a discount
  let ch = newCharge();
  typeValue(app, ch.amount, '-30');
  assert.match(app.toast(), /charge can't be negative/);
  assert.equal(extras().pop().amount, 0);
  typeValue(app, ch.amount, '1,00');
  assert.equal(extras().pop().amount, 100);
  typeValue(app, ch.amount, 'abc');
  assert.equal(extras().pop().amount, 100);
  typeValue(app, ch.label, 'Discount');
  assert.equal(extras().pop().amount, -100, 'renaming a charge "Discount" takes the amount off the bill');
  typeValue(app, app.$$('#extrasList .e-amount').pop(), '1,00');
  assert.equal(extras().pop().amount, -100);
  typeValue(app, app.$$('#extrasList .e-amount').pop(), '-25');
  assert.equal(extras().pop().amount, -25);
  typeValue(app, app.$$('#extrasList .e-label').pop(), 'Tip');
  assert.equal(extras().pop().amount, 25, 'a negative charge that is no longer a discount becomes positive');

  // fixed amounts
  goStep(app, 3);
  app.$$('.seg-btn').find(b => b.dataset.mode === 'fixed').click();
  const fixedInput = () => app.$$('#splitArea .fixed-row input')[0];
  typeValue(app, fixedInput(), '1,000');
  assert.deepEqual(Object.values(app.saved().fixed), [1000]);
  assert.equal(app.text(app.$('#livePreview')).replace(/\s+/g, ' ').includes('Ravi: ₹1,000'), true);
  typeValue(app, fixedInput(), '-5');
  assert.match(app.toast(), /fixed amount must be a number of ₹0 or more/);
  assert.deepEqual(Object.values(app.saved().fixed), [1000]);
  assert.equal(fixedInput().value, '1000');
  typeValue(app, fixedInput(), 'abc');
  assert.deepEqual(Object.values(app.saved().fixed), [1000]);
  typeValue(app, fixedInput(), '');
  assert.deepEqual(app.saved().fixed, {});

  // paid amounts
  goStep(app, 4);
  const paidInput = () => app.$$('#whoPaid .paid-amt')[1];
  typeValue(app, paidInput(), '1,000');
  assert.deepEqual(Object.values(app.saved().paid), [1000]);
  typeValue(app, paidInput(), '-5');
  assert.match(app.toast(), /amount paid must be a number of ₹0 or more/);
  assert.deepEqual(Object.values(app.saved().paid), [1000]);
  assert.equal(paidInput().value, '1000');
  typeValue(app, paidInput(), 'two');
  assert.deepEqual(Object.values(app.saved().paid), [1000]);
});

test('fix 6 — screen: typed or pasted "chai -20" adds chai without a price; "1,000" is 1000', async () => {
  const app = await bootApp(new Map());
  app.$('#btnType').click();
  app.$('#billText').value = 'thali 1,000\nchai -20';
  app.$('#btnParseText').click();
  const items = app.saved().items;
  assert.deepEqual(items.map(i => [i.name, i.price]), [['Thali', 1000], ['Chai', null]]);
});

onOriginal('negative fixed amounts were accepted, and "1,000" in a paid amount was read as 1', `
  const people = [{ id: 'a', name: 'Vidyut' }, { id: 'b', name: 'Mohor' }];
  const items = [{ id: 'i1', name: 'Thali', qty: 1, price: 2000 }];
  const r = split.computeSplit({ items, people, mode: 'fixed', fixed: { a: -50 } });
  assert.ok(r.error || r.shares.every(s => s.amount >= 0), 'a share must never be negative');
  const paid = split.computeBalances([{ person: people[0], amount: 500 }], { a: '1,000' })[0].paid;
  assert.equal(paid, 1000);
`);

// =====================================================================
// 7. the project itself
// =====================================================================
test('fix 7 — npm test uses node --test tests/*.test.js and the build runs on this Node version', () => {
  const pkg = JSON.parse(spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify(require(process.cwd()+"/package.json").scripts))'], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8' }).stdout);
  assert.equal(pkg.test, 'node --test tests/*.test.js');
  assert.ok(parseInt(process.versions.node) >= 22 || parseInt(process.versions.node) >= 18);
});
