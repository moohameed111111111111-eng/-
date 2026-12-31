// Pure derivations for the Work command center. Everything here is computed
// from the meeting object the server already sends (meetingView): no event,
// state or progress is invented — if the data is not there, nothing shows.

export const PHASES = ['start', 'planning', 'distribution', 'execution', 'review', 'problems', 'final'];
const STAGE_PHASE = {
  parts: 'execution', notes: 'review', revise: 'review', result: 'final',
  independent: 'execution', sharing: 'execution', discussion: 'execution',
  objections: 'review', rebuttals: 'review', review: 'review', decision: 'final',
};

const num = (x) => {
  const n = Number(x);
  if (Number.isFinite(n) && n > 0) return n;
  const d = x ? Date.parse(x) : NaN;
  return Number.isFinite(d) ? d : 0;
};
const maxAt = (rows) => rows.reduce((a, r) => Math.max(a, num(r?.created_at)), 0);
const minAt = (rows) => rows.reduce((a, r) => { const n = num(r?.created_at); return n && (!a || n < a) ? n : a; }, 0);
const chairOf = (m) => (m?.members || []).find((x) => x.is_chair) || (m?.members || [])[0] || null;
const allReplies = (m) => [...(m?.work || []), ...(m?.responses || [])];

// Per-stage state, mirroring exactly how the run view colours its steps.
export function stageStates(m) {
  const running = m?.status === 'running';
  return (m?.stages || []).map((s) => {
    const r = (m.rounds || []).find((x) => x.stage === s);
    const state = r?.status === 'completed' ? 'done' : running && s === m.stage ? 'now' : r ? 'halt' : 'todo';
    return { stage: s, phase: STAGE_PHASE[s] || 'execution', state, round: r || null };
  });
}

export function meetingProgress(m) {
  const states = stageStates(m);
  const done = states.filter((s) => s.state === 'done').length;
  const total = states.length;
  return {
    done, total,
    percent: total ? Math.round((done / total) * 100) : 0,
    stage: m?.status === 'running' ? m.stage : null,
    states,
  };
}

// One card per seated member: real state, the part they own, last real update.
export function agentCards(m) {
  const parts = m?.parts || [];
  return (m?.members || []).map((x) => {
    const mine = parts.filter((p) => p.assigned_to === x.member_id || p.done_by === x.member_id);
    const replies = allReplies(m).filter((r) => r.member_id === x.member_id);
    const currentPart = mine.find((p) => p.status === 'working')
      || mine.find((p) => p.status !== 'done') || null;
    let state = 'idle';
    if (x.state === 'unavailable') state = 'unavailable';
    else if (x.activity === 'thinking') state = 'thinking';
    else if (x.activity === 'waiting' || x.wait_until) state = 'waiting'; // throttled: mirrors the run view's own waiting rule
    else if (x.activity && x.activity !== 'idle') state = 'working';
    else if (currentPart?.status === 'working') state = 'working';
    else if (currentPart) state = 'waiting';
    return {
      member: x, state, currentPart, parts: mine,
      lastAt: maxAt(replies),
      okReplies: replies.filter((r) => r.status === 'ok').length,
      until: num(x.wait_until),
    };
  });
}

// The live activity feed: one entry per real thing the system recorded,
// newest first. Kinds: start, plan, distribute, part_result, reply,
// peer_review, revision, problem, objection, retry, decision, result,
// delivered, search.
export function buildActivity(m, limit = 48) {
  if (!m) return [];
  const ev = [];
  const chair = chairOf(m);
  const chairId = chair?.member_id || null;
  const push = (kind, phase, member_id, at, extra = {}) => ev.push({ kind, phase, member_id, at: num(at), ...extra });

  push('start', 'start', chairId, m.created_at);
  const parts = m.parts || [];
  if (parts.length) {
    push('plan', 'planning', chairId, minAt(parts) || m.created_at, { n: parts.length });
    for (const p of parts) push('distribute', 'distribution', chairId, p.created_at, { part_id: p.id });
  }

  const seenPart = new Set();
  for (const r of m.work || []) {
    if (r.status === 'failed') { push('problem', 'problems', r.member_id, r.created_at, { why: r.error_code || '', part_id: r.part_id || null }); continue; }
    if (r.status !== 'ok') continue;
    if (r.kind === 'work' && r.part_id && !seenPart.has(r.part_id)) { seenPart.add(r.part_id); push('part_result', 'execution', r.member_id, r.created_at, { part_id: r.part_id, reply_id: r.id }); }
    else if (r.kind === 'notes') push('peer_review', 'review', r.member_id, r.created_at, { reply_id: r.id });
    else if (r.kind === 'revision') push('revision', 'review', r.member_id, r.created_at, { part_id: r.part_id || null, reply_id: r.id });
    else if (r.kind === 'result') push('result', 'final', r.member_id, r.created_at, { reply_id: r.id, title: r.data?.title || '' });
  }
  for (const r of m.responses || []) {
    if (r.status === 'failed') { push('problem', 'problems', r.member_id, r.created_at, { why: r.error_code || '' }); continue; }
    if (r.status === 'ok' && r.kind === 'proposal') push('reply', 'execution', r.member_id, r.created_at, { reply_id: r.id });
  }
  for (const o of m.objections || []) {
    push('objection', 'review', o.from_member_id, o.created_at, { title: o.title || '', unresolved: o.status === 'unresolved' });
  }
  for (const d of m.decisions || []) {
    if (Number(d.version) > 1) push('retry', 'review', d.author_member_id, d.created_at, { n: d.version });
    if (d.is_final) push('decision', 'final', d.author_member_id, d.created_at, { title: d.title || '', decision_id: d.id });
  }
  const bySearch = new Map();
  for (const s of m.sources || []) bySearch.set(s.search_id, (bySearch.get(s.search_id) || 0) + 1);
  for (const s of m.searches || []) {
    if (s.status === 'ok') {
      const researcher = (m.members || []).find((x) => x.role_key === 'researcher')?.member_id || null;
      push('search', 'execution', s.member_id || researcher, s.created_at, { n: bySearch.get(s.id) || 0 });
    }
  }
  for (const x of m.members || []) {
    if (x.state === 'unavailable') {
      push('problem', 'problems', x.member_id, maxAt(allReplies(m).filter((r) => r.member_id === x.member_id)) || m.finished_at || m.created_at, { why: x.reason || '' });
    }
  }
  const hasFinal = (m.decisions || []).some((d) => d.is_final) || (m.work || []).some((r) => r.kind === 'result' && r.status === 'ok');
  if (m.status === 'completed' && hasFinal) push('delivered', 'final', chairId, m.finished_at);

  return ev.filter((e) => e.at > 0).sort((a, b) => b.at - a.at).slice(0, limit);
}

