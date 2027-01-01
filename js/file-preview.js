// In-app previews for workspace files: a sandboxed page frame for HTML,
// rendered Markdown/documents, slide decks, spreadsheet tables, code with
// highlighting, zoomable images, the browser's own PDF viewer for real PDFs,
// and extracted text for uploaded Office files. Everything is escaped or
// sandboxed — a preview never gets the council page's storage or keys.
import { h, icon, rich } from './ui.js';
import { t } from './i18n.js';
import { csvRows } from './make-file.js';
import { readAnyFile } from './read-file.js';
import { blobBytes, extOf, kindOf } from './files-store.js';
import { mimeOf } from './files.js';

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// --- code highlighting (small, safe: escape first, then wrap tokens) ---
const KEYWORDS = /\b(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|new|class|extends|import|from|export|default|async|await|try|catch|throw|typeof|instanceof|in|of|void|delete|yield|static|get|set|public|private|protected|enum|interface|type|struct|impl|fn|pub|mod|use|def|print|True|False|None|pass|lambda|with|as|is|not|and|or|SELECT|FROM|WHERE|INSERT|UPDATE|DELETE|JOIN|ON|GROUP|ORDER|BY|LIMIT|CREATE|TABLE|PRIMARY|KEY|NOT|NULL)\b/;
export function highlightCode(text, name = '') {
  const src = String(text || '').slice(0, 200000);
  const tokens = [];
  const stash = (cls, raw) => { tokens.push(`<span class="tok-${cls}">${esc(raw)}</span>`); return '\u0001' + tokens.length + '\u0002'; };
  let s = src.replace(/<!--[\s\S]*?-->|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => stash('com', m));
  if (/\.(py|sh|rb|pl|yml|yaml|toml|ini)$/i.test(name)) s = s.replace(/^[^\S\n]*#[^\n]*/gm, (m) => stash('com', m));
  s = s.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, (m) => stash('str', m));
  s = esc(s);
  s = s.replace(/\u0001(\d+)\u0002/g, (_, i) => tokens[Number(i) - 1]);
  s = s.replace(/\b(0x[\da-fA-F]+|\d+(?:\.\d+)?(?:e[+-]?\d+)?)\b/g, '<span class="tok-num">$1</span>');
  s = s.replace(new RegExp(KEYWORDS.source, 'g'), '<span class="tok-kw">$1</span>');
  return s;
}
// h() never assigns innerHTML from props, so set it by hand on a real element.
const codeBlock = (text, name) => { const el = h('pre.fl-code', { dir: 'ltr', tabindex: '0' }); el.innerHTML = `<code>${highlightCode(text, name)}</code>`; return el; };

