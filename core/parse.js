import { clean } from './util.js';

// Models wrap JSON in prose, code fences or <think> blocks. Extract the object without guessing at
// content: if nothing parses, the caller keeps the raw text and records it as unstructured.
export function extractJson(text) {
  const s = String(text || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();
  const candidates = [s];
  for (const m of s.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) candidates.push(m[1].trim());
  const span = firstObject(s);
  if (span) candidates.push(span);
  for (const c of candidates) {
    for (const v of [c, c.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        const j = JSON.parse(v);
        if (j && typeof j === 'object' && !Array.isArray(j)) return j;
      } catch { /* try next */ }
    }
  }
  return null;
}

function firstObject(s) {
  const start = s.indexOf('{');
  if (start < 0) return null;
  let depth = 0, str = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (str) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') str = false; continue; }
    if (ch === '"') str = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return s.slice(start, i + 1);
  }
  return null;
}

const str = (v, n = 4000) => clean(typeof v === 'string' || typeof v === 'number' ? v : '', n);
// Titles are shown alone in lists, where a source number has nothing to point at.
const heading = (v, n) => str(v, n).replace(/\s*[[【(（]\s*S\d+[^\]】)）]*[\]】)）]/g, '').trim();
const list = (v, n, f) => (Array.isArray(v) ? v : []).slice(0, n).map(f).filter(Boolean);
const oneOf = (v, allowed, fallback) => {
  const k = str(v, 40).toLowerCase();
  return allowed.includes(k) ? k : fallback;
};
const pct = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : null; };
// Absolute Dropbox paths from a plan: no traversal, no overlong segments.
const dbxPath = (v, folder = false) => {
  const parts = str(v, 600).replace(/\\/g, '/').split('/').map((x) => x.trim()).filter((x) => x && x !== '.');
  if (parts.some((x) => x === '..' || x.length > 255)) return null;
  if (!parts.length) return folder ? '/' : null;
  return `/${parts.join('/')}`;
};

