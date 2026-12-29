export const config = { maxDuration: 30 };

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

export default function handler(req, res) {
  if (req.method === 'GET') {
    res.status(200).json(defaultProviders);
  } else {
    res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED' } });
  }
}
