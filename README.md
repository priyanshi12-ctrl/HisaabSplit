# HisaabSplit

Split any bill by photo, text or voice — and send everyone their UPI payment link.

**Live:** https://hisaab-split-zeta.vercel.app

## Problem

Splitting a group bill (dinners, chai runs, trips, hostel meals) is still done with awkward mental math and "yaad se dena". Existing split apps need accounts, clean printed bills and typed English items. Real Indian bills are Hinglish, GST-lined, sometimes handwritten — and splitting happens while everyone is talking, not typing.

## Solution

HisaabSplit turns a bill into per-person UPI payment requests in under a minute:

1. **Add the bill** — take a photo or pick one from the gallery (crop it first if you like), paste the text, add lines by hand, or speak it in Hinglish ("do chai bees bees"). A photo is read by a vision model first (`/api/scan`, the image shrunk to about 1600 px and sent as a compressed JPEG): items with quantity and line total, the charges, and the printed bill total. If that scan fails for any reason — no key on the server, offline, rate limited, a slow or unreadable answer — the photo is read on the device instead, where it is straightened, resized, turned to grey and thresholded and read in English first — only a reading that is not already a whole English bill gets the second pass in English + Hindi, and the better reading wins. The text is then read the way a printed bill is laid out (this is the reader that was built against a real photo — see `tests/bill-ocr.test.js`): items only from between the table's header row (Item / Price / Qty / Total and the like, which also fixes the column order) and the Sub Total line, so the shop name, the invoice, the table number, the date, the phone number and the footer never become items; a rate printed with a % is never an amount, even when the amount wrapped onto the line below; the grand total is found behind a payment mode too ("Mode: Cash Total 346"); a ₹ misread as `%`, `&` or a leading 2 is accepted only when price × qty proves the line total (the real bill prints "Panner masala 180 o1 %180" and "Butter Naan X50 03 2150"); and a line whose printed price and quantity still do not multiply up to its line total keeps its line total and is marked for a look instead of being guessed at. CGST and SGST at the same rate are always equal, so when the reader loses one of the two amounts the other is copied — the real bill loses the SGST amount entirely. A printed total a few paise off the sum becomes the round-off line rather than a mismatch. A second real photo (Blueleaf Bistro — no item header at all, "2 x Masala Dosa", "2 « Veq Biryani", "2 + Hakka Noodles", a CGST read as "(651 (9%)" and an SGST read as "LOST (9%)") needed four more rules, all of them general: a table printed as "qty x name amount" with no header row *is* the table, so the address, the customer and the payment mode stay out of the item list; `«`, `»`, `+` and `*` are the multiplier OCR made of the x; a name wrapped onto the line below joins the line above (only inside that table, and only when the table carries on underneath); and two spellings of one dish ("Veg Biryani", "Veq Biryani") are read as one name while the rows stay separate. The rupee sign is the one that needed arithmetic: on that photo it came through as an extra leading digit on *every* amount (₹538.00 → 3538.00, ₹3,647.00 → 23,647.00), which no single line can prove. The bill proves it — exactly one rescaling makes the lines equal the printed Sub Total and the lines + charges equal the printed Total — so that reading is taken, and the review says so out loud instead of quietly showing different digits from the ones the camera saw. A tax line whose label the reader mangled is still a tax line: named by its rate, and two lines at one rate are CGST and SGST. A tail of single letters and stray symbols after a name — the crumbs OCR leaves ("Panner masala 180 o1L x180" reading as "Panner Masala O L") — is dropped from the name; the middle of a name is never touched. The AI scan is a switch in the app: turn it off and photos never leave the device. Either way what was read is shown line by line — name, quantity, line total — against the printed bill total, every line editable and deletable, with the lines that do not add up marked, so the split never starts from a wrong total.
2. **Add the people** — type or speak the names.
3. **Split** — equally, by item (shared items included), or with fixed amounts. Tax, service charge and the printed bill total are handled, and rounding is done to the paisa, so **the shares always add up to the exact total**.
4. **Settle** — see who paid what (multiple payers supported) and the fewest payments that clear every balance. Every receiver is asked for their own UPI ID, in a required box, and the pay link and QR are built from it — the link is also printed on screen. Each pay link goes into "Share on WhatsApp" and "Copy summary"; if a receiver still has no UPI ID, the app says so and warns before anything is shared. The split can be read aloud in Hindi.
5. **Track what comes back** — under each person who owes there is an "Add payment" box: the amount and the date, partial or full, with Undo for the last one and "Mark fully paid" for the rest. Each transfer shows what has been paid, what is left and whether it is pending, partly paid or paid. Once something is recorded, the pay link, the QR and the reminder carry **only what is left**, and a bill edited afterwards says so and recalculates. These repayments are kept apart from "Who paid the bill?" — they are two different ledgers. Nothing is verified: the amounts are marked by hand and saved only on this device.
6. **Start another** — the Bill card has a **New bill** button and the reading review has its own **Start new bill** button. It asks twice ("Tap again to clear") before it wipes anything, and the second tap is what actually clears the bill, the charges, the printed total and the reading on screen. The UPI IDs you entered stay, because they belong to the device, not to the bill.
7. **Save the bill** — "Save bill" keeps a copy in the browser under its own storage key, and "Saved bills" lists them to open, rename or delete (deleting asks twice). Opening one replaces the bill on screen; an unsaved bill needs a second tap first. The bill in progress, the saved UPI IDs and the theme are never touched by saving.

