// Smart call view for Work mode - managed by the chair, with sequential member speaking
import { avatar, h, icon, nameOf, rich } from '../ui.js';
import { get, post } from '../api.js';
import { t } from '../i18n.js';

// Member panel states
const STATES = {
  READY: 'ready',
  LISTENING: 'listening',
  THINKING: 'thinking',
  SPEAKING: 'speaking',
  WAITING: 'waiting',
  DONE: 'done',
  ERROR: 'error',
};

export function callView({ taskId, members, onStart, onClose }) {
  let callState = 'idle'; // idle, connecting, active, ended
  let sessionId = null;
  let currentSpeaker = null;
  let speakerQueue = [];
  let audioQueue = [];
  let isPlaying = false;
  let micActive = false;
  let mediaRecorder = null;
  let audioChunks = [];
  let callStartTime = null;
  let timerInterval = null;
  let callLog = []; // transcript of the call

  // State for each member panel
  const memberStates = new Map();
  for (const m of members) {
    memberStates.set(m.id, { state: STATES.READY, text: '' });
  }

  // ---- Build the UI ----
  const timerEl = h('span.call-timer', '00:00');
  const statusEl = h('span.call-status', '');

  // Member panels (2x2 grid)
  const panels = new Map();
  const grid = h('div.call-grid');
  for (const m of members) {
    const panel = buildMemberPanel(m);
    panels.set(m.id, panel);
    grid.appendChild(panel.el);
  }

  // Control bar
  const micBtn = h('button.ctrl-btn', { type: 'button', onclick: toggleMic, title: t('call.mic') }, icon('mic'));
  const camBtn = h('button.ctrl-btn.disabled', { type: 'button', title: t('call.camera') }, icon('eye'));
  const screenBtn = h('button.ctrl-btn.disabled', { type: 'button', title: t('call.screen') }, icon('external'));
  const textBtn = h('button.ctrl-btn', { type: 'button', onclick: toggleTextInput, title: t('call.text') }, icon('message'));
  const endBtn = h('button.ctrl-btn.end', { type: 'button', onclick: endCall, title: t('call.end') }, icon('phone-off'));

  const controlBar = h('div.call-controls',
    h('div.controls-left',
      h('span.call-info', statusEl, timerEl)
    ),
    h('div.controls-center',
      micBtn, camBtn, screenBtn, textBtn, endBtn
    ),
    h('div.controls-right')
  );

  // Text input area (hidden by default)
  const textInput = h('textarea.call-text-input', {
    placeholder: t('call.type.placeholder'),
    rows: 2,
    hidden: true,
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendTextInput(); } }
  });
  const sendTextBtn = h('button.btn.call-send', { type: 'button', onclick: sendTextInput, hidden: true }, icon('send'));
  const textBar = h('div.call-text-bar', textInput, sendTextBtn);

  // Transcript area
  const transcriptEl = h('div.call-transcript');

  // Main container
  const el = h('div.call-overlay',
    h('div.call-header',
      h('h2', t('call.title')),
      h('button.call-close', { type: 'button', onclick: endCall }, icon('x'))
    ),
    grid,
    transcriptEl,
    textBar,
    controlBar
  );

  // ---- Functions ----

  function buildMemberPanel(member) {
    const stateBadge = h('span.member-state', '');
    const textBubble = h('div.member-text', { hidden: true });
    const waveform = h('div.member-waveform');
    const nameEl = h('span.member-name', nameOf(member));
    const avatarEl = avatar(member);

    const el = h('div.member-panel', { 'data-member': member.id },
      h('div.panel-avatar', avatarEl),
      h('div.panel-info',
        nameEl,
        stateBadge
      ),
      waveform,
      textBubble
    );

    return { el, stateBadge, textBubble, waveform, nameEl };
  }

  function setMemberState(memberId, state, text = '') {
    const ms = memberStates.get(memberId);
    if (!ms) return;
    ms.state = state;
    if (text) ms.text = text;

    const panel = panels.get(memberId);
    if (!panel) return;

    // Update state badge
    panel.stateBadge.className = `member-state state-${state}`;
    panel.stateBadge.textContent = t(`call.state.${state}`);

    // Update panel class
    panel.el.className = `member-panel state-${state}`;

    // Show/hide text bubble
    if (state === STATES.SPEAKING && text) {
      panel.textBubble.hidden = false;
      panel.textBubble.textContent = text;
    } else if (state !== STATES.SPEAKING) {
      panel.textBubble.hidden = true;
    }

    // Waveform animation
    if (state === STATES.SPEAKING) {
      startWaveform(panel.waveform);
    } else {
      stopWaveform(panel.waveform);
    }
  }

  function startWaveform(el) {
    el.className = 'member-waveform active';
    if (!el.children.length) {
      for (let i = 0; i < 5; i++) {
        el.appendChild(h('span.wave-bar'));
      }
    }
  }

  function stopWaveform(el) {
    el.className = 'member-waveform';
  }

  function startTimer() {
    callStartTime = Date.now();
    timerInterval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - callStartTime) / 1000);
      const mins = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const secs = String(elapsed % 60).padStart(2, '0');
      timerEl.textContent = `${mins}:${secs}`;
    }, 1000);
  }

  function stopTimer() {
    if (timerInterval) clearInterval(timerInterval);
  }

  function addTranscript(speaker, text) {
    const entry = h('div.transcript-entry',
      h('span.transcript-speaker', nameOf(speaker)),
      h('p.transcript-text', text)
    );
    transcriptEl.appendChild(entry);
    transcriptEl.scrollTop = transcriptEl.scrollHeight;
    callLog.push({ speaker: speaker.id, text, at: Date.now() });
  }

  // ---- Call flow ----

  async function startCall(userInput) {
    callState = 'connecting';
    statusEl.textContent = t('call.connecting');
    el.classList.add('connecting');

    try {
      // Set all members to waiting
      for (const m of members) {
        setMemberState(m.id, STATES.WAITING);
      }

      // Start the call session
      const result = await post('/work/call/start', {
        taskId,
        input: userInput,
      });

      if (!result.ok) throw new Error(result.error || 'CALL_FAILED');

      sessionId = result.sessionId;
      callState = 'active';
      statusEl.textContent = t('call.active');
      el.classList.remove('connecting');
      el.classList.add('active');
      startTimer();

      // Process speakers in order
      speakerQueue = result.speakers || [];
      await processSpeakers();

    } catch (err) {
      console.error('Call start failed:', err);
      callState = 'ended';
      statusEl.textContent = t('call.error');
      el.classList.remove('connecting');
      el.classList.add('error');
    }
  }

  async function processSpeakers() {
    if (callState !== 'active') return;

    for (const speaker of speakerQueue) {
      if (callState !== 'active') break;

      // Set current speaker to thinking
      setMemberState(speaker.memberId, STATES.THINKING);

      try {
        // Get this speaker's response + audio
        const response = await post('/work/call/speak', {
          sessionId,
          memberId: speaker.memberId,
          order: speaker.order,
        });

        if (callState !== 'active') break;

        if (response.ok && response.audio) {
          // Mark as speaking
          setMemberState(speaker.memberId, STATES.SPEAKING, response.text);
          addTranscript(speaker, response.text);

          // Play audio
          await playAudio(response.audio);

          // Mark as done
          setMemberState(speaker.memberId, STATES.DONE);
        } else if (response.ok && response.text) {
          // Text only, no audio
          setMemberState(speaker.memberId, STATES.SPEAKING, response.text);
          addTranscript(speaker, response.text);
          await wait(2000); // Give time to read
          setMemberState(speaker.memberId, STATES.DONE);
        }
      } catch (err) {
        console.error('Speaker failed:', speaker, err);
        setMemberState(speaker.memberId, STATES.ERROR);
      }
    }

    // All speakers done - get chair summary
    if (callState === 'active') {
      await getChairSummary();
    }
  }

  async function getChairSummary() {
    const chair = members.find((m) => m.is_chair);
    if (!chair) return;

    setMemberState(chair.id, STATES.THINKING);

    try {
      const result = await post('/work/call/summary', { sessionId });
      if (result.ok && result.text) {
        setMemberState(chair.id, STATES.SPEAKING, result.text);
        addTranscript(chair, result.text);

        if (result.audio) {
          await playAudio(result.audio);
        } else {
          await wait(3000);
        }

        setMemberState(chair.id, STATES.DONE);
      }
    } catch (err) {
      console.error('Summary failed:', err);
      setMemberState(chair.id, STATES.ERROR);
    }

    // Call complete - allow user to continue or end
    callState = 'idle';
    statusEl.textContent = t('call.complete');
  }

  async function playAudio(audioSrc) {
    return new Promise((resolve, reject) => {
      const audio = new Audio(audioSrc);
      audio.onended = resolve;
      audio.onerror = reject;
      audio.play().catch(reject);
    });
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // ---- Controls ----

  async function toggleMic() {
    if (micActive) {
      stopRecording();
    } else {
      await startRecording();
    }
  }

  async function startRecording() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });

      mediaRecorder = new MediaRecorder(stream);
      audioChunks = [];

      mediaRecorder.ondataavailable = (e) => audioChunks.push(e.data);
      mediaRecorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunks, { type: 'audio/webm' });
        await processUserAudio(blob);
      };

      mediaRecorder.start();
      micActive = true;
      micBtn.classList.add('active');
      micBtn.innerHTML = icon('mic');

      // Set chair to listening
      const chair = members.find((m) => m.is_chair);
      if (chair) setMemberState(chair.id, STATES.LISTENING);
      statusEl.textContent = t('call.listening');

    } catch (err) {
      console.error('Mic failed:', err);
      statusEl.textContent = t('call.mic.error');
    }
  }

  function stopRecording() {
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }
    micActive = false;
    micBtn.classList.remove('active');
    statusEl.textContent = t('call.processing');
  }

  async function processUserAudio(blob) {
    const reader = new FileReader();
    const audioBase64 = await new Promise((resolve, reject) => {
      reader.onloadend = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });

    try {
      const result = await post('/work/call/user-input', {
        sessionId,
        audio: audioBase64,
      });

      if (result.ok && result.text) {
        // User message received, start next round
        addTranscript({ name_ar: 'المستخدم', name_en: 'User' }, result.text);
        speakerQueue = result.nextSpeakers || [];
        if (speakerQueue.length > 0) {
          callState = 'active';
          await processSpeakers();
        }
      }
    } catch (err) {
      console.error('User audio processing failed:', err);
    }
  }

  function toggleTextInput() {
    textInput.hidden = !textInput.hidden;
    sendTextBtn.hidden = textInput.hidden;
    if (!textInput.hidden) textInput.focus();
  }

  async function sendTextInput() {
    const text = textInput.value.trim();
    if (!text) return;

    textInput.value = '';
    addTranscript({ name_ar: 'المستخدم', name_en: 'User' }, text);

    try {
      const result = await post('/work/call/user-input', {
        sessionId,
        text,
      });

      if (result.ok) {
        speakerQueue = result.nextSpeakers || [];
        if (speakerQueue.length > 0) {
          callState = 'active';
          await processSpeakers();
        }
      }
    } catch (err) {
      console.error('Text input failed:', err);
    }
  }

  function endCall() {
    callState = 'ended';
    stopTimer();
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      mediaRecorder.stop();
    }

    // Cleanup
    el.classList.add('ended');
    statusEl.textContent = t('call.ended');

    // Save call log to the task
    if (sessionId) {
      post('/work/call/end', { sessionId, log: callLog }).catch(() => {});
    }

    // Close after a brief moment
    setTimeout(() => {
      if (onClose) onClose();
    }, 1500);
  }

  // ---- Start ----
  return {
    el,
    start: startCall,
    end: endCall,
  };
}
