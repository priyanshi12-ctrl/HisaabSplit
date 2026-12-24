// Web Speech API wrappers — recognition (hi-IN / en-IN) + Hindi TTS readback

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

export function recognitionSupported() { return !!SR; }

export function listen({ lang = 'hi-IN', onInterim, onFinal, onError, onEnd }) {
  if (!SR) { onError?.('Voice input is not supported in this browser — try Chrome or Edge, or type instead.'); return null; }
  const rec = new SR();
  rec.lang = lang;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = '';
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const t = e.results[i][0].transcript;
      if (e.results[i].isFinal) finalText += t + ' ';
      else interim += t;
    }
    if (interim) onInterim?.(interim);
    if (finalText.trim()) onFinal?.(finalText.trim());
  };
  rec.onerror = (e) => {
    const msg = e.error === 'not-allowed' ? 'Microphone permission denied — allow the mic in your browser.'
      : e.error === 'no-speech' ? 'Didn\'t hear anything — please try again.'
      : e.error === 'network' ? 'Voice needs internet — you can type instead.'
      : 'Voice input failed — you can type instead.';
    onError?.(msg);
  };
  rec.onend = () => onEnd?.();
  try { rec.start(); } catch { onError?.('Couldn\'t start the microphone — please try again.'); return null; }
  return rec;
}

// Hindi readback of the hisaab
export function speakHindi(text) {
  if (!('speechSynthesis' in window)) return false;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'hi-IN';
  u.rate = 0.95;
  const pickVoice = () => {
    const vs = window.speechSynthesis.getVoices();
    const hi = vs.find(v => /^hi/i.test(v.lang)) || vs.find(v => /en-IN/i.test(v.lang));
    if (hi) u.voice = hi;
    window.speechSynthesis.speak(u);
  };
  if (window.speechSynthesis.getVoices().length) pickVoice();
  else { window.speechSynthesis.onvoiceschanged = () => pickVoice(); }
  return true;
}
