// BillBarabar — page transitions. Going from the landing page into the tool (or back) should
// feel like turning a page, not reloading one.
//
// Modern Chrome does this natively and needs nothing from here: styles.css declares
// `@view-transition { navigation: auto }`, and the browser animates the old page out and the new
// one in by itself. Everywhere else this file fades the body out before the click goes through and
// fades the new page in on arrival. Both paths respect prefers-reduced-motion, because the CSS that
// they animate is switched off there.
(function () {
  'use strict';

  // if the browser understands cross-document view transitions, the stylesheet has it covered
  var native = false;
  try {
    native = !!(window.CSS && CSS.supports && CSS.supports('view-transition-name: none'));
  } catch (e) { native = false; }
  if (native) return;

  var root = document.documentElement;
  var LEAVING = 'fade-out';

  // arriving: fade the page in
  root.classList.add('fade-in');
  window.addEventListener('pageshow', function () {
    root.classList.remove(LEAVING);
  });

  function go(href) {
    root.classList.add(LEAVING);
    // if anything goes wrong, the link still works — this is a 180 ms courtesy, not a gate
    window.setTimeout(function () { window.location.href = href; }, 180);
  }

  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

    var link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!link) return;
    if (link.target === '_blank' || link.hasAttribute('download')) return;
    if (/^(mailto|tel|sms|upi):/i.test(link.getAttribute('href') || '')) return;

    var url;
    try { url = new URL(link.href, window.location.href); } catch (e) { return; }

    // a different site, or a jump within this page, is left alone
    if (url.origin !== window.location.origin) return;
    if (url.pathname === window.location.pathname && url.hash) return;
    if (url.hash && url.pathname === window.location.pathname) return;

    event.preventDefault();
    go(url.href);
  }, true);
})();
