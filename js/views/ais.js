import { errText, fmt, h, icon, link, meter, nameOf, note, said } from '../ui.js';
import { get, post } from '../api.js';
import { t } from '../i18n.js';
import { head } from './common.js';

// Every free model that is connected. Choosing one opens a conversation with it alone, or hands it the one the user came from.
export default async function ais({ query, boot }) {
  const list = await get('/ais');
  const to = (m) => `#/${query.chat ? `c/${query.chat}` : ''}?ai=${encodeURIComponent(m.id)}`;
  const seat = (role) => boot.members.find((m) => m.role_key === role);
  const on = list.filter((p) => p.hasKey && (!p.blocker || p.until) && p.models.length); // a paused provider is still connected
  const off = list.filter((p) => !on.includes(p));
  const none = h('p.muted', { hidden: true, role: 'status' }, t('ai.nomatch'));
  const row = (m, paused) => {
    const inside = [h('b', said(m.name)), h('span.small.muted', h('span.ltr', m.model)),
      m.seats.length > 0 && h('span.small.sits', t('ai.seat', { who: m.seats.map((r) => nameOf(seat(r))).join('، ') })),
      m.blocker && !paused ? h('span.small.warn', errText(m.blocker)) : m.unproven && h('span.small.warn', t('ai.unproven'))];
    return h('li', { 'data-find': `${m.name} ${m.model}`.toLowerCase() }, m.blocker && !paused ? h('div.ai', inside) : h('a.ai', { href: to(m) }, inside));
  };
  const groups = on.map((p) => h('section.ai-group', { 'aria-labelledby': `ai-${p.id}` },
    h('div.row.between', h('h2.ltr', { id: `ai-${p.id}` }, p.name), h('span.state.ok', t('ai.count', { n: p.models.length }))),
    p.blocker && note('warn', 'clock', /^QUOTA/.test(p.blocker) ? t('off.quota', { at: fmt.dateTime(p.until) }) : errText(p.blocker)),
    p.quota && meter(p.quota, true),
    h('ul.ais', p.models.map((m) => row(m, !!p.blocker)))));
  const find = h('input', {
    type: 'search', maxlength: 60, placeholder: t('ai.find'), 'aria-label': t('ai.find'),
    oninput: () => {
      const q = find.value.trim().toLowerCase(); let shown = 0;
      for (const g of groups) { let n = 0; for (const li of g.querySelectorAll('li')) { li.hidden = !li.dataset.find.includes(q); n += !li.hidden; } g.hidden = !n; shown += n; }
      none.hidden = shown > 0;
    },
  });
  return {
    title: t('nav.ais'),
    el: [
      head(t('nav.ais'), t('ai.sub')),
      on.length ? h('div.find.wide', icon('search'), find) : note('warn', 'api', t('ai.none'), h('div.row', link('#/api', t('ai.add')))),
      ...groups, none,
      off.length > 0 && h('section.ai-group', { 'aria-labelledby': 'ai-off' }, h('h2', { id: 'ai-off' }, t('ai.off')),
        h('ul.ai-off', off.map((p) => h('li', h('b.ltr', p.name), h('span.muted', errText(p.blocker || 'NO_FREE_MODELS')), link('#/api', t(p.hasKey ? 'ai.fix' : 'ai.add')))))),
    ].filter(Boolean),
  };
}

// The owner's own link: #/join/<code> connects every key kept on the site, on this device.
export async function join({ id, refreshBoot }) {
  const box = h('div.join', { role: 'status' });
  const run = async () => {
    box.replaceChildren(h('p.state.busy', t('join.busy')));
    try { await post('/shared', { code: id }); await refreshBoot(); if (location.hash === `#/join/${id}`) location.replace('#/ais'); } catch (e) {
      box.replaceChildren(note('bad', 'alert', errText(e), h('div.row', e.code !== 'CODE_WRONG' && h('button.btn', { type: 'button', onclick: run }, t('act.retry')), link('#/api', t('ai.add')))));
    }
  };
  return { title: t('join.title'), el: [h('h1', { tabindex: '-1' }, t('join.title')), box], ready: run };
}
