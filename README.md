# HisaabSplit

Split any bill by photo, text or voice — and send everyone their UPI payment link.

**Live:** https://hisaabsplit.vercel.app

## Problem

Splitting a group bill (dinners, chai runs, trips, hostel meals) is still done with awkward mental math and "yaad se dena". Existing split apps need accounts, clean printed bills and typed English items. Real Indian bills are Hinglish, GST-lined, sometimes handwritten — and splitting happens while everyone is talking, not typing.

## Solution

HisaabSplit turns a bill into per-person UPI payment requests in under a minute:

1. **Add the bill** — photograph it (built-in OCR), paste the text, add lines by hand, or speak it in Hinglish ("do chai bees bees").
2. **Add the people** — type or speak the names.
3. **Split** — equally, by item (shared items included), or with fixed amounts. Tax, service charge and the printed bill total are handled, and rounding is done to the paisa, so **the shares always add up to the exact total**.
4. **Settle** — see who paid what (multiple payers supported) and the fewest payments that clear every balance, each payable to the receiver's UPI ID. Everyone gets a tappable pay link and QR code on WhatsApp, and the split can be read aloud in Hindi.

Three built-in sample bills let anyone try it in one tap. No login — it runs in the browser.

## How to run

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests (split + settlement logic)
npm run build      # production build into dist/
npm run preview    # serve the production build locally
```

Static site — deploy `dist/` to any static host. The live instance is on Vercel.

## Tests

`npm test` runs `tests/` with `node:test`:

- `tests/split.test.js` — equal / item-wise / fixed splits, shared items, tax and service charge, bill-total reconciliation, rounding to the paisa, UPI and pay-page link building.
- `tests/settle.test.js` — who-owes-whom: single and multiple payers, minimum transfer count, balances always zeroed exactly.

## Project structure

```
index.html        landing + app shell
styles.css        main styles (black / olive / brass theme)
patch.css         styles for settlement + charge editing
pay.html          standalone pay page (UPI button + QR) for shared links
src/parser.js     Hinglish bill/split language parsing (numbers, lines, commands)
src/split.js      paise-exact split maths + settlement algorithm (pure, tested)
src/upi.js        UPI deep links, pay-page links, WhatsApp messages
src/speech.js     Web Speech API (hi-IN recognition + Hindi readback)
src/ocr.js        Tesseract.js OCR wrapper (runs in the browser)
src/main.js       UI wiring and state (localStorage)
src/samples.js    built-in sample bills
sw.js             network-first service worker (offline shell)
```

## Privacy and offline

- No login. Bills are processed on your device; voice input may use your browser's online speech service.
- Manual entry and splitting work offline; voice may need internet.
- Bill data is stored in your browser's localStorage. Nothing is uploaded anywhere.

## Limitations

- **Printed bills work best; check handwritten ones.** Handwritten OCR is unreliable — the app says so and pushes voice/typing, and every line is editable.
- Voice input needs Chrome or Edge, and may use the browser's online speech service, so it can need internet.
- The first visit needs internet. QR generation and first-time OCR load their libraries from a CDN, so they also need internet.
- "Fewest payments" uses a greedy debtor/creditor matching — it always clears every balance in at most (people − 1) payments, which is the fewest you can guarantee.
- HisaabSplit only builds UPI links — payments happen in your UPI app. Check the name and amount before paying.
- Clearing browser data erases saved bills.

## Built with

Vanilla JS + Vite, no framework. Tesseract.js (OCR), Web Speech API (voice), qrcode (QR). Original work.
