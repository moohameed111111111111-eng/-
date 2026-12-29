import { commonError, openAiChat, parseOpenAiChat } from './base.js';
import { FREEAI_MODELS } from '../policy.js';

// FreeAI: OpenAI-compatible. Shared through the owner's code only: a personal key is not accepted here.
const BASE = 'https://www.freeai.com/api/v1';

export default {
  id: 'freeai',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  looksLikeKey: () => false,
  listModels: () => ({ method: 'GET', url: `${BASE}/models`, headers: {} }),
  parseModels: (json) => (json?.data || [])
    .filter((m) => FREEAI_MODELS.includes(m.id))
    .map((m) => ({ id: m.id, label: m.name || m.id, free: true, context: m.context_length || m.limit?.context || null, jsonMode: true })),
  buildChat: ({ model, system, user, maxTokens, json }) => openAiChat({
    url: `${BASE}/chat/completions`, model, system, user,
    extra: { max_tokens: maxTokens, temperature: 0.6, ...(json ? { response_format: { type: 'json_object' } } : {}) },
  }),
  parseChat: parseOpenAiChat,
  readLimits: () => null,
  parseError: (status, headers, text) => commonError(status, headers, text),
};
