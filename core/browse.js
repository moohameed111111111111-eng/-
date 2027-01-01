// The council's own browsing: given what the owner said, open the websites it
// names (and follow a matching link), or search and enter the best pages, then
// hand the page texts to the models as context. Public URLs only, always.
import { AppError } from './util.js';
import { assertPublicUrl, htmlToReadable, parseDuckResults } from './web.js';

export async function fetchPublicPage(input) {
  let url;
  try { url = assertPublicUrl(input); } catch (e) { throw new AppError(400, e.code || 'WEB_URL_BLOCKED'); }
  const cap = 2000000;
  for (let hop = 0; hop <= 5; hop++) {
    let res;
    try {
      res = await fetch(url, {
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; AI-Council-Browser/1.0)', accept: 'text/html,application/xhtml+xml,text/plain,application/json;q=0.8,*/*;q=0.5' },
        redirect: 'manual',
        signal: AbortSignal.timeout(20000),
      });
    } catch { throw new AppError(502, 'WEB_FETCH_FAILED'); }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new AppError(502, 'WEB_FETCH_FAILED');
      try { url = assertPublicUrl(new URL(loc, url).href); } catch (e) { throw new AppError(400, e.code || 'WEB_URL_BLOCKED'); }
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new AppError(502, 'WEB_FETCH_FAILED');
    const contentType = res.headers.get('content-type') || '';
    let bytes;
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const chunks = []; let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        chunks.push(value.subarray(0, Math.max(0, cap - (total - value.length))));
        if (total >= cap) { await reader.cancel().catch(() => {}); break; }
      }
      bytes = new Uint8Array(total > cap ? cap : total);
      let at = 0;
      for (const c of chunks) { bytes.set(c.subarray(0, cap - at), at); at += c.length; if (at >= cap) break; }
    } else {
      bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > cap) bytes = bytes.subarray(0, cap);
    }
    let text;
    const charset = contentType.match(/charset=([^;\s]+)/i)?.[1];
    try { text = new TextDecoder(charset || 'utf-8').decode(bytes); }
    catch { text = new TextDecoder('utf-8').decode(bytes); }
    return { url: url.href, status: res.status, contentType, text };
  }
  throw new AppError(502, 'WEB_FETCH_FAILED');
}

// One page as { title, text, links, url }.
export async function readPage(url) {
  const page = await fetchPublicPage(url);
  if (/^text\/(plain|markdown)|application\/(json|xml|text)/i.test(page.contentType) && !/html/i.test(page.contentType)) {
    return { url: page.url, title: '', text: page.text.slice(0, 120000), links: [] };
  }
  const readable = htmlToReadable(page.text, page.url);
  return { ...readable, url: page.url };
}

export async function duckSearch(query) {
  for (const base of ['https://lite.duckduckgo.com/lite/?q=', 'https://html.duckduckgo.com/html/?q=']) {
    try {
      const page = await fetchPublicPage(base + encodeURIComponent(query));
      const results = parseDuckResults(page.text);
      if (results.length) return results;
    } catch { /* try the next source */ }
  }
  return [];
}

// ---------- finding the targets in what the owner said ----------
const TLDS = 'com|net|org|io|ai|dev|app|info|biz|me|tv|co|edu|gov|sa|ae|eg|qa|kw|jo|lb|ma|tn|dz|ps|iq|ly|ye|om|bh|au|ca|us|uk|de|fr|it|es|ru|cn|jp|kr|int|museum|travel|photos|expert|today|news|world|site|online|global|digital|top|pro|live|space|earth|life|fun|one|day|zone';
const trimUrl = (u) => u.replace(/[)\]}>.,;:!?؟'"]+$/g, '');

