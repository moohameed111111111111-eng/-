import { act, autoDir, errText, h, hostOf, icon, iconButton, note, rich, toast } from './ui.js';
import { get, post } from './api.js';
import { t } from './i18n.js';
import { createFile } from './files-store.js';

// The council's own browser as a reusable widget: several tabs, an address
// bar with search, a live view relayed through the app server (most sites
// open and navigate; sites that block bots explain themselves instead of
// showing blank), a page-text reader, history and bookmarks — and one button
// that hands the page to the council, whose own browsing then opens as tabs
// here, in front of you, with its answer below. Used by the #/browser page
// and embedded as a panel inside Work (chat/task pages).

const store = {
  get(k, fallback) { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
};
const getHistory = () => store.get('council.browser.history', []);
const getBookmarks = () => store.get('council.browser.bookmarks', []);
const getPrefMode = () => (store.get('council.browser.mode', 'live') === 'reader' ? 'reader' : 'live');
const setPrefMode = (m) => store.set('council.browser.mode', m);

const normalizeClient = (raw) => {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^(javascript|data|vbscript|file):/i.test(s)) return { kind: 'search', value: s };
  if (/^https?:\/\//i.test(s)) {
    try { return { kind: 'url', value: new URL(s).href }; } catch { return { kind: 'search', value: s }; }
  }
  if (!/\s/.test(s) && /^[^\s]+\.[^\s]{2,}$/.test(s) && !s.startsWith('.')) {
    try { return { kind: 'url', value: new URL(`https://${s}`).href }; } catch { /* search */ }
  }
  return { kind: 'search', value: s };
};

const proxySrc = (url) => `/api/web/proxy?url=${encodeURIComponent(url)}`;

