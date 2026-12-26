// Light / dark switch. The light theme is the warm default; dark is kept and remembered. The
// choice is applied by a tiny inline script in the page head, so the right theme is painted
// before the first frame.
(function () {
  var KEY = 'hs-theme';
  var root = document.documentElement;
  var btn = document.getElementById('themeToggle');

  function system() {
    try {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch (e) { return 'light'; }
  }
  function current() {
    var a = root.getAttribute('data-theme');
    if (a === 'light' || a === 'dark') return a;
    return system();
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