Three built-in sample bills let anyone try it in one tap. No login — it runs in the browser. The header has a light / dark switch; the choice is remembered.

## Requirements

Node 22 or newer (the tests use the built-in `node:test` runner and the app is built with Vite 6).

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # all tests: node --test tests/*.test.js
npm run build      # production build into dist/
npm run preview    # serve the production build locally
```

The app is static, but the AI scan needs a small server function. On Vercel, deploy the repository (not just `dist/`): `dist/` is served as the static site and `api/scan.js` becomes a serverless function at `/api/scan`.

| Variable | Default | What it does |
| --- | --- | --- |
| `VISION_API_KEY` | — | The key for the vision model. `OPENAI_API_KEY` is also read. **Required for AI scanning**; without it `/api/scan` answers 503 and every photo is read on the device. |
| `VISION_MODEL` | `gpt-4o-mini` | Model name sent to the service. |
| `VISION_API_URL` | `https://api.openai.com/v1/chat/completions` | Any OpenAI-compatible chat-completions endpoint. |
| `SCAN_MAX_PER_WINDOW` | `8` | Scans allowed per window, per server instance. |
| `SCAN_WINDOW_MS` | `600000` | Window length in ms (10 minutes). |

The key is read only on the server. It is never sent to the browser, never put in the bundle, and never logged. The rate limit is an in-memory map in one serverless instance: it slows abuse down, it is not a hard quota — use the provider's own spend limit for that.

On a purely static host (`dist/` alone) there is no `/api/scan`; the app notices, says so once in the toast and reads the photo on the device. Nothing breaks.

## Tests

`npm test` runs `node --test tests/*.test.js` — 246 tests; most are pure logic, and the screen tests drive the real `src/main.js` under jsdom:

