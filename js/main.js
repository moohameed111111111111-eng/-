import { act, confirmBox, errText, h, icon, iconButton, link, menu, menuOpen, note, promptBox, toast } from './ui.js';
import { del, get, initTransport, post, put } from './api.js';
import { lang, setLang, t } from './i18n.js';
import chat, { oldSession, oldTask, start as home } from './views/chat.js';
import ais, { join } from './views/ais.js';
import debate from './views/debate.js';
import { decision, decisions } from './views/decisions.js';
import members from './views/members.js';
import providers from './views/providers.js';
import integrationsPage from './views/integrations.js';
import charactersPage from './views/characters.js';
import filesPage from './views/files.js';
import monitor from './views/monitor.js';
import browser from './views/browser.js';
import { nf, settings } from './views/settings.js';

const ROUTES = [
  [/^\/?$/, home, 'home'], [/^\/c\/([\w-]+)$/, chat, 'chat'],
  [/^\/decisions$/, decisions, 'decisions'], [/^\/decisions\/([\w-]+)$/, decision, 'decisions'], [/^\/debate$/, debate, 'decisions'],
  [/^\/ais$/, ais, 'ais'], [/^\/browser$/, browser, 'browser'], [/^\/join\/([\w-]+)$/, join, 'ais'],
  [/^\/members$/, members, 'members'], [/^\/api$/, providers, 'api'], [/^\/integrations$/, integrationsPage, 'integrations'], [/^\/characters$/, charactersPage, 'characters'], [/^\/files$/, filesPage, 'files'], [/^\/monitor$/, monitor, 'monitor'], [/^\/settings$/, settings, 'settings'],
  [/^\/meetings\/([\w-]+)$/, oldSession], [/^\/chair\/([\w-]+)$/, oldTask], [/^\/new(?:\/([\w-]+))?$/, oldTask], [/^\/(?:meetings|history|more)$/, oldTask],
];
const SETUP = ['settings', 'members', 'api', 'integrations', 'monitor'];
const phone = matchMedia('(max-width: 960px)');

const root = document.getElementById('app');
let boot; let shellEl; let side; let page; let bar; let conn; let list; let search; let offlineNote;
let turn = 0; let cleanups = []; let chats = []; let listTimer; let listTurn = 0;
const go = (hash) => { if (location.hash === hash) render(); else location.hash = hash; };
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } } };
// ---- new: pinned chats & keyboard shortcuts ----
const getPins = () => { try { return JSON.parse(store.get('council.pins') || '[]'); } catch { return []; } };
const setPins = (ids) => store.set('council.pins', JSON.stringify(ids));
const togglePin = (id) => { const p = getPins(); const i = p.indexOf(id); if (i >= 0) p.splice(i, 1); else p.unshift(id); setPins(p); return p; };

