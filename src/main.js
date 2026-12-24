// HisaabSplit — main app
import { parseBillText, parseSpokenItems, parsePeopleCommand, parseSplitCommand } from './parser.js';
import { computeSplit, itemsSum, itemTotal, inr, computeBalances, settle } from './split.js';
import { upiLink, payPageLink, whatsappText, whatsappUrl, UPI_RE } from './upi.js';
import { SAMPLES } from './samples.js';
import { listen, recognitionSupported, speakHindi } from './speech.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const COLORS = ['#e7b72e','#b7bd3a','#7fb069','#d08c1e','#9aa22b','#c2b280','#8fa31e','#e3c567'];

// ---------- state ----------
// v:2 — saved bills from older versions used a broken price model (line total
// treated as unit price); discard them on load so wrong totals never reappear.
const STATE_V = 2;
const emptyState = () => ({
  v: STATE_V, title: 'Bill', items: [], extras: [], billTotal: null,
  people: [], mode: 'equal', fixed: {}, paid: {}, upi: '', step: 1,
});
let S = emptyState();
let seq = 1;
const nid = () => 'id' + (seq++);
let activeRec = null;

function save() { try { localStorage.setItem('hisaabsplit', JSON.stringify(S)); } catch {} }
function load() {
  try {
    const raw = localStorage.getItem('hisaabsplit');
    if (raw) {
      const p = JSON.parse(raw);
      if (p && p.v === STATE_V) S = { ...emptyState(), ...p };
      else S = { ...emptyState(), upi: (p && p.upi) || '' }; // old version: keep only the UPI ID
    }
  } catch {}
}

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
      const items = parseSpokenItems(t);
      if (!items.length) { $('#heroStatus').textContent = 'Didn\'t catch that — try saying “2 chai 40”'; return; }
      heroRender(items, t);
    },
  });
});
$$('.chip.say').forEach(c => c.addEventListener('click', () => {
  heroRender(parseSpokenItems(c.dataset.say), c.dataset.say);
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
      li.querySelector('.i-qty').addEventListener('change', e => { it.qty = Math.max(1, parseInt(e.target.value) || 1); save(); renderTotals(); renderSplit(); });
      li.querySelector('.i-price').addEventListener('change', e => {
        const v = parseFloat(String(e.target.value).replace(/[,₹]/g, ''));
        it.price = isNaN(v) ? null : v; it.conf = isNaN(v) ? 'low' : 'ok'; save(); renderItems(); renderTotals(); renderSplit();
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
    li.querySelector('.e-label').addEventListener('change', e => { ex.label = e.target.value.trim() || 'Charge'; save(); renderSplit(); });
    li.querySelector('.e-amount').addEventListener('change', e => {
      const v = parseFloat(String(e.target.value).replace(/[,₹]/g, ''));
      ex.amount = isNaN(v) ? 0 : v; save(); renderTotals(); renderSplit();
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
  const v = parseFloat(String(e.target.value).replace(/[,₹]/g, ''));
  S.billTotal = (isNaN(v) || v < 0) ? null : v;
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

function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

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
  const items = r.items.length ? r.items : spoken;
  if (!items.length) { toast('No items found — keep a name and price on each line, like “naan 40”'); return; }
  S.items.push(...items.map(it => ({ ...it, id: nid() })));
  S.extras.push(...r.extras.map(e => ({ ...e, id: nid() })));
  if (r.billTotal != null) S.billTotal = r.billTotal;
  save(); renderItems(); renderSplit();
  toast(`${items.length} item${items.length>1?'s':''} added` + (r.extras.length ? ` + ${r.extras.length} charge${r.extras.length>1?'s':''}` : ''));
}

$('#addItemForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#itemName').value.trim();
  const price = parseFloat($('#itemPrice').value);
  if (!name) return;
  S.items.push({ id: nid(), name: name.replace(/\b\w/g, c => c.toUpperCase()), qty: 1, price: isNaN(price) ? null : price, conf: isNaN(price) ? 'low' : 'ok' });
  $('#itemName').value = ''; $('#itemPrice').value = '';
  save(); renderItems(); renderSplit();
});

$('#billTitle').addEventListener('change', e => { S.title = e.target.value.trim() || 'Bill'; save(); });
$('#receiptDate').textContent = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

// sample bills
$$('.sample-bill, .sample-card').forEach(b => b.addEventListener('click', () => {
  const s = SAMPLES[b.dataset.sample];
  S = { ...emptyState(), title: s.title, upi: S.upi, items: [], extras: [], people: [] };
  $('#billTitle').value = s.title;
  const r = parseBillText(s.text);
  S.items = r.items.map(it => ({ ...it, id: nid() }));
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
      const items = parseSpokenItems(t);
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
    const el = document.createElement('span');
    el.className = 'person-chip';
    el.innerHTML = `<span class="avatar" style="background:${p.color}">${escapeHtml(p.name[0] || '?')}</span>${escapeHtml(p.name)}<button class="rm" aria-label="remove ${escapeHtml(p.name)}">✕</button>`;
    el.querySelector('.rm').addEventListener('click', () => {
      S.people = S.people.filter(x => x.id !== p.id);
      S.items.forEach(it => { if (it.assignees) it.assignees = it.assignees.filter(id => id !== p.id); });
      delete S.fixed[p.id];
      delete S.paid[p.id];
      save(); renderPeople(); renderSplit();
    });
    wrap.appendChild(el);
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
      row.innerHTML = `<label>${escapeHtml(p.name)}</label><input inputmode="decimal" placeholder="₹ empty = split the rest" value="${S.fixed[p.id] ?? ''}" />`;
      row.querySelector('input').addEventListener('input', e => {
        const v = e.target.value.trim();
        if (v === '') delete S.fixed[p.id];
        else S.fixed[p.id] = parseFloat(v);
        save(); renderPreview();
      });
      list.appendChild(row);
    });
    area.appendChild(list);
    area.insertAdjacentHTML('beforeend', '<p class="fixed-note">Enter fixed amounts for anyone — the rest of the bill is split equally among the others.</p>');
  }
  renderPreview();
}

function renderPreview() {
  const box = $('#livePreview');
  if (!S.people.length || !S.items.length) { box.innerHTML = ''; return; }
  const r = computeSplit(splitArgs());
  if (r.error) { box.innerHTML = `<span class="lp-chip err">${escapeHtml(r.error)}</span>`; return; }
  box.innerHTML = r.shares.map(s =>
    `<span class="lp-chip"><span class="avatar" style="background:${s.person.color};width:20px;height:20px;font-size:.7rem">${escapeHtml(s.person.name[0])}</span> ${escapeHtml(s.person.name)}: <b>${inr(s.amount)}</b></span>`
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

function settlementNow() {
  const r = currentSplit();
  if (r.error || !r.shares.length) return { r, transfers: [], balances: [] };
  const balances = computeBalances(r.shares, S.paid);
  const transfers = settle(balances);
  return { r, transfers, balances };
}

function renderResult() {
  $('#upiId').value = S.upi;
  const r = currentSplit();
  $('#resultTitle').textContent = S.title + ' — ready';
  const modeLabel = { equal: 'equal split', items: 'by item', fixed: 'fixed amounts' }[S.mode];
  $('#resultMeta').textContent = `Total ${inr(r.total)} · ${S.people.length} ${S.people.length === 1 ? 'person' : 'people'} · ${modeLabel}`;
  const wrap = $('#resultCards');
  wrap.innerHTML = '';
  if (r.error) {
    wrap.innerHTML = `<p class="lp-chip err">${escapeHtml(r.error)}</p>`;
    $('#settleWrap').hidden = true;
    return;
  }
  const vpaOk = UPI_RE.test(S.upi);
  r.shares.forEach((s, idx) => {
    const card = document.createElement('div');
    card.className = 'result-card';
    card.style.animationDelay = (idx * 0.07) + 's';
    const link = vpaOk ? upiLink({ vpa: S.upi, payee: S.title, amount: s.amount, note: S.title }) : null;
    const payUrl = vpaOk ? payPageLink(location.origin, { vpa: S.upi, payee: S.title, amount: s.amount, note: S.title }) : null;
    card.innerHTML = `
      <div class="rc-head"><span class="avatar" style="background:${s.person.color}">${escapeHtml(s.person.name[0])}</span><b>${escapeHtml(s.person.name)}</b></div>
      <div class="rc-amount">${inr(s.amount)} <small>${s.amount === 0 ? '' : 'to pay'}</small></div>
      <div class="rc-break">${s.lines.slice(0, 4).map(l => escapeHtml(l.label)).join(' · ') || '—'}</div>
      <div class="rc-actions"></div>
      <div class="qr-box" hidden></div>`;
    const acts = card.querySelector('.rc-actions');
    if (link) {
      const pay = document.createElement('a');
      pay.className = 'btn btn-primary'; pay.href = link; pay.textContent = 'UPI request';
      acts.appendChild(pay);
      const qr = document.createElement('button');
      qr.className = 'btn btn-ghost'; qr.textContent = 'QR code';
      qr.addEventListener('click', () => showQr(card.querySelector('.qr-box'), link));
      acts.appendChild(qr);
      const cp = document.createElement('button');
      cp.className = 'btn btn-ghost'; cp.textContent = 'Copy pay link';
      cp.addEventListener('click', async () => { await copyText(payUrl); toast('Pay link copied — paste it anywhere'); });
      acts.appendChild(cp);
    } else {
      const b = document.createElement('button');
      b.className = 'btn btn-ghost'; b.textContent = S.upi ? 'Fix the UPI ID' : 'Add your UPI ID above';
      b.addEventListener('click', () => $('#upiId').focus());
      acts.appendChild(b);
    }
    const wa = document.createElement('a');
    wa.className = 'btn btn-ghost'; wa.target = '_blank'; wa.rel = 'noopener';
    wa.textContent = 'WhatsApp';
    wa.href = whatsappUrl(`${s.person.name}, your share for ${S.title} is ${inr(s.amount)}.` + (payUrl ? `\nPay here: ${payUrl}` : '') + '\n— HisaabSplit');
    acts.appendChild(wa);
    wrap.appendChild(card);
  });
  if (S.upi && !vpaOk) {
    wrap.insertAdjacentHTML('afterbegin', '<p class="upi-err">That UPI ID doesn\'t look right — format: name@bank</p>');
  }
  // everyone together on WhatsApp (pay page links are tappable there)
  const all = document.createElement('div');
  all.className = 'result-card';
  all.style.gridColumn = '1 / -1';
  all.innerHTML = `<div class="rc-head"><b>Send the full summary</b></div>`;
  const allActs = document.createElement('div');
  allActs.className = 'rc-actions';
  const { transfers } = settlementNow();
  const payLinks = {};
  if (vpaOk) r.shares.forEach(s => { if (s.amount > 0) payLinks[s.person.id] = payPageLink(location.origin, { vpa: S.upi, payee: S.title, amount: s.amount, note: S.title }); });
  const settleLines = transfers.map(t => `${t.from.name} → ${t.to.name}: ${inr(t.amount)}`);
  const waText = whatsappText({ title: S.title, shares: r.shares, payerVpa: vpaOk ? S.upi : null, inrFmt: inr, payLinks, settleLines });
  const waAll = document.createElement('a');
  waAll.className = 'btn btn-primary'; waAll.target = '_blank'; waAll.rel = 'noopener';
  waAll.href = whatsappUrl(waText); waAll.textContent = 'Share on WhatsApp';
  const cpAll = document.createElement('button');
  cpAll.className = 'btn btn-ghost'; cpAll.textContent = 'Copy summary';
  cpAll.addEventListener('click', async () => { await copyText(waText); toast('Summary copied'); });
  allActs.appendChild(waAll); allActs.appendChild(cpAll);
  all.appendChild(allActs);
  wrap.appendChild(all);

  // who owes whom
  $('#settleWrap').hidden = false;
  renderWhoPaid(r);
  renderSettle();
}

// ---------- who paid + settle up ----------
function renderWhoPaid(r) {
  const box = $('#whoPaid');
  box.innerHTML = '';
  r.shares.forEach(s => {
    const p = s.person;
    const row = document.createElement('div');
    row.className = 'paid-row';
    row.innerHTML = `
      <span class="paid-who"><span class="avatar" style="background:${p.color}">${escapeHtml(p.name[0])}</span>${escapeHtml(p.name)}</span>
      <input class="paid-amt" inputmode="decimal" placeholder="paid ₹" value="${S.paid[p.id] ?? ''}" aria-label="amount paid by ${escapeHtml(p.name)}" />
      <button class="chip paid-full" title="${escapeHtml(p.name)} paid the whole bill">paid full bill</button>
      <input class="paid-upi" placeholder="UPI ID (optional)" value="${escapeHtml(p.upi || '')}" aria-label="UPI ID of ${escapeHtml(p.name)}" autocomplete="off" />`;
    row.querySelector('.paid-amt').addEventListener('input', e => {
      const v = e.target.value.trim();
      if (v === '') delete S.paid[p.id];
      else S.paid[p.id] = v;
      save(); renderSettle();
    });
    row.querySelector('.paid-full').addEventListener('click', () => {
      S.paid = {};
      S.paid[p.id] = String(r.total);
      save(); renderWhoPaid(r); renderSettle();
      toast(`${p.name} paid the full bill`);
    });
    row.querySelector('.paid-upi').addEventListener('change', e => {
      const v = e.target.value.trim();
      if (v && !UPI_RE.test(v)) toast('That UPI ID doesn\'t look right — format: name@bank');
      p.upi = v;
      save(); renderSettle();
    });
    box.appendChild(row);
  });
}

function renderSettle() {
  const list = $('#settleList');
  list.innerHTML = '';
  const { r, transfers, balances } = settlementNow();
  if (r.error) return;
  const anyPaid = balances.some(b => b.paid > 0);
  if (!anyPaid) {
    list.innerHTML = '<p class="hint">Enter who paid above — the fewest payments to settle will appear here.</p>';
    return;
  }
  if (!transfers.length) {
    list.innerHTML = '<p class="settle-done">All settled — nobody owes anything.</p>';
    return;
  }
  transfers.forEach(t => {
    const row = document.createElement('div');
    row.className = 'settle-row';
    const toUpi = t.to.upi && UPI_RE.test(t.to.upi) ? t.to.upi : null;
    const note = S.title;
    const link = toUpi ? upiLink({ vpa: toUpi, payee: t.to.name, amount: t.amount, note }) : null;
    const payUrl = toUpi ? payPageLink(location.origin, { vpa: toUpi, payee: t.to.name, amount: t.amount, note }) : null;
    row.innerHTML = `
      <span class="settle-text"><b>${escapeHtml(t.from.name)}</b> pays <b>${escapeHtml(t.to.name)}</b> <b class="settle-amt">${inr(t.amount)}</b></span>
      <span class="settle-actions"></span>
      <div class="qr-box" hidden></div>`;
    const acts = row.querySelector('.settle-actions');
    if (link) {
      const pay = document.createElement('a');
      pay.className = 'btn btn-primary btn-small'; pay.href = link; pay.textContent = 'Pay via UPI';
      acts.appendChild(pay);
      const qr = document.createElement('button');
      qr.className = 'btn btn-ghost btn-small'; qr.textContent = 'QR';
      qr.addEventListener('click', () => showQr(row.querySelector('.qr-box'), link));
      acts.appendChild(qr);
      const wa = document.createElement('a');
      wa.className = 'btn btn-ghost btn-small'; wa.target = '_blank'; wa.rel = 'noopener'; wa.textContent = 'Remind';
      wa.href = whatsappUrl(`${t.from.name}, please pay ${inr(t.amount)} to ${t.to.name} for ${S.title}.\nPay here: ${payUrl}\n— HisaabSplit`);
      acts.appendChild(wa);
    } else {
      const b = document.createElement('button');
      b.className = 'btn btn-ghost btn-small'; b.textContent = `Add ${t.to.name}'s UPI ID`;
      b.addEventListener('click', () => {
        const inputs = $$('#whoPaid .paid-upi');
        const idx = S.people.findIndex(p => p.id === t.to.id);
        inputs[idx]?.focus();
        toast(`Enter ${t.to.name}'s UPI ID above to enable payments`);
      });
      acts.appendChild(b);
    }
    list.appendChild(row);
  });
  const n = transfers.length;
  list.insertAdjacentHTML('beforeend', `<p class="hint small">${n} payment${n > 1 ? 's' : ''} clears every balance${n > 1 ? ' — the fewest possible for this bill' : ''}.</p>`);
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
  $$('.reveal').forEach(el => io.observe(el));
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}
window.__hs = true; try { sessionStorage.removeItem('hsr'); } catch {}
init();
