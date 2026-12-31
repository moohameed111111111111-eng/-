// Voice call inside a conversation: speak, the whole council answers in the same chat,
// and every member's reply is spoken back in that member's own server-side Aura voice.
// Replies are never spoken with the browser voice. The microphone listens hands-free: it
// starts on its own, pauses while the council replies, then listens again all by itself.
// Input uses browser speech recognition when available, otherwise recorded audio (with
// automatic silence detection) is transcribed by the server.
import { avatar, errText, h, icon, nameOf, toast } from '../ui.js';
import { get, post } from '../api.js';
import { lang, t } from '../i18n.js';
import { appendHistory, buildPlan, cleanSpoken, clearHistory, deleteHistory, loadHistory, memberAvailable, MAX_CALL_MEMBERS } from '../call-logic.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const storage = () => { try { return globalThis.localStorage; } catch { return null; } };

export function callView({ taskId, getTaskId = null, members = [], initialView = null, sendText, onClose, councilCall = true, mode = 'normal', targetId = null, saveHistory = false }) {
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
  let autoListen = true; // hands-free: keep listening between turns until muted or ended
  let micReady = false; // the one-time browser speech-recognition permission probe
  let listenStartFailures = 0;
  let startingListen = false;
  let restartTimer = null;
  let discardNextRecording = false;
  let recorderMonitor = null;
  let recorderAudioCtx = null;
  let recNetFailures = 0; // consecutive recognition failures caused by a weak connection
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
  let audioStop = null; // resolves the playing clip's promise when the user interrupts
  let turnToken = 0; // bumped on interrupt: queued speech and polls from older turns stop
  let turnCount = 0; // completed user turns, used to rotate round-robin speaking order
  let voicePaused = false;
  let camStream = null;
  let paintPauseBtn = () => {};
  const transcriptLines = []; // kept only so an opted-in saved record can include them

  // Weak-internet resilience: transient failures (offline, timeout, 429/5xx) are retried
  // with backoff instead of dropping the turn, so a call still answers on a poor connection.
  const isTransient = (e) => !e || e.status === 0 || e.status === 429 || e.status >= 500
    || ['NETWORK', 'SERVER_OFFLINE'].includes(e.code) || e.name === 'AbortError' || e.name === 'TimeoutError';
  async function retryNet(fn, { attempts = 4, timeoutMs = 0, onRetry = null } = {}) {
    let last = null;
    for (let i = 1; i <= attempts; i++) {
      try {
        if (timeoutMs) {
          let timer;
          const timeout = new Promise((_, reject) => { timer = setTimeout(() => { const e = new Error('timeout'); e.name = 'TimeoutError'; e.status = 0; e.code = 'NETWORK'; reject(e); }, timeoutMs); });
          try { return await Promise.race([fn(i), timeout]); } finally { clearTimeout(timer); }
        }
        return await fn(i);
      } catch (e) {
        last = e;
        if (!open || !isTransient(e) || i === attempts) throw e;
        onRetry?.(i, e);
        await wait(Math.min(1000 * 2 ** (i - 1), 8000) + Math.random() * 300);
      }
    }
    throw last;
  }
  const netInfo = () => {
    const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    const type = String(c?.effectiveType || '');
    return { type, down: c?.downlink, slow: !!c?.saveData || ['slow-2g', '2g', '3g'].includes(type), offline: navigator.onLine === false };
  };
  const spokenCap = () => (netInfo().slow ? 800 : 1600);

  function serverVoiceFor(member) {
    if (SERVER_VOICE_BY_ROLE[member?.role_key]) return SERVER_VOICE_BY_ROLE[member.role_key];
    if (SERVER_VOICE_BY_AVATAR[member?.avatar]) return SERVER_VOICE_BY_AVATAR[member.avatar];
    const index = members.findIndex((m) => m.id === member?.id);
    return SERVER_VOICES[(index < 0 ? 0 : index) % SERVER_VOICES.length];
  }

  const statusEl = h('span.call-status', t('call.active'));
  const timerEl = h('span.call-timer', '00:00');
  const netEl = h('span.call-net');
  const paintNet = () => {
    const n = netInfo();
    let cls = 'good'; let label = '';
    if (n.offline) { cls = 'off'; label = t('call.net.offline'); }
    else {
      const parts = [];
      if (n.type) parts.push(n.type.toUpperCase());
      if (typeof n.down === 'number') parts.push(`~${n.down} Mbps`);
      if (n.slow) { cls = 'weak'; label = `${t('call.net.weak')}${parts.length ? ` (${parts.join(' \u00b7 ')})` : ''}`; }
      else label = parts.join(' \u00b7 ') || t('call.net.ok');
    }
    netEl.className = `call-net ${cls}`;
    netEl.textContent = label;
  };
  paintNet();
  const onNetChange = () => paintNet();
  window.addEventListener('online', onNetChange);
  window.addEventListener('offline', onNetChange);
  navigator.connection?.addEventListener?.('change', onNetChange);
  const transcriptEl = h('div.call-transcript');
  const panels = new Map();

  const grid = h('div.call-grid');
  // The user's own tile comes first: an icon, or the live camera picture when on.
  const userVideo = h('video.user-video', { hidden: true, muted: true, playsinline: true, autoplay: true });
  const userIcon = h('div.panel-avatar', h('span.user-tile-icon', icon('user')));
  const userBadge = h('span.member-state', t('call.state.waiting'));
  const userPanel = h('div.call-user-strip',
    userIcon,
    h('div.panel-info', h('span.member-name', t('call.you')), userBadge),
    userVideo);
  for (const m of members) {
    const state = memberAvailable(m) ? 'waiting' : 'disconnected';
    const badge = h('span.member-state', t(`call.state.${state}`));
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
  const resetPanels = () => {
    userPanel.className = 'call-user-strip';
    userBadge.className = 'member-state state-waiting';
    userBadge.textContent = t('call.state.waiting');
    for (const m of members) setPanel(m.id, memberAvailable(m) ? 'waiting' : 'disconnected');
  };
  const paintListening = () => {
    userPanel.className = 'call-user-strip state-listening';
    userBadge.className = 'member-state state-listening';
    userBadge.textContent = t('call.state.listening');
    for (const m of members) setPanel(m.id, memberAvailable(m) ? 'listening' : 'disconnected');
  };
  const speakerPanel = (item) => members.find((m) => m.id === item.member_id) || members.find((m) => m.role_key === item.role_key) || members.find((m) => m.is_chair) || members[0];
  const speakerName = (item) => {
    const m = speakerPanel(item);
    return nameOf(m) || item.name_ar || item.name_en || t('call.title');
  };

  const addLine = (who, text, mine = false) => {
    transcriptEl.append(h('div.transcript-entry', { class: mine ? 'mine' : '' },
      h('span.transcript-speaker', who), h('p.transcript-text', text)));
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
    transcriptLines.push({ who: String(who || ''), text: String(text || '').slice(0, 2000), mine: !!mine });
    if (transcriptLines.length > 300) transcriptLines.splice(0, transcriptLines.length - 300);
  };

  // Barge-in: stop the current voice at once and cancel everything queued for this turn.
  function interruptTurn() {
    turnToken += 1;
    voicePaused = false;
    paintPauseBtn?.();
    try { currentAudio?.pause(); } catch { /* nothing playing */ }
    audioStop?.();
    audioStop = null;
    currentAudio = null;
    speakChain = Promise.resolve();
  }

  let draftEl = null;
  const setDraft = (text) => {
    if (!draftEl) { draftEl = h('div.transcript-entry mine draft'); transcriptEl.append(draftEl); }
    draftEl.replaceChildren(h('span.transcript-speaker', t('ch.label')), h('p.transcript-text', text));
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
  };
  const clearDraft = () => { draftEl?.remove(); draftEl = null; };

  async function speakWithServer(text, member, token) {
    // On a weak connection the voice clip may not arrive first time: retry a few
    // times with backoff. The words stay in the transcript either way.
    while (voicePaused && open && token === turnToken) await wait(150);
    if (!open || token !== turnToken) return false;
    for (let attempt = 1; attempt <= 3 && open && token === turnToken; attempt++) {
      try {
        const r = await post('/audio/speak', { provider: 'cloudflare', model: '@cf/deepgram/aura-2-en', text, speaker: serverVoiceFor(member) }, { timeoutMs: 30000 });
        if (!r.audio) { const e = new Error('no audio'); e.status = 0; e.code = 'NETWORK'; throw e; }
        if (!open || token !== turnToken) return false;
        while (voicePaused && open && token === turnToken) await wait(150);
        if (!open || token !== turnToken) return false;
        await new Promise((resolve, reject) => {
          const a = new Audio(r.audio);
          currentAudio = a;
          const done = (fn) => (value) => { if (currentAudio === a) currentAudio = null; if (audioStop === finish) audioStop = null; fn(value); };
          const finish = done(resolve);
          audioStop = finish; // interruptTurn() resolves playback immediately
          a.onended = done(resolve);
          a.onerror = done(reject);
          a.play().catch(done(reject));
          if (voicePaused) { try { a.pause(); } catch { /* not playing yet */ } }
        });
        return true;
      } catch (e) {
        if (!open || token !== turnToken || attempt === 3 || !isTransient(e)) return false;
        statusEl.textContent = t('call.net.retry', { n: attempt });
        await wait(Math.min(800 * 2 ** (attempt - 1), 4000));
      }
    }
    return false;
  }

  function speakText(text, member) {
    const clean = cleanSpoken(text, spokenCap());
    if (!clean) return Promise.resolve();
    const token = turnToken;
    speakChain = speakChain.then(async () => {
      if (!open || token !== turnToken) return;
      if (member) setPanel(member.id, 'speaking', clean);
      await speakWithServer(clean, member, token);
      if (!open || token !== turnToken) return;
      if (member) setPanel(member.id, memberAvailable(member) ? 'waiting' : 'disconnected');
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

  function newSpeechEntries(view, attrMember = null, cut = -1) {
    const entries = [];
    for (const [idx, item] of (view?.items || []).entries()) {
      if (idx <= cut) continue;
      if (item.type === 'chair' && item.id && !knownIds.has(item.id)) {
        // A one-model call attributes the reply to the chosen model, in its own voice.
        entries.push({ id: item.id, member: attrMember || speakerPanel(item), text: item.content });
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
      // Round-robin hears every model once, in turn; the chair's written decision stays in the chat.
      if (mode !== 'roundrobin') for (const d of item.decisions || []) {
        const key = `decision:${d.id}`;
        if (d.id && d.is_final && !knownIds.has(key)) {
          entries.push({ id: key, member: meetingMember(item, d.author_member_id), text: responseSpeechText({ kind: 'decision', data: d, content: d.summary }) });
        }
      }
    }
    return entries;
  }

  async function speakNewItems(view, token, attrMember = null, order = null, cut = -1) {
    let entries = newSpeechEntries(view, attrMember, cut);
    if (order?.length) {
      const rank = (e) => { const i = order.indexOf(e.member?.id); return i < 0 ? 99 : i; };
      entries = [...entries].sort((a, b) => rank(a) - rank(b));
    }
    for (const entry of entries) {
      if (!open || token !== turnToken) break;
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

  async function pollForReply(firstView, token, attrMember = null, order = null) {
    let view = firstView;
    const items0 = view?.items || [];
    let cut = -1;
    for (let i = items0.length - 1; i >= 0; i--) { if (items0[i]?.type === 'user') { cut = i; break; } }
    await speakNewItems(view, token, attrMember, order, cut);
    let failures = 0;
    // A full council debate can take a few minutes. `?rev=` keeps polls tiny on a
    // weak connection, and failed polls never drop the call: we keep the last
    // known view and keep trying while the call is open.
    for (let i = 0; i < 400 && open && token === turnToken && view?.busy; i++) {
      await wait(1500);
      const currentTaskId = getTaskId ? getTaskId() : taskId;
      if (!currentTaskId) break;
      try {
        const r = await get(`/chats/${currentTaskId}${view?.rev ? `?rev=${encodeURIComponent(view.rev)}` : ''}`, { timeoutMs: 15000 });
        failures = 0;
        if (!r.unchanged) { view = r; await speakNewItems(view, token, attrMember, order, cut); }
      } catch {
        failures += 1;
        if (failures >= 3) statusEl.textContent = t('call.net.retry', { n: failures });
      }
    }
    return view;
  }

  // Sends one turn, retrying weak-connection failures without asking twice:
  // if our words already reached the server, carry on to that reply instead.
  async function sendTurn(payloadText, opts, token) {
    const idNow = () => (getTaskId ? getTaskId() : taskId);
    const alreadySent = async () => {
      const id = idNow();
      if (!id) return null;
      try {
        const v = await get(`/chats/${id}`, { timeoutMs: 15000 });
        const lastUser = [...(v.items || [])].reverse().find((x) => x.type === 'user');
        return lastUser && String(lastUser.content || '').trim() === payloadText ? v : null;
      } catch { return null; }
    };
    try {
      return await retryNet(async (attempt) => {
        if (attempt > 1) { const sent = await alreadySent(); if (sent) return sent; }
        return sendText(payloadText, opts);
      }, { attempts: 4, timeoutMs: 25000, onRetry: (n) => { statusEl.textContent = t('call.net.retry', { n }); } });
    } catch (e) {
      if (token !== turnToken || !open) throw e;
      if (e?.code === 'CHAIR_BUSY' || e?.code === 'MEETING_RUNNING') { const sent = await alreadySent(); if (sent) return sent; }
      const sent = await alreadySent();
      if (sent) return sent;
      throw e;
    }
  }

  async function submitText(text) {
    const finalText = String(text || '').trim();
    if (!finalText || !open) return;
    if (busy) interruptTurn(); // a new question cuts the current voice short
    const token = ++turnToken;
    busy = true;
    stopListening();
    clearDraft();
    addLine(t('ch.label'), finalText, true);
    statusEl.textContent = t('call.processing');
    resetPanels();
    const plan = buildPlan({ mode, members, targetId, turn: turnCount });
    const byId = (id) => members.find((m) => m.id === id);
    const chair = members.find((m) => m.is_chair) || members[0];
    try {
      if (plan.mode === 'specific') {
        const target = byId(plan.targetId);
        if (!target?.provider_id || !target?.model) throw new Error('MODEL_NOT_FREE');
        for (const m of members) setPanel(m.id, m.id === target.id ? 'thinking' : (memberAvailable(m) ? 'waiting' : 'disconnected'));
        const brief = lang() === 'ar'
          ? '\n\n(تعليمة للمكالمة الصوتية: أجب باختصار واضح في فقرات قصيرة، كأنك تتحدث شفهياً.)'
          : '\n\n(Call instruction: answer briefly and clearly in short paragraphs, as if speaking aloud.)';
        const view = await sendTurn(finalText + brief, { how: 'chat', ai: `${target.provider_id}|${target.model}` }, token);
        if (token !== turnToken) return;
        await pollForReply(view, token, target, [target.id]);
      } else {
        const seated = plan.speakers.map(byId).filter(Boolean);
        if (!seated.length) throw new Error('NOT_ENOUGH_CONNECTED');
        for (const m of members) setPanel(m.id, seated.some((x) => x.id === m.id) ? 'thinking' : (memberAvailable(m) ? 'waiting' : 'disconnected'));
        const view = await sendTurn(finalText, { how: 'debate', members: plan.speakers }, token);
        if (token !== turnToken) return;
        await pollForReply(view, token, null, plan.mode === 'roundrobin' ? plan.speakers : null);
        // Discussion mode: the coordinator invites a second, reactive round in the same call.
        if (plan.followUp && open && token === turnToken) {
          const follow = t('call.followup');
          addLine(t('call.coordinator'), follow);
          for (const m of seated) setPanel(m.id, 'thinking');
          const view2 = await sendTurn(follow, { how: 'debate', members: plan.speakers }, token);
          if (token === turnToken) await pollForReply(view2, token, null, null);
        }
      }
      if (token === turnToken) { turnCount += 1; resetPanels(); statusEl.textContent = t('call.active'); }
    } catch (e) {
      if (token !== turnToken || !open) return;
      console.error('Call send failed:', e);
      for (const m of members) if (panels.get(m.id)?.el.className.includes('state-thinking')) setPanel(m.id, 'error');
      if (chair && !members.some((m) => panels.get(m.id)?.el.className.includes('state-error'))) setPanel(chair.id, 'error');
      statusEl.textContent = errText(e?.code ? e : { code: String(e?.message || 'INTERNAL') });
    } finally {
      if (token === turnToken) {
        busy = false;
        paintMic();
        if (open && autoListen) scheduleListening(250); // listen again for the next turn
      }
    }
  }

  function cleanupRecorderMonitor() {
    if (recorderMonitor) { clearInterval(recorderMonitor); recorderMonitor = null; }
    if (recorderAudioCtx) { try { recorderAudioCtx.close().catch(() => {}); } catch { /* already closed */ } recorderAudioCtx = null; }
  }

  function paintMic() {
    micBtn.classList.toggle('active', listening);
    micBtn.disabled = false; // while busy it interrupts; while listening it mutes
    const label = listening ? t('call.mic.mute') : (busy ? t('call.interrupt') : t('call.mic'));
    micBtn.title = label;
    micBtn.setAttribute('aria-label', label);
  }

  function scheduleListening(delay = 300) {
    clearTimeout(restartTimer);
    if (!open || !autoListen || busy || listening) return;
    restartTimer = setTimeout(() => { restartTimer = null; void startListening(); }, delay);
  }

  function stopListening() {
    clearTimeout(restartTimer); restartTimer = null;
    discardNextRecording = true;
    cleanupRecorderMonitor();
    if (recognition) { const r = recognition; recognition = null; try { r.stop(); } catch { /* already stopped */ } }
    else if (recorder?.state === 'recording') { try { recorder.stop(); } catch { /* already stopped */ } }
    listening = false;
    clearDraft();
    paintMic();
  }

  async function startListening() {
    if (!open || busy || listening || startingListen) return;
    startingListen = true;
    try {
      // Ask for the microphone first so permission errors are clear, then prefer the
      // browser recogniser (it needs the same permission in Chrome).
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported');
      if (window.SpeechRecognition || window.webkitSpeechRecognition) {
        if (!micReady) {
          const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
          probe.getTracks().forEach((tr) => tr.stop());
          micReady = true;
        }
        if (!open || busy || !autoListen) return;
        listenWithRecognition();
      } else {
        await listenWithRecorder();
      }
    } catch (e) {
      console.error('Mic failed:', e);
      if (e?.name === 'NotAllowedError' || e?.message === 'unsupported') autoListen = false;
      statusEl.textContent = e?.name === 'NotAllowedError' ? t('call.mic.error') : (e?.message === 'unsupported' ? t('call.unsupported') : errText(e));
      paintMic();
    } finally { startingListen = false; }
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
    discardNextRecording = false;
    recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    recorder.onstop = async () => {
      const rec = recorder; recorder = null;
      cleanupRecorderMonitor();
      stopStream();
      listening = false;
      paintMic();
      const discard = discardNextRecording; discardNextRecording = false;
      if (discard) return;
      if (!open || !chunks.length) { if (open && autoListen) scheduleListening(300); return; }
      statusEl.textContent = t('call.processing');
      try {
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const audio = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onloadend = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(blob);
        });
        const r = await retryNet(() => post('/audio/transcribe', { provider: 'cloudflare', model: '@cf/deepgram/nova-3', audio }, { timeoutMs: 30000 }), { attempts: 3, onRetry: (n) => { statusEl.textContent = t('call.net.retry', { n }); } });
        if (r.text) await submitText(r.text);
        else { statusEl.textContent = t('call.error'); if (open && autoListen) scheduleListening(600); }
      } catch (e) {
        console.error('Transcription failed:', e);
        statusEl.textContent = errText(e);
        if (open && autoListen) scheduleListening(1000);
      }
    };
    recorder.start();
    listening = true;
    paintMic();
    paintListening();
    statusEl.textContent = t('call.listening');
    // Hands-free stop: end the take after a short silence (or a hard cap), no button needed.
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        recorderAudioCtx = new Ctx();
        const source = recorderAudioCtx.createMediaStreamSource(stream);
        const analyser = recorderAudioCtx.createAnalyser(); analyser.fftSize = 512;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);
        const started = Date.now(); let lastLoud = started; let heard = false;
        recorderMonitor = setInterval(() => {
          if (recorder?.state !== 'recording') { cleanupRecorderMonitor(); return; }
          analyser.getByteTimeDomainData(data);
          let sum = 0; for (const v of data) { const n = (v - 128) / 128; sum += n * n; }
          const now = Date.now();
          if (Math.sqrt(sum / data.length) > 0.025) { heard = true; lastLoud = now; }
          if ((heard && now - lastLoud > 1200) || now - started > 25000) { try { recorder.stop(); } catch { /* already stopped */ } }
        }, 120);
      }
    } catch { /* without level monitoring the take stops from the mic button */ }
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
      if (final.trim()) { recNetFailures = 0; listening = false; paintMic(); submitText(final); }
    };
    recognition.onerror = (e) => {
      const code = e.error || '';
      listening = false;
      paintMic();
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        autoListen = false;
        statusEl.textContent = t('call.mic.error');
      } else if (code === 'network') {
        // Weak internet: keep trying to listen instead of giving up on the call.
        recNetFailures += 1;
        if (recNetFailures >= 5) { autoListen = false; statusEl.textContent = t('call.net.weak'); }
        else { statusEl.textContent = t('call.net.retry', { n: recNetFailures }); scheduleListening(1200 * recNetFailures); }
      } else {
        statusEl.textContent = code === 'no-speech' || code === 'aborted' || code === 'audio-capture' ? t('call.listening') : errText(code || 'INTERNAL');
        scheduleListening(500);
      }
    };
    recognition.onend = () => {
      listening = false;
      paintMic();
      if (!busy) { clearDraft(); scheduleListening(recNetFailures ? 1200 * recNetFailures : 300); } // silence ended this turn: listen again
    };
    try { recognition.start(); } catch {
      listening = false;
      paintMic();
      listenStartFailures += 1;
      if (listenStartFailures >= 3) { autoListen = false; statusEl.textContent = t('call.mic.error'); }
      else scheduleListening(600);
      return;
    }
    listenStartFailures = 0;
    listening = true;
    paintMic();
    paintListening();
    statusEl.textContent = t('call.listening');
  }

  async function toggleMic() {
    if (busy && !listening) {
      // Barge-in: cut the current voice off and listen to the new question.
      interruptTurn();
      busy = false;
      paintMic();
      resetPanels();
      autoListen = true;
      statusEl.textContent = t('call.listening');
      scheduleListening(120);
      return;
    }
    if (listening || recognition || recorder?.state === 'recording') {
      autoListen = false;
      stopListening();
      statusEl.textContent = t('call.active');
      return;
    }
    autoListen = true;
    await startListening();
  }

  const textInput = h('textarea.call-text-input', {
    placeholder: t('call.type.placeholder'), rows: 2, hidden: true,
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submitText(textInput.value); } },
  });
  const sendBtn = h('button.btn.call-send', { type: 'button', hidden: true, onclick: () => submitText(textInput.value) }, icon('send'));

  const micBtn = h('button.ctrl-btn', { type: 'button', onclick: toggleMic, title: t('call.mic'), 'aria-label': t('call.mic') }, icon('mic'));
  const pauseBtn = h('button.ctrl-btn', { type: 'button', title: t('call.pauseVoice'), 'aria-label': t('call.pauseVoice') }, icon('pause'));
  paintPauseBtn = () => {
    pauseBtn.replaceChildren(icon(voicePaused ? 'play' : 'pause'));
    pauseBtn.classList.toggle('active', voicePaused);
    const label = voicePaused ? t('call.resumeVoice') : t('call.pauseVoice');
    pauseBtn.title = label;
    pauseBtn.setAttribute('aria-label', label);
  };
  pauseBtn.addEventListener('click', () => {
    voicePaused = !voicePaused;
    if (voicePaused) { try { currentAudio?.pause(); } catch { /* nothing playing */ } }
    else if (currentAudio?.paused) { currentAudio.play().catch(() => {}); }
    paintPauseBtn();
  });
  const camBtn = h('button.ctrl-btn', { type: 'button', title: t('call.camera'), 'aria-label': t('call.camera') }, icon('video'));
  camBtn.addEventListener('click', async () => {
    if (camStream) {
      camStream.getTracks().forEach((tr) => tr.stop());
      camStream = null;
      userVideo.srcObject = null;
      userVideo.hidden = true;
      userIcon.hidden = false;
      camBtn.classList.remove('active');
      camBtn.replaceChildren(icon('video'));
      return;
    }
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 } }, audio: false });
      userVideo.srcObject = camStream;
      userVideo.hidden = false;
      userIcon.hidden = true;
      camBtn.classList.add('active');
      camBtn.replaceChildren(icon('video-off'));
    } catch (e) {
      console.error('Camera failed:', e);
      statusEl.textContent = t('call.camera.error');
    }
  });
  const capBtn = h('button.ctrl-btn active', { type: 'button', title: t('call.captions'), 'aria-label': t('call.captions') }, icon('captions'));
  capBtn.addEventListener('click', () => {
    transcriptEl.hidden = !transcriptEl.hidden;
    capBtn.classList.toggle('active', !transcriptEl.hidden);
  });
  const textBtn = h('button.ctrl-btn', { type: 'button', title: t('call.text'), 'aria-label': t('call.text'), onclick: () => { textInput.hidden = !textInput.hidden; sendBtn.hidden = textInput.hidden; if (!textInput.hidden) textInput.focus(); } }, icon('message'));
  const endBtn = h('button.ctrl-btn.end', { type: 'button', onclick: endCall, title: t('call.end'), 'aria-label': t('call.end') }, icon('phone-off'));

  const el = h('div.call-overlay',
    h('div.call-header', h('h2', t('call.title')), h('span.call-mode-chip', t(`call.mode.${mode}`)), h('button.call-close', { type: 'button', onclick: endCall, 'aria-label': t('call.end') }, icon('x'))),
    userPanel,
    grid,
    transcriptEl,
    h('div.call-text-bar', textInput, sendBtn),
    h('div.call-controls',
      h('div.controls-left', h('span.call-info', statusEl, timerEl, netEl)),
      h('div.controls-center', micBtn, pauseBtn, camBtn, capBtn, textBtn, endBtn)));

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
    autoListen = false;
    turnToken += 1;
    clearTimeout(restartTimer); restartTimer = null;
    clearInterval(timer);
    window.removeEventListener('online', onNetChange);
    window.removeEventListener('offline', onNetChange);
    navigator.connection?.removeEventListener?.('change', onNetChange);
    stopListening();
    stopStream();
    camStream?.getTracks().forEach((tr) => tr.stop());
    camStream = null;
    try { currentAudio?.pause(); } catch { /* nothing playing */ }
    audioStop?.();
    audioStop = null;
    currentAudio = null;
    speakChain = Promise.resolve();
    statusEl.textContent = t('call.ended');
    if (saveHistory) {
      appendHistory(storage(), {
        at: startedAt || Date.now(), endedAt: Date.now(),
        seconds: startedAt ? Math.round((Date.now() - startedAt) / 1000) : 0,
        mode, members: members.map((m) => nameOf(m) || m.id), lines: transcriptLines.slice(),
      });
      toast(t('call.saved'));
    }
    onClose?.();
  }

  function start() {
    if (!startedAt) startTimer();
    statusEl.textContent = t('call.active');
    resetPanels();
    autoListen = true;
    void startListening(); // hands-free: the call starts listening straight away
  }

  return { el, start, close: endCall };
}

