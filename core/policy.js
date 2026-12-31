// FREE_ONLY policy. This is code, not a setting: there is no switch, env var or API
// route that turns it off. Everything the gateway may send is decided from this file.
//
// Facts below were read from the providers' own pages on POLICY_VERIFIED_AT.
// Free plans change often; when they do, edit this file and the date.

export const POLICY_VERIFIED_AT = '2026-12-24';

export const FREE_ONLY = Object.freeze({
  enabled: true,
  allowPaidApi: false,
  allowSubscriptions: false,
  allowBilling: false,
  allowCreditPurchase: false,
  allowPaidFallback: false,
  claimUnlimited: false,
});

const groqLimits = Object.freeze({ rpm: 10, rpd: 100, tpm: 8000, tpd: 200000 });
// Seen on a real free account on 2026-12-23; Groq's docs mention output limits without giving the numbers.
const groqQwen = Object.freeze({ ...groqLimits, otpm: 1000 });
const flash = Object.freeze({ rpm: 5, rpd: 20, tpm: 250000, tpd: null });
const lite = Object.freeze({ rpm: 15, rpd: 500, tpm: 250000, tpd: null });

// Workers AI models that answered on the Workers Free plan on 2026-12-25. Each was called once with a short test.
// Refused on the free plan (paid only, or not for this account): inkling-2-small, deepseek-v4.1-flash-1214,
// deepseek-v4.1-flash-1017, glm-5.3, eurollm-9b-it, apertus-v1.5-8b. Need an agreement or another API: llama-3.2-11b-vision, clairic, clairic-flash.
export const CLOUDFLARE_MODELS = Object.freeze([
  '@cf/openai/gpt-oss-120b',
  '@cf/mistral/mistral-7b-instruct-v0.2-lora',
  '@cf/zai-org/glm-4.7-flash',
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  '@cf/ibm-granite/granite-4.0-h-micro',
  '@cf/qwen/qwen2.5-coder-32b-instruct',
  '@cf/aisingapore/gemma-sea-lion-v4-27b-it',
  '@cf/google/gemma-4-26b-a4b-it',
  '@cf/mistralai/mistral-small-3.1-24b-instruct',
  '@cf/qwen/qwen3.8-27b',
  '@cf/openai/gpt-oss-20b',
  '@cf/meta/llama-4-scout-17b-16e-instruct',
]);

// Cloudflare Workers AI image generation models (free tier uses Neurons)
export const CLOUDFLARE_IMAGE_MODELS = Object.freeze([
  '@cf/black-forest-labs/flux-2-klein-9b',
  '@cf/black-forest-labs/flux-2-klein-4b',
  '@cf/leonardo/lucid-origin',
  '@cf/leonardo/phoenix-1.0',
]);

// Cloudflare Workers AI audio models (FREE - no Neurons cost!)
export const CLOUDFLARE_AUDIO_MODELS = Object.freeze([
  '@cf/deepgram/nova-3',      // Speech-to-text (FREE!) — Workers AI languages: en/es/fr/de/hi/ru/pt/ja/it/nl, no Arabic
  '@cf/openai/whisper-large-v3-turbo', // Speech-to-text fallback for Arabic/dialects (Workers AI free neuron allotment)
  '@cf/deepgram/aura-2-en',   // Text-to-speech English (FREE!)
  '@cf/deepgram/aura-2-es',   // Text-to-speech Spanish (FREE!)
]);

// Cloudflare Workers AI vision models (uses Neurons)
export const CLOUDFLARE_VISION_MODELS = Object.freeze([
  '@cf/moondream/moondream3.1-9B-A2B',
  '@cf/google/gemma-4-26b-a4b-it',  // Multimodal with vision
]);

// Cloudflare Workers AI embedding models (uses Neurons)
export const CLOUDFLARE_EMBEDDING_MODELS = Object.freeze([
  '@cf/google/embeddinggemma-2',
  '@cf/baai/bge-m3',  // Multilingual
  '@cf/baai/bge-large-en-v1.5',
]);

// Cloudflare Workers AI translation models (uses Neurons)
export const CLOUDFLARE_TRANSLATION_MODELS = Object.freeze([
  '@cf/meta/m2m100-1.2b',  // 100 languages
]);

