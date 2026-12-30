import { commonError, durationMs, openAiChat, parseOpenAiChat } from './base.js';
import { PROVIDERS } from '../policy.js';

const BASE = 'https://api.groq.com/openai/v1';

export default {
  id: 'groq',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  looksLikeKey: (k) => k.startsWith('gsk_'),
  listModels: () => ({ method: 'GET', url: `${BASE}/models`, headers: {} }),
  parseModels: (json) => (json?.data || []).map((m) => ({
    id: m.id, label: m.id, free: Boolean(PROVIDERS.groq.models[m.id]),
    context: m.context_window || null, jsonMode: true,
  })),
  buildChat: ({ model, system, user, maxTokens, json }) => openAiChat({
    url: `${BASE}/chat/completions`, model, system, user,
    extra: {
      max_completion_tokens: maxTokens,
      temperature: 0.6,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      // Reasoning tokens count against the 8K-per-minute allowance, so keep them short and out of the answer.
      ...(model.startsWith('openai/gpt-oss') ? { reasoning_effort: 'low' } : {}),
      ...(model.startsWith('qwen/') ? { reasoning_format: 'hidden' } : {}),
    },
  }),
  parseChat: parseOpenAiChat,
  readLimits(h) {
    const n = (k) => (h[k] == null || h[k] === '' ? null : Number(h[k]));
    const limitDay = n('x-ratelimit-limit-requests');
    const limitMinuteTokens = n('x-ratelimit-limit-tokens');
    if (limitDay == null && limitMinuteTokens == null) return null;
    const s = PROVIDERS.groq.paidSignal;
    return {
      limitDay, remainingDay: n('x-ratelimit-remaining-requests'),
      limitMinuteTokens, remainingMinuteTokens: n('x-ratelimit-remaining-tokens'),
      resetMinuteTokensMs: durationMs(h['x-ratelimit-reset-tokens']),
      paidTier: (limitDay || 0) > s.maxFreeRequestsPerDay || (limitMinuteTokens || 0) > s.maxFreeTokensPerMinute,
    };
  },
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    // A browser cannot read Groq's retry-after header, but the message repeats the time.
    if (status === 429) e.retryAfterMs ??= durationMs(/try again in ([\d.hms]*[hms])/i.exec(e.message)?.[1]);
    if (status === 429 && (/per day|\bRPD\b|\bTPD\b/i.test(e.message) || headers['x-ratelimit-remaining-requests'] === '0')) {
      e.code = 'QUOTA_DAY';
    }
    // Some accounts also have a cap on output tokens per minute, which appears only in this message.
    const otpm = status === 429 && /\(OTPM\): Limit (\d+)/.exec(e.message);
    if (otpm) e.outputPerMinute = Number(otpm[1]);
    if (status === 400 && /json/i.test(e.providerCode + e.message)) e.code = 'JSON_MODE_FAILED';
    // Refusals name the account's organization and advertise the paid tier. Neither belongs in the saved log.
    e.message = e.message.replace(/ in organization `[^`]*`/g, '').replace(/\borg_\w+/g, 'org_•••').replace(/\s*Need more tokens\?.*$/s, '');
    if (status === 403 && /access|location|region|network/i.test(e.message)) e.code = 'REGION_BLOCKED';
    return e;
  },
};
