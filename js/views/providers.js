import { act, confirmBox, errText, ext, field, fmt, h, icon, iconButton, meter, note, promptBox, toast } from '../ui.js';
import { del, get, post, put } from '../api.js';
import { dbxDownload, dbxList, dbxPost, dbxSearch, dbxStatus, entryMeta, joinDbx } from '../dropbox-ui.js';
import { t } from '../i18n.js';
import { head } from './common.js';

const OWNER_ONLY = ['cloudflare', 'opencode', 'freeai']; // owner's code only: no key can be pasted for them
const GATEWAYS = ['openrouter', 'xkiro', 'orcarouter']; // their price list can be read without a key
const LOCKS = ['PAYMENT_REQUIRED', 'PAID_TIER_DETECTED', 'COST_DETECTED', 'VERIFY_REQUIRED'];
const tick = (key, vars) => h('li', icon('check'), h('span', t(key, vars)));
const warn = (key, vars) => h('li', icon('alert'), h('span', t(key, vars)));

export default async function providers({ boot, refreshBoot, reload, go }) {
  const dbxMark = new URLSearchParams(location.search).get('dbx');
  if (dbxMark) {
    toast(t(dbxMark === 'connected' ? 'dbx.connectedOk' : 'dbx.connError'), dbxMark !== 'connected');
    history.replaceState(null, '', `${location.pathname}${location.hash}`);
  }
  const list = await get('/providers');
  const cards = h('div.cards', list.filter((p) => !OWNER_ONLY.includes(p.id) || p.shared).map((p) => card(p, refreshBoot))); // owner's code only: no key can be pasted for it
  return {
    title: t('nav.api'),
    el: [
      head(t('nav.api'), t('ap.sub')),
      boot.shared && codePanel(boot.shared.on, { refreshBoot, reload, go }),
      dropboxCard(),
      cards,
      note('', 'shield', t('task.privacy')),
      h('section.panel.policy', h('h2', icon('shield'), t('fo.title')),
        h('div', h('h3', t('fo.does')), h('ul', tick('fo.1'), tick('fo.2'), tick('fo.3'), tick('fo.4'))),
        h('div.limits', h('h3', t('fo.cannot')), h('ul', warn('fo.5'), warn('fo.6', { date: list[0].policyDate }), warn('fo.7')))),
    ],
  };
}

// Keys the owner keeps on the site: one code connects all of them.
export function codePanel(on, { refreshBoot, reload, go }) {
  const code = h('input.ltr', { type: 'text', id: 'code', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 40, 'aria-label': t('sh.code'), placeholder: 'XXXX-XXXX-XXXX-XXXX' });
  return h('section.panel.site-keys',
    h('div.row.between', h('h2', t('sh.title')), h('span.state', { class: on ? 'ok' : '' }, t(on ? 'sh.on' : 'sh.off'))),
    h('p', t(on ? 'sh.on.d' : 'sh.off.d')),
    on ? h('div.row', h('a.btn', { href: '#/ais' }, icon('bot'), t('nav.ais')), h('button.btn.quiet', { type: 'button', onclick: act(async () => { if (!await confirmBox({ title: t('sh.leave.q'), body: t('sh.leave.b'), action: t('sh.leave') })) return; await del('/shared'); await refreshBoot(); reload(); }) }, t('sh.leave')))
      : h('form', { onsubmit: (e) => { e.preventDefault(); const v = code.value.replace(/[^A-Za-z0-9]/g, ''); if (v) go(`#/join/${v}`); else code.focus(); } }, h('div.keyrow.two', code, h('button.btn.primary', { type: 'submit' }, t('sh.join')))));
}

