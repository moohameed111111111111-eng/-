// Living characters: rigged SVG figures (head, eyes with pupils and
// lids, brows, mouth, torso, two-joint arms) animated procedurally —
// breathing, blinking, gaze tracking (pointer or speaker), talking
// mouth cycles, head tilts, and gesture patterns driven by the brain
// in character-engine.js. No static images: every frame is computed
// from the rig state, so expressions blend smoothly instead of
// swapping pictures. One shared rAF loop animates all rigs, pauses
// off-screen/hidden rigs, caps at ~30fps, and respects reduced motion.

import { EMOTIONS } from './character-engine.js';

const PALETTES = {
  sophia: { fur: '#EFC3CE', inner: '#FBE7EC', muzzle: '#FFF5F7', shirt: '#C96F8A', accent: '#A84E68', bot: false },
  ethan: { fur: '#B9D2EA', inner: '#E3EEF9', muzzle: '#F4F9FE', shirt: '#5B8DEF', accent: '#3A63C8', bot: false },
  olivia: { fur: '#D3C2F2', inner: '#EDE6FC', muzzle: '#F8F5FF', shirt: '#8B5CF6', accent: '#6D28D9', bot: false },
  liam: { fur: '#F3CE9B', inner: '#FBEED3', muzzle: '#FFFBF2', shirt: '#D97706', accent: '#B45309', bot: false },
  bear: { fur: '#D8BFA6', inner: '#F1E6DA', muzzle: '#FBF6EF', shirt: '#8B5CF6', accent: '#6D28D9', bot: false },
  bot: { fur: '#C7D2E0', inner: '#E8EEF6', muzzle: '#EEF3FA', shirt: '#64748B', accent: '#38BDF8', bot: true },
  reviewer: { fur: '#BFE3D0', inner: '#E8F7EF', muzzle: '#F7FCF9', shirt: '#0E7C66', accent: '#0B5C4D', bot: false },
  challenger: { fur: '#F6C6B8', inner: '#FDEEE9', muzzle: '#FFF7F4', shirt: '#D9534F', accent: '#B33936', bot: false },
};

export function paletteFor(member) {
  if (!member) return PALETTES.bear;
  if (member.avatar && PALETTES[member.avatar]) return PALETTES[member.avatar];
  if (member.role_key && PALETTES[member.role_key]) return PALETTES[member.role_key];
  if (member.role_key === 'ai' || !member.avatar) return PALETTES.bot;
  return PALETTES.bear;
}

// Face parameters per emotion: brow rotation (deg, L/R), brow lift (px),
// eyelid openness (1 = fully open), mouth shape, blush 0..1, head tilt.
export const FACE = {
  idle: { browL: 0, browR: 0, lift: 0, lid: 1, mouth: 'smile', blush: 0, tilt: 0 },
  calm: { browL: 0, browR: 0, lift: 0, lid: 0.9, mouth: 'smile', blush: 0, tilt: 0 },
  joy: { browL: -4, browR: -4, lift: 3, lid: 0.92, mouth: 'smileBig', blush: 0.35, tilt: -2 },
  excitement: { browL: -7, browR: -7, lift: 5, lid: 1.1, mouth: 'openSmile', blush: 0.3, tilt: -3 },
  laughter: { browL: -5, browR: -5, lift: 4, lid: 0.3, mouth: 'laugh', blush: 0.45, tilt: -4 },
  sadness: { browL: 14, browR: -14, lift: 2, lid: 0.72, mouth: 'sad', blush: 0, tilt: 4 },
  anger: { browL: 16, browR: -16, lift: -3, lid: 0.82, mouth: 'grimace', blush: 0.12, tilt: 2 },
  annoyance: { browL: 10, browR: -12, lift: -2, lid: 0.62, mouth: 'flat', blush: 0, tilt: 3 },
  surprise: { browL: -6, browR: -6, lift: 6, lid: 1.18, mouth: 'o', blush: 0.1, tilt: -2 },
  curiosity: { browL: -11, browR: 0, lift: 4, lid: 1.05, mouth: 'smallSmile', blush: 0, tilt: -7 },
  thinking: { browL: 6, browR: -4, lift: -1, lid: 0.8, mouth: 'flat', blush: 0, tilt: 3 },
  shy: { browL: 8, browR: -8, lift: 3, lid: 0.55, mouth: 'smallSmile', blush: 0.85, tilt: 5 },
  pride: { browL: -2, browR: -2, lift: 1, lid: 0.85, mouth: 'smileBig', blush: 0.1, tilt: -3 },
  confusion: { browL: -10, browR: 9, lift: 1, lid: 0.95, mouth: 'wavy', blush: 0, tilt: 6 },
};

