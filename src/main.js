// HisaabSplit — main app
import { parseBillText, parseSpokenItems, parsePeopleCommand, parseSplitCommand } from './parser.js';
import { computeSplit, itemsSum, itemTotal, inr } from './split.js';
import { UPI_RE, whatsappUrl } from './upi.js';
import { makeId } from './ids.js';
import { STATE_V, STORAGE_KEY, emptyState, loadState, saveState, readSaved, readAmountInput, parseDiscountAmount } from './state.js';
import {
  resultModel, summaryText, shareMessage, transferMessage, typedPrice,
  UPI_ID_NOT_USED, UPI_OWNER_UNKNOWN, UPI_MISSING, upiMissingNote, upiOnOwnCard, upiClashNote,
} from './views.js';
import { escapeHtml, el, initial } from './render.js';
import { SAMPLES } from './samples.js';
import { listen, recognitionSupported, speakHindi } from './speech.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const COLORS = ['#e7b72e', '#b7bd3a', '#7fb069', '#d08c1e', '#9aa22b', '#c2b280', '#8fa31e', '#e3c567'];

// ---------- state ----------
// v:3 — a bill saved by an older version is discarded on load (it could hold wrong
// prices and repeated ids); only the UPI ID is kept. Ids are unique on every page load.
let S = emptyState();
const nid = () => makeId();
let activeRec = null;

function save() { saveState(window.localStorage, S); }
function load() { S = loadState(readSaved(window.localStorage)); }

// ---------- toast ----------
let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------- voice helper ----------
function startVoice({ onFinal, interimEl, btn, liveEl }) {
  if (activeRec) { try { activeRec.stop(); } catch {} activeRec = null; }
  if (!recognitionSupported()) { toast('Voice input needs Chrome or Edge — or just type instead'); return; }
  btn?.classList.add('listening');
  if (liveEl) liveEl.hidden = false;
  const stopUi = () => { btn?.classList.remove('listening'); if (liveEl) liveEl.hidden = true; activeRec = null; };
  activeRec = listen({
    lang: 'hi-IN',
    onInterim: (t) => { if (interimEl) interimEl.textContent = '“' + t + '”'; },
    onFinal: (t) => { stopUi(); onFinal(t); },
    onError: (m) => { stopUi(); toast(m); },
    onEnd: stopUi,
  });
}

