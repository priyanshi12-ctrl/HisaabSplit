// HisaabSplit — the few DOM helpers the UI and its tests share.

// The first letter of a name, for the round avatar next to it.
export function initial(name) {
  return Array.from(String(name).trim())[0] || '?';
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Every avatar colour ends up inside a style attribute, and a saved bill is data that came from
// somewhere else once. Only a plain hex colour is allowed through; anything else falls back.
export function safeColor(c, fallback = '#e7b72e') {
  return typeof c === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c.trim()) ? c.trim() : fallback;
}

export function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}
