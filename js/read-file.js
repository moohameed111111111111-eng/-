// Reading any uploaded file so the council can actually read it — content,
// formatting, colors, fonts and layout where the format carries them:
// pictures are described by the vision model, audio is transcribed, PDF and
// Office/ODF/EPUB documents have their text and styling extracted, APK/JAR
// packages are listed with manifest info and dex strings, tar/gzip archives
// are unpacked, and any other binary yields its visible text strings.
import { post } from './api.js';

const IMAGE_TYPE_BY_EXT = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon' };
const AUDIO_EXT = new Set(['mp3', 'wav', 'wave', 'm4a', 'ogg', 'oga', 'flac', 'aac', 'opus', 'webm']);
const ZIP_EXT = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'zip', 'apk', 'aab', 'jar']);
const TEXT_CAP = 2000000;
const VISION_PROMPT = 'Describe everything visible in this image in complete detail: all objects, people and scenery, the colors used, the layout and where each element is, all readable text (quote it exactly and note its font style if noticeable), and any other details. Answer in the language of any text in the image; if there is no text, answer in Arabic.';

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

async function describeImageBytes(bytes) {
  try {
    const r = await post('/vision/analyze', { provider: 'cloudflare', model: '@cf/moondream/moondream3.1-9B-A2B', image: bytesToBase64(bytes), prompt: VISION_PROMPT }, { timeoutMs: 90000 });
    return String(r?.description || '').trim().slice(0, TEXT_CAP);
  } catch { return ''; }
}

