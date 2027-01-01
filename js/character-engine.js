// The character brain: a DOM-free context engine that reads conversation
// text (Arabic + English) and decides how a living character should look
// and act — emotion, outfit, gesture, emoji reaction, and their timing.
//
// It is deliberately rule/scoring based (lexicons + weighted stems +
// punctuation/emoji signals + a decaying conversation memory), so every
// decision is local, free, offline, and explainable. The behavior space
// is combinatorial: emotions × intensity(continuous) × topic outfits ×
// gestures × durations × per-role personality profiles — thousands of
// combinations from a small, extensible registry (add a topic or an
// emotion entry and the engine uses it everywhere automatically).

export function normalizeText(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, '') // Arabic diacritics
    .replace(/ـ/g, '') // tatweel
    .replace(/[إأآ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

const normList = (xs) => xs.map(normalizeText);

// ---- emotion registry -----------------------------------------------------
// words: weighted stems (matched as substrings of the normalized text).
// face/gesture/brow/mouth interpretation lives in character.js; the
// engine only picks the state name, intensity, and timing.
export const EMOTIONS = {
  joy: {
    words: ['سعيد', 'سعاده', 'فرح', 'فرحان', 'مسرور', 'رائع', 'ممتاز', 'احسنت', 'عظيم', 'جميل جدا', 'happy', 'glad', 'wonderful', 'excellent', 'great job', 'fantastic', 'delighted'],
    emoji: ['😊', '😄', '🙂', '✨'], priority: 3, gesture: 'cheer', baseMs: 2600,
  },
  excitement: {
    words: ['مذهل', 'مدهش', 'لا يصدق', 'غير معقول', 'متحمس', 'حماس', 'واو', 'خارق', 'amazing', 'incredible', 'exciting', 'wow', 'awesome', 'unbelievable'],
    emoji: ['🤩', '😲', '🎉', '🔥'], priority: 4, gesture: 'cheer', baseMs: 2400,
  },
  laughter: {
    words: ['ههه', 'ضحك', 'يضحك', 'نکته', 'نكتة', 'اضحكني', 'مضحك', 'haha', 'hahaha', 'lol', 'funny', 'joke', '😂', '🤣'],
    emoji: ['😂', '🤣', '😆'], priority: 5, gesture: 'laugh', baseMs: 2800,
  },
  sadness: {
    words: ['حزين', 'حزن', 'اسف', 'آسف', 'مؤسف', 'خساره', 'يبكي', 'بكاء', 'sad', 'sorry', 'unfortunate', 'crying', 'miss you', 'bad news'],
    emoji: ['😢', '🥺', '💙'], priority: 4, gesture: 'droop', baseMs: 3400,
  },
  anger: {
    words: ['غاضب', 'غضب', 'اكره', 'مقرف', 'فضيعه', 'angry', 'furious', 'hate this', 'disgusting', 'outrageous'],
    emoji: ['😤', '💢'], priority: 5, gesture: 'stomp', baseMs: 2200,
  },
  annoyance: {
    words: ['مزعج', 'ازعج', 'يضايق', 'ملل', 'ممل', 'ثرثره', 'انت غبي', 'انت سخيف', 'انت تافه', 'انت فاشل', 'انت احمق', 'you are stupid', 'you are dumb', 'so annoying', 'boring', 'shut up'],
    emoji: ['🙄', '😑', '💢'], priority: 4, gesture: 'grumble', baseMs: 2400,
  },
  surprise: {
    words: ['مفاجاه', 'مفاجأه', 'معقول', 'يا الهي', 'عجيب', 'surpris', 'shocking', 'really?', 'no way', 'unexpected'],
    emoji: ['😮', '😲', '👀'], priority: 4, gesture: 'startle', baseMs: 2000,
  },
  curiosity: {
    words: ['لماذا', 'كيف', 'ماذا', 'هل يمكنك', 'اخبرني', 'فضول', 'why', 'how does', 'what is', 'tell me', 'curious', 'wondering'],
    emoji: ['🤔', '👀', '❓'], priority: 2, gesture: 'lean', baseMs: 2600, weak: 0.6,
  },
  thinking: {
    words: ['افكر', 'دعني افكر', 'ربما', 'قد يكون', 'نظريا', 'احتمال', 'think', 'maybe', 'perhaps', 'probably', 'let me think'],
    emoji: ['🤔', '💭'], priority: 2, gesture: 'chin', baseMs: 3000, weak: 0.7,
  },
  shy: {
    words: ['خجل', 'خجول', 'لطيف جدا', 'احرجتني', 'شكرا لك كثيرا', 'shy', 'so cute', 'thank you so much', 'embarrassed'],
    emoji: ['🫣', '😳', '💗'], priority: 3, gesture: 'fidget', baseMs: 2400,
  },
  pride: {
    words: ['فخور', 'انجاز', 'نجاح', 'ابدعت', 'تفوقت', 'proud', 'achievement', 'success', 'you did it', 'brilliant work'],
    emoji: ['😌', '🏆', '👑'], priority: 3, gesture: 'cheer', baseMs: 2800,
  },
  confusion: {
    words: ['لا افهم', 'مربك', 'غريب', 'غير واضح', 'لم افهم', 'confused', 'confusing', 'unclear', 'strange', 'i don\'t understand'],
    emoji: ['😵‍💫', '❓', '🤨'], priority: 3, gesture: 'shrug', baseMs: 2600,
  },
  calm: {
    words: ['هدوء', 'هادئ', 'طبيعي', 'حسنا', 'تمام', 'لا باس', 'calm', 'okay', 'all good', 'no problem', 'relax'],
    emoji: ['🙂', '🌿'], priority: 1, gesture: 'nod', baseMs: 2000, weak: 0.7,
  },
};

export const PRIORITY = Object.fromEntries(Object.entries(EMOTIONS).map(([k, v]) => [k, v.priority]));
PRIORITY.idle = 0;

// Emoji found inside the incoming text itself.
const TEXT_EMOJI_EMOTION = [
  [/😂|🤣/u, 'laughter'], [/😍|🥰/u, 'joy'], [/😢|😭|🥺/u, 'sadness'],
  [/😡|🤬/u, 'anger'], [/😮|😲|🤯/u, 'surprise'], [/🤔/u, 'thinking'],
  [/😳|🫣/u, 'shy'], [/🙄|😑/u, 'annoyance'], [/🎉|🏆/u, 'pride'], [/😴/u, 'calm'],
];

// ---- topic registry: topic id -> outfit + gesture hints -------------------
export const TOPICS = {
  ninja: { outfit: 'ninja', gesture: 'sneak', words: ['نينجا', 'ساموراي', 'شينوبي', 'قاتل صامت', 'ninja', 'samurai', 'shinobi'] },
  space: { outfit: 'astronaut', gesture: 'float', words: ['فضاء', 'رائد فضاء', 'قمر', 'مريخ', 'كوكب', 'صاروخ', 'مجرة', 'space', 'astronaut', 'moon', 'mars', 'planet', 'rocket', 'galaxy', 'orbit'] },
  sport: { outfit: 'sport', gesture: 'stretch', words: ['رياضه', 'كره القدم', 'سباق', 'جري', 'مباراه', 'بطوله', 'sport', 'football', 'soccer', 'race', 'championship', 'marathon', 'run'] },
  music: { outfit: 'musician', gesture: 'dance', words: ['موسيقي', 'اغنيه', 'لحن', 'عزف', 'ايقاع', 'music', 'song', 'melody', 'rhythm'] },
  cooking: { outfit: 'chef', gesture: 'stir', words: ['طبخ', 'وصفه', 'مطبخ', 'طعام لذيذ', 'شيف', 'cook', 'recipe', 'kitchen', 'chef', 'delicious food'] },
  science: { outfit: 'scientist', gesture: 'point', words: ['علم', 'تجربه', 'مختبر', 'فيزياء', 'كيمياء', 'احياء', 'science', 'experiment', 'laboratory', 'physics', 'chemistry', 'biology'] },
  travel: { outfit: 'explorer', gesture: 'point', words: ['سفر', 'رحله', 'طائره', 'سياحه', 'سافر', 'travel', 'trip', 'flight', 'journey', 'tourism', 'travelling', 'traveling'] },
  ocean: { outfit: 'diver', gesture: 'swim', words: ['بحر', 'محيط', 'غوص', 'سمكه', 'شاطئ', 'ocean', 'sea', 'dive', 'diving', 'fish', 'beach'] },
  royal: { outfit: 'royal', gesture: 'bow', words: ['ملك', 'مملكه', 'عرش', 'تاج', 'امير', 'king', 'kingdom', 'throne', 'crown', 'prince', 'royal'] },
  detective: { outfit: 'detective', gesture: 'search', words: ['محقق', 'جريمه', 'لغز', 'تحقيق', 'ادله', 'detective', 'crime', 'mystery', 'clues', 'investigate'] },
  gaming: { outfit: 'gamer', gesture: 'play', words: ['لعبه', 'العب', 'فيديو قيمر', 'قيمر', 'بلايستيشن', 'game', 'gaming', 'videogame', 'playstation', 'gamer'] },
  winter: { outfit: 'winter', gesture: 'shiver', words: ['شتاء', 'ثلج', 'برد قارس', 'جليد', 'winter', 'snow', 'freezing', 'ice'] },
  health: { outfit: 'doctor', gesture: 'stretch', words: ['صحه', 'طبيب', 'صحي', 'لياقه', 'جسد سليم', 'health', 'doctor', 'fitness', 'healthy body'] },
  business: { outfit: 'none', gesture: 'nod', words: ['مال', 'اعمال', 'مشروع', 'شركه', 'تجاره', 'ارباح', 'business', 'money', 'company', 'profit', 'trade'] },
  education: { outfit: 'scholar', gesture: 'point', words: ['تعليم', 'دراسه', 'مدرسه', 'جامعه', 'تعلم', 'education', 'study', 'school', 'university', 'learning'] },
  nature: { outfit: 'explorer', gesture: 'point', words: ['طبيعه', 'شجره', 'غابه', 'ورد', 'حيوان', 'nature', 'tree', 'forest', 'flower', 'animal'] },
  robot: { outfit: 'robot', gesture: 'wave', words: ['روبوت', 'ذكاء اصطناعي', 'اله', 'robot', 'artificial intelligence', 'machine learning'] },
  fantasy: { outfit: 'wizard', gesture: 'cast', words: ['سحر', 'تنين', 'ساحر', 'خيال علمي', 'magic', 'dragon', 'wizard', 'fantasy', 'spell'] },
};

for (const def of Object.values(EMOTIONS)) def.wordsNorm = normList(def.words);
for (const def of Object.values(TOPICS)) def.wordsNorm = normList(def.words);

// ---- personality profiles per council role --------------------------------
export const PROFILES = {
  strategist: { express: 0.5, emoji: 0.25, amp: 0.7, bias: { calm: 0.35, thinking: 0.3, pride: 0.15 } },
  critic: { express: 0.75, emoji: 0.45, amp: 1.0, bias: { thinking: 0.3, confusion: 0.3, anger: 0.2 }, damp: { joy: 0.5 } },
  researcher: { express: 0.65, emoji: 0.5, amp: 0.9, bias: { curiosity: 0.35, surprise: 0.2, joy: 0.15 } },
  engineer: { express: 0.55, emoji: 0.35, amp: 0.8, bias: { calm: 0.2, thinking: 0.25, pride: 0.2 } },
  ai: { express: 0.65, emoji: 0.5, amp: 0.9, bias: {} },
  reviewer: { express: 0.6, emoji: 0.3, amp: 0.75, bias: { thinking: 0.35, confusion: 0.25, calm: 0.15 } },
  challenger: { express: 0.8, emoji: 0.35, amp: 1.05, bias: { curiosity: 0.25, confusion: 0.3, thinking: 0.2 }, damp: { joy: 0.55, excitement: 0.45, pride: 0.6 } },
};
export const DEFAULT_PROFILE = { express: 0.6, emoji: 0.4, amp: 0.85, bias: {} };
export const profileFor = (member) => PROFILES[member?.role_key] || DEFAULT_PROFILE;

export function hashSeed(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return Math.abs(h >>> 0);
}

function countStems(textNorm, stems) {
  let score = 0;
  for (const w of stems) {
    let from = 0;
    let hits = 0;
    for (;;) {
      const at = textNorm.indexOf(w, from);
      if (at < 0) break;
      hits++;
      from = at + Math.max(1, w.length);
      if (hits >= 3) break;
    }
    if (hits) score += Math.min(hits, 2) * (w.length >= 8 ? 1.15 : 1);
  }
  return score;
}

// Analyze one message. Returns the strongest emotion, topic, raw scores,
// and a 0..1 intensity. Pure and deterministic (seed only affects emoji).
export function analyze(text, { profile = DEFAULT_PROFILE } = {}) {
  const raw = String(text || '');
  const norm = normalizeText(raw);
  const scores = {};
  for (const [id, def] of Object.entries(EMOTIONS)) {
    let s = countStems(norm, def.wordsNorm);
    if (def.weak) s *= def.weak;
    const damp = profile.damp?.[id];
    if (damp) s *= damp;
    s += (profile.bias?.[id] || 0) * (s > 0 ? 2.2 : 0.6);
    scores[id] = s;
  }
  for (const [emojiRe, id] of TEXT_EMOJI_EMOTION) {
    if (emojiRe.test(raw)) scores[id] = (scores[id] || 0) + 1.6;
  }
  const topicScores = {};
  let topic = null;
  let topicScore = 0;
  for (const [id, def] of Object.entries(TOPICS)) {
    const s = countStems(norm, def.wordsNorm);
    topicScores[id] = s;
    if (s > topicScore) { topicScore = s; topic = id; }
  }
  if (topicScore < 1) topic = null;

  const bangs = Math.min((raw.match(/!/g) || []).length, 3);
  const questions = Math.min((raw.match(/[?؟]/g) || []).length, 2);
  const dots = raw.includes('...') || raw.includes('…') ? 1 : 0;

  let emotion = 'idle';
  let best = 0;
  for (const [id, s] of Object.entries(scores)) {
    if (s > best) { best = s; emotion = id; }
  }
  // Personality bias alone (a faint floor on every score) must never
  // invent an emotion out of neutral text.
  if (best < 0.45) emotion = 'idle';
  let intensity = best <= 0 ? 0.08
    : Math.min(1, 0.3 + best * 0.16 + bangs * 0.07) * (0.55 + profile.express * 0.55);
  if (emotion === 'idle') intensity = Math.min(intensity, 0.2);
  if (questions && emotion === 'idle') { emotion = 'curiosity'; intensity = Math.max(intensity, 0.3); }
  if (dots && emotion === 'idle') { emotion = 'thinking'; intensity = Math.max(intensity, 0.28); }
  intensity = Math.max(0, Math.min(1, intensity));

  return {
    emotion, intensity,
    topic: topicScore >= 1 ? topic : null,
    topicScore, scores, topicScores,
    outfit: topic ? TOPICS[topic].outfit : 'none',
    gesture: topic && topicScore >= 1.4 ? TOPICS[topic].gesture : (EMOTIONS[emotion]?.gesture || 'idle'),
    durationMs: Math.round(((EMOTIONS[emotion]?.baseMs || 2000) * (0.7 + intensity * 0.8)) / 50) * 50,
  };
}

// Selective emoji choice: only on a strong signal, and only with the
// personality's affinity. Same seed (message text) -> same emoji.
export function selectEmoji(emotion, intensity, { profile = DEFAULT_PROFILE, seed = '', rng = null } = {}) {
  const pool = EMOTIONS[emotion]?.emoji;
  if (!pool?.length) return null;
  const need = 0.88 - profile.emoji * 0.45; // 0.77 (shy) .. 0.65 (chatty)
  if (intensity < need) return null;
  if (seed) return pool[hashSeed(seed + emotion) % pool.length];
  const r = rng ? rng() : Math.random();
  return pool[Math.floor(r * pool.length) % pool.length];
}

// ---- decaying conversation memory ------------------------------------------
export class ConversationMemory {
  constructor(maxEvents = 28) {
    this.maxEvents = maxEvents;
    this.events = [];
  }

  observe(analysis, now = Date.now()) {
    this.events.push({ emotion: analysis.emotion, intensity: analysis.intensity, topic: analysis.topic, topicScore: analysis.topicScore || 0, at: now });
    if (this.events.length > this.maxEvents) this.events.splice(0, this.events.length - this.maxEvents);
  }

  // Weighted recent topic, decaying by message order (newest weighs
  // most) so an outfit sticks while the conversation stays on a subject
  // but a genuine topic change takes over after a couple of messages —
  // wall-clock decay alone would lag far behind fast exchanges.
  dominantTopic(now = Date.now()) {
    const scores = {};
    for (let i = this.events.length - 1, pos = 0; i >= 0 && pos < 10; i--, pos++) {
      const e = this.events[i];
      if (!e.topic) continue;
      const age = Math.max(0, now - e.at) / 1000;
      scores[e.topic] = (scores[e.topic] || 0) + (0.4 + e.topicScore) * Math.pow(0.72, pos) * Math.exp(-age / 180);
    }
    let best = null;
    let score = 0;
    for (const [t, s] of Object.entries(scores)) if (s > score) { score = s; best = t; }
    return best ? { topic: best, score } : null;
  }

  // The room's prevailing mood over the last few messages.
  mood(now = Date.now()) {
    const scores = { calm: 0.4 };
    for (const e of this.events.slice(-7)) {
      if (e.emotion === 'idle') continue;
      const age = Math.max(0, now - e.at) / 1000;
      scores[e.emotion] = (scores[e.emotion] || 0) + e.intensity * Math.exp(-age / 30);
    }
    let best = 'calm';
    let score = 0;
    for (const [m, s] of Object.entries(scores)) if (s > score) { score = s; best = m; }
    return best;
  }

  lastEmotionAt(now = Date.now()) {
    for (let i = this.events.length - 1; i >= 0; i--) {
      if (this.events[i].emotion !== 'idle') return this.events[i].at;
    }
    return 0;
  }
}

// ---- per-character state machine -------------------------------------------
export class CharacterBrain {
  constructor(member, { now = () => Date.now(), rng = Math.random } = {}) {
    this.member = member || null;
    this.profile = profileFor(member);
    this.now = now;
    this.rng = rng;
    this.memory = new ConversationMemory();
    this.emotion = 'calm';
    this.intensity = 0.3;
    this.until = 0;
    this.outfit = 'none';
    this.outfitAt = 0;
    this.talking = false;
    this.gesture = 'idle';
    this.lastEmojiAt = 0;
  }

  // Feed one conversation message. `from`: 'user' | 'self' | 'other'.
  // Returns the decision to render: {emotion, intensity, outfit, gesture,
  // emoji, changed, analysis}.
  observe(text, { from = 'user', strength = 1 } = {}) {
    const now = this.now();
    const a = analyze(text, { profile: this.profile });
    this.memory.observe(a, now);
    let changed = false;

    const candPrio = PRIORITY[a.emotion] || 0;
    const curPrio = PRIORITY[this.emotion] || 0;
    const strong = a.intensity * strength >= 0.34;
    if (strong && (candPrio >= curPrio || now >= this.until || a.emotion === this.emotion)) {
      if (a.emotion !== this.emotion || now >= this.until) changed = true;
      this.emotion = a.emotion;
      this.intensity = Math.min(1, a.intensity * (0.7 + strength * 0.3));
      this.until = now + a.durationMs * (from === 'other' ? 0.75 : 1);
      this.gesture = a.gesture;
    } else if (now >= this.until && this.emotion !== 'calm') {
      this.emotion = this.memory.mood(now);
      this.intensity = 0.3;
      this.gesture = EMOTIONS[this.emotion]?.gesture || 'idle';
      changed = true;
    }

    // Outfit track: follow the conversation's dominant topic, with
    // stickiness so it does not flip-flop every message.
    const dom = this.memory.dominantTopic(now);
    if (dom) {
      const want = TOPICS[dom.topic].outfit;
      const fresh = now - this.outfitAt > 90000;
      const strongTopic = a.topic && a.topicScore >= 1.8;
      if (want !== this.outfit && (strongTopic || fresh || this.outfit === 'none')) {
        this.outfit = want;
        this.outfitAt = now;
        changed = true;
      }
    }

    let emoji = null;
    if (from !== 'self' && now - this.lastEmojiAt > 2500) {
      emoji = selectEmoji(this.emotion, this.intensity * strength, { profile: this.profile, rng: this.rng });
      if (emoji) this.lastEmojiAt = now;
    }
    return { emotion: this.emotion, intensity: this.intensity, outfit: this.outfit, gesture: this.gesture, emoji, changed, analysis: a };
  }

  say(emotion, intensity = 0.7, ms = 2400) {
    this.emotion = emotion;
    this.intensity = intensity;
    this.until = this.now() + ms;
    this.gesture = EMOTIONS[emotion]?.gesture || 'idle';
  }

  setTalking(on) { this.talking = !!on; }

  // Advance time-based transitions; call from the animation loop.
  tick() {
    const now = this.now();
    if (now >= this.until && this.emotion !== 'calm' && !this.talking) {
      const mood = this.memory.mood(now);
      if (mood !== this.emotion) {
        this.emotion = mood;
        this.intensity = 0.3;
        this.gesture = EMOTIONS[mood]?.gesture || 'idle';
        return true;
      }
      this.emotion = 'calm';
    }
    return false;
  }

  snapshot() {
    return {
      emotion: this.emotion, intensity: this.intensity, outfit: this.outfit,
      gesture: this.gesture, talking: this.talking, amp: this.profile.amp,
    };
  }
}