- `tests/parser.test.js` — 12 tests: Hinglish bill lines, quantities, amounts, spoken prices, people and split commands.
- `tests/split.test.js` — 14 tests: equal / item-wise / fixed splits, shared items, tax and service charge, bill-total reconciliation, rounding to the paisa, UPI and pay-page link building.
- `tests/settle.test.js` — 6 tests: who-owes-whom, single and multiple payers, minimum transfer count, balances always zeroed exactly.
- `tests/samples.test.js` — 5 tests: the three sample bills parse to the expected items and totals.
- `tests/regressions.test.js` — 47 tests: the fixed bugs and the flows around them (unique ids, saved data repair, shortfall and excess blocking, pay links per settlement, payee naming, whole-word commands, invalid and negative amounts, reload).
- `tests/theme.test.js` — 6 tests: the light / dark palette, the switch markup, and the removed "Open app" links.
- `tests/receivers.test.js` — 12 tests: the UPI ID each receiver needs, the warning before sharing, the summary's pay links, the photo reading against the printed total, and the fixed-amount labels.
- `tests/ocr.test.js` — 15 tests: the grey-level threshold, the crop rectangle, the bill score, the choice between the English-only and the English + Hindi reading, small screenshots, which OCR read worse at their own size, are enlarged before reading, and the two bugs that made a cropped upload fail (a photo size read after the crop preview was cleared, and Tesseract's progress event read as a number), and that the local OCR files are only probed when the build ships them (`VITE_OCR_LOCAL=1`; otherwise the CDN is used directly, so no 404 on every scan).
- `tests/screen.test.js` — 5 tests: the receiver boxes and pay link on screen, the warn-then-share behaviour, the fixed-mode labels with Clear, and the camera / gallery / crop controls.
- `tests/payments.test.js` — 17 tests: pending / partial / paid, the remaining amount in the pay link and the shared summary, zero / negative / excess refused, Undo, Mark fully paid, the edit warning, and payments carried through saved-data repair.
- `tests/bills.test.js` — 10 tests: the saved-bill book — save, replace instead of duplicating, rename, delete, the snapshot, a broken entry, and its own storage key.
- `tests/repay.test.js` — 12 tests: the real screen with repayments — the boxes, a part payment and the reminder that asks only for the rest, the refusals, Mark fully paid and Undo, the edit warning, the note, saved bills opened / renamed / deleted, and a reload.
- `tests/bill-ocr.test.js` — 1 test: the real OCR text of a real printed bill ("HOTEL CITY LITE": "Panner masala 180 o1 %180", "Butter Naan X50 03 2150", an SGST with no amount, "Mode: Cash Total: % 346") read straight from the reader's output.
- `tests/bill-bistro.test.js` — 16 tests: the second real photo, end to end — the untouched OCR dump in `tests/fixtures/bistro-ocr.txt` read as the six printed lines (₹3,647 + ₹656.46 taxes = ₹4,303.46), the ₹-read-as-a-digit rescaling (and the two cases where it must *not* fire: a bill that already adds up, and a misread amount the totals cannot prove), « / » / + / * as the multiplier, the wrapped name, the two spellings of one dish, the mangled tax labels, a stray line under the last item, and the same reading through the screen with its rescaling note.
- `tests/newbill.test.js` — 4 tests: the New bill buttons — one tap arms it, the second clears, nothing is asked when the bill is already empty, the device's UPI IDs survive, and the reading review's own Start new bill behaves the same.
- `tests/billlayout.test.js` — 14 tests: a real printed bill end to end — the "Item / Price / Qty / Total" header, Panner Masala 1 → 180, Butter Naan 3 → 150, Sub Total 329.50, CGST 8.25, SGST 8.25, Round Off −0.50 and "Mode: Cash Total 346" — as a transcription and as the actual OCR dump, plus other column orders, wrapped amounts, rates that are not money, footer and contact lines that are not items, a ₹ read as a 2 (kept as the line total and marked), the real reading through the screen, and the same bill on the paste path.
- `tests/scanparse.test.js` — 12 tests: the scan answer validator — items, quantities, commas, a line total that disagrees with quantity × unit price, discounts made negative, "Sub Total" and a date line never becoming items, and what a hopeless answer is refused with.
- `tests/scanapi.test.js` — 11 tests: the server function itself — method, missing key, oversized body, the rate window, a slow model, a non-JSON model answer, an empty scan, and that the key is never echoed back.
- `tests/scan.test.js` — 11 tests: the client — the compressed upload, the timeout, the cooldown, the session cap, and that every failure the server can answer is a reason the caller can fall back from.
- `tests/scanui.test.js` — 6 tests: the real screen — an AI reading that fills the bill, every line edited (and a wrong entry refused), a line deleted, a failed scan falling back to the device reading, the switch off meaning no upload at all, and a photo refused by type or size before the crop step.
- `tests/helpers/dom.js` — jsdom setup shared by the tests that need a DOM and `localStorage`.

## Project structure

```
index.html                landing page + app shell (single page, four steps)
package.json              scripts, deps, and the Node >=22 engine requirement
api/scan.js               Vercel function: the bill photo to a vision model, JSON back
vite.config.js            Vite config
public/styles.css         main styles (black / olive / brass theme)
public/patch.css          extra styles, and the override layer: charge editing, settlement,
                          light theme, uniform background, review rows, phone layout
public/pay.html           standalone pay page (UPI button + QR) for shared links
public/theme.js           light / dark switch (remembers the choice)
public/sw.js              network-first service worker
public/favicon.svg        icon
public/manifest.webmanifest  web app manifest
src/main.js               UI wiring, steps and localStorage state
src/parser.js             Hinglish bill / split language parsing, and the layout rules a
                          printed bill is read by (item table, columns, rates, totals)
src/split.js              paise-exact split maths
src/settle.js             who-owes-whom settlement algorithm
src/views.js              result model, share and transfer messages, UPI notes
src/payments.js           repayments: status, remaining amounts, refusals, totals
src/bills.js               saved bills: the second localStorage key, save / rename / delete
src/amount.js             amount parsing and validation
src/state.js              saved state shape, version and loading
src/ids.js                unique ids and repair of saved data
src/render.js             small render helpers
src/upi.js                UPI deep links, pay-page links, WhatsApp messages
src/speech.js             Web Speech API (hi-IN recognition + Hindi readback)
src/ocr.js                bill photo preparation (orientation, resize, grey, contrast,
                          threshold), the two Tesseract readings (eng, eng+hin), the crop
src/scan.js               the AI scan client: compress, upload, timeout, cooldown, and a
                          reason for every failure the caller can fall back from
src/scanparse.js          the scan answer validator, prompt and limits (shared by the
                          function and the browser)
scripts/minify-css.mjs    minifies public/styles.css and public/patch.css into dist
src/samples.js            built-in sample bills
tests/                    node:test suites, run with npm test
```

Paths under `public/` are served from the site root, so the app links to `/styles.css`, `/patch.css`, `/pay.html`, `/theme.js` and `/sw.js`. Both stylesheets are served as plain files, in that order, because `patch.css` is the override layer — the cascade depends on the link order in `index.html`. `public/fonts/` and `public/ocr/` hold optional local font and OCR assets and are gitignored; without them the app uses the CDN copies.

## Privacy and offline

- No login, no account, nothing to sign up for.
- **With AI scanning on (the default), a bill photo is sent to a scanning service to be read** — a vision model behind `/api/scan`, which is a third-party service. Only that photo is sent: no name, no list of people, no amounts you typed, nothing from a saved bill. The photo is not stored by HisaabSplit, and the key the service needs never reaches the browser.
- **Switch AI scanning off and the photo is read on your device only**, with Tesseract running in the browser. Nothing about the photo leaves the page. If an AI scan fails, the app falls back to that same on-device reading.
- Bill data, the saved bills, the theme choice and the AI switch are stored in your browser's localStorage. Manual entry, pasting text and splitting work offline; voice input and the AI scan need internet.
- Repayments are marked by hand, are not checked with any bank or UPI app, and are saved only on this device. Two phones keep two independent records.

## Limitations

- **Printed bills work best; check handwritten ones.** Handwritten OCR is unreliable — the app says so and pushes voice/typing, and every line is editable.
- A line the reader cannot make add up — a price and a quantity that do not multiply to the printed line total, usually a ₹ misread as a digit — keeps the printed line total and is marked for a look. It is a flag, not a correction: the reviewer still has to look at it. The photo is thresholded, which is what makes a printed bill read well and a faint handwritten one less so; crop tight around the item lines when the edge of the photo is cluttered.
- **The AI scan was never run against a real vision model.** This build was made without an API key, so `/api/scan` was tested with a stubbed fetch and a fake answer, and the function itself with its own tests. The request it builds, the JSON it expects and every failure path are checked; the model's actual reading of a real bill photo is not. The first real check is: set `VISION_API_KEY` on the deployment, scan a printed bill, and compare it with the paper.
- The AI scan's weak spot is a bill it cannot read at all: it says so, and the photo is read on the device instead. A handwritten bill is still a coin toss either way.
- The review panel and the switch were checked in a headless browser at phone width (390, 430 px) and in jsdom; a real phone camera, a real UPI app tap and WhatsApp's own rendering still need a person with a phone.
- Voice input needs Chrome or Edge, and may use the browser's online speech service, so it can need internet.
- The first visit needs internet. QR generation and first-time OCR load their libraries from a CDN, so they also need internet.
- "Fewest payments" uses a greedy debtor/creditor matching — it always clears every balance in at most (people − 1) payments, which is the fewest you can guarantee.
- HisaabSplit only builds UPI links — payments happen in your UPI app. Check the name and amount before paying.
- Clearing browser data erases the bill, the saved bills and every marked payment.
- Saved bills and marked payments live in one browser only — they do not travel with a shared link, and there is no sync.
- The repayments were checked in a headless browser and in jsdom; the date picker and the browser's own localStorage quota behaviour still need a real phone.
- The scan rate limit is per serverless instance, in memory, so a burst across several instances can exceed it. It is there to slow abuse, not to enforce a quota.

## Built with

Vanilla JS + Vite, no framework. Tesseract.js (OCR), Web Speech API (voice), qrcode (QR). Original work.
