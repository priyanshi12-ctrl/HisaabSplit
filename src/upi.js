// UPI link + WhatsApp share builders

export const UPI_RE = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/;

export function upiLink({ vpa, payee, amount, note }) {
  const params = new URLSearchParams({
    pa: vpa,
    pn: payee || 'HisaabSplit',
    am: (Math.round(amount * 100) / 100).toFixed(2),
    cu: 'INR',
    tn: (note || 'Bill split').slice(0, 60),
  });
  return 'upi://pay?' + params.toString();
}

// https:// pay page (public/pay.html) — a link that is tappable inside WhatsApp,
// shows a UPI button and a QR code. `origin` is usually location.origin.
export function payPageLink(origin, { vpa, payee, amount, note }) {
  const params = new URLSearchParams({
    pa: vpa,
    pn: payee || '',
    am: (Math.round(amount * 100) / 100).toFixed(2),
    cu: 'INR',
    tn: (note || 'Bill split').slice(0, 60),
  });
  return String(origin || '').replace(/\/$/, '') + '/pay.html?' + params.toString();
}

// payLinks: optional { [personId]: 'https://…' } — tappable pay page per person
// settleLines: optional array of "Aman → Rahul: ₹273" strings
export function whatsappText({ title, shares, payerVpa, inrFmt, payLinks = {}, settleLines = [] }) {
  const lines = shares.map(s => `${s.person.name}: ${inrFmt(s.amount)}` + (payLinks[s.person.id] ? `\n  Pay: ${payLinks[s.person.id]}` : '')).join('\n');
  let t = `${title} — split summary\n${lines}`;
  if (settleLines.length) t += `\n\nSettle up:\n${settleLines.join('\n')}`;
  if (payerVpa) t += `\n\nUPI: ${payerVpa}`;
  t += '\n\n— HisaabSplit';
  return t;
}

export function whatsappUrl(text) {
  return 'https://wa.me/?text=' + encodeURIComponent(text);
}
