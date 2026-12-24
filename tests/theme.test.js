// Source-level checks for the light / dark switch and for the removed "Open app" links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const patch = read('public/patch.css');
const html = read('index.html');
const theme = read('public/theme.js');

test('light theme redefines the palette on the root element', () => {
  const block = patch.slice(patch.indexOf('html[data-theme="light"] {'));
  assert.ok(block.length > 0, 'a light theme block exists');
  for (const v of ['--paper', '--paper-2', '--ink', '--ink-soft', '--line', '--line-2', '--card', '--brass', '--olive', '--dot']) {
    assert.match(block, new RegExp(v + '\\s*:'), 'light theme sets ' + v);
  }
});

test('the colours the bundled stylesheet hardcodes are overridden for light mode', () => {
  for (const sel of ['.nav', '.footer', '.receipt', '.result-card', 'body']) {
    assert.match(patch, new RegExp('html\\[data-theme="light"\\]\\s*' + sel.replace('.', '\\.')), 'light override for ' + sel);
  }
});

test('the whole page shares one background, with no alternating bands', () => {
  const rule = patch.slice(patch.indexOf('html body .strip,'));
  for (const sel of ['.strip', '.app-section', '.voice-section', '.footer']) {
    assert.ok(rule.includes('html body ' + sel), 'no band for ' + sel);
  }
  assert.match(rule, /\{ background: transparent; \}/);
  assert.ok(!/html\[data-theme="light"\] \.app-section/.test(patch), 'light mode does not bring a band back');
});

test('the nav has a labelled theme switch and no "Open app" button', () => {
  assert.ok(!/Open\s*app/i.test(html), 'no Open app link anywhere on the page');
  assert.match(html, /id="themeToggle"/);
  assert.match(html, /aria-label="Switch to light mode"/);
  assert.match(html, /class="i-sun"/);
  assert.match(html, /class="i-moon"/);
  assert.match(html, /<script src="\/theme\.js" defer><\/script>/);
});

test('the saved theme is applied before the page paints', () => {
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /hs-theme/);
  assert.match(head, /setAttribute\("data-theme","light"\)/);
});

test('the switch flips the theme, labels itself and remembers the choice', () => {
  assert.match(theme, /var KEY = 'hs-theme'/);
  assert.match(theme, /localStorage\.setItem\(KEY, theme\)/);
  assert.match(theme, /current\(\) === 'light' \? 'dark' : 'light'/);
  assert.match(theme, /'Switch to dark mode' : 'Switch to light mode'/);
  assert.match(theme, /addEventListener\('click'/);
});
