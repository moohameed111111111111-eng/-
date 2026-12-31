// Reading any uploaded file so the council can actually read it: pictures are
// described by the vision model, audio is transcribed, documents (PDF, Office,
// ODF, EPUB, RTF, HTML) have their text extracted, and plain text passes through.
// Anything else keeps a name/type/size card with no readable content.
import { post } from './api.js';

const IMAGE_TYPE_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon' };
const AUDIO_EXT = new Set(['mp3', 'wav', 'wave', 'm4a', 'ogg', 'oga', 'flac', 'aac', 'opus', 'webm']);
const ZIP_EXT = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'zip']);
const TEXT_CAP = 2000000;

// Some phones/browsers report no (or a wrong) MIME type for gallery photos: trust the extension too.
export const imageTypeOf = (file) => {
  if (file.type?.startsWith('image/')) return file.type;
  const ext = String(file.name || '').split('.').pop()?.toLowerCase();
  return IMAGE_TYPE_BY_EXT[ext] || '';
};
export const isImageFile = (f) => String(f?.type || '').startsWith('image/') || String(f?.content || '').startsWith('data:image/');

const bytesToBase64 = (bytes) => {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
};
const readAsDataUrl = async (file, mime = '') => `data:${mime || file.type || 'application/octet-stream'};base64,${bytesToBase64(new Uint8Array(await file.arrayBuffer()))}`;

// Binary bytes read as text (control characters / replacement glyphs) must never become message text.
const isBinaryText = (v) => {
  const s = String(v ?? '').slice(0, 4000);
  if (!s) return false;
  let bad = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if ((c < 32 && c !== 9 && c !== 10 && c !== 13) || (c >= 127 && c < 160) || c === 0xfffd) bad += 1;
  }
  return bad > 4 && bad / s.length > 0.01;
};

async function inflate(bytes, raw) {
  for (const mode of raw ? ['deflate-raw', 'deflate'] : ['deflate', 'deflate-raw']) {
    try {
      const out = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream(mode))).arrayBuffer();
      return new Uint8Array(out);
    } catch { /* try the next mode, then fall back to the raw bytes */ }
  }
  return bytes;
}