// Dropbox linked app: OAuth on the server, each user links their own
// account. The card only ever shows status and files — tokens never
// reach this page. Writes/moves ask first, showing the exact paths.
export function dropboxCard() {
  const root = h('section.panel');
  let st = null; // {configured, connected, account}
  let path = '';
  let searchText = '';
  const stateEl = h('span.state', '…');
  const accountEl = h('div');
  const actionsEl = h('div.row');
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

  const dbxMissing = (s) => {
    if (!s || (s.appKeySet !== false && s.appSecretSet !== false && s.tokenKeySet !== false)) return '';
    const missing = [['DROPBOX_APP_KEY', s.appKeySet], ['DROPBOX_APP_SECRET', s.appSecretSet], ['DROPBOX_TOKEN_KEY', s.tokenKeySet]].filter(([, v]) => v === false).map(([k]) => k);
    return missing.length ? ` (${missing.join(', ')})` : '';
  };

  function renderStatus() {
    const connected = Boolean(st?.connected);
    stateEl.className = `state${connected ? ' ok' : ''}`;
    stateEl.textContent = !st ? '…' : connected ? t('dbx.connected') : t('dbx.disconnected');
    accountEl.replaceChildren(
      st?.fetchError ? note('bad', 'alert', `${t('dbx.statusError')} (${st.fetchError}) · v36`)
        : st && !st.configured ? note('warn', 'lock', t('dbx.notconfigured') + dbxMissing(st) + ' · v36')
        : connected ? h('p.small', t('dbx.account', { who: [st.account?.name, st.account?.email].filter(Boolean).join(' · ') || 'Dropbox' }))
        : h('p.small.muted', t('dbx.desc')));
    actionsEl.replaceChildren(
      connected
        ? h('button.btn.quiet', { type: 'button', onclick: act(async () => {
            if (!await confirmBox({ title: t('dbx.disconnectQ'), body: t('dbx.disconnectB'), action: t('dbx.disconnect'), danger: true })) return;
            await dbxPost('/disconnect');
            st = { configured: true, connected: false, account: null };
            renderStatus();
          }) }, t('dbx.disconnect'))
        : st?.configured
          ? h('a.btn.primary', { href: '/api/dropbox/oauth/start' }, icon('dropbox'), ' ', t('dbx.connect'))
          : h('span.small.muted', ''));
    browserEl.hidden = !connected;
  }
  root.replaceChildren(
    h('div.row.between', h('h2', icon('dropbox'), ' ', h('span.ltr', 'Dropbox')), stateEl),
    accountEl,
    actionsEl,
    browserEl);
  renderStatus();
  dbxStatus().then((r) => {
    // A reply without shape (e.g. an empty/blocked response) is a fetch
    // failure, not "not configured" — show it as such with its code.
    st = r && typeof r === 'object' && 'configured' in r ? r : { configured: false, connected: false, account: null, fetchError: 'EMPTY_REPLY' };
    renderStatus();
  }).catch((e) => {
    const shown = e?.status ? `${e.code && e.code !== 'INTERNAL' ? `${e.code} HTTP ` : 'HTTP '}${e.status}` : (e?.code || 'NETWORK');
    st = { configured: false, connected: false, account: null, fetchError: shown };
    renderStatus();
  });
  return root;
}

export function testState(p) {
  if (p.lock) return h('span.state.bad', t('ts.locked'));
  if (!p.hasKey) return h('span.state', t('ts.nokey'));
  const cls = { ok: 'ok', key_ok: p.freeGeneration ? 'ok' : 'warn', failed: 'bad', untested: '' }[p.test.status];
  return h('span.state', { class: cls }, t(`ts.${p.test.status}`));
}

