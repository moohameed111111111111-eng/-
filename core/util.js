export function uid(prefix) {
  const a = new Uint8Array(12);
  globalThis.crypto.getRandomValues(a);
  return prefix + '_' + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

export class AppError extends Error {
  constructor(status, code, detail = {}) {
    super(code);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export const clean = (v, max) => String(v ?? '').replace(/\u0000/g, '').trim().slice(0, max);

// True when text is really binary bytes read as text (control characters / replacement glyphs):
// such content must never reach the chat transcript or a prompt.
export const looksBinary = (v) => {
  const s = String(v ?? '').slice(0, 4000);
  if (!s) return false;
  let bad = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || (c >= 127 && c < 160) || c === 0xfffd) bad += 1;
  }
  return bad > 4 && bad / s.length > 0.01;
};

// A stored message whose file was once read as text can carry binary garbage (or a raw
// data URL) after its '[File: name]' line. Hide that part when showing or using the message.
export const displayText = (v) => {
  const s = String(v ?? '');
  if (!s.includes('[File:')) return s;
  const parts = s.split(/(\[File: [^\]\n]*\]\n?)/);
  return parts.map((part, i) => (i % 2 === 0 && part && (part.startsWith('data:image/') || looksBinary(part)) ? '' : part)).join('');
};

// Deliberately pessimistic: Arabic costs more tokens per character than Latin text.
export function estimateTokens(text) {
  const s = String(text || '');
  const arabic = (s.match(/[\u0600-\u06FF]/g) || []).length;
  return Math.ceil(arabic / 2.2 + (s.length - arabic) / 3.6);
}

export function clipToTokens(text, maxTokens) {
  const s = String(text || '');
  const est = estimateTokens(s);
  if (est <= maxTokens) return { text: s, truncated: false };
  let cut = s.slice(0, Math.max(0, Math.floor((s.length * maxTokens) / est) - 2));
  const sp = cut.lastIndexOf(' ');
  if (sp > cut.length * 0.7) cut = cut.slice(0, sp);
  return { text: cut + ' […]', truncated: true };
}

export function redact(text, secret) {
  let s = String(text ?? '');
  if (secret && secret.length >= 6) s = s.split(secret).join('•••');
  return s
    .replace(/\b(gsk_|sk-or-[a-z0-9]*-?|sk-|AIza|AQ\.|tvly-)[A-Za-z0-9_-]{8,}/g, '$1•••')
    .slice(0, 600);
}

export const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(Object.assign(new Error('ABORTED'), { code: 'ABORTED' }));
  const t = setTimeout(done, ms);
  function done() { signal?.removeEventListener('abort', stop); resolve(); }
  function stop() { clearTimeout(t); reject(Object.assign(new Error('ABORTED'), { code: 'ABORTED' })); }
  signal?.addEventListener('abort', stop, { once: true });
});

export const parseJson = (s, fallback = null) => { try { return s == null ? fallback : JSON.parse(s); } catch { return fallback; } };

// A model's name for people: the provider's own, or its id without the maker and the price tag.
export const modelName = (label, id) => (label && label !== id ? label : id.split('/').pop()).replace(/\s*\(free\)$|:free$/i, '');
