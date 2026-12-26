# BillBarabar — handoff notes

The app in this folder was **HisaabSplit**. It is now **BillBarabar**, with your logo and your
palette, and it has a landing page. This file records what changed, what was left alone on
purpose, and what is still waiting on you.

---

## 1. What is where

| Path | What it is |
|---|---|
| `index.html` | **New.** The landing page. This is the home page now. |
| `app.html` | **The old `index.html`**, untouched in behaviour — the working tool. |
| `public/landing.css` | **New.** Landing-page styles. Loads after `styles.css` + `patch.css`, so it inherits every token and the whole light/dark switch. |
| `public/landing.js` | **New.** 60 lines. Moves the phone in "From paper to paid" as you scroll. |
| `public/logo.svg` | **New.** The mark, rebuilt as vectors from your PNGs. |
| `public/favicon.svg` | Rebuilt: cream square, teal receipt, coral bars. |
| `public/*.png` | `favicon-32`, `icon-192`, `icon-512`, `apple-touch-icon`, `og-image` — all regenerated from the new mark. |

`npm run dev` → `/` is the landing page, `/app.html` is the tool.
`npm run build` emits both pages.

---

## 2. The palette, sampled from your PNGs

| Token | Light | Dark | Where it came from |
|---|---|---|---|
| `--paper` | `#faf9f4` | `#0b1f1e` | cream card / ink card |
| `--ink` | `#0b1f1e` | `#f7f5ec` | the dark card's fill |
| `--accent` (teal) | `#12766e` | `#2f9d92` | the receipt body |
| `--coral` (new token) | `#fe6b5f` | `#ff7c70` | the two bars, the word "Barabar" |

Everything is driven by CSS custom properties, so this was a token swap, not a rewrite —
`public/styles.css` and `public/patch.css` for the app, and the landing page reads the same
variables. The old terracotta `#a9502f` on `#faf7f0` is gone.

`--coral` is used as a **mark**, never as a button: the torn edge of the logo, the second half of
the wordmark, warnings, the "your bill next" panel. Buttons stay teal, so there is always one
obvious thing to press.

---

## 3. The logo

Your PNGs stay the source of truth. The implementation is a 4-line SVG:

```html
<svg class="logo" viewBox="0 0 64 71" aria-hidden="true">
  <path class="logo-body" d="M12 11a7 7 0 0 1 7-7h26a7 7 0 0 1 7 7v29l-6.667-6-6.667 6-6.666-6-6.667 6-6.667-6-6.666 6z"/>
  <rect class="logo-bar" x="12" y="46" width="40" height="7.5" rx="3.75"/>
  <rect class="logo-bar" x="12" y="59.5" width="40" height="7.5" rx="3.75"/>
</svg>
```

`.logo-body` fills with `--logo-body` (teal on cream, cream on ink) and `.logo-bar` with `--coral`,
so one snippet works on both themes. The wordmark is HTML text — `Bill` in ink, `Barabar` in coral —
so it stays selectable and searchable.

---

## 4. Landing page: what is on it, and where the claims come from

| Section | Backed by |
|---|---|
| Hero receipt — Hotel Annapurna, ₹819, Rahul ₹263 / Priya ₹323 / Aman ₹233 | The app's own `computeSplit()` on the built-in sample. Sum = 819 exactly. Nothing invented. |
| "Three ways in" — speak, snap, type | `src/ocr.js`, `src/speech.js`, `src/parser.js`; the Hinglish example is a real test fixture |
| Five steps phone | `src/split.js` → `src/settle.js` → `src/payments.js` / `src/upi.js` |
| Features grid (8) | paise maths (`split.js` header), item-wise assignees, extras, multiple payers, `upi://` links + QR, WhatsApp summary, `src/bills.js`, PWA shell in `public/sw.js` |
| "Said plainly" | the real trade-offs: AI scan sends the photo, voice uses the browser's service, payments are marked by hand — the same caveats as `README.md` and `privacy.html` |
| FAQ (8) | each answer checked against the code before it was written |

**What is deliberately absent:** no star rating, no testimonial wall, no "trusted by N people", no
clinician-style endorsement, no pricing table. Linea's template invents all of those; this page
does not. When you have real quotes and real numbers, they go in — not before.

---

## 5. Photos — decided: none

The "Every table, its own maths" band is **drawn, not photographed**: four panels made of a
gradient, the app's ledger grid, one line icon and a coral hairline. Zero image requests, zero
licences, and nothing to go stale.

Note for later: a stock search for these slots returned Getty and Dreamstime rights-managed images
plus editorial photos from news articles — none shippable without a licence. That is why the page
was built photo-free, and why it can stay that way without looking unfinished. If you ever want a
photo in one of the four panels, the markup is a plain `div`:

