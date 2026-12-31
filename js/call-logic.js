// Pure planning logic for multi-model voice calls: who speaks, in which order,
// and how saved call records are kept. No DOM here, so it can be unit-tested.
export const CALL_MODES = ['normal', 'roundrobin', 'specific', 'discussion'];
export const MAX_CALL_MEMBERS = 4;
export const CALL_HISTORY_KEY = 'council.calls.v1';
export const CALL_HISTORY_MAX = 20;

export const cleanSpoken = (text, cap = 1600) => {
  let s = String(text || '').trim();
  if (s.startsWith('{')) { try { s = String(JSON.parse(s).message || s); } catch { /* keep the raw text */ } }
  return s.replace(/[#>*_`]/g, '').replace(/\s+/g, ' ').trim().slice(0, cap);
};

// A member may join a call when enabled and its model is not blocked right now
// (quota reached or no key configured). Blocked members stay visible as
// "disconnected" instead of being silently invented away.
export const memberAvailable = (m) => !!m && m.enabled !== false && !m.blocker;
export const availableMembers = (members = []) => (members || []).filter(memberAvailable);

// The coordinator's plan for one user turn. `speakers` lists member ids in the
// order they will be heard; `followUp` asks for a second, reactive round.
export function buildPlan({ mode = 'normal', members = [], targetId = null, turn = 0 } = {}) {
  const all = (members || []).slice(0, MAX_CALL_MEMBERS);
  const ready = availableMembers(all).map((m) => m.id);
  const norm = CALL_MODES.includes(mode) ? mode : 'normal';
  if (norm === 'specific') {
    const target = targetId && all.some((m) => m.id === targetId) ? targetId : (ready[0] || all[0]?.id || null);
    return { mode: norm, speakers: target ? [target] : [], followUp: false, targetId: target };
  }
  if (norm === 'roundrobin' && ready.length > 1) {
    const cut = ((turn % ready.length) + ready.length) % ready.length;
    return { mode: norm, speakers: [...ready.slice(cut), ...ready.slice(0, cut)], followUp: false, targetId: null };
  }
  return { mode: norm, speakers: ready, followUp: norm === 'discussion', targetId: null };
}

// Saved call records live only on this device, and only when the user opts in
// at call setup. Audio is never recorded; lines are the transcript texts.
export function loadHistory(storage) {
  try {
    const raw = storage?.getItem?.(CALL_HISTORY_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

export function appendHistory(storage, entry) {
  const list = [entry, ...loadHistory(storage)].slice(0, CALL_HISTORY_MAX);
  try { storage?.setItem?.(CALL_HISTORY_KEY, JSON.stringify(list)); } catch { /* storage unavailable: keep the call, skip the record */ }
  return list;
}

export function deleteHistory(storage, index) {
  const list = loadHistory(storage).filter((_, i) => i !== index);
  try { storage?.setItem?.(CALL_HISTORY_KEY, JSON.stringify(list)); } catch { /* ignore */ }
  return list;
}

export function clearHistory(storage) {
  try { storage?.removeItem?.(CALL_HISTORY_KEY); } catch { /* ignore */ }
  return [];
}
