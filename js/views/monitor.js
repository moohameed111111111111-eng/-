import { act, empty, errText, field, fmt, h, meter } from '../ui.js';
import { get } from '../api.js';
import { t } from '../i18n.js';
import { head } from './common.js';
import { testState } from './providers.js';

export default async function monitor({ every }) {
  const grid = h('div.cards'); const body = h('div');
  const opt = (v, x) => h('option', { value: v }, x);
  const names = {};
  const prov = h('select'); const res = h('select', opt('', t('db.all')), ['ok', 'error', 'blocked'].map((o) => opt(o, t(`oc.${o}`))));

  const load = async () => {
    const [m, logs] = await Promise.all([get('/monitor'), get(`/logs?${new URLSearchParams({ provider: prov.value, outcome: res.value })}`)]);
    if (!prov.children.length) { prov.append(opt('', t('db.all')), ...m.providers.map((p) => opt(p.id, p.name))); prov.value = ''; }
    m.providers.forEach((p) => { names[p.id] = p.name; });
    grid.replaceChildren(...m.providers.map((p) => {
      const s = m.last24h[p.id];
      const fact = (k, v) => h('div', h('dt', t(k)), h('dd.num', v));
      return h('section.panel', h('div.row.between', h('h2.ltr', p.name), testState(p)),
        p.freeGeneration ? p.quotas.map((q) => meter(q, p.hasKey)) : h('p.muted', errText('NO_FREE_API')),
        h('dl.facts', fact('mo.calls', fmt.num(s.calls)), fact('mo.ok', fmt.num(s.ok || 0)), fact('mo.err', fmt.num(s.errors || 0)), fact('mo.blocked', fmt.num(s.blocked || 0)),
          p.kind === 'chat' && fact('mo.tokens', fmt.num(s.tokens || 0)), fact('mo.lat', fmt.secs(s.latency)), p.id === 'openrouter' && fact('mo.cost', `$${(s.cost || 0).toFixed(2)}`)));
    }));
    body.replaceChildren(logs.length ? h('div.scroll', h('table.stack',
      h('thead', h('tr', [t('mo.when'), t('mo.prov'), t('mb.model'), t('mo.what'), t('mo.res'), t('mo.lat')].map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', logs.map((l) => h('tr', h('td.num', fmt.dateTime(l.at)), h('td', names[l.provider_id]), h('td.ltr', l.model || '—'), h('td', { 'data-l': t('mo.what') }, purpose(l.purpose)),
        h('td', h('span.state', { class: { ok: 'ok', error: 'bad', blocked: 'warn' }[l.outcome] }, t(`oc.${l.outcome}`), l.http_status && l.outcome === 'error' ? ` ${l.http_status}` : ''), l.code && h('div.small.muted', errText(l.code))),
        h('td.num', { 'data-l': t('mo.lat') }, fmt.secs(l.latency_ms))))))) : empty(t('mo.none')));
  };
  prov.addEventListener('change', act(load)); res.addEventListener('change', act(load));
  await load();
  every(6000, load);
  return {
    title: t('nav.monitor'),
    el: [head(t('nav.monitor'), t('mo.sub')), h('section', { style: { display: 'grid', gap: '14px' } }, h('h2', t('mo.24')), grid),
      h('section', { style: { display: 'grid', gap: '14px' } }, h('h2', t('mo.log')), h('div.filters', field(t('mo.prov'), prov), field(t('mo.res'), res)), body)],
  };
}
const purpose = (p) => { const k = `pu.${p}`; const s = t(k); return s === k ? t('pu.council') : s; };
