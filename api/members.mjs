export const config = { maxDuration: 30 };

const defaultMembers = [
  { id: 'mem_0', seat: 1, role_key: 'strategist', name_ar: 'أوليفيا', name_en: 'Olivia', brief_ar: 'مستشارة استراتيجية', brief_en: 'Strategic advisor', provider_id: 'gemini', model: 'gemini-2.0-flash-exp:free', enabled: true, is_chair: true, avatar: 'olivia', blocker: null },
  { id: 'mem_1', seat: 2, role_key: 'critic', name_ar: 'إيثان', name_en: 'Ethan', brief_ar: 'ناقد تحليلي', brief_en: 'Analytical critic', provider_id: 'groq', model: 'gpt-oss-120b', enabled: true, is_chair: false, avatar: 'ethan', blocker: null },
  { id: 'mem_2', seat: 3, role_key: 'researcher', name_ar: 'صوفيا', name_en: 'Sophia', brief_ar: 'باحثة', brief_en: 'Researcher', provider_id: 'openrouter', model: 'glm-5.3:free', enabled: true, is_chair: false, avatar: 'sophia', blocker: null },
  { id: 'mem_3', seat: 4, role_key: 'engineer', name_ar: 'ليام', name_en: 'Liam', brief_ar: 'مهندس', brief_en: 'Engineer', provider_id: 'groq', model: 'qwen3.8-27b', enabled: true, is_chair: false, avatar: 'liam', blocker: null },
];

let members = [...defaultMembers];

export default function handler(req, res) {
  if (req.method === 'GET') {
    res.status(200).json(members);
  } else if (req.method === 'PUT') {
    const { id, ...updates } = req.body || {};
    const idx = members.findIndex(m => m.id === id);
    if (idx !== -1) {
      members[idx] = { ...members[idx], ...updates };
      res.status(200).json(members[idx]);
    } else {
      res.status(404).json({ error: { code: 'NOT_FOUND' } });
    }
  } else {
    res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED' } });
  }
}
