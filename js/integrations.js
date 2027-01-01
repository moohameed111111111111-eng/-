// The Linked apps page (#/integrations, its own sidebar tab): connected
// apps, available apps, and connection management, driven by one catalog
// (js/integrations-catalog.js). Dropbox keeps its real OAuth link and
// file browser here (same operations as before); Google Drive/YouTube
// link through the server Google OAuth service. This section only
// manages connections — Chat and Work keep using the links from there.
import { act, confirmBox, errText, ext, fmt, h, icon, iconButton, note, promptBox, toast } from './ui.js';
import { t } from './i18n.js';
import { dbxDownload, dbxList, dbxPost, dbxSearch, dbxStatus, entryMeta, joinDbx } from './dropbox-ui.js';
import { gDisconnect, gDriveFiles, gStatus, gYoutubeChannel, googleStartUrl } from './google-ui.js';
import { INTEGRATION_APPS, INTEGRATION_CATEGORIES, appById, matchesApp } from './integrations-catalog.js';

const START_URL = {
  dropbox: '/api/dropbox/oauth/start',
  drive: googleStartUrl('drive'),
  youtube: googleStartUrl('youtube'),
};
// While an OAuth link is in flight the browser leaves for the provider
// and returns with a full page load, which reads like a mysterious
// reload. Remember the tap in sessionStorage so every connect button can
// turn into a pulsing violet "Linking…" button from the tap until the
// status check on return confirms the link (or its absence).
const LINKING_MS = 10 * 60 * 1000;
const linkingKey = (id) => `council:linking:${id}`;
function markLinking(id) { try { sessionStorage.setItem(linkingKey(id), String(Date.now())); } catch { /* storage blocked: the tap still paints violet */ } }
function clearLinking(id) { try { sessionStorage.removeItem(linkingKey(id)); } catch { /* ignore */ } }
function linkingActive(id) {
  try {
    const at = Number(sessionStorage.getItem(linkingKey(id)) || 0);
    if (!at) return false;
    if (Date.now() - at > LINKING_MS) { clearLinking(id); return false; }
    return true;
  } catch { return false; }
}
const shownFetchError = (e) => (e?.status
  ? `${e.code && e.code !== 'INTERNAL' ? `${e.code} HTTP ` : 'HTTP '}${e.status}`
  : (e?.code || 'NETWORK'));
const accountWho = (account) => [account?.name, account?.email].filter(Boolean).join(' · ');

