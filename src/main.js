// BillBarabar — main app
import { parseBillText, parseSpokenItems, parsePeopleCommand, parseSplitCommand } from './parser.js';
import { computeSplit, itemsSum, itemTotal, inr } from './split.js';
import { UPI_RE, whatsappUrl } from './upi.js';
import { makeId } from './ids.js';
import { STATE_V, STORAGE_KEY, emptyState, loadState, saveState, readSaved, readAmountInput, parseDiscountAmount } from './state.js';
import {
  resultModel, summaryText, shareMessage, transferMessage, typedPrice,
  UPI_ID_NOT_USED, UPI_OWNER_UNKNOWN, UPI_MISSING, upiMissingNote, upiOnOwnCard, upiClashNote,
  receiverUpiRows, shareBlockWarning, fixedLabel, scanReview,
} from './views.js';
import { escapeHtml, el, initial, safeColor } from './render.js';
import { SAMPLES } from './samples.js';
import { listen, recognitionSupported, speakHindi } from './speech.js';
import {
  PAY_NOTE, addPayment, undoPayment, markFullyPaid, transferStatus, billTotals,
  withRemaining, applyRemaining, paymentsChangedWarning, statusText, totalsText, dateLabel,
  todayISO, dropPersonPayments,
} from './payments.js';
import { scanWithAI, aiScanOn, setAiScan } from './scan.js';
import { scanSourceLabel, SCAN_NOTE } from './scanparse.js';
import {
  readBook, writeBook, saveBill, renameBill, deleteBill, findBill, billMeta, savedWhen,
  billFromSaved, cleanBillName, bookIsEmpty,
} from './bills.js';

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

// The saved-bill book is a second localStorage key, so nothing about the bill on screen,
// the UPI ID or the theme is touched by saving a copy.
let book = readBook(window.localStorage);
let pendingOpen = '';          // the saved bill a second tap would open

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
    li.innerHTML = `<span>${escapeHtml(it.name)}${it.qty > 1 ? ' × ' + it.qty : ''}</span><span>${it.price != null ? inr(amt) : '—'}</span>`;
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
  const was = S.step;
  S.step = n; save();
  // The bar has three tabs (Upload · Split · Share) while the app keeps four steps: "Split" is two
  // halves, who's in and how. A tab carries data-phase, the halves carry data-step.
  const phase = n <= 1 ? 1 : n <= 3 ? 2 : 4;
  $$('.ws-step').forEach(b => {
    if (b.classList.contains('substep')) return; // the two halves are synced below
    const key = b.dataset.phase ? +b.dataset.phase : +b.dataset.step;
    const on = key === phase;
    b.classList.toggle('active', on);
    b.classList.toggle('done', key < phase);
    // the tabs are a tablist: the current one is the only stop in the tab order
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
  });
  $$('.substep').forEach(b => {
    const on = +b.dataset.step === n;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.tabIndex = on ? 0 : -1;
  });
  const sub = $('#subSteps');
  if (sub) sub.hidden = !(n === 2 || n === 3);
  // one Back button for the whole card, sitting in the progress bar; there is nowhere to go from
  // the first step, so it is not there at all until there is
  const back = $('#btnBack');
  if (back) {
    const backTo = Math.max(1, n - 1);
    back.dataset.goto = String(backTo);
    back.hidden = n === 1;
    back.setAttribute('aria-label', backTo === 1 ? 'Back to the bill' : backTo === 2 ? 'Back to the people' : 'Back to the split');
  }
  for (let i = 1; i <= 4; i++) $('#panel-' + i).hidden = i !== n;
  if (n === 3) renderSplit();
  if (n === 4) renderResult();
  // One panel is swapped for another, and the page gets shorter or taller underneath the person:
  // the browser keeps the old scroll offset, which is how "Next: who was there?" left them staring
  // at the marketing sections far below the app. Bring the top of the app card back up under the
  // sticky header, where the step tabs and the new panel's title are.
  if (n !== was) scrollToApp();
}

// scrollToApp() — put the top of the workspace under the sticky header (never past the top of the
// page). Guarded: a browser without window.scrollTo, or a test, simply does nothing.
function scrollToApp() {
  const card = document.querySelector('.workspace') || $('#app');
  if (!card || typeof window.scrollTo !== 'function') return;
  const nav = document.querySelector('.nav');
  const navH = nav && nav.getBoundingClientRect ? nav.getBoundingClientRect().height || 0 : 0;
  const want = () => {
    const here = window.scrollY || window.pageYOffset || 0;
    const top = card.getBoundingClientRect ? card.getBoundingClientRect().top : 0;
    return Math.max(0, Math.round(here + top - navH - 10));
  };
  const y = want();
  try { window.scrollTo({ top: y, behavior: 'smooth' }); } catch { window.scrollTo(0, y); }
  // A smooth scroll is dropped when the page grows or shrinks underneath it: clearing a bill swaps a
  // long summary for a short empty panel and the animation stopped ~180 px short, which is enough to
  // leave the samples showing instead of the bill. Once it has had its moment, check where the card
  // actually ended up and, only if it is off, put it there without an animation.
  if (typeof setTimeout !== 'function') return;
  setTimeout(() => {
    if (!card.isConnected || !card.getBoundingClientRect) return;
    const top = card.getBoundingClientRect().top;
    if (Math.abs(top - (navH + 10)) <= 24) return;
    const fix = want();
    try { window.scrollTo({ top: fix, behavior: 'auto' }); } catch { window.scrollTo(0, fix); }
  }, 500);
}
$$('.ws-step').forEach(b => b.addEventListener('click', () => setStep(+b.dataset.step)));
// the step bar is a tablist, so the arrow keys walk it and the focus follows the step
$('.ws-steps').addEventListener('keydown', (e) => {
  const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!step) return;
  e.preventDefault();
  const next = Math.min(4, Math.max(1, (S.step || 1) + step));
  setStep(next);
  $(`.ws-step[data-step="${next}"]`)?.focus();
});
$$('[data-goto]').forEach(b => b.addEventListener('click', () => setStep(+b.dataset.goto)));
$('#subSteps')?.addEventListener('keydown', (e) => {
  const dir = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
  if (!dir) return;
  e.preventDefault();
  const next = dir > 0 ? 3 : 2;
  setStep(next);
  $(`.substep[data-step="${next}"]`)?.focus();
});