// ---- format sniffing by magic bytes (extensions and MIME types often lie) ----
function sniffKind(b) {
  const has = (arr, off = 0) => arr.every((v, i) => b[off + i] === v);
  const txt = (off, n) => { try { return new TextDecoder().decode(b.subarray(off, off + n)); } catch { return ''; } };
  if (b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5 || b[2] === 7)) return 'zip';
  if (has([0x25, 0x50, 0x44, 0x46])) return 'pdf';
  if (has([0xff, 0xd8, 0xff])) return 'jpeg';
  if (has([0x89, 0x50, 0x4e, 0x47])) return 'png';
  if (txt(0, 4) === 'RIFF' && txt(8, 4) === 'WEBP') return 'webp';
  if (txt(0, 4) === 'RIFF' && txt(8, 4) === 'WAVE') return 'wav';
  if (has([0x1f, 0x8b])) return 'gzip';
  if (has([0x7f, 0x45, 0x4c, 0x46])) return 'elf';
  if (b[0] === 0x4d && b[1] === 0x5a) return 'pe';
  if (b.length >= 4 && [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0)) return 'macho';
  if (txt(0, 15) === 'SQLite format 3') return 'sqlite';
  if (has([0x49, 0x44, 0x33]) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
  if (txt(0, 4) === 'OggS') return 'ogg';
  if (txt(0, 4) === 'fLaC') return 'flac';
  if (txt(0, 4) === 'Rar!') return 'rar';
  if (has([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return '7z';
  return '';
}

// ---- visible strings scavenged from any binary (the `strings` idea) ----
function scavengeStrings(bytes, cap = 600000) {
  const out = [];
  const seen = new Set();
  let total = 0;
  for (const enc of ['utf-8', 'utf-16le']) {
    let s = '';
    try { s = new TextDecoder(enc).decode(bytes); } catch { continue; }
    for (const run of s.match(/[^\x00-\x1f\x7f-\x9f�]{4,}/g) || []) {
      const t = run.trim();
      if (t.length < 4 || seen.has(t)) continue;
      seen.add(t);
      out.push(t);
      total += t.length + 1;
      if (total > cap) return out.join('\n').slice(0, cap);
    }
  }
  return out.join('\n').slice(0, cap);
}

// ---- PDF: read text together with its font, size and fill color state ----
function pdfTextFromContent(s) {
  const out = [];
  let pending = [];
  let operands = [];
  let fontName = '';
  let fontSize = '';
  let color = '';
  let lastNote = '';
  const note = () => {
    const parts = [];
    if (fontName || fontSize) parts.push(`font ${fontName}${fontSize ? ' ' + fontSize : ''}`.trim());
    if (color) parts.push(`color ${color}`);
    return parts.length ? `[${parts.join(', ')}] ` : '';
  };
  const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n * 255))).toString(16).padStart(2, '0').toUpperCase();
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
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '(') { const [t, j] = readLiteral(i); pending.push(t); operands.push({ str: t }); i = j; continue; }
    if (ch === '<' && s[i + 1] !== '<') { const [t, j] = readHex(i); if (t) { pending.push(t); operands.push({ str: t }); } i = j; continue; }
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
      operands.push({ str: parts.join('') });
      i = j + 1;
      continue;
    }
    if (ch === '/') {
      let j = i + 1;
      let name = '';
      while (j < s.length && !/[\s<>()[\]{}/%]/.test(s[j])) { name += s[j]; j++; }
      operands.push({ name });
      i = j;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || ch === '-' || ch === '.') {
      let num = '';
      let j = i;
      while (j < s.length && /[-0-9.]/.test(s[j])) { num += s[j]; j++; }
      operands.push({ num: parseFloat(num) });
      i = j;
      continue;
    }
    if (/[A-Za-z'"]/.test(ch)) {
      let word = '';
      let j = i;
      while (j < s.length && /[A-Za-z'"]/.test(s[j])) { word += s[j]; j++; }
      const nums = operands.filter((o) => o.num !== undefined).map((o) => o.num);
      if (word === 'Tf') {
        const nm = [...operands].reverse().find((o) => o.name !== undefined);
        if (nm) fontName = nm.name;
        if (nums.length) fontSize = String(nums.at(-1));
      } else if (word === 'rg' && nums.length >= 3) {
        color = `#${hex2(nums.at(-3))}${hex2(nums.at(-2))}${hex2(nums.at(-1))}`;
      } else if (word === 'g' && nums.length >= 1) {
        color = `#${hex2(nums.at(-1)).repeat(3)}`;
      } else if (word === 'k' && nums.length >= 4) {
        const [c, m, y, k] = nums.slice(-4);
        color = `#${hex2((1 - c) * (1 - k))}${hex2((1 - m) * (1 - k))}${hex2((1 - y) * (1 - k))}`;
      } else if (word === 'Tj' || word === "'" || word === '"' || word === 'TJ') {
        const txt = pending.join('');
        if (txt.trim()) {
          const n = note();
          out.push(n && n !== lastNote ? n + txt : txt);
          lastNote = n;
        }
        pending = [];
      } else if (word === 'Td' || word === 'TD' || word === 'T*') {
        out.push('\n');
      } else if (word === 'ET') {
        out.push('\n');
        fontName = ''; fontSize = ''; color = ''; lastNote = '';
      }
      operands = [];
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

// ---- ZIP containers: entries, then format-aware text reading ----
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
    if (name) entries.set(name.toLowerCase(), { method, data: buf.subarray(start, start + comp), name });
    if (!comp) break;
    off = start + comp;
  }
  return entries;
}

async function entryBytes(entries, name) {
  const e = entries.get(name);
  if (!e) return new Uint8Array();
  try {
    return e.method === 8 ? await inflate(e.data, true) : e.data;
  } catch { return new Uint8Array(); }
}
const entryText = async (entries, name) => new TextDecoder().decode(await entryBytes(entries, name));

async function describeEmbedded(entries, pattern, max = 2) {
  const names = [...entries.keys()]
    .filter((n) => pattern.test(n))
    .sort((a, b) => entries.get(b).data.length - entries.get(a).data.length)
    .slice(0, max);
  const out = [];
  for (const n of names) {
    const d = await describeImageBytes(await entryBytes(entries, n));
    if (d) out.push(`[Embedded image: ${n}]\n${d}`);
  }
  return out;
}

const stripXml = (xml) => tidy(String(xml)
  .replace(/<\/?(?:w:t|a:t)[^>]*>/gi, '')
  .replace(/<\/?(?:w:p|a:p|text:p|text:h|p|div|h[1-6]|li|tr|row|si|slide)[^>]*>/gi, '\n')
  .replace(/<[^>]+>/g, ' '));

// DOCX: paragraphs with run formatting (bold/italic/underline, color, size, font), headings, tables, pictures.
function docxParagraph(pXml) {
  const style = pXml.match(/<w:pStyle[^>]*w:val="([^"]+)"/)?.[1] || '';
  const parts = [];
  for (const run of pXml.matchAll(/<w:r(?:\s[^>]*)?>([\s\S]*?)<\/w:r>/g)) {
    const r = run[1];
    const t = [...r.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => decodeEntities(m[1])).join('');
    if (!t) continue;
    const notes = [];
    if (/<w:b[\s/>]/.test(r)) notes.push('bold');
    if (/<w:i[\s/>]/.test(r)) notes.push('italic');
    if (/<w:u[\s/>]/.test(r)) notes.push('underline');
    const color = r.match(/<w:color[^>]*w:val="([0-9A-Fa-f]{6})"/)?.[1];
    if (color && !['000000', 'auto'].includes(color.toUpperCase())) notes.push(`color #${color.toUpperCase()}`);
    const sz = r.match(/<w:sz[^>]*w:val="(\d+)"/)?.[1];
    if (sz) notes.push(`size ${(+sz) / 2}pt`);
    const font = r.match(/<w:rFonts[^>]*w:ascii="([^"]+)"/)?.[1];
    if (font) notes.push(`font ${font}`);
    parts.push(notes.length ? `${t} [${notes.join(', ')}]` : t);
  }
  const txt = parts.join('');
  if (!txt.trim()) return '';
  return style === 'Title' ? `# ${txt}` : /^Heading/.test(style) ? `## ${txt}` : txt;
}

