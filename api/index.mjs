// Vercel serverless handler for the AI Council backend
// Standalone implementation - no imports from core modules to avoid bundling issues

const APP_VERSION = '2.0.0';

export default async function handler(req) {
  const url = new URL(req.url, `https://${req.headers.get('host') || 'localhost'}`);
  const path = url.pathname;
  const method = req.method;

  // Handle /api/bootstrap
  if (path === '/api/bootstrap' && method === 'GET') {
    const response = {
      version: APP_VERSION,
      platform: 'web',
      shared: { on: false },
      freeOnly: { verifiedAt: '2026-12-27' },
      stages: {
        THINKING: 'thinking',
        PLANNING: 'planning',
        DRAFTING: 'drafting',
        VOTING: 'voting',
        DECIDED: 'decided',
      },
      settings: { language: 'ar', theme: 'dark' },
      members: [
        { id: 'mem_0', seat: 1, role_key: 'strategist', name_ar: 'أوليفيا', name_en: 'Olivia', brief_ar: 'مستشارة استراتيجية', brief_en: 'Strategic advisor', provider_id: 'gemini', model: 'gemini-2.0-flash-exp:free', enabled: true, is_chair: true, avatar: 'olivia', blocker: null },
        { id: 'mem_1', seat: 2, role_key: 'critic', name_ar: 'إيثان', name_en: 'Ethan', brief_ar: 'ناقد تحليلي', brief_en: 'Analytical critic', provider_id: 'groq', model: 'gpt-oss-120b', enabled: true, is_chair: false, avatar: 'ethan', blocker: null },
        { id: 'mem_2', seat: 3, role_key: 'researcher', name_ar: 'صوفيا', name_en: 'Sophia', brief_ar: 'باحثة', brief_en: 'Researcher', provider_id: 'openrouter', model: 'glm-5.3:free', enabled: true, is_chair: false, avatar: 'sophia', blocker: null },
        { id: 'mem_3', seat: 4, role_key: 'engineer', name_ar: 'ليام', name_en: 'Liam', brief_ar: 'مهندس', brief_en: 'Engineer', provider_id: 'groq', model: 'qwen3.8-27b', enabled: true, is_chair: false, avatar: 'liam', blocker: null },
      ],
      providers: [
        { id: 'xkiro', name: 'xKiro', kind: 'chat', enabled: true, freeGeneration: false, hasKey: false, models: [], quotas: [], lock: null, blocker: null },
        { id: 'orcarouter', name: 'OrcaRouter', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
        { id: 'groq', name: 'Groq', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
        { id: 'gemini', name: 'Gemini', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
        { id: 'openrouter', name: 'OpenRouter', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
        { id: 'tavily', name: 'Tavily', kind: 'search', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
        { id: 'cloudflare', name: 'Cloudflare', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
        { id: 'freeai', name: 'FreeAI', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
        { id: 'opencode', name: 'OpenCode', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
      ],
    };
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }

  // Handle /api/estimate
  if (path === '/api/estimate' && method === 'GET') {
    return new Response(JSON.stringify({ members: 4, connected: 4 }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }

  // Handle /api/shared/sync
  if (path === '/api/shared/sync' && method === 'POST') {
    return new Response(JSON.stringify({ changed: false }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  }

  // Default: 404
  return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), {
    status: 404,
    headers: { 'content-type': 'application/json' },
  });
}

export const config = {
  maxDuration: 30,
};
