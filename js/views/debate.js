import { cited, dirOf, empty, field, h, icon, link, said } from '../ui.js';
import { get } from '../api.js';
import { lang, t } from '../i18n.js';
import { councilTable } from '../table.js';
import { head } from './common.js';

const TONE = { open: '', answered: '', resolved: 'ok', unresolved: 'warn' };

export function thread(o) {
  const from = lang() === 'ar' ? o.from_ar : o.from_en; const to = lang() === 'ar' ? o.to_ar : o.to_en;
  const name = (n, r) => h('span.name', { class: `s-${r}` }, n);
  return h('article.thread', dirOf(o.language),
    h('header', h('h3', o.title), h('b', t('obj.n', { n: o.number })), h('span.sev', { class: o.severity }, t(`sev.${o.severity}`)),
      h('span.fromto', name(from, o.from_role), icon('arrow', o.language === 'ar' ? '' : 'mirror'), name(to, o.to_role)), h('span.state', { class: TONE[o.status] }, t(`os.${o.status}`))),
    h('p', cited(o.body, o.sources)), o.suggestion && h('p.muted', `${t('db.sugg')}: `, cited(o.suggestion, o.sources)),
    h('div.answers',
      o.rebuttal ? h('div', h('b', name(to, o.to_role), ` ${t(`rb.${o.rebuttal.stance}`)}`), h('p', cited(o.rebuttal.body, o.sources)), o.rebuttal.change_made && h('p.muted', `${t('db.change')}: `, cited(o.rebuttal.change_made, o.sources)))
        : o.status !== 'open' && h('p.muted', t('db.noreply')),
      o.review && h('div', h('b', `${t('db.verdict')}: ${t(`os.${o.review.verdict}`)}`), o.review.note && h('p', cited(o.review.note, o.sources)))));
}

export default async function debate({ query, go }) {
  const list = (await get('/meetings')).filter((m) => m.objections > 0);
  const pick = query.meeting === 'all' ? null : (list.find((m) => m.id === query.meeting) || (query.meeting ? null : list[0]));
  const opt = (v, x) => h('option', { value: v }, x);
  const m = pick && await get(`/meetings/${pick.id}`);
  const rows = m ? m.objections : (list.length ? await get('/objections') : []);

  const meeting = h('select', { value: pick?.id || 'all', onchange: () => go(`#/debate?meeting=${meeting.value}`) }, opt('all', t('db.all')), list.map((x) => opt(x.id, `${t('mt.num', { n: x.number })}: ${x.task_title}`)));
  const sev = h('select', opt('', t('db.all')), ['blocking', 'high', 'medium', 'low'].map((s) => opt(s, t(`sev.${s}`))));
  const st = h('select', opt('', t('db.all')), ['resolved', 'unresolved', 'answered', 'open'].map((s) => opt(s, t(`os.${s}`))));
  const threads = h('div'); const table = h('div.stick');
  const draw = () => {
    const shown = rows.filter((o) => (!sev.value || o.severity === sev.value) && (!st.value || o.status === st.value));
    const parts = []; let last = null;
    for (const o of shown) {
      if (!m && o.meeting_id !== last) { parts.push(h('header.row', { style: { margin: '26px 0 6px' } }, h('h2', link(`#/debate?meeting=${o.meeting_id}`, said(o.task_title))))); last = o.meeting_id; }
      parts.push(thread(o));
    }
    threads.replaceChildren(...(parts.length ? parts : [empty(t('db.none'), link('#/', t('chat.new')))]));
    if (m) {
      const open = shown.filter((o) => o.status !== 'resolved').length;
      table.replaceChildren(
        councilTable({ members: m.members, objections: shown, centre: String(shown.length), sub: t('nav.objs'), seatNote: (x) => ({ away: x.state === 'unavailable', text: t('db.raised', { n: shown.filter((o) => o.from_member_id === x.member_id).length }) }) }),
        h('div.legend', h('span', h('i'), t('lg.done')), h('span', h('i.dash'), t('lg.open')), h('span', t('lg.color'))),
        h('p.sr', t('table.arcs', { n: shown.length, open })));
    }
  };
  sev.addEventListener('change', draw); st.addEventListener('change', draw);
  draw();
  return {
    title: t('nav.debate'),
    el: [
      head(t('nav.debate'), t('db.sub')),
      list.length > 0 && h('div.filters', field(t('db.meeting'), meeting), field(t('db.sev'), sev), field(t('db.status'), st)),
      m && h('div.row', h('h2', link(`#/c/${m.task_id}`, said(m.task_title)))),
      m ? h('div.map', table, threads) : threads,
    ],
  };
}