// "Thali -5" -> "Thali": the rejected negative amount is not part of the item's name
function cleanName(name) {
  const cleaned = String(name).replace(/[-−]\s*\d[\d,]*(\.\d+)?/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned || String(name);
}

// an item price is never negative, whatever the parser returned
function safeItems(items) {
  return items.map(it => (it.price != null && !(it.price >= 0) ? { ...it, price: null, conf: 'low' } : it));
}

// ---------- HERO DEMO ----------
function heroRender(items, spoken) {
  const wrap = $('#heroReceipt'), ul = $('#heroItems');
  wrap.hidden = false;
  $('#heroStatus').textContent = spoken ? 'Heard: “' + spoken + '”' : 'Your bill will look like this:';
  $('#heroTime').textContent = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  ul.innerHTML = '';
  let total = 0;
  items.forEach((it, i) => {
    const amt = (it.price || 0) * (it.qty || 1);
    total += amt;
    const li = document.createElement('li');
    li.style.animationDelay = (i * 0.12) + 's';
    li.innerHTML = `<span>${it.name}${it.qty > 1 ? ' × ' + it.qty : ''}</span><span>${it.price != null ? inr(amt) : '—'}</span>`;
    ul.appendChild(li);
  });
  $('#heroTotal').textContent = inr(total);
}

$('#heroMic').addEventListener('click', () => {
  startVoice({
    btn: $('#heroMic'),
    interimEl: $('#heroStatus'),
    onFinal: (t) => {
      const items = safeItems(parseSpokenItems(t));
      if (!items.length) { $('#heroStatus').textContent = 'Didn\'t catch that — try saying “2 chai 40”'; return; }
      heroRender(items, t);
    },
  });
});
$$('.chip.say').forEach(c => c.addEventListener('click', () => {
  heroRender(safeItems(parseSpokenItems(c.dataset.say)), c.dataset.say);
}));

// ---------- APP: render ----------
function setStep(n) {
  S.step = n; save();
  $$('.ws-step').forEach(b => {
    const k = +b.dataset.step;
    b.classList.toggle('active', k === n);
    b.classList.toggle('done', k < n);
  });
  for (let i = 1; i <= 4; i++) $('#panel-' + i).hidden = i !== n;
  if (n === 3) renderSplit();
  if (n === 4) renderResult();
}
$$('.ws-step').forEach(b => b.addEventListener('click', () => setStep(+b.dataset.step)));
$$('[data-goto]').forEach(b => b.addEventListener('click', () => setStep(+b.dataset.goto)));

function renderItems() {
  const ul = $('#itemList');
  ul.innerHTML = '';
  if (!S.items.length) {
    ul.innerHTML = '<li class="empty-state">No items yet. Add the bill above — photo, voice or text.</li>';
  } else {
    S.items.forEach(it => {
      const li = document.createElement('li');
      li.className = 'item-row' + (it.conf === 'low' ? ' low' : '');
      li.innerHTML = `
        <span class="item-name-wrap"><span class="conf-dot" title="${it.conf === 'low' ? 'Check this price' : 'OK'}"></span>
        <input class="i-name" value="${escapeHtml(it.name)}" aria-label="item name" /></span>
        <input class="i-qty" value="${it.qty}" inputmode="numeric" aria-label="quantity" />
        <input class="i-price" value="${it.price != null ? it.price : ''}" placeholder="₹?" inputmode="decimal" aria-label="price" />
        <button class="del" aria-label="remove">✕</button>`;
      li.querySelector('.i-name').addEventListener('change', e => { it.name = e.target.value.trim() || it.name; save(); renderSplit(); });
      li.querySelector('.i-qty').addEventListener('change', e => { it.qty = Math.max(1, parseInt(e.target.value.replace(/[,₹\s]/g, '')) || 1); save(); renderTotals(); renderSplit(); });
      li.querySelector('.i-price').addEventListener('change', e => {
        // "1,000" is 1000; a negative or unreadable price is rejected — the old price stays
        const r = readAmountInput(e.target.value);
        if (!r.empty && r.value == null) {
          toast('A price must be a number of ₹0 or more');
          e.target.value = it.price != null ? it.price : '';
          return;
        }
        it.price = r.value; it.conf = r.value == null ? 'low' : 'ok'; save(); renderItems(); renderTotals(); renderSplit();
      });
      li.querySelector('.del').addEventListener('click', () => {
        S.items = S.items.filter(x => x.id !== it.id); save(); renderItems(); renderTotals(); renderSplit();
      });
      ul.appendChild(li);
    });
  }
  renderExtras();
  renderTotals();
}

const isDiscountLabel = (label) => /\bdiscount\b/i.test(String(label || ''));

// editable taxes / service charge / discount lines
function renderExtras() {
  const ul = $('#extrasList');
  ul.innerHTML = '';
  S.extras.forEach(ex => {
    if (!ex.id) ex.id = nid();
    const li = document.createElement('li');
    li.className = 'extra-row';
    li.innerHTML = `
      <input class="e-label" value="${escapeHtml(ex.label || 'Charge')}" maxlength="30" aria-label="charge name" />
      <input class="e-amount" value="${ex.amount != null ? ex.amount : ''}" placeholder="₹" inputmode="decimal" aria-label="charge amount" />
      <button class="del" aria-label="remove charge">✕</button>`;
    const amountInput = li.querySelector('.e-amount');
    li.querySelector('.e-label').addEventListener('change', e => {
      const label = e.target.value.trim() || 'Charge';
      // a charge turned into a discount takes its amount below zero; the other way round, above
      if (isDiscountLabel(label) && ex.amount > 0) ex.amount = -ex.amount;
      else if (!isDiscountLabel(label) && ex.amount < 0) ex.amount = Math.abs(ex.amount);
      ex.label = label; save(); renderExtras(); renderTotals(); renderSplit();
    });
    amountInput.addEventListener('change', e => {
      if (isDiscountLabel(ex.label)) {
        // the only place a minus sign is allowed: "-50" or "50" both take ₹50 off the bill
        const v = parseDiscountAmount(e.target.value);
        if (v == null) { toast('A discount must be a number'); e.target.value = ex.amount != null ? ex.amount : ''; return; }
        ex.amount = v === 0 ? 0 : -Math.abs(v);
      } else {
        const r = readAmountInput(e.target.value);
        if (!r.empty && r.value == null) {
          toast('A charge can\'t be negative — rename it “Discount” to take money off the bill');
          e.target.value = ex.amount != null ? ex.amount : '';
          return;
        }
        ex.amount = r.value == null ? 0 : r.value;
      }
      save(); renderExtras(); renderTotals(); renderSplit();
    });
    li.querySelector('.del').addEventListener('click', () => {
      S.extras = S.extras.filter(x => x !== ex); save(); renderExtras(); renderTotals(); renderSplit();
    });
    ul.appendChild(li);
  });
  const bi = $('#billTotalInput');
  if (document.activeElement !== bi) bi.value = S.billTotal != null ? S.billTotal : '';
}

$('#addChargeBtn').addEventListener('click', () => {
  S.extras.push({ id: nid(), label: 'Service charge', amount: 0 });
  save(); renderExtras(); renderTotals(); renderSplit();
  const inputs = $$('#extrasList .e-label');
  inputs[inputs.length - 1]?.focus();
});

$('#billTotalInput').addEventListener('change', e => {
  // "1,000" is 1000; blank means "not given"; a negative or unreadable total is rejected
  const r = readAmountInput(e.target.value);
  if (!r.empty && r.value == null) { toast('The bill total must be a number of ₹0 or more'); e.target.value = S.billTotal != null ? S.billTotal : ''; return; }
  S.billTotal = r.value;
  if (S.billTotal == null) e.target.value = '';
  save(); renderTotals(); renderSplit();
});

function renderTotals() {
  const sum = itemsSum(S.items, S.extras);
  $('#itemsSum').textContent = inr(sum);
  const note = $('#mismatchNote');
  if (S.billTotal != null && S.items.length) {
    const diff = Math.abs(sum - S.billTotal);
    note.hidden = false;
    if (diff < 1) { note.className = 'mismatch ok'; note.textContent = `Matches the bill total of ${inr(S.billTotal)} — looks good`; }
    else { note.className = 'mismatch warn'; note.textContent = `The bill says ${inr(S.billTotal)} but the items add up to ${inr(sum)} — a difference of ${inr(diff)}. Splits will use the bill total, so shares always add up to it. Add a missing line or fix a price.`; }
  } else note.hidden = true;
}

// ---------- STEP 1 inputs ----------
$('#btnType').addEventListener('click', () => {
  const b = $('#pasteBox'); b.hidden = !b.hidden; if (!b.hidden) $('#billText').focus();
});
$('#btnPasteSample').addEventListener('click', () => { $('#billText').value = SAMPLES.restaurant.text; });
$('#btnParseText').addEventListener('click', () => {
  const txt = $('#billText').value.trim();
  if (!txt) { toast('Type or paste something first'); return; }
  applyBillText(txt);
  $('#pasteBox').hidden = true;
});

function applyBillText(txt) {
  const r = parseBillText(txt);
  const spoken = r.items.length <= 1 ? parseSpokenItems(txt) : [];
  let items = r.items.length ? r.items : spoken;
  if (!items.length) { toast('No items found — keep a name and price on each line, like “naan 40”'); return; }
  // a line like "chai -20" is still an item, but its negative price is thrown away
  if (items.some(it => (it.price != null && it.price < 0) || it.price == null)) {
    const neg = items.some(it => (it.price != null && it.price < 0) || /[-−]\s*\d/.test(String(it.name)));
    if (neg) toast('A price can\'t be negative — add it by hand');
  }
  items = safeItems(items).map(it => (it.price == null && /[-−]\s*\d/.test(String(it.name)) ? { ...it, name: cleanName(it.name) } : it));
  S.items.push(...items.map(it => ({ ...it, id: nid() })));
  S.extras.push(...r.extras.map(e => ({ ...e, id: nid() })));
  if (r.billTotal != null) S.billTotal = r.billTotal;
  save(); renderItems(); renderSplit();
  toast(`${items.length} item${items.length > 1 ? 's' : ''} added` + (r.extras.length ? ` + ${r.extras.length} charge${r.extras.length > 1 ? 's' : ''}` : ''));
}

$('#addItemForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#itemName').value.trim();
  if (!name) return;
  // "1,000" is 1000; blank price means "add the price later"; a negative or unreadable price is rejected
  const raw = $('#itemPrice').value;
  const price = typedPrice(raw);
  if (String(raw).trim() !== '' && price == null) { toast('The price must be a number of ₹0 or more'); return; }
  S.items.push({ id: nid(), name: name.replace(/\b\w/g, c => c.toUpperCase()), qty: 1, price, conf: price == null ? 'low' : 'ok' });
  $('#itemName').value = ''; $('#itemPrice').value = '';
  save(); renderItems(); renderSplit();
});

