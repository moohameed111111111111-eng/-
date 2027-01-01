// The Files workspace (#/files): a real workspace, not a download list.
// Files the council wrote (in chat/work) and files imported from the device
// live here with their versions; each opens in a preview pane (pages run
// sandboxed, documents/slides/sheets render in place, images zoom) beside
// an editor at three widths — preview, edit, split. The AI can create a
// file from a sentence and edit the open one in place; every save and edit
// keeps its previous versions, restorable from the history panel.
import { h, icon, iconButton, act, toast, errText, confirmBox, promptBox, note } from '../ui.js';
import { t, lang } from '../i18n.js';
import { head } from './common.js';
import { get, post } from '../api.js';
import { buildPreview, reloadPageFrame } from '../file-preview.js';
import { buildFile } from '../make-file.js';
import { mimeOf } from '../files.js';
import { gDriveUpload } from '../google-ui.js';
import {
  listFiles, getFile, createFile, saveSource, restoreVersion, listVersions,
  renameFile, deleteFile, importFiles, parseFileBlocks, blobBytes, bytesToBase64,
  kindOf, extOf, isEditable, MAX_IMPORT_BYTES, MAX_VERSIONS, storageInfo, fmtMB,
} from '../files-store.js';

const KIND_ICON = { page: 'globe', image: 'eye', slides: 'screen', code: 'reviewer', data: 'api', markdown: 'edit' };
const kindIcon = (name) => KIND_ICON[kindOf(name)] || 'file';
const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(2)} MB`);
const fmtDate = (ts) => new Date(ts).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const ORIGIN = { ai: 'fl.origin.ai', chat: 'fl.origin.chat', work: 'fl.origin.work', import: 'fl.origin.import', manual: 'fl.origin.manual', browser: 'fl.origin.browser' };

// Real bytes for download/Drive: builder-source kinds are built into true
// docx/xlsx/pptx/pdf/zip bytes; blobs are the imported bytes themselves.
async function fileBytes(rec) {
  if (rec.kind === 'blob') return { bytes: blobBytes(rec), mime: rec.mime || mimeOf(rec.name) };
  const built = await buildFile(rec.name, rec.source || '');
  return { bytes: built?.bytes ?? new TextEncoder().encode(rec.source || ''), mime: built?.mime || mimeOf(rec.name) };
}
async function downloadRecord(rec) {
  const { bytes, mime } = await fileBytes(rec);
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = h('a', { href: url, download: rec.name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// Ask the council (one chat) for a file and wait for the reply that carries
// it: the chair is told to write ```file:name blocks whenever the request
// mentions a file, so the text must keep those trigger words.
async function askModelForFile(promptText) {
  const created = await post('/chats', { text: promptText, how: 'chat' });
  const id = created.id;
  let view = created;
  let stable = 0;
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    const texts = (view.items || []).filter((x) => x.type !== 'user' && x.type !== 'meeting' && typeof x.content === 'string').map((x) => x.content);
    const blocks = texts.flatMap((c) => parseFileBlocks(c));
    if (blocks.length && !view.busy) return blocks;
    await new Promise((r) => setTimeout(r, 2000));
    const next = await get(`/chats/${id}?rev=${view.rev}`).catch(() => null);
    if (!next) break;
    if (next.unchanged) { if (!view.busy && ++stable >= 2) break; }
    else { stable = 0; view = next; }
  }
  return null;
}

const CREATE_TYPES = [
  ['html', 'fl.type.html'], ['md', 'fl.type.md'], ['txt', 'fl.type.txt'], ['csv', 'fl.type.csv'],
  ['xlsx', 'fl.type.xlsx'], ['docx', 'fl.type.docx'], ['pptx', 'fl.type.pptx'], ['pdf', 'fl.type.pdf'],
  ['svg', 'fl.type.svg'], ['json', 'fl.type.json'], ['js', 'fl.type.js'], ['css', 'fl.type.css'], ['py', 'fl.type.py'],
];
const STUBS = {
  html: '<!doctype html>\n<html lang="ar" dir="rtl">\n<head><meta charset="utf-8"><title></title></head>\n<body>\n<h1>مرحباً</h1>\n</body>\n</html>\n',
  md: '# عنوان\n\nاكتب هنا…\n', txt: '', csv: 'الاسم,القيمة\n', json: '{\n  "": ""\n}\n',
  js: '// كود JavaScript\n', css: '/* CSS */\n', py: '# Python\n', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>\n',
  docx: '# عنوان المستند\n\nاكتب هنا…\n', pptx: 'العنوان الرئيسي\n- نقطة أولى\n---\nشريحة ثانية\n- نقطة\n', pdf: '# عنوان التقرير\n\nاكتب هنا…\n', xlsx: 'الاسم,القيمة\n',
};

