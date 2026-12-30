// Catch-all API handler for all /api/* routes except /api/ai/*
// Uses default export with (req, res) format for Vercel Node.js runtime

export const config = { maxDuration: 30 };

const APP_VERSION = '2.0.0';

const defaultSettings = { language: 'ar', theme: 'dark' };
const defaultMembers = [
  { id: 'mem_0', seat: 1, role_key: 'strategist', name_ar: 'أوليفيا', name_en: 'Olivia', brief_ar: 'مستشارة استراتيجية', brief_en: 'Strategic advisor', provider_id: 'gemini', model: 'gemini-2.0-flash-exp:free', enabled: true, is_chair: true, avatar: 'olivia', blocker: null },
  { id: 'mem_1', seat: 2, role_key: 'critic', name_ar: 'إيثان', name_en: 'Ethan', brief_ar: 'ناقد تحليلي', brief_en: 'Analytical critic', provider_id: 'groq', model: 'gpt-oss-120b', enabled: true, is_chair: false, avatar: 'ethan', blocker: null },
  { id: 'mem_2', seat: 3, role_key: 'researcher', name_ar: 'صوفيا', name_en: 'Sophia', brief_ar: 'باحثة', brief_en: 'Researcher', provider_id: 'openrouter', model: 'glm-5.3:free', enabled: true, is_chair: false, avatar: 'sophia', blocker: null },
  { id: 'mem_3', seat: 4, role_key: 'engineer', name_ar: 'ليام', name_en: 'Liam', brief_ar: 'مهندس', brief_en: 'Engineer', provider_id: 'groq', model: 'qwen3.8-27b', enabled: true, is_chair: false, avatar: 'liam', blocker: null },
];
const defaultProviders = [
  { id: 'xkiro', name: 'xKiro', kind: 'chat', enabled: true, freeGeneration: false, hasKey: false, models: [], quotas: [], lock: null, blocker: null },
  { id: 'orcarouter', name: 'OrcaRouter', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
  { id: 'groq', name: 'Groq', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
  { id: 'gemini', name: 'Gemini', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
  { id: 'openrouter', name: 'OpenRouter', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
  { id: 'tavily', name: 'Tavily', kind: 'search', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
  { id: 'cloudflare', name: 'Cloudflare', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
  { id: 'freeai', name: 'FreeAI', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
  { id: 'opencode', name: 'OpenCode', kind: 'chat', enabled: true, freeGeneration: true, hasKey: true, models: [], quotas: [], lock: null, blocker: null },
];

// In-memory state (resets on each cold start)
let settings = { ...defaultSettings };
let members = JSON.parse(JSON.stringify(defaultMembers));
let chats = [];
let chatCounter = 0;

export default function handler(req, res) {
  try {
    const url = req.url || '';
    const path = url.split('?')[0];
    const method = (req.method || 'GET').toUpperCase();
    const body = req.body || {};

    // GET /api/bootstrap
    if (path === '/api/bootstrap') {
      return res.status(200).json({
        version: APP_VERSION,
        platform: 'web',
        shared: { on: false },
        freeOnly: { verifiedAt: '2026-12-27' },
        stages: { THINKING: 'thinking', PLANNING: 'planning', DRAFTING: 'drafting', VOTING: 'voting', DECIDED: 'decided' },
        settings,
        members,
        providers: defaultProviders,
      });
    }

    // GET /api/estimate
    if (path === '/api/estimate') {
      return res.status(200).json({ members: 4, connected: 4 });
    }

    // GET/PUT /api/settings
    if (path === '/api/settings') {
      if (method === 'GET') return res.status(200).json(settings);
      if (method === 'PUT') { settings = { ...settings, ...body }; return res.status(200).json(settings); }
    }

    // GET /api/members
    if (path === '/api/members') {
      return res.status(200).json(members);
    }

    // POST /api/members/auto-assign
    if (path === '/api/members/auto-assign') {
      return res.status(200).json({ ok: true });
    }

    // GET /api/providers
    if (path === '/api/providers') {
      return res.status(200).json(defaultProviders);
    }

    // GET/POST /api/chats
    if (path === '/api/chats') {
      if (method === 'GET') return res.status(200).json(chats);
      if (method === 'POST') {
        const chat = {
          id: `chat_${++chatCounter}`,
          title: body.title || 'محادثة جديدة',
          created_at: Date.now(),
          updated_at: Date.now(),
          items: [],
        };
        chats.push(chat);
        return res.status(201).json(chat);
      }
    }

    // GET /api/meetings
    if (path === '/api/meetings') {
      return res.status(200).json([]);
    }

    // GET /api/monitor
    if (path === '/api/monitor') {
      return res.status(200).json({ members, providers: defaultProviders });
    }

    // GET /api/export
    if (path === '/api/export') {
      return res.status(200).json({ app: 'AI Council', version: APP_VERSION, data: { settings, members, chats } });
    }

    // POST /api/import
    if (path === '/api/import') {
      return res.status(200).json({ ok: true });
    }

    // POST /api/images/generate
    if (path === '/api/images/generate') {
      return res.status(200).json({ ok: true });
    }

    // POST /api/shared/sync
    if (path === '/api/shared/sync') {
      return res.status(200).json({ changed: false });
    }

    // POST /api/work/call/*
    if (path.startsWith('/api/work/call/')) {
      const action = path.split('/').pop();
      if (action === 'start') return res.status(200).json({ sessionId: 'call_1', members });
      if (action === 'speak') return res.status(200).json({ ok: true });
      if (action === 'summary') return res.status(200).json({ summary: '' });
      if (action === 'user-input') return res.status(200).json({ ok: true });
      if (action === 'end') return res.status(200).json({ ok: true });
    }

    // Default: 404
    res.status(404).json({ error: { code: 'NOT_FOUND' } });
  } catch (e) {
    res.status(500).json({ error: { code: 'INTERNAL', message: e.message } });
  }
}