$('#billTitle').addEventListener('change', e => { S.title = e.target.value.trim() || 'Bill'; save(); renderResult(); });
$('#receiptDate').textContent = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

// sample bills
$$('.sample-bill, .sample-card').forEach(b => b.addEventListener('click', () => {
  const s = SAMPLES[b.dataset.sample];
  S = { ...emptyState(), title: s.title, upi: S.upi, items: [], extras: [], people: [] };
  $('#billTitle').value = s.title;
  const r = parseBillText(s.text);
  S.items = safeItems(r.items).map(it => ({ ...it, id: nid() }));
  S.extras = r.extras.map(e => ({ ...e, id: nid() }));
  S.billTotal = r.billTotal;
  S.people = s.people.map((n, i) => ({ id: nid(), name: n, color: COLORS[i % COLORS.length] }));
  save(); renderItems(); renderPeople(); setStep(1);
  $('#app').scrollIntoView({ behavior: 'smooth' });
  toast(`${s.title} loaded — with ${s.people.length} people`);
}));

// voice item add
$('#btnSpeakItems').addEventListener('click', () => {
  startVoice({
    btn: $('#btnSpeakItems'), liveEl: $('#voiceLive'), interimEl: null,
    onFinal: (t) => {
      const items = safeItems(parseSpokenItems(t));
      if (!items.length) { toast('Didn\'t catch that — try saying “2 naan 80”'); return; }
      S.items.push(...items.map(it => ({ ...it, id: nid() })));
      save(); renderItems(); renderSplit();
      toast(`Heard: ${items.map(i => i.name).join(', ')} — added`);
    },
  });
});
$('#voiceStop').addEventListener('click', () => { try { activeRec?.stop(); } catch {} });

// photo OCR
$('#btnPhoto').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const st = $('#ocrStatus');
  st.hidden = false; st.textContent = 'Reading the bill… 0%';
  try {
    const { ocrImage } = await import('./ocr.js');
    const text = await ocrImage(file, (p) => { st.textContent = `Reading the bill… ${Math.round(p * 100)}%`; });
    e.target.value = '';
    st.hidden = true;
    if (!text.trim()) { toast('Couldn\'t read the bill — try a clearer photo, or speak/type the items'); return; }
    $('#pasteBox').hidden = false;
    $('#billText').value = text.trim();
    const r = parseBillText(text);
    if (r.items.length) { applyBillText(text); $('#pasteBox').hidden = true; toast(`Found ${r.items.length} items from the photo — give them a quick check`); }
    else toast('Got the text but no items — edit it below');
  } catch {
    st.hidden = true;
    toast('OCR couldn\'t run — check your internet, or speak/type the items');
  }
});