function card(first, refreshBoot) {
  let p = first; let steps = null;
  const root = h('section.panel');
  const run = (fn, done) => act(async (ev) => { const r = await fn(ev); if (r?.id) p = r; draw(); refreshBoot(); return r; }, done);

  function keyForm() {
    const input = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', dir: 'ltr', maxlength: 400, 'aria-label': `${t('ap.key')} ${p.name}`, placeholder: p.hasKey ? t('ap.key.replace') : t('ap.key.new') });
    const eye = h('button.btn.square', {
      type: 'button', 'aria-label': t('act.show'), 'aria-pressed': 'false',
      onclick: () => { const shown = input.type === 'text'; input.type = shown ? 'password' : 'text'; eye.setAttribute('aria-label', t(shown ? 'act.show' : 'act.hide')); eye.setAttribute('aria-pressed', String(!shown)); eye.replaceChildren(icon(shown ? 'eye' : 'eyeoff')); },
    }, icon('eye'));
    return h('form', { style: { display: 'grid', gap: '8px' }, onsubmit: run(async () => { const r = await put(`/providers/${p.id}/key`, { key: input.value }); input.value = ''; steps = null; toast(t('ap.keysaved')); return r; }) },
      h('div.row.between', h('b', t('ap.key')), h('span.small', ext(p.keyUrl, t('ap.get')))),
      p.hasKey && h('p.small.muted', p.shared ? t('ap.key.shared') : t('ap.key.has', { hint: p.keyHint })),
      h('div.keyrow', input, eye, h('button.btn.primary', { type: 'submit' }, t('ap.savekey'))));
  }

  function stepList() {
    if (!steps) return null;
    return h('ul.steps', { role: 'status' }, steps.map((s) => {
      const text = s.step === 'key' ? t('tp.key') : s.step === 'plan' ? t(s.ok ? 'tp.plan' : 'tp.plan.bad', { plan: s.plan || '?', n: fmt.num(s.left), max: fmt.num(s.limit) })
        : s.step === 'account' ? (s.ok ? `${t('tp.account')}${s.limit ? ` ${t('quota.tokens', { n: fmt.num(s.left), max: fmt.num(s.limit) })}` : ''}` : t('tp.account.bad', { plan: s.plan || '-', usd: s.wallet }))
        : s.step === 'search' ? t('tp.search', { s: fmt.secs(s.latency), text: s.text })
        : s.step === 'models' ? t('tp.models', { free: s.free, total: s.total })
        : s.step === 'reply' && s.ok ? t('tp.reply', { model: s.model, s: fmt.secs(s.latency), text: s.text })
          : s.step === 'reply' ? t('tp.blocked', { why: errText(s.code) }) : errText(s.code);
      return h('li', { class: s.ok ? '' : 'no' }, icon(s.ok ? 'check' : 'alert'), h('div', h('p', text), s.message && h('p.small.muted.ltr', s.message)));
    }));
  }

  function draw() {
    const search = p.kind === 'search';
    const ackId = `ack-${p.id}`;
    const ack = h('input', { type: 'checkbox', id: ackId, checked: !!p.noBillingAckAt, onchange: run(() => put(`/providers/${p.id}`, { noBilling: ack.checked })) });
    const relay = h('input', { type: 'checkbox', id: `relay-${p.id}`, checked: !!p.relayAckAt, onchange: run(() => put(`/providers/${p.id}`, { relay: relay.checked })) });
    const ids = p.models.map((x) => x.id); if (p.model && !ids.includes(p.model)) ids.unshift(p.model);
    const model = h('select.ltr', { value: p.model, onchange: run(() => put(`/providers/${p.id}`, { model: model.value }), t('saved')) }, ids.map((x) => h('option', { value: x }, x)));
    const cap = h('input', { type: 'number', min: 0, max: 100000, inputmode: 'numeric', value: p.dailyCap ?? '', onchange: run(() => put(`/providers/${p.id}`, { dailyCap: cap.value === '' ? null : Number(cap.value) }), t('saved')) });
    const on = h('input', { type: 'checkbox', checked: p.enabled, onchange: run(() => put(`/providers/${p.id}`, { enabled: on.checked })) });
    root.replaceChildren(...[
      h('div.row.between', h('h2.ltr', p.name), testState(p)),
      !p.freeGeneration && note('warn', 'lock', t('ap.mistral')),
      search && note('', 'search', t('ap.search'), t('ap.search.free')),
      p.id === 'orcarouter' && note('', 'share', t('ap.orca'), t('ap.orca.link')),
      p.id === 'xkiro' && note('', 'share', t('ap.xkiro'), t('ap.xkiro.free')),
      p.lock && note('bad', 'lock', h('p', errText(p.lock.code)), p.lock.until && h('p.small', t('quota.reset', { at: fmt.dateTime(p.lock.until) })),
        LOCKS.includes(p.lock.code) && h('button.btn', { onclick: run(() => post(`/providers/${p.id}/unlock`)) }, t('ap.unlock'))),
      keyForm(),
      p.billingAckRequired && p.freeGeneration && !p.shared && h('div', h('label.checkbox', { for: ackId }, ack, h('span', t('ap.ack'))), h('p.small', ext(p.billingUrl, t('ap.ack.link')))),
      p.relayRequired && !p.shared && h('label.checkbox', { for: `relay-${p.id}` }, relay, h('span', t('ap.relay', { p: p.name }))),
      p.freeGeneration && (search ? field(t('ap.cap.month'), cap, t('ap.cap.h')) : h('div.split', field(t('ap.model'), model), field(t('ap.cap'), cap, t('ap.cap.h')))),
      p.freeGeneration && p.quotas.map((q) => meter(q, p.hasKey)),
      GATEWAYS.includes(p.id) && p.catalogueAt && h('p.small.muted', t('ap.models', { free: p.models.length, paid: p.paidModelsHidden })),
      p.account?.isFreeTier === false && note('warn', 'alert', t('ap.haspaid')),
      stepList(),
      !steps && p.test.at && h('p.small.muted', t('ts.at', { at: fmt.dateTime(p.test.at) }), p.test.code && `. ${errText(p.test.code)}`),
      h('div.row',
        h('button.btn', { disabled: !p.hasKey, onclick: run(async () => { const r = await post(`/providers/${p.id}/test`); steps = r.steps; return r.provider; }) }, t('ap.test')),
        p.freeGeneration && !search && h('button.btn', { disabled: !p.hasKey && !GATEWAYS.includes(p.id), onclick: run(() => post(`/providers/${p.id}/models`), t('ap.refreshed')) }, t('ap.refresh')),
        p.hasKey && !p.shared && h('button.btn.quiet', { onclick: run(async () => { if (!await confirmBox({ title: t('ap.del.q', { p: p.name }), body: t('ap.del.b'), action: t('act.delete'), danger: true })) return p; steps = null; const r = await del(`/providers/${p.id}/key`); toast(t('deleted')); return r; }) }, t('ap.del'))),
      p.hasKey && p.freeGeneration && h('label.checkbox', on, h('span', t(search ? 'ap.on.search' : 'ap.on'))),
      h('details', h('summary', t('ap.sources')), h('ul.more.small', p.sources.map((s) => h('li', ext(s, s.replace(/^https:\/\//, '')))))),
    ].flat().filter(Boolean));
  }
  draw();
  return root;
}