export const MOUTHS = {
  smile: 'M104,116 Q120,129 136,116',
  smileBig: 'M101,113 Q120,134 139,113 Q120,123 101,113 Z',
  openSmile: 'M100,112 Q120,140 140,112 Q120,126 100,112 Z',
  laugh: 'M99,110 Q120,142 141,110 Q120,126 99,110 Z',
  sad: 'M106,126 Q120,115 134,126',
  o: 'M113,118 Q120,112 127,118 Q120,128 113,118 Z',
  flat: 'M108,121 L132,121',
  grimace: 'M103,122 Q109,115 115,122 Q121,115 127,122 Q133,115 139,122',
  wavy: 'M103,121 Q111,114 119,121 Q127,128 137,121',
  smallSmile: 'M109,118 Q120,126 131,118',
  talkA: 'M111,114 Q120,132 129,114 Q120,121 111,114 Z',
  talkB: 'M108,117 Q120,130 132,117 Q120,123 108,117 Z',
  talkC: 'M104,117 Q120,128 136,117',
};
const OPEN_MOUTHS = new Set(['smileBig', 'openSmile', 'laugh', 'o', 'talkA', 'talkB']);

// ---- outfit registry (extensible): SVG layers over the rig ----------------
const gold = '#F2C14E';
export const OUTFITS = {
  none: { head: () => '', body: () => '' },
  ninja: {
    hideMouth: true,
    head: () => `
      <path d="M60,80 Q120,56 180,80 L180,102 Q120,80 60,102 Z" fill="#2F3542"/>
      <path d="M66,86 Q44,96 38,118 L54,122 Q60,104 74,98 Z" fill="#2F3542"/>
      <circle cx="120" cy="72" r="5" fill="#E5E7EB"/>
      <path d="M72,106 Q120,94 168,106 L163,140 Q120,152 77,140 Z" fill="#2F3542"/>`,
    body: () => `<rect x="72" y="196" width="96" height="14" rx="7" fill="#2F3542"/><path d="M84,150 L156,210 L142,220 L74,162 Z" fill="#2F3542" opacity=".85"/>`,
  },
  astronaut: {
    head: () => `
      <circle cx="120" cy="92" r="67" fill="none" stroke="#E5E7EB" stroke-width="9"/>
      <path d="M62,66 Q120,30 178,66 L178,84 Q120,54 62,84 Z" fill="#93C5FD" opacity=".35"/>
      <rect x="52" y="86" width="12" height="26" rx="6" fill="#CBD5E1"/><rect x="176" y="86" width="12" height="26" rx="6" fill="#CBD5E1"/>`,
    body: () => `<rect x="96" y="168" width="48" height="42" rx="9" fill="#E2E8F0"/><circle cx="108" cy="182" r="5" fill="#EF4444"/><circle cx="122" cy="182" r="5" fill="#3B82F6"/><circle cx="136" cy="182" r="5" fill="#22C55E"/><rect x="104" y="194" width="32" height="7" rx="3" fill="#94A3B8"/>`,
    back: () => `<rect x="168" y="146" width="24" height="62" rx="9" fill="#CBD5E1"/>`,
  },
  sport: {
    head: (P) => `<path d="M64,72 Q120,48 176,72 L176,88 Q120,66 64,88 Z" fill="${P.accent}"/><path d="M170,80 Q190,88 194,106 L182,110 Q178,94 168,88 Z" fill="${P.accent}"/>`,
    body: (P) => `<path d="M104,148 L120,168 L136,148 L128,146 L120,156 L112,146 Z" fill="${P.muzzle}"/><rect x="74" y="176" width="92" height="8" fill="${P.accent}" opacity=".8"/>`,
  },
  musician: {
    head: (P) => `<path d="M58,96 Q60,26 120,26 Q180,26 182,96" fill="none" stroke="${P.accent}" stroke-width="10"/><rect x="46" y="84" width="24" height="36" rx="10" fill="${P.accent}"/><rect x="170" y="84" width="24" height="36" rx="10" fill="${P.accent}"/>`,
    body: () => `<circle cx="120" cy="190" r="9" fill="#F8FAFC"/><path d="M124,172 L124,190" stroke="#F8FAFC" stroke-width="3"/><circle cx="130" cy="190" r="4" fill="#F8FAFC"/>`,
  },
  chef: {
    head: () => `<rect x="88" y="26" width="64" height="20" rx="8" fill="#F8FAFC"/><circle cx="98" cy="24" r="17" fill="#FFFFFF"/><circle cx="120" cy="16" r="20" fill="#FFFFFF"/><circle cx="143" cy="24" r="17" fill="#FFFFFF"/><rect x="86" y="40" width="68" height="12" rx="6" fill="#F1F5F9"/>`,
    body: () => `<path d="M104,150 L136,150 L120,172 Z" fill="#EF4444"/><rect x="92" y="186" width="56" height="52" rx="8" fill="#F8FAFC" opacity=".92"/>`,
  },
  scientist: {
    head: () => `<rect x="52" y="80" width="136" height="7" fill="#475569"/><circle cx="96" cy="90" r="17" fill="none" stroke="#475569" stroke-width="5"/><circle cx="144" cy="90" r="17" fill="none" stroke="#475569" stroke-width="5"/><path d="M113,90 L127,90" stroke="#475569" stroke-width="5"/>`,
    body: () => `<rect x="128" y="180" width="16" height="22" rx="3" fill="#E2E8F0"/><circle cx="132" cy="196" r="3" fill="#38BDF8"/><circle cx="140" cy="196" r="3" fill="#F472B6"/>`,
  },
  royal: {
    head: () => `<g transform="rotate(-7 120 34)"><path d="M88,44 L92,18 L108,34 L120,12 L132,34 L148,18 L152,44 Z" fill="${gold}" stroke="#D99A26" stroke-width="2"/><circle cx="120" cy="36" r="4" fill="#EF4444"/><circle cx="102" cy="40" r="3" fill="#3B82F6"/><circle cx="138" cy="40" r="3" fill="#22C55E"/></g>`,
    body: () => `<path d="M78,152 L66,238 L92,238 L98,176 Z" fill="#7F1D1D" opacity=".9"/><path d="M162,152 L174,238 L148,238 L142,176 Z" fill="#7F1D1D" opacity=".9"/><circle cx="120" cy="164" r="6" fill="${gold}"/>`,
  },
  detective: {
    head: () => `<ellipse cx="120" cy="52" rx="62" ry="13" fill="#6B4A2F"/><path d="M84,52 Q86,18 120,18 Q154,18 156,52 Z" fill="#8A6544"/><rect x="84" y="40" width="72" height="8" fill="#4A3220"/>`,
    body: () => `<path d="M104,150 L120,196 L136,150 L120,162 Z" fill="#A98A68"/><circle cx="120" cy="170" r="4" fill="#6B4A2F"/>`,
  },
  gamer: {
    head: (P) => `<path d="M58,96 Q60,28 120,28 Q180,28 182,96" fill="none" stroke="#1F2937" stroke-width="10"/><rect x="46" y="82" width="24" height="38" rx="10" fill="#1F2937"/><rect x="170" y="82" width="24" height="38" rx="10" fill="#1F2937"/><circle cx="58" cy="102" r="5" fill="#38BDF8"/><path d="M64,116 Q86,134 112,128" fill="none" stroke="#1F2937" stroke-width="5"/><circle cx="114" cy="128" r="4" fill="#38BDF8"/>`,
    body: (P) => `<rect x="98" y="198" width="44" height="16" rx="7" fill="none" stroke="${P.accent}" stroke-width="4"/>`,
  },
  winter: {
    head: () => `<path d="M62,74 Q64,24 120,24 Q176,24 178,74 Z" fill="#7DD3FC"/><rect x="58" y="66" width="124" height="16" rx="8" fill="#38BDF8"/><circle cx="120" cy="20" r="12" fill="#F0F9FF"/>`,
    body: () => `<rect x="84" y="140" width="72" height="18" rx="9" fill="#38BDF8"/><rect x="140" y="152" width="16" height="34" rx="8" fill="#38BDF8"/>`,
  },
  doctor: {
    head: () => `<path d="M78,58 Q120,26 162,58 L162,70 Q120,48 78,70 Z" fill="#F8FAFC"/><path d="M114,40 L126,40 L126,46 L132,46 L132,52 L126,52 L126,58 L114,58 L114,52 L108,52 L108,46 L114,46 Z" fill="#EF4444"/>`,
    body: () => `<path d="M104,156 Q120,196 136,156" fill="none" stroke="#475569" stroke-width="5"/><circle cx="138" cy="162" r="6" fill="none" stroke="#475569" stroke-width="4"/>`,
  },
  scholar: {
    head: () => `<polygon points="120,8 176,32 120,56 64,32" fill="#334155"/><path d="M96,42 L96,62 Q120,74 144,62 L144,42 Q120,54 96,42Z" fill="#1E293B"/><path d="M176,32 L176,62" stroke="#F2C14E" stroke-width="4"/><circle cx="176" cy="68" r="6" fill="#F2C14E"/>`,
    body: () => `<path d="M108,150 L132,150 L126,176 L114,176 Z" fill="#F8FAFC"/><path d="M120,152 L120,176" stroke="#EF4444" stroke-width="4"/>`,
  },
  explorer: {
    head: () => `<ellipse cx="120" cy="50" rx="66" ry="13" fill="#D9B98A"/><path d="M88,50 Q92,20 120,20 Q148,20 152,50 Z" fill="#C8A165"/><rect x="88" y="42" width="64" height="8" fill="#8A6544"/>`,
    body: () => `<path d="M100,152 L140,152 L132,168 L108,168 Z" fill="#EF4444" opacity=".85"/>`,
  },
  diver: {
    head: () => `<rect x="70" y="72" width="100" height="34" rx="16" fill="#0EA5E9" opacity=".45"/><rect x="70" y="72" width="100" height="34" rx="16" fill="none" stroke="#0369A1" stroke-width="5"/><path d="M172,84 Q192,70 188,44" fill="none" stroke="#F97316" stroke-width="7"/><rect x="182" y="34" width="11" height="16" rx="5" fill="#F97316"/>`,
    body: () => `<rect x="74" y="184" width="92" height="8" fill="#0EA5E9" opacity=".8"/>`,
  },
  wizard: {
    head: () => `<polygon points="120,2 88,78 152,78" fill="#6D28D9"/><ellipse cx="120" cy="78" rx="62" ry="12" fill="#5B21B6"/><circle cx="112" cy="44" r="4" fill="#FDE68A"/><circle cx="130" cy="60" r="3" fill="#FDE68A"/><circle cx="104" cy="64" r="2.5" fill="#FDE68A"/>`,
    body: () => `<path d="M104,150 L136,150 L128,176 L112,176 Z" fill="#5B21B6"/><circle cx="120" cy="162" r="5" fill="#FDE68A"/>`,
  },
  robot: {
    head: (P) => `<path d="M120,34 L120,14" stroke="${P.accent}" stroke-width="5"/><circle class="char-bot-light" cx="120" cy="10" r="7" fill="${P.accent}"/><circle cx="58" cy="92" r="9" fill="${P.accent}"/><circle cx="182" cy="92" r="9" fill="${P.accent}"/>`,
    body: (P) => `<circle cx="104" cy="186" r="6" fill="#EF4444"/><circle cx="120" cy="186" r="6" fill="#F2C14E"/><circle cx="136" cy="186" r="6" fill="#38BDF8"/>`,
  },
};
export const OUTFIT_IDS = Object.keys(OUTFITS);

