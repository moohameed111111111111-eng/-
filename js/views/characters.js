// The characters tab (#/characters): the living stage. Every council
// member is a full rigged character with its own brain; whatever the
// user says (or taps) is fed to all of them, so faces, outfits,
// gestures and emoji reactions follow the conversation in real time.
// Replies here are composed locally from emotion/topic templates —
// no API is called — while chat/call keep using the real models.

import { h, icon, nameOf, briefOf } from '../ui.js';
import { t, lang } from '../i18n.js';
import { head } from './common.js';
import { buildCharacter } from '../character.js';
import { CharacterBrain } from '../character-engine.js';

const LINES = {
  joy: { ar: ['هذا رائع، أسعدني سماعه!', 'يوم جميل فعلاً.', 'قلبك على الخير يبان.'], en: ['That is wonderful, it made my day!', 'A truly lovely thing to hear.', 'That genuinely made me smile.'] },
  excitement: { ar: ['يا للحماس! هذا مذهل!', 'لا أصدق حجم هذا الخبر!', 'واو، هذا فوق الوصف!'], en: ['Oh, the excitement! Amazing!', 'I can hardly believe it!', 'Wow, beyond words!'] },
  laughter: { ar: ['ههههه لم أستطع التوقف عن الضحك!', 'هذه أضحكتني من قلبي.', 'هههه، ذكرتني بموقف مشابه!'], en: ['Haha, I could not stop laughing!', 'That cracked me up.', 'Haha, that reminds me of something!'] },
  sadness: { ar: ['أشعر بحزن حقيقي لهذا الخبر.', 'آسف، هذا مؤسف جداً.', 'قلبي معك في هذا.'], en: ['I really feel sad hearing this.', 'I am sorry, that is so unfortunate.', 'My heart goes out to you.'] },
  anger: { ar: ['هذا يغضبني فعلاً، غير مقبول!', 'لا أطيق هذا الظلم.', 'كفى، هذا تجاوز للحد!'], en: ['This really angers me, unacceptable!', 'I cannot stand this injustice.', 'Enough, this goes too far!'] },
  annoyance: { ar: ['هذا مزعج فعلاً…', 'مللت من هذا الأسلوب.', 'دعك من الإزعاج قليلاً.'], en: ['This is really annoying…', 'I am bored of this behaviour.', 'Give the noise a rest.'] },
  surprise: { ar: ['مفاجأة! لم أتوقع هذا أبداً!', 'حقاً؟ هذا مدهش!', 'يا إلهي، ما هذا؟!'], en: ['What a surprise, never expected that!', 'Really? That is astonishing!', 'Goodness, what is that?!'] },
  curiosity: { ar: ['أخبرني أكثر، فضولي يشتعل.', 'كيف حدث ذلك بالضبط؟', 'لماذا؟ أريد أن أفهم.'], en: ['Tell me more, my curiosity is burning.', 'How exactly did that happen?', 'Why? I want to understand.'] },
  thinking: { ar: ['دعني أفكر في الأمر جيداً…', 'ربما يكون للاحتمالات وجه آخر.', 'أحتاج أن أزن الأمور بعناية.'], en: ['Let me think this through…', 'Perhaps there is another side to it.', 'I need to weigh this carefully.'] },
  shy: { ar: ['أحرجتني بلطفك… شكراً لك.', 'وجهي الآن أحمر، لا تنظر!', 'كلامك لطيف جداً.'], en: ['You make me shy with your kindness… thank you.', 'My face is red now, stop looking!', 'Your words are so kind.'] },
  pride: { ar: ['فخور بهذا الإنجاز!', 'نجاح يستحق الاحتفال.', 'عمل يُرفع له الرأس.'], en: ['Proud of this achievement!', 'A success worth celebrating.', 'Work to be proud of.'] },
  confusion: { ar: ['لا أفهم تماماً ما تقصد…', 'هذا مربك قليلاً، وضّح لي.', 'غريب، دعني أعيد قراءته.'], en: ['I do not quite follow…', 'This is confusing, clarify it for me.', 'Strange, let me re-read that.'] },
  calm: { ar: ['حسناً، الأمور هادئة.', 'تمام، لا مشكلة.', 'بهدوء نصل لأي شيء.'], en: ['Okay, all is calm.', 'All good, no problem.', 'Calmly we can reach anything.'] },
};