// "Try a sample bill" is a link, not a row of buttons fighting the three tiles for attention
$('#btnSampleToggle').addEventListener('click', () => {
  const row = $('#sampleRow');
  row.hidden = !row.hidden;
  $('#btnSampleToggle').setAttribute('aria-expanded', String(!row.hidden));
  if (!row.hidden) row.querySelector('.sample-bill')?.focus();
});

function renderItems() {
  const ul = $('#itemList');
  ul.innerHTML = '';
  if (!S.items.length) {
    // an empty list says what will be here without a paragraph of instructions: a receipt icon,
    // then three faded lines shaped exactly like the real ones
    ul.innerHTML = `<li class="empty-state">
      <span class="empty-ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12v18l-2-1.4L14 21l-2-1.4L10 21l-2-1.4L6 21z"/><path d="M9 8h6M9 12h4"/></svg></span>
      <span class="empty-title">No lines yet</span>
      <span class="empty-rows" aria-hidden="true">
        <span class="empty-row"><i>Paneer Tikka</i><i>×1</i><b>₹240</b></span>
        <span class="empty-row"><i>Butter Naan</i><i>×3</i><b>₹180</b></span>
        <span class="empty-row"><i>GST 5%</i><i></i><b>₹21</b></span>
      </span>
    </li>`;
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
      else if (!isDiscountLabel(label) && !/round\s*off/i.test(label) && ex.amount < 0) ex.amount = Math.abs(ex.amount);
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
  // a scanned bill usually brings its GST with it: open the disclosure and count what is in it,
  // so nothing is hidden that the bill actually printed
  const box = $('#chargesBox'), count = $('#chargesCount');
  if (box && S.extras.length && !box.open) box.open = true;
  if (count) {
    count.hidden = !S.extras.length;
    count.textContent = S.extras.length ? String(S.extras.length) : '';
  }
}

$('#addChargeBtn').addEventListener('click', () => {
  $('#chargesBox').open = true;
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

// photo OCR — camera or gallery, then a crop step, then the reading
let pendingPhoto = null;     // the file waiting to be cropped
let cropSel = null;          // the selection on screen, in display pixels
let cropSize = null;         // the photo's size, noted when it loads (the preview is gone by read time)

// The scanning switch: on by default. Off keeps every photo on the device (Tesseract only).
$('#scanAi').checked = aiScanOn(window.localStorage);
$('#scanNote').textContent = SCAN_NOTE;
$('#scanAi').addEventListener('change', (e) => {
  setAiScan(window.localStorage, e.target.checked);
  toast(e.target.checked
    ? 'AI scanning on — photos are sent to the scanning service to be read'
    : 'AI scanning off — photos are read on your device');
});

$('#btnPhoto').addEventListener('click', () => $('#fileInput').click());
$('#btnGallery').addEventListener('click', () => $('#galleryInput').click());
for (const id of ['#fileInput', '#galleryInput']) {
  $(id).addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) pickPhoto(file);
  });
}

// A photo that could not be opened used to leave the crop step on a black square with no word
// about it, and the failure only showed up later as "OCR couldn't run — check your internet".
// So the file is checked first: right kind, small enough, and an image the browser can decode.
export const PHOTO_LIMIT = { maxBytes: 15 * 1024 * 1024 };
function pickPhoto(file) {
  const type = String(file.type || '').toLowerCase();
  const name = String(file.name || '').toLowerCase();
  const heic = /^image\/(heic|heif)$/.test(type) || /\.(heic|heif)$/.test(name);
  if (!type.startsWith('image/') || heic) {
    toast(heic
      ? 'The browser cannot open an iPhone HEIC photo — in Photos use “Share as JPEG”, or pick another photo'
      : 'That file is not a photo — pick a JPEG or PNG of the bill');
    return;
  }
  if (file.size > PHOTO_LIMIT.maxBytes) {
    toast(`That photo is ${(file.size / (1024 * 1024)).toFixed(1)} MB — please use one under 15 MB`);
    return;
  }
  openCrop(file);
}

// ---- crop step ----
function openCrop(file) {
  pendingPhoto = file;
  cropSel = null;
  cropSize = null;
  const box = $('#cropBox');
  box.hidden = true; box.style.left = box.style.top = box.style.width = box.style.height = '';
  const img = $('#cropImg');
  img.onload = () => {
    // the real pixel size is noted now: by the time "Read the selection" runs the preview has
    // already been cleared, and reading the size then gave 0×0 and an empty crop
    cropSize = img.naturalWidth ? { width: img.width, height: img.height, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight } : null;
    if (!cropSize) { photoUnreadable(); return; }
    $('#cropHint').textContent = 'Drag a box around the bill, or read the whole photo.';
  };
  img.onerror = () => photoUnreadable();
  img.src = URL.createObjectURL(file);
  $('#cropModal').hidden = false;
  document.body.classList.add('cropping');
}

// The file is an image by name but the browser cannot decode it (damaged photo, HEIC on an
// Android phone, a PDF renamed to .jpg). Close the crop step and say what to do instead.
function photoUnreadable() {
  closeCrop();
  toast('That photo could not be opened — try another one, or type/speak the bill');
}
function closeCrop() {
  const img = $('#cropImg');
  if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
  img.removeAttribute('src');
  $('#cropModal').hidden = true;
  document.body.classList.remove('cropping');
  pendingPhoto = null; cropSel = null;
}
$('#cropCancel').addEventListener('click', closeCrop);
$('#cropFull').addEventListener('click', () => { const f = pendingPhoto; closeCrop(); if (f) runOcr(f, null); });
$('#cropRead').addEventListener('click', () => {
  const f = pendingPhoto;
  const sel = cropSel;
  const size = cropSize;
  if (!f) return;
  if (!sel) { toast('Drag a box on the photo first — or tap “Read the whole photo”'); return; }
  closeCrop();
  runOcr(f, sel, size);
});

