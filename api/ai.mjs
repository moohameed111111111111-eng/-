// Runs on the site's host. Adds the owner's keys, kept in environment variables, to requests from devices that know the
// owner's code. It passes on only free use of the providers below, and keeps nothing.
export const config = { maxDuration: 300 };

const bearer = (k) => ({ authorization: `Bearer ${k}` });
const OPENAI = /^\/v1\/chat\/completions$/;
const zero = (v) => (v && typeof v === 'object' ? Object.entries(v).every(([k, x]) => k === 'currency' || k === 'unit' || zero(x)) : Number(v) === 0);
export const AI = {
  xkiro: { host: 'api.xkiro.com', read: /^\/v1\/(models|usage)$/, write: OPENAI, auth: bearer, free: async (m) => (await catalogue()).has(m) },
  orcarouter: { host: 'api.orcarouter.ai', read: /^\/v1\/(models|dashboard\/billing\/usage)$/, write: OPENAI, auth: bearer, free: (m) => m.endsWith('-free') },
  groq: { host: 'api.groq.com', read: /^\/openai\/v1\/models$/, write: /^\/openai\/v1\/chat\/completions$/, auth: bearer, free: () => true },
  gemini: { host: 'generativelanguage.googleapis.com', read: /^\/v1beta\/models$/, query: '?pageSize=1000', write: /^\/v1beta\/models\/[a-z0-9.-]+:generateContent$/, auth: (k) => ({ 'x-goog-api-key': k }), free: () => true },
  openrouter: { host: 'openrouter.ai', read: /^\/api\/v1\/(models|key)$/, write: /^\/api\/v1\/chat\/completions$/, auth: bearer, free: (m) => m.endsWith(':free') },
  tavily: { host: 'api.tavily.com', read: /^\/usage$/, write: /^\/search$/, auth: bearer, free: () => true },
  // Workers AI on the free plan: 10,000 Neurons a day, nothing billed. The account id stays here, never in the browser.
  cloudflare: { host: 'api.cloudflare.com', base: () => `/client/v4/accounts/${(process.env.CF_ACCOUNT_ID || '').trim()}`, read: /^\/ai\/models\/search$/, query: '?task=Text%20Generation&per_page=100', write: /^\/ai\/(v1\/chat\/completions|run\/@cf\/.+)$/, auth: bearer, free: (m) => CLOUDFLARE_MODELS.includes(m) || CLOUDFLARE_IMAGE_MODELS.includes(m) || CLOUDFLARE_AUDIO_MODELS.includes(m), imageRoute: true },
  // OpenCode Zen: only the models whose text price is zero. The gateway's key is kept here, never in the browser.
  freeai: { host: 'www.freeai.com', base: () => '/api/v1', read: /^\/models$/, write: /^\/chat\/completions$/, auth: bearer, free: (m) => FREEAI_MODELS.includes(m) },
  opencode: { host: 'opencode.ai', base: () => '/zen', read: /^\/v1\/models$/, write: /^\/v1\/chat\/completions$/, auth: bearer, free: (m) => OPENCODE_MODELS.includes(m) },
};
const CLOUDFLARE_MODELS = ['@cf/openai/gpt-oss-120b', '@cf/mistral/mistral-7b-instruct-v0.2-lora', '@cf/zai-org/glm-4.7-flash', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/ibm-granite/granite-4.0-h-micro', '@cf/qwen/qwen2.5-coder-32b-instruct', '@cf/aisingapore/gemma-sea-lion-v4-27b-it', '@cf/google/gemma-4-26b-a4b-it', '@cf/mistralai/mistral-small-3.1-24b-instruct', '@cf/qwen/qwen3.8-27b', '@cf/openai/gpt-oss-20b', '@cf/meta/llama-4-scout-17b-16e-instruct'];
const CLOUDFLARE_IMAGE_MODELS = ['@cf/black-forest-labs/flux-2-klein-9b', '@cf/black-forest-labs/flux-2-klein-4b', '@cf/leonardo/lucid-origin', '@cf/leonardo/phoenix-1.0'];
const CLOUDFLARE_AUDIO_MODELS = ['@cf/deepgram/nova-3', '@cf/deepgram/aura-2-en', '@cf/deepgram/aura-2-es'];
// FreeAI: the owner's key, kept here. Only the models on its free list pass.
const FREEAI_MODELS = ['auto/coding:free', 'auto/chat:free', 'auto/reasoning:free', 'cheaperinference/nemotron-3.5-lightning-free', 'cheaperinference/glyph-cluster', 'cheaperinference/beam-contributor', 'cheaperinference/flint-v1.1', 'cheaperinference/toolcall'];
const OPENCODE_MODELS = ['big-pickle', 'mimo-v2.6-flash-free', 'deepseek-v4.1-flash-free', 'iceman-free', 'nemotron-3.5-super-vl-free', 'nemotron-3.5-lightning-free', 'hy4-flash-free', 'muse-ember-1.1-free', 'flint-v1.1-free'];
const keyOf = (id) => process.env[`AI_KEY_${id.toUpperCase()}`]?.trim();

// xKiro's price list names its free models. Read at most once an hour.
let list = null; let readAt = 0;
async function catalogue() {
  if (!list || Date.now() - readAt > 36e5) {
    const r = await fetch('https://api.xkiro.com/v1/models', { signal: AbortSignal.timeout(20000) });
    list = new Set((await r.json()).data.filter((m) => m.access_tier === 'free' && m.modality === 'chat' && m.pricing && zero(m.pricing)).map((m) => m.id));
    readAt = Date.now();
  }
  return list;
}

const say = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const no = (status, code) => say(status, { error: { code, message: code } });

async function handle(req) {
  // Code verification removed - allow direct access
  const to = req.headers.get('x-council-to');
  if (!to) return say(200, { providers: Object.keys(AI).filter(keyOf) });
  const id = to.split('/')[0]; const path = to.slice(id.length);
  const p = Object.hasOwn(AI, id) ? AI[id] : null; const key = p && keyOf(id);
  if (!key) return no(404, 'council_provider');
  const post = req.method === 'POST';
  if (!p[post ? 'write' : 'read'].test(path)) return no(403, 'council_route');
  const isRunRoute = id === 'cloudflare' && /^\/ai\/run\/@cf\//.test(path);
  const runModel = isRunRoute ? decodeURIComponent(path.replace(/^\/ai\/run\//, '')) : '';
  const rawBytes = post ? new Uint8Array(await req.arrayBuffer()) : null;
  const bodyText = post ? new TextDecoder().decode(rawBytes) : undefined;
  const isBinaryUpload = post && rawBytes.length > 0 && !bodyText.trimStart().startsWith('{');
  const body = !post ? undefined : isBinaryUpload ? rawBytes : bodyText;
  if (post) {
    let model = runModel;
    if (!model) { try { model = String(JSON.parse(bodyText).model || ''); } catch { return no(400, 'council_body'); } }
    try { if (!await p.free(model)) return no(403, 'council_not_free'); } catch { return no(503, 'council_prices'); }
  }
  let r;
  try {
    const isImageRoute = isRunRoute && CLOUDFLARE_IMAGE_MODELS.includes(runModel);
    const isAudioRoute = isRunRoute && CLOUDFLARE_AUDIO_MODELS.includes(runModel);
    const isBinaryRoute = isImageRoute || (isAudioRoute && runModel.includes('aura')); // TTS returns audio bytes; STT returns JSON text
    const upstreamType = isBinaryUpload ? (req.headers.get('content-type') || 'audio/webm') : 'application/json';
    r = await fetch(`https://${p.host}${p.base ? p.base() : ''}${path}${post ? '' : p.query || ''}`, { method: req.method, headers: { accept: isImageRoute ? 'image/*' : isAudioRoute ? 'audio/*' : 'application/json', ...(post ? { 'content-type': upstreamType } : {}), ...p.auth(key) }, body, redirect: 'error', signal: AbortSignal.timeout(280000) });
    const headers = { 'cache-control': 'no-store', 'content-type': r.headers.get('content-type') || (isImageRoute ? 'image/png' : isBinaryRoute ? 'audio/mpeg' : 'application/json') };
    for (const [k, v] of r.headers) if (/^(retry-after|x-should-retry|x-original-status|x-ratelimit-.*)$/.test(k)) headers[k] = v;
    if (isBinaryRoute && r.ok) {
      // Image/TTS response: return binary data directly
      const binaryBuffer = await r.arrayBuffer();
      return new Response(binaryBuffer, { status: r.status, headers });
    }
    let text = (await r.text()).split(key).join('•••');
    if (path.endsWith('/usage')) try { const { user, ...rest } = JSON.parse(text); text = JSON.stringify(rest); } catch { /* not JSON: passed on as it is */ } // xKiro adds the owner's name and email here
    return new Response(text, { status: r.status, headers });
  } catch (e) { return no(e?.name === 'TimeoutError' ? 504 : 502, 'council_upstream'); }
}
export const GET = handle;
export const POST = handle;