$('#toStep2').addEventListener('click', () => {
  if (!S.items.length) { toast('Add the bill first — photo, voice or text'); return; }
  setStep(2);
});

// ---------- STEP 2 people ----------
function addPeople(names) {
  let added = 0;
  for (const n of names) {
    const name = n.trim().slice(0, 20);
    if (!name) continue;
    if (S.people.some(p => p.name.toLowerCase() === name.toLowerCase())) continue;
    S.people.push({ id: nid(), name: name.replace(/\b\w/g, c => c.toUpperCase()), color: COLORS[S.people.length % COLORS.length] });
    added++;
  }
  save(); renderPeople(); renderSplit();
  return added;
}
function renderPeople() {
  const wrap = $('#peopleChips');
  wrap.innerHTML = '';
  if (!S.people.length) wrap.innerHTML = '<p class="hint">No names yet — add them above</p>';
  S.people.forEach(p => {
    const node = document.createElement('span');
    node.className = 'person-chip';
    node.innerHTML = `<span class="avatar" style="background:${p.color}">${escapeHtml(initial(p.name))}</span>${escapeHtml(p.name)}<button class="rm" aria-label="remove ${escapeHtml(p.name)}">✕</button>`;
    node.querySelector('.rm').addEventListener('click', () => {
      S.people = S.people.filter(x => x.id !== p.id);
      S.items.forEach(it => { if (it.assignees) it.assignees = it.assignees.filter(id => id !== p.id); });
      delete S.fixed[p.id];
      delete S.paid[p.id];
      save(); renderPeople(); renderSplit();
    });
    wrap.appendChild(node);
  });
}
$('#personForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#personName').value.trim();
  if (!v) return;
  addPeople(v.split(/[,;]/));
  $('#personName').value = '';
  $('#personName').focus();
});
$('#btnSpeakPeople').addEventListener('click', () => {
  startVoice({
    btn: $('#btnSpeakPeople'),
    onFinal: (t) => {
      const names = parsePeopleCommand(t);
      const n = addPeople(names);
      toast(n ? `${n} added` : 'Didn\'t catch the names — try saying “Rahul, Priya”');
    },
  });
});
$('#toStep3').addEventListener('click', () => {
  if (!S.people.length) { toast('Add at least one name first'); return; }
  setStep(3);
});

// ---------- STEP 3 split ----------
$$('.seg-btn').forEach(b => b.addEventListener('click', () => {
  S.mode = b.dataset.mode; save(); renderSplit();
}));

function splitArgs() {
  return { items: S.items, extras: S.extras, people: S.people, mode: S.mode, fixed: S.fixed, billTotal: S.billTotal };
}