async function docxText(entries) {
  const xml = await entryText(entries, 'word/document.xml');
  const out = [];
  for (const block of xml.matchAll(/<w:tbl>[\s\S]*?<\/w:tbl>|<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)) {
    const b = block[0];
    if (b.startsWith('<w:tbl')) {
      const rows = [];
      for (const row of b.matchAll(/<w:tr(?:\s[^>]*)?>[\s\S]*?<\/w:tr>/g)) {
        const cells = [];
        for (const cell of row[0].matchAll(/<w:tc(?:\s[^>]*)?>[\s\S]*?<\/w:tc>/g)) {
          const ps = [...cell[0].matchAll(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g)].map((m) => docxParagraph(m[0])).filter(Boolean);
          cells.push(ps.join(' '));
        }
        if (cells.some((c) => c.trim())) rows.push(cells.join(' | '));
      }
      if (rows.length) out.push('[Table]', ...rows, '');
    } else {
      const line = docxParagraph(b);
      if (line) out.push(line);
    }
  }
  out.push(...await describeEmbedded(entries, /^word\/media\/.*\.(png|jpe?g|webp|gif|bmp)$/i, 3));
  return out.join('\n').trim().slice(0, TEXT_CAP);
}

// PPTX: slides in order, run formatting (size, bold, italic, color, font), embedded pictures.
async function pptxText(entries) {
  const num = (n) => parseInt(n.match(/(\d+)\.xml$/)?.[1] || '0', 10);
  const slides = [...entries.keys()].filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => num(a) - num(b));
  const out = [];
  for (const name of slides) {
    out.push(`--- Slide ${num(name)} ---`);
    const xml = await entryText(entries, name);
    for (const p of xml.matchAll(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g)) {
      const parts = [];
      for (const run of p[1].matchAll(/<a:r>([\s\S]*?)<\/a:r>/g)) {
        const r = run[1];
        const t = decodeEntities(r.match(/<a:t>([\s\S]*?)<\/a:t>/)?.[1] || '');
        if (!t) continue;
        const rPr = r.match(/<a:rPr([^>]*)>/)?.[1] || '';
        const notes = [];
        if (/\bb="1"/.test(rPr)) notes.push('bold');
        if (/\bi="1"/.test(rPr)) notes.push('italic');
        const sz = rPr.match(/\bsz="(\d+)"/)?.[1];
        if (sz) notes.push(`size ${(+sz) / 100}pt`);
        const col = r.match(/<a:solidFill><a:srgbClr val="([0-9A-Fa-f]{6})"/)?.[1];
        if (col) notes.push(`color #${col.toUpperCase()}`);
        const font = r.match(/<a:latin typeface="([^"]+)"/)?.[1];
        if (font) notes.push(`font ${font}`);
        parts.push(notes.length ? `${t} [${notes.join(', ')}]` : t);
      }
      if (parts.join('').trim()) out.push(parts.join(''));
    }
  }
  out.push(...await describeEmbedded(entries, /^ppt\/media\/.*\.(png|jpe?g|webp|gif|bmp)$/i, 2));
  return out.join('\n').trim().slice(0, TEXT_CAP);
}

