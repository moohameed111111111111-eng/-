import { ICONS } from './icons.js';
import { lang, t } from './i18n.js';
import { fileNameOf, isPage, mimeOf } from './files.js';
import { buildFile } from './make-file.js';

// A page is shown by preview.html, which has its own, looser policy; this frame has no access to the council.
function previewFrame(name, body) {
  const frame = h('iframe', { title: name, sandbox: 'allow-scripts', src: '/preview.html', loading: 'lazy' });
  const send = (e) => {
    if (e.source !== frame.contentWindow || e.data?.ready !== true) return;
    window.removeEventListener('message', send);
    frame.contentWindow.postMessage({ html: body }, '*');
  };
  window.addEventListener('message', send);
  return frame;
}

// A file the reply wrote: a card with a preview (pages run sandboxed, with no access to the app) and a download.
// Binary formats (docx, pdf, xlsx, apk, ...) are built into real file bytes first.
export function fileCard(name, body) {
  const link = h('a.btn.quiet', icon('download'), t('file.download'));
  const size = h('span.muted.small', t('file.making'));
  const preview = h('details.filepv');
  preview.append(h('summary', t('file.preview')));
  preview.addEventListener('toggle', () => {
    if (!preview.open || preview.childElementCount > 1) return;
    preview.append(isPage(name)
      ? previewFrame(name, body)
      : h('pre', { dir: 'ltr', tabindex: '0' }, h('code', body)));
  });
  (async () => {
    try {
      const built = await buildFile(name, body);
      const bytes = built?.bytes ?? new TextEncoder().encode(body);
      const url = URL.createObjectURL(new Blob([bytes], { type: built?.mime || `${mimeOf(name)};charset=utf-8` }));
      link.href = url;
      link.download = name;
      size.textContent = `${bytes.length.toLocaleString()} ${t('file.bytes')}`;
      link.addEventListener('click', () => setTimeout(() => URL.revokeObjectURL(url), 4000), { once: true });
    } catch { size.textContent = ''; }
  })();
  const saveWs = h('button.btn.quiet', { type: 'button', onclick: async () => {
    try { await createFile({ name, source: body, origin: 'chat' }); toast(t('file.savedWs')); }
    catch { toast(t('file.saveWsFail'), true); }
  } }, icon('folder'), t('file.saveWs'));
  return h('figure.file', h('figcaption', h('strong', name), ' ', size),
    h('div.filebar', link, saveWs), preview);
}

// h('div.panel', { onclick }, 'text', node, [nodes]) — text is always inserted as text, never as HTML.
export function h(spec, props, ...kids) {
  const [tag, ...cls] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  if (props && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = `${el.className} ${v}`.trim();
    else if (k === 'value') el.value = v;
    else if (k === 'style') { if (typeof v === 'string') el.style.cssText = v; else Object.assign(el.style, v); }
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(4).filter((x) => x != null && x !== false && x !== ''));
  if (props && 'value' in props && tag === 'select') el.value = props.value;
  return el;
}

export function icon(name, cls = '') {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', `icon ${cls}`);
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = ICONS[name] || ''; // static icon paths shipped with the app
  return s;
}

// Member avatar: returns an <img> for plush bear avatars, falls back to SVG icon.
export function avatar(member) {
  if (member?.avatar) {
    const img = document.createElement('img');
    img.src = `/avatars/${member.avatar}.png`;
    img.alt = nameOf(member);
    img.className = 'avatar';
    img.draggable = false;
    return img;
  }
  return icon(member?.role_key === 'ai' ? 'bot' : member?.role_key || 'bot');
}

