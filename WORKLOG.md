# سجل تنفيذ مستمر — التحقق من الصوت والنماذج بعد v28

> وضع التنفيذ المستمر (PLAN → EXECUTE → TEST → FIX → VERIFY → CONTINUE).
> نقطة الاستئناف: هذا الملف يُحدَّث بعد كل مرحلة.

## الحالة عند بدء هذه الجلسة
- الإنتاج على ?v=28 عبر PR #20 (دمج `287dbd8`، نشر `dpl_UmC6DtpxdtcyzP89rCB8BeLz6a1h`).
- المتبقي غير المؤكد من الهاتف: (1) هل عادت النماذج/المحادثات المحلية للعمل،
  (2) هل يصل صوت Edge العربي/الدارجة فعلياً، (3) أيّ نموذج كان صامتاً ولماذا.
- قيود البيئة: لا هاتف حقيقي هنا، وشبكة هذه البيئة لا تصل إلى Microsoft/Google
  (SSL محجوب) — التوليف الحيّ لـ Edge يُتحقق منه على جهاز المستخدم فقط،
  وكل ما عداه يُختبر فعلياً هنا.

## المراحل
- [x] P1 PLAN: خطة التدقيق الشامل أدناه.
- [x] P2 EXECUTE/TEST:
  - أُعيد بناء حزم الاختبار في /tmp (test-suites + test-core).
  - فحص بنية كل ملفات المشروع: 60 ملفاً، صفر أخطاء.
  - مسارات الخادم (bootstrap/estimate/ais/chats): 16/16، منها انحدار
    checkedAt المفقود (كان 500 INTERNAL، صار 200) وEdge بلا شبكة (502 نظيف سريع).
  - منطق المكالمة + رموز Edge الذهبية + إطارات WS: 46/46.
  - تدقيق الأعضاء الافتراضيين: كل نموذج افتراضي موجود ومجاني؛ Sophia/OpenRouter
    يعتمد عمداً تحقق الأسعار الحي (لا تجاوز باسمي — رُفض الحل المختصر بالتصميم).
- [x] P3 FIX (ما أثبته التدقيق فقط):
  1. الردود الفاشلة في المكالمة كانت تختفي بصمت (لا نص، لا سبب، لا صوت).
     نُقل اختيار المداخل إلى call-logic (speechEntries) وصارت الفاشلة تُكتب
     في نص المكالمة مع سببها (rm.failed) وتُعطَّل بطاقتها، بلا نطق.
  2. نموذج «غير متاح» في إعداد المكالمة كان قابلاً للاختيار ويمرّ بعدّادات
     البدء فيصمت. عُطّل مربع اختياره مع بقاء حالته ظاهرة.
- [x] P4 VERIFY: إعادة تشغيل الكل بعد الإصلاح: 46/46 + 16/16 + بنية 60/60.
- [x] P5 CONTINUE: دمج ونشر ?v=29، والتالي معلّق على اختبار الهاتف.

## جولة تأخر الصوت (بعد ?v=29) — شكوى المستخدم: «يتأخر كثيراً الصوت في المعالجة»
- [x] PLAN: خريطة زمن من كلام المستخدم حتى الصوت: تعرّف صوت → توليد النماذج
  (متوازٍ أصلاً عبر Promise.allSettled — ليست المشكلة) → استطلاع كل 1500ms →
  توليف كل جملة شبكياً ثم نطقها ثم توليف التالية (فراغات بين الجمل) →
  أول طلب Edge يدفع إقلاعاً بارداً للخادم، ومهلة Edge الافتراضية 20 ثانية.
- [x] FIX:
  1. خط أنابيب صوتي: فصل fetchServerClip عن playServerClip؛ توليف الجملة
     التالية يبدأ قبل نطق الحالية فيختبئ زمن الشبكة تحت النطق.
  2. إحماء خادم Edge عند بدء المكالمة (get /bootstrap بلا انتظار).
  3. سقف توليف Edge على الخادم 9 ثوانٍ بدل 20 (جمل ≤140 حرفاً).
  4. استطلاع الرد كل 1000ms بدل 1500 (وبسقف 600 محاولة لنفس المدة الكلية).
  5. صوت جهاز بالإنجليزية عند فشل Aura (كان fr-FR خطأً لو حصل) بلغة en-US.
- [x] VERIFY: حزمة موحدة 22/22 (منطق + رموز Edge + مسارات خادم + فشل Edge
  النظيف السريع)، بنية 60/60. نُشر ?v=30.
- المتبقي على الهاتف: قياس الأرقام التي يعرضها شريط المكالمة نفسه
  (الاستماع/الرد/الصوت بالثواني) — يحدد إن كان التأخر المتبقي من
  النماذج (زمن توليد) لا من الصوت.