// XLSX: cell values with their font and fill from styles.xml.
async function xlsxText(entries) {
  const sharedXml = await entryText(entries, 'xl/sharedstrings.xml');
  const shared = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => decodeEntities(m[1].replace(/<[^>]+>/g, '')));
  const stylesXml = await entryText(entries, 'xl/styles.xml');
  const fonts = [...stylesXml.matchAll(/<font>([\s\S]*?)<\/font>/g)].map((m) => {
    const x = m[1];
    const color = x.match(/<color[^>]*rgb="([0-9A-Fa-f]{8})"/)?.[1];
    return [
      x.match(/<name val="([^"]+)"/)?.[1] || '',
      x.match(/<sz val="([^"]+)"/)?.[1] ? `${x.match(/<sz val="([^"]+)"/)[1]}pt` : '',
      /<b[\s/>]/.test(x) ? 'bold' : '',
      /<i[\s/>]/.test(x) ? 'italic' : '',
      color ? `#${color.slice(-6).toUpperCase()}` : '',
    ].filter(Boolean).join(' ');
  });
  const fills = [...stylesXml.matchAll(/<fill>([\s\S]*?)<\/fill>/g)].map((m) => {
    const fg = m[1].match(/<fgColor[^>]*rgb="([0-9A-Fa-f]{8})"/)?.[1];
    return fg ? `#${fg.slice(-6).toUpperCase()}` : '';
  });
  const cellXfsXml = stylesXml.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || '';
  const xfs = [...cellXfsXml.matchAll(/<xf\b([^>]*?)(?:\/>|>)/g)].map((m) => ({
    font: +(m[1].match(/fontId="(\d+)"/)?.[1] || 0),
    fill: +(m[1].match(/fillId="(\d+)"/)?.[1] || 0),
  }));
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
        let v = '';
        if (/t="s"/.test(attrs)) {
          const idx = inner.match(/<v>(\d+)<\/v>/)?.[1];
          v = idx !== undefined ? (shared[+idx] ?? '') : '';
        } else if (/t="inlineStr"/.test(attrs)) {
          v = decodeEntities(inner.replace(/<[^>]+>/g, ''));
        } else {
          v = decodeEntities(inner.match(/<v>([^<]*)<\/v>/)?.[1] ?? inner.replace(/<[^>]+>/g, ''));
        }
        const sIdx = +(attrs.match(/\bs="(\d+)"/)?.[1] || -1);
        const xf = xfs[sIdx];
        const notes = [];
        if (xf && fonts[xf.font]) notes.push(fonts[xf.font]);
        if (xf && xf.fill > 1 && fills[xf.fill]) notes.push(`fill ${fills[xf.fill]}`);
        cells.push(notes.length && String(v).trim() ? `${v} [${notes.join(', ')}]` : v);
      }
      if (cells.some((c) => String(c).trim())) lines.push(cells.join(' | '));
    }
  }
  return lines.join('\n').trim();
}

async function extractZipTextEntries(entries, ext) {
  const names = [...entries.keys()];
  const pick = (re) => names.filter((n) => re.test(n)).sort();
  if (ext === 'xlsx' || names.some((n) => n.startsWith('xl/worksheets/'))) return (await xlsxText(entries)).slice(0, TEXT_CAP);
  if (ext === 'docx' || names.includes('word/document.xml')) return docxText(entries);
  if (ext === 'pptx' || names.some((n) => n.startsWith('ppt/slides/slide'))) return pptxText(entries);
  let parts = [];
  if (ext === 'odt' || ext === 'ods' || ext === 'odp' || names.includes('content.xml')) parts = ['content.xml'];
  else if (ext === 'epub') parts = pick(/\.(xhtml|html?)$/);
  else parts = pick(/\.(xml|txt|md|csv|json)$/);
  const texts = [];
  for (const n of parts) {
    const x = await entryText(entries, n);
    if (x) texts.push(stripXml(x));
  }
  return texts.filter(Boolean).join('\n').slice(0, TEXT_CAP);
}

