// Dropbox in the page: every call goes to the server Dropbox service
// (opts.server) — the browser never talks to Dropbox directly and never
// sees a token. Used by the linking-page card and the chat file picker.
import { get, post } from './api.js';
import { act, errText, fmt, h, icon, toast } from './ui.js';
import { t } from './i18n.js';

export const dbxStatus = () => get('/dropbox/status', { server: true });
export const dbxList = async (path = '') => (await get(`/dropbox/files?path=${encodeURIComponent(path)}`, { server: true })).entries || [];
export const dbxSearch = async (q) => (await get(`/dropbox/search?q=${encodeURIComponent(q)}`, { server: true })).entries || [];
export const dbxDownload = (path) => post('/dropbox/download', { path }, { server: true });
export const dbxPost = (route, body = {}) => post(`/dropbox${route}`, body, { server: true });

export const fmtDbxSize = (n) => {
  if (n == null) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${fmt.num(n)} B`;
};
export const entryMeta = (en) => {
  const bits = [];
  if (en.tag !== 'folder' && en.size != null) bits.push(fmtDbxSize(en.size));
  const ms = en.modified ? Date.parse(en.modified) : NaN;
  if (Number.isFinite(ms)) bits.push(fmt.date(ms));
  return bits.join(' · ');
};
export const joinDbx = (folder, name) => `${String(folder || '').replace(/\/+$/, '')}/${String(name || '').replace(/^\/+/, '')}`;

// Browse/search the linked account and pick one file. Resolves with the
// picked entry ({name,path,tag,size,modified}) or null when cancelled.
export function openDropboxPicker() {
  return new Promise((resolve) => {
    let settled = false;
    let path = '';
    let searchText = '';
    const body = h('div.dbx-list');
    const pathEl = h('p.small.muted.ltr', '/');
    const searchInput = h('input', { type: 'search', placeholder: t('dbx.searchPh'), 'aria-label': t('dbx.search') });
    const finish = (value) => { if (settled) return; settled = true; resolve(value); if (d.open) d.close(); };

    async function paint() {
      pathEl.textContent = path || '/';
      let entries = [];
      let oops = null;
      try { entries = searchText ? await dbxSearch(searchText) : await dbxList(path); }
      catch (e) { oops = e; }
      if (settled) return;
      const rows = (entries || []).map((en) => en.tag === 'folder'
        ? h('button.btn.quiet.dbx-row', { type: 'button', onclick: act(async () => { path = en.path; searchText = ''; searchInput.value = ''; await paint(); }) }, icon('download'), h('span', en.name), h('span.small.muted', entryMeta(en)))
        : h('button.btn.dbx-row', { type: 'button', onclick: () => finish(en) }, icon('clip'), h('span', en.name), h('span.small.muted', entryMeta(en))));
      body.replaceChildren(...(oops ? [h('p', errText(oops))] : rows.length ? rows : [h('p.muted', t('dbx.empty'))]));
    }
    const up = h('button.btn.quiet', { type: 'button', onclick: act(async () => { searchText = ''; searchInput.value = ''; path = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''; await paint(); }) }, icon('upload'), ' ', t('dbx.up'));
    const searchBtn = h('button.btn', { type: 'button', onclick: act(async () => { searchText = searchInput.value.trim(); await paint(); }) }, icon('search'), ' ', t('dbx.search'));
    searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchBtn.click(); } });
    const d = h('dialog.dbx-picker',
      h('h2', icon('dropbox'), ' ', t('dbx.pickTitle')),
      h('div.row', up, h('span.grow'), searchInput, searchBtn),
      pathEl,
      body,
      h('div.row', h('span.grow'), h('button.btn.quiet', { type: 'button', onclick: () => finish(null) }, t('act.cancel'))));
    d.addEventListener('close', () => { d.remove(); finish(null); });
    document.body.append(d);
    d.showModal();
    paint().catch(() => {});
  });
}

export const dbxToastError = (e) => toast(errText(e), true);
