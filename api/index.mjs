// Vercel serverless handler for the AI Council backend.
// Standalone implementation without importing core modules.

const APP_VERSION = '2.0.0';

// Default members
const DEFAULT_MEMBERS = [
  { id: 'mem_0', seat: 1, role_key: 'strategist', name_ar: 'أوليفيا', name_en: 'Olivia', brief_ar: 'مستشارة استراتيجية', brief_en: 'Strategic advisor', provider_id: 'gemini', model: 'gemini-2.0-flash-exp:free', enabled: 1, is_chair: 1 },
  { id: 'mem_1', seat: 2, role_key: 'critic', name_ar: 'إيثان', name_en: 'Ethan', brief_ar: 'ناقد تحليلي', brief_en: 'Analytical critic', provider_id: 'groq', model: 'gpt-oss-120b', enabled: 1, is_chair: 0 },
  { id: 'mem_2', seat: 3, role_key: 'researcher', name_ar: 'صوفيا', name_en: 'Sophia', brief_ar: 'باحثة', brief_en: 'Researcher', provider_id: 'openrouter', model: 'glm-5.3:free', enabled: 1, is_chair: 0 },
  { id: 'mem_3', seat: 4, role_key: 'engineer', name_ar: 'ليام', name_en: 'Liam', brief_ar: 'مهندس', brief_en: 'Engineer', provider_id: 'groq', model: 'qwen3.8-27b', enabled: 1, is_chair: 0 },
];

// Provider info
const PROVIDERS = {
  xkiro: { name: 'xKiro', kind: 'chat', freeGeneration: false },
  orcarouter: { name: 'OrcaRouter', kind: 'chat', freeGeneration: true },
  groq: { name: 'Groq', kind: 'chat', freeGeneration: true },
  gemini: { name: 'Gemini', kind: 'chat', freeGeneration: true },
  openrouter: { name: 'OpenRouter', kind: 'chat', freeGeneration: true },
  tavily: { name: 'Tavily', kind: 'search', freeGeneration: true },
  cloudflare: { name: 'Cloudflare', kind: 'chat', freeGeneration: true },
  freeai: { name: 'FreeAI', kind: 'chat', freeGeneration: true },
  opencode: { name: 'OpenCode', kind: 'chat', freeGeneration: true },
};

const PROVIDER_IDS = Object.keys(PROVIDERS);

const STAGES = {
  THINKING: 'thinking',
  PLANNING: 'planning',
  DRAFTING: 'drafting',
  VOTING: 'voting',
  DECIDED: 'decided',
};

const FREE_ONLY = { verifiedAt: '2026-12-27' };

const AVATAR = { strategist: 'olivia', critic: 'ethan', researcher: 'sophia', engineer: 'liam' };

// Vercel serverless handler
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
      freeOnly: FREE_ONLY,
      stages: STAGES,
      settings: { language: 'ar', theme: 'dark' },
      members: DEFAULT_MEMBERS.map((m) => ({
        ...m,
        enabled: !!m.enabled,
        is_chair: !!m.is_chair,
        avatar: AVATAR[m.role_key] || null,
        blocker: null,
      })),
      providers: PROVIDER_IDS.map((id) => ({
        id,
        name: PROVIDERS[id].name,
        kind: PROVIDERS[id].kind || 'chat',
        enabled: true,
        freeGeneration: PROVIDERS[id].freeGeneration || false,
        hasKey: !!PROVIDERS[id].freeGeneration,
        models: [],
        quotas: [],
        lock: null,
        blocker: null,
      })),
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
  runtime: 'edge',
};