const TOPIC_LINES = {
  ninja: { ar: ['أشعر بطاقة النينجا تتدفق فيّ!', 'صامت، سريع، دقيق… هكذا النينجا.'], en: ['I feel the ninja energy flowing!', 'Silent, swift, precise… that is the ninja way.'] },
  space: { ar: ['أنا جاهز للانطلاق إلى المريخ!', 'بين النجوم أشعر بالحرية.'], en: ['I am ready to launch to Mars!', 'Among the stars I feel free.'] },
  sport: { ar: ['هيا للجري والتمرين!', 'المباراة القادمة ستكون نارية.'], en: ['Let us run and train!', 'The next match will be on fire.'] },
  music: { ar: ['إيقاع رائع، أتمايل معه!', 'الموسيقى تملأ المكان حياة.'], en: ['Great rhythm, I am swaying to it!', 'Music fills the place with life.'] },
  cooking: { ar: ['رائحة الطعام اللذيذ تصلني!', 'وقت الطبخ بوصفة رائعة.'], en: ['I can smell the delicious food!', 'Time to cook with a great recipe.'] },
  science: { ar: ['التجربة القادمة ستخبرنا بالكثير.', 'العلم يجيب أجمل الأسئلة.'], en: ['The next experiment will tell us much.', 'Science answers the best questions.'] },
  travel: { ar: ['حقيبتي جاهزة للرحلة!', 'السفر يفتح أبواباً جديدة.'], en: ['My bags are packed for the trip!', 'Travel opens new doors.'] },
  ocean: { ar: ['أشعر بنسيم البحر الآن.', 'دعنا نغوص ونستكشف الأعماق.'], en: ['I can feel the sea breeze now.', 'Let us dive and explore the deep.'] },
  royal: { ar: ['بوقار الملك أتحدث.', 'هذا مجلس يستحق العرش.'], en: ['I speak with a king\'s dignity.', 'This council deserves a throne.'] },
  detective: { ar: ['أرى الأدلة تتجمع…', 'اللغز يقترب من الحل.'], en: ['I can see the clues coming together…', 'The mystery is nearing its solution.'] },
  gaming: { ar: ['جاهز للعب! المستوى التالي بانتظارنا.', 'أشعر بحماس القيمر فيّ.'], en: ['Ready to play! The next level awaits.', 'I feel the gamer excitement.'] },
  winter: { ar: ['برد قارس… ارتجف قليلاً.', 'الثلج يجعل كل شيء أجمل.'], en: ['Biting cold… I am shivering a little.', 'Snow makes everything more beautiful.'] },
  health: { ar: ['صحة الجسد أساس كل شيء.', 'حركة ونشاط، هكذا نعيش.'], en: ['A healthy body is the foundation of everything.', 'Movement and energy, that is how we live.'] },
  education: { ar: ['التعلم لا يتوقف أبداً.', 'سؤال جيد يستحق دراسة عميقة.'], en: ['Learning never stops.', 'A good question deserves deep study.'] },
  nature: { ar: ['الطبيعة دائماً تدهشني بجمالها.', 'أشعر بالهواء النقي بين الأشجار.'], en: ['Nature always amazes me with its beauty.', 'I feel the pure air among the trees.'] },
  robot: { ar: ['أنظمة الروبوت جاهزة.', 'الذكاء الاصطناعي يحسب كل شيء.'], en: ['Robot systems are ready.', 'Artificial intelligence computes everything.'] },
  fantasy: { ar: ['أشعر بسحر يملأ المكان!', 'التنانين والخيال يطيرون بنا.'], en: ['I feel magic filling the place!', 'Dragons and fantasy carry us away.'] },
};