// ---- shared face markup -----------------------------------------------------
function eyeMarkup(cx) {
  return `<g transform="translate(${cx} 90)"><g class="char-eye">
    <ellipse cx="0" cy="0" rx="11" ry="13" fill="#FFFFFF"/>
    <g class="char-pupil"><circle cx="0" cy="1" r="5.2" fill="#2B2337"/><circle cx="1.8" cy="-1.5" r="1.7" fill="#FFFFFF"/></g>
  </g></g>`;
}
function faceMarkup(P, f) {
  const brow = (x, side) => `<path class="char-brow char-brow-${side}" d="M${x - 11},66 Q${x},${66 - f.lift} ${x + 11},66" fill="none" stroke="#2B2337" stroke-width="4.5" stroke-linecap="round"/>`;
  const ears = P.bot
    ? `<rect x="52" y="78" width="12" height="28" rx="6" fill="${P.shirt}"/><rect x="176" y="78" width="12" height="28" rx="6" fill="${P.shirt}"/>`
    : `<circle cx="68" cy="54" r="23" fill="${P.fur}"/><circle cx="68" cy="54" r="11" fill="${P.inner}"/><circle cx="172" cy="54" r="23" fill="${P.fur}"/><circle cx="172" cy="54" r="11" fill="${P.inner}"/>`;
  const headShape = P.bot
    ? `<rect x="60" y="32" width="120" height="108" rx="28" fill="${P.fur}"/><rect x="72" y="44" width="96" height="84" rx="20" fill="#2B3446"/>`
    : `<circle cx="120" cy="92" r="60" fill="${P.fur}"/><ellipse cx="120" cy="114" rx="27" ry="19" fill="${P.muzzle}"/><ellipse cx="120" cy="105" rx="6.5" ry="4.5" fill="#2B2337"/>`;
  const eyeFill = P.bot ? '#7DD3FC' : null;
  const eyes = P.bot
    ? `<g transform="translate(96 90)"><g class="char-eye"><g class="char-pupil"><circle cx="0" cy="0" r="6" fill="${eyeFill}"/></g></g></g><g transform="translate(144 90)"><g class="char-eye"><g class="char-pupil"><circle cx="0" cy="0" r="6" fill="${eyeFill}"/></g></g></g>`
    : eyeMarkup(96) + eyeMarkup(144);
  return `<g class="char-head-g">
    ${ears}${headShape}
    <ellipse class="char-blush-l" cx="80" cy="109" rx="10" ry="6" fill="#F49AB5" opacity="${f.blush}"/>
    <ellipse class="char-blush-r" cx="160" cy="109" rx="10" ry="6" fill="#F49AB5" opacity="${f.blush}"/>
    ${eyes}
    ${brow(96, 'l')}${brow(144, 'r')}
    <path class="char-mouth" d="${MOUTHS[f.mouth] || MOUTHS.smile}" fill="${OPEN_MOUTHS.has(f.mouth) ? '#8A4B4B' : 'none'}" stroke="#2B2337" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
    <g class="char-outfit-head"></g>
  </g>`;
}

