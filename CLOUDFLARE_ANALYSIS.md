# 📊 تحليل Cloudflare Workers AI

## 🎯 النماذج المتاحة (ديسمبر 2026)

### 1️⃣ Text Generation (LLMs) - المحادثة والبرمجة

#### نماذج Frontier (قوية جداً):
- `@cf/deepseek-ai/deepseek-v4.1-flash-1017` - 552B MoE, 128K context
- `@cf/zai-org/glm-5.3` - Frontier model, 256K context

#### نماذج متوسطة:
- `@cf/google/gemma-4-26b-a4b-it` - 26B MoE, 256K context, **vision**, thinking mode
- `@cf/qwen/qwen3.8-27b` - 128K context
- `@cf/zai-org/glm-4.7-flash` - 131K context, reasoning + tools
- `@cf/mistralai/mistral-small-3.1-24b-instruct` - 128K context
- `@cf/meta/llama-3.3-70b-instruct-fp8-fast` - 24K context
- `@cf/openai/gpt-oss-120b` - 128K context
- `@cf/openai/gpt-oss-20b` - 128K context

#### نماذج متخصصة:
- `@cf/qwen/qwen2.5-coder-32b-instruct` - **Programming specialist**, 128K context
- `@cf/ibm-granite/granite-4.0-h-micro` - Small but fast, 131K context
- `@cf/aisingapore/gemma-sea-lion-v4-27b-it` - Southeast Asian languages

### 2️⃣ Image Generation - توليد الصور

- `@cf/black-forest-labs/flux-2-klein-9b` - **Latest FLUX**, high quality
- `@cf/black-forest-labs/flux-2-klein-4b` - Smaller, faster
- `@cf/leonardo/lucid-origin` - **Graphic design** specialist
- `@cf/leonardo/phoenix-1.0` - **Text adherence** in images

### 3️⃣ Vision - تحليل الصور

- `@cf/moondream/moondream3.1-9B-A2B` - **Vision model** (replace LLaVA)
- `@cf/google/gemma-4-26b-a4b-it` - Has **vision capability**
- `@cf/cloudflare/clef-omni` - **Multimodal** (audio + video + images + text)

### 4️⃣ Audio - الصوت

#### Speech-to-Text (تحويل الصوت لنص):
- `@cf/deepgram/nova-3` - **Multilingual**, fast transcription

#### Text-to-Speech (تحويل النص لصوت):
- `@cf/deepgram/aura-2-en` - **English TTS**
- `@cf/deepgram/aura-2-es` - **Spanish TTS**

### 5️⃣ Embeddings - التمثيلات الرقمية

- `@cf/google/embeddinggemma-2` - **Multimodal** (text + images + video + audio)
- `@cf/qwen/qwen3-embedding-0.6b` - Text embeddings
- `@cf/baai/bge-m3` - **Multilingual** embeddings
- `@cf/baai/bge-large-en-v1.5` - English embeddings
- `@cf/baai/bge-base-en-v1.5` - English embeddings

### 6️⃣ Translation - الترجمة

- `@cf/meta/m2m100-1.2b` - **100 languages** translation

### 7️⃣ Summarization - التلخيص

- `@cf/facebook/bart-large-cnn` - **Summarization specialist**

### 8️⃣ Reranking - إعادة الترتيب

- `@cf/baai/bge-reranker-base` - **Search reranking**

---

## 💰 الحصة المجانية

- **10,000 Neurons يومياً**
- لا فواتير تلقائية
- عند تجاوز الحد → خطأ `QUOTA_DAY`

### النماذج المجانية تماماً (لا تستهلك Neurons):
- `@cf/deepgram/aura-2-en` ✅ Free
- `@cf/deepgram/aura-2-es` ✅ Free
- `@cf/deepgram/nova-3` ✅ Free
- `@cf/pipecat-ai/smart-turn-v2` ✅ Free

### النماذج المدفوعة (تستهلك Neurons):
- جميع نماذج LLM
- نماذج الصور (FLUX, Leonardo)
- نماذج Embeddings
- نماذج الترجمة

---

## 🚫 النماذج المتقاعدة (20 نوفمبر 2026)

**لا تستخدم هذه النماذج:**
- `@cf/stabilityai/stable-diffusion-xl-base-1.0` → استخدم `flux-2-klein-9b`
- `@cf/runwayml/stable-diffusion-v1-5-inpainting` → استخدم `flux-2-klein-9b`
- `@cf/bytedance/stable-diffusion-xl-lightning` → استخدم `flux-2-klein-9b`
- `@cf/lykon/dreamshaper-8-lcm` → استخدم `flux-2-klein-9b`
- `@cf/openai/whisper-tiny-en` → استخدم `deepgram/nova-3`
- `@cf/myshell-ai/melotts` → استخدم `deepgram/aura-2-en`
- `@cf/llava-hf/llava-1.5-7b-hf` → استخدم `moondream3.1-9B-A2B`
- `@cf/google/embeddinggemma-300m` → استخدم `embeddinggemma-2`

