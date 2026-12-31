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

// ---- spoken-language handling -------------------------------------------------
// The reply is spoken in the language the user actually used, detected from
// the reply text itself: Arabic script -> Arabic, French words/accents ->
// French, otherwise English. Mixed Arabic+French stays Arabic (the dominant
// script wins), which matches how Moroccan speakers code-switch.
export function detectSpokenLang(text) {
  const s = String(text || '');
  const ar = (s.match(/[\u0600-\u06FF]/g) || []).length;
  const latin = (s.match(/[A-Za-zÀ-ÿ]/g) || []).length;
  if (ar > 0 && ar >= latin * 0.5) return 'ar';
  if (!latin && !ar) return 'en';
  const frWords = /\b(le|la|les|des|est|je|tu|nous|vous|pour|avec|dans|que|qui|bonjour|merci|oui|non|comment|pourquoi|aussi|très|chez|entre)\b/i;
  const accents = (s.match(/[àâéèêëîïôöùûüçÿœæ]/gi) || []).length;
  if (frWords.test(s) || accents >= 2) return 'fr';
  return 'en';
}

// Split a reply into speakable chunks at sentence boundaries so playback can
// start on the first sentence while later ones are synthesised (streaming
// feel without a streaming provider). Arabic and French punctuation included.
export function chunkSpoken(text, max = 140) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  const segs = [];
  const re = /[^.!?؟؛\n]+[.!?؟؛]*/g;
  let m;
  while ((m = re.exec(s))) { const seg = m[0].trim(); if (seg) segs.push(seg); }
  if (!segs.length) return [s];
  const parts = [];
  let buf = '';
  const push = (x) => { const t = String(x || '').trim(); if (t) parts.push(t); };
  // The first chunk is capped shorter so playback starts on the opening
  // sentence(s) immediately; later chunks pack up to the full limit.
  const limit = () => (parts.length === 0 ? Math.min(max, 64) : max);
  const flushLong = () => {
    while (buf.length > limit()) {
      let cut = buf.lastIndexOf(' ', limit());
      if (cut < 40) cut = limit();
      push(buf.slice(0, cut));
      buf = buf.slice(cut).trim();
    }
  };
  for (const seg of segs) {
    if (buf && (buf + ' ' + seg).length > limit()) { push(buf); buf = seg; }
    else buf = buf ? `${buf} ${seg}` : seg;
    flushLong();
  }
  if (buf) push(buf);
  return parts;
}

// Browser-recognition locale for a call language choice. `auto` follows the
// UI language; Arabic choices offer fallbacks because locale support varies
// by device (ar-MA Darija first, then generic Arabic, then the device locale).
export function resolveRecognitionLang(choice = 'auto', uiLang = 'ar') {
  const c = String(choice || 'auto');
  if (c === 'ar') return 'ar';
  if (c === 'ar-MA') return 'ar-MA';
  if (c === 'fr') return 'fr-FR';
  if (c === 'en') return 'en-US';
  return uiLang === 'ar' ? 'ar-SA' : uiLang === 'fr' ? 'fr-FR' : 'en-US';
}

export function recognitionLangChain(choice = 'auto', uiLang = 'ar') {
  const primary = resolveRecognitionLang(choice, uiLang);
  const chain = [primary];
  const add = (x) => { if (!chain.includes(x)) chain.push(x); };
  if (primary === 'ar-MA') { add('ar'); add('ar-SA'); }
  else if (primary.startsWith('ar')) add('ar-SA');
  if (primary.startsWith('ar')) add('');
  return chain;
}

// Short language code for the server transcribers: Whisper takes `ar`/`fr`/
// `en`; Nova-3 on Workers AI takes an explicit code or `multi` (auto across
// its hosted languages, which exclude Arabic — Arabic goes to Whisper).
export function resolveSttLang(choice = 'auto', uiLang = 'ar') {
  const c = String(choice || 'auto');
  if (c === 'ar' || c === 'ar-MA') return 'ar';
  if (c === 'fr') return 'fr';
  if (c === 'en') return 'en';
  return uiLang === 'ar' ? 'ar' : uiLang === 'fr' ? 'fr' : 'en';
}

