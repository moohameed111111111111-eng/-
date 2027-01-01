// Reading public web pages for the built-in browser: URL checks (no local or
// private hosts), HTML -> readable text + links, and search-result parsing.
// Everything here is pure string work so it runs on the server and in tests.

const fail = (code) => Object.assign(new Error(code), { code });

function ipv4Blocked(host) {
  const parts = host.split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) return false;
  const [a, b] = parts.map(Number);
  if (parts.some((p) => Number(p) > 255)) return true;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

export function assertPublicUrl(input) {
  let u;
  try { u = new URL(String(input || '')); } catch { throw fail('WEB_URL_INVALID'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw fail('WEB_URL_BLOCKED');
  if (u.username || u.password) throw fail('WEB_URL_BLOCKED');
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')
    || host.endsWith('.home') || host.endsWith('.corp') || host.endsWith('.lan') || host.endsWith('.intranet')) throw fail('WEB_URL_BLOCKED');
  if (ipv4Blocked(host)) throw fail('WEB_URL_BLOCKED');
  if (host.includes(':') && (host === '::1' || host.startsWith('fe8') || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')
    || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('::'))) throw fail('WEB_URL_BLOCKED');
  return u;
}

// What the user typed: a URL (as-is, or a bare domain) or a search query.
export function normalizeTarget(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    try { return { kind: 'url', value: new URL(s).href }; } catch { return { kind: 'search', value: s }; }
  }
  if (!/\s/.test(s) && /^[^\s]+\.[^\s]{2,}$/.test(s) && !s.startsWith('.')) {
    try { return { kind: 'url', value: new URL(`https://${s}`).href }; } catch { /* fall through to search */ }
  }
  return { kind: 'search', value: s };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…', laquo: '«', raquo: '»', copy: '©', deg: '°', middot: '·' };
export const decodeEntities = (s) => String(s || '')
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => { try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ''; } })
  .replace(/&#(\d+);/g, (_, d) => { try { return String.fromCodePoint(+d); } catch { return ''; } })
  .replace(/&([a-zA-Z]+);/g, (m, name) => ENTITIES[name] || m);

const stripTags = (s) => decodeEntities(String(s).replace(/<!--[\s\S]*?-->/g, ' ')).replace(/<[^>]*>/g, ' ');
const collapse = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function extractLinks(html, base) {
  const out = []; const seen = new Set();
  for (const m of String(html).matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!href || /^(javascript:|data:|mailto:|tel:|#)/i.test(href)) continue;
    let url;
    try { url = new URL(href, base); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol)) continue;
    const key = url.href;
    if (seen.has(key)) continue;
    seen.add(key);
    const text = collapse(stripTags(m[4]).replace(/�/g, ''));
    out.push({ text: text.slice(0, 120) || url.hostname, url: key });
    if (out.length >= 80) break;
  }
  return out;
}

// HTML page -> title, readable text (scripts/styles removed, blocks as lines) and its links.
export function htmlToReadable(html, baseUrl) {
  const source = String(html || '');
  const title = collapse(stripTags(source.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '')).slice(0, 300);
  const links = extractLinks(source, baseUrl);
  let body = source
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<template[\s\S]*?<\/template>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ');
  body = body.replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|li|tr|h[1-6]|blockquote|pre|figure|figcaption|main|td|th)>/gi, '\n')
    .replace(/<(li|tr|h[1-6]|blockquote|pre)[\s>]/gi, '\n<$1 ');
  const lines = stripTags(body).split('\n').map((l) => collapse(l.replace(/�/g, ''))).filter(Boolean);
  const text = lines.join('\n\n').slice(0, 120000);
  return { title, text, links };
}

const attrOf = (attrs, name) => attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(1).find((v) => v !== undefined) || '';