function applyOutfit(root, P, outfitId) {
  const def = OUTFITS[outfitId] || OUTFITS.none;
  const back = root.querySelector('.char-outfit-back');
  const body = root.querySelector('.char-outfit-body');
  const head = root.querySelector('.char-outfit-head');
  if (back) back.innerHTML = def.back ? def.back(P) : '';
  if (body) body.innerHTML = def.body(P);
  if (head) head.innerHTML = def.head(P);
  const mouth = root.querySelector('.char-mouth');
  if (mouth) mouth.style.opacity = def.hideMouth ? '0' : '1';
}

// ---- gesture patterns: [shoulderL, elbowL, shoulderR, elbowR, bodyDy] -----
function gestureAngles(gesture, t, amp, phase) {
  const s = Math.sin, c = Math.cos;
  const decay = Math.exp(-phase * 1.6);
  switch (gesture) {
    case 'wave': return [-10 + s(t * 1.7) * 3, -14, -148 + s(t * 6) * 16, -12, 0];
    case 'cheer': return [-152 + s(t * 7) * 10, -18, -152 + c(t * 7) * 10, -18, -3 + s(t * 7) * 3];
    case 'laugh': return [-24, -78 + s(t * 9) * 7, -24, -78 + c(t * 9) * 7, s(t * 11) * 1.6];
    case 'chin': return [-8, -14, -42, -118, 0];
    case 'shrug': return [-38, -58, -38, -58, 0];
    case 'lean': return [-14, -18, -20, -30, 2];
    case 'droop': return [10, -24, 10, -24, 4];
    case 'stomp': return [s(t * 8) * 16, -20, c(t * 8) * 16, -20, Math.abs(s(t * 8)) * 3 * decay + 1];
    case 'grumble': return [-26, -86, -26, -86, 1];
    case 'startle': return [-118 * decay - 10, -30, -118 * decay - 10, -30, -4 * decay];
    case 'fidget': return [-22 + s(t * 9) * 4, -64, -22 + c(t * 9) * 4, -64, 0];
    case 'nod': return [-8, -14, -8, -14, Math.abs(s(t * 3.2)) * 2.4 * decay];
    case 'bow': return [-16, -20, -16, -20, 5 * decay + s(t * 1.2) * 1];
    case 'sneak': return [-30, -66, -30, -66, 6];
    case 'float': return [-30 + s(t * 1.1) * 10, -24, -30 + c(t * 1.1) * 10, -24, s(t * 0.9) * 4];
    case 'stretch': return [-140 + s(t * 1.6) * 12, -10, -26, -14, s(t * 1.6) * 2];
    case 'dance': return [-110 + s(t * 5) * 18, -20, -110 + c(t * 5) * 18, -20, s(t * 5) * 2];
    case 'stir': return [-10, -16, -48 + s(t * 3.4) * 10, -72 + c(t * 3.4) * 12, 0];
    case 'search': return [-12, -16, -92, -104, 3];
    case 'play': return [-34 + s(t * 6) * 6, -84, -34 + c(t * 6) * 6, -84, 0];
    case 'cast': return [-8, -14, -138 + s(t * 1.8) * 10, -16, 0];
    case 'swim': return [s(t * 2.2) * 46 - 60, -20, c(t * 2.2) * 46 - 60, -20, s(t * 2.2) * 2];
    case 'shiver': return [-12, -30, -12, -30, s(t * 26) * 1.2];
    case 'point': return [-8, -14, -86, -4, 0];
    default: return [-8 + s(t * 1.5) * 3, -13, -8 + c(t * 1.5) * 3, -13, 0];
  }
}

