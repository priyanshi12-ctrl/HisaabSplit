// Client-side bill OCR — tesseract.js loaded from CDN at runtime, local models when present.
const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@6.0.1/dist/tesseract.esm.min.js';
const LOCAL = { workerPath: '/ocr/worker.min.js', corePath: '/ocr/', langPath: '/ocr/lang' };

let workerPromise = null;

async function loadTesseract() {
  const m = await import(/* @vite-ignore */ TESS_URL);
  const T = (m.default && m.default.createWorker) ? m.default : m;
  if (!T || !T.createWorker) throw new Error('tesseract load failed');
  return T;
}

export async function ocrImage(file, onProgress) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const Tesseract = await loadTesseract();
      const logger = (m) => { if (m.status === 'recognizing text') onProgress?.(m.progress); };
      let localOk = false;
      try { localOk = (await fetch('/ocr/worker.min.js', { method: 'HEAD' })).ok; } catch {}
      if (localOk) {
        try { return await Tesseract.createWorker(['eng', 'hin'], 1, { ...LOCAL, logger }); } catch {}
      }
      return await Tesseract.createWorker(['eng', 'hin'], 1, { logger }); // CDN models
    })();
  }
  let worker;
  try { worker = await workerPromise; } catch (e) { workerPromise = null; throw e; }
  const { data } = await worker.recognize(file);
  return data.text || '';
}