const decodeEntities = (s) => String(s)
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const tidy = (s) => decodeEntities(s).replace(/[ \t]+/g, ' ').replace(/\n +/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// ---- PDF: inflate each content stream and read its text-showing operators ----
function pdfTextFromContent(s) {
  const out = [];
  let pending = [];
  let i = 0;
  const readLiteral = (start) => {
    let depth = 1;
    let j = start + 1;
    let txt = '';
    while (j < s.length && depth > 0) {
      const ch = s[j];
      if (ch === '\\') {
        const n = s[j + 1];
        if (n === 'n') { txt += '\n'; j += 2; }
        else if (n === 'r') { txt += '\r'; j += 2; }
        else if (n === 't') { txt += '\t'; j += 2; }
        else if (n === '(' || n === ')' || n === '\\') { txt += n; j += 2; }
        else if (n >= '0' && n <= '7') {
          let k = j + 1;
          let oct = '';
          while (k < s.length && oct.length < 3 && s[k] >= '0' && s[k] <= '7') { oct += s[k]; k++; }
          txt += String.fromCharCode(parseInt(oct, 8));
          j = k;
        } else { txt += n ?? ''; j += 2; }
      } else if (ch === '(') { depth++; txt += ch; j++; }
      else if (ch === ')') { depth--; if (depth > 0) txt += ch; j++; }
      else { txt += ch; j++; }
    }
    return [txt, j];
  };
  const readHex = (start) => {
    let j = start + 1;
    let hex = '';
    while (j < s.length && s[j] !== '>') { if (/[0-9a-fA-F]/.test(s[j])) hex += s[j]; j++; }
    let txt = '';
    for (let k = 0; k + 1 < hex.length; k += 2) txt += String.fromCharCode(parseInt(hex.slice(k, k + 2), 16));
    return [txt, j + 1];
  };
  while (i < s.length) {
    const ch = s[i];
    if (ch === '(') { const [t, j] = readLiteral(i); pending.push(t); i = j; continue; }
    if (ch === '<' && s[i + 1] !== '<') { const [t, j] = readHex(i); if (t) pending.push(t); i = j; continue; }
    if (ch === '[') {
      let j = i + 1;
      const parts = [];
      while (j < s.length && s[j] !== ']') {
        if (s[j] === '(') { const [t, nj] = readLiteral(j); parts.push(t); j = nj; }
        else if (s[j] === '<' && s[j + 1] !== '<') { const [t, nj] = readHex(j); if (t) parts.push(t); j = nj; }
        else if (s[j] === '-' || (s[j] >= '0' && s[j] <= '9')) {
          let num = '';
          while (j < s.length && /[-0-9.]/.test(s[j])) { num += s[j]; j++; }
          if (parseFloat(num) < -200) parts.push(' ');
        } else j++;
      }
      pending.push(parts.join(''));
      i = j + 1;
      continue;
    }
    if (/[A-Za-z'"]/.test(ch)) {
      let word = '';
      let j = i;
      while (j < s.length && /[A-Za-z'"]/.test(s[j])) { word += s[j]; j++; }
      if (word === 'Tj' || word === "'" || word === '"' || word === 'TJ') { out.push(pending.join('')); pending = []; }
      else if (word === 'Td' || word === 'TD' || word === 'T*' || word === 'ET') out.push('\n');
      i = j;
      continue;
    }
    i++;
  }
  return out.join('');
}

async function extractPdfText(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  const marker = new TextEncoder().encode('stream');
  const endMarker = new TextEncoder().encode('endstream');
  const find = (needle, from) => {
    outer: for (let i = from; i + needle.length <= buf.length; i++) {
      for (let k = 0; k < needle.length; k++) if (buf[i + k] !== needle[k]) continue outer;
      return i;
    }
    return -1;
  };
  const chunks = [];
  let pos = 0;
  for (;;) {
    const sIdx = find(marker, pos);
    if (sIdx < 0) break;
    let start = sIdx + marker.length;
    if (buf[start] === 13) start++;
    if (buf[start] === 10) start++;
    const eIdx = find(endMarker, start);
    if (eIdx < 0) break;
    let end = eIdx;
    while (end > start && (buf[end - 1] === 10 || buf[end - 1] === 13)) end--;
    const data = await inflate(buf.slice(start, end), false);
    const src = new TextDecoder('windows-1252').decode(data);
    if (/Tj|TJ/.test(src)) {
      const txt = pdfTextFromContent(src);
      if (txt.trim()) chunks.push(txt);
    }
    pos = eIdx + endMarker.length;
  }
  return tidy(chunks.join('\n')).slice(0, TEXT_CAP);
}

// ---- ZIP containers (docx/xlsx/pptx/odt/ods/epub): read the XML parts as text ----
function zipEntries(buf) {
  const entries = new Map();
  const u16 = (o) => buf[o] | (buf[o + 1] << 8);
  const u32 = (o) => (buf[o] | buf[o + 1] << 8 | buf[o + 2] << 16 | buf[o + 3] << 24) >>> 0;
  let off = 0;
  while (off + 30 <= buf.length && buf[off] === 0x50 && buf[off + 1] === 0x4b && buf[off + 2] === 3 && buf[off + 3] === 4) {
    const method = u16(off + 8);
    const comp = u32(off + 18);
    const nLen = u16(off + 26);
    const eLen = u16(off + 28);
    const name = new TextDecoder().decode(buf.subarray(off + 30, off + 30 + nLen));
    const start = off + 30 + nLen + eLen;
    if (name) entries.set(name.toLowerCase(), { method, data: buf.subarray(start, start + comp) });
    if (!comp) break;
    off = start + comp;
  }
  return entries;
}

async function entryText(entries, name) {
  const e = entries.get(name);
  if (!e) return '';
  try {
    const bytes = e.method === 8 ? await inflate(e.data, true) : e.data;
    return new TextDecoder().decode(bytes);
  } catch { return ''; }
}

const stripXml = (xml) => tidy(String(xml)
  .replace(/<\/?(?:w:t|a:t)[^>]*>/gi, '')
  .replace(/<\/?(?:w:p|a:p|text:p|text:h|p|div|h[1-6]|li|tr|row|si|slide)[^>]*>/gi, '\n')
  .replace(/<[^>]+>/g, ' '));

async function xlsxText(entries) {
  const sharedXml = await entryText(entries, 'xl/sharedstrings.xml');
  const shared = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, '')));
  const names = [...entries.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort();
  const lines = [];
  for (const name of names) {
    const xml = await entryText(entries, name);
    lines.push(`-- ${name.split('/').pop()} --`);
    for (const row of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cell of row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cell[1];
        const inner = cell[2];
        if (/t="s"/.test(attrs)) {
          const v = inner.match(/<v>(\d+)<\/v>/)?.[1];
          cells.push(v !== undefined ? (shared[+v] ?? '') : '');
        } else if (/t="inlineStr"/.test(attrs)) {
          cells.push(decodeEntities(inner.replace(/<[^>]+>/g, '')));
        } else {
          cells.push(decodeEntities(inner.match(/<v>([^<]*)<\/v>/)?.[1] ?? inner.replace(/<[^>]+>/g, '')));
        }
      }
      if (cells.some((c) => String(c).trim())) lines.push(cells.join(' | '));
    }
  }
  return lines.join('\n').trim();
}

async function extractZipText(file, ext) {
  const entries = zipEntries(new Uint8Array(await file.arrayBuffer()));
  const names = [...entries.keys()];
  const pick = (re) => names.filter((n) => re.test(n)).sort();
  if (ext === 'xlsx' || names.some((n) => n.startsWith('xl/worksheets/'))) return (await xlsxText(entries)).slice(0, TEXT_CAP);
  let parts = [];
  if (ext === 'docx' || names.includes('word/document.xml')) parts = ['word/document.xml', ...pick(/^word\/(header|footer|comments|footnotes|endnotes)\d*\.xml$/)];
  else if (ext === 'pptx' || names.some((n) => n.startsWith('ppt/slides/slide'))) parts = pick(/^ppt\/slides\/slide\d+\.xml$/);
  else if (ext === 'odt' || ext === 'ods' || ext === 'odp' || names.includes('content.xml')) parts = ['content.xml'];
  else if (ext === 'epub') parts = pick(/\.(xhtml|html?)$/);
  else parts = pick(/\.(xml|txt|md|csv|json)$/);
  const texts = [];
  for (const n of parts) {
    const x = await entryText(entries, n);
    if (x) texts.push(stripXml(x));
  }
  return texts.filter(Boolean).join('\n').slice(0, TEXT_CAP);
}

const rtfToText = (s) => tidy(String(s)
  .replace(/\\par[d]?/g, '\n')
  .replace(/\\tab/g, '\t')
  .replace(/\\'([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/\\[a-z]+-?\d*\s?/g, '')
  .replace(/[{}]/g, ''));

const htmlToText = (html) => {
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(String(html), 'text/html');
      doc.querySelectorAll('script, style, noscript').forEach((el) => el.remove());
      return tidy(doc.body?.innerText || doc.body?.textContent || '');
    } catch { /* fall through to the regex version */ }
  }
  return tidy(String(html).replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n').replace(/<[^>]+>/g, ' '));
};

// Read one picked file into an attachment: { content, type, text? }.
// `content` is the picture data URL for images and readable text otherwise;
// `text` (images only) is the vision model's description for the council to read.
export async function readAnyFile(file) {
  const ext = String(file.name || '').split('.').pop()?.toLowerCase() || '';
  const imageType = imageTypeOf(file);
  if (imageType) {
    const content = await readAsDataUrl(file, file.type?.startsWith('image/') ? file.type : imageType);
    let text = '';
    try {
      const base64 = content.split(',')[1] || '';
      const r = await post('/vision/analyze', {
        provider: 'cloudflare',
        model: '@cf/moondream/moondream3.1-9B-A2B',
        image: base64,
        prompt: 'Describe everything in this image in detail, including all readable text (quote it exactly). Answer in the language of the text in the image; if there is no text, answer in Arabic.',
      }, { timeoutMs: 90000 });
      text = String(r?.description || '').trim().slice(0, TEXT_CAP);
    } catch { /* the council still gets the picture card */ }
    return { content, type: file.type?.startsWith('image/') ? file.type : imageType, ...(text ? { text } : {}) };
  }
  if (file.type?.startsWith('audio/') || AUDIO_EXT.has(ext)) {
    let text = '';
    try {
      const audio = await readAsDataUrl(file);
      const r = await post('/audio/transcribe', { provider: 'cloudflare', model: '@cf/deepgram/nova-3', audio }, { timeoutMs: 180000 });
      text = String(r?.text || '').trim().slice(0, TEXT_CAP);
    } catch { /* keep the audio card */ }
    return { content: text ? `[Audio transcript]\n${text}` : '', type: file.type || 'audio' };
  }
  if (file.type === 'application/pdf' || ext === 'pdf') {
    return { content: await extractPdfText(file).catch(() => ''), type: 'application/pdf' };
  }
  if (ZIP_EXT.has(ext) || file.type?.includes('zip') || /word|sheet|presentation|opendocument|officedocument/.test(file.type || '')) {
    const content = await extractZipText(file, ext).catch(() => '');
    if (content) return { content, type: file.type || 'application/octet-stream' };
  }
  let content = await file.text();
  let type = file.type || 'text/plain';
  if (ext === 'rtf' || type === 'text/rtf' || type === 'application/rtf') { content = rtfToText(content); type = 'text/plain'; }
  else if (ext === 'html' || ext === 'htm' || type === 'text/html') content = htmlToText(content);
  if (isBinaryText(content)) { content = ''; type = 'application/octet-stream'; }
  return { content: content.slice(0, TEXT_CAP), type };
}