// ---- the shared animator -----------------------------------------------------
const rigs = new Set();
let rafId = null;
let lastFrame = 0;
let observer = null;
const pointer = { x: 0, y: 0, seen: false };
let pointerBound = false;
const reducedMotion = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

function ensureLoop() {
  if (pointerBound) return;
  pointerBound = true;
  try {
    window.addEventListener('pointermove', (e) => {
      pointer.x = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      pointer.y = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      pointer.seen = true;
    }, { passive: true });
  } catch { /* environment without window events */ }
  if (rafId == null) {
    let tickCount = 0;
    const loop = (ts) => {
      rafId = requestAnimationFrame(loop);
      if (ts - lastFrame < 33) return; // ~30fps is plenty for a character
      lastFrame = ts;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (++tickCount % 120 === 0) {
        for (const rig of [...rigs]) {
          if (rig.el.isConnected === false) rig.dispose();
        }
      }
      for (const rig of rigs) {
        if (rig.visible && rig.el.isConnected !== false) rig.frame(ts);
      }
    };
    rafId = requestAnimationFrame(loop);
  }
}

function observeVisibility(rig) {
  try {
    if (!observer) {
      observer = new IntersectionObserver((entries) => {
        for (const e of entries) {
          const r = rigsByEl.get(e.target);
          if (r) r.visible = e.isIntersecting;
        }
      }, { threshold: 0.04 });
    }
    observer.observe(rig.el);
  } catch { rig.visible = true; }
}
const rigsByEl = new Map();

