// Emoji reactions on chat messages: the character's own selective
// auto-reaction (chosen by character-engine.js) plus the user's own
// reactions, toggled from a searchable picker covering the Unicode
// pictograph ranges (~1000+ single-codepoint emoji, generated — not a
// hand-typed list). User reactions persist in localStorage keyed by
// chat+message, independent of the server-side message store.

import { h, icon } from './ui.js';
import { t } from './i18n.js';

export const COMMON_EMOJI = ['😀', '😂', '😍', '🥰', '😎', '🤩', '😢', '😭', '😡', '😤', '😮', '😲', '🤔', '🙄', '😴', '🥳', '❤️', '👍', '👏', '🔥', '🎉', '🏆', '💯', '👀'];

const EMOJI_NAMES = {
  '😀': 'happy grin smile', '😂': 'joy laugh tears', '😍': 'love heart eyes', '🥰': 'adore love',
  '😎': 'cool sunglasses', '🤩': 'star excited wow', '😢': 'sad cry tear', '😭': 'sob crying',
  '😡': 'angry mad rage', '😤': 'triumph annoyed', '😮': 'surprised wow', '😲': 'astonished shock',
  '🤔': 'thinking hmm', '🙄': 'eye roll annoyed', '😴': 'sleepy tired', '🥳': 'party celebrate',
  '❤️': 'red heart love', '👍': 'thumbs up yes', '👏': 'clap applause', '🔥': 'fire hot lit',
  '🎉': 'party celebration', '🏆': 'trophy win', '💯': 'hundred perfect', '👀': 'eyes look',
};

let catalogCache = null;
// Every single-codepoint pictograph in the main emoji blocks. Generated
// from the Unicode ranges (filtered by the Extended_Pictographic
// property), so it grows with the platform's emoji set for free.
export function emojiCatalog() {
  if (catalogCache) return catalogCache;
  const ranges = [
    [0x1F600, 0x1F64F], [0x1F640, 0x1F67F], [0x1F300, 0x1F5FF],
    [0x1F680, 0x1F6FF], [0x1F900, 0x1F9FF], [0x1FA70, 0x1FAFF],
    [0x2600, 0x26FF], [0x2700, 0x27BF], [0x1F000, 0x1F02F], [0x2B00, 0x2BFF],
  ];
  const seen = new Set();
  const out = [];
  const pictograph = /\p{Extended_Pictographic}/u;
  for (const [lo, hi] of ranges) {
    for (let cp = lo; cp <= hi; cp++) {
      if (cp >= 0x1F3FB && cp <= 0x1F3FF) continue; // skin-tone modifiers alone
      if (seen.has(cp)) continue;
      seen.add(cp);
      const ch = String.fromCodePoint(cp);
      if (pictograph.test(ch)) out.push(ch);
    }
  }
  catalogCache = out;
  return out;
}

export function emojiMatches(emoji, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  if (emoji.includes(q)) return true;
  const hex = emoji.codePointAt(0).toString(16).toUpperCase();
  if (hex.includes(q.toUpperCase())) return true;
  return (EMOJI_NAMES[emoji] || '').includes(q);
}

// ---- user reaction store -----------------------------------------------------
const STORE_KEY = 'council.reactions.v1';
function loadStore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}
function saveStore(store) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch { /* storage full/blocked: reactions stay for this session only */ }
}
export function myReactions(msgKey) {
  const list = loadStore()[msgKey];
  return Array.isArray(list) ? list.filter((x) => typeof x === 'string') : [];
}
export function toggleMyReaction(msgKey, emoji) {
  const store = loadStore();
  const current = Array.isArray(store[msgKey]) ? store[msgKey] : [];
  const at = current.indexOf(emoji);
  if (at >= 0) current.splice(at, 1);
  else current.push(emoji);
  if (current.length) store[msgKey] = current;
  else delete store[msgKey];
  saveStore(store);
  return [...current];
}

// ---- reaction bar + picker -----------------------------------------------------
export function reactionBar({ msgKey, autoEmoji = null } = {}) {
  const bar = h('span.react-bar', { 'data-msgkey': msgKey });
  const chips = h('span.react-chips');
  const pickerWrap = h('span.react-pickerwrap', { hidden: true });
  let pickerBuilt = false;

  function renderChips() {
    const kids = [];
    if (autoEmoji) {
      kids.push(h('span.react-chip.auto', { 'aria-label': t('ch.react.auto'), title: t('ch.react.auto') }, autoEmoji));
    }
    for (const e of myReactions(msgKey)) {
      kids.push(h('button.react-chip.mine', {
        type: 'button', 'aria-pressed': 'true', 'aria-label': `${t('ch.react.remove')}: ${e}`,
        onclick: () => { toggleMyReaction(msgKey, e); renderChips(); },
      }, e));
    }
    chips.replaceChildren(...kids);
  }

  function buildPicker() {
    if (pickerBuilt) return;
    pickerBuilt = true;
    const grid = h('div.react-grid');
    const paint = (query) => {
      const list = emojiCatalog().filter((e) => emojiMatches(e, query));
      grid.replaceChildren(...list.map((e) => h('button.react-emoji', {
        type: 'button', 'aria-label': e,
        onclick: () => { toggleMyReaction(msgKey, e); renderChips(); togglePicker(false); addBtn.focus?.(); },
      }, e)));
    };
    const search = h('input.react-search', {
      type: 'search', placeholder: t('ch.react.search'), 'aria-label': t('ch.react.search'),
      oninput: () => paint(search.value),
    });
    const common = h('div.react-common',
      ...COMMON_EMOJI.map((e) => h('button.react-emoji', {
        type: 'button', 'aria-label': e,
        onclick: () => { toggleMyReaction(msgKey, e); renderChips(); togglePicker(false); addBtn.focus?.(); },
      }, e)));
    pickerWrap.append(h('span.react-picker', search, common, grid));
    paint('');
  }

  function togglePicker(force) {
    const willOpen = force != null ? force : pickerWrap.hidden;
    pickerWrap.hidden = !willOpen;
    if (willOpen) {
      buildPicker();
      bar.classList.add('open');
      const search = pickerWrap.querySelector('.react-search');
      try { search?.focus({ preventScroll: true }); } catch { /* focus is best-effort */ }
    } else {
      bar.classList.remove('open');
    }
  }

  const addBtn = h('button.react-add', {
    type: 'button', 'aria-label': t('ch.react.add'), 'aria-expanded': 'false',
    onclick: () => { togglePicker(); addBtn.setAttribute('aria-expanded', String(bar.classList.contains('open'))); },
  }, icon('plus'));

  bar.append(chips, addBtn, pickerWrap);
  renderChips();
  bar.classList.toggle('has-auto', !!autoEmoji);
  return bar;
}