function renderSplit() {
  $$('.seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === S.mode));
  const area = $('#splitArea');
  area.innerHTML = '';
  if (!S.people.length || !S.items.length) {
    area.innerHTML = '<p class="hint">Add the bill and people first</p>';
    $('#livePreview').innerHTML = ''; return;
  }
  if (S.mode === 'equal') {
    const t = computeSplit(splitArgs()).total;
    area.innerHTML = `<p class="hint">The total of ${inr(t)} will be split equally between ${S.people.length} ${S.people.length === 1 ? 'person' : 'people'}.</p>`;
  } else if (S.mode === 'items') {
    const list = document.createElement('div');
    list.className = 'assign-list';
    S.items.forEach(it => {
      const row = document.createElement('div');
      row.className = 'assign-row';
      const who = it.assignees?.length ? S.people.filter(p => it.assignees.includes(p.id)).map(p => p.name).join(', ') : 'everyone';
      row.innerHTML = `<span class="a-name">${escapeHtml(it.name)} <span class="a-price">${it.qty > 1 ? '× ' + it.qty + ' · ' : ''}${inr(itemTotal(it))}</span></span>`;
      const ppl = document.createElement('span');
      ppl.className = 'assign-people';
      S.people.forEach(p => {
        const btn = document.createElement('button');
        const on = !it.assignees?.length || it.assignees.includes(p.id);
        btn.className = 'toggle-person' + (on ? ' on' : '');
        btn.textContent = p.name;
        btn.addEventListener('click', () => {
          if (!it.assignees?.length) it.assignees = S.people.map(x => x.id);
          if (it.assignees.includes(p.id)) it.assignees = it.assignees.filter(id => id !== p.id);
          else it.assignees.push(p.id);
          if (it.assignees.length === S.people.length) it.assignees = [];
          save(); renderSplit();
        });
        ppl.appendChild(btn);
      });
      row.appendChild(ppl);
      list.appendChild(row);
      row.title = 'Now: ' + who;
    });
    area.appendChild(list);
    if (S.extras.length) area.insertAdjacentHTML('beforeend', `<p class="fixed-note">Charges (${S.extras.map(e => escapeHtml(e.label)).join(', ')}) are split equally between everyone.</p>`);
  } else if (S.mode === 'fixed') {
    const list = document.createElement('div');
    list.className = 'fixed-list';
    S.people.forEach(p => {
      const row = document.createElement('div');
      row.className = 'fixed-row';
      row.innerHTML = `<label>${escapeHtml(p.name)}</label><input inputmode="decimal" placeholder="₹ empty = split the rest" value="${escapeHtml(S.fixed[p.id] ?? '')}" aria-label="fixed amount for ${escapeHtml(p.name)}" />`;
      const input = row.querySelector('input');
      const apply = () => {
        // "1,000" is 1000; blank clears; negative or unreadable is rejected — the old value stays
        const r = readAmountInput(input.value);
        if (!r.empty && r.value == null) {
          toast('A fixed amount must be a number of ₹0 or more');
          input.value = S.fixed[p.id] ?? '';
          renderPreview();
          return;
        }
        if (r.empty) delete S.fixed[p.id];
        else S.fixed[p.id] = r.value;
        save(); renderPreview();
      };
      input.addEventListener('change', apply);
      list.appendChild(row);
    });
    area.appendChild(list);
    area.insertAdjacentHTML('beforeend', '<p class="fixed-note">Enter fixed amounts for anyone — the rest of the bill is split equally among the others. Amounts can be ₹0 or more.</p>');
  }
  renderPreview();
}

function renderPreview() {
  const box = $('#livePreview');
  if (!S.people.length || !S.items.length) { box.innerHTML = ''; return; }
  const r = computeSplit(splitArgs());
  if (r.error) { box.innerHTML = `<span class="lp-chip err">${escapeHtml(r.error)}</span>`; return; }
  box.innerHTML = r.shares.map(s =>
    `<span class="lp-chip"><span class="avatar" style="background:${s.person.color};width:20px;height:20px;font-size:.7rem">${escapeHtml(initial(s.person.name))}</span> ${escapeHtml(s.person.name)}: <b>${inr(s.amount)}</b></span>`
  ).join('');
}

function runSplitCommand(raw) {
  if (!S.people.length || !S.items.length) { toast('Add the bill and people first'); return; }
  const intent = parseSplitCommand(raw, S.people, S.items);
  if (intent.type === 'equal') {
    S.mode = 'equal'; save(); renderSplit(); toast('Done — split equally');
  } else if (intent.type === 'assign') {
    S.mode = 'items';
    S.items.forEach(it => { if (intent.itemIds.includes(it.id)) it.assignees = intent.personIds; });
    save(); renderSplit();
    const inames = S.items.filter(i => intent.itemIds.includes(i.id)).map(i => i.name).join(', ');
    const pnames = S.people.filter(p => intent.personIds.includes(p.id)).map(p => p.name).join(', ');
    toast(`${inames} → ${pnames}`);
  } else if (intent.type === 'fixed') {
    S.mode = 'fixed';
    intent.personIds.forEach(id => { S.fixed[id] = intent.amount; });
    save(); renderSplit();
    const pnames = S.people.filter(p => intent.personIds.includes(p.id)).map(p => p.name).join(', ');
    toast(`${pnames} fixed at ${inr(intent.amount)} — the rest is split equally`);
  } else {
    toast('Didn\'t catch that — try “sab barabar”, “paneer Rahul”, or “Rahul 400”');
  }
}
$('#btnRunCmd').addEventListener('click', () => {
  const v = $('#splitCmd').value.trim();
  if (v) { runSplitCommand(v); $('#splitCmd').value = ''; }
});
$('#splitCmd').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#btnRunCmd').click(); } });
$$('.chip.cmd').forEach(c => c.addEventListener('click', () => runSplitCommand(c.dataset.cmd)));
$('#btnSpeakSplit').addEventListener('click', () => {
  startVoice({ btn: $('#btnSpeakSplit'), onFinal: runSplitCommand });
});
$('#toStep4').addEventListener('click', () => {
  const r = computeSplit(splitArgs());
  if (r.error) { toast(r.error); return; }
  setStep(4);
});

// ---------- QR helper ----------
async function showQr(box, link) {
  if (!box.hidden) { box.hidden = true; return; }
  try {
    const m = await import(/* @vite-ignore */ 'https://cdn.jsdelivr.net/npm/qrcode@1.5.4/+esm');
    const lib = (m.default && m.default.toDataURL) ? m.default : m;
    const url = await lib.toDataURL(link, { margin: 1, width: 200 });
    box.innerHTML = `<img src="${url}" alt="UPI QR" width="200" height="200"/><p>${escapeHtml(link)}</p>`;
    box.hidden = false;
  } catch { toast('QR needs internet — copy the link instead'); }
}

// ---------- STEP 4 result ----------
$('#upiId').addEventListener('input', e => { S.upi = e.target.value.trim(); save(); renderResult(); });

function currentSplit() { return computeSplit(splitArgs()); }

function currentModel() {
  return resultModel({ split: currentSplit(), paid: S.paid, upi: S.upi, title: S.title || 'Bill', origin: location.origin });
}

function btn(cls, text, onClick) {
  const b = document.createElement('button');
  b.className = cls; b.textContent = text;
  b.addEventListener('click', onClick);
  return b;
}

// A share card — shown before anyone has said who paid.
function shareCard(c, idx) {
  const card = el('div', { class: 'result-card' });
  card.style.animationDelay = (idx * 0.07) + 's';
  card.innerHTML = `
    <div class="rc-head"><span class="avatar" style="background:${c.person.color}">${escapeHtml(initial(c.person.name))}</span><b>${escapeHtml(c.person.name)}</b></div>
    <div class="rc-amount">${inr(c.amount)} <small>${c.amount === 0 ? '' : 'their share'}</small></div>
    <div class="rc-break">${c.lines.map(l => escapeHtml(l.label)).join(' · ') || '—'}</div>
    <div class="rc-actions"></div>
    <div class="qr-box" hidden></div>`;
  const acts = card.querySelector('.rc-actions');
  if (c.self) {
    // this card is for the person whose own UPI ID is entered: the money comes to him, so no pay request for him
    acts.appendChild(el('span', { class: 'hint small' }, `${c.person.name} receives the money — nothing to pay here.`));
  }
  if (c.upiLink) {
    // a card made out to its own person, with that person's own UPI ID: the request is for the money coming to him
    const pay = el('a', { class: 'btn btn-primary', href: c.upiLink }, 'UPI request');
    acts.appendChild(pay);
    acts.appendChild(btn('btn btn-ghost', 'QR code', () => showQr(card.querySelector('.qr-box'), c.upiLink)));
    acts.appendChild(btn('btn btn-ghost', 'Copy pay link', async () => { await copyText(c.payUrl); toast('Pay link copied — paste it anywhere'); }));
  } else if (!c.self) {
    // no UPI ID to pay to yet. This card is for a person who has no UPI ID of his own — or his
    // own UPI ID is not in the standard shape (it is then never put into a link).
    const ownTyped = c.person.upi != null && String(c.person.upi).trim() !== '';
    acts.appendChild(btn('btn btn-ghost', ownTyped ? `Fix ${c.person.name}'s UPI ID` : `Add ${c.person.name}'s UPI ID below`, () => focusUpi(c.person.name)));
  }
  // a personal message carries the pay link, so it is only offered when there is a link to somebody else
  const wa = el('a', { class: 'btn btn-ghost', target: '_blank', rel: 'noopener', href: whatsappUrl(shareMessage(c, S.title)) }, 'WhatsApp');
  if (c.self) wa.hidden = true;
  acts.appendChild(wa);
  return card;
}

// A settlement transfer — who pays whom, with a pay link to the receiver.
function transferRow(t) {
  const row = el('div', { class: 'settle-row' });
  row.innerHTML = `
    <span class="settle-text"><b>${escapeHtml(t.from.name)}</b> pays <b>${escapeHtml(t.to.name)}</b> <b class="settle-amt">${inr(t.amount)}</b></span>
    <span class="settle-actions"></span>
    <div class="qr-box" hidden></div>`;
  const acts = row.querySelector('.settle-actions');
  if (t.upiLink) {
    acts.appendChild(el('a', { class: 'btn btn-primary btn-small', href: t.upiLink }, 'Pay via UPI'));
    acts.appendChild(btn('btn btn-ghost btn-small', 'QR', () => showQr(row.querySelector('.qr-box'), t.upiLink)));
    acts.appendChild(btn('btn btn-ghost btn-small', 'Copy link', async () => { await copyText(t.payUrl); toast('Pay link copied — paste it anywhere'); }));
  } else {
    acts.appendChild(btn('btn btn-ghost btn-small', t.to.upi ? `Fix ${t.to.name}'s UPI ID` : `Add ${t.to.name}'s UPI ID`, () => focusUpi(t.to.name)));
  }
  const remind = el('a', { class: 'btn btn-ghost btn-small', target: '_blank', rel: 'noopener', href: whatsappUrl(transferMessage(t, S.title)) }, 'Remind');
  acts.appendChild(remind);
  return row;
}

function focusUpi(name) {
  const idx = S.people.findIndex(p => p.name === name);
  const inputs = $$('#whoPaid .paid-upi');
  const input = inputs[idx];
  if (input) { input.hidden = false; input.focus(); }
  toast(`Enter ${name}'s UPI ID under “Who paid?” — it is used for ${name} only`);
}

// What to say about UPI IDs for the current result, or '' when there is nothing to say.
// (a) settlement is shown: who still needs a UPI ID, a clash, or a UPI ID at the top that is not used
function upiNote(model) {
  if (model.clashNames.length) return upiClashNote(model.clashNames);
  const out = [];
  if (model.missingUpi.length) out.push(upiMissingNote(model.missingUpi));
  if (model.upiNotUsed) out.push(UPI_ID_NOT_USED);
  return out.join('\n');
}
// (b) nobody has said who paid yet: it is not known who receives the money, so nobody is asked to
// pay a UPI ID — everybody, including whoever paid, is asked to say who paid
function askNote(model) {
  const out = [];
  if (model.clashNames.length) out.push(upiClashNote(model.clashNames));
  else if (model.upiFromTop) out.push(upiOnOwnCard(model.upiFromTop.person.name));
  else if (model.missingUpi.length) out.push(upiMissingNote(model.missingAskers));
  if (model.payeeUnknown) out.push(UPI_OWNER_UNKNOWN);
  else if (!model.clashNames.length && !model.upiFromTop && model.upiUnusedAsk) out.push(UPI_ID_NOT_USED);
  return out.join('\n');
}

function renderResult() {
  $('#upiId').value = S.upi;
  const r = currentSplit();
  $('#resultTitle').textContent = S.title + ' — ready';
  const modeLabel = { equal: 'equal split', items: 'by item', fixed: 'fixed amounts' }[S.mode];
  $('#resultMeta').textContent = `Total ${inr(r.total)} · ${S.people.length} ${S.people.length === 1 ? 'person' : 'people'} · ${modeLabel}`;
  const wrap = $('#resultCards');
  wrap.innerHTML = '';
  $('#settleList').innerHTML = '';
  $('#resultSettle').hidden = true;
  $('#whoNote').hidden = true;
  if (r.error) {
    wrap.innerHTML = `<p class="lp-chip err">${escapeHtml(r.error)}</p>`;
    $('#settleWrap').hidden = true;
    return;
  }
  const model = currentModel();
  // "Your UPI ID" is asked for before anybody has said who paid; from then on the UPI ID that
  // counts is each receiver's own, under "Who paid?"
  $('#upiSetup').hidden = model.state.entered;
  const vpaOk = UPI_RE.test(S.upi);
  if (!model.state.entered && S.upi && !vpaOk) wrap.appendChild(el('p', { class: 'upi-err' }, 'That UPI ID doesn\'t look right — format: name@bank'));

  if (model.phase === 'settle') {
    // Payments are entered and add up: only the settlement transfers are shown and shared.
    $('#settleSummary').textContent = model.who.text;
    $('#resultSettle').hidden = false;
    if (model.transfers.length) {
      model.transfers.forEach(t => $('#settleList').appendChild(transferRow(t)));
      const n = model.transfers.length;
      $('#settleList').appendChild(el('p', { class: 'hint small' }, n === 1 ? 'This one payment clears every balance.' : `These ${n} payments clear every balance — the fewest possible for this bill.`));
    } else {
      $('#settleList').appendChild(el('p', { class: 'settle-done' }, 'All settled — nobody owes anything.'));
    }
    const extra = upiNote(model);
    if (extra) $('#settleList').appendChild(el('p', { class: 'hint small' }, extra));
  } else {
    // Before anyone has said who paid — or while the amounts paid do not add up —
    // each share is listed. Nobody is asked to pay any UPI ID here: a card only carries a link
    // made out to the card holder himself, with his own UPI ID.
    if (model.phase === 'blocked') {
      const note = $('#whoNote');
      note.hidden = false;
      note.className = 'mismatch warn';
      note.textContent = model.who.text;
    }
    model.cards.forEach((c, i) => {
      const card = shareCard(c, i);
      const acts = card.querySelector('.rc-actions');
      if (model.phase === 'blocked') {
        acts.innerHTML = '';
        acts.appendChild(el('span', { class: 'hint small' }, 'Payments are on hold until the amounts paid add up to the bill total.'));
      } else {
        // nobody has said who paid: a card is never sent to anybody as a request to pay — the
        // full summary below (it asks "Who paid?") is what gets shared. The one link that stays
        // is the UPI request made out to the card holder himself, with his own UPI ID: it is for
        // whoever owes him, once it is known who paid.
        acts.querySelectorAll('a').forEach(a => { if (!String(a.getAttribute('href') || '').startsWith('upi:')) a.remove(); });
        acts.querySelectorAll('button').forEach(b => b.remove());
        const who = (model.receiverNames || []).join(' and ');
        acts.appendChild(el('span', { class: 'hint small' }, c.self
          ? 'This request is made out to you, with your own UPI ID — nothing to pay on this card.'
          : who
            ? `Or say who paid under “Who paid?” below — the money goes to ${who}.`
            : 'Nobody has said who paid yet — nobody is asked to pay.'));
      }
      wrap.appendChild(card);
    });
    if (model.phase === 'ask') {
      const note = $('#whoNote');
      note.hidden = false;
      note.className = 'hint who-ask';
      note.textContent = model.who.text;
      const extra = askNote(model);
      if (extra) note.textContent += '\n' + extra;
    }
  }

  // share the summary (follows the phase: question, blocked note, or settlement transfers)
  const text = summaryText(model);
  const all = el('div', { class: 'result-card' });
  all.style.gridColumn = '1 / -1';
  all.innerHTML = `<div class="rc-head"><b>Send the full summary</b></div>`;
  const allActs = el('div', { class: 'rc-actions' });
  allActs.appendChild(el('a', { class: 'btn btn-primary', target: '_blank', rel: 'noopener', href: whatsappUrl(text) }, 'Share on WhatsApp'));
  allActs.appendChild(btn('btn btn-ghost', 'Copy summary', async () => { await copyText(text); toast('Summary copied'); }));
  all.appendChild(allActs);
  wrap.appendChild(all);

  // who paid (always available — it is how the result moves from shares to settlement)
  $('#settleWrap').hidden = false;
  renderWhoPaid(r);
}

// ---------- who paid ----------
function renderWhoPaid(r) {
  const box = $('#whoPaid');
  box.innerHTML = '';
  const paying = anyPaid();
  if (!paying) {
    // Nobody has said who paid yet. A single-person bill has nothing to settle. Otherwise each
    // person can say what they paid ("paid full bill" included); an own UPI ID is only asked
    // of whoever receives the money, when that is known already (one own UPI ID entered, or
    // "Your UPI ID" is somebody's own ID).
    if (S.people.length < 2) {
      const more = document.createElement('p');
      more.className = 'hint small paid-more';
      more.textContent = 'This bill has one person — there is nobody to settle up with.';
      box.appendChild(more);
      return;
    }
    const receivers = r.receivers || [];
    (receivers.length ? receivers : S.people).forEach(p => box.appendChild(paidRow(p, r, paying)));
    return;
  }
  // somebody has said what they paid: every person has a row — what they paid, and the UPI ID
  // for money that has to come to them
  r.shares.forEach(s => box.appendChild(paidRow(s.person, r, paying)));
}

// One person under "Who paid?": what they paid, and their own UPI ID.
function paidRow(p, r, paying) {
  const row = document.createElement('div');
  row.className = 'paid-row';
  const upiBox = `<input class="paid-upi" placeholder="UPI ID to receive money" value="${escapeHtml(p.upi || '')}" aria-label="UPI ID of ${escapeHtml(p.name)}" autocomplete="off" />`;
  // before anybody has said who paid, an own UPI ID is only asked of whoever receives the money
  const askUpi = paying || (r.receivers || []).some(x => x.id === p.id);
  row.innerHTML = `
    <span class="paid-who"><span class="avatar" style="background:${p.color}">${escapeHtml(initial(p.name))}</span><span class="paid-name">${escapeHtml(p.name)}</span></span>
    <span class="paid-in${askUpi ? '' : ' paid-in-2'}">
      ${askUpi && !paying ? upiBox : ''}
      <input class="paid-amt" inputmode="decimal" placeholder="paid ₹" value="${escapeHtml(S.paid[p.id] ?? '')}" aria-label="amount paid by ${escapeHtml(p.name)}" />
      <button class="chip paid-full" title="${escapeHtml(p.name)} paid the whole bill">paid full bill</button>
      ${askUpi && paying ? upiBox : ''}
    </span>`;
  const amt = row.querySelector('.paid-amt');
  amt.addEventListener('change', e => {
    // "1,000" is 1000; blank clears; negative or unreadable is rejected — the old value stays
    const v = readAmountInput(e.target.value);
    if (!v.empty && v.value == null) {
      toast('An amount paid must be a number of ₹0 or more');
      e.target.value = S.paid[p.id] ?? '';
      return;
    }
    if (v.empty) delete S.paid[p.id];
    else S.paid[p.id] = v.value;
    save(); refreshResultKeepingFocus();
  });
  row.querySelector('.paid-full').addEventListener('click', () => {
    // "paid full bill" = exactly the bill total: what the printed total says when one is
    // printed, otherwise what the items add up to
    S.paid = {};
    S.paid[p.id] = billAmount(r);
    save(); renderResult();
    toast(`${p.name} paid the full bill`);
  });
  row.querySelector('.paid-upi')?.addEventListener('change', e => {
    // an own UPI ID is the UPI ID of whoever receives the money — it is only ever used for this person
    const v = e.target.value.trim();
    if (v && !anyPaid() && !(r.receivers || []).some(x => x.id === p.id)) {
      toast('First enter who paid — an own UPI ID belongs to whoever receives the money');
      e.target.value = p.upi || '';
      return;
    }
    if (v && !UPI_RE.test(v)) toast('That UPI ID doesn\'t look right — format: name@bank');
    p.upi = v;
    save(); renderResult();
  });
  return row;
}

// has anybody said what they paid? (a blank box does not count)
function anyPaid() { return Object.keys(S.paid).length > 0; }

// The amount to settle: the printed bill total when there is one, otherwise the items with charges less discounts.
function billAmount(r) {
  return S.billTotal != null && S.billTotal !== '' ? Number(S.billTotal) : r.total;
}

// redraw the result without throwing away the box the person is typing in
function refreshResultKeepingFocus() {
  const a = document.activeElement;
  const cls = a && (a.classList.contains('paid-amt') ? 'paid-amt' : a.classList.contains('paid-upi') ? 'paid-upi' : null);
  const rows = $$('#whoPaid .paid-row');
  const idx = cls ? rows.indexOf(a.closest('.paid-row')) : -1;
  renderResult();
  if (cls && idx >= 0) $$('#whoPaid .' + cls)[idx]?.focus();
}

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = t; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
  }
}

$('#btnSpeakResult').addEventListener('click', () => {
  const r = currentSplit();
  if (r.error || !r.shares.length) { toast('Create the split first'); return; }
  const parts = r.shares.map(s => `${s.person.name} ke ${Math.round(s.amount)} rupaye`).join('. ');
  const ok = speakHindi(`${S.title}. Total ${Math.round(r.total)} rupaye. ${parts}.`);
  if (!ok) toast('This browser cannot read aloud');
});

$('#btnNew').addEventListener('click', () => {
  const upi = S.upi;
  S = emptyState(); S.upi = upi;
  $('#billTitle').value = 'Bill';
  $('#billText').value = '';
  save(); renderItems(); renderPeople(); setStep(1);
  toast('New bill ready');
});

// ---------- init ----------
function init() {
  load();
  $('#billTitle').value = S.title || 'Bill';
  renderItems(); renderPeople();
  setStep(S.items.length ? Math.min(S.step || 1, 4) : 1);
  const io = new IntersectionObserver((es) => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12 });
  $$('.reveal').forEach(node => io.observe(node));
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}
window.__hs = true; window.__hsStateVersion = STATE_V; window.__hsStorageKey = STORAGE_KEY;
try { sessionStorage.removeItem('hsr'); } catch {}
init();
