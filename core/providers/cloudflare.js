import { commonError, openAiChat, parseOpenAiChat } from './base.js';
import { CLOUDFLARE_MODELS, CLOUDFLARE_IMAGE_MODELS } from '../policy.js';

// The account id is not known here. The site's function adds it from its environment, so the browser never sees it.
const BASE = 'https://api.cloudflare.com/ai';

// Only shared through the owner's code (site/api/ai.mjs). Nobody can paste a Cloudflare key on a device,
// because a key alone cannot say which account to bill, and the free allocation is set per account.
export default {
  id: 'cloudflare',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  looksLikeKey: () => false,
  listModels: () => ({ method: 'GET', url: `${BASE}/models/search?task=Text%20Generation&per_page=100`, headers: {} }),
  parseModels: (json) => (json?.result || [])
    .filter((m) => m?.task?.name === 'Text Generation' && CLOUDFLARE_MODELS.includes(m.name))
    .map((m) => ({ id: m.name, label: m.name, free: true, context: null, jsonMode: true })),
  buildChat: ({ model, system, user, maxTokens, json }) => openAiChat({
    url: `${BASE}/v1/chat/completions`, model, system, user,
    extra: { max_tokens: maxTokens, temperature: 0.6, ...(json ? { response_format: { type: 'json_object' } } : {}) },
  }),
  parseChat: parseOpenAiChat,
  
  // Image generation support
  buildImage: ({ model, prompt, width, height }) => ({
    method: 'POST',
    url: `${BASE}/run/${model}`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      prompt,
      ...(width && { width }),
      ...(height && { height }),
      num_steps: 20,
      guidance: 7.5,
    }),
  }),
  parseImage: (buffer) => ({
    image: buffer,
    contentType: 'image/png',
  }),

  // Audio transcription (speech-to-text). Nova-3 on Workers AI defaults to
  // en-US unless told otherwise, and its hosted languages exclude Arabic, so
  // Arabic takes go to Whisper (JSON body, language hint, VAD pre-filter);
  // every other language goes to Nova-3 with an explicit language or `multi`.
  buildTranscription: ({ model, audio, language }) => {
    if (String(model).includes('whisper')) {
      const bytes = audio instanceof Uint8Array ? audio : new Uint8Array(audio);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return {
        method: 'POST',
        url: `${BASE}/run/${model}`,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ audio: btoa(bin), ...(language ? { language } : {}), vad_filter: true }),
      };
    }
    const q = language ? `?language=${encodeURIComponent(language)}` : '';
    return {
      method: 'POST',
      url: `${BASE}/run/${model}${q}`,
      headers: { 'content-type': 'audio/wav' },
      body: audio,
    };
  },
  parseTranscription: (json) => ({
    // Envelope shapes differ per model: Nova-3 replies { result: { transcription } },
    // Whisper replies { result: { text } }; flat fields accepted too.
    text: json?.result?.transcription || json?.result?.text || json?.transcription || json?.text || '',
  }),

  // Text-to-speech - Deepgram Aura 2. The speaker picks whose voice reads the text.
  buildSpeech: ({ model, text, speaker }) => ({
    method: 'POST',
    url: `${BASE}/run/${model}`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, ...(speaker ? { speaker } : {}) }),
  }),
  parseSpeech: (buffer) => ({
    audio: buffer,
    contentType: 'audio/mpeg',
  }),

  // Vision (image analysis) - Moondream or Gemma 4
  buildVision: ({ model, image, prompt }) => ({
    method: 'POST',
    url: `${BASE}/v1/chat/completions`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: prompt || 'Describe this image in detail.' },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${image}` } }
        ]
      }]
    }),
  }),
  parseVision: (json) => ({
    description: json?.choices?.[0]?.message?.content || '',
  }),

  // Embeddings - EmbeddingGemma 2 or BGE M3
  buildEmbedding: ({ model, text }) => ({
    method: 'POST',
    url: `${BASE}/run/${model}`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  }),
  parseEmbedding: (json) => ({
    embedding: json?.result?.data?.[0]?.embedding || json?.embedding || [],
    dimensions: json?.result?.data?.[0]?.embedding?.length || 0,
  }),

  // Translation - M2M100
  buildTranslation: ({ model, text, targetLang, sourceLang }) => ({
    method: 'POST',
    url: `${BASE}/run/${model}`,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text,
      target_lang: targetLang,
      source_lang: sourceLang || 'auto',
    }),
  }),
  parseTranslation: (json) => ({
    translation: json?.translated_text || json?.result?.translated_text || '',
  }),

  readLimits: () => null,
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    // Over the free 10,000 neurons a day, Cloudflare refuses the call. It never bills on the free plan.
    if (/neuron|allocation|daily/i.test(e.message)) e.code = 'QUOTA_DAY';
    return e;
  },
};
