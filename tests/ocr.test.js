// The parts of the photo reader that run without a browser: the threshold, the crop
// rectangle, and choosing between the English-only and the English+Hindi readings.
import { test } from 'node:test';
import assert from 'node:assert';

import {
  BILL_PSM, MAX_EDGE, CONTRAST_CLIP, otsuThreshold, cropRect, cropPhoto, progressValue,
  scoreBillText, pickBetterReadings, localOcrEnabled } from '../src/ocr.js';

test('ocr setup: a single column of text, a capped long edge, a real threshold', () => {
  assert.equal(BILL_PSM, 4, 'a bill is one column of lines, not a uniform block');
  assert.ok(MAX_EDGE >= 1000 && MAX_EDGE <= 2400, 'a phone photo is shrunk, not kept at 4000 px');
  assert.ok(CONTRAST_CLIP > 0 && CONTRAST_CLIP < 0.1);
});

test('otsu: two clear peaks get a threshold between them', () => {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < 40; i++) hist[30 + i % 5] += 6;    // ink
  for (let i = 0; i < 40; i++) hist[210 + i % 5] += 6;   // paper
  const t = otsuThreshold(hist);
  // the split sits at the top of the ink peak and well clear of the paper peak, so every
  // ink pixel lands below the threshold and every paper pixel above it
  assert.ok(t >= 30 && t < 210, 'between the peaks, got ' + t);
  assert.ok(hist.slice(0, t + 1).reduce((a, b) => a + b, 0) > 0, 'ink is separated');
  assert.equal(hist.slice(t + 1).reduce((a, b) => a + b, 0), hist.slice(210, 215).reduce((a, b) => a + b, 0), 'only paper stays above');
});

test('otsu: a blank image has no threshold to find', () => {
  assert.equal(otsuThreshold(new Array(256).fill(0)), 127);
  const flat = new Array(256).fill(0); flat[200] = 50;
  const t = otsuThreshold(flat);
  assert.equal(typeof t, 'number');
  assert.ok(t >= 0 && t <= 255);
});

test('crop: the selection is scaled to the photo, not kept in screen pixels', () => {
  // the photo is shown at half size on a phone screen
  const image = { width: 300, height: 400, naturalWidth: 600, naturalHeight: 800 };
  const r = cropRect({ x: 30, y: 40, w: 150, h: 200 }, image);
  assert.deepEqual(r, { x: 60, y: 80, w: 300, h: 400 });
});

test('crop: the rectangle is clamped to the photo', () => {
  const image = { width: 300, height: 400, naturalWidth: 600, naturalHeight: 800 };
  const r = cropRect({ x: 280, y: 380, w: 400, h: 400 }, image);
  assert.ok(r.x + r.w <= 600);
  assert.ok(r.y + r.h <= 800);
  assert.equal(r.w, 40);
  assert.equal(r.h, 40);
});

test('crop: no selection, a stray tap, or a photo with no size reads the whole photo', () => {
  const image = { width: 300, height: 400, naturalWidth: 600, naturalHeight: 800 };
  assert.deepEqual(cropRect(null, image), { x: 0, y: 0, w: 600, h: 800 });
  assert.deepEqual(cropRect({ x: 10, y: 10, w: 3, h: 3 }, image), { x: 0, y: 0, w: 600, h: 800 });
  assert.deepEqual(cropRect({ x: 10, y: 10, w: 0, h: 0 }, image), { x: 0, y: 0, w: 600, h: 800 });
  assert.deepEqual(cropRect({ x: 1, y: 1, w: 50, h: 50 }, { width: 0, height: 0 }), { x: 0, y: 0, w: 0, h: 0 });
});

test('crop: a photo shown at full size is cropped in the same pixels', () => {
  const image = { width: 600, height: 800, naturalWidth: 600, naturalHeight: 800 };
  assert.deepEqual(cropRect({ x: 20, y: 30, w: 100, h: 120 }, image), { x: 20, y: 30, w: 100, h: 120 });
});

test('score: a reading with item lines and amounts beats plain noise', () => {
  const bill = 'Paneer Tikka 280\nNaan 2 80\nChai 40\nGST 20\nTotal 420';
  const noise = '~~ ~~\nll 11\n';
  assert.ok(scoreBillText(bill) > scoreBillText(noise));
  assert.equal(scoreBillText(''), 0);
});

