# 🎤 ميزة المكالمة الصوتية

## ما سيتم إضافته:

1. زر ميكروفون في واجهة الدردشة
2. تسجيل الصوت من الميكروفون
3. إرسال الصوت للـ backend
4. تحويل الصوت إلى نص باستخدام Deepgram Nova 3
5. إرسال النص للرئيس
6. استقبال الرد
7. تحويل الرد إلى صوت باستخدام Deepgram Aura 2
8. تشغيل الصوت للمستخدم

## التقنيات المستخدمة:

- MediaRecorder API (لتسجيل الصوت)
- Cloudflare Deepgram Nova 3 (Speech-to-Text)
- Cloudflare Deepgram Aura 2 (Text-to-Speech)
- Web Audio API (لتشغيل الصوت)

## ليست:

- ❌ Web Speech API
- ❌ SpeechRecognition
- ❌ SpeechSynthesis