// Timeline phases derived from stage states plus the parts/decisions present.
export function buildTimeline(m) {
  const states = stageStates(m);
  const phaseState = (phase) => {
    const ss = states.filter((s) => s.phase === phase);
    if (!ss.length) return 'todo';
    if (ss.some((s) => s.state === 'now')) return 'now';
    if (ss.every((s) => s.state === 'done')) return 'done';
    if (ss.some((s) => s.state === 'halt')) return 'halt';
    if (ss.some((s) => s.state !== 'todo')) return 'now';
    return 'todo';
  };
  const parts = m?.parts || [];
  const finalDecision = (m?.decisions || []).find((d) => d.is_final);
  const resultOk = (m?.work || []).some((r) => r.kind === 'result' && r.status === 'ok');
  const problems = (m?.work || []).concat(m?.responses || []).filter((r) => r.status === 'failed').length
    + (m?.members || []).filter((x) => x.state === 'unavailable').length
    + (m?.objections || []).filter((o) => o.status === 'unresolved').length;
  const planningDone = m?.kind !== 'work' ? states.some((s) => s.state === 'done') : (parts.length > 0 || !!m?.plan);
  const distributionDone = m?.kind === 'work'
    ? parts.length > 0
    : states.find((s) => s.stage === 'sharing')?.state === 'done';
  const rows = {
    start: { state: m ? 'done' : 'todo', at: num(m?.created_at), count: 0 },
    planning: { state: !m ? 'todo' : planningDone ? 'done' : 'todo', at: minAt(parts), count: parts.length },
    distribution: { state: !m ? 'todo' : distributionDone ? 'done' : 'todo', at: maxAt(parts), count: parts.length },
    execution: {
      state: phaseState('execution'),
      at: maxAt((m?.work || []).filter((r) => r.kind === 'work') || []),
      count: parts.length ? `${parts.filter((p) => p.status === 'done').length}/${parts.length}` : (m?.responses || []).filter((r) => r.status === 'ok').length,
    },
    review: {
      state: phaseState('review'),
      at: maxAt((m?.work || []).filter((r) => r.kind === 'notes' || r.kind === 'revision')),
      count: (m?.objections || []).length,
    },
    problems: { state: problems ? 'halt' : 'todo', at: 0, count: problems },
    final: {
      state: finalDecision || resultOk ? 'done' : phaseState('final'),
      at: num(finalDecision?.created_at || m?.finished_at),
      count: finalDecision ? 1 : 0,
    },
  };
  return PHASES.map((phase) => ({ phase, ...rows[phase] }));
}

export function chairSummary(m) {
  const chair = chairOf(m);
  const decisions = m?.decisions || [];
  const final = decisions.find((d) => d.is_final) || decisions.at(-1) || null;
  const result = (m?.work || []).find((r) => r.kind === 'result' && r.status === 'ok') || null;
  return {
    chair,
    agentsTotal: (m?.members || []).length,
    agentsActive: (m?.members || []).filter((x) => x.state !== 'unavailable').length,
    finalDecision: final ? { title: final.title || '', outcome: final.outcome || '', summary: final.summary || '', author_member_id: final.author_member_id, id: final.id } : null,
    resultTitle: result?.data?.title || '',
    doneParts: (m?.parts || []).filter((p) => p.status === 'done').length,
    totalParts: (m?.parts || []).length,
    unresolved: (m?.objections || []).filter((o) => o.status === 'unresolved').length,
    replies: m?.replies ?? allReplies(m || {}).filter((r) => r.status === 'ok').length,
  };
}