// OpenCode Zen models whose text price is zero for input and output, as listed on 2026-12-25.
export const OPENCODE_MODELS = Object.freeze(['big-pickle', 'mimo-v2.6-flash-free', 'deepseek-v4.1-flash-free', 'iceman-free', 'nemotron-3.5-super-vl-free', 'nemotron-3.5-lightning-free', 'hy4-flash-free', 'muse-ember-1.1-free', 'flint-v1.1-free']);
// FreeAI: the owner's key, kept on the host. Every model on the free list is free (cost 0 in the reply).
// The auto/* routes may answer with a different model than the one requested; the reply names the one that answered.
export const FREEAI_MODELS = Object.freeze(['auto/coding:free', 'auto/chat:free', 'auto/reasoning:free', 'cheaperinference/nemotron-3.5-lightning-free', 'cheaperinference/glyph-cluster', 'cheaperinference/beam-contributor', 'cheaperinference/flint-v1.1', 'cheaperinference/toolcall']);

// The chair (strategist seat) is a free model with tools, reasoning and vision, and the largest free allowance we have.
// Used for new installs and when members are assigned automatically. Chosen by the owner on 25 Dec 2026.
export const CHAIR_DEFAULT = Object.freeze({ provider: 'xkiro', model: 'qwen/qwen3.8-max:free' });