// ---- full-body character ------------------------------------------------------
export function buildCharacter(member, { emotion = 'calm', intensity = 0.35, outfit = 'none', gesture = 'idle' } = {}) {
  const P = paletteFor(member);
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 240 256');
  svg.setAttribute('class', 'char-svg');
  svg.setAttribute('aria-hidden', 'true');
  const f0 = FACE[emotion] || FACE.calm;
  svg.innerHTML = `
    <g class="char-body-g">
      <g class="char-outfit-back"></g>
      <rect class="char-neck" x="111" y="136" width="18" height="22" rx="8" fill="${P.fur}"/>
      <rect class="char-torso" x="70" y="148" width="100" height="102" rx="42" fill="${P.shirt}"/>
      <ellipse cx="120" cy="208" rx="30" ry="27" fill="${P.muzzle}" opacity=".9"/>
      <g class="char-outfit-body"></g>
      <g class="char-arm-l"><g class="char-arm-l-s">
        <rect x="-11" y="0" width="22" height="27" rx="10" fill="${P.shirt}"/>
        <rect x="-11" y="22" width="22" height="36" rx="11" fill="${P.fur}"/>
        <g class="char-arm-l-f"><rect x="-9" y="0" width="18" height="44" rx="9" fill="${P.fur}"/><circle cx="0" cy="48" r="12" fill="${P.muzzle}"/></g>
      </g></g>
      <g class="char-arm-r"><g class="char-arm-r-s">
        <rect x="-11" y="0" width="22" height="27" rx="10" fill="${P.shirt}"/>
        <rect x="-11" y="22" width="22" height="36" rx="11" fill="${P.fur}"/>
        <g class="char-arm-r-f"><rect x="-9" y="0" width="18" height="44" rx="9" fill="${P.fur}"/><circle cx="0" cy="48" r="12" fill="${P.muzzle}"/></g>
      </g></g>
    </g>
    ${faceMarkup(P, f0)}`;
  applyOutfit(svg, P, outfit);

  const q = (sel) => svg.querySelector(sel);
  const rig = {
    el: svg, member, palette: P, visible: true, disposed: false,
    emotion, intensity, outfit, gesture, gestureAt: performance.now(),
    talking: false, face: { ...f0 }, gazeX: 0, gazeY: 0, gazeSide: null, gazeGoal: null,
    blinkAt: 0, nextBlink: performance.now() + 1800 + Math.random() * 2400,
    angles: [-8, -13, -8, -13],
    setEmotion(e, i = 0.7) {
      if (!FACE[e]) e = 'calm';
      if (e !== this.emotion) this.gestureAt = performance.now();
      this.emotion = e;
      this.intensity = i;
      if (e !== rig.gestureEmotion) { this.gesture = EMOTIONS[e]?.gesture || this.gesture; this.gestureEmotion = e; }
      if (reducedMotion()) this.frame(performance.now(), true);
    },
    setOutfit(id) {
      if (this.outfit === id || !OUTFITS[id]) return;
      this.outfit = id;
      applyOutfit(svg, P, id);
    },
    setGesture(g) { if (g !== this.gesture) { this.gesture = g; this.gestureAt = performance.now(); } },
    setTalking(on) { this.talking = !!on; },
    lookAt(side) { this.gazeSide = side == null ? null : Math.max(-1, Math.min(1, side)); this.gazeGoal = null; },
    setGaze(x, y) {
      this.gazeSide = null;
      this.gazeGoal = { x: Math.max(-1, Math.min(1, x || 0)), y: Math.max(-1, Math.min(1, y || 0)) };
    },
    applyBrain(snap) {
      this.setOutfit(snap.outfit);
      this.setGesture(snap.gesture || this.gesture);
      this.setEmotion(snap.emotion, snap.intensity);
      this.setTalking(snap.talking);
    },
    frame(ts, force = false) {
      if (this.disposed) return;
      const t = ts / 1000;
      const target = FACE[this.emotion] || FACE.calm;
      const k = 0.16;
      for (const key of ['browL', 'browR', 'lift', 'lid', 'blush', 'tilt']) {
        this.face[key] += (target[key] - this.face[key]) * k;
      }
      const f = this.face;
      // breathing + idle bob
      const breath = Math.sin(t * 1.5) * 1.3;
      const bodyEl = q('.char-body-g');
      bodyEl.setAttribute('transform', `translate(0 ${breath.toFixed(2)})`);
      // gaze: explicit side/goal, else pointer parallax, plus emotion biases
      let gx = this.gazeSide != null ? this.gazeSide : (this.gazeGoal ? this.gazeGoal.x : (pointer.seen ? pointer.x * 0.7 : 0));
      let gy = this.gazeSide != null ? 0.1 : (this.gazeGoal ? this.gazeGoal.y : (pointer.seen ? pointer.y : 0));
      if (this.emotion === 'shy') gy += 0.55;
      if (this.emotion === 'thinking') { gx += 0.35; gy -= 0.3; }
      this.gazeX += (Math.max(-1, Math.min(1, gx)) - this.gazeX) * 0.12;
      this.gazeY += (Math.max(-1, Math.min(1, gy)) - this.gazeY) * 0.12;
      for (const p of svg.querySelectorAll('.char-pupil')) {
        p.setAttribute('transform', `translate(${(this.gazeX * 3.4).toFixed(2)} ${(this.gazeY * 2.6).toFixed(2)})`);
      }
      // blink
      let blinkScale = 1;
      if (ts >= this.nextBlink) {
        const bp = (ts - this.nextBlink) / 150;
        if (bp >= 1) { this.nextBlink = ts + 2200 + Math.random() * 3200; }
        else blinkScale = bp < 0.4 ? 1 - bp * 2.2 : 0.12 + (bp - 0.4) * 1.45;
      }
      const lid = Math.max(0.12, Math.min(1, f.lid)) * blinkScale;
      // scaleY about each eye's own centre (CSS transform-box: fill-box)
      svg.querySelectorAll('.char-eye').forEach((eye) => {
        eye.style.transform = `scaleY(${lid.toFixed(3)})`;
      });
      // brows + blush
      const browL = q('.char-brow-l'), browR = q('.char-brow-r');
      if (browL) browL.style.transform = `rotate(${f.browL.toFixed(1)}deg) translateY(${(-f.lift).toFixed(1)}px)`;
      if (browR) browR.style.transform = `rotate(${f.browR.toFixed(1)}deg) translateY(${(-f.lift).toFixed(1)}px)`;
      for (const sel of ['.char-blush-l', '.char-blush-r']) {
        const b = q(sel);
        if (b) b.setAttribute('opacity', (f.blush * (0.4 + this.intensity * 0.6)).toFixed(2));
      }
      // mouth: talking cycle overrides, laughter keeps its shape
      const mouth = q('.char-mouth');
      if (mouth && !(OUTFITS[this.outfit]?.hideMouth)) {
        let shape = (FACE[this.emotion] || FACE.calm).mouth;
        if (this.talking && this.emotion !== 'laughter') {
          shape = ['talkA', 'talkB', 'talkC'][Math.floor(t / 0.13) % 3];
        }
        const d = MOUTHS[shape] || MOUTHS.smile;
        if (mouth.getAttribute('d') !== d) mouth.setAttribute('d', d);
        mouth.setAttribute('fill', OPEN_MOUTHS.has(shape) ? '#8A4B4B' : 'none');
      }
      // head: bob + tilt + gesture body dy
      const nod = this.gesture === 'nod' ? Math.abs(Math.sin(t * 3.2)) * 2 * Math.exp(-(ts - this.gestureAt) / 600) : 0;
      const headEl = q('.char-head-g');
      headEl.setAttribute('transform', `translate(0 ${(breath * 0.5 + nod).toFixed(2)}) rotate(${(f.tilt + Math.sin(t * 0.9) * 1.1).toFixed(2)} 120 150)`);
      // arms (right side mirrored: same raise = opposite SVG rotation)
      const phase = (ts - this.gestureAt) / 1000;
      const want = gestureAngles(this.gesture, t, 1, phase);
      for (let i = 0; i < 4; i++) this.angles[i] += (want[i] - this.angles[i]) * 0.18;
      const [aL, eL, aR, eR] = this.angles;
      if (want[4]) bodyEl.setAttribute('transform', `translate(0 ${(breath + want[4]).toFixed(2)})`);
      const armL = q('.char-arm-l'), armR = q('.char-arm-r');
      if (armL) armL.setAttribute('transform', `translate(76 162) rotate(${aL.toFixed(1)})`);
      if (armR) armR.setAttribute('transform', `translate(164 162) rotate(${(-aR).toFixed(1)})`);
      const fl = q('.char-arm-l-f'), fr = q('.char-arm-r-f');
      if (fl) fl.setAttribute('transform', `translate(0 52) rotate(${eL.toFixed(1)})`);
      if (fr) fr.setAttribute('transform', `translate(0 52) rotate(${(-eR).toFixed(1)})`);
      void force;
    },
    dispose() {
      this.disposed = true;
      rigs.delete(this);
      rigsByEl.delete(this.el);
      try { observer?.unobserve(this.el); } catch { /* ignore */ }
    },
  };
  rig.gestureEmotion = emotion;

  const wrap = document.createElement('span');
  wrap.className = 'char-rig';
  wrap.appendChild(svg);
  rig.wrap = wrap;
  rig.el = wrap;

  if (!reducedMotion()) {
    rigs.add(rig);
    rigsByEl.set(wrap, rig);
    observeVisibility(rig);
    ensureLoop();
    rig.frame(performance.now(), true);
  } else {
    rig.frame(performance.now(), true);
  }
  return rig;
}

