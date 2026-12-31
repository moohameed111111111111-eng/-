import { act, confirmBox, errText, ext, field, fmt, h, icon, meter, note, toast } from '../ui.js';
import { del, get, post, put } from '../api.js';
import { t } from '../i18n.js';
import { head } from './common.js';

const OWNER_ONLY = ['cloudflare', 'opencode', 'freeai']; // owner's code only: no key can be pasted for them
const GATEWAYS = ['openrouter', 'xkiro', 'orcarouter']; // their price list can be read without a key
const LOCKS = ['PAYMENT_REQUIRED', 'PAID_TIER_DETECTED', 'COST_DETECTED', 'VERIFY_REQUIRED'];
const tick = (key, vars) => h('li', icon('check'), h('span', t(key, vars)));
const warn = (key, vars) => h('li', icon('alert'), h('span', t(key, vars)));

export default async function providers({ boot, refreshBoot, reload, go }) {
  const list = await get('/providers');
  const cards = h('div.cards', list.filter((p) => !OWNER_ONLY.includes(p.id) || p.shared).map((p) => card(p, refreshBoot))); // owner's code only: no key can be pasted for it
  return {
    title: t('nav.api'),
    el: [
      head(t('nav.api'), t('ap.sub')),
      boot.shared && codePanel(boot.shared.on, { refreshBoot, reload, go }),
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
        : s.step === 'search' ? t('tp.search', { s: fmt.secs(s.latency), text: s.text }) : s.step === 'files' ? t('tp.files', { n: fmt.num(s.count), s: fmt.secs(s.latency) })
        : s.step === 'models' ? t('tp.models', { free: s.free, total: s.total })
        : s.step === 'reply' && s.ok ? t('tp.reply', { model: s.model, s: fmt.secs(s.latency), text: s.text })
          : s.step === 'reply' ? t('tp.blocked', { why: errText(s.code) }) : errText(s.code);
      return h('li', { class: s.ok ? '' : 'no' }, icon(s.ok ? 'check' : 'alert'), h('div', h('p', text), s.message && h('p.small.muted.ltr', s.message)));
    }));
  }

  // Dropbox file browser (storage providers only): navigate folders, open a
  // file through a short-lived link, upload into the current folder.
  let dropPath = '';
  function storageBrowser() {
    const body = h('div');
    const up = h('button.btn.quiet', { type: 'button', onclick: act(async () => { dropPath = dropPath.includes('/') ? dropPath.slice(0, dropPath.lastIndexOf('/')) : ''; await paint(); }) }, icon('upload'), t('ap.dropbox.up'));
    const fileInput = h('input', { type: 'file', hidden: true, onchange: act(async () => {
      const f = fileInput.files?.[0]; fileInput.value = '';
      if (!f) return;
      if (f.size > 25 * 1024 * 1024) { toast(t('ap.dropbox.toobig'), true); return; }
      const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
      await post(`/providers/${p.id}/files/upload`, { path: dropPath, name: f.name, content: String(dataUrl).split(',')[1] || '' });
      toast(t('ap.dropbox.uploaded'));
      await paint();
    }) });
    const uploadBtn = h('button.btn.quiet', { type: 'button', onclick: () => fileInput.click() }, icon('upload'), t('ap.dropbox.upload'));
    async function paint() {
      let entries = []; let oops = null;
      try { ({ entries } = await get(`/providers/${p.id}/files?path=${encodeURIComponent(dropPath)}`)); } catch (e) { oops = e; }
      const rows = (entries || []).map((en) => (en.tag === 'folder'
        ? h('button.btn.quiet', { type: 'button', onclick: act(async () => { dropPath = en.path; await paint(); }) }, icon('download'), en.name)
        : h('div.row', h('span', `${en.name}${en.size != null ? ` (${fmt.num(en.size)})` : ''}`),
          h('button.btn.quiet', { type: 'button', onclick: act(async () => {
            const r = await get(`/providers/${p.id}/files/link?path=${encodeURIComponent(en.path)}`);
            if (r?.link) h('a', { href: r.link, target: '_blank', rel: 'noopener' }).click();
          }) }, icon('external'), t('ap.dropbox.openfile')))));
      body.replaceChildren(...(oops ? [h('p', errText(oops))] : rows.length ? rows : [h('p.muted', t('ap.dropbox.empty'))]));
    }
    const det = h('details', h('summary', t('ap.dropbox.open')), h('div.row', up, uploadBtn, fileInput), body);
    det.addEventListener('toggle', () => { if (det.open) paint(); });
    return det;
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
      p.id === 'dropbox' && note('', 'share', t('ap.dropbox')),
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
      p.id === 'dropbox' && p.hasKey && storageBrowser(),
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
