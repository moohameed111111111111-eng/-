// Vercel serverless handler for the AI Council backend.
// Minimal implementation that returns bootstrap data without a full database.
import { APP_VERSION } from '../core/app.js';
import { CHAIR_DEFAULT, FREE_ONLY, POLICY_VERIFIED_AT, PROVIDERS, PROVIDER_IDS, STAGES } from '../core/policy.js';
import { DEFAULT_MEMBERS } from '../core/members.js';
import { DEFAULT_SETTINGS } from '../core/util.js';

const DEFAULT_SETTINGS_OBJ = { language: 'ar', theme: 'dark' };

// Simple in-memory store
const store = {
  settings: new Map([['language', 'ar'], ['theme', 'dark']]),
  members: DEFAULT_MEMBERS.map((m, i) => ({
    ...m,
    id: m.id || `mem_${i}`,
    enabled: 1,
    is_chair: m.role_key === 'strategist' ? 1 : 0,
    seat: i + 1,
  })),
  providers: PROVIDER_IDS.map((id) => ({
    id,
    enabled: 1,
    model: PROVIDERS[id].preferred?.[0] || '',
  })),
};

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
      freeOnly: { ...FREE_ONLY, verifiedAt: POLICY_VERIFIED_AT },
      stages: STAGES,
      settings: { ...DEFAULT_SETTINGS_OBJ },
      members: store.members.map((m) => ({
        ...m,
        enabled: !!m.enabled,
        is_chair: !!m.is_chair,
        avatar: { strategist: 'olivia', critic: 'ethan', researcher: 'sophia', engineer: 'liam' }[m.role_key] || null,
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