// ---- APK/JAR: binary manifest, dex strings, assets, embedded pictures, listing ----
function dexStrings(bytes) {
  if (bytes.length < 0x40) return [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = dv.getUint32(0x38, true);
  const idsOff = dv.getUint32(0x3c, true);
  const out = [];
  for (let i = 0; i < count && out.length < 6000; i++) {
    let p = idsOff + i * 4;
    if (p + 4 > bytes.length) break;
    p = dv.getUint32(p, true);
    let b = 0;
    do { if (p >= bytes.length) break; b = bytes[p++]; } while (b & 0x80);
    let e = p;
    while (e < bytes.length && bytes[e] !== 0) e++;
    try {
      const s = new TextDecoder('utf-8').decode(bytes.subarray(p, e)).replace(/ /g, ' ');
      if (s.length >= 4 && !/[\x00-\x08\x0e-\x1f]/.test(s)) out.push(s);
    } catch { /* skip undecodable */ }
  }
  return out;
}

function parseAxml(bytes) {
  const info = { packageName: '', permissions: [], components: [], minSdk: '', targetSdk: '' };
  try {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = (o) => dv.getUint16(o, true);
    const u32 = (o) => dv.getUint32(o, true);
    let strings = [];
    const readPoolString = (at) => {
      if (at < 0 || at + 1 >= bytes.length) return '';
      const len16 = u16(at);
      if (!(len16 & 0x8000) && at + 2 + len16 * 2 + 1 < bytes.length && u16(at + 2 + len16 * 2) === 0) {
        let s = '';
        for (let i = 0; i < len16; i++) s += String.fromCharCode(u16(at + 2 + i * 2));
        return s;
      }
      let p = at;
      const readVar = () => { let v = bytes[p] & 0x7f; if (bytes[p] & 0x80) { v = (v << 8) | bytes[p + 1]; p += 2; } else p += 1; return v; };
      readVar();
      const byteLen = readVar();
      return new TextDecoder('utf-8').decode(bytes.subarray(p, p + byteLen));
    };
    let off = u16(2);
    if (off < 8) off = 8;
    while (off + 8 <= bytes.length) {
      const type = u16(off);
      const size = u32(off + 4);
      if (size < 8) break;
      if (type === 0x0001) {
        const count = u32(off + 8);
        const stringsStart = u32(off + 20);
        strings = [];
        for (let i = 0; i < count; i++) strings.push(readPoolString(off + stringsStart + u32(off + 28 + i * 4)));
      } else if (type === 0x0102) {
        const elName = strings[u32(off + 20)] || '';
        const attrStart = u16(off + 24);
        const attrSize = u16(off + 26) || 20;
        const attrCount = u16(off + 28);
        const attrs = {};
        const attrsAt = off + 16 + attrStart;
        for (let i = 0; i < attrCount; i++) {
          const a = attrsAt + i * attrSize;
          if (a + 20 > bytes.length) break;
          const aName = strings[u32(a + 4)] || '';
          const raw = u32(a + 8);
          const dataType = bytes[a + 15];
          const data = u32(a + 16);
          let val = '';
          if (raw !== 0xffffffff) val = strings[raw] || '';
          else if (dataType === 0x03) val = strings[data] || '';
          else if (dataType === 0x10) val = String(data | 0);
          else if (dataType === 0x12) val = data ? 'true' : 'false';
          else if (dataType === 0x01) val = `@${(data >>> 24).toString(16)}`;
          if (aName) attrs[aName] = val;
        }
        if (elName === 'manifest' && attrs.package) info.packageName = attrs.package;
        if (elName === 'uses-sdk') { info.minSdk = attrs.minSdkVersion || ''; info.targetSdk = attrs.targetSdkVersion || ''; }
        if (elName === 'uses-permission' && attrs.name) info.permissions.push(attrs.name);
        if (['activity', 'activity-alias', 'service', 'receiver', 'provider'].includes(elName) && attrs.name) {
          info.components.push(`${elName}: ${attrs.name}${attrs.exported ? ` (exported=${attrs.exported})` : ''}`);
        }
      }
      off += size;
    }
  } catch { /* partial manifest info is still useful */ }
  return info;
}

async function apkText(entries) {
  const lines = [];
  const names = [...entries.keys()];
  const totalSize = [...entries.values()].reduce((a, e) => a + e.data.length, 0);
  lines.push(`[APK file: ${entries.size} entries, ${totalSize} bytes stored]`);
  if (entries.has('androidmanifest.xml')) {
    const info = parseAxml(await entryBytes(entries, 'androidmanifest.xml'));
    if (info.packageName) lines.push(`Package: ${info.packageName}`);
    if (info.minSdk || info.targetSdk) lines.push(`SDK: min=${info.minSdk || '?'} target=${info.targetSdk || '?'}`);
    if (info.permissions.length) lines.push(`Permissions (${info.permissions.length}):\n- ${info.permissions.join('\n- ')}`);
    if (info.components.length) lines.push(`Components (${info.components.length}):\n- ${info.components.join('\n- ')}`);
  }
  const dexNames = names.filter((n) => /^classes\d*\.dex$/.test(n)).sort();
  if (dexNames.length) {
    const seen = new Set();
    const all = [];
    for (const n of dexNames) {
      for (const s of dexStrings(await entryBytes(entries, n))) {
        if (!seen.has(s)) { seen.add(s); all.push(s); }
      }
    }
    if (all.length) lines.push(`Strings from ${dexNames.join(', ')} (${all.length}):\n${all.slice(0, 2500).join('\n')}`);
  }
  const textNames = names.filter((n) => /\.(json|xml|txt|html?|properties|ini|conf|cfg)$/i.test(n) && !n.startsWith('res/')).sort().slice(0, 12);
  for (const n of textNames) {
    const t = await entryText(entries, n);
    if (t && !isBinaryText(t)) lines.push(`--- ${n} ---\n${tidy(t).slice(0, 20000)}`);
  }
  lines.push(...await describeEmbedded(entries, /\.(png|jpe?g|webp)$/i, 2));
  lines.push(`File listing:\n${[...entries.values()].map((e) => e.name).sort().join('\n')}`);
  return lines.join('\n\n').slice(0, TEXT_CAP);
}

// ---- tar archives ----
function tarTextFromBytes(buf) {
  const lines = [];
  const str = (a, b) => new TextDecoder().decode(buf.subarray(a, b)).replace(/\0[\s\S]*$/, '').trim();
  let off = 0;
  while (off + 512 <= buf.length) {
    const name = str(off, off + 100);
    if (!name) break;
    const size = parseInt(str(off + 124, off + 136) || '0', 8) || 0;
    const prefix = str(off + 345, off + 500);
    const full = prefix ? `${prefix}/${name}` : name;
    lines.push(`${full} (${size} bytes)`);
    const text = new TextDecoder('utf-8').decode(buf.subarray(off + 512, off + 512 + size));
    if (text.trim() && !isBinaryText(text)) lines.push(text.slice(0, 20000));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return lines.join('\n').slice(0, TEXT_CAP);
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
      const out = [];
      const annotate = (t, ctx) => {
        let s = t.trim();
        if (!s) return '';
        if (ctx.bold) s = `**${s}**`;
        if (ctx.italic) s = `*${s}*`;
        if (ctx.notes?.length) s += ` [${ctx.notes.join(', ')}]`;
        return s;
      };
      const walk = (node, ctx) => {
        if (node.nodeType === 3) {
          const t = node.textContent.replace(/\s+/g, ' ');
          if (t.trim()) out.push(annotate(t, ctx));
          return;
        }
        if (node.nodeType !== 1) return;
        const tag = node.tagName.toLowerCase();
        const c2 = { ...ctx };
        const style = node.getAttribute?.('style') || '';
        if (style) {
          const hits = [];
          const ff = style.match(/font-family\s*:\s*([^;]+)/i)?.[1];
          if (ff) hits.push(`font ${ff.trim()}`);
          const fs = style.match(/font-size\s*:\s*([^;]+)/i)?.[1];
          if (fs) hits.push(`size ${fs.trim()}`);
          const col = style.match(/(?<![-\w])color\s*:\s*([^;]+)/i)?.[1];
          if (col) hits.push(`color ${col.trim()}`);
          if (hits.length) c2.notes = [...(c2.notes || []), ...hits];
        }
        if (tag === 'strong' || tag === 'b') c2.bold = true;
        if (tag === 'em' || tag === 'i') c2.italic = true;
        const block = /^(p|div|h[1-6]|li|tr|section|article|header|footer)$/.test(tag);
        if (block && out.length && !out.at(-1).endsWith('\n')) out.push('\n');
        if (/^h[1-6]$/.test(tag)) out.push(`${'#'.repeat(+tag[1])} `);
        node.childNodes.forEach((ch) => walk(ch, c2));
        if (block) out.push('\n');
      };
      if (doc.body) [...doc.body.childNodes].forEach((n) => walk(n, {}));
      return tidy(out.join(''));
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
  const head = new Uint8Array(await file.slice(0, 64).arrayBuffer().catch(() => new ArrayBuffer(0)));
  const kind = sniffKind(head);
  const sniffImageMime = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[kind] || '';
  const imageType = imageTypeOf(file) || sniffImageMime;
  if (imageType) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const mime = file.type?.startsWith('image/') ? file.type : imageType;
    const content = `data:${mime};base64,${bytesToBase64(bytes)}`;
    const text = await describeImageBytes(bytes);
    return { content, type: mime, ...(text ? { text } : {}) };
  }
  if (file.type?.startsWith('audio/') || AUDIO_EXT.has(ext) || ['wav', 'mp3', 'ogg', 'flac'].includes(kind)) {
    let text = '';
    try {
      const audio = await readAsDataUrl(file);
      const r = await post('/audio/transcribe', { provider: 'cloudflare', model: '@cf/deepgram/nova-3', audio }, { timeoutMs: 180000 });
      text = String(r?.text || '').trim().slice(0, TEXT_CAP);
    } catch { /* keep the audio card */ }
    return { content: text ? `[Audio transcript]\n${text}` : '', type: file.type || 'audio' };
  }
  if (kind === 'pdf' || file.type === 'application/pdf' || ext === 'pdf') {
    return { content: await extractPdfText(file).catch(() => ''), type: 'application/pdf' };
  }
  if (kind === 'gzip' || ext === 'gz' || ext === 'tgz') {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      const inner = new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
      if (inner.length > 265 && new TextDecoder().decode(inner.subarray(257, 265)).startsWith('ustar')) {
        return { content: tarTextFromBytes(inner), type: file.type || 'application/gzip' };
      }
      const txt = new TextDecoder('utf-8').decode(inner);
      if (!isBinaryText(txt)) return { content: txt.slice(0, TEXT_CAP), type: file.type || 'application/gzip' };
      return { content: `[Gzip file]\nVisible strings:\n${scavengeStrings(inner)}`, type: file.type || 'application/gzip' };
    } catch { /* fall through */ }
  }
  if (kind === 'zip' || ZIP_EXT.has(ext) || /zip|word|sheet|presentation|opendocument|officedocument|archive/.test(file.type || '')) {
    const entries = zipEntries(new Uint8Array(await file.arrayBuffer()));
    if (entries.size) {
      const isApk = ext === 'apk' || ext === 'aab' || entries.has('androidmanifest.xml');
      const content = isApk ? await apkText(entries) : await extractZipTextEntries(entries, ext);
      if (content) return { content, type: file.type || 'application/octet-stream' };
    }
  }
  if (ext === 'tar') {
    return { content: tarTextFromBytes(new Uint8Array(await file.arrayBuffer())), type: file.type || 'application/x-tar' };
  }
  if (['elf', 'pe', 'macho', 'sqlite'].includes(kind)) {
    const scavenged = scavengeStrings(new Uint8Array(await file.arrayBuffer()));
    return { content: `[${kind.toUpperCase()} file: ${file.name}]\nVisible strings:\n${scavenged}`, type: file.type || 'application/octet-stream' };
  }
  let content = await file.text();
  let type = file.type || 'text/plain';
  if (ext === 'rtf' || type === 'text/rtf' || type === 'application/rtf') { content = rtfToText(content); type = 'text/plain'; }
  else if (ext === 'html' || ext === 'htm' || type === 'text/html') content = htmlToText(content);
  if (isBinaryText(content)) {
    const scavenged = scavengeStrings(new Uint8Array(await file.arrayBuffer()));
    return { content: scavenged ? `[Binary file: ${file.name}]\nVisible strings:\n${scavenged}` : '', type: file.type || 'application/octet-stream' };
  }
  return { content: content.slice(0, TEXT_CAP), type };
}
