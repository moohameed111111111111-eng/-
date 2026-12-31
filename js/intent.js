// Chat/Work separation: a request to create a file, image, app or project
// belongs to Work. This pure check recognises creation requests in Arabic and
// English so the chat composer can move them (with text and attachments) to
// Work instead of running them as a chat. Pure analysis questions about an
// attachment stay in Chat.
const CREATE_VERB_AR = /(أنشئ|أنشئوا|اصنع|اصنعي|ابنِ|ابني|ولّد|ولد|جهّز|جهز|حضّر|حضر|صمّم|صمم|أعدّ|اعد|اعمل|اعملي|اكتب|حرّر|حوّل|حول)/;
const CREATE_OBJECT_AR = /(ملف|صورة|صور|تطبيق|موقع|مشروع|مستند|وثيقة|جدول|عرض\s*(تقديمي)?|فيديو|شعار|صفحة\s*(ويب|هبوط)?|متجر|نظام|خطة\s*عمل|سيرة\s*ذاتية|بريد|تقرير|pdf|word|excel|powerpoint|بوربوينت|وورد|إكسل|اكسل)/i;
const DRAW_AR = /(ارسم|ارسمي|صوّر\s*لي|لون\s*لي|ارسمها|صمم\s*لي\s*صورة)/;
const TO_AR = /(حوّل|حول|حوّلي).{0,40}(إلى|لـ)\s*(ملف|صورة|pdf|جدول|مستند|عرض)/i;
const QUESTION_AR = /^(اشرح|علّم|علّمني|وضّح|فسّر|فسر|ما\s|ماذا|كيف\s+(يعمل|أ|أنشئ\s+نفسي)|هل\s)/;
const CREATE_EN = /\b(create|make|build|generate|design|draw|convert|produce|prepare)\b[^.\n]{0,60}\b(file|image|picture|photo|app|application|website|web\s?page|web\s?site|project|document|presentation|spreadsheet|pdf|slides?|video|logo|report|resume)\b/i;
const DRAW_EN = /\b(draw|paint|illustrate)\b[^.\n]{0,40}\b(picture|image|photo|logo|illustration)\b/i;
const QUESTION_EN = /^(explain|what\s|how\s|why\s|teach\s|tell\s+me\s+about)/i;

export function wantsWork(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  if (TO_AR.test(s) || DRAW_AR.test(s)) return true;
  if (CREATE_VERB_AR.test(s) && CREATE_OBJECT_AR.test(s)) {
    // "Explain how to create an app" is a question for Chat, not a job for Work.
    if (QUESTION_AR.test(s) && !/(أنشئ\s*لي|اصنع\s*لي|ابنِ\s*لي)/.test(s)) return false;
    return true;
  }
  if (CREATE_EN.test(s) || DRAW_EN.test(s)) {
    if (QUESTION_EN.test(s) && !/\b(for me|please)\b/i.test(s)) return false;
    return true;
  }
  return false;
}