## جولة إضافة Dropbox لقائمة الربط (بعد ?v=30) — طلب المستخدم
- [x] PLAN/EXECUTE: مزود تخزين جديد kind=storage (خارج CHAT_IDS فلا يدخل
  النماذج/المقاعد)، موصّل core/providers/dropbox.js بتوكن المستخدم نفسه
  (يُحفظ مشفّراً في خزنة الجهاز كغيره)، سياسة بمسارات files فقط على
  api.dropboxapi.com (+ content للمضيف الاحتياطي)، بوابة listFiles/
  fileLink/uploadFile، مسارات GET files + files/link + POST files/upload
  (تعقيم اسم، سقف ~25MB)، اختبار اتصال حقيقي (حساب + سرد جذر)، بطاقة في
  صفحة الربط مع متصفح ملفات (مجلدات/فتح برابط مؤقت/رفع) ونصوص عربي/إنجليزي.
  استُثني Storage من تمرير owner-keys حتى لا تمر ملفات المستخدم بخادم الموقع.
- [x] TEST: محاكاة Dropbox عند منفذ http — 26/26 (قائمة المزودين، رفض بلا
  مفتاح، رفض صيغة خاطئة، عدم مصادرة مفاتيح Groq، حفظ التوكن، خطوات
  الاختبار الثلاث، السرد، مجلد مفقود NOT_FOUND، الرابط المؤقت، الرفع
  للجذر ولمجلد، تعقيم الاسم). بنية 61/61. نُشر ?v=31.
- التالي وقتها كان إرفاق ملف Dropbox من صندوق المحادثة — أُلغي لاحقاً
  بطلب المستخدم إزالة Dropbox والمتصفح اليدوي كلياً (انظر الجولة التالية).

## جولة إزالة Dropbox + المتصفح اليدوي (بعد ?v=31) — طلب المستخدم: «ازله وازل المتصفح اليدوي»
- [x] EXECUTE: حذف كامل للخاصية: تعريف المزود من policy (وأعيدت CHAT_IDS/
  hosts/files كما كانت قبل Dropbox)، حذف core/providers/dropbox.js وتسجيله،
  حذف listFiles/fileLink/uploadFile وتجاوز blocker الخاص بها في gateway،
  حذف فرع اختبار storage ومسارات GET files + files/link + POST files/upload
  في app، حذف storageBrowser (تصفح المجلدات/فتح/رفع) وبطاقة Dropbox وخطوة
  tp.files من صفحة الربط، حذف نصوص ap.dropbox*/tp.files (ar/en)، استثناء
  storage من owner-keys، ودعم hosts[] من browser-host وapi. صافي الحذف على
  الكود: ‎-254 سطراً مقابل ‎+11 (رفع الإصدار ?v=31 ← ?v=32).
- ملاحظة بيانات: أي توكن Dropbox كان محفوظاً محلياً يبقى صفاً يتيماً مشفراً
  في قاعدة الجهاز لا يُعرض ولا يُستخدم أبداً (قائمة المزودين تأتي من policy).
- [x] TEST/VERIFY: حزمة إزالة حية 25/25 (السياسة والسجل بلا dropbox، الملف
  محذوف، فحص مصادر الواجهة/الترجمة/المسارات نظيف، GET /providers بلا
  dropbox ومع Groq/Tavily، المسارات القديمة files/link/upload/key/test
  كلها 404، bootstrap/ais ما زالا 200، حفظ مفتاح Groq ما زال يعمل، صفر
  اتصال بشبكة Dropbox)، بنية 60/60 بلا أخطاء، استيرادات node: فقط في
  edge-tts الخادمي كما قبل. نُشر ?v=32.

