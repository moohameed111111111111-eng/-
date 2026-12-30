// Voice call inside a conversation: speak, the chair (or chosen model) answers in the same
// chat, and the reply is spoken back. Speech recognition uses the browser when available,
// otherwise the microphone is recorded and transcribed through the server audio endpoint.
import { avatar, errText, h, icon, nameOf } from '../ui.js';
import { get, post } from '../api.js';
import { lang, t } from '../i18n.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanSpoken = (text) => {
  let s = String(text || '').trim();
  if (s.startsWith('{')) { try { s = String(JSON.parse(s).message || s); } catch { /* keep the raw text */ } }
  return s.replace(/[#>*_`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 1600);
};

export function callView({ taskId, getTaskId = null, members = [], initialView = null, sendText, onClose }) {
  let open = true;
  let listening = false;
  let busy = false;
  let recognition = null;
  let recorder = null;
  let stream = null;
  let chunks = [];
  let timer = null;
  let startedAt = null;
  let speakChain = Promise.resolve();
  const knownIds = new Set((initialView?.items || []).map((i) => i.id).filter(Boolean));

  const statusEl = h('span.call-status', t('call.active'));
  const timerEl = h('span.call-timer', '00:00');
  const transcriptEl = h('div.call-transcript');
  const panels = new Map();

  const grid = h('div.call-grid');
  for (const m of members) {
    const badge = h('span.member-state', t('call.state.ready'));
    const bubble = h('div.member-text', { hidden: true });
    const el = h('div.member-panel', { 'data-member': m.id },
      h('div.panel-avatar', avatar(m)),
      h('div.panel-info', h('span.member-name', nameOf(m)), badge),
      bubble);
    panels.set(m.id, { el, badge, bubble });
    grid.appendChild(el);
  }

  const setPanel = (memberId, state, text = '') => {
    const p = panels.get(memberId);
    if (!p) return;
    p.el.className = `member-panel state-${state}`;
    p.badge.className = `member-state state-${state}`;
    p.badge.textContent = t(`call.state.${state}`) || state;
    if (state === 'speaking' && text) { p.bubble.hidden = false; p.bubble.textContent = text; }
    else if (state !== 'speaking') p.bubble.hidden = true;
  };
  const resetPanels = () => { for (const m of members) setPanel(m.id, 'ready'); };
  const speakerPanel = (item) => members.find((m) => m.id === item.member_id) || members.find((m) => m.role_key === item.role_key) || members.find((m) => m.is_chair) || members[0];
  const speakerName = (item) => {
    const m = speakerPanel(item);
    return nameOf(m) || item.name_ar || item.name_en || t('call.title');
  };

  const addLine = (who, text, mine = false) => {
    transcriptEl.append(h('div.transcript-entry', { class: mine ? 'mine' : '' },
      h('span.transcript-speaker', who), h('p.transcript-text', text)));
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
  };

  let draftEl = null;
  const setDraft = (text) => {
    if (!draftEl) { draftEl = h('div.transcript-entry mine draft'); transcriptEl.append(draftEl); }
    draftEl.replaceChildren(h('span.transcript-speaker', t('ch.label')), h('p.transcript-text', text));
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
  };
  const clearDraft = () => { draftEl?.remove(); draftEl = null; };

  function speakWithBrowser(text) {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window)) return resolve(false);
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = lang() === 'ar' ? 'ar-SA' : 'en-US';
        const voice = window.speechSynthesis.getVoices().find((v) => v.lang?.toLowerCase().startsWith(lang() === 'ar' ? 'ar' : 'en'));
        if (voice) u.voice = voice;
        u.onend = () => resolve(true);
        u.onerror = () => resolve(false);
        window.speechSynthesis.speak(u);
      } catch { resolve(false); }
    });
  }

  async function speakWithServer(text) {
    try {
      const r = await post('/audio/speak', { provider: 'cloudflare', model: '@cf/deepgram/aura-2-en', text });
      if (!r.ok || !r.audio) return false;
      await new Promise((resolve, reject) => {
        const a = new Audio(r.audio);
        a.onended = resolve; a.onerror = reject;
        a.play().catch(reject);
      });
      return true;
    } catch { return false; }
  }

  function speakText(text, member) {
    const clean = cleanSpoken(text);
    if (!clean) return Promise.resolve();
    speakChain = speakChain.then(async () => {
      if (!open) return;
      if (member) setPanel(member.id, 'speaking', clean);
      const spoken = await speakWithBrowser(clean);
      if (!spoken && open) await speakWithServer(clean);
      if (member) setPanel(member.id, 'done');
    }).catch(() => {});
    return speakChain;
  }

  async function speakNewItems(view) {
    const items = (view?.items || []).filter((i) => i.type === 'chair' && i.id && !knownIds.has(i.id));
    for (const item of items) {
      knownIds.add(item.id);
      const member = speakerPanel(item);
      const text = cleanSpoken(item.content);
      if (!text) continue;
      addLine(speakerName(item), text);
      await speakText(text, member);
    }
    // Meetings and other items are marked seen so old history is never spoken.
    for (const i of view?.items || []) if (i.id) knownIds.add(i.id);
  }

  async function pollForReply(firstView) {
    let view = firstView;
    await speakNewItems(view);
    for (let i = 0; i < 80 && open && view?.busy; i++) {
      await wait(1500);
      const currentTaskId = getTaskId ? getTaskId() : taskId;
      if (!currentTaskId) break;
      view = await get(`/chats/${currentTaskId}`).catch(() => view);
      await speakNewItems(view);
    }
    return view;
  }

  async function submitText(text) {
    const finalText = String(text || '').trim();
    if (!finalText || busy || !open) return;
    busy = true;
    clearDraft();
    addLine(t('ch.label'), finalText, true);
    statusEl.textContent = t('call.processing');
    resetPanels();
    const chair = members.find((m) => m.is_chair) || members[0];
    if (chair) setPanel(chair.id, 'thinking');
    try {
      const view = await sendText(finalText);
      await pollForReply(view);
      statusEl.textContent = t('call.active');
    } catch (e) {
      console.error('Call send failed:', e);
      if (chair) setPanel(chair.id, 'error');
      statusEl.textContent = errText(e);
    } finally {
      busy = false;
      micBtn.disabled = false;
      micBtn.classList.toggle('active', false);
    }
  }

  function stopStream() {
    stream?.getTracks().forEach((tr) => tr.stop());
    stream = null;
  }

  async function listenWithRecorder() {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find((m) => window.MediaRecorder?.isTypeSupported?.(m));
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    chunks = [];
    recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      const rec = recorder; recorder = null;
      stopStream();
      listening = false;
      micBtn.classList.remove('active');
      if (!open || !chunks.length) return;
      statusEl.textContent = t('call.processing');
      try {
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const audio = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onloadend = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(blob);
        });
        const r = await post('/audio/transcribe', { provider: 'cloudflare', model: '@cf/deepgram/nova-3', audio });
        if (r.text) await submitText(r.text);
        else statusEl.textContent = t('call.error');
      } catch (e) {
        console.error('Transcription failed:', e);
        statusEl.textContent = errText(e);
      }
    };
    recorder.start();
    listening = true;
    micBtn.classList.add('active');
    statusEl.textContent = t('call.listening');
  }

  function listenWithRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SR();
    recognition.lang = lang() === 'ar' ? 'ar-SA' : 'en-US';
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = (e) => {
      let interim = ''; let final = '';
      for (const r of e.results) { if (r.isFinal) final += r[0].transcript; else interim += r[0].transcript; }
      if (interim) setDraft(interim);
      if (final.trim()) { listening = false; micBtn.classList.remove('active'); submitText(final); }
    };
    recognition.onerror = (e) => {
      listening = false;
      micBtn.classList.remove('active');
      statusEl.textContent = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? t('call.mic.error') : errText(e.error || 'INTERNAL');
    };
    recognition.onend = () => { if (listening) { listening = false; micBtn.classList.remove('active'); clearDraft(); } };
    recognition.start();
    listening = true;
    micBtn.classList.add('active');
    statusEl.textContent = t('call.listening');
  }

  async function toggleMic() {
    if (busy) return;
    if (listening) {
      if (recognition) recognition.stop();
      else if (recorder?.state === 'recording') recorder.stop();
      listening = false;
      micBtn.classList.remove('active');
      return;
    }
    try {
      // Ask for the microphone first so permission errors are clear, then prefer the
      // browser recogniser (it needs the same permission in Chrome).
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
      if (window.SpeechRecognition || window.webkitSpeechRecognition) {
        const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
        probe.getTracks().forEach((tr) => tr.stop());
        listenWithRecognition();
      } else {
        await listenWithRecorder();
      }
    } catch (e) {
      console.error('Mic failed:', e);
      statusEl.textContent = e?.name === 'NotAllowedError' ? t('call.mic.error') : (e?.message === 'unsupported' ? t('call.unsupported') : errText(e));
    }
  }

  const textInput = h('textarea.call-text-input', {
    placeholder: t('call.type.placeholder'), rows: 2, hidden: true,
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitText(textInput.value); } },
  });
  const sendBtn = h('button.btn.call-send', { type: 'button', hidden: true, onclick: () => submitText(textInput.value) }, icon('send'));

  const micBtn = h('button.ctrl-btn', { type: 'button', onclick: toggleMic, title: t('call.mic'), 'aria-label': t('call.mic') }, icon('mic'));
  const textBtn = h('button.ctrl-btn', { type: 'button', title: t('call.text'), 'aria-label': t('call.text'), onclick: () => { textInput.hidden = !textInput.hidden; sendBtn.hidden = textInput.hidden; if (!textInput.hidden) textInput.focus(); } }, icon('message'));
  const endBtn = h('button.ctrl-btn.end', { type: 'button', onclick: endCall, title: t('call.end'), 'aria-label': t('call.end') }, icon('phone-off'));

  const el = h('div.call-overlay',
    h('div.call-header', h('h2', t('call.title')), h('button.call-close', { type: 'button', onclick: endCall, 'aria-label': t('call.end') }, icon('x'))),
    grid,
    transcriptEl,
    h('div.call-text-bar', textInput, sendBtn),
    h('div.call-controls',
      h('div.controls-left', h('span.call-info', statusEl, timerEl)),
      h('div.controls-center', micBtn, textBtn, endBtn)));

  function startTimer() {
    startedAt = Date.now();
    timer = setInterval(() => {
      const s = Math.floor((Date.now() - startedAt) / 1000);
      timerEl.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }, 1000);
  }

  function endCall() {
    if (!open) return;
    open = false;
    clearInterval(timer);
    try { recognition?.stop(); } catch { /* already stopped */ }
    try { if (recorder?.state === 'recording') recorder.stop(); } catch { /* already stopped */ }
    stopStream();
    try { window.speechSynthesis?.cancel(); } catch { /* not available */ }
    statusEl.textContent = t('call.ended');
    onClose?.();
  }

  function start() {
    if (!startedAt) startTimer();
    statusEl.textContent = t('call.active');
    resetPanels();
  }

  return { el, start, close: endCall };
}
