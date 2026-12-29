import { commonError, durationMs } from './base.js';
import { PROVIDERS } from '../policy.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';

export default {
  id: 'gemini',
  // Header, never "?key=" in the URL: URLs end up in logs.
  authHeaders: (key) => ({ 'x-goog-api-key': key }),
  looksLikeKey: (k) => /^(AIza|AQ\.)/.test(k),
  listModels: () => ({ method: 'GET', url: `${BASE}/models?pageSize=1000`, headers: {} }),
  parseModels: (json) => (json?.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => {
      const id = String(m.name || '').replace(/^models\//, '');
      return { id, label: m.displayName || id, free: Boolean(PROVIDERS.gemini.models[id]), context: m.inputTokenLimit || null, jsonMode: true };
    }),
  buildChat: ({ model, system, user, maxTokens, json }) => ({
    method: 'POST',
    url: `${BASE}/models/${model}:generateContent`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { maxOutputTokens: maxTokens, ...(json ? { responseMimeType: 'application/json' } : {}) },
    }),
  }),
  parseChat(json) {
    const c = json?.candidates?.[0];
    const text = (c?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
    const u = json?.usageMetadata || {};
    return {
      text,
      finish: c?.finishReason || json?.promptFeedback?.blockReason || null,
      responseId: json?.responseId || null,
      modelReported: json?.modelVersion || null,
      tokensIn: u.promptTokenCount ?? null,
      tokensOut: u.candidatesTokenCount == null && u.thoughtsTokenCount == null
        ? null : (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0),
      cost: null,
    };
  },
  readLimits: () => null, // Google sends no quota headers; the app keeps its own count.
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    const err = Array.isArray(e.json) ? e.json[0]?.error : e.json?.error;
    const details = err?.details || [];
    const find = (t) => details.find((d) => String(d['@type'] || '').endsWith(t));
    const reason = find('ErrorInfo')?.reason || '';
    if (/API_KEY_INVALID|API_KEY_SERVICE_BLOCKED/.test(reason) || /API key not valid/i.test(e.message)) e.code = 'AUTH_INVALID';
    if (/VERIFICATION_REQUIRED/.test(reason) || /must be verified/i.test(e.message)) e.code = 'VERIFY_REQUIRED';
    if (/location is not supported/i.test(e.message)) e.code = 'REGION_BLOCKED';
    if (status === 429) {
      const v = find('QuotaFailure')?.violations || [];
      const ids = v.map((x) => x.quotaId || '').join(' ');
      const retry = find('RetryInfo')?.retryDelay;
      if (retry) e.retryAfterMs = durationMs(retry);
      if (/PerDay/i.test(ids)) e.code = 'QUOTA_DAY';
      if (/FreeTier/i.test(ids)) e.freeTierConfirmed = true;
      // "limit: 0" means the free tier has no allowance at all for this model.
      if (/limit:\s*0\b/i.test(e.message)) e.code = 'MODEL_NOT_FREE';
    }
    return e;
  },
};