---

## 📋 النماذج المقترحة للتطبيق

### للمحادثة (Chat & Work):
1. `@cf/google/gemma-4-26b-a4b-it` - **Best choice**: vision + thinking + tools
2. `@cf/qwen/qwen3.8-27b` - Fast and reliable
3. `@cf/zai-org/glm-4.7-flash` - Reasoning + tools
4. `@cf/qwen/qwen2.5-coder-32b-instruct` - **Programming specialist**

### لتوليد الصور:
1. `@cf/black-forest-labs/flux-2-klein-9b` - **Best quality**
2. `@cf/black-forest-labs/flux-2-klein-4b` - Faster
3. `@cf/leonardo/phoenix-1.0` - Best for text in images

### لتحليل الصور (Vision):
1. `@cf/moondream/moondream3.1-9B-A2B` - Dedicated vision model
2. `@cf/google/gemma-4-26b-a4b-it` - Multimodal

### للصوت:
1. `@cf/deepgram/nova-3` - Speech-to-text (**Free!**)
2. `@cf/deepgram/aura-2-en` - Text-to-speech (**Free!**)

### للـ Embeddings:
1. `@cf/google/embeddinggemma-2` - Multimodal embeddings
2. `@cf/baai/bge-m3` - Multilingual

### للترجمة:
1. `@cf/meta/m2m100-1.2b` - 100 languages

---

## 🔧 ما يحتاج للتنفيذ

### 1. توسيع API Relay (`api/ai.mjs`)
- [ ] إضافة endpoint للصور: `/ai/v1/images/generations`
- [ ] إضافة endpoint للصوت: `/ai/v1/audio/speech`, `/ai/v1/audio/transcriptions`
- [ ] إضافة endpoint للـ embeddings: `/ai/v1/embeddings`
- [ ] إضافة endpoint للرؤية: `/ai/v1/chat/completions` (مع images)

### 2. تحديث Cloudflare Provider (`core/providers/cloudflare.js`)
- [ ] إضافة دعم `generateImage()`
- [ ] إضافة دعم `transcribeAudio()`
- [ ] إضافة دعم `textToSpeech()`
- [ ] إضافة دعم `createEmbedding()`
- [ ] إضافة دعم `visionAnalysis()`

### 3. تحديث قائمة النماذج (`core/policy.js`)
- [ ] إضافة نماذج الصور
- [ ] إضافة نماذج الصوت
- [ ] إضافة نماذج الرؤية
- [ ] إضافة نماذج embeddings
- [ ] إضافة نماذج الترجمة

### 4. واجهة المستخدم
- [ ] زر "إنشاء صورة" في Chat
- [ ] نافذة إعدادات الصورة
- [ ] زر "تفريغ صوت" لرفع الملفات
- [ ] عرض الصور المُنشأة

### 5. دمج مع Work Mode
- [ ] اختيار النموذج تلقائياً حسب المهمة
- [ ] إذا احتاج صورة → FLUX
- [ ] إذا احتاج فهم صورة → Vision
- [ ] إذا احتاج تفريغ صوت → Whisper
- [ ] إذا احتاج برمجة → Qwen Coder

---

## ⚠️ تحذيرات مهمة

1. **الحصة المحدودة**: 10,000 Neurons يومياً قد تنفذ بسرعة
2. **بعض النماذج مدفوعة**: تحقق من التكلفة قبل الاستخدام
3. **النماذج المتقاعدة**: لا تستخدم النماذج القديمة
4. **الأمان**: المفتاح في Environment Variables فقط

---

## 📅 خطة التنفيذ المقترحة

### المرحلة 1: توسيع API Relay (يوم واحد)
- إضافة endpoints للصور والصوت وembeddings

### المرحلة 2: تحديث Provider (يوم واحد)
- إضافة جميع القدرات الجديدة

### المرحلة 3: تحديث قائمة النماذج (نصف يوم)
- إضافة النماذج الجديدة

### المرحلة 4: واجهة المستخدم (يوم واحد)
- أزرار وواجهات للصور والصوت

### المرحلة 5: دمج مع Work (نصف يوم)
- اختيار النموذج تلقائياً

### المرحلة 6: الاختبار (نصف يوم)
- اختبار كل قدرة

**المجموع: 4-5 أيام عمل**