export const PROVIDERS = Object.freeze({
  groq: Object.freeze({
    id: 'groq',
    name: 'Groq',
    host: 'api.groq.com',
    routes: [
      { method: 'GET', path: /^\/openai\/v1\/models$/, kind: 'free-read' },
      { method: 'POST', path: /^\/openai\/v1\/chat\/completions$/, kind: 'generate' },
    ],
    freeGeneration: true,
    billingAckRequired: true,
    quotaScope: 'model',
    dayZone: 'UTC',
    limitsBasis: 'official',
    models: Object.freeze({
      'openai/gpt-oss-120b': groqLimits,
      'openai/gpt-oss-20b': groqLimits,
      'qwen/qwen3.8-27b': groqQwen,
    }),
    defaultModel: 'openai/gpt-oss-120b',
    // Free plan: 100 requests/day, 8K tokens/min. Developer (paid) plan: 500K/day, 250K/min.
    // Groq reports both numbers on every response, so a paid organisation is recognisable.
    paidSignal: Object.freeze({ maxFreeRequestsPerDay: 14400, maxFreeTokensPerMinute: 30000 }),
    maxInputTokens: 8000,
    maxOutputTokens: 2200,
    keyUrl: 'https://console.groq.com/keys',
    billingUrl: 'https://console.groq.com/settings/billing/plans',
    sources: [
      'https://console.groq.com/docs/rate-limits',
      'https://console.groq.com/docs/models',
      'https://console.groq.com/docs/billing-faqs',
    ],
  }),
  gemini: Object.freeze({
    id: 'gemini',
    name: 'Google Gemini',
    host: 'generativelanguage.googleapis.com',
    routes: [
      { method: 'GET', path: /^\/v1beta\/models$/, kind: 'free-read' },
      { method: 'POST', path: /^\/v1beta\/models\/[a-z0-9.-]+:generateContent$/, kind: 'generate' },
    ],
    freeGeneration: true,
    billingAckRequired: true,
    quotaScope: 'model',
    dayZone: 'America/Los_Angeles',
    // Google does not publish free-tier numbers; these are user-reported and only used as local caps.
    limitsBasis: 'reported',
    models: Object.freeze({
      'gemini-3.5-flash-lite': lite,
      'gemini-3.1-flash-lite': lite,
      'gemini-3.8-flash': flash,
      'gemini-3.6-flash': flash,
      'gemini-3-flash-preview': flash,
      'gemini-4-hydrogen': flash,
      'gemini-helium': flash,
      'gemma-4-31b-it': flash,
      'gemma-4-26b-a4b-it': flash,
    }),
    defaultModel: 'gemini-3.5-flash-lite',
    maxInputTokens: 50000,
    maxOutputTokens: 8192, // thinking tokens are counted in here
    keyUrl: 'https://aistudio.google.com/api-keys',
    billingUrl: 'https://aistudio.google.com/projects',
    sources: [
      'https://ai.google.dev/gemini-api/docs/pricing',
      'https://ai.google.dev/gemini-api/docs/rate-limits',
      'https://ai.google.dev/gemini-api/terms',
    ],
  }),
  openrouter: Object.freeze({
    id: 'openrouter',
    name: 'OpenRouter',
    host: 'openrouter.ai',
    routes: [
      { method: 'GET', path: /^\/api\/v1\/models$/, kind: 'free-read' },
      { method: 'GET', path: /^\/api\/v1\/key$/, kind: 'free-read' },
      { method: 'POST', path: /^\/api\/v1\/chat\/completions$/, kind: 'generate' },
    ],
    freeGeneration: true,
    billingAckRequired: false, // price is proven per request instead, see openRouterModelIsFree
    quotaScope: 'provider',
    dayZone: 'UTC',
    limitsBasis: 'official',
    models: null, // never a fixed list: checked against the live price catalogue
    accountLimits: Object.freeze({ rpm: 20, rpd: 50, tpm: null, tpd: null }),
    catalogueMaxAgeMs: 24 * 3600 * 1000,
    defaultModel: 'z-ai/glm-5.3:free',
    maxInputTokens: 28000,
    maxOutputTokens: 3000,
    keyUrl: 'https://openrouter.ai/settings/keys',
    billingUrl: 'https://openrouter.ai/settings/credits',
    sources: [
      'https://openrouter.ai/docs/api-reference/limits',
      'https://openrouter.ai/pricing',
    ],
  }),
  cloudflare: Object.freeze({
    id: 'cloudflare',
    name: 'Cloudflare Workers AI',
    host: 'api.cloudflare.com',
    routes: [
      { method: 'GET', path: /^\/ai\/models\/search$/, kind: 'free-read' },
      { method: 'POST', path: /^\/ai\/v1\/chat\/completions$/, kind: 'generate' },
      { method: 'POST', path: /^\/ai\/run\/@cf\/.+$/, kind: 'run' },
    ],
    freeGeneration: true,
    billingAckRequired: false,
    quotaScope: 'provider',
    dayZone: 'UTC',
    limitsBasis: 'official',
    // Workers Free: 10,000 Neurons a day for every model, reset at 00:00 UTC. Over that the call fails, nothing is billed.
    models: Object.freeze(Object.fromEntries(CLOUDFLARE_MODELS.map((m) => [m, Object.freeze({ rpm: null, rpd: null, tpm: null, tpd: null })]))),
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    maxInputTokens: 28000,
    maxOutputTokens: 2000,
    keyUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    billingUrl: 'https://dash.cloudflare.com/',
    sources: [
      'https://developers.cloudflare.com/workers-ai/platform/pricing/',
    ],
  }),
  opencode: Object.freeze({
    id: 'opencode',
    name: 'OpenCode Zen',
    host: 'opencode.ai',
    routes: [
      { method: 'GET', path: /^\/zen\/v1\/models$/, kind: 'free-read' },
      { method: 'POST', path: /^\/zen\/v1\/chat\/completions$/, kind: 'generate' },
    ],
    freeGeneration: true,
    billingAckRequired: false,
    quotaScope: 'provider',
    dayZone: 'UTC',
    limitsBasis: 'reported',
    models: Object.freeze(Object.fromEntries(OPENCODE_MODELS.map((m) => [m, Object.freeze({ rpm: null, rpd: null, tpm: null, tpd: null })]))),
    defaultModel: 'big-pickle',
    maxInputTokens: 28000,
    maxOutputTokens: 2000,
    keyUrl: 'https://opencode.ai/auth',
    billingUrl: 'https://opencode.ai/go',
    sources: ['https://opencode.ai/docs/zen'],
  }),
  freeai: Object.freeze({
    id: 'freeai',
    name: 'FreeAI',
    host: 'www.freeai.com',
    routes: [
      { method: 'GET', path: /^\/api\/v1\/models$/, kind: 'free-read' },
      { method: 'POST', path: /^\/api\/v1\/chat\/completions$/, kind: 'generate' },
    ],
    freeGeneration: true,
    billingAckRequired: false,
    quotaScope: 'provider',
    dayZone: 'UTC',
    limitsBasis: 'reported',
    models: Object.freeze(Object.fromEntries(FREEAI_MODELS.map((m) => [m, Object.freeze({ rpm: null, rpd: null, tpm: null, tpd: null })]))),
    defaultModel: 'auto/chat:free',
    maxInputTokens: 28000,
    maxOutputTokens: 2000,
    keyUrl: 'https://www.freeai.com/',
    billingUrl: 'https://www.freeai.com/',
    sources: ['https://www.freeai.com/docs'],
  }),
  mistral: Object.freeze({
    id: 'mistral',
    name: 'Mistral',
    host: 'api.mistral.ai',
    routes: [
      { method: 'GET', path: /^\/v1\/models$/, kind: 'free-read' },
      { method: 'POST', path: /^\/v1\/chat\/completions$/, kind: 'generate' },
    ],
    // "Free mode includes a monthly allowance for trying Vibe and Studio, but no API usage…
    //  requests … fail with HTTP status 402 (code 2314)". The only way to get an answer is to pay,
    //  so generation stays locked until Mistral offers a free API again.
    freeGeneration: false,
    billingAckRequired: true,
    quotaScope: 'provider',
    dayZone: 'UTC',
    limitsBasis: 'official',
    models: Object.freeze({}),
    accountLimits: Object.freeze({ rpm: null, rpd: 0, tpm: null, tpd: null }),
    defaultModel: '',
    maxInputTokens: 28000,
    maxOutputTokens: 3000,
    keyUrl: 'https://console.mistral.ai/api-keys',
    billingUrl: 'https://admin.mistral.ai',
    sources: ['https://docs.mistral.ai/admin/billing-usage/usage-limits'],
  }),
  // Not a model: finds web sources for the council before the first round.
  tavily: Object.freeze({
    id: 'tavily',
    name: 'Tavily',
    kind: 'search',
    host: 'api.tavily.com',
    routes: [
      { method: 'GET', path: /^\/usage$/, kind: 'free-read' },
      { method: 'POST', path: /^\/search$/, kind: 'search' },
    ],
    freeGeneration: true,
    billingAckRequired: false, // the plan is read from the account before searching, see tavilyPlanIsFree
    quotaScope: 'provider',
    quotaWindow: 'month', // credits renew on the first day of each month
    dayZone: 'UTC',
    limitsBasis: 'official',
    models: Object.freeze({}),
    accountLimits: Object.freeze({ rpm: 100, rpd: 1000, tpm: null, tpd: null }), // 1,000 credits per window
    defaultModel: '',
    keyUrl: 'https://app.tavily.com/home',
    billingUrl: 'https://app.tavily.com/billing',
    sources: [
      'https://docs.tavily.com/documentation/api-credits',
      'https://docs.tavily.com/documentation/rate-limits',
    ],
  }),
  // A gateway to other companies' models. Claude cannot be reached through it from an app of your own.
  xkiro: Object.freeze({
    id: 'xkiro',
    name: 'xKiro',
    host: 'api.xkiro.com',
    routes: [
      { method: 'GET', path: /^\/v1\/models$/, kind: 'free-read' },
      { method: 'GET', path: /^\/v1\/usage$/, kind: 'free-read' },
      { method: 'POST', path: /^\/v1\/chat\/completions$/, kind: 'generate' },
    ],
    freeGeneration: true,
    billingAckRequired: false, // the account is read before it is used, see xkiroAccountIsFree
    planCheck: true,
    // It refuses calls from web pages, so the web version sends them through its own host, and only after the user agrees.
    webRelay: true,
    quotaScope: 'provider',
    parallelModels: true, // one shared allowance, but different models may answer at the same time
    dayZone: 'UTC',
    limitsBasis: 'official',
    models: null, // checked against the live price list, which changes often
    accountLimits: Object.freeze({ rpm: null, rpd: null, tpm: null, tpd: 500000 }),
    catalogueMaxAgeMs: 6 * 3600 * 1000,
    timeoutMs: 180000,
    defaultModel: 'qwen/qwen3.8-max:free',
    // Answered in Arabic, with valid JSON, on a real free account on 2026-12-24.
    // Left out: cohere/command-a-plus, which twice spent a whole reply on thinking and returned nothing.
    unproven: Object.freeze(['cohere/command-a-plus', 'recursive/flint-v1.1:free']), // the second gave no reply within 100 s
    preferred: Object.freeze(['qwen/qwen3.8-max:free', 'sensenova/sensenova-6.8-flash-lite', 'reflection/beam-contributor:free', 'qwen/qwen3.8-omni-flash:free', 'cohere/command-a']),
    maxInputTokens: 28000,
    maxOutputTokens: 10000, // thinking is counted in here
    keyUrl: 'https://xkiro.com/dashboard',
    billingUrl: 'https://xkiro.com/dashboard',
    sources: [
      'https://docs.xkiro.com/models/tiers/',
      'https://docs.xkiro.com/api/rate-limits/',
      'https://docs.xkiro.com/guides/wallet/',
    ],
  }),
  // Another gateway. Its free models need a long-standing GitHub account linked in the user's profile there.
  orcarouter: Object.freeze({
    id: 'orcarouter',
    name: 'OrcaRouter',
    host: 'api.orcarouter.ai',
    routes: [
      { method: 'GET', path: /^\/v1\/models$/, kind: 'free-read' },
      { method: 'GET', path: /^\/v1\/dashboard\/billing\/usage$/, kind: 'free-read' },
      { method: 'POST', path: /^\/v1\/chat\/completions$/, kind: 'generate' },
    ],
    freeGeneration: true,
    billingAckRequired: true, // it does not say whether the account holds credit
    quotaScope: 'provider', // counted for the whole workspace
    dayZone: 'UTC',
    limitsBasis: 'official',
    models: null,
    accountLimits: Object.freeze({ rpm: 10, rpd: 50, tpm: null, tpd: null }),
    catalogueMaxAgeMs: 6 * 3600 * 1000,
    timeoutMs: 180000,
    defaultModel: 'z-ai/glm-5.3-flash-free',
    preferred: Object.freeze(['z-ai/glm-5.3-flash-free', 'deepseek/deepseek-v4.1-flash-1214-free']),
    maxInputTokens: 8000, // the free tier caps the length of a prompt without saying where
    maxOutputTokens: 6000,
    keyUrl: 'https://www.orcarouter.ai/console/get-started',
    billingUrl: 'https://www.orcarouter.ai/console/billing',
    sources: [
      'https://docs.orcarouter.ai/routing/free-models',
      'https://docs.orcarouter.ai/operations/billing-and-usage',
    ],
  }),
  // Not a model: the user's own file storage, browsed and fed from inside the app.
  // The token is the user's own (generated in their Dropbox app console), never
  // an owner/env key, so these routes bypass the chat blocker like free reads —
  // the key is still required and decrypted per request by the gateway.
  dropbox: Object.freeze({
    id: 'dropbox',
    name: 'Dropbox',
    kind: 'storage',
    host: 'api.dropboxapi.com',
    hosts: Object.freeze(['content.dropboxapi.com']), // temporary download links live here
    routes: [
      { method: 'POST', path: /^\/2\/users\/get_current_account$/, kind: 'free-read' },
      { method: 'POST', path: /^\/2\/files\/list_folder$/, kind: 'files' },
      { method: 'POST', path: /^\/2\/files\/list_folder\/continue$/, kind: 'files' },
      { method: 'POST', path: /^\/2\/files\/get_metadata$/, kind: 'files' },
      { method: 'POST', path: /^\/2\/files\/get_temporary_link$/, kind: 'files' },
      { method: 'POST', path: /^\/2\/files\/upload$/, kind: 'files' },
    ],
    freeGeneration: false,
    billingAckRequired: false,
    quotaScope: 'provider',
    dayZone: 'UTC',
    limitsBasis: 'official',
    models: Object.freeze({}),
    accountLimits: Object.freeze({ rpm: null, rpd: null, tpm: null, tpd: null }),
    defaultModel: '',
    keyUrl: 'https://www.dropbox.com/developers/apps',
    billingUrl: 'https://www.dropbox.com/account/plan',
    sources: [
      'https://www.dropbox.com/developers/documentation/http/documentation',
      'https://www.dropbox.com/developers/documentation/http/faq',
    ],
  }),
});

