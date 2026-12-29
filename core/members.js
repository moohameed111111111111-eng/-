// The four seats. Provider and model are only defaults: both are editable from the Members page.
export const DEFAULT_MEMBERS = [
  {
    id: 'mem_strategist', seat: 1, role_key: 'strategist', is_chair: 1,
    name_ar: 'أوليفيا', name_en: 'Olivia',
    brief_ar: 'يحدد الهدف الحقيقي، ويقارن البدائل، ويرتب الأولويات والمقايضات.',
    brief_en: 'Defines the real goal, compares alternatives, and ranks priorities and trade-offs.',
    provider_id: 'gemini', model: 'gemini-3.5-flash-lite',
  },
  {
    id: 'mem_critic', seat: 2, role_key: 'critic', is_chair: 0,
    name_ar: 'إيثان', name_en: 'Ethan',
    brief_ar: 'يختبر الافتراضات، ويبحث عن الثغرات والمخاطر، ويطالب بالدليل.',
    brief_en: 'Tests assumptions, hunts for gaps and risks, and asks for evidence.',
    provider_id: 'groq', model: 'openai/gpt-oss-120b',
  },
  {
    id: 'mem_researcher', seat: 3, role_key: 'researcher', is_chair: 0,
    name_ar: 'صوفيا', name_en: 'Sophia',
    brief_ar: 'يوسّع الخيارات، ويستحضر الأمثلة المشابهة، ويقترح حلولاً غير مألوفة.',
    brief_en: 'Widens the options, brings comparable cases, and proposes unusual solutions.',
    provider_id: 'openrouter', model: 'z-ai/glm-5.3:free',
  },
  {
    id: 'mem_engineer', seat: 4, role_key: 'engineer', is_chair: 0,
    name_ar: 'ليام', name_en: 'Liam',
    brief_ar: 'يحوّل الفكرة إلى خطوات قابلة للتنفيذ: الموارد والترتيب ومعايير القبول.',
    brief_en: 'Turns the idea into executable steps: resources, order, and acceptance criteria.',
    provider_id: 'groq', model: 'qwen/qwen3.8-27b',
  },
];