```css
.place-media { background-image: url(/img/restaurant.jpg); background-size: cover; }
```

## 6. What was left alone, and why

- **Storage keys are still `hisaabsplit` and `hisaabsplit_bills`.** Renaming them would orphan every
  saved bill in every existing user's browser. The brand is in the UI; the keys are plumbing.
- **The repo name and the GitHub URL** still say `HisaabSplit` — that is your call, not mine.
- **`hisaab-split-zeta.vercel.app`** was replaced with `billbarabar.vercel.app` in the OG/meta tags.
  Change it if the real domain is different.
- **`.git` was not copied** into this folder; the working copy is clean of your history.

---

## 7. Checks

```
npm test    → 256 pass, 0 fail
npm run build → dist/index.html 23.6 kB, dist/app.html 22.3 kB (multi-page, both emitted)
```

Two test files were retargeted because the tool moved page:
`tests/helpers/dom.js` and `tests/theme.test.js` now read `app.html` instead of `index.html`.
That is the only change to the test suite.

---

## 8. Round two — the changes after the first deploy

| Asked for | Done |
|---|---|
| Remove "Open the app" | Gone from the landing nav, the footer and the closing section. "Split a bill" in the hero and "Open BillBarabar" at the end both still lead to `/app.html`. |
| Remove the Privacy option | Gone from both nav bars, both footers and the two links in the "Said plainly" band. `privacy.html` still exists and still deploys at `/privacy.html` — it is just unlinked. |
| Sample names | `src/samples.js` restaurant sample is now **Vidyut, Mohor, Atharva**. The split is unchanged — Vidyut ₹263, Mohor ₹323, Atharva ₹233 — so the landing page's hero receipt and phone show the same sums with the new names. The chai and Goa samples keep their own names. |
| Transitions between pages | `@view-transition { navigation: auto }` in `styles.css` (native cross-document view transitions) plus `public/nav.js`, a 50-line fade fallback for browsers that don't have them. Both respect `prefers-reduced-motion`. |
| Skeleton while scanning | `#scanSkeleton` in `app.html` — five shimmering bars where the bill lines will land, shown and hidden by `reading()` inside `runOcr()` in `src/main.js`, for both the AI scan and the on-device read. |
| Eyebrow | "Free · No login · Built for how India pays" → **"Built for how India pays"**. |
| Theme switch animation | The sun and moon now cross-fade, rotate and scale into each other instead of snapping; the button also scales down on press and tints on hover. |

`tests/regressions.test.js` was updated with the new sample names — those five tests read the
restaurant sample and assert on its people. 256 pass, 0 fail.

## 9. Round three — after the first deploy, from the live site

| Seen on the live site | Fixed |
|---|---|
| "Rahul, Priya aur Aman" under the Name field, and R / P / A in the empty state | Both were hard-coded outside `samples.js` — the hint is in `app.html`, the ghost initials are a template string in `renderPeople()` in `src/main.js`. Now "Vidyut, Mohor aur Atharva" and V / M / A. |
| Coral dots scattered about | Two different things, both gone: the two decorative coral bars I had added to each of the four place panels, the coral dot in the hero eyebrow and the coral dot on the "Say it" card (all pure ornament, no meaning). **And the logo's two coral bars themselves, at small sizes** — see below. |

**The rule I applied to the mark.** The full lockup — receipt *plus* the two coral bars — is
your logo, and it is kept wherever the mark is large enough to read as one drawing: the closing
section of the landing page, `logo.svg`, and `og-image.png`. Everywhere the mark is small (nav on
both pages, the footer, the favicon and the app icons) it is now **the receipt alone**. At 20–26 px
the bars were separating from the receipt and reading as two stray red dashes on every page and in
every browser tab — which is the thing you kept seeing.

That is one line per place to reverse: put the two `<rect class="logo-bar">` back inside the
`<svg class="logo">` and set `viewBox="0 0 64 71"`.

Red that is *left*, on purpose, because it carries meaning: the "Barabar" wordmark, the coral
initial on the middle person's avatar, the coral "!" circles in the "Said plainly" list, and the
coral "+" on "Your bill next".

## 10. Round four — the logo back, and a hero that moves

**The logo is whole again.** The two coral bars are back in every small mark — nav on both pages,
the footer, `privacy.html`, the favicon and the app icons — at `viewBox="0 0 64 71"`. The misread
in round three was mine: the "red dashes" were the ornament I had added to the place panels and the
eyebrow, not your logo. Only that ornament is gone now.

**The hero receipt animates.** It is the one piece of the page that shows the product working, so it
now plays its own story once, in about 2.7 seconds:

