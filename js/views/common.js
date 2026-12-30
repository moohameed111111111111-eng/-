import { citedNumbers, errText, ext, fmt, h, hostOf, icon, nameOf, said, sourceName } from '../ui.js';
import { t } from '../i18n.js';

const TONE = { running: 'busy', completed: 'ok', paused: 'warn', interrupted: 'warn', cancelled: '', failed: 'bad' };
export const statusTag = (s) => h('span.state', { class: TONE[s] }, t(`st.${s}`));
export const head = (title, sub, ...actions) => h('header.head', h('div', h('h1', { tabindex: '-1' }, title), sub && h('p', sub)), actions.some(Boolean) && h('div.row', actions));

// Who said it — only the alias name is shown; no real model or provider identity leaks to the UI.
export const by = (r, who) => h('div.by', who, r.latency_ms != null ? h('small.ltr', fmt.secs(r.latency_ms)) : null);

// What was searched, by whom, and the exact extracts that reached the members.
export const hasSearch = (m) => m.searches.length > 0; // none in sessions held before the app could search
export function searchBody(m, open) {
  const asked = m.searches.filter((x) => x.query);
  if (m.searches[0].status === 'skipped') return [h('p.muted', t('ws.none', { why: errText(m.searches[0].code) }))];
  const author = m.members.find((x) => x.member_id === asked[0]?.author_member_id);
  const busy = m.searches.some((x) => x.status === 'running');
  return [
    busy && h('p', t('ws.running')),
    asked.length > 0 && h('div', h('p', author ? t('ws.by', { who: nameOf(author) }) : t('ws.bytitle')),
      h('ul.queries', asked.map((x) => h('li', icon(x.status === 'failed' ? 'alert' : 'search'), h('div', h('bdi', x.query), x.status === 'failed' && h('p.small.muted', errText(x.code))))))),
    ...(!busy && asked.some((x) => x.status === 'ok') ? (m.sources.length ? [h('p', t('ws.got', { n: m.sources.length })),
      h('ol.sources', m.sources.map((x) => h('li', h('details', { open: open.has(x.id), ontoggle: (e) => { if (e.target.open) open.add(x.id); else open.delete(x.id); } },
        h('summary', h('span', h('b.ltr', `S${x.number}`), ' ', h('bdi', sourceName(x)), ' ', h('span.muted.small.ltr', hostOf(x.url)))),
        h('div.more', h('p.small', { dir: 'auto' }, x.content), h('p.small', ext(x.url, t('ws.open'))))))))] : [h('p.muted', t('ws.empty'))]) : []),
  ].filter(Boolean);
}
export const sourceItem = (x) => h('li', h('b.ltr', `S${x.number}`), ' ', ext(x.url, h('bdi', sourceName(x))), ' ', h('span.muted.small.ltr', hostOf(x.url)));

// Every place in the decision where a source number can appear, votes included.
export function splitSources(m, d) {
  const text = [d.summary, d.rationale, ...d.actions.flatMap((a) => [a.what, a.when, a.measure]), ...d.risks.flatMap((r) => [r.risk, r.mitigation]), ...d.conditions, ...d.votes.map((v) => v.reason)].join('\n');
  const n = citedNumbers(text);
  return { used: m.sources.filter((x) => n.has(x.number)), rest: m.sources.filter((x) => !n.has(x.number)) };
}

export function outcomeText(outcome, votes = []) {
  if (outcome === 'unanimous' && votes.some((v) => v.vote === 'reservations')) return t('oc.reserv');
  return t(`oc.${outcome}`);
}

export const decisionItem = (m) => h('li', h('a.item', { href: m.kind === 'work' ? `#/c/${m.task_id}` : `#/decisions/${m.id}` },
  h('div', h('b', said(m.result_title || m.decision_title || m.task_title)), h('div.meta', h('span', said(m.task_title)), h('span', m.kind === 'work' ? t('kind.task.done') : outcomeText(m.outcome, m.votes)), h('span', fmt.date(m.finished_at || m.created_at))))));