## جولة تكامل Dropbox الرسمي OAuth (بعد ?v=32) — طلب المستخدم الكامل
- [x] P1 AUDIT (فحص قبل أي تعديل):
  - لا حسابات مستخدمين ولا تسجيل دخول لكل مستخدم: التطبيق محليّ أولاً
    (browser-host بقاعدة IndexedDB على الجهاز وخزنة مفاتيح مشفرة محلية)،
    والخادم (api/[[...path]].mjs) بقاعدة ذاكرة مؤقتة. «رمز المجلس» الوحيد
    للمفاتيح المشتركة من المالك وليس هوية مستخدم — ولا يُستخدم لـ Dropbox
    أبداً (شرط المستخدم: كل مستخدم يربط حسابه الخاص).
  - صفحة الربط (#/api): بطاقات مزودين من core/policy بمفاتيح ملصقة تُحفظ
    مشفرة في خزنة الجهاز. لا OAuth في المشروع إطلاقاً.
  - أسرار الخادم الحالية في env فقط (AI_KEY_* وCOUNCIL_CODE_SHA256) ولا
    قاعدة بيانات خادم دائمة مهيأة في مشروع Vercel.
  - Chat وWork نفس المؤلّف في js/views/chat.js؛ الإرفاق عبر readAnyFile(File)
    يعيد {content,type,text} — أي ملف يُنزَّل من Dropbox يُلفّ في File
    اصطناعي ويمر بنفس المسار. مخرجات Work في workFileCard تبني bytes
    حقيقية جاهزة للحفظ.
  - التصميم: OAuth Authorization Code على الخادم (api) مع state موقّع
    ضد CSRF، تبادل code ورموز على الخادم فقط، Refresh Token لا يغادر
    الخادم كنص: يُشفَّر AES-GCM بمفتاح خادم (env) ويُحمل فقط كنص مشفر
    في Cookie ‏HttpOnly لكل متصفح — عزل كل مستخدم على حدة دون مشاركة
    حساب المالك، ويصمد عبر تبدّل نسخ الخادم. التطبيق من نوع App folder
    بأقل صلاحيات، وبدون حذف إطلاقاً.
- Redirect URI الإنتاج (مشتق من نطاق النشر الفعلي ai-council-majlis.vercel.app):
  https://ai-council-majlis.vercel.app/api/dropbox/oauth/callback
  وللتطوير المحلي: http://localhost:<port>/api/dropbox/oauth/callback
  متغيرات الخادم: DROPBOX_APP_KEY وDROPBOX_APP_SECRET وDROPBOX_TOKEN_KEY
  (اختياري: DROPBOX_REDIRECT_URI للتجاوز الصريح).
- [x] P2 EXECUTE (الخادم): core/dropbox-oauth.mjs خدمة خادمية فقط (لا تدخل
  رسم المتصفح إطلاقاً — المستورد الوحيد api/[[...path]].mjs): start بتحويل
  رسمي مع state موقّع HMAC ومنتهٍ، callback يتحقق ثم يستبدل code (Basic
  auth بالسر) ويجلب الحساب ويزرع Cookie ‏HttpOnly بنص مشفر AES-GCM،
  تجديد تلقائي عند قرب انتهاء Access Token وإعادة محاولة واحدة عند
  token_expired، مسارات status/files(search/info)/upload(add بلا
  استبدال)/download/folder/move(إعادة تسمية+نقل)/share/disconnect(revoke)
  مع pagination للسرد ورسم أخطاء Dropbox (not_found/conflict/permission/
  rate-limit) وحماية x-council ضد CSRF. لا حذف إطلاقاً.
- [x] P3 EXECUTE (الواجهة): بطاقة Dropbox في صفحة الربط بنفس أسلوب البطاقات
  (شعار وحالة واسم الحساب وزرّا ربط/فصل) + متصفح كامل (سرد/تنقل/بحث/
  معلومات حجم وتاريخ/تنزيل/رفع/إنشاء مجلد/إعادة تسمية/نقل/رابط مشاركة)
  مع confirmBox يعرض المسارات الكاملة قبل أي كتابة أو نقل؛ منتقي في
  قائمة إرفاق المؤلّف (Chat وWork معاً) ينزّل الملف عبر الخادم ويمرره
  لـ readAnyFile بنفس مسار الملف المحلي؛ زر «حفظ في Dropbox» على بطاقات
  مخرجات Work بعد إظهار وجهة الحفظ وتأكيدها. رفع الإصدار ?v32 ← ?v33.
- [x] P4 TEST/VERIFY: حزمة OAuth حية عند منفذ نقل مزيف كامل 48/48 (بدء
  وتحويل authorize مع redirect_uri المستنتج، رفض state معدّل، callback
  وCookie مشفر بلا أي نص رموز، حسابان بعزل تام، سرد مع pagination،
  بحث/معلومات/تنزيل، رفع ورفض استبدال صامت، مجلد، إعادة تسمية ونقل،
  رابط مشاركة ورفض صلاحية، تجديد بعد انتهاء، فصل وإلغاء تفويض يجعل
  Cookie القديم فاشلاً، عدم تسرّب أسرار في أي استجابة، حالة غير مهيأة
  صادقة) + دخان محوّل فعلي 6/6 (status/start عبر معالج Vercel،
  bootstrap/ais، حفظ مفتاح Groq) + بنية 62/62. خطأ HMAC واحد وُجد
  بالاختبار (hash إلزامي) وأُصلح.
- [ ] P5 إعداد المالك (خارجي، لا يمكن إنجازه هنا): إنشاء تطبيق Dropbox
  ‏(App folder) وتسجيل Redirect URI أعلاه وصلاحياته، وضبط
  DROPBOX_APP_KEY/DROPBOX_APP_SECRET/DROPBOX_TOKEN_KEY في إعدادات
  Vercel ثم إعادة النشر. الربط الحي واختباراته بحساب حقيقي بعدها فقط —
  لا أسرار عندنا ولا شبكة Dropbox في هذه البيئة.

## التالي بعد هذه الجلسة
- نتيجة اختبار الهاتف (فتح بلا خطأ؟ صوت عربي مسموع؟ اسم النموذج الصامت؟)
  تفتح مرحلة إصلاح موجّهة جديدة على فرع جديد.

## Dropbox في Work (?v=37)
- نجح ربط Dropbox (OAuth) بعد إصلاح توجيه دوال Vercel، وظهرت الملفات في البطاقة.
- تحكم كامل لـWork: الرئيس يستطيع تخطيط إجراءات Dropbox في الخطة (قائمة/بحث/قراءة/إنشاء مجلد/نقل/رابط مشاركة/رفع ملفات جزء أو النتيجة) بمسارات دقيقة تظهر له في الخطة قبل الاعتماد بالبدء.
- التنفيذ في المحرك عند بدء العمل (core/dropbox-actions.mjs): القراءات تغذي سياق الأعضاء، والرفع بعد المراجعة والنتيجة؛ النتائج تُحفظ على خطة الاجتماع (dropboxResults) وتظهر حياً في عرض التشغيل، ولا تتكرر عند الاستئناف.
- السلامة: لا حذف إطلاقاً، الرفع بـmode:add لا يكتب فوق موجود، والأنواع الثنائية المبنية بالمتصفح (docx/pptx...) تُرفض بملاحظة واضحة لاستعمال زر «حفظ في Dropbox».
- المضيف المتصفحي يمرر /api/dropbox/* بنفس الأصل مع الكوكي المشفر (browser-host.js).
- اختبارات: منفذ وهمي لخادم Dropbox + محلل الخطة + سياق التوجيه: 20/20.

## إعادة تصميم Integrations (?v=38) — بانتظار موافقة النشر
- قسم جديد أعلى صفحة مفاتيح API بثلاثة أقسام: التطبيقات المرتبطة، التطبيقات المتاحة، إدارة الاتصالات؛ مع بحث وتصنيفات (الكل/التخزين والملفات/الفيديو) وبطاقات موحدة (شعار، اسم، وصف، شارة حالة، حساب مرتبط، إدارة وفصل) ولوحة تفاصيل عند الضغط. هوية بنفسجية محصورة في القسم (.int) دون لمس Chat/Work أو إعدادات API، ومتجاوبة مع الهاتف.
- Dropbox: الربط الحقيقي القائم كما هو (OAuth + كوكي مشفر + متصفح ملفات كامل داخل التفاصيل)؛ لم يُحذف أي تكامل.
- Google Drive/YouTube: خدمة OAuth حقيقية جديدة (core/google-oauth.mjs) بنفس نموذج الأمان: كوكي مشفر منفصل لكل تطبيق، صلاحيات دنيا، تحديث رمز تلقائي، فصل مع إلغاء لدى Google. تُعرض «يحتاج إعداد OAuth» بصدق حتى تُضبط GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET وتُسجَّل Redirect URI ‏/api/google/oauth/callback. الكتالوج (js/integrations-catalog.js) قابل لإضافة تطبيقات دون إعادة بناء الصفحة.
- مسارات Vercel بنفس نموذج Dropbox الموثوق (status/start/callback صريحة + rewrite إلى api/gog): مجموع الدوال 10 من 12.
- اختبارات: كتالوج وبحث وتصنيفات + Google وهمي كامل (بدء/رد/حالة/ملفات/قناة/تحديث/فصل) 34/34؛ صياغة كل ملفات المشروع صفر أخطاء؛ تحقق حي محلي عبر الخادم الحقيقي (status/start/قطع الاتصال). لقطات المتصفح تعذّرت في بيئة العمل (تنزيل متصفح محجوب + مكتبات نظام مفقودة) فأُنتجت لقطة ثابتة من DOM المكوّن الحقيقي: snapshots/integrations-preview.html.
- الحالة: فرع مراجعة فقط، لم يُدمج ولم يُنشر للإنتاج بانتظار موافقة المالك.

## إعادة تصميم شاملة بنفسجية (?v=39) — بانتظار موافقة النشر
- بطلب المالك: تحويل شكل التطبيق كله إلى هوية بنفسجية Premium موحدة (بنفسجي/نيلي) على أسطح فحمية محايدة، بنظام تصميم شامل + تحسين هيكل الغلاف. لم تتغير أي وظيفة أو أسماء النماذج/أيقونات الأعضاء أو البيانات.
- الرموز: --primary/--link بنفسجية، أسطح وخطوط وظلال متطبقة الحدتين (داكن/فاتح)، توهج خلفي خفيف، حلقات تركيز موحدة، أشرطة تمرير رفيعة مخصصة، وتحديد نص بنفسجي.
- المكونات: أزرار متدرجة بنفسجية بظلال، مدخلات بحلقة تركيز، بطاقات/لوحات بزوايا 16 وظلال ناعمة، تنبيهات ملوّنة بخلفية خفيفة، قوائم ونوافذ بخلفية ضبابية، مفتاح Chat/Work كمبدّل مقطعي، فقاعة رسالة المستخدم بتدرج، شريط علوي ضبابي ثابت، حركات دخول خفيفة للصفحات.
- الغلاف: زر «محادثة جديدة» مميز، تسميات مجموعات للشريط الجانبي (مساحة العمل/الإعداد والاتصالات)، بطاقة حالة اتصال، شعار التطبيق داخل بلاطة متدرجة + إعادة توليد أيقونات PNG/‏SVG بنفس الهندسة بألوان بنفسجية، وتحديث ألوان المظهر (theme-color/manifest) وقالب صفحة خطأ المتصفح.
- الاختبارات: صياغة صفر أخطاء، توازن قواعد CSS، اختبارات التكاملات 34/34، تحقق حي عبر الخادم المحلي + لقطة محدثة من DOM الحقيقي (snapshots/integrations-preview.html). لم يُدمج في main ولم يُنشر (بانتظار موافقة المالك).

## تبويب التطبيقات المرتبطة في الشريط الجانبي (?v=40) — بانتظار موافقة النشر
- بطلب المالك: تبويب «التطبيقات المرتبطة» في الشريط الجانبي (قسم «الإعداد والاتصالات») يفتح صفحة مستقلة #/integrations بدل قسم مدفون أعلى صفحة مفاتيح API.
- الصفحة الجديدة (js/views/integrations.js) تعرض نفس القسم القائم دون أي تغيير في الوظائف: التطبيقات المرتبطة/المتاحة/إدارة الاتصالات، بحث وتصنيفات، وربط Dropbox وGoogle Drive وYouTube الحقيقي كما هو. صفحة API تبقى لمفاتيح النماذج فقط.
- المسار مضاف إلى مجموعة الإعداد (SETUP) فتظهر تبويباته الفرعية في صفحات الإعداد، والتبويب الجانبي يُضاء وحده عند فتحه (أيقونة شبكة تطبيقات جديدة «apps»).
- عودة OAuth: الافتراضي الآن #/integrations في خدمتي Dropbox وGoogle (بدء/خطأ/نجاح)، مع بقاء تنبيهات ?dbx/?gog في صفحة API للروابط القديمة الجارية، وبقاء احترام next الصريح. نصوص «اربط من صفحة المفاتيح» حُدّثت إلى التبويب الجديد.
- أيقونات حقيقية لكل تطبيق: استُبدلت الرسومات اليدوية التقريبية بشعارات رسمية دقيقة من Simple Icons (CC0) — Dropbox بالألماسات الخمس وبلونه ‎#0061FF، وYouTube بالشكل الرسمي و‎#FF0000، وGoogle Drive بهندسته الرسمية ملوّنًا بألوانه الثلاثة الحقيقية (أصفر/أخضر/أزرق). تحقق بصري بتصيير PNG فعلي قبل النشر.
- الاختبارات: تحليل صياغة كل الملفات 76/76؛ اختبار توجيه OAuth (بدء/خطأ للخدمتين + احترام next) 10/10؛ تصيير DOM حقيقي بـjsdom للصفحة الجديدة (عنوان/أقسام/بطاقات/شارات/روابط ربط) كلها ناجحة؛ خادم معاينة محلي حي. وافق المالك على النشر («انشر») فدُمج ونُشر.

## إصلاح غياب إعداد Dropbox عن Runtime النشر (?v41)
- بعد نشر v40 ظهرت بطاقة Dropbox بحالة «يحتاج إعداد OAuth» رغم وجود DROPBOX_APP_KEY/DROPBOX_APP_SECRET/DROPBOX_TOKEN_KEY في Vercel بهدف Production ودون أي تعديل عليها منذ أن كان الربط يعمل. الفرضية: عمليات النشر المُنشأة عبر API بمرجع SHA (لا الفرع) لا تصلها المتغيرات الحساسة (Sensitive) في وقت التشغيل رغم ظهور أسمائها في Build Env.
- أُضيف مسار فحص عام GET /api/health في المعالج الشامل يُرجع قيمًا منطقية فقط (dropbox/google مهيأ أم لا) بلا أي أسرار أو بيانات حساب — للتحقق الحي من وصول المتغيرات لوقت تشغيل النشر.
- النشر الجديد من مرجع الفرع `main` (النشر الطبيعي للإنتاج) بدل SHA، مع رفع الأصول إلى ?v=41.
- سبب انهيار الدالة الشاملة على الإنتاج (500 FUNCTION_INVOCATION_FAILED): استيراد `node:sqlite` في أعلى المعالج؛ عند غيابه في وقت تشغيل النشر تنهار الدالة كلها عند التحميل فتموت مسارات Dropbox/Google الأساسية معًا بينما تستمر دوال مستقلة مثل ai.mjs. أُصلح بتحميل node:sqlite ونواة التطبيق كسليًا داخل getApp فقط — مسارات الصحة/Dropbox/Google لا تحتاج قاعدة البيانات إطلاقًا. تحقق محلي: حظر node:sqlite محاكاةً يُبقي الصحة وDropbox عاملتين ويفشل مسار النواة فقط بمعالجة مُتحكَّم بها.
- عنوان عودة OAuth ثابت على دومين الإنتاج: تمرير DROPBOX_REDIRECT_URI/GOOGLE_REDIRECT_URI لخدمتي الربط في [[...path]] وضبطهما في متغيرات Vercel (قيم عامة). بدء الربط من أي رابط معاينة كان يجعل Dropbox يرفض redirect_uri غير المسجل فتعود الصفحة محمّلة بخطأ؛ الآن العودة دائمًا لعنوان الإنتاج المسجل.

## زر «جارٍ الربط…» بنفسجي أثناء OAuth (?v42)
- شكوى المالك: الضغط على «ربط التطبيق» يعيد تحميل الصفحة ثم يُربط بعد التحميل. سير OAuth الكامل (مغادرة الموقع إلى Dropbox والعودة بتحميل كامل للصفحة) يبدو كإعادة تحميل غامضة ولا يُظهر أي تقدم.
- الآن الزر نفسه يُظهر التقدم: من لحظة الضغط يتحول إلى زر بنفسجي نابض مع دوّار ونص «جارٍ الربط…» (‏.int-connect.is-linking + ‎.int-spinner‏) في المواضع الثلاثة — بطاقة التطبيق، صف الإدارة، ولوحة التفاصيل — وللخدمات الثلاث (Dropbox وDrive وYouTube).
- تُحفظ الضغطة في sessionStorage ‏(council:linking:<app> بصلاحية 10 دقائق) فعند العودة من المزود يبقى الزر بنفسجيًا أثناء فحص الحالة، ثم: إن تأكد الربط مُحيت الحالة وظهر «متصل/إدارة الاتصال»؛ وإن عاد دون ربط (إلغاء/فشل) مُحيت الحالة وعاد زر «ربط التطبيق» الطبيعي بدل زر عالق على «جارٍ الربط…». فصل التطبيق يمحي الحالة أيضًا.
- CSS: تدرج بنفسجي مع نبض سطوع ودوّار، بقاعدة تتغلب على تعتيم ‎.btn:disabled‎؛ حركة مخفضة مغطاة بقاعدة reduced-motion العامة القائمة.
- اختبار jsdom للسيناريوهات الأربعة (ضغط، عودة ناجحة، عودة ملغاة، انتهاء صلاحية الضغطة) 17/17. رفع الأصول إلى ?v=42.

## نظام الشخصيات التفاعلية الحية (?v43)
- محرك سياقي جديد (js/character-engine.js) بلا DOM: محلل عربي/إنجليزي (تطبيع تشكيل وهمزات وتاء مربوطة) يحسب العاطفة والموضوع من الرسالة مع قواعد مرجحة ونقاط ترقيم ورموز داخل النص، وذاكرة محادثة متلاشية (موضوع سائد ونبرة غالبة)، وملفات شخصية لكل دور (استراتيجي/ناقد/باحث/مهندس/نموذج) بتحيزات عاطفية وحدود تعبيرية، وآلة حالات بأولويات ومدة محسوبة — عاطفة قوية لا تُقاطع بأخرى أضعف، والزي يتغير مع الموضوع السائد دون رفرفة بين الرسائل.
- شخصيات حية (js/character.js): مجسمات SVG مفصلة (رأس وأذنان وعينان ببؤبؤ وجفون وحواجب وفم وجذع وذراعان بمفصل كتف وكوع) متحركة إجرائيًا بحلقة rAF واحدة عند ~30 إطارًا: تنفس، رمش، تتبع نظر (مؤشر أو toward المتحدث)، فم كلام أثناء النطق، ميل رأس، و24 إيماءة (تلويح، ضحك، تفكير بذقن، كتف هز، انحناء، سباحة، رقص… تُدمج بنعومة). 17 زيًا سياقيًا مرسومًا كطبقات SVG (نينجا، رائد فضاء، رياضة، موسيقي، طاهٍ، عالم، ملكي، محقق، قيمر، شتاء، طبيب، خرّيج، مستكشف، غواص، ساحر، روبوت). الشخصيات النموذجية ترث هوية الدببة الحالية بالألوان نفسها دون تغيير أي اسم أو أيقونة قائمة.
- التكامل: المكالمة (لوحات الأعضاء تصبح شخصيات كاملة: المتحدث يتكلم ويتحرك من كلماته، والباقون ينظرون إليه ويتفاعلون مع المحتوى، ورسائل المستخدم تُحرّك الجميع وتُظهر فقاعات رموز انتقائية)، المحادثة (رأس حي مصغر لكل رسالة بوجه وزي مشتقين من محتواها + رأس الاجتماعات)، وصفحة الأعضاء (شخصية كاملة حية خاملة بدل الصورة).
- تفاعلات رموز تعبيرية (js/reactions.js): كتالوج مولّد من نطاقات Unicode ‏(1341 رمزًا) مع بحث بالرمز/الهيكس/الاسم، شريط تفاعل على رسائل المحادثة والاجتماعات (تفاعل تلقائي انتقائي من المحرك بلا عشوائية + تفاعلات المستخدم محفوظة محليًا لكل رسالة).
- الأداء والحدود بصدق: حركة SVG/CSS خفيفة بلا أصول خارجية ولا API مدفوع لأي تفاعل؛ المحرك قواعدي قابل للتوسع (سجل عاطفات وموضوعات وملفات) وليس «ذكاءً لا نهائيًا» — فهمه محدود بقواميسه وأوزانه، والشخصية ثنائية الأبعاد إجرائية لا ثلاثية الأبعاد، والزي يتبدل عند قوة إشارة الموضوع لا كل رسالة.
- الاختبارات: محرك 28/28 (عربي/إنجليزي، نينجا/فضاء/رياضة، ضحك/حزن/إزعاج، حياد بلا عاطفة وهمية، ذاكرة وأولويات وتبريد رموز)، مجسم 21/21 (حركة/رمش/نظر/كلام/إيماء/أزياء + 480 إطارًا في 308ms بـjsdom)، تفاعلات 23/23. رفع الأصول إلى ?v=43.

## تبويب «الشخصيات الحية» (#/characters) (?v44)
- بطلب المالك: تبويب جانبي خاص بمسرح الشخصيات الحية (أيقونة وجه جديد «faces»، ضمن مجموعة مساحة العمل) يفتح صفحة #/characters مستقلة.
- المسرح: بطاقة لكل عضو بشخصية كاملة حية (نفس المجسّم) ودماغ خاص. حقل إدخال «قل شيئاً» يغذي كل الأدمغة دفعة واحدة (عواطف/أزياء/فقاعات رموز)، ثم يتحدث أحدها — أو المُركّز عليه بالضغط — بخط محلي مركّب من قوالب العواطف والموضوعات دون أي API، والباقون يراقبونه ويتفاعلون مع خطه. أزرار جاهزة للموضوعات (نينجا/فضاء/نكتة/حزن/سؤال/شكر)، صف عواطف (12) وصف أزياء (8) تُطبق على الكل أو على المركّز، وزر «حياة تلقائية» يجعل شخصية عشوائية تتحدث دوريًا. الضغط على شخصية يسلّط الضوء عليها ويجعلها تتحدث بينما ينظر إليها الآخرون.
- إصلاح محرك: تلاشي ذاكرة الموضوع صار بترتيب الرسائل (الأحدث أثقل، ء0.72) بدل الزمن وحده، فيتبدل الزي السائد بعد رسالتين قويتين على موضوع جديد بدل أن يعلق على الموضوع الأول في المحادثات السريعة.
- الاختبارات: تبويب jsdom ‏21/21 (تصيير المسرح، كتابة نينجا ثم فضاء فتبدل الزي، زر ضحك، زر زي على الكل، تركيز ونطق، حياة تلقائية، إغلاق نظيف، أسلاك التنقل) + انقلاب موضوع المحرك 5/5؛ صياغة 35/35؛ CSS متوازن. رفع الأصول إلى ?v=44.

## v45 — Two new council members: code reviewer (Omar) + idea challenger (Noura)
- `core/members.js`: seats 5–6 added. Omar (reviewer, gemini default): reviews code/errors, severity-graded findings, verified fixes; never invents bugs. Noura (challenger, openrouter default): proposes alternatives, attacks weakest assumptions incl. the owner's, agreement must be earned — persona explicitly forbids agreeableness. Both fully editable/resettable like the original four; names/personas/models are owner-editable.
- `core/app.js` seed migration: missing default seats are inserted on boot without overwriting existing edits (verified: disabled seat stays disabled, custom persona/model preserved, deleted seat re-seeded). Reset now restores the default persona too.
- `core/prompts.js`: "four members" wording removed (AR+EN) — council is now six.
- Characters: new palettes (emerald reviewer / red challenger), brain profiles (reviewer restrained, challenger dampens joy/pride), distinct icons (code brackets / lightbulb), seat colors `.s-reviewer`/`.s-challenger`.
- Verified: real-SQLite seed test 16/16, UI/icons/palettes 9/9 (engineer icon untouched), JS syntax all OK, CSS 1023/1023. Call picker still caps at 4 voices per call (new members selectable).

## v46 — Files workspace: create / preview / edit / versions (#/files)
- New `js/files-store.js`: persistent on-device store (IndexedDB + localStorage fallback). Source files (text + builder-source Markdown/CSV/slides conventions) and imported blobs (base64), folders, search, 10MB import cap (oversized reported, never silently dropped), newest 20 versions kept. `parseFileBlocks` mirrors the chat ```file:name fence convention.
- New `js/file-preview.js`: sandboxed HTML pages via the existing /preview.html relay (allow-scripts only, no same-origin/storage access), Markdown/doc/PDF-source via existing rich(), CSV/XLSX-source tables (csvRows), PPTX slide decks with prev/next, zoomable images, code with safe highlighting, PDF blob iframe, uploaded Office blobs previewed via existing readAnyFile extraction.
- New `js/views/files.js` (#/files, sidebar nav): file list (search, folders, rename/move/delete with confirm), open-file tabs, Preview/Edit/Split modes, HTML phone/desktop/fullscreen/reload, AI-create panel (asks the council chat, saves returned ```file blocks), AI-edit bar (full-file revision saved as a new version), version history with restore, import from device, download (real docx/xlsx/pptx/pdf/zip via existing buildFile), copy, share, save to Google Drive.
- Server: POST /api/google/drive/upload in core/google-oauth.mjs (multipart Drive upload with the linked token, 401 refresh+retry, 14MB base64 cap) — activates when Google env vars are set; client helper gDriveUpload.
- Chat/Work cards gained "Save to workspace" (ui.js fileCard + work-files.js workFileCard).
- Verified: store 20/20, view+previews (jsdom) 22/22, Google upload (mocked Google) 14/14, i18n keys complete, JS syntax all OK, CSS 1111/1111.

## v47 — Browser inside Work: live council browsing panel
- Existing upstream browser extracted into `js/browser-widget.js` (`createBrowser`) reused by the #/browser page (thin wrapper, unchanged behaviour: tabs, history, bookmarks, reader, ask-the-council) and embedded as a panel in Work/chat pages (`js/views/chat.js`): toggle in the toolbar, open/close, expand overlay, auto-opens when the council browses.
- Live steps: `browseFor` gained an `onStep` progress callback (search/open/follow/fail); the chair records steps per task (`browseLive` + revision touch) and `chatView` exposes them as `browsing` while running — the Work panel lists them live and opens each page the council read as a tab when the reply lands. Failed attempts clear the live entry (bug found by test).
- Files link: reader mode gained "save page to workspace" (Markdown with title+URL+text, origin 'browser' labelled in the Files workspace). Chat/work file cards already save into the same workspace (v46).
- Proxy: login walls now detected (`LOGIN_MARKERS` -> reason 'login') with a clear bilingual page explaining that the built-in browser never sends credentials or keeps sessions, pointing to Page-text mode or the external browser. Bot/SSRF gates unchanged.
- Playwright/Chromium examined, NOT added: Vercel Hobby functions (1GB RAM, ephemeral /tmp, strict size/time limits) cannot run a bundled Chromium reliably; serverless-chromium packages cold-start in many seconds and frequently OOM/timeout. No paid service added. The free reliable path shipped here is relay live-view + server reader/search with live agent steps. A self-hosted Browserless endpoint could be wired into core/browse.js later if the owner ever hosts one.
- Verified: browseFor steps + proxy reasons 16/16 (node), server integration via real createApp+SQLite 11/11 (live steps recorded mid-run and exposed to polling, reply stored with browsed pages, entry cleared), browser widget jsdom 12/12 (tabs/search/reader/history/bookmark/save-to-workspace), Work panel jsdom 9/9 (auto-open, steps, tab opening, close/expand), syntax all OK, CSS 1125/1125, i18n keys complete.