export default async function filesPage() {
  let files = [];
  let openIds = [];
  let activeId = null;
  let mode = 'preview'; // preview | edit | split
  let folderFilter = '';
  let query = '';
  let showCreate = false;
  let createText = ''; let createType = 'html';
  const drafts = new Map(); // fileId -> unsaved editor text
  let storage = { usage: 0, quota: 0 };

  const root = h('div.fl-layout');
  const refresh = async () => { files = await listFiles(); storage = await storageInfo().catch(() => storage); render(); };

  async function openFile(id, { edit = false } = {}) {
    if (!openIds.includes(id)) openIds = [...openIds, id].slice(-6);
    activeId = id;
    if (edit) mode = 'edit';
    render();
  }
  async function closeTab(id) {
    openIds = openIds.filter((x) => x !== id);
    if (activeId === id) activeId = openIds[openIds.length - 1] || null;
    render();
  }

  // ---------- file list ----------
  function fileCard(rec) {
    const active = rec.id === activeId;
    const rename = async () => {
      const name = await promptBox({ title: t('fl.rename'), label: t('fl.name'), value: rec.name, action: t('act.save') });
      if (name && name !== rec.name) { await renameFile(rec.id, name.trim()); refresh(); }
    };
    const move = async () => {
      const folder = await promptBox({ title: t('fl.folder'), label: t('fl.folder'), value: rec.folder || '', action: t('act.save') });
      if (folder !== null && folder !== undefined) { await renameFile(rec.id, rec.name, folder.trim()); refresh(); }
    };
    const remove = async () => {
      if (await confirmBox({ title: t('fl.delete'), body: `${rec.name} — ${t('fl.deleteBody')}`, action: t('fl.delete'), danger: true })) {
        await deleteFile(rec.id); await closeTab(rec.id); refresh();
      }
    };
    return h(`article.fl-card${active ? ' on' : ''}`,
      h('button.fl-cardmain', { type: 'button', onclick: () => openFile(rec.id) },
        icon(kindIcon(rec.name)),
        h('span.fl-cardtext', h('b', rec.name), h('small', `${rec.folder ? `${rec.folder} • ` : ''}${fmtBytes(rec.size)} • ${fmtDate(rec.updatedAt)} • v${rec.v}`))),
      h('div.fl-cardacts',
        iconButton('download', t('file.download'), act(() => downloadRecord(rec))),
        iconButton('edit', t('fl.rename'), rename),
        iconButton('folder', t('fl.folder'), move),
        iconButton('trash', t('fl.delete'), remove)));
  }

  function listPane() {
    const folders = [...new Set(files.map((f) => f.folder).filter(Boolean))];
    const shown = files.filter((f) => (!folderFilter || f.folder === folderFilter)
      && (!query || f.name.toLowerCase().includes(query.toLowerCase())));
    const search = h('input.fl-search', { type: 'search', value: query, placeholder: t('fl.search'), 'aria-label': t('fl.search'),
      oninput: (e) => { query = e.target.value; render(); } });
    // keep focus in the search box across re-renders
    search.addEventListener('focus', () => { search.dataset.keep = '1'; });
    const chips = h('div.fl-chips',
      h('button', { type: 'button', class: !folderFilter ? 'on' : '', onclick: () => { folderFilter = ''; render(); } }, t('fl.all')),
      folders.map((f) => h('button', { type: 'button', class: folderFilter === f ? 'on' : '', onclick: () => { folderFilter = f; render(); } }, f)));
    const importInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: act(async (e) => {
      const { added, skipped } = await importFiles(e.target.files, { folder: folderFilter });
      if (added.length) toast(t('fl.imported', { n: added.length }));
      if (skipped.length) toast(t('fl.importSkipped', { names: skipped.map((s) => s.name).join('، ') }), true);
      e.target.value = ''; refresh();
    }) });
    return h('aside.fl-list',
      h('div.fl-listhead', search, h('label.btn.quiet.fl-import', { tabindex: '0' }, icon('upload'), t('fl.import'), importInput)),
      chips,
      shown.length ? h('div.fl-cards', shown.map(fileCard)) : h('p.muted.fl-none', t('fl.none')),
      h('p.muted.small.fl-quota', `${t('fl.storage')}: ${fmtMB(storage.usage)}${storage.quota ? ` / ${fmtMB(storage.quota)} MB` : ''} • ${t('fl.capNote')}`));
  }

  // ---------- AI create panel ----------
  function createPanel() {
    const text = h('textarea.fl-create-text', { rows: '2', placeholder: t('fl.createPh'), value: createText, oninput: (e) => { createText = e.target.value; } });
    const typeSel = h('select.fl-create-type', { value: createType, onchange: (e) => { createType = e.target.value; } }, CREATE_TYPES.map(([v, k]) => h('option', { value: v }, t(k))));
    const status = h('p.muted.small', { hidden: true });
    const btn = h('button.btn', { type: 'button', onclick: act(async () => {
      const want = text.value.trim();
      if (want.length < 3) { toast(t('fl.createNeed'), true); return; }
      const ext = typeSel.value;
      status.hidden = false; status.textContent = t('fl.creating');
      btn.disabled = true;
      try {
        const prompt = lang() === 'ar'
          ? `أنشئ ملفاً بصيغة ${ext} يحتوي على ما يلي: ${want}. اكتب الملف كاملاً داخل كتلة تبدأ بـ \`\`\`file:اسم.الامتداد واسم الملف بلا مسافات وبالامتداد ${ext}. لا شرح داخل الملف.`
          : `Create a ${ext} file containing the following: ${want}. Write the whole file inside a code block starting with \`\`\`file:name.${ext} — plain name, no spaces, extension ${ext}. No explanation inside the file.`;
        const blocks = await askModelForFile(prompt);
        if (!blocks?.length) { status.textContent = t('fl.createNoFile'); return; }
        const saved = [];
        for (const b of blocks) saved.push(await createFile({ name: b.name, source: b.body, folder: folderFilter, origin: 'ai' }));
        toast(t('fl.created', { name: saved[0].name }));
        await refresh();
        if (saved[0]) openFile(saved[0].id);
      } catch (e) { status.textContent = errText(e); }
      finally { btn.disabled = false; }
    }) }, icon('plus'), t('fl.create'));
    const blankName = h('input', { type: 'text', dir: 'ltr', placeholder: 'new-file.md' });
    const blankBtn = h('button.btn.quiet', { type: 'button', onclick: act(async () => {
      const name = (blankName.value || '').trim() || `untitled.${typeSel.value}`;
      const rec = await createFile({ name, source: STUBS[extOf(name)] || STUBS[typeSel.value] || '', folder: folderFilter, origin: 'manual' });
      await refresh(); openFile(rec.id, { edit: true });
    }) }, icon('edit'), t('fl.blank'));
    return h('section.panel.fl-create',
      h('b', t('fl.createTitle')),
      h('div.fl-create-row', typeSel, blankName, blankBtn),
      text, h('div.fl-create-row', btn, status));
  }

  // ---------- open file ----------
  function tabsBar() {
    if (!openIds.length) return null;
    return h('div.fl-tabs', openIds.map((id) => {
      const rec = files.find((f) => f.id === id);
      if (!rec) return null;
      return h('span.fl-tab' + (id === activeId ? ' on' : ''),
        h('button.fl-tabmain', { type: 'button', onclick: () => { activeId = id; render(); } }, icon(kindIcon(rec.name)), rec.name),
        iconButton('x', t('fl.close'), () => closeTab(id)));
    }));
  }

  function toolbar(rec) {
    const editable = isEditable(rec);
    const seg = (m, label, ic) => h('button', { type: 'button', class: mode === m ? 'on' : '', onclick: () => { mode = m; render(); } }, icon(ic), label);
    const acts = [
      iconButton('download', t('file.download'), act(() => downloadRecord(rec))),
      editable && iconButton('copy', t('fl.copy'), act(async () => { await navigator.clipboard.writeText(rec.source || ''); toast(t('fl.copied')); })),
      iconButton('share', t('fl.share'), act(async () => {
        try {
          const { bytes, mime } = await fileBytes(rec);
          const file = new File([bytes], rec.name, { type: mime });
          if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: rec.name });
          else if (navigator.share) await navigator.share({ title: rec.name, text: rec.name });
          else throw new Error('no-share');
        } catch (e) { if (e?.name !== 'AbortError') toast(t('fl.shareNo'), true); }
      })),
      iconButton('upload', t('fl.toDrive'), act(async () => {
        const { bytes, mime } = await fileBytes(rec);
        await gDriveUpload(rec.name, mime, bytesToBase64(bytes));
        toast(t('fl.driveOk'));
      })),
    ].filter(Boolean);
    return h('div.fl-toolbar',
      h('div.fl-seg',
        seg('preview', t('fl.preview'), 'eye'),
        editable && seg('edit', t('fl.edit'), 'edit'),
        editable && seg('split', t('fl.split'), 'screen')),
      kindOf(rec.name) === 'page' && rec.kind === 'source' && h('div.fl-seg',
        h('button', { type: 'button', 'data-pagew': 'phone', onclick: (e) => setPageWidth(e, 'phone') }, icon('phone'), t('fl.phone')),
        h('button', { type: 'button', 'data-pagew': 'desktop', class: 'on', onclick: (e) => setPageWidth(e, 'desktop') }, icon('screen'), t('fl.desktop')),
        iconButton('refresh', t('fl.reload'), () => reloadOpenPage(rec)),
        iconButton('expand', t('fl.full'), () => document.querySelector('.fl-pagewrap')?.parentElement?.requestFullscreen?.().catch(() => {}))),
      h('div.fl-acts', ...acts));
  }
  function setPageWidth(e, w) {
    const wrap = document.querySelector('.fl-pagewrap');
    if (wrap) { wrap.classList.toggle('fl-phone', w === 'phone'); wrap.classList.toggle('fl-desktop', w === 'desktop'); }
    e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.pagew === w));
  }
  function reloadOpenPage(rec) {
    const frame = document.querySelector('.fl-pagewrap iframe');
    if (frame) reloadPageFrame(frame, rec.source || '');
  }

  function editorPane(rec) {
    const ta = h('textarea.fl-editor', { value: drafts.get(rec.id) ?? rec.source ?? '', spellcheck: 'false', dir: ['md', 'txt'].includes(extOf(rec.name)) ? 'auto' : 'ltr', 'aria-label': t('fl.edit'), oninput: (e) => drafts.set(rec.id, e.target.value) });
    ta.dataset.fid = rec.id;
    const save = h('button.btn', { type: 'button', onclick: act(async () => {
      drafts.delete(rec.id);
      await saveSource(rec.id, ta.value, t('fl.note.manual'));
      toast(t('fl.saved'));
      await refresh();
    }) }, icon('check'), t('fl.save'));
    return h('div.fl-editpane', ta, h('div.fl-editbar', save, h('span.muted.small', t('fl.saveNote'))));
  }

  function aiEditBar(rec) {
    if (!isEditable(rec)) return null;
    const input = h('input.fl-aiedit-in', { type: 'text', placeholder: t('fl.aiEditPh') });
    const status = h('span.muted.small', { hidden: true });
    const btn = h('button.btn', { type: 'button', onclick: act(async () => {
      const instruction = input.value.trim();
      if (instruction.length < 2) { toast(t('fl.aiEditNeed'), true); return; }
      if ((rec.source || '').length > 60000) { toast(t('fl.tooBigEdit'), true); return; }
      status.hidden = false; status.textContent = t('fl.editing');
      btn.disabled = true;
      try {
        const prompt = lang() === 'ar'
          ? `أنشئ نسخة معدّلة من الملف ${rec.name} حسب هذا التعليمات: ${instruction}. اكتب الملف المعدّل كاملاً داخل كتلة تبدأ بـ \`\`\`file:${rec.name} . لا شرح داخل الملف. محتوى الملف الحالي:\n\n${rec.source}`
          : `Create a revised version of the file ${rec.name} per this instruction: ${instruction}. Write the full revised file inside a code block starting with \`\`\`file:${rec.name}. No explanation inside the file. Current file content:\n\n${rec.source}`;
        const blocks = await askModelForFile(prompt);
        if (!blocks?.length) { status.textContent = t('fl.createNoFile'); return; }
        const block = blocks.find((b) => b.name === rec.name) || blocks[0];
        await saveSource(rec.id, block.body, instruction.slice(0, 120));
        toast(t('fl.edited'));
        await refresh();
      } catch (e) { status.textContent = errText(e); }
      finally { btn.disabled = false; status.hidden = true; }
    }) }, icon('reviewer'), t('fl.aiEdit'));
    return h('div.fl-aiedit', input, btn, status);
  }

  async function versionsPanel(rec) {
    if (!isEditable(rec)) return null;
    const vers = await listVersions(rec.id);
    if (vers.length < 2) return null;
    return h('details.fl-versions',
      h('summary', icon('history'), t('fl.versions', { n: vers.length })),
      vers.map((v) => h('div.fl-version',
        h('span', `v${v.v} • ${fmtDate(v.ts)}${v.note ? ` • ${v.note}` : ''}`),
        h('button.btn.quiet', { type: 'button', disabled: v.v === rec.v, onclick: act(async () => {
          if (await confirmBox({ title: t('fl.restore'), body: t('fl.restoreBody', { v: v.v }), action: t('fl.restore') })) {
            await restoreVersion(rec.id, v.v); toast(t('fl.restored')); await refresh();
          }
        }) }, t('fl.restore')))));
  }

  async function mainPane() {
    const hasOpen = !!activeId && openIds.length;
    const rec = activeId ? files.find((f) => f.id === activeId) : null;
    const kids = [showCreate && createPanel(), tabsBar()].filter(Boolean);
    if (!rec) {
      kids.push(h('div.fl-empty', note('info', 'file', t('fl.pickFile'))));
      return kids;
    }
    kids.push(
      h('div.fl-filehead',
        h('span.fl-filename', icon(kindIcon(rec.name)), h('b', rec.name),
          h('small.muted', ` ${fmtBytes(rec.size)} • v${rec.v} • ${t(ORIGIN[rec.origin] || 'fl.origin.manual')}`)),
        toolbar(rec)),
      aiEditBar(rec),
    );
    const editable = isEditable(rec);
    const effMode = mode === 'split' && !editable ? 'preview' : mode;
    const panes = [];
    if (effMode !== 'edit') {
      const prevHolder = h('div.fl-prevpane', h('p.muted', t('fl.loading')));
      panes.push(prevHolder);
      buildPreview(rec).then((el) => { prevHolder.replaceChildren(el); }).catch(() => prevHolder.replaceChildren(h('p.muted', t('fl.noPreview'))));
    }
    if (effMode !== 'preview' && editable) panes.push(editorPane(rec));
    kids.push(h('div.fl-panes' + (effMode === 'split' ? ' split' : ''), ...panes));
    const vers = await versionsPanel(rec);
    if (vers) kids.push(vers);
    return kids;
  }

  async function render() {
    const focusQ = document.activeElement?.classList?.contains('fl-search');
    const qVal = document.activeElement?.classList?.contains('fl-search') ? document.activeElement.value : query;
    root.replaceChildren(listPane(), h('section.fl-main', ...(await mainPane())));
    if (focusQ) { const s = root.querySelector('.fl-search'); if (s) { s.focus(); s.setSelectionRange(s.value.length, s.value.length); } }
    void qVal;
  }

  files = await listFiles();
  storage = await storageInfo().catch(() => ({ usage: 0, quota: 0 }));
  const el = h('div',
    head(t('nav.files'), t('fl.sub'),
      h('div.fl-headacts',
        h('button.btn', { type: 'button', onclick: () => { showCreate = !showCreate; render(); } }, icon('plus'), t('fl.createTitle')),
        h('button.btn.quiet', { type: 'button', onclick: act(async () => {
          const rec = await createFile({ name: `untitled-${new Date().toISOString().slice(0, 10)}.md`, source: STUBS.md, folder: folderFilter, origin: 'manual' });
          await refresh(); openFile(rec.id, { edit: true });
        }) }, icon('edit'), t('fl.blank')))),
    root);
  await render();
  return { title: t('nav.files'), el: [el] };
}