export function createBrowser({ go, query = {} } = {}) {
  let seq = 0;
  const mkTab = () => ({ id: ++seq, title: '', stack: [], idx: -1, mode: getPrefMode(), current: null });
  let tabs = [mkTab()];
  let activeId = tabs[0].id;
  const tab = () => tabs.find((x) => x.id === activeId) || tabs[0];
  const readerCache = new Map();
  let loadToken = 0;
  let loadTimer = null;

  const input = autoDir(h('input', { type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: t('br.placeholder'), 'aria-label': t('br.placeholder'), dir: 'ltr' }));
  // No allow-same-origin: a relayed page runs in its own sandboxed origin and
  // can never reach this app's storage, cookies or keys.
  const frame = h('iframe.browser-frame', { title: t('nav.browser'), sandbox: 'allow-scripts allow-forms allow-popups allow-modals allow-downloads', referrerpolicy: 'no-referrer' });
  const loadBar = h('div.browser-load', { hidden: true }, h('div.browser-load-bar'));
  function showLoad(on) {
    loadBar.hidden = !on;
    clearTimeout(loadTimer);
    if (on) loadTimer = setTimeout(() => { loadBar.hidden = true; }, 25000);
  }
  frame.addEventListener('load', () => showLoad(false));

  const external = h('a.btn.quiet.square', { target: '_blank', rel: 'noopener noreferrer', 'aria-label': t('br.external'), title: t('br.external') }, icon('external'));
  const askBtn = h('button.btn.primary', { type: 'button', hidden: true }, icon('message'), t('br.ask'));
  const savePageBtn = iconButton('folder', t('br.savePage'), () => savePageToWorkspace());
  savePageBtn.hidden = true;
  async function savePageToWorkspace() {
    const c = tab().current;
    if (!c?.text) return;
    const slug = String(c.title || 'page').toLowerCase().replace(/[^a-z0-9\u0600-\u06FF]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'page';
    try {
      await createFile({ name: `${slug}.md`, source: `# ${c.title || c.url || c.value}\n\n${c.url || c.value}\n\n${c.text}`, origin: 'browser' });
      toast(t('file.savedWs'));
    } catch { toast(t('file.saveWsFail'), true); }
  }
  const starBtn = iconButton('star', t('br.bookmark'), () => toggleBookmark());
  const backBtn = iconButton('back', t('br.back'), () => step(-1));
  const fwdBtn = iconButton('forward', t('br.forward'), () => step(1));
  const reloadBtn = iconButton('refresh', t('br.reload'), () => {
    const tb = tab();
    if (tb.current?.kind !== 'url') return;
    if (tb.mode === 'live') { showLoad(true); frame.src = 'about:blank'; setTimeout(() => setFrame(tb.current.value), 40); }
    else loadReader(tb, tb.current.value, true);
  });
  const homeBtn = iconButton('home', t('br.home'), () => goHome());

  const liveTab = h('button.mode-tab', { type: 'button' }, icon('eye'), t('br.live'));
  const readerTab = h('button.mode-tab', { type: 'button' }, icon('clip'), t('br.reader'));
  liveTab.onclick = () => setMode('live');
  readerTab.onclick = () => setMode('reader');

  const homeBox = h('div');
  const searchBox = h('div', { hidden: true });
  const liveBox = h('div', { hidden: true }, frame,
    h('p.muted.small', t('br.liveNote'), ' ', h('button.btn.quiet.small', { type: 'button', onclick: () => setMode('reader') }, t('br.reader'))));
  const readerBox = h('div', { hidden: true });
  const councilBox = h('div.council-panel', { hidden: true });
  const modeTabs = h('div.mode-tabs', liveTab, readerTab);

  const sections = { home: homeBox, search: searchBox, live: liveBox, reader: readerBox };
  function paintModeTabs() {
    liveTab.classList.toggle('active', tab().mode === 'live');
    readerTab.classList.toggle('active', tab().mode === 'reader');
  }
  const showOnly = (name) => {
    for (const [k, el] of Object.entries(sections)) el.hidden = k !== name;
    modeTabs.style.display = (name === 'live' || name === 'reader') ? '' : 'none';
    paintModeTabs();
  };

  // ---------- settings ----------
  const cloudLine = h('p.muted.small', t('br.cloudpcOff'));
  const settingsMenu = h('div.browser-settings-menu', { hidden: true });
  get('/cloudpc/status').then((st) => {
    cloudLine.textContent = st?.configured ? `CloudPC: ${st.provider || ''}` : t('br.cloudpcOff');
  }).catch(() => { cloudLine.textContent = t('br.cloudpcOff'); });
  function paintSettings() {
    const modeNow = getPrefMode();
    const modeBtn = (m, ic) => h('button', {
      type: 'button', class: `btn ${modeNow === m ? 'primary' : 'quiet'}`,
      onclick: () => { setPrefMode(m); tab().mode = m; paintSettings(); applyEntry(tab()); },
    }, icon(ic), t(m === 'live' ? 'br.live' : 'br.reader'));
    settingsMenu.replaceChildren(
      h('div.browser-set-row', h('span', t('br.setDefault')), h('div.row', modeBtn('live', 'eye'), modeBtn('reader', 'clip'))),
      h('div.browser-set-row', h('button.btn.quiet', { type: 'button', onclick: act(async () => { store.set('council.browser.history', []); renderHome(); toast(t('br.cleared')); }) }, icon('history'), t('br.clearHistory'))),
      h('div.browser-set-row', h('button.btn.quiet', { type: 'button', onclick: act(async () => { store.set('council.browser.bookmarks', []); renderHome(); navButtons(); toast(t('br.cleared')); }) }, icon('star'), t('br.clearBookmarks'))),
      cloudLine,
    );
  }
  const settingsBtn = iconButton('settings', t('br.settings'), () => {
    settingsMenu.hidden = !settingsMenu.hidden;
    if (!settingsMenu.hidden) paintSettings();
  });
  const settingsWrap = h('div.browser-settings', settingsBtn, settingsMenu);

  // ---------- tabs ----------
  const tabbar = h('div.browser-tabbar');
  function paintTabs() {
    tabbar.replaceChildren(...tabs.map((tb) => {
      const label = tb.title || (tb.current?.kind === 'url' ? hostOf(tb.current.value) : tb.current?.kind === 'search' ? tb.current.value : t('br.newTab'));
      return h('button.btab' + (tb.id === activeId ? '.active' : ''), { type: 'button', title: label, onclick: () => activate(tb.id) },
        h('span.btab-title', label),
        h('span.btab-close', { role: 'button', 'aria-label': t('br.closeTab'), title: t('br.closeTab'), onclick: (e) => { e.stopPropagation(); closeTab(tb.id); } }, icon('x')));
    }), h('button.btn.quiet.square', { type: 'button', 'aria-label': t('br.newTab'), title: t('br.newTab'), onclick: () => { const tb = mkTab(); tabs.push(tb); activate(tb.id); input.focus(); } }, icon('plus')));
  }
  function activate(id) {
    if (!tabs.some((x) => x.id === id)) return;
    activeId = id;
    loadToken++;
    settingsMenu.hidden = true;
    paintTabs();
    applyEntry(tab());
  }
  function closeTab(id) {
    const at = tabs.findIndex((x) => x.id === id);
    if (at < 0) return;
    const wasActive = tabs[at].id === activeId;
    tabs.splice(at, 1);
    if (!tabs.length) tabs = [mkTab()];
    if (wasActive) activate(tabs[Math.min(at, tabs.length - 1)].id);
    else paintTabs();
  }
  function openInNewTab(url, mode = 'live') {
    const tb = mkTab();
    tb.mode = mode;
    tb.stack = [{ kind: 'url', value: url }];
    tb.idx = 0;
    tabs.push(tb);
    return tb;
  }
  function goHome() {
    const tb = tab();
    tb.stack = []; tb.idx = -1; tb.current = null; tb.title = '';
    loadToken++;
    settingsMenu.hidden = true;
    paintTabs();
    applyEntry(tb);
  }

  // ---------- navigation (per tab) ----------
  function setFrame(url) { showLoad(true); frame.src = proxySrc(url); }
  function setMode(m) {
    const tb = tab();
    tb.mode = m;
    paintModeTabs();
    if (tb.current?.kind !== 'url') return;
    applyEntry(tb);
  }
  function step(d) {
    const tb = tab();
    const next = tb.idx + d;
    if (next < 0 || next >= tb.stack.length) return;
    tb.idx = next;
    applyEntry(tb);
  }
  function navButtons() {
    const tb = tab();
    backBtn.disabled = tb.idx <= 0;
    fwdBtn.disabled = tb.idx >= tb.stack.length - 1;
    starBtn.classList.toggle('bookmarked', !!(tb.current?.kind === 'url' && getBookmarks().some((b) => b.url === tb.current.value)));
  }
  function saveHistory(url, title) {
    const rows = getHistory().filter((x) => x.url !== url);
    rows.unshift({ url, title: title || hostOf(url), at: Date.now() });
    store.set('council.browser.history', rows.slice(0, 40));
  }
  function toggleBookmark() {
    const tb = tab();
    if (tb.current?.kind !== 'url') return;
    const url = tb.current.value;
    const has = getBookmarks().some((b) => b.url === url);
    store.set('council.browser.bookmarks', has ? getBookmarks().filter((b) => b.url !== url) : [{ url, title: tb.title || hostOf(url) }, ...getBookmarks()].slice(0, 60));
    navButtons();
    toast(has ? t('br.unbookmarked') : t('br.bookmarked'));
  }
  function pushEntry(tb, entry) {
    tb.stack = tb.stack.slice(0, tb.idx + 1);
    tb.stack.push(entry);
    tb.idx = tb.stack.length - 1;
  }
  function openUrl(url, { reader = false } = {}) {
    const tb = tab();
    if (reader) tb.mode = 'reader';
    pushEntry(tb, { kind: 'url', value: url });
    applyEntry(tb);
  }
  function navigate(raw) {
    const target = normalizeClient(raw);
    if (!target) return;
    pushEntry(tab(), target);
    applyEntry(tab());
  }
  function applyEntry(tb) {
    const entry = tb.stack[tb.idx] || null;
    tb.current = entry ? { ...entry } : null;
    const active = tb === tab();
    if (active) {
      input.value = entry?.value || '';
      askBtn.hidden = true;
      savePageBtn.hidden = true;
      settingsMenu.hidden = true;
      navButtons();
      paintTabs();
    }
    if (!entry) {
      if (active) { external.removeAttribute('href'); showOnly('home'); }
      return;
    }
    if (entry.kind === 'search') {
      if (active) { external.removeAttribute('href'); showOnly('search'); }
      runSearch(tb, entry.value);
      return;
    }
    saveHistory(entry.value, tb.title);
    if (active) {
      external.href = entry.value;
      if (tb.mode === 'live') { showOnly('live'); setFrame(entry.value); }
      else { showOnly('reader'); loadReader(tb, entry.value); }
    }
  }

  // ---------- search & reader ----------
  async function runSearch(tb, q) {
    const token = ++loadToken;
    const active = () => tb === tab() && token === loadToken;
    if (tb === tab()) { showLoad(true); searchBox.replaceChildren(h('p.state.busy', t('br.searching'))); }
    try {
      const r = await post('/web/search', { query: q }, { timeoutMs: 60000 });
      if (!active()) return;
      showLoad(false);
      const results = r.results || [];
      searchBox.replaceChildren(
        h('h2', t('br.results')),
        results.length ? h('ul.browser-results', results.map((x) => h('li',
          h('button.btn.quiet.browser-result', { type: 'button', onclick: () => openUrl(x.url, { reader: true }) }, h('bdi', x.title || x.url)),
          h('span.muted.small.ltr', hostOf(x.url)),
          x.snippet ? h('p.small.muted', x.snippet) : null))) : h('p.muted', t('br.noResults')));
    } catch (e) {
      if (!active()) return;
      showLoad(false);
      searchBox.replaceChildren(note('bad', 'alert', errText(e), h('div.row', h('button.btn', { type: 'button', onclick: () => runSearch(tb, q) }, t('act.retry')))));
    }
  }

  async function loadReader(tb, url, force = false) {
    const token = ++loadToken;
    const active = () => tb === tab() && token === loadToken;
    if (!force && readerCache.has(url)) { renderReader(tb, { ...readerCache.get(url), url }); return; }
    if (tb === tab()) { showLoad(true); readerBox.replaceChildren(h('p.state.busy', t('br.loading'))); }
    try {
      const r = await post('/web/read', { url }, { timeoutMs: 60000 });
      if (token !== loadToken) return;
      readerCache.set(url, r);
      if (readerCache.size > 20) readerCache.delete(readerCache.keys().next().value);
      renderReader(tb, r);
    } catch (e) {
      if (!active()) return;
      showLoad(false);
      readerBox.replaceChildren(note('bad', 'alert', errText(e),
        h('div.row', h('button.btn', { type: 'button', onclick: () => loadReader(tb, url, true) }, icon('refresh'), t('act.retry')),
          h('a.btn', { href: url, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), t('br.external')))));
    }
  }

  function renderReader(tb, r) {
    const url = r.url || tb.current?.value || '';
    const title = r.title || hostOf(url);
    tb.title = title;
    tb.current = { ...(tb.current || {}), kind: 'url', value: url, url, title, text: r.text || '', links: r.links || [] };
    saveHistory(url, title);
    if (tb !== tab()) return;
    showLoad(false);
    input.value = url;
    external.href = url;
    navButtons();
    paintTabs();
    const paras = String(r.text || '').split(/\n\n+/).filter((x) => x.trim()).slice(0, 300).map((x) => h('p', { dir: 'auto' }, x.trim()));
    const links = (r.links || []).length ? h('details.filepv', h('summary', t('br.links')),
      h('ul.browser-links', r.links.map((l) => h('li', h('button.btn.quiet', { type: 'button', onclick: () => openUrl(l.url, { reader: true }) }, h('bdi', l.text || hostOf(l.url)), h('span.muted.small.ltr', hostOf(l.url))))))) : null;
    readerBox.replaceChildren(
      h('h2', { dir: 'auto' }, title),
      h('p.muted.small.ltr', url),
      h('div.reader-text', paras.length ? paras : h('p.muted', t('br.empty'))),
      links);
    askBtn.hidden = !(tb.current.text || '').trim();
    savePageBtn.hidden = askBtn.hidden;
  }

  // ---------- ask the council — and watch it browse ----------
  function councilPanelClose() {
    councilBox.hidden = true;
    councilBox.replaceChildren();
  }
  function finishCouncil(chatId, reply) {
    showLoad(false);
    const browsed = reply.browsed || [];
    const opened = browsed.filter((p) => !p.failed).map((p) => openInNewTab(p.url));
    councilBox.hidden = false;
    councilBox.replaceChildren(
      h('div.row', h('h3', icon('globe'), ' ', t('br.councilVisited')), h('span.grow'),
        h('button.btn.quiet.square', { type: 'button', 'aria-label': t('side.close'), title: t('side.close'), onclick: councilPanelClose }, icon('x'))),
      browsed.length ? h('div.row', browsed.map((p) => p.failed
        ? h('span.muted.small', `${hostOf(p.url)} · ${t('br.failedOpen')}`)
        : h('button.btn.quiet', { type: 'button', onclick: () => { const nt = openInNewTab(p.url); paintTabs(); activate(nt.id); } }, icon('globe'), h('bdi', p.title || hostOf(p.url))))) : h('p.muted.small', t('br.noneVisited')),
      h('h3', t('br.councilAnswer')),
      h('div.council-answer', rich(reply.content)),
      h('div.row', h('a.btn', { href: `#/c/${chatId}` }, icon('message'), t('br.openChat'))),
    );
    paintTabs();
    if (opened.length) activate(opened[0].id);
  }
  function failCouncil(chatId, code) {
    showLoad(false);
    councilBox.hidden = false;
    councilBox.replaceChildren(
      h('div.row', h('h3', icon('alert'), ' ', t('br.councilAnswer')), h('span.grow'),
        h('button.btn.quiet.square', { type: 'button', 'aria-label': t('side.close'), title: t('side.close'), onclick: councilPanelClose }, icon('x'))),
      note('bad', 'alert', errText(code)),
      chatId ? h('div.row', h('a.btn', { href: `#/c/${chatId}` }, icon('message'), t('br.openChat'))) : null,
    );
  }

  askBtn.onclick = act(async () => {
    const tb = tab();
    const c = tb.current;
    if (!c?.text) return;
    const slug = String(c.title || 'page').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'page';
    councilBox.hidden = false;
    councilBox.replaceChildren(
      h('div.row', h('h3', icon('globe'), ' ', t('br.councilBrowsing')), h('span.grow'),
        h('button.btn.quiet.square', { type: 'button', 'aria-label': t('side.close'), title: t('side.close'), onclick: councilPanelClose }, icon('x'))),
      h('p.state.busy', t('br.councilWait')));
    showLoad(true);
    let v;
    try {
      v = await post('/chats', {
        text: t('br.askText', { title: c.title || hostOf(c.url || c.value), url: c.url || c.value }),
        how: 'chat',
        attachments: [{ name: `${slug}.txt`, type: 'text/plain', size: c.text.length, content: c.text.slice(0, 90000) }],
      }, { timeoutMs: 60000 });
    } catch (e) { failCouncil('', e.code || 'NETWORK'); return; }
    const chatId = v.id;
    let tries = 0;
    const poll = async () => {
      if (!councilBox.isConnected || councilBox.hidden || tries++ > 90) { showLoad(false); return; }
      try {
        const view = await get(`/chats/${chatId}`);
        const reply = [...(view.items || [])].reverse().find((x) => x.type === 'chair');
        if (reply && !view.busy) { finishCouncil(chatId, reply); return; }
        if (!view.busy && view.error && !reply) { failCouncil(chatId, view.error); return; }
      } catch { /* keep watching */ }
      setTimeout(poll, 1500);
    };
    poll();
  });

  // ---------- home ----------
  function linkRow(x, del) {
    return h('li', h('button.btn.quiet.browser-result', { type: 'button', onclick: () => openUrl(x.url) }, h('bdi', x.title || hostOf(x.url))),
      h('span.muted.small.ltr', hostOf(x.url)),
      del ? h('button.btn.quiet.square', { type: 'button', 'aria-label': t('act.delete'), onclick: act(async () => { del(x); renderHome(); }) }, icon('trash')) : null);
  }
  function renderHome() {
    const bookmarks = getBookmarks();
    const history = getHistory();
    const quick = [
      { title: 'Wikipedia', url: 'https://ar.wikipedia.org/wiki/%D8%A7%D9%84%D8%B5%D9%81%D8%AD%D8%A9_%D8%A7%D9%84%D8%B1%D8%A6%D9%8A%D8%B3%D9%8A%D8%A9' },
      { title: 'BBC Arabic', url: 'https://www.bbc.com/arabic' },
      { title: 'Al Jazeera', url: 'https://www.aljazeera.net/' },
    ];
    homeBox.replaceChildren(
      h('section.panel', h('h2', t('br.quick')),
        h('div.row', quick.map((x) => h('button.btn', { type: 'button', onclick: () => openUrl(x.url) }, icon('globe'), x.title)))),
      bookmarks.length ? h('section.panel', h('h2', t('br.bookmarks')), h('ul.browser-list', bookmarks.map((x) => linkRow(x, () => store.set('council.browser.bookmarks', getBookmarks().filter((b) => b.url !== x.url)))))) : null,
      h('section.panel', h('h2', t('br.history')),
        history.length ? h('ul.browser-list', history.map((x) => linkRow(x, () => store.set('council.browser.history', getHistory().filter((b) => b.url !== x.url))))) : h('p.muted', t('br.noHistory'))));
  }

  const form = h('form.browserbar', { onsubmit: (e) => { e.preventDefault(); settingsMenu.hidden = true; navigate(input.value); } },
    backBtn, fwdBtn, reloadBtn, homeBtn,
    h('div.browser-omnibox', h('span', icon('lock')), input),
    h('button.btn.primary', { type: 'submit' }, icon('search'), t('br.go')),
    starBtn, external, savePageBtn, askBtn, settingsWrap);

  renderHome();
  paintTabs();
  showOnly('home');
  navButtons();

  return {
    el: [tabbar, form, loadBar, modeTabs, homeBox, searchBox, liveBox, readerBox, councilBox],
    navigate: (raw) => navigate(raw),
    openUrl: (url, opts) => openUrl(url, opts),
    openNewTab(url, { mode = 'live', activate: actTab = false } = {}) {
      const tb = openInNewTab(url, mode);
      paintTabs();
      if (actTab) activate(tb.id);
      return tb;
    },
    currentPage() {
      const c = tab().current;
      return c?.kind === 'url' ? { url: c.url || c.value, title: c.title || '', text: c.text || '' } : null;
    },
    readyStart() {
      const start = query.url || query.q;
      if (start) navigate(start);
      else input.focus();
    },
  };
}
