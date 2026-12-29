import { commonError, openAiChat, parseOpenAiChat } from './base.js';
import { orcaModelIsFree } from '../policy.js';

const BASE = 'https://api.orcarouter.ai/v1';

export default {
  id: 'orcarouter',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  looksLikeKey: (k) => k.startsWith('sk-orca-'),
  publicCatalogue: true,
  listModels: () => ({ method: 'GET', url: `${BASE}/models`, headers: {} }),
  parseModels: (json) => (json?.data || []).filter((m) => (m.supported_endpoint_types || ['openai']).includes('openai') && !m.router).map((m) => ({
    id: m.id, label: m.name || m.id, free: orcaModelIsFree(m), context: m.context_length || null, jsonMode: true,
  })),
  // Total spent so far, in cents. Free, and it shows whether the key is accepted.
  keyInfo: () => ({ method: 'GET', url: `${BASE}/dashboard/billing/usage`, headers: {} }),
  parseKeyInfo: (json) => ({ usageUsd: typeof json?.total_usage === 'number' ? json.total_usage / 100 : null }),
  buildChat({ model, system, user, maxTokens, json }) {
    const req = openAiChat({
      url: `${BASE}/chat/completions`, model, system, user,
      extra: { max_tokens: maxTokens, temperature: 0.6, ...(json ? { response_format: { type: 'json_object' } } : {}) },
    });
    req.headers['x-orcarouter-include-cost'] = 'true'; // each reply then states what it cost; anything above zero closes the connection
    return req;
  },
  parseChat(json) {
    const cost = json?.usage?.cost_usd;
    return { ...parseOpenAiChat(json), ...(cost != null ? { cost: Number(cost) || 0 } : {}) };
  },
  readLimits: () => null,
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    const m = e.json?.error?.metadata || {};
    if (m.reason === 'err_free_access_denied' || /link a GitHub account/i.test(e.message)) e.code = 'GITHUB_LINK_REQUIRED';
    else if (m.reason === 'err_free_prompt_cap') e.code = 'TOO_LARGE';
    else if (m.reason === 'err_free_rate') {
      const s = Number(m.retry_after_seconds);
      if (s > 0) e.retryAfterMs = s * 1000;
      e.code = s > 60 ? 'QUOTA_DAY' : s > 0 ? 'RATE_MINUTE' : 'UPSTREAM_BUSY'; // the minute window never needs more than 60 s
    }
    return e;
  },
};