const PRESETS = ['ninja', 'space', 'joke', 'sad', 'question', 'thanks'];
const EMO_BUTTONS = [
  ['😊', 'joy'], ['🤩', 'excitement'], ['😂', 'laughter'], ['😢', 'sadness'],
  ['😤', 'anger'], ['😮', 'surprise'], ['🤔', 'curiosity'], ['💭', 'thinking'],
  ['🫣', 'shy'], ['🏆', 'pride'], ['😵‍💫', 'confusion'], ['🌿', 'calm'],
];
const OUTFIT_BUTTONS = [
  ['none', '👕'], ['ninja', '🥷'], ['astronaut', '🚀'], ['sport', '⚽'],
  ['chef', '👨‍🍳'], ['royal', '👑'], ['wizard', '🧙'], ['robot', '🤖'],
];

export default async function characters({ boot }) {
  const all = boot?.members || [];
  const members = all.filter((m) => m.enabled !== false);
  const seats = members.length ? members : all;

  const entries = new Map();
  const timers = new Set();
  let disposed = false;
  let focusedId = null;
  let autoTimer = null;

  const stage = h('div.chs-stage');
  const drive = (e) => { if (e?.rig && e?.brain) e.rig.applyBrain(e.brain.snapshot()); };
  const showEmoji = (e, emoji) => {
    if (!e?.emojiEl || !emoji) return;
    e.emojiEl.textContent = emoji;
    e.emojiEl.hidden = false;
    e.emojiEl.classList.remove('show');
    void e.emojiEl.offsetWidth;
    e.emojiEl.classList.add('show');
    clearTimeout(e.emojiTimer);
    e.emojiTimer = setTimeout(() => { e.emojiEl.classList.remove('show'); e.emojiEl.hidden = true; }, 2600);
  };
  const pickLine = (e) => {
    const dom = e.brain.memory.dominantTopic();
    const pool = (dom && Math.random() < 0.65 && TOPIC_LINES[dom.topic]) || LINES[e.brain.emotion] || LINES.calm;
    const arr = pool[lang()] || pool.ar;
    return arr[Math.floor(Math.random() * arr.length)];
  };
  const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); if (!disposed) fn(); }, ms); timers.add(id); return id; };

  function speakLine(e) {
    const line = pickLine(e);
    e.brain.observe(line, { from: 'self', strength: 1 });
    e.bubble.textContent = line;
    e.bubble.hidden = false;
    e.brain.setTalking(true);
    drive(e);
    const idx = seats.findIndex((m) => m.id === e.member.id);
    for (const o of entries.values()) {
      if (o === e) continue;
      const d = o.brain.observe(line, { from: 'other', strength: 0.55 });
      o.brain.setTalking(false);
      drive(o);
      if (d.emoji) showEmoji(o, d.emoji);
      o.rig.lookAt(Math.sign(idx - seats.findIndex((m) => m.id === o.member.id)) || 0);
    }
    later(() => {
      e.brain.setTalking(false);
      e.brain.tick();
      drive(e);
    }, Math.min(3800, 1400 + line.length * 45));
  }

  function userSay(text) {
    const clean = String(text || '').trim();
    if (!clean || disposed) return;
    let main = null;
    for (const e of entries.values()) {
      const d = e.brain.observe(clean, { from: 'user', strength: 1 });
      e.brain.setTalking(false);
      drive(e);
      if (d.emoji) showEmoji(e, d.emoji);
      if (!main || Math.random() < 0.35) main = e;
    }
    const speaker = (focusedId && entries.get(focusedId)) || main;
    if (speaker) speakLine(speaker);
  }

  function focusEntry(e) {
    focusedId = focusedId === e.member.id ? null : e.member.id;
    for (const o of entries.values()) {
      o.card.classList.toggle('is-focus', o.member.id === focusedId);
      if (o !== e) o.rig.lookAt(focusedId ? Math.sign(seats.findIndex((m) => m.id === focusedId) - seats.findIndex((m) => m.id === o.member.id)) || 0 : null);
    }
    if (focusedId === e.member.id) speakLine(e);
  }

  for (const m of seats) {
    const rig = buildCharacter(m);
    const brain = new CharacterBrain(m);
    const bubble = h('p.chs-line', { dir: 'auto', hidden: true });
    const emojiEl = h('span.call-emoji', { 'aria-hidden': 'true', hidden: true });
    const entry = { member: m, rig, brain, bubble, emojiEl, emojiTimer: null, card: null };
    const headBtn = h('button.chs-headbtn', {
      type: 'button', 'aria-label': t('chs.clickSpeak', { who: nameOf(m) }),
      onclick: () => focusEntry(entry),
    }, h('span.chs-rigwrap', rig.wrap), emojiEl);
    const card = h('article.chs-card', { class: `s-${m.role_key}`, 'data-member': m.id },
      headBtn,
      h('div.chs-meta', h('b', nameOf(m)), h('small.muted', briefOf(m))),
      bubble);
    entry.card = card;
    entries.set(m.id, entry);
    drive(entry);
    stage.append(card);
  }

  const sayInput = h('input', {
    type: 'text', maxlength: 300, placeholder: t('chs.sayPh'), 'aria-label': t('chs.sayPh'), dir: 'auto',
  });
  const sayForm = h('form.chs-say', {
    onsubmit: (ev) => { ev.preventDefault(); userSay(sayInput.value); sayInput.value = ''; sayInput.focus?.(); },
  }, sayInput, h('button.btn.primary', { type: 'submit' }, icon('send'), ' ', t('chs.say')));

  const presets = h('div.chs-row', h('span.small.muted', t('chs.presets')),
    ...PRESETS.map((k) => h('button.chs-chip', { type: 'button', onclick: () => userSay(t(`chs.preset.${k}`)) }, t(`chs.preset.${k}`))));

  const emoRow = h('div.chs-row', h('span.small.muted', '🎭'),
    ...EMO_BUTTONS.map(([emoji, id]) => h('button.chs-chip.chs-emo', {
      type: 'button', 'aria-label': t(`chs.emo.${id}`), title: t(`chs.emo.${id}`),
      onclick: () => {
        const targets = focusedId && entries.get(focusedId) ? [entries.get(focusedId)] : [...entries.values()];
        for (const e of targets) { e.brain.say(id, 0.85, 3400); drive(e); }
        if (targets.length === 1) speakLine(targets[0]);
      },
    }, emoji)));

  const outfitRow = h('div.chs-row', h('span.small.muted', t('chs.outfits')),
    ...OUTFIT_BUTTONS.map(([id, emoji]) => h('button.chs-chip', {
      type: 'button', 'aria-label': t(`chs.outfit.${id}`), title: t(`chs.outfit.${id}`),
      onclick: () => {
        const targets = focusedId && entries.get(focusedId) ? [entries.get(focusedId)] : [...entries.values()];
        for (const e of targets) { e.brain.outfit = id; e.brain.outfitAt = Date.now(); e.rig.setOutfit(id); }
      },
    }, emoji, ' ', t(`chs.outfit.${id}`))));

  const autoBtn = h('button.chs-chip', {
    type: 'button', 'aria-pressed': 'false',
    onclick: () => {
      const on = autoBtn.getAttribute('aria-pressed') !== 'true';
      autoBtn.setAttribute('aria-pressed', String(on));
      if (on) {
        autoTimer = setInterval(() => {
          if (disposed || document.hidden) return;
          const list = [...entries.values()];
          const e = list[Math.floor(Math.random() * list.length)];
          if (e) { e.brain.tick(); speakLine(e); }
        }, 9000);
      } else {
        clearInterval(autoTimer);
        autoTimer = null;
      }
    },
  }, icon('play'), ' ', t('chs.auto'));

  const controls = h('section.chs-controls', sayForm, presets,
    h('div.chs-row', emoRow, outfitRow, autoBtn),
    h('p.small.muted', t('chs.hint')));

  return {
    title: t('nav.characters'),
    el: [head(t('nav.characters'), t('chs.sub')), controls, stage],
    leave: () => {
      disposed = true;
      focusedId = null;
      clearInterval(autoTimer);
      for (const id of timers) clearTimeout(id);
      timers.clear();
      for (const e of entries.values()) {
        clearTimeout(e.emojiTimer);
        e.rig.dispose();
      }
      entries.clear();
    },
  };
}
