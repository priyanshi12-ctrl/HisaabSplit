// BillBarabar, landing page behaviour. One job: move the phone in "From paper to paid" along
// with the step you are reading. It picks the *last* step whose top has crossed the middle of the
// viewport, which also behaves correctly at the very top and bottom of the section.
(function () {
  'use strict';

  var phone = document.getElementById('phone');
  var counter = document.getElementById('phStep');
  var steps = Array.prototype.slice.call(document.querySelectorAll('.jstep'));
  if (!phone || !steps.length) return;

  var revealed = Array.prototype.slice.call(phone.querySelectorAll('[data-from]'));
  var current = -1;
  var ticking = false;

  function paint(n) {
    if (n === current) return;
    current = n;
    phone.setAttribute('data-step', String(n));
    if (counter) counter.textContent = n + ' / ' + steps.length;
    revealed.forEach(function (el) {
      el.classList.toggle('on', Number(el.getAttribute('data-from')) <= n);
    });
    steps.forEach(function (el) {
      var from = Number(el.getAttribute('data-from'));
      el.classList.toggle('active', from === n);
      el.classList.toggle('done', from < n);
    });
  }

  function read() {
    ticking = false;
    var line = window.innerHeight * 0.5;
    var n = 1;
    for (var i = 0; i < steps.length; i++) {
      if (steps[i].getBoundingClientRect().top <= line) n = Number(steps[i].getAttribute('data-from')) || (i + 1);
    }
    // once the section has scrolled past, leave the finished split on screen
    var stage = phone.closest('.journey');
    if (stage && stage.getBoundingClientRect().bottom < window.innerHeight * 0.5) {
      n = steps.length;
    }
    paint(n);
  }

  function onScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(read);
  }

  paint(1);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  read();
})();

// ---------------------------------------------------------------------------------------------
// Slowly, on the way in: everything marked data-rv in the page waits for its turn and then
// fades up over a second. The hidden state is set by the flag `rv` on <html> (page head, before
// the first paint, so nothing flashes). Later siblings in the same group wait a little longer,
// which is the whole stagger. The nav grows a hairline shadow once the page has moved.
// ---------------------------------------------------------------------------------------------
(function () {
  'use strict';

  var root = document.documentElement;
  var nav = document.querySelector('.nav');

  function paintNav() {
    if (!nav) return;
    nav.classList.toggle('is-scrolled', window.scrollY > 8);
  }
  paintNav();
  window.addEventListener('scroll', paintNav, { passive: true });

  var items = [].slice.call(document.querySelectorAll('[data-rv]'));
  if (!items.length) { root.classList.remove('rv'); return; }

  // the stagger: the nth sibling in a group starts n * 70 ms after the first
  var counts = new Map();
  items.forEach(function (el) {
    var parent = el.parentNode;
    var n = counts.get(parent) || 0;
    counts.set(parent, n + 1);
    el.style.transitionDelay = Math.min(n, 8) * 70 + 'ms';
  });

  function reveal(el) {
    el.classList.add('rv-in');
  }
  function revealAll() {
    items.forEach(reveal);
    root.classList.remove('rv');
  }

  if (!('IntersectionObserver' in window)) { revealAll(); return; }

  var io = new window.IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      reveal(entry.target);
      io.unobserve(entry.target);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.01 });

  items.forEach(function (el) { io.observe(el); });
})();

// ---------------------------------------------------------------------------------------------
// The hero receipt: a bill being read, then split.
// The parts are hidden before the first paint by the flag `rc-anim` (set in the page head, so
// nothing flashes). Here they arrive in order, the card, the shop, each line with its amount
// counting up, the total, then the three shares and the tick. When it is done the flag comes off
// and the card is ordinary CSS again, which also re-enables the hover lift.
// ---------------------------------------------------------------------------------------------
(function () {
  'use strict';

  var paper = document.getElementById('heroReceipt');
  if (!paper) return;

  var root = document.documentElement;
  if (!root.classList.contains('rc-anim')) return;      // reduced motion, or already skipped

  var head = paper.querySelector('.paper-head');
  var lines = [].slice.call(paper.querySelectorAll('.paper-lines li'));
  var totalRow = paper.querySelector('.paper-total');
  var totalEl = paper.querySelector('.paper-total b');
  var split = paper.querySelector('.paper-split');
  var label = paper.querySelector('.ps-label');
  var rows = [].slice.call(paper.querySelectorAll('.ps-row'));
  var sum = paper.querySelector('.ps-sum');
  var tag = document.querySelector('.hero-stage .stage-tag');

  // read the real figures off the page, then start every one of them at zero
  function digits(text) { return Number(String(text).replace(/[^\d.]/g, '')) || 0; }
  function zero(el) {
    if (!el) return 0;
    var to = digits(el.textContent);
    el.textContent = '₹0';
    return to;
  }
  var lineTo = lines.map(function (li) { return zero(li.querySelector('.p')); });
  var totalTo = zero(totalEl);
  var rowTo = rows.map(function (r) { return zero(r.querySelector('b')); });

  function count(el, to, ms, delay) {
    if (!el) return;
    window.setTimeout(function () {
      var start = null;
      function frame(now) {
        if (start === null) start = now;
        var p = Math.min(1, (now - start) / ms);
        var eased = 1 - Math.pow(1 - p, 3);
        el.textContent = '₹' + Math.round(to * eased).toLocaleString('en-IN');
        if (p < 1) window.requestAnimationFrame(frame);
        else el.textContent = '₹' + to.toLocaleString('en-IN');
      }
      window.requestAnimationFrame(frame);
    }, delay);
  }

  function show(el, delay) {
    if (!el) return;
    window.setTimeout(function () { el.classList.add('in'); }, delay);
  }

  // the beat sheet, everything is relative to the card landing
  show(paper, 40);
  show(head, 420);

  lines.forEach(function (li, i) {
    var at = 520 + i * 95;
    show(li, at);
    count(li.querySelector('.p'), lineTo[i], 380, at);
  });

  show(totalRow, 1040);
  count(totalEl, totalTo, 620, 1060);
  window.setTimeout(function () {
    if (totalEl) totalEl.classList.add('pop');
  }, 1700);

  show(split, 1460);
  show(label, 1560);
  rows.forEach(function (row, i) {
    var at = 1640 + i * 120;
    show(row, at);
    count(row.querySelector('b'), rowTo[i], 360, at);
  });

  show(sum, 2060);
  show(tag, 2200);

  // hand the card back to plain CSS, complete
  window.setTimeout(function () {
    root.classList.add('rc-done');
    root.classList.remove('rc-anim');
    if (totalEl) totalEl.classList.remove('pop');
  }, 2700);
})();