// Before a call begins, the user picks up to four models by their custom icons
// and alias names (never real model or provider names), a dialogue mode, and
// whether this call's text record may be saved on this device. Fewer than four
// is fine: an unavailable model is shown as such, never replaced by a fake one.
export function pickCallSetup(members = []) {
  return new Promise((resolve) => {
    const pool = (members || []).slice();
    let mode = 'normal';
    const chosen = new Set(pool.filter(memberAvailable).slice(0, MAX_CALL_MEMBERS).map((m) => m.id));

    const targetSel = h('select.call-setup-target-sel');
    const targetWrap = h('label.call-setup-target', { hidden: true }, `${t('call.setup.target')} `, targetSel);
    const countEl = h('p.call-setup-count');
    const hintEl = h('p.call-setup-hint', { hidden: true }, t('call.setup.need2'));
    const startBtn = h('button.btn.primary', { type: 'button' }, t('call.setup.start'));
    const saveBox = h('input', { type: 'checkbox' });

    const selectedList = () => pool.filter((m) => chosen.has(m.id));
    function refresh() {
      countEl.textContent = t('call.setup.count', { n: chosen.size });
      const need2 = mode !== 'specific' && chosen.size < 2;
      hintEl.hidden = !need2;
      startBtn.disabled = chosen.size < 1 || need2;
      targetWrap.hidden = mode !== 'specific';
      const before = targetSel.value;
      targetSel.replaceChildren(...selectedList().map((m) => h('option', { value: m.id }, nameOf(m))));
      if (selectedList().some((m) => m.id === before)) targetSel.value = before;
    }

    const rows = pool.map((m) => {
      const ready = memberAvailable(m);
      const box = h('input', {
        type: 'checkbox', checked: chosen.has(m.id),
        onchange: () => {
          if (box.checked && chosen.size >= MAX_CALL_MEMBERS) { box.checked = false; return; }
          if (box.checked) chosen.add(m.id); else chosen.delete(m.id);
          refresh();
        },
      });
      return h('label.call-setup-row',
        box,
        h('span.call-setup-avatar', avatar(m)),
        h('span.call-setup-meta',
          h('span.call-setup-name', nameOf(m)),
          h('span.call-setup-avail', { class: ready ? 'on' : 'off' }, ready ? t('call.setup.available') : t('call.setup.unavailable'))));
    });

    const modeRows = ['normal', 'roundrobin', 'specific', 'discussion'].map((k) =>
      h('label.call-setup-mode',
        h('input', { type: 'radio', name: 'call-mode', checked: k === 'normal', onchange: () => { mode = k; refresh(); } }),
        h('span', t(`call.mode.${k}`))));

    const historyEl = h('div.call-setup-history');
    const clearBtn = h('button.btn.quiet', { type: 'button' }, t('call.history.clear'));
    const stamp = (rec) => {
      const d = new Date(rec.at || Date.now());
      const secs = Math.max(0, Number(rec.seconds) || 0);
      const dur = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
      return `${d.toLocaleString(lang() === 'ar' ? 'ar' : 'en')} \u00b7 ${(rec.members || []).join('، ')} \u00b7 ${dur}`;
    };
    function renderHistory() {
      const list = loadHistory(storage());
      clearBtn.hidden = !list.length;
      historyEl.replaceChildren(...(list.length
        ? list.map((rec, i) => h('div.call-history-row',
          h('span', stamp(rec)),
          h('button.btn.quiet.icon-only', {
            type: 'button', 'aria-label': t('act.delete'), title: t('act.delete'),
            onclick: () => { deleteHistory(storage(), i); renderHistory(); },
          }, icon('trash'))))
        : [h('p.muted', t('call.history.empty'))]));
    }
    clearBtn.addEventListener('click', () => { clearHistory(storage()); renderHistory(); });

    const wrap = h('div.call-setup-wrap',
      h('div.call-setup', { role: 'dialog', 'aria-modal': 'true', 'aria-label': t('call.setup.title') },
        h('div.call-setup-head', h('h2', t('call.setup.title')), h('button.call-close', { type: 'button', 'aria-label': t('act.cancel') }, icon('x'))),
        h('p.muted', t('call.setup.choose')), countEl,
        h('div.call-setup-rows', rows),
        h('h3', t('call.setup.mode')), h('div.call-setup-modes', modeRows), targetWrap, hintEl,
        h('label.call-setup-save', saveBox, h('span', t('call.setup.save'))),
        h('h3', t('call.history.title')), historyEl, clearBtn,
        h('div.call-setup-foot', h('button.btn.quiet', { type: 'button' }, t('act.cancel')), startBtn)));
    const close = (value) => { wrap.remove(); resolve(value); };
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(null); });
    wrap.querySelector('.call-setup-head .call-close')?.addEventListener('click', () => close(null));
    wrap.querySelector('.call-setup-foot .btn.quiet')?.addEventListener('click', () => close(null));
    startBtn.addEventListener('click', () => {
      const sel = selectedList();
      if (!sel.length) return;
      close({ members: sel, mode, targetId: targetSel.value || sel[0].id, saveHistory: saveBox.checked });
    });
    document.body.appendChild(wrap);
    refresh();
    renderHistory();
    startBtn.focus?.();
  });
}
