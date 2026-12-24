// Tiny fake-DOM harness to run the real src/main.js under Node (jsdom).
// Each bootApp() is a fresh "page load": its own module instance, its own window,
// sharing one localStorage map — so tests can genuinely reload the app like a browser refresh.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
let loads = 0;

export async function bootApp(store = new Map(), { saved } = {}) {
  if (saved !== undefined) store.set('hisaabsplit', typeof saved === 'string' ? saved : JSON.stringify(saved));
  const html = readFileSync(ROOT + '/index.html', 'utf8');
  const dom = new JSDOM(html, { url: 'https://hisaabsplit.test/', pretendToBeVisual: true });
  const { window } = dom;
  const { document } = window;
  Object.defineProperty(window, 'localStorage', {
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
  });
  window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.Element.prototype.scrollIntoView = function () {};
  Object.defineProperty(window.navigator, 'clipboard', { value: { written: [], async writeText(t) { this.written.push(t); } } });
  global.window = window;
  global.document = document;
  global.location = window.location;
  Object.defineProperty(global, 'navigator', { value: window.navigator, configurable: true, writable: true });
  global.localStorage = window.localStorage;
  global.sessionStorage = window.sessionStorage;
  global.IntersectionObserver = window.IntersectionObserver;
  global.MutationObserver = window.MutationObserver;
  global.Event = window.Event;
  global.SpeechSynthesisUtterance = function () {};
  const errors = [];
  window.addEventListener('error', (e) => { errors.push(String(e.message || e.error)); });
  loads += 1;
  await import(new URL('../../src/main.js?load=' + loads + '&t=' + Date.now() + Math.random(), import.meta.url).href);
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];
  const fire = (el, type) => el.dispatchEvent(new window.Event(type, { bubbles: true }));
  return {
    window, document, $, $$, fire, store,
    // uncaught errors (exceptions thrown by event handlers) seen by this page load
    errors,
    toast: () => $('#toast').textContent,
    // "what the person can read": text without hidden subtrees
    text: (el) => {
      if (!el) return '';
      const walk = (node) => {
        if (node.nodeType === 3) return node.textContent;
        if (node.nodeType !== 1) return '';
        if (node.hidden) return '';
        return [...node.childNodes].map(walk).join('');
      };
      return walk(el);
    },
    saved: () => JSON.parse(store.get('hisaabsplit') || 'null'),
    submit: (formSel) => $(formSel).dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })),
  };
}

// Open a built-in sample bill by clicking its chip (the same path a user takes).
export function loadSample(app, key) {
  app.$$(`[data-sample="${key}"]`).pop().click();
}

// Type a value into an input and leave it (fires input + change, like blur after typing).
export function typeValue(app, el, value) {
  el.value = value;
  app.fire(el, 'input');
  app.fire(el, 'change');
}

// Add an item through the "add item" form.
export function addItem(app, name, price) {
  app.$('#itemName').value = name;
  app.$('#itemPrice').value = price;
  app.submit('#addItemForm');
}

// Go to a workspace step by clicking its tab.
export function goStep(app, n) {
  app.$$('.ws-step').find(b => +b.dataset.step === n).click();
}

// The summary card's WhatsApp text, decoded from the wa.me link.
export function summaryWhatsappText(app) {
  const a = app.$$('#resultCards .result-card').pop().querySelector('a.btn-primary');
  return decodeURIComponent(a.href.split('text=')[1] || '');
}

// Every WhatsApp message offered on the result screen, decoded from the wa.me links.
export function whatsappMessages(app) {
  return app.$$('#panel-4 a[href^="https://wa.me/"]').map(a => decodeURIComponent(a.href.split('text=')[1] || ''));
}