// drag a selection on the photo
(function cropDrag() {
  const stage = $('#cropStage');
  const box = $('#cropBox');
  let start = null;
  const point = (e) => {
    const r = stage.getBoundingClientRect();
    return { x: Math.max(0, Math.min(r.width, e.clientX - r.left)), y: Math.max(0, Math.min(r.height, e.clientY - r.top)) };
  };
  stage.addEventListener('pointerdown', (e) => {
    if (!pendingPhoto) return;
    start = point(e);
    box.hidden = false;
    box.style.left = start.x + 'px'; box.style.top = start.y + 'px';
    box.style.width = '0px'; box.style.height = '0px';
    stage.setPointerCapture?.(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (!start) return;
    const p = point(e);
    const x = Math.min(start.x, p.x), y = Math.min(start.y, p.y);
    box.style.left = x + 'px'; box.style.top = y + 'px';
    box.style.width = Math.abs(p.x - start.x) + 'px'; box.style.height = Math.abs(p.y - start.y) + 'px';
    cropSel = { x, y, w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
  });
  const end = () => { if (!start) return; start = null; if (cropSel && (cropSel.w < 12 || cropSel.h < 12)) { cropSel = null; box.hidden = true; } };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);
})();

// ---- read the photo ----
// The photo is read in two ways. First the AI scan: the cropped, compressed photo goes to
// /api/scan, which asks a vision model for the lines. If that is switched off, not deployed, slow
// or unsure, the same photo is read on the device with Tesseract — so scanning never becomes the
// only way to get a bill in.
async function runOcr(file, sel, size) {
  const st = $('#ocrStatus');
  const sk = $('#scanSkeleton');

  // The status line and the skeleton go up and down together: while a photo is being read the
  // card should look like a bill being read, not like a stalled page.
  function reading(on, message) {
    st.hidden = !on;
    if (sk) sk.hidden = !on;
    if (on && message) st.textContent = message;
  }

  const cropped = await cropForPhoto(file, sel, size);
  lastPhoto = cropped;
  lastAiFail = null;

  if (aiScanOn(window.localStorage)) {
    reading(true, 'Scanning the bill…');
    const ai = await scanWithAI(cropped);
    if (ai.ok) {
      reading(false);
      applyScan(ai.review, 'ai');
      return;
    }
    if (ai.reason !== 'disabled' && ai.reason !== 'busy') {
      // kept, not just toasted: a toast disappears, and the person is left looking at a device
      // reading of a photo the AI could probably have read, with no way to try again
      lastAiFail = { error: ai.error, reason: ai.reason };
      toast(`${ai.error} Reading the photo on your device instead…`);
    }
  }

  reading(true, 'Reading the bill…');
  try {
    const text = await readOnDevice(cropped, (p) => { st.textContent = `Reading the bill… ${Math.round(p * 100)}%`; });
    reading(false);
    if (!text.trim()) { toast('Couldn\'t read the bill — try a tighter crop, or speak/type the items'); return; }
    $('#pasteBox').hidden = false;
    $('#billText').value = text.trim();
    const r = parseBillText(text);
    if (r.items.length) {
      S.items = []; S.extras = []; S.billTotal = null;
      const beforeItems = 0;
      const beforeExtras = 0;
      applyBillText(text);
      $('#pasteBox').hidden = true;
      lastScan = {
        source: 'device',
        itemIds: S.items.slice(beforeItems).map(i => i.id),
        chargeIds: S.extras.slice(beforeExtras).map(c => c.id),
        total: S.billTotal,
        repaired: !!r.repaired,
      };
      showScanReview();
      toast(`Found ${r.items.length} items from the photo — give them a quick check`);
    } else {
      $('#ocrReview').hidden = false;
      $('#ocrReview').className = 'ocr-review warn';
      $('#ocrReview').innerHTML = '<p class="ocr-msg">That photo could not be read well enough to find any items. '
        + 'Try a tighter, sharper photo — or type the lines below, or speak them.</p>' + aiFailHtml();
      wireRetryAI();
      toast('That photo could not be read — try a sharper one');
    }
  } catch {
    reading(false);
    toast('The photo could not be read — check your internet, or speak/type the items');
  }
}

// The on-device reader. Tesseract is loaded on demand so a bill that was typed or scanned by AI
// never pays for downloading it; tests replace it through window.__hsPhoto.setDeviceReader.
let deviceReader = null;
async function readOnDevice(blob, onProgress) {
  if (deviceReader) return deviceReader(blob, onProgress);
  const { ocrImage } = await import('./ocr.js');
  return ocrImage(blob, onProgress);
}

// The crop, when one was drawn. cropPhoto hands the photo back untouched if anything is off,
// which is what keeps a bad rectangle from turning into an empty image.
async function cropForPhoto(file, sel, size) {
  if (!sel || !size) return file;
  try {
    const { cropPhoto, cropRect } = await import('./ocr.js');
    return await cropPhoto(file, cropRect(sel, size));
  } catch { return file; }
}

// What the last photo produced: which lines belong to it, and where they were read.
let lastScan = { source: 'device', itemIds: [], chargeIds: [], total: null };
let lastPhoto = null;   // the cropped photo of the last attempt, for Try AI again
let lastAiFail = null;  // { error, reason } when the AI attempt failed and the device took over

// A scan is applied to the bill straight away, so the review can edit the real lines rather than
// a copy that then has to be applied again.
function applyScan(review, source) {
  const items = review.rows.map(r => ({
    id: nid(),
    name: r.name,
    qty: r.qty,
    price: r.lineTotal == null ? null : Math.round((r.lineTotal / r.qty) * 1000) / 1000,
    conf: r.lineTotal == null ? 'low' : 'ok',
  }));
  const charges = review.charges.map(c => ({ id: nid(), label: c.label, amount: c.amount }));
  // a printed total a few paise off the sum is the bill's own round-off — the same rule the
  // on-device reading applies, so both paths land on the line the paper prints
  if (review.total != null) {
    const sum = Math.round((items.reduce((a, i) => a + (i.price == null ? 0 : i.price * i.qty), 0)
      + charges.reduce((a, c) => a + c.amount, 0)) * 100) / 100;
    const diff = Math.round((review.total - sum) * 100) / 100;
    if (diff !== 0 && Math.abs(diff) < 1) charges.push({ id: nid(), label: 'Round Off', amount: diff });
  }
  // a new photo is a new bill: the lines and charges from the last one go, exactly as they do on
  // the device path — otherwise two scans leave two bills tangled together
  S.items = [];
  S.extras = [];
  S.items.push(...items);
  S.extras.push(...charges);
  if (review.total != null) S.billTotal = review.total;
  lastScan = { source, itemIds: items.map(i => i.id), chargeIds: charges.map(c => c.id), total: review.total };
  save(); renderItems(); renderSplit();
  showScanReview();
  toast(source === 'ai'
    ? `${items.length} items read by AI scanning — check them before splitting`
    : `Found ${items.length} items from the photo — give them a quick check`);
}

// The review, built from the bill as it stands: the scanned lines, their charges, and the
// difference from the printed total. Every box writes back to the bill.
function currentScanReview() {
  const rows = S.items
    .filter(i => lastScan.itemIds.includes(i.id))
    .map(i => ({
      id: i.id, name: i.name, qty: i.qty, conf: i.conf, flag: i.flag,
      lineTotal: i.price == null ? null : Math.round(i.price * i.qty * 100) / 100,
    }));
  const charges = S.extras
    .filter(c => lastScan.chargeIds.includes(c.id))
    .map(c => ({ id: c.id, label: c.label, amount: c.amount }));
  return scanReview({
    source: lastScan.source,
    items: rows,
    charges,
    billTotal: lastScan.total != null ? lastScan.total : S.billTotal,
    repaired: !!lastScan.repaired,
  });
}

// The review no longer prints the lines under the message (the Bill card lists them), so the
// wording "Fix the lines marked below" would point at nothing: it is said in the bill instead.
function reviewMessage(r) {
  return String(r.message || '').replace(/\bmarked below\b/g, 'marked in the bill');
}

// Why the AI reading did not happen, and the one button that fixes it. The AI reads these photos
// far better than Tesseract does, so a failed attempt is worth a second try on the same photo —
// the cooldown and the one-scan gate are bypassed for it (the person asked, once).
function aiFailHtml() {
  if (!lastAiFail || !lastPhoto) return '';
  return `<p class="ocr-ai-fail">AI scanning could not read this photo (${escapeHtml(lastAiFail.error)}) — `
    + `this bill was read on your device. <button type="button" class="btn btn-ghost btn-small" id="btnRetryAi">Try AI again</button></p>`;
}

// The on-device reader is a fallback, not an equal: on a phone photo of a thermal bill it mangles
// item names and totals. When it ran only because AI scanning was switched off, say so where the
// mangled lines are, so the choice is in front of the person rather than buried in a switch.
function aiOffHtml(source) {
  if (source === 'ai' || aiScanOn(window.localStorage)) return '';
  return '<p class="ocr-note">AI scanning is off, so this photo was read on your device — which is much '
    + 'weaker on a phone photo. Switch AI scanning back on above and scan the same photo again for a better read.</p>';
}

function wireRetryAI() {
  const btn = $('#btnRetryAi');
  if (!btn || !lastPhoto) return;
  btn.onclick = async () => {
    btn.disabled = true;
    btn.textContent = 'Asking the AI…';
    const ai = await scanWithAI(lastPhoto, { force: true });
    if (ai.ok) {
      lastAiFail = null;
      applyScan(ai.review, 'ai');
      return;
    }
    lastAiFail = { error: ai.error, reason: ai.reason };
    const box = $('#ocrReview');
    if (box) box.innerHTML = `<p class="ocr-msg">${escapeHtml(currentScanReview().message)}</p>${aiFailHtml()}`;
    wireRetryAI();
    toast(ai.error);
  };
}

function showScanReview() {
  const box = $('#ocrReview');
  const r = currentScanReview();
  if (!r.count && !r.charges.length) {
    box.hidden = false;
    box.className = 'ocr-review warn';
    box.innerHTML = `<p class="ocr-msg">${escapeHtml(r.message)}</p>${aiFailHtml()}`;
    wireRetryAI();
    return;
  }
  box.hidden = false;
  box.className = 'ocr-review' + (r.matches ? ' ok' : ' warn');
  box.innerHTML = `
    <p class="ocr-source">${escapeHtml(scanSourceLabel(r.source))}</p>
    <p class="ocr-msg">${escapeHtml(reviewMessage(r))}</p>
    ${r.note ? `<p class="ocr-note">${escapeHtml(r.note)}</p>` : ''}
    ${aiOffHtml(r.source)}
    ${aiFailHtml()}
    <ul class="ocr-lines"></ul>
    <ul class="ocr-charges"></ul>
    <p class="ocr-sum">${r.count} ${r.count === 1 ? 'line' : 'lines'} · items ${inr(r.itemsSum)}${r.charges.length ? ` · charges ${inr(r.chargesSum)}` : ''} · together ${inr(r.sum)}${r.total == null ? '' : ` · printed total ${inr(r.total)}`}</p>
    <p class="ocr-foot"><button type="button" class="btn btn-ghost btn-small" id="btnNewFromScan">Start new bill</button></p>`;
  wireRetryAI();

  const ul = box.querySelector('.ocr-lines');
  r.rows.forEach(row => {
    const item = S.items.find(x => x.id === row.id);
    if (!item) return;
    const li = document.createElement('li');
    li.className = 'ocr-line' + (row.flagged ? ' flagged' : '');
    li.innerHTML = `
      <input class="ol-name" value="${escapeHtml(row.name)}" maxlength="40" aria-label="name of the line ${escapeHtml(row.name)}" />
      <input class="ol-qty" value="${row.qty}" inputmode="numeric" aria-label="quantity of ${escapeHtml(row.name)}" />
      <input class="ol-price" inputmode="decimal" value="${row.lineTotal == null || row.lineTotal === 0 ? '' : row.lineTotal}" placeholder="₹ line total" aria-label="line total for ${escapeHtml(row.name)}" />
      <button class="ol-del" type="button" aria-label="remove ${escapeHtml(row.name)}">✕</button>
      <span class="ol-why">${escapeHtml(row.reason)}</span>`;

    li.querySelector('.ol-name').addEventListener('change', (e) => {
      item.name = e.target.value.trim() || item.name;
      if (item.flag) { delete item.flag; item.conf = 'ok'; }
      save(); renderItems(); renderSplit(); showScanReview();
    });
    li.querySelector('.ol-qty').addEventListener('change', (e) => {
      const n = parseInt(String(e.target.value).replace(/[^\d]/g, ''), 10);
      if (!n || n < 1) { toast('A quantity is a whole number from 1'); e.target.value = item.qty; return; }
      item.qty = n;
      // a quantity is exactly what the flag was about, so answering it clears the mark
      if (item.flag) { delete item.flag; item.conf = 'ok'; }
      save(); renderItems(); renderSplit(); showScanReview();
    });
    li.querySelector('.ol-price').addEventListener('change', (e) => {
      const v = readAmountInput(e.target.value);
      if (!v.empty && v.value == null) { toast('A line total must be a number of ₹0 or more'); e.target.value = row.lineTotal ?? ''; return; }
      item.price = v.value == null ? null : Math.round((v.value / item.qty) * 1000) / 1000;
      item.conf = v.value == null ? 'low' : 'ok';
      delete item.flag;
      save(); renderItems(); renderSplit(); showScanReview();
      toast(v.value == null ? 'Line total cleared' : `${item.name} — ${inr(v.value)}`);
    });
    li.querySelector('.ol-del').addEventListener('click', () => {
      S.items = S.items.filter(x => x.id !== item.id);
      lastScan.itemIds = lastScan.itemIds.filter(id => id !== item.id);
      save(); renderItems(); renderSplit(); showScanReview();
    });
    ul.appendChild(li);
  });

  const cl = box.querySelector('.ocr-charges');
  r.charges.forEach(row => {
    const extra = S.extras.find(x => x.id === row.id);
    if (!extra) return;
    const li = document.createElement('li');
    li.className = 'ocr-charge';
    li.innerHTML = `
      <input class="oc-label" value="${escapeHtml(row.label)}" maxlength="30" aria-label="name of the charge ${escapeHtml(row.label)}" />
      <input class="oc-amount" inputmode="decimal" value="${row.amount}" aria-label="amount of the charge ${escapeHtml(row.label)}" />
      <button class="ol-del" type="button" aria-label="remove ${escapeHtml(row.label)}">✕</button>`;
    li.querySelector('.oc-label').addEventListener('change', (e) => {
      extra.label = e.target.value.trim() || extra.label;
      save(); renderItems(); renderSplit(); showScanReview();
    });
    li.querySelector('.oc-amount').addEventListener('change', (e) => {
      if (/\bdiscount\b/i.test(extra.label)) {
        const v = parseDiscountAmount(e.target.value);
        if (v == null) { toast('A discount must be a number'); e.target.value = row.amount; return; }
        extra.amount = v === 0 ? 0 : -Math.abs(v);
      } else {
        const v = readAmountInput(e.target.value);
        if (!v.empty && v.value == null) { toast('A charge must be a number of ₹0 or more'); e.target.value = row.amount; return; }
        extra.amount = v.value == null ? 0 : v.value;
      }
      save(); renderItems(); renderSplit(); showScanReview();
    });
    li.querySelector('.ol-del').addEventListener('click', () => {
      S.extras = S.extras.filter(x => x.id !== extra.id);
      lastScan.chargeIds = lastScan.chargeIds.filter(id => id !== extra.id);
      save(); renderItems(); renderSplit(); showScanReview();
    });
    cl.appendChild(li);
  });
  armable(box.querySelector('#btnNewFromScan'), 'Start new bill', startNewBill);
}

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
  if (!S.people.length) {
    // three faded avatars in the same shape the real ones take, so the next tap is obvious
    wrap.innerHTML = `<div class="people-empty">
      <div class="empty-avatars" aria-hidden="true">
        <span class="empty-avatar">V</span><span class="empty-avatar">M</span><span class="empty-avatar">A</span>
      </div>
      <p class="empty-title">No names yet</p>
    </div>`;
  }
  S.people.forEach(p => {
    const node = document.createElement('span');
    node.className = 'person-chip';
    node.innerHTML = `<span class="avatar" style="background:${safeColor(p.color)}">${escapeHtml(initial(p.name))}</span>${escapeHtml(p.name)}<button class="rm" aria-label="remove ${escapeHtml(p.name)}">✕</button>`;
    node.querySelector('.rm').addEventListener('click', () => {
      S.people = S.people.filter(x => x.id !== p.id);
      S.items.forEach(it => { if (it.assignees) it.assignees = it.assignees.filter(id => id !== p.id); });
      delete S.fixed[p.id];
      delete S.paid[p.id];
      S.payments = dropPersonPayments(S.payments, p.id);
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
      toast(n ? `${n} added` : 'Didn\'t catch the names — try saying “Vidyut, Mohor”');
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
    const missing = !S.items.length ? 'a bill' : 'people';
    area.innerHTML = `<div class="empty-block"><span class="empty-ic" aria-hidden="true"><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg></span><p class="empty-title">Add ${missing} first</p></div>`;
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
      row.dataset.item = it.id;
      row.innerHTML = `<span class="a-name">${escapeHtml(it.name)} <span class="a-price">${it.qty > 1 ? '× ' + it.qty + ' · ' : ''}${inr(itemTotal(it))}</span></span>`;
      const ppl = document.createElement('span');
      ppl.className = 'assign-people';
      S.people.forEach(p => {
        const btn = document.createElement('button');
        btn.type = 'button';
        const on = !it.assignees?.length || it.assignees.includes(p.id);
        // a person is a face here, not a word: the same avatar as everywhere else, dimmed until
        // they are on this dish. aria-pressed carries the state, the avatar carries the identity.
        btn.className = 'pick toggle-person' + (on ? ' on' : '');
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
        btn.dataset.pid = p.id;
        btn.setAttribute('aria-label', `${p.name} — ${on ? 'on' : 'not on'} ${it.name}`);
        btn.innerHTML = `<span class="avatar" style="background:${safeColor(p.color)}">${escapeHtml(initial(p.name))}</span>`
          + `<span class="pick-name">${escapeHtml(p.name)}</span>`;
        btn.addEventListener('click', () => {
          if (!it.assignees?.length) it.assignees = S.people.map(x => x.id);
          if (it.assignees.includes(p.id)) it.assignees = it.assignees.filter(id => id !== p.id);
          else it.assignees.push(p.id);
          if (it.assignees.length === S.people.length) it.assignees = [];
          save(); renderSplit();
          // the avatar that was just tapped keeps the focus, so a keyboard user can carry on
          // tapping without hunting for the row again
          $(`#splitArea .assign-row[data-item="${it.id}"] .pick[data-pid="${p.id}"]`)?.focus();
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
    // the bar above the note names everyone on a fixed amount, and clears them all
    let bar = null;
    const drawBar = () => {
      const fixedWho = S.people.filter(p => S.fixed[p.id] != null && S.fixed[p.id] !== '');
      if (!fixedWho.length) { if (bar) bar.remove(); bar = null; return; }
      if (!bar) { bar = document.createElement('div'); bar.className = 'fixed-bar'; list.after(bar); }
      bar.innerHTML = `<span>${fixedWho.length} of ${S.people.length} on a fixed amount — ${fixedWho.map(p => escapeHtml(p.name) + ' ' + escapeHtml(fixedLabel(S.fixed[p.id], inr))).join(', ')}</span>`;
      bar.appendChild(btn('btn btn-ghost btn-small', 'Clear', () => {
        S.fixed = {};
        save(); renderSplit();
        toast('Fixed amounts cleared — the bill is split equally again');
      }));
    };
    S.people.forEach(p => {
      const row = document.createElement('div');
      const input = document.createElement('input');
      input.type = 'text'; input.inputMode = 'decimal';
      input.placeholder = '₹ empty = split the rest';
      input.value = S.fixed[p.id] ?? '';
      input.setAttribute('aria-label', `fixed amount for ${p.name}`);
      const label = document.createElement('label');
      label.textContent = p.name;
      const tag = document.createElement('span');
      label.appendChild(tag);
      row.className = 'fixed-row';
      row.appendChild(label); row.appendChild(input);
      // the row says, right where the amount is typed, whether this person is on a fixed amount
      const paint = () => {
        const text = fixedLabel(S.fixed[p.id], inr);
        row.className = 'fixed-row' + (text ? ' is-fixed' : '');
        tag.className = 'fixed-tag' + (text ? '' : ' none');
        tag.textContent = text || 'splits the rest';
      };
      paint();
      input.addEventListener('change', () => {
        // "1,000" is 1000; blank clears; negative or unreadable is rejected — the old value stays
        const r = readAmountInput(input.value);
        if (!r.empty && r.value == null) {
          toast('A fixed amount must be a number of ₹0 or more');
          input.value = S.fixed[p.id] ?? '';
          paint();
          renderPreview();
          return;
        }
        if (r.empty) delete S.fixed[p.id];
        else S.fixed[p.id] = r.value;
        save(); paint(); drawBar(); renderPreview();
      });
      list.appendChild(row);
    });
    area.appendChild(list);
    drawBar();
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
    `<span class="lp-chip"><span class="avatar" style="background:${safeColor(s.person.color)};width:20px;height:20px;font-size:.7rem">${escapeHtml(initial(s.person.name))}</span> ${escapeHtml(s.person.name)}: <b>${inr(s.amount)}</b></span>`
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
    toast('Didn\'t catch that — try “sab barabar”, “paneer Vidyut”, or “Vidyut 400”');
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

// ---------- saved bills ----------
// A copy of the bill, kept in this browser under its own key. Saving twice updates the same
// entry; the bill on screen is never removed by opening, renaming or deleting a saved one.
function persistBook() { writeBook(window.localStorage, book); }

function renderBills() {
  $('#billsCount').textContent = String(book.bills.length);
  const box = $('#billsPanel');
  box.innerHTML = '';
  if (bookIsEmpty(book)) {
    box.innerHTML = '<p class="hint small">Nothing saved yet. “Save bill” keeps this bill here, in this browser.</p>';
    return;
  }
  book.bills.forEach(entry => {
    const meta = billMeta(entry.bill);
    const row = el('div', { class: 'bill-item' });
    row.innerHTML = `
      <input class="bill-name" value="${escapeHtml(entry.name)}" maxlength="40" aria-label="name of the saved bill ${escapeHtml(entry.name)}" />
      <span class="bill-meta">${meta.people} ${meta.people === 1 ? 'person' : 'people'} · ${inr(meta.total)}${meta.payments ? ` · ${meta.payments} payment${meta.payments === 1 ? '' : 's'} marked` : ''}${savedWhen(entry.savedAt) ? ` · saved ${savedWhen(entry.savedAt)}` : ''}</span>
      <span class="bill-acts"></span>`;
    const acts = row.querySelector('.bill-acts');
    acts.appendChild(btn('btn btn-small btn-primary', 'Open', () => openSaved(entry.id)));
    acts.appendChild(btn('btn btn-small btn-ghost', 'Delete', () => {
      if (row.dataset.confirm !== '1') {
        row.dataset.confirm = '1';
        toast('Tap Delete again to remove this saved bill');
        return;
      }
      book = deleteBill(book, entry.id);
      persistBook();
      if (S.billId === entry.id) { S.billId = ''; save(); }
      renderBills();
      toast('Saved bill deleted from this device');
    }));
    row.querySelector('.bill-name').addEventListener('change', (e) => {
      book = renameBill(book, entry.id, e.target.value);
      persistBook();
      const renamed = findBill(book, entry.id);
      e.target.value = renamed ? renamed.name : e.target.value;
      renderBills();
      toast('Renamed');
    });
    box.appendChild(row);
  });
}

// Open a saved bill into the app. A bill on screen that has never been saved would be lost, so
// that takes a second tap.
function openSaved(id) {
  const entry = findBill(book, id);
  if (!entry) { toast('That saved bill is not here any more'); renderBills(); return; }
  const hasWork = S.items.length > 0 || S.people.length > 0;
  const unsaved = hasWork && !S.billId && S.billId !== id;
  if (unsaved && pendingOpen !== id) {
    pendingOpen = id;
    toast('The bill on screen is not saved — tap Open again to replace it');
    return;
  }
  pendingOpen = '';
  S = billFromSaved(entry);
  save();
  $('#billTitle').value = S.title;
  renderItems();
  renderPeople();
  setStep([1, 2, 3, 4].includes(S.step) ? S.step : 4);
  // the list of saved bills sits below the app, and billFromSaved() carries its own step with it,
  // so an open can leave the step unchanged and scroll nothing.
  scrollToApp();
  toast(`Opened “${entry.name}”`);
}

$('#btnSaveBill').addEventListener('click', () => {
  const res = saveBill(book, { id: S.billId, name: S.title, bill: S });
  book = res.book;
  persistBook();
  S.billId = res.id;
  save();
  const name = cleanBillName(S.title);
  const note = $('#savedNote');
  note.hidden = false;
  note.textContent = `Saved “${name}” on this device`;
  renderBills();
  renderResult();
  toast(res.created ? `Saved “${name}” on this device` : `Updated “${name}”`);
});

$('#btnOpenBills').addEventListener('click', () => {
  const box = $('#billsPanel');
  box.hidden = !box.hidden;
  $('#btnOpenBills').setAttribute('aria-expanded', String(!box.hidden));
  if (!box.hidden) renderBills();
});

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
    <div class="rc-head"><span class="avatar" style="background:${safeColor(c.person.color)}">${escapeHtml(initial(c.person.name))}</span><b>${escapeHtml(c.person.name)}</b></div>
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

// A settlement transfer — who pays whom, with a pay link to the receiver and, below it, what has
// actually been paid back so far. The pay link, the QR and the reminder always carry only what is
// still owed, so a part payment is never asked for twice.
function transferRow(t) {
  const st = transferStatus(t, S.payments);
  // with no payment recorded the transfer itself is used, so its links are exactly as before
  const left = st.remaining <= 0 ? null : (st.paid > 0 ? withRemaining(t, S.payments) : t);
  const item = el('div', { class: 'settle-item st-' + st.status });
  const row = el('div', { class: 'settle-row' });
  row.innerHTML = `
    <span class="settle-text"><b>${escapeHtml(t.from.name)}</b> pays <b>${escapeHtml(t.to.name)}</b> <b class="settle-amt">${inr(t.amount)}</b></span>
    <span class="settle-actions"></span>
    <div class="qr-box" hidden></div>`;
  const acts = row.querySelector('.settle-actions');
  if (left && left.upiLink) {
    acts.appendChild(el('a', { class: 'btn btn-primary btn-small', href: left.upiLink }, 'Pay via UPI'));
    acts.appendChild(btn('btn btn-ghost btn-small', 'QR', () => showQr(row.querySelector('.qr-box'), left.upiLink)));
    acts.appendChild(btn('btn btn-ghost btn-small', 'Copy link', async () => { await copyText(left.payUrl); toast('Pay link copied — paste it anywhere'); }));
    // the link is on screen too, so it can be read out or typed without a tap
    row.appendChild(el('code', { class: 'pay-link' }, left.payUrl));
  } else if (st.status !== 'paid') {
    acts.appendChild(btn('btn btn-ghost btn-small', t.to.upi ? `Fix ${t.to.name}'s UPI ID` : `Add ${t.to.name}'s UPI ID`, () => focusUpi(t.to.name)));
  }
  if (left) {
    // the reminder asks for what is left, never for the whole share again
    acts.appendChild(el('a', { class: 'btn btn-ghost btn-small', target: '_blank', rel: 'noopener', href: whatsappUrl(transferMessage(left, S.title)) }, 'Remind'));
  } else {
    acts.appendChild(el('span', { class: 'hint small' }, 'Paid in full — nothing left to ask for.'));
  }
  item.appendChild(row);
  item.appendChild(paymentBlock(t, st));
  return item;
}

// What has been paid back on one transfer, and the boxes to record another payment.
// Everything here is typed in by hand: nothing checks that the money moved.
function paymentBlock(t, st) {
  const box = el('div', { class: 'pay-track' });
  const head = el('div', { class: 'pay-head' });
  head.appendChild(el('span', { class: 'pay-status ' + st.status }, statusText(st)));
  if (st.changed) head.appendChild(el('span', { class: 'pay-changed' }, 'the bill changed after this was recorded — recalculated'));
  box.appendChild(head);

  if (st.entries.length) {
    const list = el('ul', { class: 'pay-entries' });
    st.entries.forEach(e => {
      const when = dateLabel(e.date);
      list.appendChild(el('li', { class: 'pay-entry' }, `${when ? when + ' — ' : ''}${inr(e.amount)}`));
    });
    box.appendChild(list);
  }

  const acts = el('div', { class: 'pay-add' });
  if (st.status !== 'paid') {
    const amount = el('input', {
      class: 'pay-input', inputmode: 'decimal', autocomplete: 'off',
      placeholder: `₹ up to ${inr(st.remaining)}`,
      'aria-label': `amount paid by ${t.from.name} to ${t.to.name}`,
    });
    const date = el('input', {
      class: 'pay-date', type: 'date', value: todayISO(),
      'aria-label': `date of the payment from ${t.from.name} to ${t.to.name}`,
    });
    acts.appendChild(amount);
    acts.appendChild(date);
    acts.appendChild(btn('btn btn-small btn-primary', st.entries.length ? 'Add another payment' : 'Add payment', () => {
      const res = addPayment(S.payments, t, { amount: amount.value, date: date.value });
      if (!res.ok) { toast(res.error); return; }
      S.payments = res.payments; save(); renderResult();
      const now = transferStatus(t, S.payments);
      toast(`${t.from.name} paid ${inr(res.entry.amount)} — ${now.remaining > 0 ? inr(now.remaining) + ' left' : 'paid in full'}`);
    }));
    acts.appendChild(btn('btn btn-small btn-ghost', 'Mark fully paid', () => {
      const res = markFullyPaid(S.payments, t, { date: date.value });
      if (!res.ok) { toast(res.error); return; }
      S.payments = res.payments; save(); renderResult();
      toast(`${t.from.name} marked as paying the rest — ${inr(res.entry.amount)}`);
    }));
  }
  if (st.entries.length) {
    acts.appendChild(btn('btn btn-small btn-ghost', 'Undo', () => {
      const res = undoPayment(S.payments, t);
      if (!res.ok) { toast(res.error); return; }
      S.payments = res.payments; save(); renderResult();
      toast(`Undone — ${inr(res.removed.amount)} is owed again`);
    }));
  }
  box.appendChild(acts);
  return box;
}

// The settlement as a whole: how much of it has been paid back, and the hand-typed warning.
function renderPayTotals(transfers, model) {
  const totals = billTotals(transfers, S.payments);
  const box = $('#payTotals');
  box.hidden = false;
  box.className = 'pay-totals' + (totals.allPaid ? ' all-paid' : '');
  box.textContent = totalsText(totals);
  const changed = paymentsChangedWarning(model.transfers, S.payments);
  if (changed) box.appendChild(el('p', { class: 'pay-warn' }, changed));
  $('#payNote').hidden = false;
  $('#payNote').textContent = PAY_NOTE;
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

// The receivers, with the UPI ID each one needs. This is the one place the app asks for it in
// the settlement, and it says plainly what is missing until it is there.
function renderReceiverUpi(model) {
  const box = $('#receiverUpi');
  const rows = model ? receiverUpiRows(model) : [];
  box.innerHTML = '';
  if (!rows.length) { box.hidden = true; return; }
  box.hidden = false;
  const head = el('p', { class: 'recv-head' }, rows.length === 1
    ? 'UPI ID needed to receive the money — the pay link and QR are built from it.'
    : 'UPI IDs needed to receive the money — each pay link and QR is built from the receiver’s own ID.');
  box.appendChild(head);
  rows.forEach(r => {
    const row = el('div', { class: 'recv-row' + (r.missing ? ' missing' : '') });
    row.innerHTML = `<span class="recv-who"><span class="avatar" style="background:${safeColor(r.person.color)}">${escapeHtml(initial(r.person.name))}</span>
      <b>${escapeHtml(r.person.name)}</b> <span class="recv-amt">receives ${inr(r.amount)}</span></span>
      <input class="recv-upi" inputmode="email" autocomplete="off" placeholder="name@bank — required"
        value="${escapeHtml(r.upi)}" aria-label="UPI ID for ${escapeHtml(r.person.name)}, required to receive money" />
      <span class="recv-note">${r.missing ? (r.typedInvalid ? 'That does not look like a UPI ID — format: name@bank. No pay link until it is fixed.' : 'Missing — no pay link or QR for this person yet.') : 'Saved — used for this person only.'}</span>`;
    const input = row.querySelector('.recv-upi');
    input.addEventListener('change', (e) => {
      const v = e.target.value.trim();
      if (v && !UPI_RE.test(v)) toast('That UPI ID doesn\'t look right — format: name@bank');
      const person = S.people.find(x => x.id === r.person.id);
      if (person) person.upi = v;
      save(); renderResult();
      if (v && UPI_RE.test(v)) toast(`${r.person.name} will receive on ${v}`);
    });
    box.appendChild(row);
  });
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
    renderReceiverUpi(model);
    if (model.transfers.length) {
      model.transfers.forEach(t => $('#settleList').appendChild(transferRow(t)));
      const n = model.transfers.length;
      $('#settleList').appendChild(el('p', { class: 'hint small' }, n === 1 ? 'This one payment clears every balance.' : `These ${n} payments clear every balance — the fewest possible for this bill.`));
    } else {
      $('#settleList').appendChild(el('p', { class: 'settle-done' }, 'All settled — nobody owes anything.'));
    }
    renderPayTotals(model.transfers, model);
    const extra = upiNote(model);
    if (extra) $('#settleList').appendChild(el('p', { class: 'hint small' }, extra));
  } else {
    renderReceiverUpi(null);
    $('#payTotals').hidden = true;
    $('#payNote').hidden = true;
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

  // share the summary (follows the phase: question, blocked note, or settlement transfers).
  // A settlement with a missing receiver UPI ID goes out with a payment that has no link, so
  // the first tap warns and the second one shares anyway.
  const shareModel = applyRemaining(model, S.payments);
  const text = summaryText(shareModel);
  // a warning about a missing UPI ID only matters for a payment that is still to be made
  const leftTransfers = shareModel.phase === 'settle' ? shareModel.transfers : [];
  const warn = shareModel.phase === 'settle'
    ? (leftTransfers.length && leftTransfers.some(t => !t.upiLink) ? shareBlockWarning(model) : '')
    : shareBlockWarning(model);
  const all = el('div', { class: 'result-card' });
  all.style.gridColumn = '1 / -1';
  all.innerHTML = `<div class="rc-head"><b>Send the full summary</b></div>`;
  const allActs = el('div', { class: 'rc-actions' });
  const warnLine = el('p', { class: 'share-warn', hidden: !warn }, warn || '');
  const shareBtn = el('a', { class: 'btn btn-primary', target: '_blank', rel: 'noopener', href: whatsappUrl(text) }, 'Share on WhatsApp');
  const copyBtn = el('button', { class: 'btn btn-ghost', type: 'button' }, 'Copy summary');
  const armWarning = () => {
    if (!warn) return false;
    if (all.dataset.warned === '1') return false;
    all.dataset.warned = '1';
    warnLine.hidden = false;
    shareBtn.textContent = 'Share anyway';
    copyBtn.textContent = 'Copy anyway';
    toast('A pay link is missing — check the UPI IDs before sharing');
    return true;
  };
  shareBtn.addEventListener('click', (e) => { if (armWarning()) e.preventDefault(); });
  copyBtn.addEventListener('click', async () => {
    if (armWarning()) return;
    await copyText(text);
    toast('Summary copied');
  });
  allActs.appendChild(shareBtn);
  allActs.appendChild(copyBtn);
  all.appendChild(allActs);
  all.appendChild(warnLine);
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
  // before anybody has said who paid, an own UPI ID is only asked of whoever receives the money.
  // Once the amounts are in, this row keeps the box it had, and the receiver block above asks
  // every receiver for the ID it needs — both write the same person's UPI ID.
  const askUpi = paying || (r.receivers || []).some(x => x.id === p.id);
  row.innerHTML = `
    <span class="paid-who"><span class="avatar" style="background:${safeColor(p.color)}">${escapeHtml(initial(p.name))}</span><span class="paid-name">${escapeHtml(p.name)}</span></span>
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

function startNewBill() {
  const upi = S.upi;
  S = emptyState(); S.upi = upi; S.billId = '';
  $('#savedNote').hidden = true;
  $('#billTitle').value = 'Bill';
  $('#billText').value = '';
  save(); renderItems(); renderPeople(); setStep(1);
  $('#pasteBox').hidden = true;
  $('#ocrReview').hidden = true;
  lastScan = null;
  // emptyState() has already put the step back to 1, so setStep() cannot see a change and does not
  // scroll on its own: clearing a bill from the bottom of the summary left the person down in the
  // "See it without a bill" samples instead of at the empty bill they just asked for.
  scrollToApp();
  toast('New bill ready');
}
$('#btnNew').addEventListener('click', startNewBill);

// A button that wipes a bill asks twice: one stray tap cannot lose a bill someone just scanned and
// corrected. The second tap is what does it, and the button forgets it was armed after 3 s.
function armable(button, label, action) {
  if (!button) return;
  let timer = null;
  const reset = () => { clearTimeout(timer); timer = null; button.textContent = label; };
  button.addEventListener('click', () => {
    if (!timer && S.items.length) { button.textContent = 'Tap again to clear'; timer = setTimeout(reset, 3000); return; }
    reset();
    action();
  });
  reset();
}
armable($('#btnNewBillTop'), 'New bill', startNewBill);
// the review's own "Start new bill" is wired every time the review is rendered

// ---------- init ----------
function init() {
  load();
  $('#billTitle').value = S.title || 'Bill';
  renderItems(); renderPeople();
  renderBills();
  setStep(S.items.length ? Math.min(S.step || 1, 4) : 1);
  const io = new IntersectionObserver((es) => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.12 });
  $$('.reveal').forEach(node => io.observe(node));
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}
window.__hs = true;
// A small seam for the browser tests in tests/: they drive the real photo path with a Blob and a
// replaced on-device reader, because jsdom has no canvas, no camera and no Tesseract.
window.__hsPhoto = { read: runOcr, pick: pickPhoto, setDeviceReader: (fn) => { deviceReader = fn; } }; window.__hsStateVersion = STATE_V; window.__hsStorageKey = STORAGE_KEY;
try { sessionStorage.removeItem('hsr'); } catch {}
init();
