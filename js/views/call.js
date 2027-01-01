// Voice call inside a conversation: speak, the whole council answers in the same chat,
// and every member's reply is spoken back in that member's own server-side Aura voice.
// Replies are never spoken with the browser voice. The microphone listens hands-free: it
// starts on its own, pauses while the council replies, then listens again all by itself.
// Input uses browser speech recognition when available, otherwise recorded audio (with
// automatic silence detection) is transcribed by the server.
import { avatar, errText, h, icon, nameOf, toast } from '../ui.js';
import { get, post } from '../api.js';
import { lang, t } from '../i18n.js';
import { buildCharacter } from '../character.js';
import { CharacterBrain } from '../character-engine.js';
import { appendHistory, buildPlan, chunkSpoken, cleanSpoken, clearHistory, deleteHistory, detectSpokenLang, edgeVoiceFor, loadHistory, memberAvailable, recognitionLangChain, speechEntries, sttRoute, MAX_CALL_MEMBERS } from '../call-logic.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const storage = () => { try { return globalThis.localStorage; } catch { return null; } };

export function callView({ taskId, getTaskId = null, members = [], initialView = null, sendText, onClose, councilCall = true, mode = 'normal', targetId = null, saveHistory = false, callLang = 'auto', onInterrupt = null }) {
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
  let edgeDead = false; // Edge TTS failed once in this call: device voices from then on (no repeated dead air per reply)
  let camStream = null;
  let forceRecorder = false; // browser recognition kept failing: stay on server transcription
  let langChain = recognitionLangChain(callLang, lang());
  let stopPromise = Promise.resolve(); // server-side stop fired by an interruption
  let currentUtterance = null;
  let bargeStream = null; let bargeCtx = null; let bargeTimer = null; let bargeLoudMs = 0; let speakingSince = 0;
  // Measured turn timings (ms), shown honestly in the call bar: hearing the
  // user (STT), waiting for the first answer (brain), first voice audio.
  let listenStartedAt = 0; let firstInterimAt = 0; let sendStartedAt = 0; let lastSttMs = null;
  let turnT = { stt: null, brain: null, voice: null };
  let lastHeard = ''; let recError = false;
  try {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
      window.speechSynthesis.addEventListener?.('voiceschanged', () => { try { window.speechSynthesis.getVoices(); } catch { /* voices ready */ } }, { once: true });
    }
  } catch { /* device voice unavailable */ }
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
  const latencyEl = h('span.call-latency');
  const fmtSecs = (ms) => (ms == null ? '—' : (Math.max(0, ms) / 1000).toFixed(1));
  function paintLatency() { if (turnT.stt != null || turnT.brain != null || turnT.voice != null) latencyEl.textContent = t('call.timing', { a: fmtSecs(turnT.stt), b: fmtSecs(turnT.brain), c: fmtSecs(turnT.voice) }); }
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
  // Living characters: each panel gets a rigged figure + its own brain.
  // The brain reads every line (user, self, others) and drives the rig.
  const driveRig = (p) => { if (p?.rig && p?.brain) p.rig.applyBrain(p.brain.snapshot()); };
  const showEmoji = (p, emoji) => {
    if (!p?.emojiEl || !emoji) return;
    p.emojiEl.textContent = emoji;
    p.emojiEl.hidden = false;
    p.emojiEl.classList.remove('show');
    void p.emojiEl.offsetWidth; // restart the pop animation
    p.emojiEl.classList.add('show');
    clearTimeout(p.emojiTimer);
    p.emojiTimer = setTimeout(() => { p.emojiEl.classList.remove('show'); p.emojiEl.hidden = true; }, 2600);
  };
  for (const m of members) {
    const state = memberAvailable(m) ? 'waiting' : 'disconnected';
    const badge = h('span.member-state', t(`call.state.${state}`));
    const bubble = h('div.member-text', { hidden: true });
    const rig = buildCharacter(m, { emotion: state === 'disconnected' ? 'sadness' : 'calm' });
    const brain = new CharacterBrain(m);
    if (state === 'disconnected') brain.say('sadness', 0.4, 60000);
    const emojiEl = h('span.call-emoji', { 'aria-hidden': 'true', hidden: true });
    const el = h('div.member-panel', { 'data-member': m.id },
      h('div.panel-avatar', rig.wrap),
      h('div.panel-info', h('span.member-name', nameOf(m)), badge),
      bubble, emojiEl);
    const entry = { el, badge, bubble, rig, brain, emojiEl, emojiTimer: null };
    panels.set(m.id, entry);
    driveRig(entry);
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
    // Drive the living character from the same events the panel shows:
    // the speaker talks and emotes from their own words, everyone else
    // watches them and reacts (mildly, by priority) to the content.
    if (p.rig && p.brain) {
      if (state === 'speaking') {
        p.brain.setTalking(true);
        p.brain.observe(text || '', { from: 'self', strength: 1 });
        driveRig(p);
        const myIdx = members.findIndex((m) => m.id === memberId);
        for (const [oid, op] of panels) {
          if (oid === memberId || !op.rig || !op.brain) continue;
          const od = op.brain.observe(text || '', { from: 'other', strength: 0.55 });
          op.brain.setTalking(false);
          driveRig(op);
          if (od.emoji) showEmoji(op, od.emoji);
          const oi = members.findIndex((m) => m.id === oid);
          op.rig.lookAt(Math.sign(myIdx - oi) || 0);
        }
      } else {
        p.brain.setTalking(false);
        if (state === 'thinking') p.brain.say('thinking', 0.65, 6000);
        else if (state === 'listening') p.brain.say('curiosity', 0.45, 5000);
        else if (state === 'disconnected') p.brain.say('sadness', 0.4, 60000);
        else p.brain.tick();
        driveRig(p);
        if (state === 'waiting') p.rig.lookAt(null);
      }
    }
  };
  const resetPanels = () => {
    userPanel.className = 'call-user-strip';
    userBadge.className = 'member-state state-waiting';
    userBadge.textContent = t('call.state.waiting');
    for (const m of members) setPanel(m.id, memberAvailable(m) ? 'waiting' : 'disconnected');
  };
  const paintListening = () => {
    listenStartedAt = Date.now(); firstInterimAt = 0; lastHeard = ''; recError = false;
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
    // The user's own lines land on every character: expressions, outfits
    // for topics, and occasionally a selective emoji reaction bubble.
    if (mine) {
      for (const p of panels.values()) {
        if (!p.brain) continue;
        const d = p.brain.observe(text, { from: 'user', strength: 1 });
        p.brain.setTalking(false);
        driveRig(p);
        if (d.emoji) showEmoji(p, d.emoji);
      }
    }
  };

  // Barge-in: stop the current voice at once, cancel everything queued for
  // this turn, and tell the server to abandon the generation behind it.
  function interruptTurn() {
    turnToken += 1;
    voicePaused = false;
    paintPauseBtn?.();
    stopBargeMonitor();
    try { window.speechSynthesis?.cancel(); } catch { /* no device voice */ }
    currentUtterance = null;
    try { currentAudio?.pause(); } catch { /* nothing playing */ }
    audioStop?.();
    audioStop = null;
    currentAudio = null;
    speakChain = Promise.resolve();
    try { stopPromise = Promise.resolve(onInterrupt?.()).catch(() => {}); } catch { stopPromise = Promise.resolve(); }
    return stopPromise;
  }

  function stopBargeMonitor() {
    if (bargeTimer) { clearInterval(bargeTimer); bargeTimer = null; }
    bargeStream?.getTracks().forEach((tr) => { try { tr.stop(); } catch { /* already stopped */ } });
    bargeStream = null;
    if (bargeCtx) { bargeCtx.close().catch(() => {}); bargeCtx = null; }
    bargeLoudMs = 0;
    paintMic();
  }

  // Voice-activity barge-in: while a model speaks, a separate echo-cancelled
  // microphone stream watches for sustained loud speech from the user. The
  // model's own voice through the speaker is why the bar is deliberately
  // high (RMS 0.09 for 400ms after a grace window) — a shout close to the
  // mic interrupts; room echo normally does not. The mic button still works.
  async function startBargeMonitor() {
    if (bargeStream || !open || !micReady || !navigator.mediaDevices?.getUserMedia) return;
    try {
      bargeStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch { bargeStream = null; return; }
    if (!open) { stopBargeMonitor(); return; }
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) { stopBargeMonitor(); return; }
      bargeCtx = new Ctx();
      const src = bargeCtx.createMediaStreamSource(bargeStream);
      const an = bargeCtx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      const data = new Uint8Array(an.frequencyBinCount);
      paintMic();
      bargeTimer = setInterval(() => {
        if (!open || !busy) return;
        an.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) { const n = (v - 128) / 128; sum += n * n; }
        const rms = Math.sqrt(sum / data.length);
        if (Date.now() - speakingSince < 700) { bargeLoudMs = 0; return; }
        if (rms > 0.09) {
          bargeLoudMs += 100;
          if (bargeLoudMs >= 400) { stopBargeMonitor(); bargeIn(); }
        } else bargeLoudMs = 0;
      }, 100);
    } catch { stopBargeMonitor(); }
  }

  function bargeIn() {
    interruptTurn();
    busy = false;
    paintMic();
    resetPanels();
    autoListen = true;
    statusEl.textContent = t('call.interrupted');
    scheduleListening(150);
  }

  // Device-voice TTS for Arabic/French replies: the server voices are English
  // only, so an Arabic reply read by them would be gibberish. Each member
  // keeps a distinct pitch (the two female voices higher, the male lower).
  async function speakDevice(text, member, replyLang, token, onStart = null) {
    if (!('speechSynthesis' in window)) return false;
    if (token !== turnToken || !open) return false;
    // Android Chrome often starts with an empty voice list and fills it in
    // asynchronously; speaking before the Arabic voice arrives is dropped
    // silently by the engine. Wait briefly for the list, then pick by lang.
    try {
      if (!window.speechSynthesis.getVoices().length) {
        await Promise.race([
          new Promise((res) => window.speechSynthesis.addEventListener?.('voiceschanged', res, { once: true })),
          wait(1200),
        ]);
      }
    } catch { /* fall through: the lang tag alone still guides engines */ }
    if (token !== turnToken || !open) return false;
    return new Promise((resolve) => {
      const u = new SpeechSynthesisUtterance(text);
      u.lang = replyLang === 'ar' ? (callLang === 'ar-MA' ? 'ar-MA' : 'ar-SA') : replyLang === 'fr' ? 'fr-FR' : 'en-US';
      try {
        const voices = window.speechSynthesis.getVoices();
        const v = voices.find((x) => x.lang?.toLowerCase() === u.lang.toLowerCase())
          || voices.find((x) => x.lang?.toLowerCase().startsWith(replyLang))
          || voices.find((x) => x.lang?.toLowerCase().startsWith(u.lang.split('-')[0]));
        if (v) u.voice = v;
      } catch { /* voices load async; the lang tag alone still guides engines */ }
      const voiceName = serverVoiceFor(member);
      u.pitch = member ? ((voiceName === 'asteria' || voiceName === 'luna') ? 1.15 : 0.85) : 1;
      u.rate = 1;
      currentUtterance = u;
      let settled = false;
      let started = false;
      let startTimer = null;
      let capTimer = null;
      const done = (v) => {
        if (settled) return;
        settled = true;
        if (startTimer) clearTimeout(startTimer);
        if (capTimer) clearTimeout(capTimer);
        if (currentUtterance === u) currentUtterance = null;
        resolve(v);
      };
      u.onstart = () => { started = true; onStart?.(); };
      u.onend = () => done(true);
      u.onerror = () => done(false);
      try { window.speechSynthesis.cancel(); } catch { /* start with an empty queue */ }
      try { window.speechSynthesis.speak(u); } catch { done(false); return; }
      if (voicePaused) { try { window.speechSynthesis.pause(); } catch { /* resume later */ } }
      // Some Android engines drop the utterance silently when its voices were
      // not loaded yet (no start/end/error events ever fire): fail fast so the
      // turn ends honestly instead of holding the call in dead air.
      const armStartCheck = () => {
        startTimer = setTimeout(() => {
          if (settled || started) return;
          if (voicePaused) { armStartCheck(); return; }
          try { window.speechSynthesis.cancel(); } catch { /* already gone */ }
          done(false);
        }, 2500);
      };
      armStartCheck();
      // If speech started but the end event is lost, finish after the
      // estimated speaking time instead of stalling the call.
      capTimer = setTimeout(() => { if (started) done(true); }, Math.min(45000, Math.max(8000, text.length * 110 + 4000)));
    });
  }

  let draftEl = null;
  const setDraft = (text) => {
    if (!draftEl) { draftEl = h('div.transcript-entry mine draft'); transcriptEl.append(draftEl); }
    draftEl.replaceChildren(h('span.transcript-speaker', t('ch.label')), h('p.transcript-text', text));
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
  };
  const clearDraft = () => { draftEl?.remove(); draftEl = null; };

  // Fetching a server voice clip is split from playing it so the NEXT chunk
  // can be synthesised while the current one plays. Synthesis is a network
  // round-trip (~hundreds of ms to seconds); serialising fetch→play→fetch
  // put that latency between every pair of sentences as dead air.
  async function fetchServerClip(text, member, token, edge = null, attempts = 3) {
    // On a weak connection the voice clip may not arrive first time: retry a few
    // times with backoff. The words stay in the transcript either way. Edge
    // calls pass attempts=1: their failures (service refused) are not fixed
    // by immediate retries, and the device voice should start at once.
    while (voicePaused && open && token === turnToken) await wait(150);
    if (!open || token !== turnToken) return null;
    for (let attempt = 1; attempt <= attempts && open && token === turnToken; attempt++) {
      try {
        // Edge voices are synthesised by the deployed server even when the
        // in-page core is active (the browser cannot run its transport):
        // `server: true` forces the /api route instead of the local core.
        const r = await post('/audio/speak', edge
          ? { provider: 'edge', model: edge.voice, text, rate: edge.rate, pitch: edge.pitch }
          : { provider: 'cloudflare', model: '@cf/deepgram/aura-2-en', text, speaker: serverVoiceFor(member) },
          { timeoutMs: 30000, ...(edge ? { server: true } : {}) });
        if (!r.audio) { const e = new Error('no audio'); e.status = 0; e.code = 'NETWORK'; throw e; }
        return r.audio;
      } catch (e) {
        if (!open || token !== turnToken || attempt === attempts || !isTransient(e)) return null;
        statusEl.textContent = t('call.net.retry', { n: attempt });
        await wait(Math.min(800 * 2 ** (attempt - 1), 4000));
      }
    }
    return null;
  }

  async function playServerClip(audio, token, onStart = null) {
    while (voicePaused && open && token === turnToken) await wait(150);
    if (!open || token !== turnToken) return false;
    try {
      await new Promise((resolve, reject) => {
        const a = new Audio(audio);
        currentAudio = a;
        const done = (fn) => (value) => { if (currentAudio === a) currentAudio = null; if (audioStop === finish) audioStop = null; fn(value); };
        const finish = done(resolve);
        audioStop = finish; // interruptTurn() resolves playback immediately
        a.onended = done(resolve);
        a.onerror = done(reject);
        onStart?.(); // first-audio moment: synthesis latency ends here
        a.play().catch(done(reject));
        if (voicePaused) { try { a.pause(); } catch { /* not playing yet */ } }
      });
      return true;
    } catch { return false; }
  }

  function speakText(text, member) {
    const clean = cleanSpoken(text, spokenCap());
    if (!clean) return Promise.resolve();
    const token = turnToken;
    const replyLang = detectSpokenLang(clean);
    speakChain = speakChain.then(async () => {
      if (!open || token !== turnToken) return;
      if (member) setPanel(member.id, 'speaking', clean);
      void startBargeMonitor();
      // Sentence-chunked playback, pipelined: the first sentence is
      // synthesised and spoken while the NEXT sentence is already being
      // synthesised in the background, so synthesis latency hides under
      // playback instead of sitting between sentences as dead air.
      // `edgeDead` lives on the call, not the reply: once Edge has failed,
      // later replies go straight to the device voice instead of paying
      // the same failed round-trip (and dead air) every single time.
      const chunks = chunkSpoken(clean);
      const modeOf = () => (replyLang === 'en' ? 'aura' : (edgeDead ? 'device' : 'edge'));
      const beginFetch = (i) => {
        const mode = modeOf();
        if (mode === 'device' || i >= chunks.length) return null;
        const edge = mode === 'edge' ? edgeVoiceFor({ voiceName: serverVoiceFor(member), lang: replyLang, callLang }) : null;
        return { mode, promise: fetchServerClip(chunks[i], member, token, edge, mode === 'edge' ? 1 : 3) };
      };
      let pending = beginFetch(0);
      for (let i = 0; i < chunks.length; i++) {
        if (!open || token !== turnToken) break;
        while (voicePaused && open && token === turnToken) await wait(120);
        if (!open || token !== turnToken) break;
        const chunkStart = Date.now();
        speakingSince = chunkStart;
        const markVoice = () => { if (turnT.voice == null) { turnT.voice = Date.now() - chunkStart; paintLatency(); } };
        const chunk = chunks[i];
        let played = false;
        if (pending) {
          const job = pending;
          const audio = await job.promise;
          if (audio && open && token === turnToken) {
            pending = beginFetch(i + 1); // next synthesis starts BEFORE this clip plays
            played = await playServerClip(audio, token, markVoice);
          }
          if (!played && open && token === turnToken) {
            if (job.mode === 'edge') { edgeDead = true; pending = null; }
            else if (!audio) pending = beginFetch(i + 1); // aura fetch failed: start the next fetch now, overlapping the device fallback below
            played = await speakDevice(chunk, member, replyLang, token, markVoice);
          }
        } else {
          played = await speakDevice(chunk, member, replyLang, token, markVoice);
          pending = beginFetch(i + 1);
        }
        markVoice();
        if (!played && open && token === turnToken) { statusEl.textContent = t('call.audioFailed'); break; }
      }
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

  // Entry selection lives in call-logic (speechEntries) so it is unit-testable;
  // here we only resolve each entry to its call panel member. Failed model
  // replies arrive as kind 'failed' entries: shown in the transcript with
  // their reason, never spoken, never silently dropped.
  function newSpeechEntries(view, attrMember = null, cut = -1) {
    const items = view?.items || [];
    return speechEntries(view, { known: knownIds, mode, cut }).map((e) => {
      const item = items[e.itemIndex];
      const member = e.kind === 'chair'
        ? (attrMember || speakerPanel(item)) // a one-model call attributes the reply to the chosen model, in its own voice
        : meetingMember(item, e.memberId);
      return { ...e, member };
    });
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
      const member = entry.member?.id ? (members.find((m) => m.id === entry.member.id) || entry.member) : entry.member;
      const who = nameOf(member) || speakerName(member || {});
      if (entry.kind === 'failed') {
        // The model was reached but its call failed: say so in the transcript
        // (with the reason, like the chat run view) instead of dead silence.
        addLine(who, t('rm.failed', { why: errText(entry.code || 'INTERNAL') }));
        if (member) setPanel(member.id, 'disconnected');
        continue;
      }
      const text = cleanSpoken(entry.text);
      if (!text) continue;
      if (turnT.brain == null && sendStartedAt) { turnT.brain = Date.now() - sendStartedAt; paintLatency(); }
      addLine(who, text);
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
    for (let i = 0; i < 600 && open && token === turnToken && view?.busy; i++) {
      await wait(1000); // was 1500ms: first-audio latency includes up to one poll interval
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
    if (busy) { interruptTurn(); await Promise.race([stopPromise, wait(2500)]); } // cut the voice short; never hang this turn on the stop request
    const token = ++turnToken;
    busy = true;
    stopListening();
    clearDraft();
    addLine(t('ch.label'), finalText, true);
    statusEl.textContent = t('call.processing');
    resetPanels();
    turnT = { stt: lastSttMs, brain: null, voice: null }; lastSttMs = null; sendStartedAt = Date.now(); paintLatency();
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
        stopBargeMonitor();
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
    micBtn.classList.toggle('active', listening || !!bargeStream);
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
      if ((window.SpeechRecognition || window.webkitSpeechRecognition) && !forceRecorder) {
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
      statusEl.textContent = t('call.recognizing');
      try {
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const audio = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onloadend = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(blob);
        });
        const route = sttRoute(callLang, lang());
        const sttStart = Date.now();
        const r = await retryNet(() => post('/audio/transcribe', { provider: 'cloudflare', model: route.model, audio, language: route.language }, { timeoutMs: 30000 }), { attempts: 3, onRetry: (n) => { statusEl.textContent = t('call.net.retry', { n }); } });
        lastSttMs = Date.now() - sttStart;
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
        let minRms = Infinity; let thr = 0.025;
        recorderMonitor = setInterval(() => {
          if (recorder?.state !== 'recording') { cleanupRecorderMonitor(); return; }
          analyser.getByteTimeDomainData(data);
          let sum = 0; for (const v of data) { const n = (v - 128) / 128; sum += n * n; }
          const rms = Math.sqrt(sum / data.length);
          const now = Date.now();
          // Learn the room floor only from quiet samples in the first 400ms:
          // if the user starts speaking instantly, their voice must not raise
          // the floor and then never cross it. Then listen at 3x the floor.
          if (now - started < 400 && rms < 0.04) minRms = Math.min(minRms, rms);
          thr = Math.max(0.015, Math.min(0.06, (Number.isFinite(minRms) ? minRms : 0.006) * 3));
          if (rms > thr) { heard = true; lastLoud = now; }
          if ((heard && now - lastLoud > 1200) || now - started > 25000) { try { recorder.stop(); } catch { /* already stopped */ } }
        }, 120);
      }
    } catch { /* without level monitoring the take stops from the mic button */ }
  }

  function listenWithRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    recognition = new SR();
    recognition.lang = langChain[0] || ''; // chosen call language, with device-locale fallbacks
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = (e) => {
      let interim = ''; let final = ''; let heard = '';
      for (const r of e.results) { heard += r[0].transcript; if (r.isFinal) final += r[0].transcript; else interim += r[0].transcript; }
      lastHeard = heard;
      if (interim) {
        if (!firstInterimAt) firstInterimAt = Date.now();
        setDraft(interim);
        statusEl.textContent = t('call.recognizing');
      }
      if (final.trim()) {
        recNetFailures = 0;
        lastSttMs = firstInterimAt ? Date.now() - firstInterimAt : null;
        listening = false;
        paintMic();
        lastHeard = '';
        submitText(final);
      }
    };
    recognition.onerror = (e) => {
      const code = e.error || '';
      recError = true;
      listening = false;
      paintMic();
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        autoListen = false;
        statusEl.textContent = t('call.mic.error');
      } else if (code === 'language-not-supported') {
        if (langChain.length > 1) { langChain = langChain.slice(1); scheduleListening(500); }
        else { forceRecorder = true; statusEl.textContent = t('call.net.retry', { n: 1 }); scheduleListening(700); }
      } else if (code === 'network') {
        // Weak internet: keep trying, and after repeated recognition failures
        // switch to recording + server transcription instead of giving up.
        recNetFailures += 1;
        if (recNetFailures >= 3 && !forceRecorder) {
          forceRecorder = true;
          recNetFailures = 0;
          statusEl.textContent = t('call.net.retry', { n: 1 });
          scheduleListening(700);
        } else {
          statusEl.textContent = t('call.net.retry', { n: recNetFailures });
          scheduleListening(Math.min(1200 * recNetFailures, 5000));
        }
      } else {
        statusEl.textContent = code === 'no-speech' || code === 'aborted' || code === 'audio-capture' ? t('call.listening') : errText(code || 'INTERNAL');
        scheduleListening(500);
      }
    };
    recognition.onend = () => {
      listening = false;
      paintMic();
      if (!busy) {
        // Some engines end the session after a natural pause without ever
        // delivering a final result; submit what was heard instead of
        // silently discarding the whole utterance.
        if (!recError && lastHeard.trim()) { const heardText = lastHeard; lastHeard = ''; submitText(heardText); return; }
        clearDraft(); scheduleListening(recNetFailures ? Math.min(1200 * recNetFailures, 5000) : 300); // silence ended this turn: listen again
      }
    };
    try { recognition.start(); } catch {
      listening = false;
      paintMic();
      listenStartFailures += 1;
      if (listenStartFailures >= 3 && !forceRecorder) { forceRecorder = true; listenStartFailures = 0; scheduleListening(700); }
      else scheduleListening(Math.min(600 * listenStartFailures, 4000));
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
    if (voicePaused) {
      try { currentAudio?.pause(); } catch { /* nothing playing */ }
      try { window.speechSynthesis?.pause(); } catch { /* no device voice */ }
    } else {
      if (currentAudio?.paused) currentAudio.play().catch(() => {});
      try { window.speechSynthesis?.resume(); } catch { /* no device voice */ }
    }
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
      h('div.controls-left', h('span.call-info', statusEl, timerEl, netEl, latencyEl)),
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
    stopBargeMonitor();
    try { window.speechSynthesis?.cancel(); } catch { /* no device voice */ }
    currentUtterance = null;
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
    for (const p of panels.values()) {
      clearTimeout(p.emojiTimer);
      p.rig?.dispose();
    }
    onClose?.();
  }

  function start() {
    if (!startedAt) startTimer();
    statusEl.textContent = t('call.active');
    resetPanels();
    autoListen = true;
    // Warm the deployed serverless function now: Edge TTS (and server STT)
    // run there even in browser-host mode, and a cold start landing in the
    // middle of the first reply feels like seconds of dead air. Best effort.
    get('/bootstrap', { server: true }).catch(() => {});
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
    let savedLang = 'auto';
    try { savedLang = localStorage.getItem('council.callLang') || 'auto'; } catch { /* storage unavailable */ }
    const langSel = h('select.call-setup-lang',
      h('option', { value: 'auto' }, t('call.lang.auto')),
      h('option', { value: 'ar' }, t('call.lang.ar')),
      h('option', { value: 'ar-MA' }, t('call.lang.darija')),
      h('option', { value: 'en' }, t('call.lang.en')),
      h('option', { value: 'fr' }, t('call.lang.fr')));
    langSel.value = ['auto', 'ar', 'ar-MA', 'en', 'fr'].includes(savedLang) ? savedLang : 'auto';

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
        // An unavailable model stays visible (with its state) but cannot be
        // picked: selecting it used to pass the count checks and start a
        // call whose required voice could never answer.
        disabled: !ready,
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
        h('h3', t('call.setup.mode')), h('div.call-setup-modes', modeRows), targetWrap, h('label.call-setup-target', `${t('call.lang.label')} `, langSel), hintEl,
        h('label.call-setup-save', saveBox, h('span', t('call.setup.save'))),
        h('p.muted.small', t('call.lang.hint')),
        h('h3', t('call.history.title')), historyEl, clearBtn,
        h('div.call-setup-foot', h('button.btn.quiet', { type: 'button' }, t('act.cancel')), startBtn)));
    const close = (value) => { wrap.remove(); resolve(value); };
    wrap.addEventListener('click', (e) => { if (e.target === wrap) close(null); });
    wrap.querySelector('.call-setup-head .call-close')?.addEventListener('click', () => close(null));
    wrap.querySelector('.call-setup-foot .btn.quiet')?.addEventListener('click', () => close(null));
    startBtn.addEventListener('click', () => {
      const sel = selectedList();
      if (!sel.length) return;
      try { localStorage.setItem('council.callLang', langSel.value); } catch { /* memory only */ }
      close({ members: sel, mode, targetId: targetSel.value || sel[0].id, saveHistory: saveBox.checked, callLang: langSel.value });
    });
    document.body.appendChild(wrap);
    refresh();
    renderHistory();
    startBtn.focus?.();
  });
}
