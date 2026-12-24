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

// settleLines: optional array of { from, to, amount, link } — or of ready-made strings.
// When given, the message lists the shares for reference and then ONLY the payments
// that actually need to be made, each with its own pay link — nobody is asked to pay twice,
// and no separate UPI-ID line is added next to the settlement lines.
// Without settleLines (before anyone has said who paid) each share carries its payLinks entry.
export function whatsappText({ title, shares, payerVpa, inrFmt, payLinks = {}, settleLines = [] }) {
  // a settlement line is only printed when it is a real payment between two different people
  const lines = (Array.isArray(settleLines) ? settleLines : []).filter(l => (typeof l === 'string' ? l.trim() !== '' : !!l && l.from !== l.to));
  const hasSettle = lines.length > 0;
  const body = hasSettle
    // the "Settle up" block below carries every pay link
    ? shares.map(s => `${s.person.name}: ${inrFmt(s.amount)}`).join('\n')
    : shares.map(s => `${s.person.name}: ${inrFmt(s.amount)}` + (payLinks[s.person.id] ? `\n  Pay: ${payLinks[s.person.id]}` : '')).join('\n');
  let t = `${title} — split summary\n${body}`;
  if (hasSettle) {
    const settle = lines.map(l => typeof l === 'string'
      ? l
      : `${l.from} pays ${l.to} ${inrFmt(l.amount)}` + (l.link ? `\n  Pay: ${l.link}` : '')).join('\n');
    t += `\n\nSettle up:\n${settle}`;
  }
  if (payerVpa) t += `\n\nPay to UPI ID: ${payerVpa}`;
  t += '\n\n— HisaabSplit';
  return t;
}

export function whatsappUrl(text) {
  return 'https://wa.me/?text=' + encodeURIComponent(text);
}