export const PROVIDER_IDS = Object.freeze(Object.keys(PROVIDERS));
export const SEARCH_ID = 'tavily';
export const CHAT_IDS = Object.freeze(PROVIDER_IDS.filter((id) => PROVIDERS[id].kind !== 'search' && PROVIDERS[id].kind !== 'storage'));

export class PolicyError extends Error {
  constructor(code, detail = {}) {
    super(code);
    this.name = 'PolicyError';
    this.code = code;
    this.detail = detail;
  }
}

function everyPriceIsZero(value) {
  if (value == null) return true;
  if (Array.isArray(value)) return value.every(everyPriceIsZero);
  if (typeof value === 'object') {
    return Object.entries(value).every(([k, v]) => k.startsWith('min_') || everyPriceIsZero(v));
  }
  const n = Number(value);
  return Number.isFinite(n) && n === 0;
}

// A model counts as free only if *every* price field is zero. Looking at prompt/completion alone
// is not enough: some catalogue entries show 0/0 there and still charge a per-request fee.
export function openRouterModelIsFree(entry) {
  if (!entry || typeof entry.id !== 'string' || !entry.pricing) return false;
  if (!(entry.id.endsWith(':free') || entry.id === 'openrouter/free')) return false;
  if (entry.pricing.prompt == null || entry.pricing.completion == null) return false;
  const out = entry.architecture?.output_modalities;
  if (Array.isArray(out) && out.some((m) => m !== 'text')) return false;
  return everyPriceIsZero(entry.pricing);
}