// DuckDuckGo lite/html result pages -> [{ url, title, snippet }].
export function parseDuckResults(html) {
  const source = String(html || '');
  const out = []; const seen = new Set();
  for (const m of source.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = m[1];
    const cls = attrOf(attrs, 'class');
    if (!/(^|\s)(result-link|result__a)(\s|$)/.test(cls)) continue;
    let href = decodeEntities(attrOf(attrs, 'href')).trim();
    if (!href) continue;
    try {
      const u = new URL(href, 'https://duckduckgo.com');
      const uddg = u.searchParams.get('uddg');
      if (uddg) href = uddg;
      else href = u.href;
    } catch { continue; }
    if (!/^https?:\/\//i.test(href) || seen.has(href)) continue;
    seen.add(href);
    const title = collapse(stripTags(m[2])).slice(0, 200);
    const after = source.slice(m.index + m[0].length, m.index + m[0].length + 1400);
    const snip = after.match(/class\s*=\s*["'][^"']*(?:result-snippet|result__snippet)[^"']*["'][^>]*>([\s\S]*?)</i)?.[1] || '';
    out.push({ url: href, title: title || href, snippet: collapse(stripTags(snip)).slice(0, 400) });
    if (out.length >= 10) break;
  }
  return out;
}

// ---- browsing proxy: pages served through the app so they can be shown and
// navigated inside the built-in browser. HTML is rewritten to point back at
// the proxy; anything the proxy cannot safely relay becomes a clear page.

export const PROXY_PATH = '/api/web/proxy';

// Served on every proxied document: the page runs in a sandboxed document
// (opaque origin), so its scripts can never read the app's own storage,
// cookies or keys. Popups that escape the sandbox open the real site.
export const PROXY_CSP = "sandbox allow-scripts allow-modals allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-presentation; "
  + "default-src 'self' https: data: blob:; script-src 'self' https: 'unsafe-inline' 'unsafe-eval'; style-src 'self' https: 'unsafe-inline'; "
  + "img-src 'self' https: data: blob:; media-src 'self' https: blob: data:; font-src 'self' https: data:; connect-src 'self' https: wss:; "
  + "frame-src 'self' https:; form-action 'self' https:; base-uri https:; object-src 'none'";

export const proxyHeaders = (extra = {}) => ({
  'content-security-policy': PROXY_CSP,
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'cache-control': 'private, no-store',
  ...extra,
});

// Headers for relayed subresources (CSS, scripts, images, PDFs): not documents,
// so no sandbox — just never let a browser sniff them into something else.
export const proxyAssetHeaders = (extra = {}) => ({
  'x-content-type-options': 'nosniff',
  'cache-control': 'private, max-age=3600',
  'referrer-policy': 'no-referrer',
  ...extra,
});

export const proxyUrlFor = (absUrl) => `${PROXY_PATH}?url=${encodeURIComponent(absUrl)}`;

const SKIP_SCHEME = /^(?:#|javascript:|data:|blob:|mailto:|tel:|sms:|about:|chrome(?:-extension)?:)/i;

function proxied(value, pageUrl) {
  const v = String(value || '').trim();
  if (!v || SKIP_SCHEME.test(v)) return null;
  let u;
  try { u = new URL(v, pageUrl); } catch { return null; }
  if (!['http:', 'https:'].includes(u.protocol)) return null;
  return proxyUrlFor(u.href);
}

// url(...) and @import references inside CSS text, resolved against the CSS file's own URL.
export function rewriteCssForProxy(css, cssUrl) {
  let out = String(css || '').replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi, (m, dq, sq, bare) => {
    const p = proxied(dq ?? sq ?? bare, cssUrl);
    return p ? `url("${p}")` : m;
  });
  out = out.replace(/@import\s+(?:"([^"]*)"|'([^']*)')/gi, (m, dq, sq) => {
    const p = proxied(dq ?? sq, cssUrl);
    return p ? `@import "${p}"` : m;
  });
  return out;
}

const ATTR_RE = /\b(href|src|action|poster|cite|data-src|background)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`=<>]+))/gi;

function rewriteSrcset(value, pageUrl) {
  return String(value).split(',').map((part) => {
    const seg = part.trim();
    if (!seg) return part;
    const sp = seg.search(/\s/);
    const url = sp < 0 ? seg : seg.slice(0, sp);
    const rest = sp < 0 ? '' : seg.slice(sp);
    const p = proxied(url, pageUrl);
    return p ? ` ${p}${rest}` : part;
  }).join(',');
}

// A fetched page rewritten so links, pictures, styles and forms keep working
// through the proxy. Anything missed resolves against the injected <base> —
// the real page address — so it still loads from the site itself.
export function rewriteHtmlForProxy(html, pageUrl) {
  let out = String(html || '');
  out = out.replace(ATTR_RE, (m, name, dq, sq, bare) => {
    const p = proxied(dq ?? sq ?? bare, pageUrl);
    return p ? `${name}="${p}"` : m;
  });
  out = out.replace(/\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (m, dq, sq) => {
    const v = dq ?? sq ?? '';
    const r = rewriteSrcset(v, pageUrl);
    return r !== v ? `srcset="${r}"` : m;
  });
  out = out.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (m, css) => {
    const tag = m.slice(0, m.indexOf('>') + 1);
    return `${tag}${rewriteCssForProxy(css, pageUrl)}</style>`;
  });
  out = out.replace(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (m, dq, sq) => {
    const v = dq ?? sq ?? '';
    const r = rewriteCssForProxy(v, pageUrl);
    return r !== v ? `style="${r.replace(/"/g, '&quot;')}"` : m;
  });
  out = out.replace(/(<meta\b[^>]*http-equiv\s*=\s*(?:"refresh"|'refresh'|refresh)[^>]*content\s*=\s*")([^"]*)"/gi, (m, pre, content) => {
    const mm = content.match(/^([^;]*;\s*url=)(.+)$/i);
    if (!mm) return m;
    const p = proxied(mm[2].trim().replace(/^["']|["']$/g, ''), pageUrl);
    return p ? `${pre}${mm[1]}${p}"` : m;
  });
  // Point any reference the rewrite missed at the real page address.
  // Done last so the attribute rewriting above does not rewrite this tag too.
  out = out.replace(/<base\b[^>]*>/gi, '');
  const baseTag = `<base href="${String(pageUrl).replace(/"/g, '&quot;')}">`;
  out = /<head\b[^>]*>/i.test(out) ? out.replace(/<head\b[^>]*>/i, (m) => `${m}${baseTag}`) : baseTag + out;
  return out;
}