export function integrationsSection() {
  let dbx = null; // null while loading; then the /dropbox/status shape (+fetchError)
  let goog = null; // null while loading; then the /google/status shape (+fetchError)
  let query = '';
  let category = 'all';
  let selected = null;
  const extra = {}; // drive files / youtube channel, loaded for the detail panel

  const root = h('section.int', { 'aria-label': t('int.title') });
  const searchInput = h('input', {
    type: 'search', placeholder: t('int.searchPh'), 'aria-label': t('int.search'),
    oninput: () => { query = searchInput.value; renderGrids(); },
  });
  const chips = INTEGRATION_CATEGORIES.map((c) => {
    const chip = h('button.int-chip', {
      type: 'button', 'aria-pressed': String(category === c.id),
      onclick: () => {
        category = c.id;
        chips.forEach((el) => el.setAttribute('aria-pressed', String(el === chip)));
        renderGrids();
      },
    }, t(c.labelKey));
    return chip;
  });
  const countConnected = h('span.int-count');
  const countAvailable = h('span.int-count');
  const gridConnected = h('div.int-grid');
  const gridAvailable = h('div.int-grid');
  const emptyConnected = h('p.int-empty');
  const emptyAvailable = h('p.int-empty');
  const manageBox = h('div.int-manage');
  const detailBox = h('div');

  root.append(
    h('div.int-tools',
      h('div.int-search', icon('search'), searchInput),
      h('div.int-chips', { role: 'group', 'aria-label': t('int.categories') }, chips)),
    h('section.int-sec',
      h('div.int-sec-head', h('h2', icon('check'), ' ', t('int.connectedTitle')), countConnected),
      gridConnected, emptyConnected),
    h('section.int-sec',
      h('div.int-sec-head', h('h2', icon('plus'), ' ', t('int.availableTitle')), countAvailable),
      gridAvailable, emptyAvailable),
    h('section.int-sec',
      h('div.int-sec-head', h('h2', icon('settings'), ' ', t('int.manageTitle'))),
      h('p.small.muted', t('int.manageHint')),
      manageBox),
    detailBox,
  );

  // ---- status -------------------------------------------------------------
  function statusOf(id) {
    if (id === 'dropbox') {
      if (!dbx) return { phase: 'loading' };
      if (dbx.fetchError) return { phase: 'error', fetchError: dbx.fetchError };
      const missing = [['DROPBOX_APP_KEY', dbx.appKeySet], ['DROPBOX_APP_SECRET', dbx.appSecretSet], ['DROPBOX_TOKEN_KEY', dbx.tokenKeySet]]
        .filter(([, v]) => v === false).map(([k]) => k);
      return { phase: 'ready', configured: Boolean(dbx.configured), connected: Boolean(dbx.connected), account: dbx.account || null, missing };
    }
    if (!goog) return { phase: 'loading' };
    if (goog.fetchError) return { phase: 'error', fetchError: goog.fetchError };
    const missing = [['GOOGLE_CLIENT_ID', goog.clientIdSet], ['GOOGLE_CLIENT_SECRET', goog.clientSecretSet]]
      .filter(([, v]) => v === false).map(([k]) => k);
    const view = goog[id] || {};
    return { phase: 'ready', configured: Boolean(goog.configured), connected: Boolean(view.connected), account: view.account || null, missing };
  }
  const isConnected = (id) => statusOf(id).connected === true;
  const visibleApps = () => INTEGRATION_APPS.filter((a) => matchesApp(a, query, category, t(a.descKey)));

  function badge(id) {
    const st = statusOf(id);
    const spec = st.phase === 'loading' ? ['int-badge is-loading', t('int.checking')]
      : st.phase === 'error' ? ['int-badge is-bad', t('int.statusError')]
      : st.connected ? ['int-badge is-on', t('int.statusConnected')]
      : !st.configured ? ['int-badge is-warn', t('int.needsSetup')]
      : ['int-badge', t('int.statusDisconnected')];
    return h('span', { class: spec[0] }, h('span.int-dot'), h('span', spec[1]));
  }

  const logo = (app, size = 34) => h('span.int-logo', h('img', { src: app.logo, alt: '', width: size, height: size, loading: 'lazy' }));

  // The OAuth connect control: a plain anchor until tapped (or while a
  // just-returned link is being verified), then a disabled violet
  // pulsing "Linking…" button until the status proves it connected.
  function connectControl(id, { kind = 'primary', reconnect = false, withIcon = true } = {}) {
    if (linkingActive(id)) {
      return h(`button.btn.${kind}.int-connect.is-linking`, {
        type: 'button', disabled: true, 'aria-busy': 'true',
      }, h('span.int-spinner', { 'aria-hidden': 'true' }), ' ', t('int.linking'));
    }
    return h(`a.btn.${kind}.int-connect`, {
      href: START_URL[id],
      onclick: (e) => {
        markLinking(id);
        e.currentTarget.classList.add('is-linking');
        e.currentTarget.setAttribute('aria-busy', 'true');
        e.currentTarget.replaceChildren(h('span.int-spinner', { 'aria-hidden': 'true' }), ' ', t('int.linking'));
      },
    }, withIcon ? icon('plus') : null, withIcon ? ' ' : '', t(reconnect ? 'int.reconnect' : 'int.connect'));
  }

  function openDetail(id) {
    selected = selected === id ? null : id;
    renderDetail();
    if (selected) loadExtra(selected);
  }

  function card(app) {
    const st = statusOf(app.id);
    const who = accountWho(st.account);
    const head = h('button.int-head', {
      type: 'button', 'aria-expanded': String(selected === app.id),
      'aria-label': `${app.name}: ${t('int.manage')}`,
      onclick: () => openDetail(app.id),
    },
      logo(app),
      h('span.int-headtext',
        h('span.int-name.ltr', app.name),
        h('span.int-desc', t(app.descKey)),
        st.connected && h('span.int-account', h('bdi', who || app.name))),
      badge(app.id));
    const actions = h('div.int-actions');
    if (st.connected) {
      actions.append(
        h('button.btn.primary', { type: 'button', onclick: () => openDetail(app.id) }, icon('settings'), ' ', t('int.manage')),
        h('button.btn.quiet', { type: 'button', onclick: act(() => disconnectApp(app.id)) }, t('dbx.disconnect')));
    } else if (st.phase === 'error') {
      actions.append(h('button.btn', { type: 'button', onclick: act(async () => { await loadStatuses(); }) }, icon('search'), ' ', t('act.retry')));
    } else if (linkingActive(app.id)) {
      actions.append(connectControl(app.id));
    } else if (st.phase === 'ready' && st.configured) {
      actions.append(connectControl(app.id));
    } else if (st.phase === 'ready') {
      actions.append(h('button.btn', { type: 'button', disabled: true }, icon('lock'), ' ', t('int.connect')));
    } else {
      actions.append(h('button.btn', { type: 'button', disabled: true }, t('int.checking')));
    }
    return h('article.int-card', { class: st.connected ? 'is-connected' : '' }, head, actions);
  }

  function renderGrids() {
    const visible = visibleApps();
    const connectedIds = INTEGRATION_APPS.filter((a) => isConnected(a.id)).map((a) => a.id);
    const connVisible = visible.filter((a) => connectedIds.includes(a.id));
    const availVisible = visible.filter((a) => !connectedIds.includes(a.id));
    gridConnected.replaceChildren(...connVisible.map(card));
    gridAvailable.replaceChildren(...availVisible.map(card));
    emptyConnected.hidden = connVisible.length > 0;
    emptyConnected.textContent = connectedIds.length ? t('int.noneFiltered') : t('int.connectedEmpty');
    emptyAvailable.hidden = availVisible.length > 0;
    emptyAvailable.textContent = t('int.availableEmpty');
    countConnected.textContent = connectedIds.length ? fmt.num(connectedIds.length) : '';
    countAvailable.textContent = availVisible.length ? fmt.num(availVisible.length) : '';
    renderManage(visible);
  }

  function renderManage(visible) {
    const rows = visible.map((app) => {
      const st = statusOf(app.id);
      const who = accountWho(st.account);
      const line = st.phase === 'error' ? t('int.statusError')
        : st.connected ? (who ? t('int.account', { who }) : t('int.statusConnected'))
        : st.phase === 'ready' && !st.configured ? t('int.needsSetup')
        : t('int.statusDisconnected');
      const actions = h('div.int-actions',
        h('button.btn.quiet', { type: 'button', onclick: () => openDetail(app.id) }, t('int.manage')));
      if (st.connected) {
        actions.append(
          connectControl(app.id, { kind: 'quiet', reconnect: true, withIcon: false }),
          h('button.btn.quiet.danger-inline', { type: 'button', onclick: act(() => disconnectApp(app.id)) }, t('dbx.disconnect')));
      } else if (linkingActive(app.id) && st.phase !== 'error') {
        actions.append(connectControl(app.id, { kind: 'quiet', withIcon: false }));
      } else if (st.phase === 'ready' && st.configured) {
        actions.append(connectControl(app.id, { kind: 'quiet', withIcon: false }));
      }
      return h('div.int-mrow',
        logo(app, 28),
        h('div.int-mtext', h('span.int-name.ltr', app.name), h('span.small.muted', line)),
        badge(app.id),
        actions);
    });
    manageBox.replaceChildren(...(rows.length ? rows : [h('p.int-empty', t('int.noneFiltered'))]));
  }

  // ---- detail panel ---------------------------------------------------------
  function renderDetail() {
    if (!selected) { detailBox.replaceChildren(); return; }
    const app = appById(selected);
    const st = statusOf(app.id);
    const who = accountWho(st.account);
    const body = h('div.int-detail-body');
    body.append(h('p', t(app.longKey)));
    if (st.phase === 'loading') {
      body.append(h('p.muted', t('int.checking')));
    } else if (st.phase === 'error') {
      body.append(note('bad', 'alert', `${t('int.statusErrorDetail')} (${st.fetchError})`));
    } else if (!st.configured) {
      body.append(note('warn', 'lock',
        app.id === 'dropbox'
          ? t('dbx.notconfigured') + (st.missing.length ? ` (${st.missing.join(', ')})` : '')
          : t('int.googleSetup', { vars: st.missing.join(', ') || 'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET' })));
    } else if (st.connected) {
      body.append(note('', 'check', who ? t('int.account', { who }) : t('int.statusConnected')));
      body.append(extraTools(app));
    } else {
      body.append(h('p.muted', t('int.notConnectedHint')));
    }
    const actions = h('div.int-actions');
    if (st.phase === 'error') {
      actions.append(h('button.btn', { type: 'button', onclick: act(async () => { await loadStatuses(); }) }, t('act.retry')));
    } else if (st.phase === 'ready' && st.configured) {
      actions.append(connectControl(app.id, { reconnect: st.connected }));
    } else if (linkingActive(app.id)) {
      actions.append(connectControl(app.id));
    }
    if (st.connected) {
      actions.append(h('button.btn.quiet', { type: 'button', onclick: act(() => disconnectApp(app.id)) }, t('dbx.disconnect')));
    }
    const panel = h('section.panel.int-detail', { 'aria-label': `${app.name}: ${t('int.manage')}` },
      h('div.int-detail-head',
        logo(app, 40),
        h('div.int-headtext', h('span.int-name.ltr', app.name), h('span.int-desc', t(app.descKey))),
        badge(app.id),
        iconButton('x', t('int.close'), () => { selected = null; renderDetail(); renderGrids(); })),
      body, actions);
    detailBox.replaceChildren(panel);
    panel.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }

  function extraTools(app) {
    if (app.id === 'dropbox') return dropboxBrowser();
    const box = h('div.int-extra');
    const ex = extra[app.id];
    if (!ex || ex.loading) { box.append(h('p.small.muted', t('int.loadingTools'))); return box; }
    if (ex.error) {
      box.append(note('bad', 'alert', errText(ex.error)),
        h('p.small.muted', t('int.expiredHint')));
      return box;
    }
    if (app.id === 'drive') {
      const rows = (ex.files || []).map((f) => h('li.int-frow',
        h('span.int-fname', f.name || f.id),
        f.link ? ext(f.link, t('wkf.open')) : null,
        h('span.small.muted', [f.modified ? fmt.date(Date.parse(f.modified)) : '', f.size != null ? `${fmt.num(f.size)} ${t('file.bytes')}` : ''].filter(Boolean).join(' · '))));
      box.append(h('h3', t('int.drive.files')), rows.length ? h('ul.int-files', rows) : h('p.small.muted', t('int.drive.noFiles')));
      return box;
    }
    const ch = ex.channel;
    box.append(h('h3', t('int.youtube.channel')),
      ch ? h('p.small', [ch.title, ch.subscribers != null ? t('int.youtube.subs', { n: fmt.num(ch.subscribers) }) : '', ch.videos != null ? t('int.youtube.videos', { n: fmt.num(ch.videos) }) : ''].filter(Boolean).join(' · '))
        : h('p.small.muted', t('int.youtube.none')));
    return box;
  }

  async function loadExtra(id) {
    const st = statusOf(id);
    if (id === 'dropbox' || !st.connected || extra[id]?.loading) return;
    extra[id] = { loading: true };
    try {
      if (id === 'drive') extra[id] = { files: await gDriveFiles() };
      else if (id === 'youtube') extra[id] = { channel: await gYoutubeChannel() };
    } catch (e) {
      extra[id] = { error: e };
    }
    if (selected === id) renderDetail();
  }

  async function disconnectApp(id) {
    const app = appById(id);
    const body = id === 'dropbox' ? t('dbx.disconnectB') : t('int.googleDisconnectB', { app: app.name });
    if (!await confirmBox({ title: t('int.disconnectQ', { app: app.name }), body, action: t('dbx.disconnect'), danger: true })) return;
    if (id === 'dropbox') {
      await dbxPost('/disconnect');
      dbx = { configured: true, connected: false, account: null };
    } else {
      await gDisconnect(id);
      if (goog) goog = { ...goog, [id]: { connected: false, account: null } };
    }
    delete extra[id];
    clearLinking(id);
    renderGrids();
    renderDetail();
    toast(t('int.disconnected', { app: app.name }));
  }

  async function loadStatuses() {
    const dbxP = dbxStatus().then((r) => {
      dbx = r && typeof r === 'object' && 'configured' in r ? r
        : { configured: false, connected: false, account: null, fetchError: 'EMPTY_REPLY' };
    }).catch((e) => {
      dbx = { configured: false, connected: false, account: null, fetchError: shownFetchError(e) };
    });
    const googP = gStatus().then((r) => {
      goog = r && typeof r === 'object' && 'configured' in r && 'drive' in r ? r
        : { configured: false, fetchError: 'EMPTY_REPLY', drive: { connected: false, account: null }, youtube: { connected: false, account: null } };
    }).catch((e) => {
      goog = { configured: false, fetchError: shownFetchError(e), drive: { connected: false, account: null }, youtube: { connected: false, account: null } };
    });
    await Promise.allSettled([dbxP, googP]);
    // A resolved status ends any violet "Linking…" state: connected
    // clears it, and ready-but-not-connected means the provider came
    // back without a link (cancelled/failed), so the normal Link
    // button returns instead of a button stuck on "Linking…".
    for (const app of INTEGRATION_APPS) {
      const st = statusOf(app.id);
      if (st.connected || st.phase === 'ready') clearLinking(app.id);
    }
    renderGrids();
    renderDetail();
  }

  renderGrids();
  loadStatuses();
  return root;
}