// Free means the Researcher plan with paid overage switched off. With overage on, search 1,001 would cost money.
export const tavilyPlanIsFree = (account) => account?.current_plan === 'Researcher' && !account.paygo_limit && !account.paygo_usage;

// Free tier by the provider's own label, and every price zero. Some free models have no ":free" in their name.
export function xkiroModelIsFree(entry) {
  if (!entry || typeof entry.id !== 'string' || entry.access_tier !== 'free' || entry.modality !== 'chat' || !entry.pricing) return false;
  const { currency, unit, ...prices } = entry.pricing;
  return prices.input != null && prices.output != null && everyPriceIsZero(prices);
}

// The paid twin of a free model differs only by the missing "-free", so both the name and the price must say free.
export function orcaModelIsFree(entry) {
  if (!entry || typeof entry.id !== 'string' || !entry.id.endsWith('-free')) return false;
  return Boolean(entry.pricing) && Object.keys(entry.pricing).length > 0 && everyPriceIsZero(entry.pricing);
}

// With no plan and an empty wallet there is nothing the provider could charge, whatever happens to its price list.
export function xkiroAccountIsFree(json) {
  if (json?.object !== 'usage' || json.subscription) return false;
  if (json.plan != null && String(json.plan).toLowerCase() !== 'free') return false;
  return !json.wallet || [json.wallet.balance_usd, json.wallet.available_usd].every((v) => Number(v ?? 0) === 0);
}

