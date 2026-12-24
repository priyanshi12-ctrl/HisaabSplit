import { test } from 'node:test';
import assert from 'node:assert';
import { parseBillText, parseSpokenItems } from '../src/parser.js';
import { computeSplit, itemsSum, itemTotal } from '../src/split.js';
import { SAMPLES } from '../src/samples.js';

// Regression tests for the three built-in sample bills: each sample's parsed
// items + charges must add up EXACTLY to its printed total, and a split of the
// bill must produce shares that sum to that total to the paisa.

const paiseSum = (shares) => shares.reduce((s, x) => s + Math.round(x.amount * 100), 0);

test('Hotel Annapurna sample adds up to ₹819', () => {
  const r = parseBillText(SAMPLES.restaurant.text);
  assert.equal(r.billTotal, 819);
  assert.equal(itemsSum(r.items, r.extras), 819);
  assert.ok(r.items.every(it => it.price != null), 'shop name must not stay as a price-less item');
  const people = SAMPLES.restaurant.people.map((name, i) => ({ id: 'p' + i, name }));
  const s = computeSplit({ items: r.items, extras: r.extras, people, mode: 'equal', billTotal: r.billTotal });
  assert.equal(s.total, 819);
  assert.equal(paiseSum(s.shares), 81900);
});

test('Gupta Chai Stall sample adds up to ₹225', () => {
  const r = parseBillText(SAMPLES.chai.text);
  assert.equal(r.billTotal, 225);
  assert.equal(itemsSum(r.items, r.extras), 225);
  assert.ok(r.items.every(it => it.price != null), '"gupta chai stall" header must not be an item');
  const people = SAMPLES.chai.people.map((name, i) => ({ id: 'p' + i, name }));
  const s = computeSplit({ items: r.items, extras: r.extras, people, mode: 'equal', billTotal: r.billTotal });
  assert.equal(paiseSum(s.shares), 22500);
});

test('Goa trip sample adds up to ₹1650', () => {
  const r = parseBillText(SAMPLES.goa.text);
  assert.equal(r.billTotal, 1650);
  assert.equal(itemsSum(r.items, r.extras), 1650);
  const people = SAMPLES.goa.people.map((name, i) => ({ id: 'p' + i, name }));
  const s = computeSplit({ items: r.items, extras: r.extras, people, mode: 'items', billTotal: r.billTotal });
  assert.equal(paiseSum(s.shares), 165000);
});

test('every sample item line total = unit price × qty and matches the printed line', () => {
  // spot-check the exact printed line totals
  const a = parseBillText(SAMPLES.restaurant.text);
  const lineTotals = Object.fromEntries(a.items.map(it => [it.name, itemTotal(it)]));
  assert.equal(lineTotals['Paneer Tikka'], 240);   // "2 Paneer Tikka 240"
  assert.equal(lineTotals['Butter Naan'], 240);    // "4 Butter Naan 240"
  const g = parseBillText(SAMPLES.goa.text);
  const gt = Object.fromEntries(g.items.map(it => [it.name, itemTotal(it)]));
  assert.equal(gt['Fish Thali'], 700);             // "2 Fish Thali 700"
  assert.equal(gt['Fresh Lime Soda'], 180);        // "1 Fresh Lime Soda x3 180"
});

test('hero demo chips produce sane line totals', () => {
  const a = parseSpokenItems('2 paneer tikka 240, 3 butter naan 180');
  assert.equal(a.reduce((s, it) => s + itemTotal(it), 0), 420);
  const b = parseSpokenItems('do chai bees bees, bun maska chalis');
  assert.equal(b.reduce((s, it) => s + itemTotal(it), 0), 80); // 2×20 + 40
});
