import { act, arrange, avatar, cited, citedNumbers, copyButton, dirOf, errText, fmt, h, icon, link, nameOf, note, rich, saveText } from '../ui.js';
import { post } from '../api.js';
import { t } from '../i18n.js';
import { by, hasSearch, outcomeText, searchBody, sourceItem, splitSources } from './common.js';
import { collectCreated, dropboxResultsPanel, filesPanel, outputsSection, workContent } from '../work-files.js';
import { decisionMarkdown } from './decisions.js';
import { buildCharacterHead } from '../character.js';
import { analyze, profileFor, selectEmoji } from '../character-engine.js';
import { reactionBar } from '../reactions.js';

// One debate or one divided task inside a conversation: the steps the council took, then its answer.
// The steps open and close by themselves while the council works, until the reader opens or closes one.
const HALTED = ['paused', 'interrupted', 'cancelled'];
const li = (xs) => h('ul', xs.map((x) => h('li', x)));
const block = (label, body, text = false) => body && (text || body.length > 0) && h('div', h('h5', label), text ? h('p', body) : li(body));
const took = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? t('time.s', { s }) : t('time.ms', { m: Math.floor(s / 60), s: s % 60 }); };

export function runView(first, { onchange }) {
  let m = first;
  const work = m.kind === 'work';
  const kept = new Map(); const keep = (key, build) => { if (!kept.has(key)) kept.set(key, build()); return kept.get(key); }; // a stored reply never changes, so its node is built once
  const openSources = new Set();
  const member = (id) => m.members.find((x) => x.member_id === id);
  const role = (r) => m.members.find((x) => x.role_key === r);
  const who = (x) => h('span.name', { class: `s-${x?.role_key}` }, nameOf(x));
  const c = (text) => cited(text, m.sources);

  const status = h('span.state'); const notice = h('div'); const answer = h('div');
  const line = h('span'); const steps = h('ol.steps-list');
  // ---- new: work progress bar ----
  const progressBar = h('div.work-progress');
  const progressLabel = h('div.work-progress-label');
  const progressWrap = h('div', { style: 'margin: 8px 0' }, progressLabel, progressBar);
  const filesBox = h('div'); // files in play while the agents work (uploads + what they created)
  const dbxBox = h('div'); // planned Dropbox actions and their outcomes, live
  const createdCache = new Map();
  const log = fold('steps-log', line, steps);
  const el = h('section.run', { 'aria-label': t(work ? 'rn.work' : 'rn.debate') },
    h('span.who.table', h('img', { src: '/icons/icon.svg', alt: '', width: 38, height: 38 })), h('div.by', h('b', t('rn.council')), status),
    h('div.run-body', work ? progressWrap : null, work ? filesBox : null, work ? dbxBox : null, log.el, notice, answer));

  // A section that follows the work until the reader touches it.
  function fold(cls, head, body) {
    let touched = false;
    const box = h('details', { class: cls }, h('summary', { onclick: () => { touched = true; } }, head), body);
    return { el: box, set: (open, still) => { if (!touched && !(still && box.open)) box.open = open; } };
  }

  function step(key, name, state, count, body, { now, still }) {
    const s = keep(`step-${key}`, () => {
      const head = h('span.step-head'); const inside = h('div.step-body');
      return { row: h('li.step'), plain: h('div.plain'), mark: h('span.mark'), label: h('span'), head, inside, fold: fold('', head, inside) };
    });
    s.row.dataset.state = state; s.label.replaceChildren(h('b', name), count ? h('span.muted.small', ` · ${count}`) : '');
    if (now) s.row.setAttribute('aria-current', 'step'); else s.row.removeAttribute('aria-current');
    arrange(body.length ? s.head : s.plain, [s.mark, s.label]); arrange(s.inside, body); arrange(s.row, [body.length ? s.fold.el : s.plain]);
    s.fold.set(now, still);
    return s.row;
  }

  // ---- a debate -------------------------------------------------------------------------------
  function content(r) {
    const d = r.data;
    if (r.status === 'failed') return [h('p.muted', t('rm.failed', { why: errText(r.error_code) }))];
    if (!r.structured || !d) return [h('p.muted.small', t('rm.raw')), h('p', { dir: 'auto' }, r.content)];
    switch (r.kind) {
      case 'proposal': return [
        d.title && h('h4', d.title), d.summary && h('p', c(d.summary)), d.proposal && d.proposal !== d.summary && h('p', c(d.proposal)),
        d.confidence != null && h('span.muted.small', t('rm.conf', { n: d.confidence })),
        (d.analysis || d.steps.length || d.risks.length || d.assumptions.length) && h('details', h('summary', t('rm.more')),
          h('div.more', block(t('rm.analysis'), d.analysis && c(d.analysis), true), block(t('rm.steps'), d.steps.map(c)), block(t('rm.risks'), d.risks.map(c)), block(t('rm.assume'), d.assumptions.map(c))))];
      case 'discussion': return [
        ...d.comments.map((x) => h('div.reply-to', h('div', h('span.stance', `${t(`stance.${x.stance}`)} `), who(role(x.to))), h('p', c(x.text)))),
        d.synthesis && h('p', h('b', `${t('rm.synth')}: `), c(d.synthesis))];
      case 'objections': return d.objections.length ? d.objections.map((o) => h('div.reply-to',
        h('div.row', h('span.sev', { class: o.severity }, t(`sev.${o.severity}`)), h('span', `${t('to')} `, who(role(o.to)))), h('b', o.title), h('p', c(o.body))))
        : [h('p', d.note ? c(d.note) : t('rm.noobj'))];
      case 'rebuttals': return d.rebuttals.map((x) => h('div.reply-to', h('div', h('b', t('obj.n', { n: x.id.slice(1) })), ' ', h('span.stance', t(`rb.${x.stance}`))), h('p', c(x.body)), x.change && h('p.muted', `${t('db.change')}: `, c(x.change))));
      case 'review': return [
        ...d.objection_reviews.map((x) => h('p', h('b', `${t('obj.n', { n: x.id.slice(1) })}:`), ` ${t(`os.${x.verdict}`)}${x.note ? ': ' : ''}`, c(x.note))),
        d.revised_proposal && h('p', c(d.revised_proposal)), d.changes.length > 0 && h('details', h('summary', t('rm.changes')), h('div.more', li(d.changes.map(c))))];
      case 'decision': return [h('h4', d.title), h('p', c(d.summary))];
      case 'vote': return [h('p', h('b', t(`vt.${d.vote}`)), d.reason && [': ', c(d.reason)])];
      default: return [h('p', r.content)];
    }
  }
  const speech = (r, ...body) => {
    const x = member(r.member_id);
    const profile = profileFor(x);
    const a = analyze(r.content || '', { profile });
    const head = x ? buildCharacterHead(x, {
      emotion: a.emotion === 'idle' ? 'calm' : a.emotion,
      intensity: a.intensity,
      outfit: a.topicScore >= 1.4 ? a.outfit : 'none',
    }) : avatar(x);
    return h('article.speech', { class: `s-${x?.role_key} ${r.status}`, ...dirOf(m.language) }, h('span.who', head),
      h('div', by(r, h('b', nameOf(x))), body, reactionBar({ msgKey: `run:${m.id}:${r.id}`, autoEmoji: selectEmoji(a.emotion, a.intensity, { profile, seed: r.content || '' }) })));
  };

  function debateBody(stage, round) {
    if (!round) return { body: [] };
    const said = m.responses.filter((x) => x.round_id === round.id);
    if (stage === 'sharing') {
      const cut = m.shares.filter((x) => x.truncated).length;
      return { body: [keep(`sharing-${round.status}`, () => h('p.muted', t('rm.shared', { n: m.responses.filter((x) => x.kind === 'proposal' && x.status === 'ok').length }), cut > 0 && ` ${t('rm.cut', { n: cut })}`))] };
    }
    if (stage === 'rebuttals' && round.status === 'completed' && !said.length) return { body: [keep('noreb', () => h('p.muted', t('rm.noreb')))] };
    return { body: said.map((r) => keep(r.id, () => speech(r, content(r)))), count: said.filter((r) => r.status === 'ok').length };
  }

  function decision() {
    const d = m.decisions.find((x) => x.is_final);
    if (!d) return null;
    return keep(`d-${d.id}`, () => {
      const open = m.objections.filter((o) => o.status === 'unresolved');
      const { used } = splitSources(m, d);
      const tally = [{ id: d.author_member_id, text: t('dc.author') }, ...d.votes.map((v) => ({ id: v.member_id, text: t(`vt.${v.vote}`) }))];
      return h('article.answer', dirOf(m.language),
        h('h2', d.title), h('p.lead', c(d.summary)),
        d.actions.length > 0 && h('div', h('h3', t('dc.actions')), h('ol.todo', d.actions.map((a) => h('li', c(a.what), (a.when || a.measure) && h('p.muted.small', c([a.when, a.measure].filter(Boolean).join(' · '))))))),
        h('div.vote-line', h('b', outcomeText(d.outcome, d.votes)), d.confidence != null && h('span.muted', t('dc.conf', { n: d.confidence }))),
        h('ul.tally', tally.map((v) => h('li', { class: `s-${member(v.id)?.role_key}` }, h('span.name', nameOf(member(v.id))), h('span', v.text)))),
        (d.rationale || d.risks.length > 0 || d.conditions.length > 0 || open.length > 0) && h('details', h('summary', t('rn.why')), h('div.more',
          block(t('dc.why'), d.rationale && c(d.rationale), true), block(t('dc.risks'), d.risks.map((r) => [c(r.risk), r.mitigation && [': ', c(r.mitigation)]])),
          block(t('dc.revisit'), d.conditions.map(c)), block(t('dc.open'), open.map((o) => `${nameOf(member(o.from_member_id))}: ${o.title}`)))),
        (used.length ? h('div', h('h3', t('ws.cited')), h('p.muted.small', t('ws.check')), h('ul.sources', used.map(sourceItem))) : h('p.muted.small', t(m.sources.length ? 'ws.uncited' : 'ws.nosearch'))),
        h('footer.tools', copyButton(() => decisionMarkdown(m)), link(`#/decisions/${m.id}`, t('rn.full'), 'btn quiet tool'), m.objections.length > 0 && link(`#/debate?meeting=${m.id}`, `${t('sg.objections')}: ${m.objections.length}`, 'btn quiet tool')));
    });
  }

  // ---- divided work ---------------------------------------------------------------------------
  // Work replies: prose stays rich text, but file blocks become proper cards
  // and generated images a gallery, credited to the member who wrote them.
  const text = (r) => [...workContent(r.content, { by: member(r.member_id), sources: m.sources }), r.data?.unfinished && h('p.small.muted', t('wk.unfinished')), r.data?.continued && h('p.small.muted', t('wk.continued')), r.data?.cut && h('p.small.muted', t('wk.cut', { n: r.data.cut }))];

  function part(p) {
    const replies = m.work.filter((r) => r.part_id === p.id);
    const good = replies.filter((r) => r.status === 'ok');
    const last = good.at(-1); const owner = member(p.done_by || p.assigned_to);
    return keep(`part-${p.id}-${p.status}-${p.done_by}-${replies.length}`, () => h('li', { class: `s-${owner?.role_key}` }, h('span.who', avatar(owner)), h('div',
      h('div.row.between', h('b', `${p.number}. ${p.title}`), h('span.state.small', { class: p.status === 'done' ? 'ok' : p.status === 'working' ? 'busy' : '' }, t(p.status === 'done' ? 'wk.done' : p.status === 'working' ? 'wk.doing' : 'wk.waiting'))),
      last ? by(last, h('span.name', nameOf(owner))) : h('p.small', h('span.name', nameOf(owner)), p.status === 'waiting' && p.needs.length > 0 && h('span.muted', ` · ${t('ch.after', { n: p.needs.join('، ') })}`)),
      replies.filter((r) => r.status === 'failed').map((r) => h('p.small.muted', `${nameOf(member(r.member_id))}: ${t('rm.failed', { why: errText(r.error_code) })}`)),
      p.done_by && p.done_by !== p.assigned_to && h('p.small.muted', t('wk.handed', { from: nameOf(member(p.assigned_to)), to: nameOf(member(p.done_by)) })),
      last && h('details', h('summary', t('wk.read')), h('div.more', dirOf(m.language), text(last))),
      good.length > 1 && h('details', h('summary', t('wk.before')), h('div.more', dirOf(m.language), text(good[0]))))));
  }

  function workBody(stage) {
    const of = (kind) => m.work.filter((r) => r.kind === kind);
    if (stage === 'parts') { const list = keep('parts', () => h('ol.orders')); arrange(list, m.parts.map(part)); return { body: [list], count: `${m.parts.filter((p) => p.status === 'done').length}/${m.parts.length}` }; }
    if (stage === 'notes') {
      return { count: of('notes').filter((r) => r.status === 'ok').length, body: of('notes').map((r) => keep(r.id, () => speech(r, r.status === 'failed' ? h('p.muted', t('rm.failed', { why: errText(r.error_code) }))
        : [r.data.comment && h('p', r.data.comment), r.data.notes.map((n) => h('div.reply-to', h('div', h('b', `${t('wk.part')} ${n.part}`), ' ', h('span.stance', t(n.must ? 'wk.must' : 'wk.opt'))), h('p', n.text))), !r.data.notes.length && h('p.muted', t('wk.nonotes'))]))) };
    }
    const kind = stage === 'revise' ? 'revision' : 'result';
    return { count: stage === 'revise' ? of(kind).filter((r) => r.status === 'ok').length : 0, body: of(kind).filter((r) => r.status === 'failed' || kind === 'revision').map((r) => keep(r.id, () => speech(r, r.status === 'failed' ? h('p.muted', t('rm.failed', { why: errText(r.error_code) }))
      : [h('b', `${t('wk.part')} ${m.parts.find((p) => p.id === r.part_id)?.number ?? ''}`), h('p', r.data?.remark || t('wk.fixed'))]))) };
  }

  function result() {
    const r = m.work.find((x) => x.kind === 'result' && x.status === 'ok');
    if (!r) return null;
    const md = () => `# ${r.data.title}\n\n${r.content}${r.data.remark ? `\n\n---\n\n## ${t('wk.check')}\n\n${r.data.remark}` : ''}${m.sources.length ? `\n\n## ${t('ws.title')}\n\n${m.sources.map((s) => `- S${s.number}: ${s.title} <${s.url}>`).join('\n')}` : ''}\n`;
    return keep(r.id, () => h('article.answer.result', dirOf(m.language),
      h('h2', r.data.title), text(r),
      r.data.remark && h('div.check', h('h3', t('wk.check')), rich(r.data.remark, m.sources)),
      by(r, h('span.small.muted', `${t('wk.joined')}: ${nameOf(member(r.member_id))}`)),
      outputsSection(r.content, { by: member(r.member_id) }),
      citedNumbers(r.content).size > 0 && m.sources.length > 0 && h('div', h('h3', t('ws.title')), h('ul.sources', m.sources.map(sourceItem))),
      h('footer.tools', copyButton(md), h('button.btn.quiet.tool', { type: 'button', onclick: () => saveText(`council-result-${m.number}.md`, md(), 'text/markdown') }, icon('download'), t('act.download')))));
  }

  // ---- both -----------------------------------------------------------------------------------
  // still: the reader has scrolled up, so nothing may close and move the text under them.
  function update(next, { still = false } = {}) {
    m = next;
    const running = m.status === 'running'; const stage = running ? m.stage : null;
    const searching = m.searches.some((x) => x.status === 'running');
    const rows = m.stages.map((s) => {
      const r = m.rounds.find((x) => x.stage === s);
      const state = r?.status === 'completed' ? 'done' : running && s === stage ? 'now' : r ? 'halt' : 'todo';
      const { body, count } = work ? workBody(s) : debateBody(s, r);
      return step(s, t(`sg.${s}`), state, count ? (typeof count === 'number' ? t('rn.count', { n: count }) : count) : '', body, { now: state === 'now' && !searching, still });
    });
    if (hasSearch(m)) rows.unshift(step('search', t('ws.title'), searching ? 'now' : m.searches.some((x) => x.status === 'ok') ? 'done' : 'halt', m.sources.length ? t('rn.sources', { n: m.sources.length }) : '', searchBody(m, openSources), { now: searching, still }));
    arrange(steps, rows);

    const busy = m.members.filter((x) => x.activity === 'thinking').map(nameOf).join('، ');
    const waiting = m.members.find((x) => x.wait_until && x.activity !== 'thinking' && x.state !== 'unavailable');
    line.textContent = running ? [searching ? t('ws.running.short') : t(`sg.${stage}`), busy ? t('rn.writing', { who: busy }) : waiting ? `${nameOf(waiting)}: ${t('rm.waiting', { at: fmt.time(waiting.wait_until) })}` : ''].filter(Boolean).join(' · ')
      : [t(work ? 'rn.log.work' : 'rn.log.debate'), t('mt.replies', { n: m.replies }), m.status === 'completed' && took(m.finished_at - m.created_at)].filter(Boolean).join(' · ');
    line.className = running ? 'state busy' : '';
    // ---- new: update progress bar for work ----
    if (work && m.stages) {
      const total = m.stages.length;
      const doneIdx = m.stages.findIndex((s) => { const r = m.rounds.find((x) => x.stage === s); return r?.status !== 'completed' && !(running && s === stage); });
      const done = doneIdx < 0 ? total : doneIdx;
      progressBar.replaceChildren(...m.stages.map((s, i) => {
        const r = m.rounds.find((x) => x.stage === s);
        const cls = r?.status === 'completed' ? 'done' : running && s === stage ? 'now' : r ? 'fail' : '';
        return h('div.seg', { class: cls });
      }));
      progressLabel.replaceChildren(
        h('span', t('prog.parts', { done: Math.min(done, total), total })),
        running ? h('span', t('prog.stage', { name: t(`sg.${stage}`) })) : null);
      progressWrap.hidden = total === 0;
    }
    if (work) {
      const createdOf = (r) => {
        if (!createdCache.has(r.id)) createdCache.set(r.id, collectCreated([r], (mid) => member(mid)));
        return createdCache.get(r.id);
      };
      const entries = [
        ...(m.uploads || []).map((f) => ({ name: f.name, by: null, status: 'received', size: f.size })),
        ...m.work.flatMap(createdOf),
      ];
      const panel = filesPanel(entries);
      filesBox.replaceChildren(...(panel ? [panel] : []));
      const dbxPanel = dropboxResultsPanel(m.plan?.dropboxResults);
      dbxBox.replaceChildren(...(dbxPanel ? [dbxPanel] : []));
    }
    log.set(running || HALTED.includes(m.status), still);
    status.hidden = running || m.status === 'completed'; status.textContent = t(`st.${m.status}`); status.className = `state small ${m.status === 'failed' ? 'bad' : 'warn'}`;

    const absent = m.members.filter((x) => x.state === 'unavailable');
    notice.replaceChildren(...[
      !running && m.status !== 'completed' && note(m.status === 'failed' ? 'bad' : 'warn', 'alert', errText(m.stop_code || 'INTERNAL'),
        HALTED.includes(m.status) && h('div.row', h('button.btn.primary', { type: 'button', onclick: act(async () => { await post(`/meetings/${m.id}/resume`); await onchange(); }) }, icon('play'), t(work ? 'wk.resume' : 'act.resume')))),
      ...absent.map((x) => h('p.small.muted', `${nameOf(x)}. ${t(x.replies ? 'rm.left' : 'rm.absent', { why: errText(x.reason) })}`)),
    ].filter(Boolean));
    arrange(answer, [work ? result() : decision()]);
  }
  update(first);
  return { el, update, get answer() { return answer.firstElementChild; } };
}