// --- slides (source separates slides with a line containing only ---) ---
export function slidesOf(source) {
  const blocks = String(source || '').split(/^\s*---\s*$/m);
  return blocks.map((b) => b.split('\n').map((l) => l.trim()).filter(Boolean)).filter((ls) => ls.length)
    .map((ls) => ({ title: ls[0].replace(/^#{1,6}\s+/, ''), lines: ls.slice(1).map((l) => l.replace(/^[-*•]\s+/, '').replace(/^\d+[.)]\s+/, '')) }));
}
function slidesPreview(source) {
  const slides = slidesOf(source);
  const body = h('div.fl-slidebody');
  const counter = h('span.fl-slidecount');
  let idx = 0;
  const show = () => {
    const sl = slides[idx];
    body.replaceChildren(
      h('h3.fl-slidetitle', sl.title),
      sl.lines.length ? h('ul.fl-slidebullets', sl.lines.map((l) => h('li', l))) : h('p.muted', t('fl.slideEmpty')),
    );
    counter.textContent = `${idx + 1} / ${slides.length}`;
  };
  const prev = h('button.btn.quiet', { type: 'button', onclick: () => { idx = Math.max(0, idx - 1); show(); } }, icon('back'), t('fl.prev'));
  const next = h('button.btn', { type: 'button', onclick: () => { idx = Math.min(slides.length - 1, idx + 1); show(); } }, t('fl.next'), icon('forward'));
  show();
  return h('div.fl-slides', body, h('div.fl-slidebar', prev, counter, next));
}

// --- spreadsheet table from CSV/pipe source ---
function sheetPreview(source) {
  const rows = csvRows(source).slice(0, 200);
  if (!rows.length) return h('pre.fl-code', { dir: 'ltr', tabindex: '0' }, h('code', String(source || '').slice(0, 200000)));
  const [head, ...body] = rows;
  return h('figure.fl-sheetwrap',
    h('div.scroll', { tabindex: '0' },
      h('table.fl-sheet',
        h('thead', h('tr', head.map((c) => h('th', { scope: 'col' }, c)))),
        h('tbody', body.map((r) => h('tr', head.map((_, k) => h('td', r[k] ?? ''))))))),
    rows.length >= 200 ? h('figcaption.muted.small', t('fl.rowsCapped')) : null);
}

// --- zoomable image ---
function imagePreview(rec) {
  const src = rec.kind === 'blob'
    ? `data:${rec.mime || mimeOf(rec.name)};base64,${rec.dataB64}`
    : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(rec.source)}`;
  const img = h('img.fl-img', { src, alt: rec.name, draggable: 'false' });
  const apply = (z) => { img.style.width = `${z}%`; img.style.maxWidth = 'none'; };
  const zooms = [50, 75, 100, 150, 200];
  const bar = h('div.fl-imgbar', zooms.map((z) => h('button.btn.quiet', { type: 'button', onclick: () => apply(z) }, `${z}%`)));
  apply(100);
  return h('div.fl-imgwrap', h('div.fl-imgscroll', { tabindex: '0' }, img), bar);
}

// --- sandboxed HTML page (same isolated relay the chat cards use) ---
export function pageFrame(title, htmlText) {
  const frame = h('iframe', { title, class: 'fl-frame', sandbox: 'allow-scripts', src: '/preview.html', loading: 'lazy' });
  const send = (e) => {
    if (e.source !== frame.contentWindow || e.data?.ready !== true) return;
    window.removeEventListener('message', send);
    frame.contentWindow.postMessage({ html: htmlText }, '*');
  };
  window.addEventListener('message', send);
  return frame;
}
export const reloadPageFrame = (frame, htmlText) => {
  const send = (e) => {
    if (e.source !== frame.contentWindow || e.data?.ready !== true) return;
    window.removeEventListener('message', send);
    frame.contentWindow.postMessage({ html: htmlText }, '*');
  };
  window.addEventListener('message', send);
  frame.src = '/preview.html?reload=1';
};

// --- extracted text for an uploaded Office/binary blob (reuses the council reader) ---
export async function extractBlobText(rec) {
  const file = new File([blobBytes(rec)], rec.name, { type: rec.mime || mimeOf(rec.name) });
  const r = await readAnyFile(file);
  return String(r?.content || r?.text || '');
}

// The preview element for a record. Async (blob extraction); the caller shows a loading note.
export async function buildPreview(rec) {
  const kind = kindOf(rec.name);
  const ext = extOf(rec.name);
  if (rec.kind === 'blob') {
    if (kind === 'image') return imagePreview(rec);
    if (ext === 'pdf') {
      const url = URL.createObjectURL(new Blob([blobBytes(rec)], { type: 'application/pdf' }));
      return h('div.fl-pdfwrap', h('iframe.fl-frame.fl-pdf', { title: rec.name, src: url }), h('p.muted.small', t('fl.pdfNote')));
    }
    if ((rec.mime || '').startsWith('audio/') || ['mp3', 'wav', 'ogg', 'm4a'].includes(ext)) {
      const url = URL.createObjectURL(new Blob([blobBytes(rec)], { type: rec.mime || 'audio/mpeg' }));
      return h('div.fl-audiowrap', h('audio', { controls: '', src: url }));
    }
    if (kind === 'doc' || kind === 'sheet' || kind === 'slides' || kind === 'archive' || kind === 'other') {
      const text = await extractBlobText(rec).catch(() => '');
      return h('div.fl-extract',
        h('p.muted.small', t('fl.extractNote')),
        text ? h('pre.fl-code', { dir: 'auto', tabindex: '0' }, h('code', text.slice(0, 200000))) : h('p.muted', t('fl.noExtract')));
    }
    return h('p.muted', t('fl.noPreview'));
  }
  // source records
  const source = rec.source || '';
  switch (kind) {
    case 'page': return h('div.fl-pagewrap.fl-desktop', pageFrame(rec.name, source));
    case 'image': return imagePreview(rec);
    case 'markdown':
    case 'doc': return h('div.fl-doc', { tabindex: '0' }, rich(source));
    case 'pdf': return h('div.fl-doc', { tabindex: '0' }, rich(source), h('p.muted.small', t('fl.pdfSourceNote')));
    case 'slides': return slidesPreview(source);
    case 'sheet': return ext === 'csv' || ext === 'tsv' || ext === 'xlsx' || ext === 'ods' ? sheetPreview(source) : h('div.fl-doc', rich(source));
    case 'archive': return h('pre.fl-code', { dir: 'ltr', tabindex: '0' }, h('code', source.slice(0, 200000)));
    default: return codeBlock(source, rec.name);
  }
}
