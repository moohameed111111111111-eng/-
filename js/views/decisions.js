import { cited, dirOf, empty, errText, fmt, h, icon, link, nameOf, note, saveText, sourceName } from '../ui.js';
import { get } from '../api.js';
import { t } from '../i18n.js';
import { decisionItem, head, outcomeText, sourceItem, splitSources } from './common.js';

export async function decisions() {
  const rows = (await get('/meetings')).filter((m) => m.status === 'completed' && (m.decision_title || m.result_title));
  return {
    title: t('nav.decisions'),
    el: [head(t('nav.decisions'), t('dc.sub')), rows.length ? h('ul.list', rows.map(decisionItem)) : empty(t('dc.none'), link('#/', t('chat.new')))],
  };
}

const people = (m) => {
  const spoke = m.members.filter((x) => m.responses.some((r) => r.member_id === x.member_id && r.kind === 'proposal' && r.status === 'ok'));
  return { spoke, by: (mid) => m.members.find((x) => x.member_id === mid), absent: m.members.filter((x) => !spoke.includes(x)), open: m.objections.filter((o) => o.status === 'unresolved') };
};

export async function decision({ id }) {
  const m = await get(`/meetings/${id}`);
  const d = m.decisions.find((x) => x.is_final) || m.decisions.at(-1);
  if (!d) return { title: t('nav.decisions'), el: [head(m.task_title), empty(t('dc.none'), link(`#/c/${m.task_id}`, t('dc.session')))] };
  const { by, spoke, absent, open } = people(m);
  const earlier = m.decisions.filter((x) => x.id !== d.id);

  const c = (text) => cited(text, m.sources);
  const { used, rest } = splitSources(m, d);
  const sources = h('section', h('h2', t('ws.title')),
    !m.sources.length ? h('p', t('ws.nosearch')) : used.length ? [h('p.muted', t('ws.check')), h('ul.sources', { 'aria-label': t('ws.cited') }, used.map(sourceItem))] : h('p', t('ws.uncited')),
    rest.length > 0 && h('details.no-print', h('summary', t('ws.other')), h('ul.sources', rest.map(sourceItem))));

  const vote = (x, label, reason) => h('li', { class: `s-${x.role_key}` }, h('b.name', nameOf(x)), h('span', { style: { fontWeight: 500 } }, label), reason && h('p.muted.small', c(reason)));
  const votes = (dec) => h('ul.votes', vote(by(dec.author_member_id), t('dc.author')), dec.votes.map((v) => vote(by(v.member_id), t(`vt.${v.vote}`), v.reason)));
  const canPrint = !window.CouncilBridge;

  return {
    title: d.title,
    el: [
      h('div.row.between.no-print', link(`#/c/${m.task_id}`, t('dc.session')),
        h('div.row', h('button.btn', { onclick: () => saveText(`council-decision-${m.number}.md`, decisionMarkdown(m), 'text/markdown') }, icon('download'), t('dc.md')),
          canPrint && h('button.btn', { onclick: () => window.print() }, icon('print'), t('dc.print')))),
      m.status !== 'completed' && note('warn', 'alert', errText(m.stop_code || 'NO_VOTES')),
      h('article.verdict', { class: d.outcome === 'no_consensus' ? 'none' : '', ...dirOf(m.language) },
        h('header', { style: { display: 'grid', gap: '10px' } },
          h('div.row', h('b', outcomeText(d.outcome, d.votes)), d.confidence != null && h('span.muted', t('dc.conf', { n: d.confidence }))),
          h('h1.said', { tabindex: '-1' }, d.title), h('p.muted', m.task_title)),
        h('p.lead', c(d.summary)),
        d.rationale && h('section', h('h2', t('dc.why')), h('p', c(d.rationale))),
        d.actions.length > 0 && h('section', h('h2', t('dc.actions')), h('div.scroll', h('table.stack',
          h('thead', h('tr', [t('dc.what'), t('dc.when'), t('dc.measure')].map((x) => h('th', { scope: 'col' }, x)))),
          h('tbody', d.actions.map((a) => h('tr', h('td', c(a.what)), h('td', { 'data-l': t('dc.when') }, a.when ? c(a.when) : '—'), h('td', { 'data-l': t('dc.measure') }, a.measure ? c(a.measure) : '—'))))))),
        d.risks.length > 0 && h('section', h('h2', t('dc.risks')), h('dl', d.risks.map((r) => [h('dt', { style: { fontWeight: 500 } }, c(r.risk)), r.mitigation && h('dd.muted', { style: { marginBottom: '10px' } }, c(r.mitigation))]))),
        d.conditions.length > 0 && h('section.more', h('h2', t('dc.revisit')), h('ul', d.conditions.map((x) => h('li', c(x))))),
        h('section', h('h2', t('dc.votes')), votes(d)),
        sources,
        open.length > 0 && h('section.more', h('h2', t('dc.open')), h('ul', open.map((o) => h('li', h('b', `${t('obj.n', { n: o.number })}:`), ` ${o.title}`)))),
        h('p.muted.small', [t('dc.who', { n: spoke.length }), absent.length > 0 && t('dc.absent', { who: absent.map(nameOf).join('، ') }), fmt.dateTime(d.created_at)].filter(Boolean).join(' '))),
      earlier.map((x) => h('details.no-print', h('summary', t('dc.prev')), h('div.more', dirOf(m.language), h('h3', x.title), h('p', c(x.summary)), votes(x)))),
    ],
  };
}

export function decisionMarkdown(m) {
  const d = m.decisions.find((x) => x.is_final) || m.decisions.at(-1);
  const { by, spoke, absent, open } = people(m);
  const L = [`# ${d.title}`, ''];
  L.push(`**${m.task_title}**`, '', `${outcomeText(d.outcome, d.votes)} · ${fmt.dateTime(d.created_at)}`, '', d.summary, '');
  if (d.rationale) L.push(`## ${t('dc.why')}`, '', d.rationale, '');
  if (d.actions.length) L.push(`## ${t('dc.actions')}`, '', ...d.actions.map((a, i) => `${i + 1}. ${[a.what, a.when, a.measure].filter(Boolean).join(' — ')}`), '');
  if (d.risks.length) L.push(`## ${t('dc.risks')}`, '', ...d.risks.map((r) => `- ${r.risk}${r.mitigation ? `: ${r.mitigation}` : ''}`), '');
  if (d.conditions.length) L.push(`## ${t('dc.revisit')}`, '', ...d.conditions.map((c) => `- ${c}`), '');
  L.push(`## ${t('dc.votes')}`, '', `- ${nameOf(by(d.author_member_id))}: ${t('dc.author')}`, ...d.votes.map((v) => `- ${nameOf(by(v.member_id))}: ${t(`vt.${v.vote}`)}${v.reason ? `. ${v.reason}` : ''}`), '');
  if (open.length) L.push(`## ${t('dc.open')}`, '', ...open.map((o) => `- ${t('obj.n', { n: o.number })}: ${o.title}`), '');
  const { used } = splitSources(m, d);
  L.push(`## ${t('ws.title')}`, '', m.sources.length ? t(used.length ? 'ws.check' : 'ws.uncited') : t('ws.nosearch'), '', ...used.map((x) => `- [S${x.number}] ${sourceName(x)}: <${x.url}>`), ...(used.length ? [''] : []));
  L.push(t('dc.who', { n: spoke.length }) + (absent.length ? ` ${t('dc.absent', { who: absent.map(nameOf).join('، ') })}` : ''));
  L.push('', ...m.members.map((x) => `- ${nameOf(x)}`));
  return `${L.join('\n')}\n`;
}
