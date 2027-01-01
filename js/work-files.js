import { avatar, confirmBox, errText, h, icon, nameOf, promptBox, rich, toast } from './ui.js';
import { dbxPost } from './dropbox-ui.js';
import { fileNameOf, isPage, mimeOf } from './files.js';
import { buildFile } from './make-file.js';
import { createFile } from './files-store.js';
import { t } from './i18n.js';

// Work files, presented properly. A reply's file blocks become real cards
// (name, type, size, a short description, who created it, and working
// preview/open/download actions), generated images become a gallery with a
// big viewer, a finished task collects its outputs in one grouped place, and
// the files in play are listed while the agents work. Chat keeps its own
// simpler cards in ui.js — everything here is Work only, and every button
// does something real (no dead actions, no fake statuses).

// ---------- pure helpers (also unit-tested) ----------

export const extOf = (name) => String(name || '').split('.').pop().toLowerCase();

const GROUP_EXTS = {
  images: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif', 'ico'],
  slides: ['pptx', 'odp', 'ppsx'],
  sheets: ['xlsx', 'ods', 'csv', 'tsv'],
  docs: ['pdf', 'docx', 'odt', 'epub', 'txt', 'md', 'markdown', 'rtf', 'html', 'htm'],
};
export const GROUP_ORDER = ['images', 'docs', 'slides', 'sheets', 'other'];

export function classifyFile(name) {
  const ext = extOf(name);
  for (const g of Object.keys(GROUP_EXTS)) if (GROUP_EXTS[g].includes(ext)) return g;
  return 'other';
}

export const groupLabel = (g) => t(`wkf.${g}`);

export function describeBody(name, body) {
  const clean = String(body || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[#>*`|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean && /[\u0600-\u06FFA-Za-z]/.test(clean)) return clean.slice(0, 120);
  return t('wkf.desc');
}

const IMG_RE = /!\[([^\]]*)\]\((data:image\/[^\s)]+|https?:\/\/[^\s)]+\.(?:png|jpe?g|webp|gif|svg|avif)(?:\?[^\s)]*)?)\)/gi;

function splitLineImages(line) {
  const parts = [];
  const re = new RegExp(IMG_RE.source, 'gi');
  let m; let last = 0;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) parts.push({ type: 'text', text: line.slice(last, m.index) });
    parts.push({ type: 'image', src: m[2], alt: m[1] || '' });
    last = m.index + m[0].length;
  }
  if (last < line.length) parts.push({ type: 'text', text: line.slice(last) });
  return parts.length ? parts : [{ type: 'text', text: line }];
}

