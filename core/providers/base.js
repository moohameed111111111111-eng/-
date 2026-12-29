import { redact } from '../util.js';

// A connector is a plain object:
//   { id, authHeaders(key), listModels(), parseModels(json), buildChat(opts), parseChat(json),
//     parseError(status, headers, text), readLimits(headers), keyInfo?(), parseKeyInfo?(json), looksLikeKey(key) }
// Connectors only describe requests. They never send anything: the gateway does, after the policy check.

export function durationMs(v) {
  if (v == null) return null;
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Math.ceil(parseFloat(s) * 1000);
  let ms = 0, hit = false;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)(ms|d|h|m|s)/g)) {
    hit = true;
    ms += parseFloat(m[1]) * { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]];
  }
  return hit ? Math.ceil(ms) : null;
}

const pick = (text) => {
  try {
    const j = JSON.parse(text);
    const e = Array.isArray(j) ? j[0]?.error : j.error;
    const o = e && typeof e === 'object' ? e : j;
    const msg = o.message ?? o.detail ?? (typeof e === 'string' ? e : '');
    return { json: j, code: o.code ?? o.type ?? '', message: typeof msg === 'string' ? msg : JSON.stringify(msg) };
  } catch {
    return { json: null, code: '', message: String(text || '').slice(0, 300) };
  }
};

export function commonError(status, headers, text) {
  const { json, code, message } = pick(text);
  const out = { http: status, message: redact(message), providerCode: String(code), json, retryAfterMs: durationMs(headers['retry-after']) };
  if (status === 401) out.code = 'AUTH_INVALID';
  else if (status === 402) out.code = 'PAYMENT_REQUIRED';
  else if (status === 403) out.code = 'FORBIDDEN';
  else if (status === 404) out.code = 'MODEL_NOT_FOUND';
  else if (status === 413) out.code = 'TOO_LARGE';
  else if (status === 429) out.code = 'RATE_MINUTE';
  else if (status === 408 || status === 504) out.code = 'TIMEOUT';
  else if (status >= 500) out.code = 'SERVER';
  else out.code = 'BAD_REQUEST';
  return out;
}

export function openAiChat({ url, model, system, user, extra }) {
  return {
    method: 'POST',
    url,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      stream: false,
      ...extra,
    }),
  };
}

export function parseOpenAiChat(json) {
  const c = json?.choices?.[0];
  const content = c?.message?.content;
  const text = Array.isArray(content) ? content.map((p) => p.text || '').join('') : (content || '');
  return {
    text,
    finish: c?.finish_reason || null,
    responseId: json?.id || null,
    modelReported: json?.model || null,
    tokensIn: json?.usage?.prompt_tokens ?? null,
    tokensOut: json?.usage?.completion_tokens ?? null,
    cost: typeof json?.usage?.cost === 'number' ? json.usage.cost : null,
    embeddedError: json?.error || c?.error || null,
  };
}
