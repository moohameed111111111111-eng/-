import { commonError, openAiChat, parseOpenAiChat } from './base.js';
import { openRouterModelIsFree } from '../policy.js';

const BASE = 'https://openrouter.ai/api/v1';

export default {
  id: 'openrouter',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  looksLikeKey: (k) => k.startsWith('sk-or-'),
  publicCatalogue: true, // price list can be read without a key
  listModels: () => ({ method: 'GET', url: `${BASE}/models`, headers: {} }),
  parseModels: (json) => (json?.data || []).map((m) => ({
    id: m.id, label: m.name || m.id, free: openRouterModelIsFree(m),
    context: m.context_length || null, jsonMode: (m.supported_parameters || []).includes('response_format'),
  })),
  keyInfo: () => ({ method: 'GET', url: `${BASE}/key`, headers: {} }),
  parseKeyInfo(json) {
    const d = json?.data || {};
    const f = d.free_model_daily_requests || null;
    return {
      neverPaid: typeof d.is_free_tier === 'boolean' ? d.is_free_tier : null,
      usageUsd: typeof d.usage === 'number' ? d.usage : null,
      daily: f && Number.isFinite(f.limit) ? { limit: f.limit, remaining: Math.max(0, f.remaining ?? f.limit - f.used), used: f.used } : null,
    };
  },
  buildChat: ({ model, system, user, maxTokens, json }) => openAiChat({
    url: `${BASE}/chat/completions`, model, system, user,
    extra: {
      max_tokens: maxTokens,
      temperature: 0.6,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      // Second lock: OpenRouter refuses the request if no endpoint costs exactly zero.
      provider: { max_price: { prompt: 0, completion: 0, request: 0 } },
    },
  }),
  parseChat: parseOpenAiChat,
  readLimits: () => null,
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    if (status === 429) {
      if (/per-day/i.test(e.message)) e.code = 'QUOTA_DAY';
      else if (/upstream/i.test(e.message + JSON.stringify(e.json?.error?.metadata || ''))) e.code = 'UPSTREAM_BUSY';
      const h = e.json?.error?.metadata?.headers || {};
      const reset = Number(headers['x-ratelimit-reset'] || h['X-RateLimit-Reset']);
      if (reset > 1e12) e.resetAt = reset;
    }
    if (status === 404 && /data policy|privacy|no endpoints/i.test(e.message)) e.code = 'NO_FREE_ENDPOINT';
    return e;
  },
};
