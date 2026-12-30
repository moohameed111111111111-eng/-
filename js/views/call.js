// Voice call inside a conversation: speak, the whole council answers in the same chat,
// and every member's reply is spoken back in that member's own server-side Aura voice.
// Replies are never spoken with the browser voice. Microphone input uses browser speech
// recognition when available, otherwise recorded audio is transcribed by the server.
import { avatar, errText, h, icon, nameOf } from '../ui.js';
import { get, post } from '../api.js';
import { lang, t } from '../i18n.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanSpoken = (text) => {
  let s = String(text || '').trim();
  if (s.startsWith('{')) { try { s = String(JSON.parse(s).message || s); } catch { /* keep the raw text */ } }
  return s.replace(/[#>*_`]/g, '').replace(/\s+/g, ' ').trim().slice(0, 1600);
};

export function callView({ taskId, getTaskId = null, members = [], initialView = null, sendText, onClose, councilCall = true }) {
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
  const knownIds = new Set();
  function rememberView(view) {
    for (const item of view?.items || []) {
      if (item.id) knownIds.add(item.id);
      for (const r of item.responses || []) if (r?.id) knownIds.add(r.id);
      for (const r of item.work || []) if (r?.id) knownIds.add(r.id);
      for (const d of item.decisions || []) if (d?.id) { knownIds.add(d.id); knownIds.add(`decision:${d.id}`); }
    }
  }
  rememberView(initialView);

  // Each council member has their own server-side Aura speaker (not a browser voice).
  // Every reply is synthesised by Cloudflare with that member's speaker voice.
  const SERVER_VOICE_BY_ROLE = { strategist: 'asteria', critic: 'orion', researcher: 'luna', engineer: 'apollo' };
  const SERVER_VOICE_BY_AVATAR = { olivia: 'asteria', ethan: 'orion', sophia: 'luna', liam: 'apollo' };
  const SERVER_VOICES = ['asteria', 'orion', 'luna', 'apollo'];
  let currentAudio = null;

  function serverVoiceFor(member) {
    if (SERVER_VOICE_BY_ROLE[member?.role_key]) return SERVER_VOICE_BY_ROLE[member.role_key];
    if (SERVER_VOICE_BY_AVATAR[member?.avatar]) return SERVER_VOICE_BY_AVATAR[member.avatar];
    const index = members.findIndex((m) => m.id === member?.id);
    return SERVER_VOICES[(index < 0 ? 0 : index) % SERVER_VOICES.length];
  }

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

  async function speakWithServer(text, member) {
    try {
      const r = await post('/audio/speak', { provider: 'cloudflare', model: '@cf/deepgram/aura-2-en', text, speaker: serverVoiceFor(member) });
      if (!r.ok || !r.audio || !open) return false;
      await new Promise((resolve, reject) => {
        const a = new Audio(r.audio);
        currentAudio = a;
        const done = (fn) => (value) => { if (currentAudio === a) currentAudio = null; fn(value); };
        a.onended = done(resolve);
        a.onerror = done(reject);
        a.play().catch(done(reject));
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
      await speakWithServer(clean, member);
      if (member) setPanel(member.id, 'done');
    }).catch(() => {});
    return speakChain;
  }

  function meetingMember(meeting, memberId) {
    const mm = (meeting.members || []).find((x) => x.member_id === memberId);
    if (!mm) return speakerPanel({ member_id: memberId });
    const panel = members.find((m) => m.id === mm.member_id || m.role_key === mm.role_key);
    return panel || { id: mm.member_id, role_key: mm.role_key, name_ar: mm.name_ar, name_en: mm.name_en, avatar: mm.avatar || mm.role_key, is_chair: mm.is_chair };
  }

  function responseSpeechText(r) {
    const d = r?.data || {};
    if (r?.kind === 'proposal') {
      const parts = [d.title, d.summary, d.proposal && d.proposal !== d.summary ? d.proposal : ''];
      return parts.filter(Boolean).join('. ') || r.content || '';
    }
    if (r?.kind === 'decision') return [d.title, d.summary].filter(Boolean).join('. ') || r.content || '';
    if (r?.kind === 'result') return [d.title, r.content].filter(Boolean).join('. ');
    return r?.content || '';
  }

  function newSpeechEntries(view) {
    const entries = [];
    for (const item of view?.items || []) {
      if (item.type === 'chair' && item.id && !knownIds.has(item.id)) {
        entries.push({ id: item.id, member: speakerPanel(item), text: item.content });
      }
      if (item.type !== 'meeting') continue;
      // A council call speaks each member's own first answer, then the chair's decision.
      for (const r of item.responses || []) {
        if (r.id && !knownIds.has(r.id) && r.status === 'ok' && r.kind === 'proposal') {
          entries.push({ id: r.id, member: meetingMember(item, r.member_id), text: responseSpeechText(r) });
        }
      }
      for (const r of item.work || []) {
        if (r.id && !knownIds.has(r.id) && r.status === 'ok' && r.kind === 'result') {
          entries.push({ id: r.id, member: meetingMember(item, r.member_id), text: responseSpeechText(r) });
        }
      }
      for (const d of item.decisions || []) {
        const key = `decision:${d.id}`;
        if (d.id && d.is_final && !knownIds.has(key)) {
          entries.push({ id: key, member: meetingMember(item, d.author_member_id), text: responseSpeechText({ kind: 'decision', data: d, content: d.summary }) });
        }
      }
    }
    return entries;
  }

  async function speakNewItems(view) {
    for (const entry of newSpeechEntries(view)) {
      knownIds.add(entry.id);
      const text = cleanSpoken(entry.text);
      if (!text) continue;
      const member = entry.member?.id ? (members.find((m) => m.id === entry.member.id) || entry.member) : entry.member;
      addLine(nameOf(member) || speakerName(member || {}), text);
      await speakText(text, member);
    }
    // Everything else in this view (older rounds, notes, votes) is marked seen,
    // so history is never spoken back when a call starts mid-conversation.
    rememberView(view);
  }

  async function pollForReply(firstView) {
    let view = firstView;
    await speakNewItems(view);
    for (let i = 0; i < 240 && open && view?.busy; i++) { // a full council debate can take a few minutes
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
    if (councilCall) { for (const m of members) setPanel(m.id, 'thinking'); }
    else if (chair) setPanel(chair.id, 'thinking');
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
    try { currentAudio?.pause(); } catch { /* nothing playing */ }
    currentAudio = null;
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