// Dropbox file browser (unchanged operations: browse/search/upload/
// folder/move/rename/share/download), shown inside the detail panel
// for the linked account. Writes/moves ask first, showing exact paths.
function dropboxBrowser() {
  let path = '';
  let searchText = '';
  const body = h('div.dbx-list');
  const pathEl = h('p.small.muted.ltr', '/');
  const searchInput = h('input', { type: 'search', placeholder: t('dbx.searchPh'), 'aria-label': t('dbx.search') });
  const folderOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

  const fileInput = h('input', { type: 'file', hidden: true, onchange: act(async () => {
    const f = fileInput.files?.[0];
    fileInput.value = '';
    if (!f) return;
    if (f.size > 3 * 1024 * 1024) { toast(t('dbx.toobig'), true); return; }
    const target = joinDbx(path, f.name);
    if (!await confirmBox({ title: t('dbx.upload'), body: t('dbx.uploadTo', { path: target }), action: t('dbx.upload') })) return;
    const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
    await dbxPost('/upload', { path, name: f.name, content: String(dataUrl).split(',')[1] || '' });
    toast(t('dbx.saved'));
    await paint();
  }) });

  async function downloadEntry(en) {
    const dl = await dbxDownload(en.path);
    const bytes = Uint8Array.from(atob(dl.content), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes]));
    const a = h('a', { href: url, download: dl.name || en.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  async function moveEntry(en, renameMode) {
    const entered = await promptBox({
      title: renameMode ? t('dbx.rename') : t('dbx.move'),
      label: t('dbx.destPath'),
      value: renameMode ? en.name : en.path,
      action: renameMode ? t('dbx.rename') : t('dbx.move'),
    });
    if (!entered) return;
    const to = renameMode ? joinDbx(folderOf(en.path), entered) : entered;
    if (to === en.path) return;
    if (!await confirmBox({ title: t('dbx.move'), body: t('dbx.moveConfirm', { from: en.path, to }), action: renameMode ? t('dbx.rename') : t('dbx.move') })) return;
    await dbxPost('/move', { from: en.path, to });
    toast(t('dbx.saved'));
    await paint();
  }
  function entryRow(en) {
    if (en.tag === 'folder') {
      return h('button.btn.quiet.dbx-row', { type: 'button', onclick: act(async () => { path = en.path; searchText = ''; searchInput.value = ''; await paint(); }) }, icon('download'), h('span', en.name), h('span.small.muted', entryMeta(en)));
    }
    return h('div.row.dbx-entry',
      h('span', `${en.name}${entryMeta(en) ? ` (${entryMeta(en)})` : ''}`),
      iconButton('download', t('dbx.download'), act(() => downloadEntry(en))),
      iconButton('edit', t('dbx.rename'), act(() => moveEntry(en, true))),
      iconButton('forward', t('dbx.move'), act(() => moveEntry(en, false))),
      iconButton('share', t('dbx.share'), act(async () => {
        if (!await confirmBox({ title: t('dbx.share'), body: t('dbx.shareConfirm', { path: en.path }), action: t('dbx.share') })) return;
        const r = await dbxPost('/share', { path: en.path });
        if (r.link) {
          let copied = false;
          try { await navigator.clipboard.writeText(r.link); copied = true; } catch { /* fall through to showing the link */ }
          if (copied) toast(t('dbx.linkCopied'));
          else await promptBox({ title: t('dbx.share'), label: t('dbx.destPath'), value: r.link, action: t('act.copy') });
        }
      })));
  }
  async function paint() {
    pathEl.textContent = path || '/';
    let entries = [];
    let oops = null;
    try { entries = searchText ? await dbxSearch(searchText) : await dbxList(path); } catch (e) { oops = e; }
    const rows = (entries || []).map(entryRow);
    body.replaceChildren(...(oops ? [h('p', errText(oops))] : rows.length ? rows : [h('p.muted', t('dbx.empty'))]));
  }
  const searchBtn = h('button.btn', { type: 'button', onclick: act(async () => { searchText = searchInput.value.trim(); await paint(); }) }, icon('search'), ' ', t('dbx.search'));
  searchInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); searchBtn.click(); } });
  const browserEl = h('details', h('summary', icon('dropbox'), ' ', t('dbx.open')),
    h('div.row',
      h('button.btn.quiet', { type: 'button', onclick: act(async () => { searchText = ''; searchInput.value = ''; path = folderOf(path); await paint(); }) }, icon('upload'), ' ', t('dbx.up')),
      h('button.btn.quiet', { type: 'button', onclick: act(async () => {
        const name = await promptBox({ title: t('dbx.newFolder'), label: t('dbx.folderName'), value: '', action: t('dbx.newFolder') });
        if (!name) return;
        const target = joinDbx(path, name);
        if (!await confirmBox({ title: t('dbx.newFolder'), body: t('dbx.folderConfirm', { path: target }), action: t('dbx.newFolder') })) return;
        await dbxPost('/folder', { path: target });
        toast(t('dbx.saved'));
        await paint();
      }) }, icon('plus'), ' ', t('dbx.newFolder')),
      h('button.btn.quiet', { type: 'button', onclick: () => fileInput.click() }, icon('upload'), ' ', t('dbx.upload')),
      fileInput,
      h('span.grow'), searchInput, searchBtn),
    pathEl, body);
  browserEl.addEventListener('toggle', () => { if (browserEl.open) paint(); });
  return browserEl;
}
