// BillBarabar — landing page behaviour. One job: move the phone in "From paper to paid" along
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
      el.classList.toggle('active', Number(el.getAttribute('data-from')) === n);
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