// Microsoft Edge neural voices (free server-side TTS). Members keep their
// established characters: the two female voices (asteria/luna) stay female,
// the two male voices stay male. A Moroccan Darija call uses the ar-MA pair;
// default Arabic mixes MA/EG/SA voices so members sound distinct.
export function edgeVoiceFor({ voiceName = null, lang = 'ar', callLang = 'auto' } = {}) {
  const female = voiceName === 'asteria' || voiceName === 'luna';
  const second = voiceName === 'luna' || voiceName === 'apollo';
  if (lang === 'fr') {
    return female
      ? { voice: 'fr-FR-DeniseNeural', rate: second ? '+4%' : '+0%', pitch: second ? '+3Hz' : '+0Hz' }
      : { voice: 'fr-FR-HenriNeural', rate: second ? '+3%' : '+0%', pitch: second ? '-2Hz' : '+0Hz' };
  }
  if (callLang === 'ar-MA') {
    return female
      ? { voice: 'ar-MA-MounaNeural', rate: second ? '+4%' : '-2%', pitch: second ? '+6Hz' : '+0Hz' }
      : { voice: 'ar-MA-JamalNeural', rate: second ? '+3%' : '-2%', pitch: second ? '-3Hz' : '+0Hz' };
  }
  if (female) return second
    ? { voice: 'ar-EG-SalmaNeural', rate: '+3%', pitch: '+2Hz' }
    : { voice: 'ar-MA-MounaNeural', rate: '+0%', pitch: '+0Hz' };
  return second
    ? { voice: 'ar-SA-HamedNeural', rate: '+2%', pitch: '-2Hz' }
    : { voice: 'ar-MA-JamalNeural', rate: '+0%', pitch: '+0Hz' };
}

// The speakable text of one meeting response/decision, as the call UI reads it.
export function responseSpeechText(r) {
  const d = r?.data || {};
  if (r?.kind === 'proposal') {
    const parts = [d.title, d.summary, d.proposal && d.proposal !== d.summary ? d.proposal : ''];
    return parts.filter(Boolean).join('. ') || r.content || '';
  }
  if (r?.kind === 'decision') return [d.title, d.summary].filter(Boolean).join('. ') || r.content || '';
  if (r?.kind === 'result') return [d.title, r.content].filter(Boolean).join('. ');
  return r?.content || '';
}

// What one call turn must surface from a fresh chat view: speakable replies
// (kind 'chair'/'speech') plus failures (kind 'failed', with the error code).
// A member whose model call failed is stored by the engine as a failed
// response; in a call it must NOT vanish silently — the transcript names the
// member and the reason, but nothing is spoken for that entry.
// `known` holds ids already surfaced; `cut` skips items at or before it
// (everything up to the user's latest message). Entry member resolution
// stays with the caller: entries carry memberId + itemIndex into view.items.
export function speechEntries(view, { known = new Set(), mode = 'normal', cut = -1 } = {}) {
  const entries = [];
  for (const [idx, item] of (view?.items || []).entries()) {
    if (idx <= cut) continue;
    if (item.type === 'chair' && item.id && !known.has(item.id)) {
      entries.push({ id: item.id, kind: 'chair', memberId: item.member_id || null, itemIndex: idx, text: item.content || '' });
    }
    if (item.type !== 'meeting') continue;
    for (const r of item.responses || []) {
      if (!r.id || known.has(r.id) || r.kind !== 'proposal') continue;
      if (r.status === 'ok') entries.push({ id: r.id, kind: 'speech', memberId: r.member_id || null, itemIndex: idx, text: responseSpeechText(r) });
      else if (r.status === 'failed') entries.push({ id: r.id, kind: 'failed', memberId: r.member_id || null, itemIndex: idx, code: r.error_code || 'INTERNAL' });
    }
    for (const r of item.work || []) {
      if (!r.id || known.has(r.id) || r.kind !== 'result') continue;
      if (r.status === 'ok') entries.push({ id: r.id, kind: 'speech', memberId: r.member_id || null, itemIndex: idx, text: responseSpeechText(r) });
      else if (r.status === 'failed') entries.push({ id: r.id, kind: 'failed', memberId: r.member_id || null, itemIndex: idx, code: r.error_code || 'INTERNAL' });
    }
    if (mode !== 'roundrobin') for (const d of item.decisions || []) {
      const key = `decision:${d.id}`;
      if (d.id && d.is_final && !known.has(key)) {
        entries.push({ id: key, kind: 'speech', memberId: d.author_member_id || null, itemIndex: idx, text: responseSpeechText({ kind: 'decision', data: d, content: d.summary }) });
      }
    }
  }
  return entries;
}

export function sttRoute(choice = 'auto', uiLang = 'ar') {
  const base = resolveSttLang(choice, uiLang);
  if (base === 'ar') return { model: '@cf/openai/whisper-large-v3-turbo', language: 'ar' };
  const language = String(choice || 'auto') === 'auto' ? 'multi' : base;
  return { model: '@cf/deepgram/nova-3', language };
}