// Each normaliser returns null when the reply lacks the substance of its stage.
export const NORMALISE = {
  proposal(j) {
    const d = {
      title: heading(j.title, 200), summary: str(j.summary, 1200), analysis: str(j.analysis), proposal: str(j.proposal),
      steps: list(j.steps, 10, (x) => str(x, 500)), risks: list(j.risks, 8, (x) => str(x, 500)),
      assumptions: list(j.assumptions, 8, (x) => str(x, 500)), confidence: pct(j.confidence),
    };
    return d.proposal || d.summary ? d : null;
  },
  discussion(j, { roles, self }) {
    const comments = list(j.comments, 8, (c) => {
      const to = oneOf(c?.to, roles, null);
      const text = str(c?.text, 1500);
      return to && to !== self && text ? { to, stance: oneOf(c?.stance, ['support', 'extend', 'question', 'differ'], 'extend'), text } : null;
    });
    const d = { comments, synthesis: str(j.synthesis, 2000) };
    return comments.length || d.synthesis ? d : null;
  },
  objections(j, { roles, self }) {
    if (!Array.isArray(j.objections)) return null;
    const objections = list(j.objections, 3, (o) => {
      const to = oneOf(o?.to, roles, null);
      const body = str(o?.body, 1500);
      if (!to || to === self || !body) return null;
      return {
        to, body, severity: oneOf(o?.severity, ['low', 'medium', 'high', 'blocking'], 'medium'),
        title: heading(o?.title, 160) || body.slice(0, 80), suggestion: str(o?.suggestion, 1000),
      };
    });
    if (j.objections.length && !objections.length) return null;
    return { objections, note: str(j.note, 800) };
  },
  rebuttals(j, { ids }) {
    const seen = new Set();
    const rebuttals = list(j.rebuttals, 20, (r) => {
      const id = str(r?.id, 20).toUpperCase();
      const body = str(r?.body, 1500);
      const stance = oneOf(r?.stance, ['accept', 'partial', 'reject'], null);
      if (!ids.includes(id) || seen.has(id) || !body || !stance) return null;
      seen.add(id);
      return { id, stance, body, change: str(r?.change, 1000) };
    });
    return rebuttals.length ? { rebuttals } : null;
  },
  review(j, { ids }) {
    const seen = new Set();
    const d = {
      revised_proposal: str(j.revised_proposal), changes: list(j.changes, 10, (x) => str(x, 500)),
      objection_reviews: list(j.objection_reviews, 20, (r) => {
        const id = str(r?.id, 20).toUpperCase();
        const verdict = oneOf(r?.verdict, ['resolved', 'unresolved'], null);
        if (!ids.includes(id) || seen.has(id) || !verdict) return null;
        seen.add(id);
        return { id, verdict, note: str(r?.note, 800) };
      }),
    };
    return d.revised_proposal || d.objection_reviews.length ? d : null;
  },
  decision(j) {
    const d = {
      title: heading(j.title, 200), summary: str(j.summary, 2000), rationale: str(j.rationale),
      actions: list(j.actions, 12, (a) => {
        const what = str(typeof a === 'string' ? a : a?.what, 500);
        return what ? { what, when: str(a?.when, 120), measure: str(a?.measure, 300) } : null;
      }),
      risks: list(j.risks, 10, (r) => {
        const risk = str(typeof r === 'string' ? r : r?.risk, 500);
        return risk ? { risk, mitigation: str(r?.mitigation, 500) } : null;
      }),
      conditions: list(j.conditions, 8, (x) => str(x, 500)), confidence: pct(j.confidence),
    };
    return d.title && d.summary ? d : null;
  },
  // The chair's side of the conversation: always something said to the user, plus a plan once the task is clear.
  brief(j, { roles }) {
    const p = j.plan && typeof j.plan === 'object' ? j.plan : null;
    const parts = [];
    for (const x of Array.isArray(p?.parts) ? p.parts.slice(0, 6) : []) {
      const to = oneOf(x?.to, roles, null);
      const instructions = str(x?.instructions, 2500);
      if (!to || !instructions) return null; // a plan with a lost part must not be offered as complete
      // A part may wait only for earlier ones, so the work can never lock itself.
      const needs = [...new Set((Array.isArray(x.needs) ? x.needs : [x.needs]).map((n) => Number(String(n ?? '').replace(/\D/g, ''))))].filter((n) => n >= 1 && n <= parts.length);
      parts.push({ to, title: heading(x.title, 160) || instructions.slice(0, 80), instructions, output: str(x.output, 600), needs });
    }
    // Parse actions (generate_image, search_web, analyze_image) and the
    // Dropbox actions the engine runs at work start (see dropbox-actions.mjs).
    const DBX = ['dropbox_list', 'dropbox_search', 'dropbox_read', 'dropbox_folder', 'dropbox_move', 'dropbox_share', 'dropbox_upload', 'dropbox_upload_result'];
    const actions = [];
    for (const a of Array.isArray(p?.actions) ? p.actions.slice(0, 10) : []) {
      const type = oneOf(a?.type, ['generate_image', 'search_web', 'analyze_image', ...DBX], null);
      if (!type) continue;
      const forPartRaw = Number(String(a?.forPart ?? '').replace(/\D/g, ''));
      const forPart = forPartRaw >= 1 && forPartRaw <= parts.length ? forPartRaw : null;
      if (DBX.includes(type)) {
        const folder = dbxPath(a?.folder ?? a?.path, true) || '/';
        if (type === 'dropbox_search') { const prompt = str(a?.prompt, 200); if (prompt) actions.push({ type, prompt, forPart }); }
        else if (type === 'dropbox_list') actions.push({ type, folder, forPart });
        else if (type === 'dropbox_upload') { if (forPart) actions.push({ type, folder, forPart }); }
        else if (type === 'dropbox_upload_result') actions.push({ type, folder, forPart });
        else if (type === 'dropbox_move') { const from = dbxPath(a?.from); const to = dbxPath(a?.to); if (from && to && from !== to) actions.push({ type, from, to, forPart }); }
        else { const path = dbxPath(a?.path); if (path) actions.push({ type, path, forPart }); }
        continue;
      }
      const prompt = str(a?.prompt, 2000);
      if (prompt) actions.push({ type, prompt, forPart });
    }
    const plan = parts.length ? { goal: str(p.goal, 800), deliverable: str(p.deliverable, 800), facts: list(p.facts, 12, (x) => str(x, 400)), parts, actions } : null;
    if (p && !plan) return null;
    const message = str(j.message, 3000) || plan?.goal || '';
    return message ? { message, plan } : null;
  },
  notes(j, { numbers }) {
    if (!Array.isArray(j.notes)) return null;
    const notes = list(j.notes, 6, (n) => {
      const part = Number(String(n?.part ?? '').replace(/\D/g, ''));
      const text = str(n?.text, 1200);
      return numbers.includes(part) && text ? { part, must: n.must === true || n.must === 'true', text } : null;
    });
    if (j.notes.length && !notes.length) return null;
    return { notes, comment: str(j.comment, 800) };
  },
  vote(j) {
    const vote = oneOf(j.vote, ['approve', 'reservations', 'reject'], null);
    return vote ? { vote, reason: str(j.reason, 1200) } : null;
  },
};
