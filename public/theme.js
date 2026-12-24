// Light / dark switch. The choice is kept in localStorage and applied by a tiny inline
// script in the page head, so the right theme is painted before the first frame.
(function () {
  var KEY = 'hs-theme';
  var root = document.documentElement;
  var btn = document.getElementById('themeToggle');

  function current() {
    return root.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }
  function paint(theme) {
    root.setAttribute('data-theme', theme);
    if (btn) btn.setAttribute('aria-label', theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode');
    return theme;
  }
  function remember(theme) {
    try { localStorage.setItem(KEY, theme); } catch (e) {}
  }

  paint(current());
  if (!btn) return;
  btn.addEventListener('click', function () {
    var next = current() === 'light' ? 'dark' : 'light';
    paint(next);
    remember(next);
  });
})();