// ---- mini head for chat rows ---------------------------------------------------
// A lightweight living face (same rig head, CSS blink/bob) whose static
// expression is set from the message it belongs to.
export function buildCharacterHead(member, { emotion = 'calm', intensity = 0.5, outfit = 'none' } = {}) {
  const P = paletteFor(member);
  const f = FACE[emotion] || FACE.calm;
  const wrap = document.createElement('span');
  wrap.className = 'char-head';
  wrap.dataset.emotion = emotion;
  if (outfit && outfit !== 'none') wrap.dataset.outfit = outfit;
  wrap.innerHTML = `<svg class="char-head-svg" viewBox="36 2 168 164" aria-hidden="true">${faceMarkup(P, f)}</svg>`;
  const svg = wrap.querySelector('svg');
  applyOutfit(svg, P, outfit);
  const browL = wrap.querySelector('.char-brow-l');
  const browR = wrap.querySelector('.char-brow-r');
  if (browL) browL.style.transform = `rotate(${f.browL}deg) translateY(${-f.lift}px)`;
  if (browR) browR.style.transform = `rotate(${f.browR}deg) translateY(${-f.lift}px)`;
  for (const sel of ['.char-blush-l', '.char-blush-r']) {
    const b = wrap.querySelector(sel);
    if (b) b.setAttribute('opacity', (f.blush * (0.4 + intensity * 0.6)).toFixed(2));
  }
  return wrap;
}