const BODY_ALLOW = Object.freeze({
  xkiro: ['model', 'messages', 'max_tokens', 'temperature', 'response_format', 'reasoning_effort', 'stream'], // never web_search: it can be charged
  tavily: ['query', 'search_depth', 'max_results', 'include_usage'],
  orcarouter: ['model', 'messages', 'max_tokens', 'temperature', 'response_format', 'stream'], // never models or tools: both can lead to paid use
  groq: ['model', 'messages', 'max_completion_tokens', 'temperature', 'response_format', 'reasoning_effort', 'reasoning_format', 'stream'],
  openrouter: ['model', 'messages', 'max_tokens', 'temperature', 'response_format', 'provider', 'stream'],
  mistral: ['model', 'messages', 'max_tokens', 'temperature', 'response_format', 'stream'],
  cloudflare: ['model', 'messages', 'max_tokens', 'temperature', 'response_format', 'stream', 'prompt', 'width', 'height', 'num_steps', 'guidance'], // image fields only pass with a whitelisted image model below
  freeai: ['model', 'messages', 'max_tokens', 'temperature', 'response_format', 'stream'], // never tools: the auto routes may pick a model that cannot take them
  opencode: ['model', 'messages', 'max_tokens', 'temperature', 'response_format', 'stream'], // never tools: a paid model could be reached // never tools or ai.run: both can cost more neurons
  gemini: ['systemInstruction', 'contents', 'generationConfig'],
});