export function urlsIn(text, max = 6) {
  const out = []; const seen = new Set();
  const add = (raw) => {
    const cleaned = trimUrl(String(raw || '').trim());
    if (!cleaned) return;
    const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    try {
      const u = assertPublicUrl(withScheme);
      if (!seen.has(u.href)) { seen.add(u.href); out.push(u.href); }
    } catch { /* a local or invalid address is not a target */ }
  };
  for (const m of String(text || '').matchAll(/https?:\/\/[^\s<>"']+/gi)) add(m[0]);
  for (const m of String(text || '').matchAll(new RegExp(`\\b(?:www\\.)?[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})\\b(?:/[^\\s<>"']*)?`, 'gi'))) add(m[0]);
  return out.slice(0, max);
}

const BROWSE_VERB = /(افتح|افتحي|ادخل|اُدخل|تصفح|زُر|زر|ابحث|فتش|فتّش|انتقل إلى|حوّلني|browse|open|visit|search|look up|go to|check out)/i;
export const wantsBrowse = (text) => urlsIn(text).length > 0 || BROWSE_VERB.test(String(text || ''));

const STOP_PHRASES = [
  'من فضلك', 'أريد أن', 'اريد ان', 'أريد', 'اريد', 'أن', 'ان', 'افتح لي', 'افتح', 'ادخل إلى', 'ادخل على', 'ادخل', 'تصفح', 'زر', 'ابحث عن', 'ابحث في', 'ابحث', 'بحث عن', 'فتش عن', 'موقع', 'الموقع', 'صفحة', 'الصفحة', 'على الإنترنت', 'في الإنترنت', 'على الويب', 'في الويب', 'إلى', 'على', 'في', 'ثم', 'وقول', 'وقل', 'قل لي', 'أعرض', 'اعرض', 'show me', 'tell me', 'open', 'visit', 'browse', 'search for', 'search', 'look up', 'go to', 'check out', 'please', 'the web', 'website', 'site', 'page', 'find',
];
export function browseQuery(text) {
  let s = String(text || '').replace(/https?:\/\/\S+/g, ' ');
  for (const u of urlsIn(text)) s = s.split(u).join(' ');
  s = s.replace(new RegExp(`\\b(?:www\\.)?[a-z0-9-]+(?:\\.[a-z0-9-]+)*\\.(?:${TLDS})\\b(?:/\\S*)?`, 'gi'), ' ');
  for (const p of STOP_PHRASES) s = s.replaceAll(p, ' ');
  s = s.replace(/[\s،;:!?؟.]+/g, ' ').trim();
  return s.length >= 3 ? s : String(text || '').replace(/https?:\/\/\S+/g, ' ').trim();
}

const tokensOf = (s) => new Set(String(s || '').toLowerCase().match(/[\u0600-\u06FFa-z0-9]{3,}/g) || []);

// Open the named sites (plus a matching link inside them), or search and enter
// the best pages. deps.search(query) -> [{url,title,snippet}] is tried first;
// deps.read(url) -> {title,text,links,url} defaults to readPage.
export async function browseFor(deps = {}, text, { search = true, maxPages = 4, onStep = null } = {}) {
  const read = deps.read || readPage;
  // Live progress for the Work UI: {stage:'search'|'open'|'follow'|'fail', query?, url?, title?}
  const step = (x) => { try { onStep?.(x); } catch { /* progress is best-effort */ } };
  const pages = []; const failures = []; const seen = new Set();
  const push = (p, fallbackUrl) => {
    const url = p.url || fallbackUrl;
    if (!url || seen.has(url)) return;
    seen.add(url);
    pages.push({ title: p.title || url, url, text: String(p.text || '').slice(0, 16000), links: p.links || [] });
  };
  for (const url of urlsIn(text).slice(0, 3)) {
    step({ stage: 'open', url });
    try { const pg = await read(url); push(pg, url); step({ stage: 'open', url, title: pg.title || url }); } catch { failures.push(url); step({ stage: 'fail', url }); }
  }
  const searchIntent = /(ابحث|فتش|بحث عن|search|look up|find)/i.test(String(text || ''));
  if (search && (searchIntent || (!pages.length && wantsBrowse(text)))) {
    const q = browseQuery(text);
    if (q) {
      step({ stage: 'search', query: q });
      let results = [];
      try { results = (await deps.search?.(q)) || []; } catch { results = []; }
      if (!results.length) { try { results = await duckSearch(q); } catch { results = []; } }
      for (const r of results.slice(0, 3)) {
        if (pages.length >= maxPages) break;
        step({ stage: 'open', url: r.url, title: r.title || r.url });
        try { push(await read(r.url), r.url); }
        catch { push({ title: r.title || r.url, url: r.url, text: r.snippet || '', links: [] }, r.url); }
      }
    }
  }
  // Follow a link inside an opened page when the owner is clearly after one.
  if (pages.length && pages.length < maxPages) {
    const wantFollow = /(افتح (المقال|الخبر|الرابط)|اقرأ (المقال|الخبر)|تفاصيل أكثر|المزيد عن|open the (article|link|story)|read the (article|story))/i.test(String(text || ''));
    const mine = tokensOf(String(text || '').replace(/https?:\/\/\S+/g, ' '));
    const candidates = [];
    for (const page of pages.slice(0, 2)) {
      for (const l of page.links || []) {
        if (seen.has(l.url)) continue;
        const hay = tokensOf(`${l.text || ''} ${l.url}`);
        let score = 0;
        for (const tok of mine) if (hay.has(tok)) score++;
        candidates.push({ ...l, score, articleish: /(article|news|story|post|blog|مقال|خبر)/i.test(l.url) });
      }
    }
    candidates.sort((a, b) => b.score - a.score || (b.articleish ? 1 : 0) - (a.articleish ? 1 : 0));
    let picks = candidates.filter((c) => c.score > 0).slice(0, 2);
    if (wantFollow && !picks.length) picks = candidates.filter((c) => c.articleish).slice(0, 1);
    for (const pick of picks) {
      if (pages.length >= maxPages) break;
      step({ stage: 'follow', url: pick.url, title: pick.text || pick.url });
      try { push(await read(pick.url), pick.url); } catch { failures.push(pick.url); step({ stage: 'fail', url: pick.url }); }
    }
  }
  return { pages, failures };
}

// The browsed pages as prompt context, in the reply's language.
export function browseContext(browsed, lang = 'ar') {
  if (!browsed || (!browsed.pages?.length && !browsed.failures?.length)) return '';
  const ar = lang === 'ar';
  const parts = [ar ? 'صفحات فتحها متصفح المجلس الآن لهذا الطلب. ابنِ جوابك عليها وحدها في ما نقله، واذكر اسم الموقع أو رابطه:' : 'Pages the council browser just opened for this request. Base what you report on these alone and name the site or link for it:'];
  for (const p of browsed.pages) {
    parts.push(`--- ${p.title}\n${ar ? 'الرابط' : 'Link'}: ${p.url}\n${p.text}`);
    if (p.links?.length) parts.push(`${ar ? 'روابط وُجدت داخل هذه الصفحة' : 'Links found inside this page'}:\n${p.links.slice(0, 25).map((l) => `- ${l.text || l.url} -> ${l.url}`).join('\n')}`);
  }
  if (browsed.failures?.length) parts.push(ar ? `تعذّر فتح: ${browsed.failures.join(', ')}` : `Could not open: ${browsed.failures.join(', ')}`);
  return parts.join('\n\n').slice(0, 60000);
}

// Like fetchPublicPage, but returns the raw bytes and any HTTP status instead
// of throwing: the browsing proxy needs both, to relay a page or to explain
// why a site refused (bot walls get a readable page, not a blank frame).
export async function fetchPublicRaw(input, { maxBytes = 4000000 } = {}) {
  let url;
  try { url = assertPublicUrl(input); } catch (e) { throw new AppError(400, e.code || 'WEB_URL_BLOCKED'); }
  for (let hop = 0; hop <= 5; hop++) {
    let res;
    try {
      res = await fetch(url, {
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; AI-Council-Browser/1.0)', accept: 'text/html,application/xhtml+xml,text/css,*/*;q=0.8' },
        redirect: 'manual',
        signal: AbortSignal.timeout(20000),
      });
    } catch { throw new AppError(502, 'WEB_FETCH_FAILED'); }
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) throw new AppError(502, 'WEB_FETCH_FAILED');
      try { url = assertPublicUrl(new URL(loc, url).href); } catch (e) { throw new AppError(400, e.code || 'WEB_URL_BLOCKED'); }
      continue;
    }
    const contentType = res.headers.get('content-type') || '';
    let bytes;
    if (res.body && res.body.getReader) {
      const reader = res.body.getReader();
      const chunks = []; let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const room = maxBytes - total;
        if (room <= 0) { await reader.cancel().catch(() => {}); break; }
        if (value.length > room) { chunks.push(value.subarray(0, room)); total += room; await reader.cancel().catch(() => {}); break; }
        chunks.push(value); total += value.length;
      }
      bytes = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) { bytes.set(c, at); at += c.length; }
    } else {
      bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > maxBytes) bytes = bytes.subarray(0, maxBytes);
    }
    return { url: url.href, status: res.status, contentType, bytes };
  }
  throw new AppError(502, 'WEB_FETCH_FAILED');
}