const BOT_MARKERS = /(cf-challenge|challenge-platform|just a moment|attention required|are you (?:a )?robot|verify (?:that )?you are (?:a )?human|complete the captcha|security check to access|checking your browser|enable javascript and cookies)/i;
const LOGIN_MARKERS = /(type\s*=["']password["']|name\s*=\s*["']password["']|autocomplete\s*=\s*["']current-password["']|sign in to continue|log in to continue|تسجيل الدخول للمتابعة|سجّل الدخول)/i;

// Why a fetched page must not be shown as-is: 'bot' when the site blocks
// automated visitors, 'blocked' for plain refusals and login walls, else null.
export function botBlockReason(status, text) {
  const s = status || 0;
  if (BOT_MARKERS.test(String(text || '').slice(0, 200000))) return 'bot';
  if (LOGIN_MARKERS.test(String(text || '').slice(0, 200000))) return 'login';
  if (s === 401 || s === 403 || s === 429) return 'blocked';
  return null;
}

const escHtml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// A readable in-page explanation instead of a blank frame, bilingual like the app.
export function proxyErrorHtml(url, reason = 'fetch') {
  let host = '';
  try { host = new URL(url).hostname; } catch { host = String(url || ''); }
  const REASONS = {
    bot: ['هذا الموقع يمنع الزيارات الآلية (الروبوتات) فلا يمكن عرضه هنا.', 'This site blocks automated visitors (bots), so it cannot be shown here.'],
    blocked: ['رفض الموقع هذا الطلب — كثير من المواقع ترفض الزيارات الآلية أو تطلب تسجيل الدخول.', 'The site refused this request — many sites refuse automated visits or require sign-in.'],
    login: ['هذه الصفحة تطلب تسجيل الدخول. المتصفح المدمج لا يرسل بيانات دخولك ولا يحفظ الجلسات لأسباب أمنية — سجّل دخولك في متصفحك الخارجي، أو جرّب وضع «نص الصفحة» فقد يقرأ المحتوى العام.', 'This page requires sign-in. The built-in browser never sends your credentials or keeps sessions, for security — sign in in your own browser, or try Page text mode, which may still read the public content.'],
    invalid: ['هذا الرابط غير مسموح أو غير صحيح.', 'This address is not allowed or is invalid.'],
    type: ['هذا النوع من الملفات لا يُعرض داخل المتصفح.', 'This kind of file cannot be displayed in the browser.'],
    fetch: ['تعذّر تحميل الصفحة. قد يكون الموقع متوقفاً أو الشبكة ضعيفة.', 'The page could not be loaded. The site may be down or the network weak.'],
  };
  const [ar, en] = REASONS[reason] || REASONS.fetch;
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>AI Council Browser</title>`
    + `<style>body{margin:0;font:400 16px/1.8 Tahoma,system-ui,sans-serif;color:#f4f4f8;background:#0a0a11;padding:24px}main{max-width:640px;margin:8vh auto}h1{font-size:20px}p{margin:8px 0}a{color:#b79cff}.en{direction:ltr;text-align:left;opacity:.75;font-size:14px}</style></head><body><main>`
    + `<h1>تعذّر عرض ${escHtml(host)}</h1><p>${ar}</p>`
    + `<p>جرّب وضع «نص الصفحة» في المتصفح لقراءة محتواه، أو <a href="${escHtml(url)}" target="_blank" rel="noopener">افتحه في متصفحك الخارجي</a>.</p>`
    + `<p class="en">${en} Try the browser's Page text mode, or <a href="${escHtml(url)}" target="_blank" rel="noopener">open it in your own browser</a>.</p>`
    + `</main></body></html>`;
}