test('score: bill words add weight, a bare number line adds little', () => {
  const withWords = 'Grand Total 420';
  const withoutWords = 'Xyz 420';
  assert.ok(scoreBillText(withWords) > scoreBillText(withoutWords));
});

test('pick: the better reading wins, and a tie goes to English + Hindi', () => {
  const eng = 'Paneer Tikka 280';
  const engHin = 'Paneer Tikka 280\nनान 80';
  const a = pickBetterReadings({ eng, engHin });
  assert.equal(a.winner, 'eng+hin', 'more item lines read = better');
  assert.equal(a.text, engHin);
  assert.ok(a.engHinScore > a.engScore);

  const tie = pickBetterReadings({ eng: 'Chai 40', engHin: 'Chai 40' });
  assert.equal(tie.winner, 'eng+hin');
  assert.equal(tie.text, 'Chai 40');

  const betterEng = pickBetterReadings({ eng: 'Thali 250\nLassi 75\nTotal 325', engHin: 'Thali\nLassi' });
  assert.equal(betterEng.winner, 'eng');
  assert.equal(betterEng.text, 'Thali 250\nLassi 75\nTotal 325');
});

test('pick: an empty pair never throws and never invents text', () => {
  const r = pickBetterReadings({});
  assert.equal(r.text, '');
  assert.equal(r.engScore, 0);
  assert.equal(pickBetterReadings(null).text, '');
});

// ---- the two bugs that made a cropped upload fail ----

test('crop: the size the crop is computed against is the size at load time, never 0×0', () => {
  // "Read the selection" used to run after the preview had been cleared, so the photo's size was
  // 0×0 by then and the crop rectangle came out empty — an empty canvas went to Tesseract and the
  // app blamed the internet. The size is now noted when the photo loads, and this is the guard.
  const loaded = { width: 364, height: 260, naturalWidth: 1400, naturalHeight: 1000 };
  const rect = cropRect({ x: 20, y: 40, w: 320, h: 160 }, loaded);
  assert.deepEqual(rect, { x: 77, y: 154, w: 1231, h: 615 }, 'display pixels scale to the real photo');
  const lost = cropRect({ x: 20, y: 40, w: 320, h: 160 }, { width: 0, height: 0, naturalWidth: 0, naturalHeight: 0 });
  assert.deepEqual(lost, { x: 0, y: 0, w: 0, h: 0 }, 'a lost size is visible here, and handled below');
});

test('crop: an empty rectangle hands back the whole photo instead of an empty canvas', async () => {
  const file = { name: 'bill.jpg' };
  assert.equal(await cropPhoto(file, { x: 0, y: 0, w: 0, h: 0 }), file);
  assert.equal(await cropPhoto(file, { x: 10, y: 10, w: 3, h: 200 }), file, 'a sliver is not a crop');
  assert.equal(await cropPhoto(file, null), file);
});

test('crop: the progress Tesseract reports is an event, not a number', () => {
  // the logger receives { status, progress }; reading it as a number printed "Reading the bill… NaN%"
  assert.equal(progressValue({ status: 'recognizing text', progress: 0.42 }), 0.42);
  assert.equal(progressValue(0.7), 0.7);
  assert.equal(progressValue({ status: 'loading tesseract core' }), null, 'no progress yet — show nothing');
  assert.equal(progressValue(undefined), null);
  assert.equal(progressValue(NaN), null);
  assert.equal(progressValue(5), 1, 'clamped');
  assert.equal(progressValue(-1), 0);
});


// The local OCR assets (public/ocr/) are gitignored, so a deployment that does not ship them used to
// answer 404 to the probe that looks for them — a red line in the console of every scan, on every
// phone, for a feature the deployment never had. The probe is now opt-in.
test('ocr: the local OCR files are only probed when the build ships them', () => {
  assert.equal(localOcrEnabled({}), false, 'a plain production build downloads from the CDN and probes nothing');
  assert.equal(localOcrEnabled({ PROD: true }), false, 'production alone is not enough');
  assert.equal(localOcrEnabled({ DEV: true }), true, 'the dev server has public/ocr/ on disk');
  assert.equal(localOcrEnabled({ VITE_OCR_LOCAL: '1' }), true, 'a deployment that shipped the files says so');
  assert.equal(localOcrEnabled({ VITE_OCR_LOCAL: '0' }), false);
  assert.equal(localOcrEnabled(null), false, 'no env at all (node, a test) never probes');
});
