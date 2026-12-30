import { commonError, openAiChat, parseOpenAiChat } from './base.js';

const BASE = 'https://api.mistral.ai/v1';

// Complete connector, but policy.js keeps generation locked: Mistral's free mode has no API usage.
export default {
  id: 'mistral',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  looksLikeKey: (k) => !/^(gsk_|sk-or-|AIza|AQ\.)/.test(k),
  listModels: () => ({ method: 'GET', url: `${BASE}/models`, headers: {} }),
  parseModels: (json) => (json?.data || [])
    .filter((m) => m.capabilities?.completion_chat !== false)
    .map((m) => ({ id: m.id, label: m.name || m.id, free: false, context: m.max_context_length || null, jsonMode: true })),
  buildChat: ({ model, system, user, maxTokens, json }) => openAiChat({
    url: `${BASE}/chat/completions`, model, system, user,
    extra: { max_tokens: maxTokens, temperature: 0.6, ...(json ? { response_format: { type: 'json_object' } } : {}) },
  }),
  parseChat: parseOpenAiChat,
  readLimits: () => null,
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    if (status === 429 && /month/i.test(e.message)) e.code = 'QUOTA_DAY';
    return e;
  },
};