// A reply's content as ordered segments: prose, ```file: blocks, and images.
export function segmentContent(content) {
  const lines = String(content ?? '').replace(/\r/g, '').split('\n');
  const segs = [];
  let text = [];
  const flushText = () => {
    if (text.join('').trim()) segs.push({ type: 'text', text: text.join('\n') });
    text = [];
  };
  for (let i = 0; i < lines.length;) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      const info = l.replace(/^\s*```/, '');
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      i++;
      const file = fileNameOf(info);
      if (file) { flushText(); segs.push({ type: 'file', name: file, body: code.join('\n') }); }
      else text.push('```' + info, ...code, '```');
      continue;
    }
    if (l.includes('![')) {
      for (const seg of splitLineImages(l)) {
        if (seg.type === 'text') { if (seg.text.trim()) text.push(seg.text); }
        else { flushText(); segs.push(seg); }
      }
      i++;
      continue;
    }
    text.push(l);
    i++;
  }
  flushText();
  return segs;
}

export function collectOutputs(content) {
  const files = [];
  const images = [];
  for (const seg of segmentContent(content)) {
    if (seg.type === 'file') files.push({ name: seg.name, body: seg.body });
    else if (seg.type === 'image') images.push({ src: seg.src, alt: seg.alt });
  }
  return { files, images };
}

// Every file/image created across a run's replies, with who made it (for the
// files panel while work is running; status follows the reply's own outcome).
export function collectCreated(work, memberOf) {
  const out = [];
  for (const r of work || []) {
    const by = memberOf ? memberOf(r.member_id) : null;
    const status = r.status === 'failed' ? 'failed' : 'done';
    for (const seg of segmentContent(r.content || '')) {
      if (seg.type === 'file') out.push({ name: seg.name, by, status, size: 0 });
      else if (seg.type === 'image') out.push({ name: seg.alt || 'image', by, status, size: 0 });
    }
  }
  return out;
}

// ---------- small shared bits ----------

export const fmtBytes = (n) => {
  if (n == null || Number.isNaN(Number(n))) return '';
  const b = Number(n);
  if (b < 1024) return `${b} ${t('file.bytes')}`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(1)} MB`;
};

function previewFrameWork(body) {
  const frame = h('iframe.wkf-page', { title: 'preview', sandbox: 'allow-scripts', src: '/preview.html', loading: 'lazy' });
  const send = (e) => {
    if (e.source !== frame.contentWindow || e.data?.ready !== true) return;
    window.removeEventListener('message', send);
    frame.contentWindow.postMessage({ html: body }, '*');
  };
  window.addEventListener('message', send);
  return frame;
}

function previewFor(name, body, blobUrl) {
  if (isPage(name)) return previewFrameWork(body);
  const group = classifyFile(name);
  if (group === 'images') return h('img.wkf-preview-img', { src: blobUrl, alt: name });
  if (extOf(name) === 'pdf') return h('iframe.wkf-pdf', { src: blobUrl, title: name });
  const mime = mimeOf(name);
  if (/^(text\/|application\/(json|xml))/.test(mime)) {
    return h('pre.wkf-code', { dir: 'auto', tabindex: '0' }, h('code', String(body).slice(0, 60000)));
  }
  return h('p.muted.small', t('wkf.noPreview'));
}

// ---------- lightbox: big image viewer with zoom, navigation and download ----------

export function openLightbox(items, index = 0) {
  const list = (items || []).filter((x) => x?.src);
  if (!list.length) return;
  let i = Math.max(0, Math.min(index, list.length - 1));
  const img = h('img.lightbox-img', { alt: '' });
  const caption = h('div.lightbox-cap');
  const count = h('span.muted.small');
  const dl = h('a.btn.quiet.square', { download: '', 'aria-label': t('file.download'), title: t('file.download') }, icon('download'));
  const zoomBtn = h('button.btn.quiet.square', { type: 'button', 'aria-label': t('wkf.zoom'), title: t('wkf.zoom'), onclick: () => img.classList.toggle('zoomed') }, icon('search'));
  const prevBtn = h('button.btn.quiet.square', { type: 'button', 'aria-label': t('br.back'), onclick: () => show(i - 1) }, icon('back'));
  const nextBtn = h('button.btn.quiet.square', { type: 'button', 'aria-label': t('br.forward'), onclick: () => show(i + 1) }, icon('forward'));
  const closeBtn = h('button.btn.quiet.square', { type: 'button', 'aria-label': t('side.close'), onclick: () => close() }, icon('x'));
  const root = h('div.lightbox', { role: 'dialog', 'aria-modal': 'true', onclick: (e) => { if (e.target === root) close(); } },
    h('div.lightbox-box',
      h('div.lightbox-bar', prevBtn, nextBtn, caption, count, h('span.grow'), zoomBtn, dl, closeBtn),
      h('div.lightbox-img-wrap', img)));
  function show(n) {
    i = (n + list.length) % list.length;
    const it = list[i];
    img.src = it.src;
    img.alt = it.name || '';
    img.classList.remove('zoomed');
    dl.href = it.src;
    dl.download = it.name || 'image';
    caption.replaceChildren(h('bdi', it.name || ''), it.by ? ` — ${t('wkf.createdBy', { who: nameOf(it.by) })}` : '');
    count.textContent = list.length > 1 ? `${i + 1} / ${list.length}` : '';
    prevBtn.style.visibility = nextBtn.style.visibility = list.length > 1 ? '' : 'hidden';
  }
  function onKey(e) {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') show(i - 1);
    else if (e.key === 'ArrowRight') show(i + 1);
  }
  function close() {
    document.removeEventListener('keydown', onKey);
    root.remove();
  }
  img.addEventListener('click', () => img.classList.toggle('zoomed'));
  document.addEventListener('keydown', onKey);
  document.body.append(root);
  show(i);
}

// ---------- the file card ----------

export function workFileCard(name, body, { by = null, compact = false } = {}) {
  const ext = extOf(name);
  const group = classifyFile(name);
  const tile = h('div.wkf-tile', ext.slice(0, 4).toUpperCase() || 'FILE');
  const sizeEl = h('span', '');
  const statusEl = h('span.wkf-status.busy', t('file.making'));
  const meta = h('div.wkf-meta',
    h('bdi.wkf-name', name),
    h('span.muted.small', `${(ext || '?').toUpperCase()} · ${groupLabel(group)}`, sizeEl),
    compact ? null : h('p.wkf-desc', describeBody(name, body)),
    (!compact && by) ? h('span.wkf-by', avatar(by), h('span', t('wkf.createdBy', { who: nameOf(by) }))) : null);

  let fileBytes = null;
  const saveBtn = h('button.btn.quiet.small', { type: 'button', disabled: true, title: t('wkf.saveDropbox'), onclick: async () => {
    if (!fileBytes) return;
    try {
      const folder = await promptBox({ title: t('wkf.saveDropbox'), label: t('dbx.folderPath'), value: '/', action: t('act.save') });
      if (folder == null) return;
      const target = `${folder.replace(/\/+$/, '')}/${name}`;
      if (!await confirmBox({ title: t('wkf.saveDropbox'), body: t('dbx.uploadTo', { path: target }), action: t('wkf.saveDropbox') })) return;
      let bin = '';
      for (let i = 0; i < fileBytes.length; i += 0x8000) bin += String.fromCharCode(...fileBytes.subarray(i, i + 0x8000));
      await dbxPost('/upload', { path: folder, name, content: btoa(bin) });
      toast(t('dbx.saved'));
    } catch (e) { toast(errText(e), true); }
  } }, icon('dropbox'), ' ', t('wkf.saveDropbox'));
  const dl = h('a.btn.quiet.small', { download: name }, icon('download'), t('file.download'));
  const wsBtn = h('button.btn.quiet.small', { type: 'button', title: t('file.saveWs'), onclick: async () => {
    try { await createFile({ name, source: body, origin: 'work' }); toast(t('file.savedWs')); }
    catch { toast(t('file.saveWsFail'), true); }
  } }, icon('folder'), ' ', t('file.saveWs'));
  const openBtn = h('button.btn.quiet.small', { type: 'button', disabled: true, onclick: () => { if (blobUrl) window.open(blobUrl, '_blank', 'noopener'); } }, icon('external'), t('wkf.open'));
  const copyBtn = h('button.btn.quiet.small', {
    type: 'button', disabled: true,
    onclick: async () => {
      if (!blobUrl || !navigator.clipboard) return;
      try { await navigator.clipboard.writeText(new URL(blobUrl, location.href).href); toast(t('wkf.copied')); } catch { /* clipboard unavailable */ }
    },
  }, icon('copy'), t('wkf.copyLink'));

  const previewBody = h('div.wkf-preview-body');
  const preview = h('details.wkf-preview', h('summary', icon('eye'), ' ', t('file.preview')), previewBody);
  let blobUrl = null;
  let previewFilled = false;
  const fillPreview = () => {
    if (previewFilled || !blobUrl) return;
    previewFilled = true;
    previewBody.replaceChildren(previewFor(name, body, blobUrl));
  };
  preview.addEventListener('toggle', () => { if (preview.open) fillPreview(); });

  (async () => {
    let bytes;
    let mime = mimeOf(name);
    try {
      const built = await buildFile(name, body);
      bytes = built?.bytes ?? new TextEncoder().encode(body);
      mime = built?.mime || mime;
    } catch {
      bytes = new TextEncoder().encode(String(body));
    }
    blobUrl = URL.createObjectURL(new Blob([bytes], { type: mime }));
    fileBytes = bytes;
    sizeEl.textContent = ` · ${fmtBytes(bytes.length)}`;
    statusEl.className = 'wkf-status ok';
    statusEl.textContent = t('wkf.ready');
    dl.href = blobUrl;
    openBtn.disabled = false;
    copyBtn.disabled = false;
    saveBtn.disabled = false;
    if (group === 'images') tile.replaceChildren(h('img', { src: blobUrl, alt: name }));
    if (preview.open) fillPreview();
  })().catch(() => {
    statusEl.className = 'wkf-status failed';
    statusEl.textContent = t('wkf.failed');
  });

  return h('figure.wkf-card' + (compact ? '.compact' : ''),
    h('div.wkf-head', tile, meta, statusEl),
    h('div.wkf-actions', dl, openBtn, copyBtn, saveBtn, wsBtn),
    preview);
}

// ---------- reply content: prose rich, files as cards, images as a gallery ----------

export function workContent(content, { by = null, sources = [] } = {}) {
  const out = [];
  let imgs = [];
  const flushImgs = () => {
    if (!imgs.length) return;
    const items = imgs.map((im) => ({ src: im.src, name: im.alt || 'image', by }));
    out.push(h('div.wk-gallery', imgs.map((im, i) => h('button.wk-thumb', { type: 'button', 'aria-label': im.alt || t('wkf.images'), onclick: () => openLightbox(items, i) },
      h('img', { src: im.src, alt: im.alt || '', loading: 'lazy' })))));
    imgs = [];
  };
  for (const seg of segmentContent(content)) {
    if (seg.type === 'image') { imgs.push(seg); continue; }
    flushImgs();
    out.push(seg.type === 'file' ? workFileCard(seg.name, seg.body, { by }) : rich(seg.text, sources));
  }
  flushImgs();
  return out;
}

// ---------- the outputs of a finished task ----------

export function outputsSection(content, { by = null } = {}) {
  const { files, images } = collectOutputs(content);
  const total = files.length + images.length;
  if (!total) return null;
  let mode = 'grid';
  const bodyHost = h('div');
  const gridBtn = h('button.btn.small', { type: 'button', onclick: () => { mode = 'grid'; paint(); } }, icon('eye'), ' ', t('wkf.grid'));
  const listBtn = h('button.btn.small', { type: 'button', onclick: () => { mode = 'list'; paint(); } }, icon('menu'), ' ', t('wkf.list'));
  const groupBlock = (g, content2) => h('div.wkf-group', h('h4', groupLabel(g)), content2);
  function paint() {
    gridBtn.className = `btn small ${mode === 'grid' ? 'primary' : 'quiet'}`;
    listBtn.className = `btn small ${mode === 'list' ? 'primary' : 'quiet'}`;
    const blocks = [];
    const imageFiles = files.filter((f) => classifyFile(f.name) === 'images');
    if (images.length || imageFiles.length) {
      const items = images.map((im) => ({ src: im.src, name: im.alt || 'image', by }));
      blocks.push(groupBlock('images', h('div',
        images.length ? h('div.wk-gallery.large', images.map((im, i) => h('button.wk-thumb', { type: 'button', 'aria-label': im.alt || t('wkf.images'), onclick: () => openLightbox(items, i) },
          h('img', { src: im.src, alt: im.alt || '', loading: 'lazy' })))) : null,
        imageFiles.length ? h(`div.wkf-out-${mode}`, imageFiles.map((f) => workFileCard(f.name, f.body, { by, compact: true }))) : null)));
    }
    for (const g of ['docs', 'slides', 'sheets', 'other']) {
      const items = files.filter((f) => classifyFile(f.name) === g);
      if (items.length) blocks.push(groupBlock(g, h(`div.wkf-out-${mode}`, items.map((f) => workFileCard(f.name, f.body, { by, compact: true })))));
    }
    bodyHost.replaceChildren(...blocks);
  }
  paint();
  return h('section.wkf-outputs',
    h('div.row.between', h('h3', t('wkf.outputs')), h('span.muted.small', t('wkf.count', { n: total }))),
    h('div.row', gridBtn, listBtn),
    bodyHost);
}

// ---------- files in play, while the agents work ----------

export function filesPanel(entries) {
  const list = (entries || []).filter((e) => e?.name);
  if (!list.length) return null;
  const statusChip = (st) => st === 'failed'
    ? h('span.wkf-status.failed', t('wkf.failed'))
    : st === 'received' ? h('span.wkf-status', t('wkf.received'))
      : h('span.wkf-status.done', t('wkf.ready'));
  return h('div.wkf-files', h('h5', t('wkf.files')),
    h('ul.wkf-frows', list.map((e) => h('li.wkf-frow',
      h('span.wkf-tile.mini', extOf(e.name).slice(0, 4).toUpperCase() || 'FILE'),
      h('div.wkf-meta', h('bdi.wkf-name', e.name), e.size ? h('span.muted.small', fmtBytes(e.size)) : null),
      e.by ? h('span.wkf-by', avatar(e.by), h('span', nameOf(e.by))) : null,
      statusChip(e.status)))));
}

// ---------- Dropbox actions planned for Work ----------
// The chair's plan may include Dropbox actions (core/dropbox-actions.mjs);
// the engine runs them during the task and records outcomes on the
// meeting plan. The plan card lists them with exact paths before the
// owner presses Start; the run view shows each outcome as it lands.

export function dropboxActionText(a) {
  const label = t(`wkf.dbxAct.${a.type}`);
  let detail = '';
  if (a.type === 'dropbox_list') detail = a.folder || '/';
  else if (a.type === 'dropbox_search') detail = a.prompt || '';
  else if (a.type === 'dropbox_move') detail = `${a.from} → ${a.to}`;
  else if (a.type === 'dropbox_upload') detail = `${a.folder || '/'} · ${t('wkf.dbxPart', { n: a.forPart ?? '?' })}`;
  else if (a.type === 'dropbox_upload_result') detail = a.folder || '/';
  else if (a.path) detail = a.path;
  return [label, detail].filter(Boolean).join(': ');
}

const dbxErrText = (r) => r.code === 'DROPBOX_NOT_CONNECTED' ? t('wkf.dbxNotConnected')
  : r.code === 'DROPBOX_WORK_NO_FILES' ? t('wkf.dbxNoFiles')
    : r.code === 'DROPBOX_WORK_BINARY' ? t('wkf.dbxBinary')
      : (r.message || r.code || '');

export function dropboxPlanPanel(actions) {
  const dbx = (actions || []).filter((a) => String(a?.type || '').startsWith('dropbox_'));
  if (!dbx.length) return null;
  return h('div.dbx-plan', h('h4', icon('dropbox'), ' ', t('wkf.dbxTitle')),
    h('ul.dots', dbx.map((a) => h('li', h('span.ltr', dropboxActionText(a))))));
}

export function dropboxResultsPanel(results) {
  const rows = (results || []).filter((r) => r?.type);
  if (!rows.length) return null;
  const chip = (r) => r.status === 'ok'
    ? h('span.wkf-status.done', t('wkf.dbxOk'))
    : h('span.wkf-status.failed', t('wkf.dbxBad'));
  return h('div.wkf-files.dbx-log', h('h5', icon('dropbox'), ' ', t('wkf.dbxTitle')),
    h('ul.wkf-frows', rows.map((r) => h('li.wkf-frow',
      h('span.wkf-tile.mini', 'DBX'),
      h('div.wkf-meta', h('bdi.wkf-name', dropboxActionText(r)),
        r.status === 'error' ? h('span.muted.small', dbxErrText(r)) : null,
        r.type === 'dropbox_share' && r.link ? h('span.muted.small', h('a', { href: r.link, target: '_blank', rel: 'noopener' }, t('wkf.dbxLink'))) : null,
        Array.isArray(r.files) && r.files.length ? h('ul.dots', r.files.map((f) => h('li',
          h('span.ltr', f.path || f.name),
          f.status === 'error' ? h('span.muted.small', ` — ${dbxErrText(f)}`) : null))) : null),
      chip(r)))));
}