const loc = () => (lang() === 'ar' ? 'ar-u-nu-latn' : 'en-GB');
export const fmt = {
  date: (ms) => (ms ? new Intl.DateTimeFormat(loc(), { day: 'numeric', month: 'long', year: 'numeric' }).format(ms) : '—'),
  time: (ms) => (ms ? new Intl.DateTimeFormat(loc(), { hour: '2-digit', minute: '2-digit' }).format(ms) : '—'),
  dateTime: (ms) => (ms ? new Intl.DateTimeFormat(loc(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(ms) : '—'),
  num: (n) => (n == null ? '—' : new Intl.NumberFormat(loc()).format(n)),
  secs: (ms) => (ms == null ? '—' : `${(ms / 1000).toFixed(1)} ${t('unit.s')}`),
};

export const nameOf = (m) => (m ? (lang() === 'ar' ? m.name_ar : m.name_en) : '—');
export const briefOf = (m) => (lang() === 'ar' ? m.brief_ar : m.brief_en);

// Text from a session keeps its own direction, whichever language the interface is in.
export const said = (text) => h('bdi', text);
export const dirOf = (language) => ({ lang: language, dir: language === 'ar' ? 'rtl' : 'ltr' });

// Typed text sets the direction; an empty box follows the interface.
export function autoDir(el) {
  const set = () => { el.dir = el.value.trim() ? 'auto' : document.documentElement.dir; };
  el.addEventListener('input', set); set();
  return el;
}

// [S2] in a member's text becomes a link to source 2 of that session. A number that no source has is marked, not hidden.
const CITE = /[[【(（]\s*(S\d+(?:\s*[,،;؛]\s*S\d+)*)\s*[\]】)）]/g;
export function cited(text, sources = []) {
  const s = String(text ?? ''); const out = []; let at = 0;
  for (const m of s.matchAll(CITE)) {
    out.push(s.slice(at, m.index).replace(/ $/, ''));
    for (const n of m[1].match(/\d+/g)) {
      const src = sources.find((x) => x.number === Number(n));
      out.push(src ? h('a.cite', { href: src.url, target: '_blank', rel: 'noopener noreferrer', title: sourceName(src), 'aria-label': `S${n}: ${sourceName(src)}` }, `S${n}`) : h('span.cite.bad', { title: t('ws.badref') }, `S${n}؟`));
    }
    at = m.index + m[0].length;
  }
  out.push(s.slice(at));
  return out;
}
// Simple Markdown from a member's text, built as nodes: headings, lists, tables, code, bold. HTML in it stays plain text.
export function rich(text, sources = []) {
  const inline = (s) => String(s).split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g).filter(Boolean).flatMap((x) => {
    if (x.length > 2 && x.startsWith('`')) return h('code', x.slice(1, -1));
    if (x.length > 4 && x.startsWith('**')) return h('strong', cited(x.slice(2, -2), sources));
    const a = /^\[([^\]]+)\]\((https?:[^)]+)\)$/.exec(x);
    return a ? ext(a[2], a[1]) : cited(x, sources);
  });
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  const lines = String(text ?? '').replace(/\r/g, '').split('\n');
  const out = []; let i = 0;
  const ITEM = /^(\s*)(?:[-*•+]|(\d+)[.)])\s+(.*)$/; const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const starts = (l, next) => !l.trim() || /^\s*(```|#{1,6}\s|>)/.test(l) || ITEM.test(l) || /^\s*(-{3,}|\*{3,})\s*$/.test(l) || (l.includes('|') && RULE.test(next || ''));
  const lists = (base) => {
    const m0 = ITEM.exec(lines[i]); const list = h(m0[2] ? 'ol' : 'ul', { start: m0[2] && m0[2] !== '1' ? m0[2] : null });
    while (i < lines.length) {
      const m = ITEM.exec(lines[i]);
      if (!m) { if (!lines[i].trim() && ITEM.exec(lines[i + 1] || '')?.[1].length >= base) { i++; continue; } if (/^\s{2,}\S/.test(lines[i]) && list.lastChild) { list.lastChild.append(' ', ...inline(lines[i].trim())); i++; continue; } break; }
      if (m[1].length < base || (m[1].length <= base + 1 && !!m[2] !== !!m0[2])) break;
      if (m[1].length > base + 1 && list.lastChild) { list.lastChild.append(lists(m[1].length)); continue; }
      list.append(h('li', inline(m[3].replace(/^\[([ xX])\]\s+/, (_, c) => (c === ' ' ? '☐ ' : '☑ '))))); i++;
    }
    return list;
  };
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    if (/^\s*```/.test(l)) {
      const info = l.replace(/^\s*```/, ''); const code = []; i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      i++; const file = fileNameOf(info);
      out.push(file ? fileCard(file, code.join('\n')) : h('pre', { dir: 'ltr', tabindex: '0' }, h('code', code.join('\n')))); continue;
    }
    const head = /^\s*(#{1,6})\s+(.*?)\s*#*$/.exec(l);
    if (head) { out.push(h(head[1].length < 3 ? 'h3' : 'h4', inline(head[2]))); i++; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { out.push(h('hr')); i++; continue; }
    if (l.includes('|') && RULE.test(lines[i + 1] || '') && lines[i + 1].includes('-')) {
      const cols = cells(l); i += 2; const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(h('div.scroll', { tabindex: '0' }, h('table', h('thead', h('tr', cols.map((c) => h('th', { scope: 'col' }, inline(c))))), h('tbody', rows.map((r) => h('tr', cols.map((_, k) => h('td', inline(r[k] ?? '')))))))));
      continue;
    }
    if (/^\s*>/.test(l)) { const q = []; while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, '')); out.push(h('blockquote', q.filter((x) => x.trim()).map((x) => h('p', inline(x))))); continue; }
    if (ITEM.test(l)) { out.push(lists(ITEM.exec(l)[1].length)); continue; }
    const para = [l]; i++;
    while (i < lines.length && !starts(lines[i], lines[i + 1])) para.push(lines[i++]);
    out.push(h('p', para.flatMap((x, k) => [k ? h('br') : null, ...inline(x.trim())])));
  }
  return h('div.rich', out);
}

export const citedNumbers = (text) => new Set([...String(text ?? '').matchAll(CITE)].flatMap((m) => m[1].match(/\d+/g).map(Number)));
export const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, ''); } catch { return url; } };

// Many PDFs have no title: their file name says more than the bare address.
export const sourceName = (x) => { if (x.title) return x.title; try { return decodeURIComponent(new URL(x.url).pathname.split('/').filter(Boolean).pop() || '') || hostOf(x.url); } catch { return hostOf(x.url); } };

export const note = (kind, iconName, ...body) => h(`div.note.${kind}`, { role: kind === 'bad' ? 'alert' : null }, icon(iconName), h('div', ...body.map((b) => (typeof b === 'string' ? h('p', b) : b))));
export const field = (label, control, hint) => h('label.field', h('span', label), control, hint && h('small', hint));
export const empty = (text, action) => h('div.empty', h('p', text), action);
export const link = (href, text, cls = '') => h('a', { href, class: cls }, text);
export const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);

export const errText = (e) => {
  const code = typeof e === 'string' ? e : e?.code;
  const s = t(`code.${code}`);
  return s === `code.${code}` ? `${t('code.INTERNAL')} (${code || e?.message || '?'})` : s.replace('{other}', e?.detail?.other || '');
};

let toastBox;
export function toast(text, bad = false) {
  if (!toastBox?.isConnected) { toastBox = h('div.toasts', { role: 'status', 'aria-live': 'polite' }); document.body.append(toastBox); }
  const n = h(`div.toast${bad ? '.bad' : ''}`, text);
  toastBox.append(n);
  setTimeout(() => n.remove(), bad ? 7000 : 3600);
}

export function confirmBox({ title, body, action, danger }) {
  return new Promise((resolve) => {
    const d = h('dialog', h('form', { method: 'dialog' },
      h('h2', title), h('p', body),
      h('div.row', h(`button.btn.${danger ? 'danger' : 'primary'}`, { value: 'yes' }, action), h('button.btn.quiet', { value: 'no', autofocus: true }, t('act.cancel')))));
    d.addEventListener('close', () => { d.remove(); resolve(d.returnValue === 'yes'); });
    document.body.append(d);
    d.showModal();
  });
}

export function promptBox({ title, label, value, action }) {
  return new Promise((resolve) => {
    const box = autoDir(h('input', { type: 'text', maxlength: 160, value, autofocus: true }));
    const d = h('dialog', h('form', { method: 'dialog' },
      h('h2', title), field(label, box),
      h('div.row', h('button.btn.primary', { value: 'yes' }, action), h('button.btn.quiet', { value: 'no', type: 'button', onclick: () => d.close('no') }, t('act.cancel')))));
    d.addEventListener('close', () => { d.remove(); resolve(d.returnValue === 'yes' && box.value.trim() ? box.value.trim() : null); });
    document.body.append(d);
    d.showModal(); box.select();
  });
}

// Puts these nodes in the parent in this order. Nodes already in place are not touched, so focus and open text survive.
export function arrange(parent, nodes) {
  let at = parent.firstChild;
  for (const n of nodes.flat().filter(Boolean)) { if (n === at) at = at.nextSibling; else parent.insertBefore(n, at); }
  while (at) { const next = at.nextSibling; at.remove(); at = next; }
}

// A list of choices opened from a button. Items: { label, sub, icon, checked, disabled, danger, run }.
let menuNow = null;
export const menuOpen = () => !!menuNow;
export function menu(anchor, label, items) {
  const again = menuNow?.anchor === anchor;
  menuNow?.close();
  if (again) return;
  const pick = items.some((x) => 'checked' in x);
  const rows = items.map((x) => h('button', {
    type: 'button', role: 'checked' in x ? 'menuitemradio' : 'menuitem', 'aria-checked': 'checked' in x ? String(!!x.checked) : null, 'aria-disabled': x.disabled ? 'true' : null, tabindex: '-1', class: x.danger ? 'danger' : '',
    onclick: () => { if (x.disabled) return; close(true); x.run(); },
  }, x.icon && icon(x.icon), h('span', h('b', x.label), x.sub && h('small', x.sub)), pick && x.checked && icon('check')));
  const box = h('div.menu', { role: 'menu', 'aria-label': label }, rows);
  const place = () => {
    const a = anchor.getBoundingClientRect(); const b = box.getBoundingClientRect();
    const start = document.documentElement.dir === 'rtl' ? a.right - b.width : a.left;
    box.style.left = `${Math.max(8, Math.min(start, innerWidth - b.width - 8))}px`;
    const above = a.top - b.height - 6; const below = a.bottom + 6;
    box.style.top = `${Math.max(8, below + b.height <= innerHeight - 8 ? below : above)}px`;
  };
  const away = (e) => { if (!box.contains(e.target) && !anchor.contains(e.target)) close(); };
  function close(focus) {
    box.remove(); menuNow = null; anchor.setAttribute('aria-expanded', 'false');
    removeEventListener('pointerdown', away, true); removeEventListener('resize', place); removeEventListener('scroll', place, true); removeEventListener('hashchange', close);
    if (focus === true && anchor.isConnected) anchor.focus();
  }
  box.addEventListener('keydown', (e) => {
    const i = rows.indexOf(document.activeElement);
    const to = { ArrowDown: (i + 1) % rows.length, ArrowUp: (i - 1 + rows.length) % rows.length, Home: 0, End: rows.length - 1 }[e.key];
    if (to != null) { e.preventDefault(); rows[to].focus(); }
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); }
  });
  menuNow = { anchor, close };
  document.body.append(box); place(); anchor.setAttribute('aria-expanded', 'true');
  (rows.find((r) => r.getAttribute('aria-checked') === 'true') || rows[0]).focus({ preventScroll: true });
  addEventListener('pointerdown', away, true); addEventListener('resize', place); addEventListener('scroll', place, true); addEventListener('hashchange', close);
}

export const iconButton = (name, label, onclick, props = {}) => h('button.btn.quiet.square', { type: 'button', 'aria-label': label, title: label, onclick, ...props }, icon(name));
export const copyButton = (text) => h('button.btn.quiet.tool', { type: 'button', onclick: act(async () => { try { await navigator.clipboard.writeText(text()); toast(t('copied')); } catch { await saveText('council.md', text(), 'text/markdown'); } }) }, icon('copy'), t('act.copy'));

// Runs an async action from a button: disables it, shows failures, never leaves it stuck.
export const act = (fn, done) => async (ev) => {
  const b = ev?.currentTarget;
  ev?.preventDefault?.();
  if (b) b.disabled = true;
  try { const r = await fn(ev); if (done) toast(done); return r; } catch (e) { toast(errText(e), true); return undefined; } finally { if (b?.isConnected) b.disabled = false; }
};

export function meter(q, connected = true) {
  const m = q.window === 'month' ? '.month' : '';
  // Without a key there is nothing left to count: show the plan's limit, not a balance.
  const byTokens = q.limit == null && q.tokenLimit != null;
  if (!connected) return h('p.small.muted', q.model && [h('span.ltr', q.model), h('br')], byTokens ? t('quota.tokens.plan', { n: fmt.num(q.tokenLimit) }) : q.limit != null ? t(`quota.plan${m}`, { n: fmt.num(q.limit) }) : t('quota.unknown'), q.source === 'reported' && ` (${t('quota.est')})`);
  const max = byTokens ? q.tokenLimit : q.limit;
  const known = max != null;
  const left = byTokens ? Math.max(0, max - q.tokensUsed) : q.remaining;
  const label = byTokens ? 'quota.tokens' : `quota.left${m}`;
  const ratio = known && max ? Math.max(0, Math.min(1, (left ?? 0) / max)) : 0;
  const cls = left === 0 ? 'out' : ratio < 0.2 ? 'low' : '';
  const bar = h('i'); bar.style.width = `${ratio * 100}%`;
  return h('div.meter', { class: cls },
    h('div.row.between.small', h('span', known ? t(label, { n: fmt.num(left), max: fmt.num(max) }) : t('quota.unknown')), q.model && h('span.muted.ltr', q.model)),
    known && h('div.bar', { role: 'img', 'aria-label': t(label, { n: left, max }) }, bar),
    h('span.muted.small', `${t(`quota.src.${q.source}`)} · ${t('quota.reset', { at: fmt.dateTime(q.resetAt) })}`));
}

export async function saveText(filename, text, mime = 'text/plain') {
  if (window.CouncilBridge?.shareText) { window.CouncilBridge.shareText(filename, text); return; }
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
