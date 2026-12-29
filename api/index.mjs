// Vercel serverless handler for the AI Council backend
// Standalone implementation - no imports from core modules to avoid bundling issues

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

export default async function handler(req) {
  const url = new URL(req.url, `https://${req.headers.get('host') || 'localhost'}`);
  const path = url.pathname;
  const method = req.method;

  // GET /api/bootstrap
  if (path === '/api/bootstrap' && method === 'GET') {
    return jsonResponse({
      version: APP_VERSION,
      platform: 'web',
      shared: { on: false },
      freeOnly: { verifiedAt: '2026-12-27' },
      stages: { THINKING: 'thinking', PLANNING: 'planning', DRAFTING: 'drafting', VOTING: 'voting', DECIDED: 'decided' },
      settings: db.settings,
      members: db.members,
      providers: db.providers,
    });
  }

  // GET /api/estimate
  if (path === '/api/estimate' && method === 'GET') {
    return jsonResponse({ members: 4, connected: 4 });
  }

  // GET /api/settings
  if (path === '/api/settings' && method === 'GET') {
    return jsonResponse(db.settings);
  }

  // PUT /api/settings
  if (path === '/api/settings' && method === 'PUT') {
    const body = await req.json().catch(() => ({}));
    db.settings = { ...db.settings, ...body };
    return jsonResponse(db.settings);
  }

  // GET /api/members
  if (path === '/api/members' && method === 'GET') {
    return jsonResponse(db.members);
  }

  // PUT /api/members/:id
  if (path.match(/^\/api\/members\/[\w-]+$/) && method === 'PUT') {
    return jsonResponse({ ok: true });
  }

  // POST /api/members/auto-assign
  if (path === '/api/members/auto-assign' && method === 'POST') {
    return jsonResponse({ ok: true });
  }

  // GET /api/providers
  if (path === '/api/providers' && method === 'GET') {
    return jsonResponse(db.providers);
  }

  // GET /api/chats
  if (path === '/api/chats' && method === 'GET') {
    return jsonResponse(db.chats);
  }

  // POST /api/chats
  if (path === '/api/chats' && method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const chat = {
      id: `chat_${++chatCounter}`,
      title: body.title || 'محادثة جديدة',
      created_at: Date.now(),
      updated_at: Date.now(),
      items: [],
    };
    db.chats.push(chat);
    return jsonResponse(chat);
  }

  // GET /api/chats/:id
  if (path.match(/^\/api\/chats\/[\w-]+$/) && method === 'GET') {
    const id = path.split('/').pop();
    const chat = db.chats.find((c) => c.id === id);
    if (!chat) return jsonError(404, 'NOT_FOUND');
    return jsonResponse(chat);
  }

  // PUT /api/chats/:id
  if (path.match(/^\/api\/chats\/[\w-]+$/) && method === 'PUT') {
    const id = path.split('/').pop();
    const body = await req.json().catch(() => ({}));
    const chat = db.chats.find((c) => c.id === id);
    if (chat) {
      Object.assign(chat, body, { updated_at: Date.now() });
      return jsonResponse(chat);
    }
    return jsonError(404, 'NOT_FOUND');
  }

  // DELETE /api/chats/:id
  if (path.match(/^\/api\/chats\/[\w-]+$/) && method === 'DELETE') {
    const id = path.split('/').pop();
    db.chats = db.chats.filter((c) => c.id !== id);
    return jsonResponse({ ok: true });
  }

  // GET /api/meetings
  if (path === '/api/meetings' && method === 'GET') {
    return jsonResponse(db.meetings);
  }

  // GET /api/monitor
  if (path === '/api/monitor' && method === 'GET') {
    return jsonResponse({ members: db.members, providers: db.providers });
  }

  // GET /api/export
  if (path === '/api/export' && method === 'GET') {
    return jsonResponse({ app: 'AI Council', version: APP_VERSION, data: db });
  }

  // POST /api/import
  if (path === '/api/import' && method === 'POST') {
    return jsonResponse({ ok: true });
  }

  // POST /api/images/generate
  if (path === '/api/images/generate' && method === 'POST') {
    return jsonResponse({ ok: true });
  }

  // POST /api/shared/sync
  if (path === '/api/shared/sync' && method === 'POST') {
    return jsonResponse({ changed: false });
  }

  // POST /api/work/call/start
  if (path === '/api/work/call/start' && method === 'POST') {
    return jsonResponse({ sessionId: 'call_1', members: db.members });
  }

  // POST /api/work/call/speak
  if (path === '/api/work/call/speak' && method === 'POST') {
    return jsonResponse({ ok: true });
  }

  // POST /api/work/call/summary
  if (path === '/api/work/call/summary' && method === 'POST') {
    return jsonResponse({ summary: '' });
  }

  // POST /api/work/call/user-input
  if (path === '/api/work/call/user-input' && method === 'POST') {
    return jsonResponse({ ok: true });
  }

  // POST /api/work/call/end
  if (path === '/api/work/call/end' && method === 'POST') {
    return jsonResponse({ ok: true });
  }

  // Default: 404
  return jsonError(404, 'NOT_FOUND');
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function jsonError(status, code) {
  return new Response(JSON.stringify({ error: { code } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export const config = {
  maxDuration: 30,
};
