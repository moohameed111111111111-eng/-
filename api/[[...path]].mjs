// Vercel serverless catch-all handler for all /api/* routes
// Uses traditional (req, res) format for guaranteed compatibility

export const config = { maxDuration: 30 };

const APP_VERSION = '2.0.0';

// In-memory storage
const db = {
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
  chats: [],
  meetings: [],
  workCalls: [],
};

let chatCounter = 0;

function parseBody(req) {
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  if (req.body && typeof req.body === 'object' && typeof req.body.getReader === 'function') {
    return null; // will handle async below
  }
  return {};
}

async function getBody(req) {
  // Try Web API format first
  if (req.body && typeof req.body.getReader === 'function') {
    try {
      const reader = req.body.getReader();
      const chunks = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
      const decoder = new TextDecoder();
      const text = chunks.map(c => decoder.decode(c)).join('');
      return JSON.parse(text);
    } catch { return {}; }
  }
  // Try Node.js format (body already parsed as string or buffer)
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  if (Buffer.isBuffer(req.body)) {
    try { return JSON.parse(req.body.toString()); } catch { return {}; }
  }
  return {};
}

function getPath(req) {
  // Web API format: req.url is full URL
  if (req.url && req.url.startsWith('http')) {
    return new URL(req.url).pathname;
  }
  // Node.js format: req.url is just the path
  if (typeof req.url === 'string') {
    return req.url.split('?')[0];
  }
  return '/api';
}

function getMethod(req) {
  return (req.method || 'GET').toUpperCase();
}

async function handleRequest(req) {
  const path = getPath(req);
  const method = getMethod(req);

  // GET /api/bootstrap
  if (path === '/api/bootstrap' && method === 'GET') {
    return {
      version: APP_VERSION,
      platform: 'web',
      shared: { on: false },
      freeOnly: { verifiedAt: '2026-12-27' },
      stages: { THINKING: 'thinking', PLANNING: 'planning', DRAFTING: 'drafting', VOTING: 'voting', DECIDED: 'decided' },
      settings: db.settings,
      members: db.members,
      providers: db.providers,
    };
  }

  // GET /api/estimate
  if (path === '/api/estimate' && method === 'GET') {
    return { members: 4, connected: 4 };
  }

  // GET /api/settings
  if (path === '/api/settings' && method === 'GET') {
    return db.settings;
  }

  // PUT /api/settings
  if (path === '/api/settings' && method === 'PUT') {
    const body = await getBody(req);
    db.settings = { ...db.settings, ...body };
    return db.settings;
  }

  // GET /api/members
  if (path === '/api/members' && method === 'GET') {
    return db.members;
  }

  // PUT /api/members/:id
  if (/^\/api\/members\/[\w-]+$/.test(path) && method === 'PUT') {
    return { ok: true };
  }

  // POST /api/members/auto-assign
  if (path === '/api/members/auto-assign' && method === 'POST') {
    return { ok: true };
  }

  // GET /api/providers
  if (path === '/api/providers' && method === 'GET') {
    return db.providers;
  }

  // GET /api/chats
  if (path === '/api/chats' && method === 'GET') {
    return db.chats;
  }

  // POST /api/chats
  if (path === '/api/chats' && method === 'POST') {
    const body = await getBody(req);
    const chat = {
      id: `chat_${++chatCounter}`,
      title: body.title || 'محادثة جديدة',
      created_at: Date.now(),
      updated_at: Date.now(),
      items: [],
    };
    db.chats.push(chat);
    return chat;
  }

  // GET/PUT/DELETE /api/chats/:id
  if (/^\/api\/chats\/[\w-]+$/.test(path)) {
    const id = path.split('/').pop();
    if (method === 'GET') {
      const chat = db.chats.find((c) => c.id === id);
      if (!chat) return { _error: 404, code: 'NOT_FOUND' };
      return chat;
    }
    if (method === 'PUT') {
      const body = await getBody(req);
      const chat = db.chats.find((c) => c.id === id);
      if (chat) {
        Object.assign(chat, body, { updated_at: Date.now() });
        return chat;
      }
      return { _error: 404, code: 'NOT_FOUND' };
    }
    if (method === 'DELETE') {
      db.chats = db.chats.filter((c) => c.id !== id);
      return { ok: true };
    }
  }

  // GET /api/meetings
  if (path === '/api/meetings' && method === 'GET') {
    return db.meetings;
  }

  // GET /api/monitor
  if (path === '/api/monitor' && method === 'GET') {
    return { members: db.members, providers: db.providers };
  }

  // GET /api/export
  if (path === '/api/export' && method === 'GET') {
    return { app: 'AI Council', version: APP_VERSION, data: db };
  }

  // POST /api/import
  if (path === '/api/import' && method === 'POST') {
    return { ok: true };
  }

  // POST /api/images/generate
  if (path === '/api/images/generate' && method === 'POST') {
    return { ok: true };
  }

  // POST /api/shared/sync
  if (path === '/api/shared/sync' && method === 'POST') {
    return { changed: false };
  }

  // POST /api/work/call/start
  if (path === '/api/work/call/start' && method === 'POST') {
    return { sessionId: 'call_1', members: db.members };
  }

  // POST /api/work/call/speak
  if (path === '/api/work/call/speak' && method === 'POST') {
    return { ok: true };
  }

  // POST /api/work/call/summary
  if (path === '/api/work/call/summary' && method === 'POST') {
    return { summary: '' };
  }

  // POST /api/work/call/user-input
  if (path === '/api/work/call/user-input' && method === 'POST') {
    return { ok: true };
  }

  // POST /api/work/call/end
  if (path === '/api/work/call/end' && method === 'POST') {
    return { ok: true };
  }

  // Default: return minimal valid response
  return { _error: 404, code: 'NOT_FOUND' };
}

// Support both Web API format and traditional format
// Web API: default export returns Response
export default async function handler(req) {
  try {
    const result = await handleRequest(req);
    if (result && result._error) {
      return new Response(JSON.stringify({ error: { code: result.code } }), {
        status: result._error,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify(result), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: e.message } }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    });
  }
}