| Beat | What happens |
|---|---|
| 0.0 s | the card lands: fades up from below, settles its −0.6° tilt |
| 0.4 s | the shop name and table line fade in |
| 0.5–0.9 s | the five bill lines arrive one at a time, each amount counting up from ₹0 |
| 1.0 s | the total counts up to ₹819, then gives one small kick as it lands |
| 1.5–1.9 s | the shares settle underneath — Vidyut, Mohor, Atharva, counting up in turn |
| 2.1 s | the tick line: "Adds up to ₹819, exactly" |
| 2.2 s | the "adds up to the last paisa" tag slides in from below |

After that the flag comes off and the card is ordinary CSS again, so it also lifts slightly under
the pointer.

Implementation, since it matters later: an inline script in the head sets `rc-anim` on `<html>`
before the first paint, which hides the parts (no flash). `landing.js` reveals them in order and
removes the flag. If the script never runs, a 3 s timer in the head shows everything anyway, and
`prefers-reduced-motion: reduce` skips the whole thing — the card is simply complete from the
first frame. The figures are read off the page and counted back to their exact values, so the
animation can never leave a wrong number behind.

## 11. Round five, the aesthetics pass

Your list, in your order.

**Corners, a little less round.** `16px` was bubbly. The receipt card is now `10px`, cards `8px`,
chips and small squares `6px`, and the phone's body and screen came down from `42 / 32px` to
`26 / 17px`. The app's own tokens moved with it (`--radius 12 → 10`, `--radius-sm 8 → 6`), so the
two pages still feel like one product. Circles that mean something, avatars, step numbers, stay
circles.

**Em dashes: none left.** Zero `—` in `index.html`, `app.html`, `privacy.html`, `pay.html`, `src/`
and `tests/`. Each one was rewritten rather than swapped for another dash: an aside became a comma,
a list became a colon or a semicolon, and a second sentence became a full stop. Three small
consequences worth knowing:

- the shared WhatsApp summary is now `Hotel Annapurna · split summary` and signs off with just
  `BillBarabar` on its own line, instead of a leading dash;
- two places used a lone dash as a placeholder for "no amount"; those are now `–` (en dash), which
  is a glyph, not punctuation;
- 34 test assertions check that exact wording, so they were updated in the same pass. 256 pass, 0
  fail afterwards.

**The page uses the window.** The measure went from `1120px` to a single `--shell: 1360px`, and the
nav, every band and the footer all sit on that one grid now, so nothing is a column down the middle
with empty margins either side. It is filled without being scattered: text blocks keep their own
measure (`44–48ch` for prose, `30ch` for headlines), section openings are a two-column header (the
title on the left, the lede on the right, both on the same baseline), the FAQ title now sits beside
its list instead of above it, and the footer is one row: mark, fine print, source. The hero fills
the first screen (`min-height: min(100svh - nav, 820px)`), so the page opens as a whole screen and
still shows the next band's hairline.

**Slow, on the way in.** Anything marked `data-rv` fades up 26px over `0.95s` and only when it
reaches the lower part of the screen; siblings in a group wait `70ms` more than the one before, so
a row of three cards arrives as a small wave rather than a block. The hidden state is set before
the first paint by a flag on `<html>` (no flash), and there is a 4 s failsafe plus a
`prefers-reduced-motion` opt-out that shows everything at once. After a full scroll of the page,
48 of 48 marked elements end at `opacity: 1`; nothing stays invisible.

**"Five steps" got its own, softer treatment.** The steps used to snap between `opacity .42` and
`1`. Now:

| Before | Now |
|---|---|
| step opacity flipped in `.35s` | `0.8s` cross-fade and a 6px lift, and the heading warms from grey to ink |
| one number was teal, the rest outline | numbers fill teal as they are passed, and the active one keeps a soft ring |
| no line between the steps | a hairline rail runs down the numbers and turns teal behind you as you go |
| the phone's sections popped open in `.5s` | `0.75–0.85s`, on the same easing as the rest of the page, so the screen settles instead of flipping |

**Small things that read as "professional".** A hairline rule before every kicker; a sticky nav that
grows a soft shadow once the page has moved, with one quiet "Split a bill" button on the right; the
hero facts using small squares instead of ticks, so the only ticks on the page are the ones that
mean "this adds up"; cards that lift `3px` on hover with a hairline shadow, buttons that lift `1px`.

Not done, and worth saying: this is still the landing page and the app, no photographs, no claims I
cannot point at in the code. Nothing is deployed yet, so `billbarabar.vercel.app` is still the
previous build until you upload this.

## 12. Still to do

- [x] Photos — no photographs, by choice; the four panels are drawn
- [ ] Real domain, if not `billbarabar.vercel.app`
- [ ] Real reviews/testimonials, if you want a proof section — I'll build it around whatever you supply
- [ ] Decide whether the repo gets renamed to match
- [ ] Deploy
