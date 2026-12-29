import { commonError, openAiChat, parseOpenAiChat } from './base.js';
import { xkiroAccountIsFree, xkiroModelIsFree } from '../policy.js';

const BASE = 'https://api.xkiro.com/v1';
// These think at length unless told not to. The others start with thinking switched off, and any effort value would switch it on.
const THINKS = /^(stealth|reflection|sensenova|subquadratic)\//;
const n = (v) => (Number.isFinite(v) ? v : null);

// A gateway that passes each request on to other companies' models. The model names are the ones it reports.
export default {
  id: 'xkiro',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  looksLikeKey: (k) => k.startsWith('sk-xt-'),
  publicCatalogue: true,
  listModels: () => ({ method: 'GET', url: `${BASE}/models`, headers: {} }),
  parseModels: (json) => (json?.data || []).filter((m) => m?.modality === 'chat').map((m) => ({
    id: m.id, label: m.display_name || m.id, free: xkiroModelIsFree(m), context: m.context_length || null, jsonMode: true,
  })),
  // Costs nothing and is not counted: says whether the account could be charged, and how many free tokens are left today.
  keyInfo: () => ({ method: 'GET', url: `${BASE}/usage`, headers: {} }),
  parseKeyInfo(json) {
    const f = json?.free_tokens || {};
    return {
      plan: json?.plan_name ?? json?.plan ?? null, walletUsd: Number(json?.wallet?.available_usd) || 0, free: xkiroAccountIsFree(json),
      tokens: n(f.limit_per_day) == null ? null : { limit: f.limit_per_day, used: n(f.used_today) ?? 0 },
    };
  },
  buildChat: ({ model, system, user, maxTokens, json }) => openAiChat({
    url: `${BASE}/chat/completions`, model, system, user,
    extra: {
      max_tokens: maxTokens,
      temperature: 0.6,
      ...(THINKS.test(model) ? { reasoning_effort: 'low' } : {}),
      ...(json ? { response_format: { type: 'json_object' } } : {}),
    },
  }),
  parseChat: parseOpenAiChat,
  readLimits: () => null,
  // 409 is not in its documentation; it came once from a free model on 2026-12-24 and passed on the next request.
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    if (/^(free_)?token_quota_exceeded$/.test(e.providerCode)) e.code = 'QUOTA_DAY';
    else if (e.providerCode === 'concurrency_limit_exceeded' || [409, 503, 529].includes(status)) e.code = 'UPSTREAM_BUSY';
    else if (status === 403 && /free models|paid account|plan/i.test(e.message)) e.code = 'MODEL_NOT_FREE';
    else if (e.providerCode === 'gateway_timeout') e.code = 'TIMEOUT';
    return e;
  },
};
