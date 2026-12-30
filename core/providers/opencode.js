import { commonError, openAiChat, parseOpenAiChat } from './base.js';
import { OPENCODE_MODELS } from '../policy.js';

// OpenCode Zen. Only the models whose price is zero for text (input and output) are listed in policy.js.
// Shared through the owner's code only: a personal key is not accepted here.
const BASE = 'https://opencode.ai/zen/v1';

export default {
  id: 'opencode',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  looksLikeKey: () => false,
  listModels: () => ({ method: 'GET', url: `${BASE}/models`, headers: {} }),
  parseModels: (json) => (json?.data || [])
    .filter((m) => OPENCODE_MODELS.includes(m.id))
    .map((m) => ({ id: m.id, label: m.name || m.id, free: true, context: m.limit?.context || null, jsonMode: true })),
  buildChat: ({ model, system, user, maxTokens, json }) => openAiChat({
    url: `${BASE}/chat/completions`, model, system, user,
    extra: { max_tokens: maxTokens, temperature: 0.6, ...(json ? { response_format: { type: 'json_object' } } : {}) },
  }),
  parseChat: parseOpenAiChat,
  readLimits: () => null,
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    // The free allowance is spent for a while; the reply names the wait in Retry-After.
    if (/FreeUsageLimit/i.test(text)) e.code = 'QUOTA_DAY';
    return e;
  },
};
