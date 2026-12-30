import { commonError } from './base.js';
import { tavilyPlanIsFree } from '../policy.js';

const BASE = 'https://api.tavily.com';

// Web search, not a council member: it finds sources before the first round.
export default {
  id: 'tavily',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  looksLikeKey: (k) => k.startsWith('tvly-'),
  // Costs nothing, and says which plan the account is on and whether paid overage is switched on.
  keyInfo: () => ({ method: 'GET', url: `${BASE}/usage`, headers: {} }),
  parseKeyInfo(json) {
    const a = json?.account || {};
    const limit = Number.isFinite(a.plan_limit) ? a.plan_limit : null;
    return {
      plan: a.current_plan ?? null, paygoLimit: a.paygo_limit ?? null, paygoUsage: a.paygo_usage ?? 0, free: tavilyPlanIsFree(a),
      daily: limit == null ? null : { limit, remaining: Math.max(0, limit - (a.plan_usage || 0)), used: a.plan_usage || 0 },
    };
  },
  // Basic depth costs one credit. `auto_parameters` could raise the depth and the price, so it is never sent.
  buildSearch: ({ query, maxResults }) => ({
    method: 'POST', url: `${BASE}/search`, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, search_depth: 'basic', max_results: maxResults, include_usage: true }),
  }),
  parseSearch: (json) => ({
    requestId: json?.request_id || null,
    credits: json?.usage?.credits ?? null,
    results: (Array.isArray(json?.results) ? json.results : [])
      .filter((r) => /^https?:\/\//i.test(r?.url || '') && r.content)
      .map((r) => ({ url: String(r.url), title: /^https?:/i.test(r.title || '') ? '' : String(r.title || ''), content: String(r.content), score: Number(r.score) || 0 })),
  }),
  readLimits: () => null,
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    const detail = e.json?.detail?.error;
    if (typeof detail === 'string') e.message = detail.slice(0, 300);
    if (status === 432) e.code = 'QUOTA_MONTH'; // the plan's monthly credits are used up
    if (status === 433) e.code = 'PAID_TIER_DETECTED'; // only accounts with paid overage can get this
    return e;
  },
};
