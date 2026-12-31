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
