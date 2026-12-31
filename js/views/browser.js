import { act, autoDir, errText, h, hostOf, icon, iconButton, note, toast } from '../ui.js';
import { post } from '../api.js';
import { t } from '../i18n.js';
import { head } from './common.js';

// The council's own browser, on their home screen: type an address or words to
// search, watch the live page, or switch to reader mode — the page's text then
// goes to the council as a file in a chat, ready to discuss.

const store = {
  get(k, fallback) { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
};
const getHistory = () => store.get('council.browser.history', []);
const getBookmarks = () => store.get('council.browser.bookmarks', []);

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

export default function browser({ go, query = {} }) {
  let stack = []; let idx = -1;
  let mode = 'live'; // 'live' iframe, or 'reader' extracted text
  let current = null; // { kind:'url'|'search', value, url?, title?, text?, links? }
  let loadToken = 0;
  const readerCache = new Map();

  const input = autoDir(h('input', { type: 'text', inputmode: 'url', autocomplete: 'off', spellcheck: 'false', placeholder: t('br.placeholder'), 'aria-label': t('br.placeholder'), dir: 'ltr' }));
  const frame = h('iframe.browser-frame', { title: t('nav.browser'), sandbox: 'allow-scripts allow-same-origin allow-popups allow-forms', referrerpolicy: 'no-referrer' });
  const external = h('a.btn.quiet.square', { target: '_blank', rel: 'noopener noreferrer', 'aria-label': t('br.external'), title: t('br.external') }, icon('external'));
  const askBtn = h('button.btn.primary', { type: 'button', hidden: true }, icon('message'), t('br.ask'));
  const starBtn = iconButton('star', t('br.bookmark'), () => toggleBookmark());
  const backBtn = iconButton('back', t('br.back'), () => step(-1));
  const fwdBtn = iconButton('forward', t('br.forward'), () => step(1));
  const reloadBtn = iconButton('refresh', t('br.reload'), () => { if (current?.kind === 'url') mode === 'live' ? setFrame(current.url) : loadReader(current.url, true); });
  const liveTab = h('button.mode-tab', { type: 'button' }, icon('eye'), t('br.live'));
  const readerTab = h('button.mode-tab', { type: 'button' }, icon('clip'), t('br.reader'));
  liveTab.onclick = () => setMode('live');
  readerTab.onclick = () => setMode('reader');

  const homeBox = h('div');
  const searchBox = h('div', { hidden: true });
  const liveBox = h('div', { hidden: true }, frame,
    h('p.muted.small', t('br.liveNote'), ' ', h('button.btn.quiet.small', { type: 'button', onclick: () => setMode('reader') }, t('br.reader'))));
  const readerBox = h('div', { hidden: true });
  const tabs = h('div.mode-tabs', liveTab, readerTab);

  const sections = { home: homeBox, search: searchBox, live: liveBox, reader: readerBox };
  const showOnly = (name) => {
    for (const [k, el] of Object.entries(sections)) el.hidden = k !== name;
    tabs.style.display = (name === 'live' || name === 'reader') ? '' : 'none';
    liveTab.classList.toggle('active', mode === 'live' && (name === 'live' || name === 'reader'));
    readerTab.classList.toggle('active', mode === 'reader' && (name === 'live' || name === 'reader'));
  };

  function setFrame(url) { frame.src = url; }
  function setMode(m) {
    mode = m;
    if (current?.kind !== 'url') return;
    if (m === 'live') { showOnly('live'); setFrame(current.url); }
    else { showOnly('reader'); loadReader(current.url); }
  }
  function step(d) {
    const next = idx + d;
    if (next < 0 || next >= stack.length) return;
    idx = next;
    apply(stack[idx]);
  }
  function navButtons() {
    backBtn.disabled = idx <= 0;
    fwdBtn.disabled = idx >= stack.length - 1;
    starBtn.classList.toggle('bookmarked', !!(current?.url && getBookmarks().some((b) => b.url === current.url)));
  }

  function saveHistory(url, title) {
    const rows = getHistory().filter((x) => x.url !== url);
    rows.unshift({ url, title: title || hostOf(url), at: Date.now() });
    store.set('council.browser.history', rows.slice(0, 40));
  }
  function toggleBookmark() {
    if (!current?.url) return;
    const olds = getBookmarks();
    const has = olds.some((b) => b.url === current.url);
    store.set('council.browser.bookmarks', has ? olds.filter((b) => b.url !== current.url) : [{ url: current.url, title: current.title || hostOf(current.url) }, ...olds].slice(0, 60));
    navButtons();
    toast(has ? t('br.unbookmarked') : t('br.bookmarked'));
  }

  function openUrl(url, { reader = false, push = true } = {}) {
    const target = { kind: 'url', value: url };
    if (push) { stack = stack.slice(0, idx + 1); stack.push(target); idx = stack.length - 1; }
    if (reader) mode = 'reader';
    apply(target);
  }
  function navigate(raw) {
    const target = normalizeClient(raw);
    if (!target) return;
    stack = stack.slice(0, idx + 1); stack.push(target); idx = stack.length - 1;
    apply(target);
  }
  function apply(target) {
    navButtons();
    askBtn.hidden = true;
    if (target.kind === 'search') {
      current = { ...target };
      input.value = target.value;
      external.removeAttribute('href');
      showOnly('search');
      runSearch(target.value);
      return;
    }
    const url = target.value;
    current = { kind: 'url', value: url, url };
    input.value = url;
    external.href = url;
    saveHistory(url, current.title);
    navButtons();
    setMode(mode);
  }

  async function runSearch(q) {
    const token = ++loadToken;
    searchBox.replaceChildren(h('p.state.busy', t('br.searching')));
    try {
      const r = await post('/web/search', { query: q }, { timeoutMs: 60000 });
      if (token !== loadToken) return;
      const results = r.results || [];
      searchBox.replaceChildren(
        h('h2', t('br.results')),
        results.length ? h('ul.browser-results', results.map((x) => h('li',
          h('button.btn.quiet.browser-result', { type: 'button', onclick: () => openUrl(x.url, { reader: true }) }, h('bdi', x.title || x.url)),
          h('span.muted.small.ltr', hostOf(x.url)),
          x.snippet ? h('p.small.muted', x.snippet) : null))) : h('p.muted', t('br.noResults')));
    } catch (e) {
      if (token !== loadToken) return;
      searchBox.replaceChildren(note('bad', 'alert', errText(e), h('div.row', h('button.btn', { type: 'button', onclick: () => runSearch(q) }, t('act.retry')))));
    }
  }

  async function loadReader(url, force = false) {
    const token = ++loadToken;
    if (!force && readerCache.has(url)) { renderReader({ ...readerCache.get(url), url }); return; }
    readerBox.replaceChildren(h('p.state.busy', t('br.loading')));
    try {
      const r = await post('/web/read', { url }, { timeoutMs: 60000 });
      if (token !== loadToken) return;
      readerCache.set(url, r);
      if (readerCache.size > 20) readerCache.delete(readerCache.keys().next().value);
      renderReader(r);
    } catch (e) {
      if (token !== loadToken) return;
      readerBox.replaceChildren(note('bad', 'alert', errText(e),
        h('div.row', h('button.btn', { type: 'button', onclick: () => loadReader(url, true) }, icon('refresh'), t('act.retry')),
          h('a.btn', { href: url, target: '_blank', rel: 'noopener noreferrer' }, icon('external'), t('br.external')))));
    }
  }

  function renderReader(r) {
    const url = r.url || current?.url || '';
    const title = r.title || hostOf(url);
    current = { ...current, url, value: url, title, text: r.text || '', links: r.links || [] };
    input.value = url;
    external.href = url;
    saveHistory(url, title);
    navButtons();
    const paras = String(r.text || '').split(/\n\n+/).filter((x) => x.trim()).slice(0, 300).map((x) => h('p', { dir: 'auto' }, x.trim()));
    const links = (r.links || []).length ? h('details.filepv', h('summary', t('br.links')),
      h('ul.browser-links', r.links.map((l) => h('li', h('button.btn.quiet', { type: 'button', onclick: () => openUrl(l.url, { reader: true }) }, h('bdi', l.text || hostOf(l.url)), h('span.muted.small.ltr', hostOf(l.url))))))) : null;
    readerBox.replaceChildren(
      h('h2', { dir: 'auto' }, title),
      h('p.muted.small.ltr', url),
      h('div.reader-text', paras.length ? paras : h('p.muted', t('br.empty'))),
      links);
    askBtn.hidden = !(current.text || '').trim();
  }

  askBtn.onclick = act(async () => {
    if (!current?.text) return;
    const slug = String(current.title || 'page').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'page';
    const v = await post('/chats', {
      text: t('br.askText', { title: current.title || hostOf(current.url), url: current.url }),
      how: 'chat',
      attachments: [{ name: `${slug}.txt`, type: 'text/plain', size: current.text.length, content: current.text.slice(0, 90000) }],
    }, { timeoutMs: 60000 });
    go(`#/c/${v.id}`);
  });

  function linkRow(x, del) {
    return h('li', h('button.btn.quiet.browser-result', { type: 'button', onclick: () => openUrl(x.url, { reader: true }) }, h('bdi', x.title || hostOf(x.url))),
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
        h('div.row', quick.map((x) => h('button.btn', { type: 'button', onclick: () => openUrl(x.url, { reader: true }) }, icon('globe'), x.title)))),
      bookmarks.length ? h('section.panel', h('h2', t('br.bookmarks')), h('ul.browser-list', bookmarks.map((x) => linkRow(x, () => store.set('council.browser.bookmarks', getBookmarks().filter((b) => b.url !== x.url)))))) : null,
      h('section.panel', h('h2', t('br.history')),
        history.length ? h('ul.browser-list', history.map((x) => linkRow(x, () => store.set('council.browser.history', getHistory().filter((b) => b.url !== x.url))))) : h('p.muted', t('br.noHistory'))));
  }

  const form = h('form.browserbar', { onsubmit: (e) => { e.preventDefault(); navigate(input.value); } },
    backBtn, fwdBtn, reloadBtn,
    h('div.browser-omnibox', h('span', icon('lock')), input),
    h('button.btn.primary', { type: 'submit' }, icon('search'), t('br.go')),
    starBtn, external, askBtn);

  renderHome();
  showOnly('home');
  navButtons();

  return {
    title: t('nav.browser'), kind: 'browser',
    el: [head(t('nav.browser'), t('br.sub')), form, tabs, homeBox, searchBox, liveBox, readerBox],
    ready: () => {
      const start = query.url || query.q;
      if (start) { if (query.url) mode = 'reader'; navigate(start); }
      else input.focus();
    },
  };
}