// Final check on the exact bytes about to leave the device.
export function assertRequestAllowed(providerId, req, approvedModel) {
  const p = PROVIDERS[providerId];
  if (!p) throw new PolicyError('PROVIDER_UNKNOWN', { providerId });
  let url;
  try { url = new URL(req.url); } catch { throw new PolicyError('HOST_NOT_ALLOWED'); }
  const hosts = [p.host, ...(p.hosts || [])];
  if (url.protocol !== 'https:' || !hosts.includes(url.host) || url.username || url.password) {
    throw new PolicyError('HOST_NOT_ALLOWED', { host: url.host });
  }
  const route = p.routes.find((r) => r.method === req.method && r.path.test(url.pathname));
  if (!route) throw new PolicyError('ROUTE_NOT_ALLOWED', { path: url.pathname });
  if (route.kind === 'free-read') return route.kind;
  if (route.kind === 'files') return route.kind; // storage ops: no model, no generation limits; the key check in send() still applies
  if (!p.freeGeneration) throw new PolicyError('NO_FREE_API', { providerId });

  if (route.kind === 'run') {
    // Workers AI run endpoint: the model travels in the path, not the body.
    // Only whitelisted free image/audio models may pass, and only the exact approved one.
    const sentRunModel = decodeURIComponent(url.pathname.replace(/^\/ai\/run\//, ''));
    const runAllowed = [...CLOUDFLARE_IMAGE_MODELS, ...CLOUDFLARE_AUDIO_MODELS];
    if (!runAllowed.includes(sentRunModel) || sentRunModel !== approvedModel) {
      throw new PolicyError('MODEL_NOT_FREE', { model: sentRunModel });
    }
    const ctype = String(req.headers?.['content-type'] || req.headers?.['Content-Type'] || '');
    const isBinaryBody = req.body instanceof Uint8Array || req.body instanceof ArrayBuffer || ArrayBuffer.isView(req.body) || ctype.startsWith('audio/');
    if (isBinaryBody) return route.kind; // speech-to-text uploads raw audio bytes
    let runBody;
    try { runBody = JSON.parse(req.body); } catch { throw new PolicyError('BODY_NOT_ALLOWED'); }
    const runFields = CLOUDFLARE_IMAGE_MODELS.includes(sentRunModel) ? ['prompt', 'width', 'height', 'num_steps', 'guidance'] : ['text', 'speaker'];
    const runExtra = Object.keys(runBody || {}).filter((k) => !runFields.includes(k));
    if (runExtra.length) throw new PolicyError('BODY_NOT_ALLOWED', { fields: runExtra });
    return route.kind;
  }

  const body = JSON.parse(req.body);
  const extra = Object.keys(body).filter((k) => !BODY_ALLOW[providerId].includes(k));
  if (extra.length) throw new PolicyError('BODY_NOT_ALLOWED', { fields: extra });
  if (route.kind === 'search') {
    if (body.search_depth !== 'basic') throw new PolicyError('BODY_NOT_ALLOWED', { fields: ['search_depth'] }); // deeper costs more
    return route.kind;
  }
  const sentModel = providerId === 'gemini'
    ? url.pathname.split('/').pop().replace(':generateContent', '')
    : body.model;
  if (!approvedModel || sentModel !== approvedModel) {
    throw new PolicyError('MODEL_NOT_FREE', { model: sentModel });
  }
  if (providerId === 'openrouter') {
    const cap = body.provider?.max_price;
    if (!cap || Number(cap.prompt) !== 0 || Number(cap.completion) !== 0) {
      throw new PolicyError('PRICE_CAP_MISSING');
    }
  }
  return route.kind;
}

export function limitsFor(providerId, model) {
  const p = PROVIDERS[providerId];
  if (p.accountLimits) return p.accountLimits;
  return p.models?.[model] || null;
}

export const scopeKey = (providerId, model) =>
  PROVIDERS[providerId].quotaScope === 'model' ? `${providerId}|${model}` : `${providerId}|*`;

// --- daily windows ---------------------------------------------------------------------------
function zoneParts(ms, zone) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });
  return Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
}

export function dayKey(providerId, ms) {
  const p = PROVIDERS[providerId];
  const z = zoneParts(ms, p.dayZone);
  return p.quotaWindow === 'month' ? `${z.year}-${z.month}` : `${z.year}-${z.month}-${z.day}`;
}

export function nextReset(providerId, ms) {
  const z = zoneParts(ms, PROVIDERS[providerId].dayZone);
  if (PROVIDERS[providerId].quotaWindow === 'month') return Date.UTC(+z.year, +z.month, 1) + 5000;
  const elapsed = (+z.hour * 3600 + +z.minute * 60 + +z.second) * 1000;
  // Correct to within DST shifts; a few seconds of slack avoids retrying on the boundary itself.
  return ms - (ms % 1000) + (24 * 3600 * 1000 - elapsed) + 5000;
}