function paintTheme(theme) {
  const light = theme === 'light' || (theme === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  document.querySelector('meta[name=theme-color]').content = light ? '#f6f6fa' : '#0a0a11';
}
const remember = (s) => store.set('council.ui', JSON.stringify({ language: s.language, theme: s.theme }));
function applySettings(s) {
  const relabel = s.language !== lang();
  boot.settings = s; remember(s); paintTheme(s.theme); setLang(s.language);
  if (relabel) shell();
  render();
}

function connText() {
  const on = boot.members.filter((m) => m.enabled); const ok = on.filter((m) => !m.blocker).length;
  conn.className = `state conn ${ok ? 'ok' : 'warn'}`;
  conn.textContent = ok ? t('conn.some', { n: ok, max: on.length }) : t(on.some((m) => /^QUOTA/.test(m.blocker)) ? 'conn.quota' : 'conn.none');
}
async function refreshBoot() { try { boot = await get('/bootstrap'); connText(); } catch { /* the page itself reports failures */ } }

// ---- the side: past conversations -------------------------------------------------------------
const currentChat = () => /^#\/c\/([\w-]+)/.exec(location.hash)?.[1];

async function refreshSide() {
  clearTimeout(listTimer);
  const mine = ++listTurn;
  let rows;
  try { rows = await get(`/chats?${new URLSearchParams({ q: search.value.trim() })}`); } catch { return; }
  if (mine !== listTurn) return;
  chats = rows; paintList();
  if (chats.some((c) => c.state === 'busy')) listTimer = setTimeout(refreshSide, 4000);
}

function paintList() {
  if (menuOpen()) { clearTimeout(listTimer); listTimer = setTimeout(refreshSide, 1500); return; }
  const day = (ms) => new Date(ms).setHours(0, 0, 0, 0);
  const today = day(Date.now());
  const age = (ms) => { const d = Math.round((today - day(ms)) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 7 ? 'week' : d < 30 ? 'month' : 'older'; };
  const pins = getPins();
  // ---- new: separate pinned chats ----
  const pinned = chats.filter((c) => pins.includes(c.id));
  const unpinned = chats.filter((c) => !pins.includes(c.id));
  const groups = new Map();
  for (const c of unpinned) { const k = age(c.updated_at); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
  const focused = document.activeElement?.closest?.('.chats a')?.getAttribute('href');
  list.replaceChildren(...(chats.length ? [
    ...(pinned.length > 0 ? [h('p.group', { id: 'g-pinned' }, t('chat.pin.section')), h('ul', { 'aria-labelledby': 'g-pinned' }, pinned.map(chatRow))] : []),
    ...groups.size > 0 ? [...groups].flatMap(([k, rows]) => [h('p.group', { id: `g-${k}` }, t(`when.${k}`)), h('ul', { 'aria-labelledby': `g-${k}` }, rows.map(chatRow))]) : [],
  ] : [h('p.none', t(search.value.trim() ? 'chat.nomatch' : 'chat.none'))]));
  if (focused) list.querySelector(`a[href="${focused}"]`)?.focus();
}

function chatRow(c) {
  const here = c.id === currentChat();
  const pins = getPins();
  const isPinned = pins.includes(c.id);
  // ---- new: pin button ----
  const pinBtn = h('button.pin-btn', { type: 'button', title: isPinned ? t('act.unpin') : t('act.pin'), 'aria-label': isPinned ? t('act.unpin') : t('act.pin'), class: isPinned ? 'active' : '', onclick: act(async () => { togglePin(c.id); refreshSide(); }) }, h('span', { style: 'font-size:.8rem' }, isPinned ? '📌' : '📍'));
  const more = iconButton('more', `${t('chat.menu')}: ${c.title}`, () => menu(more, t('chat.menu'), [
    { icon: 'pin', label: isPinned ? t('act.unpin') : t('act.pin'), run: act(async () => { togglePin(c.id); refreshSide(); }) },
    { icon: 'edit', label: t('chat.rename'), run: act(async () => {
      const title = await promptBox({ title: t('chat.rename'), label: t('chat.name'), value: c.title, action: t('act.save') });
      if (!title) return;
      await put(`/chats/${c.id}`, { title }); refreshSide(); if (here) render();
    }) },
    { icon: 'trash', label: t('act.delete'), danger: true, run: act(async () => {
      if (!await confirmBox({ title: t('chat.del.q'), body: t('chat.del.b'), action: t('act.delete'), danger: true })) return;
      await del(`/chats/${c.id}`); const p = getPins().filter((x) => x !== c.id); setPins(p); refreshSide(); if (here) go('#/');
    }) },
  ]), { 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  return h('li', { class: [here ? 'here' : '', isPinned ? 'pinned' : ''].filter(Boolean).join(' ') },
    h('a', { href: `#/c/${c.id}`, title: c.title, 'aria-current': here ? 'page' : null }, c.state && h('span.state', { class: c.state === 'busy' ? 'busy' : 'warn' }, h('span.sr', t(`chat.${c.state}`))), h('bdi', c.title)), pinBtn, more);
}

// On a computer the side stays where the user left it. On a phone it opens over the page and closes after a choice.
function setSide(open, { focus = false } = {}) {
  shellEl.dataset.side = open ? 'open' : 'closed';
  if (!phone.matches) store.set('council.side', open ? 'open' : 'closed');
  shellEl.querySelector('.main').inert = open && phone.matches;
  if (focus) (open ? side.querySelector('.new') : shellEl.querySelector('.opener')).focus();
}
const restSide = () => setSide(!phone.matches && store.get('council.side') !== 'closed');

function shell() {
  const dark = () => document.documentElement.dataset.theme === 'dark';
  const theme = iconButton(dark() ? 'sun' : 'moon', t('act.theme'), act(async () => {
    const s = await put('/settings', { theme: dark() ? 'light' : 'dark' });
    boot.settings = s; remember(s); paintTheme(s.theme); theme.replaceChildren(icon(dark() ? 'sun' : 'moon')); if (location.hash === '#/settings') render();
  }), { id: 'theme' });
  const language = h('button.btn.quiet', { type: 'button', id: 'lang', lang: lang() === 'ar' ? 'en' : 'ar', onclick: act(async () => applySettings(await put('/settings', { language: lang() === 'ar' ? 'en' : 'ar' }))) }, t('act.lang'));
  const nav = (k, href, i, text) => h('a.nav', { href, 'data-nav': k }, icon(i), text);
  let timer;
  search = h('input', { type: 'search', maxlength: 100, placeholder: t('chat.search'), 'aria-label': t('chat.search'), oninput: () => { clearTimeout(timer); timer = setTimeout(refreshSide, 200); } });
  list = h('div.chats');
  conn = h('a.state', { href: '#/api' });
  page = h('main.page', { id: 'page' }); bar = h('div.bar');
  offlineNote = h('p.offline', { role: 'status', hidden: true });
  side = h('nav.side', { id: 'side', 'aria-label': t('chat.side') },
    h('div.side-head', h('a.brand', { href: '#/', 'aria-label': 'AI Council' }, h('span.brand-mark', h('img', { src: '/icons/icon.svg', alt: '', width: 25, height: 25 })), h('b', 'AI Council')), iconButton('panel', t('side.close'), () => setSide(false, { focus: true }), { class: 'closer' })),
    h('a.nav.new', { href: '#/', 'data-nav': 'home' }, icon('compose'), t('chat.new')),
    h('p.group.side-label', t('nav.workspace')),
    nav('ais', '#/ais', 'bot', t('nav.ais')),
    nav('browser', '#/browser', 'globe', t('nav.browser')),
    nav('decisions', '#/decisions', 'decisions', t('nav.decisions')),
    nav('characters', '#/characters', 'faces', t('nav.characters')),
    nav('files', '#/files', 'folder', t('nav.files')),
    h('div.find', icon('search'), search),
    list,
    h('div.side-foot', h('p.group.side-label', t('nav.setup')), nav('integrations', '#/integrations', 'apps', t('nav.integrations')), conn, h('div.row', nav('settings', '#/settings', 'settings', t('nav.settings')), theme, language)));
  shellEl = h('div.shell',
    side, h('div.veil', { onclick: () => setSide(false) }),
    h('div.main',
      h('header.top', iconButton('menu', t('side.open'), () => setSide(true, { focus: true }), { class: 'opener', 'aria-controls': 'side' }), bar, h('a.btn.quiet.square.renew', { href: '#/', 'aria-label': t('chat.new'), title: t('chat.new') }, icon('compose'))),
      offlineNote, page));
  root.replaceChildren(shellEl);
  connText(); restSide(); refreshSide();
}

// ---- pages --------------------------------------------------------------------------------------
async function render() {
  const mine = ++turn;
  cleanups.forEach((f) => f()); cleanups = [];
  const [path, qs = ''] = location.hash.replace(/^#/, '').split('?');
  const hit = ROUTES.find(([re]) => re.test(path || '/'));
  const nav = hit?.[2];
  const moved = page.dataset.path !== path; page.dataset.path = path;
  const every = (ms, fn) => {
    let on = true; let timer;
    const tick = async () => { if (!on) return; if (!document.hidden) { try { await fn(); offline(false); } catch (e) { if (e.code === 'SERVER_OFFLINE') offline(true); } } if (on) timer = setTimeout(tick, ms); };
    timer = setTimeout(tick, ms);
    const stop = () => { on = false; clearTimeout(timer); };
    if (mine === turn) cleanups.push(stop); else stop();
    return stop;
  };
  if (phone.matches) setSide(false);
  page.setAttribute('aria-busy', 'true');
  let view;
  try {
    view = hit ? await hit[1]({ id: (path || '/').match(hit[0])[1], query: Object.fromEntries(new URLSearchParams(qs)), go, every, reload: render, boot, refreshBoot, refreshSide, applySettings }) : nf();
  } catch (e) {
    if (e.code === 'LOGIN_REQUIRED') { start(); return; }
    if (!e.code) console.error(e);
    view = { title: 'AI Council', el: [h('h1.sr', { tabindex: '-1' }, 'AI Council'), note('bad', 'alert', errText(e), h('div.row', h('button.btn', { onclick: render }, t('act.retry')), link('#/', t('chat.new'), 'btn quiet')))] };
  }
  if (mine !== turn) return;
  page.removeAttribute('aria-busy');
  page.className = `page ${view.kind || ''}`.trim();
  bar.replaceChildren(...(view.bar || []).filter(Boolean));
  page.replaceChildren(...[SETUP.includes(nav) && h('nav.subnav', { 'aria-label': t('nav.settings') }, SETUP.map((k) => h('a', { href: `#/${k}`, 'aria-current': k === nav ? 'page' : null }, t(k === 'settings' ? 'nav.general' : `nav.${k}`)))), ...view.el.flat()].filter(Boolean));
  document.title = view.title === 'AI Council' ? view.title : `${view.title} · AI Council`;
  for (const n of side.querySelectorAll('[data-nav]')) if (n.dataset.nav === (SETUP.includes(nav) && nav !== 'integrations' ? 'settings' : nav)) n.setAttribute('aria-current', 'page'); else n.removeAttribute('aria-current');
  paintList();
  if (view.leave) cleanups.push(view.leave);
  if (moved) {
    scrollTo(0, 0);
    if (document.activeElement !== document.body || page.dataset.seen) shellEl.querySelector('h1')?.focus({ preventScroll: true });
    page.dataset.seen = '1';
  }
  view.ready?.();
  refreshBoot();
}

function offline(on) { if (offlineNote.hidden === on) { offlineNote.hidden = !on; offlineNote.textContent = on ? t('conn.offline') : ''; } }

async function start() {
  try {
    await initTransport();
    boot = await get('/bootstrap');
  } catch (e) {
    console.error(e);
    root.replaceChildren(h('main.login', h('div.panel', h('h1', 'AI Council'), h('p', errText(e)), h('button.btn.primary', { onclick: start }, t('act.retry')))));
    return;
  }
  setLang(boot.settings.language); remember(boot.settings); paintTheme(boot.settings.theme);
  shell(); render();
  // Keys the owner added to the site since the last visit are connected now.
  if (boot.shared?.on && !location.hash.startsWith('#/join/')) post('/shared/sync').then(async (r) => { if (!r.changed) return; await refreshBoot(); if (/^(#\/?|#\/ais)?$/.test(location.hash)) render(); }).catch(() => {});
  else if (boot.shared && document.querySelector('meta[name=council-host]')?.content === 'browser') {
    // Open access on the web site: the server keeps the owner's keys in its environment and
    // api/ai.mjs needs no code, so connect them automatically instead of asking for a code.
    post('/shared', { code: 'OPENACCESS-000001' }).then(async (r) => { if (!r.on) return; await refreshBoot(); if (/^(#\/?|#\/ais)?$/.test(location.hash)) render(); }).catch(() => {});
  }
}

addEventListener('hashchange', render);
addEventListener('keydown', (e) => {
  // ---- new: keyboard shortcuts ----
  const tag = document.activeElement?.tagName;
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable;
  if (e.key === 'Escape') {
    if (phone.matches && shellEl?.dataset.side === 'open' && !document.querySelector('dialog[open]')) setSide(false, { focus: true });
    return;
  }
  if (inInput) return;
  if ((e.ctrlKey || e.metaKey) && e.key === 'n') { e.preventDefault(); go('#/'); return; }
  if (e.key === '/' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); document.querySelector('#say')?.focus(); return; }
  if (e.key === '[' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setSide(true, { focus: true }); return; }
});
phone.addEventListener('change', () => { if (shellEl) restSide(); });
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (boot?.settings.theme === 'system') paintTheme('system'); });
addEventListener('unhandledrejection', (e) => { console.error(e.reason); toast(errText(e.reason), true); });
addEventListener('council-unsaved', () => toast(t('code.UNSAVED'), true));
start();
