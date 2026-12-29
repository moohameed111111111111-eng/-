import { act, arrange, autoDir, avatar, copyButton, dirOf, errText, fmt, h, icon, link, menu, nameOf, note, rich, said, saveText, toast } from '../ui.js';
import { get, post } from '../api.js';
import { t } from '../i18n.js';
import { by, statusTag } from './common.js';
import { codePanel } from './providers.js';
import { runView } from './run.js';

// ---- new: export chat to Markdown ----
function chatMarkdown(v) {
  const chair = v.members.find((m) => m.is_chair);
  const lines = [`# ${v.title}`, '', `> ${nameOf(chair) || v.title} · ${new Date(v.items[0]?.created_at || Date.now()).toLocaleDateString()}`, ''];
  for (const m of v.items) {
    if (m.type === 'user') {
      lines.push(`## 👤 ${t('ch.label')}`, '', m.content);
      if (m.attachments?.length) {
        lines.push('', `_${m.attachments.length} ${t('ch.attach')}_`);
        for (const f of m.attachments) lines.push(`- 📎 ${f.name}`);
      }
      lines.push('');
    }
    else if (m.type === 'chair') lines.push(`## 🤖 ${nameOf(m)}`, '', m.content, '');
    else if (m.type === 'meeting') lines.push(`## 🏛️ ${t('rn.council')}`, '', `_${t(m.kind === 'work' ? 'rn.work' : 'rn.debate')}_`, '');
  }
  return lines.join('\n');
}
function exportChat(v) {
  const md = chatMarkdown(v);
  const safe = (v.title || 'council').replace(/[^a-z0-9\u0600-\u06FF]+/gi, '-').slice(0, 40);
  saveText(`${safe}.md`, md, 'text/markdown');
  toast(t('export.done'));
}

// How a message is answered: by the whole council, by the chair with a plan to divide, or by the chair alone.
const WAYS = { chat: 'message', work: 'chair' };
const drafts = new Map(); // what was typed but not sent, per conversation
let newWay = 'chat'; let newAi = null;
const mouse = () => matchMedia('(pointer: fine)').matches;

// The box at the bottom of every conversation. Every answer comes from a connected model; when none can answer, the line below says why.
// ai is the one model picked to answer: { id, name, blocker }. Without it the chair answers.
function composer({ key, est, way, ai = null, fix = true, send, stop, refreshSide = () => {} }) {
  let how = way; let busy = false;
  let attachments = []; // attached files for work mode
  const alone = () => how === 'chat' && !!ai;
  const live = () => (alone() ? !ai.blocker : est.ready >= (how === 'chat' ? 1 : est.needed));
  const why = () => {
    const { code, until } = alone() ? { code: ai.blocker, until: ai.until } : est.reason || {};
    if (est.ready && !alone()) return t('off.two', { n: est.ready });
    if (/^QUOTA/.test(code) && until) return t('off.quota', { at: fmt.dateTime(until) });
    return code && code !== 'NO_KEY' ? errText(code) : t('off.none');
  };
  const err = h('p.err', { id: 'say-err', hidden: true, role: 'alert' });
  const fail = (text) => { err.textContent = text; err.hidden = false; };
  const box = autoDir(h('textarea', {
    id: 'say', rows: 1, maxlength: 8000, 'aria-describedby': 'say-err', value: drafts.get(key) || '',
    oninput: () => { drafts.set(key, box.value); err.hidden = true; grow(); },
    onkeydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && mouse()) { e.preventDefault(); if (!busy) form.requestSubmit(); } },
  }));
  const grow = () => { if (CSS.supports('field-sizing', 'content')) return; box.style.height = 'auto'; box.style.height = `${Math.min(box.scrollHeight, innerHeight * 0.4)}px`; };
  const sendButton = h('button.send', { type: 'submit', 'aria-label': t('ch.send'), title: t('ch.send') }, icon('send'));
  const stopButton = h('button.send.halt', { type: 'button', hidden: true, 'aria-label': t('ch.stop'), title: t('ch.stop'), onclick: act(() => stop()) }, icon('stop'));
  
  // File attachment for work mode
  const fileInput = h('input', { type: 'file', accept: '.txt,.md,.csv,.json,.xml,.html,.css,.js,.py,.java,.c,.cpp,.go,.rs,.php,.rb,.sql,.sh,.yml,.yaml,.ini,.tsv', multiple: true, hidden: true, onchange: async () => {
    const files = Array.from(fileInput.files || []);
    for (const file of files) {
      if (file.size > 2000000) { fail(t('ch.file.big')); return; }
      if (attachments.length >= 5) { fail(t('ch.file.max')); return; }
      const content = await file.text();
      attachments.push({ name: file.name, content, type: file.type });
    }
    fileInput.value = '';
    paintAttachments();
  }});
  const attachButton = h('button.attach-btn', { type: 'button', 'aria-label': t('ch.attach'), title: t('ch.attach'), onclick: () => fileInput.click() }, icon('plus'));
  
  // Image generation button
  const imageButton = h('button.attach-btn', { 
    type: 'button', 
    'aria-label': t('ch.image'), 
    title: t('ch.image'), 
    onclick: () => openImageDialog() 
  }, icon('image'));

  // Voice call button - like ChatGPT Voice Mode
  let callActive = false;
  let callStream = null;
  let callAudioContext = null;
  let callAnalyser = null;
  let callMediaRecorder = null;
  let callChunks = [];
  let callListening = false;
  let callSpeaking = false;
  let callSilenceTimer = null;
  
  const voiceButton = h('button.attach-btn.voice-btn', { 
    type: 'button', 
    'aria-label': t('ch.voice.start'), 
    title: t('ch.voice.start'),
    onclick: () => toggleVoiceCall(),
  }, icon('phone'));
  
  const attachList = h('div.attach-list');
  const paintAttachments = () => {
    attachList.replaceChildren(...attachments.map((f, i) => h('span.attach-item', h('span', f.name), h('button', { type: 'button', onclick: () => { attachments.splice(i, 1); paintAttachments(); } }, '×'))));
    attachList.style.display = how === 'work' && attachments.length ? 'flex' : 'none';
  };
  const updateAttachVisibility = () => { 
    attachButton.style.display = how === 'work' ? '' : 'none'; 
    attachList.style.display = how === 'work' && attachments.length ? 'flex' : 'none'; 
  };
  attachList.style.display = 'none';
  
  const form = h('form.composer', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const text = box.value.trim();
      if (busy) return;
      if (text.length < 2 && !attachments.length) { fail(errText('TEXT_REQUIRED')); box.focus(); return; }
      sendButton.disabled = true;
      try {
        const payload = { text, how: how === 'work' ? 'task' : how, ...(how === 'chat' ? { ai: alone() ? ai.id : null } : {}) };
        if (how === 'work' && attachments.length) payload.attachments = attachments;
        await send(payload);
        drafts.delete(key); box.value = ''; attachments = []; paintAttachments(); box.dispatchEvent(new Event('input')); drafts.delete(key);
      } catch (x) { if (x.code === 'NOT_ENOUGH_CONNECTED') { est = await get('/estimate').catch(() => est); } fail(x.code === 'NOT_ENOUGH_CONNECTED' && !live() ? t('off.unsent') : errText(x)); } finally { sendButton.disabled = false; }
    },
  }, h('label.sr', { for: 'say' }, t('ch.label')), box, attachList, h('div.composer-row', attachButton, imageButton, voiceButton, fileInput, h('span.grow'), sendButton, stopButton));

  // Show attach button only in work mode
  updateAttachVisibility();

  // Image generation dialog
  async function openImageDialog() {
    const prompt = box.value.trim();
    if (!prompt) {
      fail(t('ch.image.prompt'));
      return;
    }
    
    busy = true;
    sendButton.disabled = true;
    imageButton.disabled = true;
    
    try {
      // Use Cloudflare FLUX model for image generation
      const result = await post('/images/generate', {
        provider: 'cloudflare',
        model: '@cf/black-forest-labs/flux-2-klein-9b',
        prompt: prompt,
        width: 1024,
        height: 1024,
      });
      
      if (result.ok && result.image) {
        // Display the generated image
        const img = h('img.generated-image', { 
          src: result.image, 
          alt: prompt,
          style: 'max-width: 100%; margin: 10px 0; border-radius: 8px;'
        });
        
        // Add download button
        const downloadBtn = h('button.btn.small', {
          onclick: () => {
            const a = h('a', { href: result.image, download: `generated-${Date.now()}.png` });
            a.click();
          }
        }, t('ch.image.download'));
        
        // Insert image after the composer
        const container = form.parentNode;
        container.insertBefore(h('div.image-result', img, downloadBtn), form.nextSibling);
        
        // Clear the prompt
        box.value = '';
        drafts.delete(key);
      }
    } catch (err) {
      fail(errText(err.code || 'IMAGE_FAILED'));
    } finally {
      busy = false;
      sendButton.disabled = false;
      imageButton.disabled = false;
    }
  }


  // Voice Call functions - like ChatGPT Voice Mode
  async function toggleVoiceCall() {
    if (callActive) {
      endVoiceCall();
    } else {
      await startVoiceCall();
    }
  }

  async function startVoiceCall() {
    if (busy || callActive) return;
    
    console.log('Starting voice call...');
    
    // Check if browser supports microphone
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      console.error('Browser does not support getUserMedia');
      console.log('navigator.mediaDevices:', navigator.mediaDevices);
      fail('المتصفح لا يدعم الميكروفون');
      return;
    }
    
    console.log('Browser supports getUserMedia, requesting permission...');
    
    try {
      // Get microphone access
      console.log('Calling getUserMedia...');
      callStream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        } 
      });
      console.log('Microphone access granted!', callStream);
      
      // Setup audio analysis for voice detection
      callAudioContext = new AudioContext();
      callAnalyser = callAudioContext.createAnalyser();
      const source = callAudioContext.createMediaStreamSource(callStream);
      source.connect(callAnalyser);
      callAnalyser.fftSize = 256;
      
      callActive = true;
      voiceButton.classList.add('active');
      voiceButton.classList.remove('listening', 'processing', 'speaking');
      voiceButton.innerHTML = icon('phone-off');
      voiceButton.title = t('ch.voice.end');
      
      // Start listening loop
      startListeningLoop();
      
    } catch (err) {
      console.error('Voice call failed:', err);
      
      // Show specific error message based on error type
      let errorMsg = t('ch.voice.error');
      if (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError') {
        errorMsg = 'تم رفض إذن الميكروفون. يرجى السماح بالوصول من إعدادات المتصفح.';
      } else if (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError') {
        errorMsg = 'لم يتم العثور على ميكروفون. يرجى توصيل ميكروفون والمحاولة مرة أخرى.';
      } else if (err.name === 'NotReadableError' || err.name === 'TrackStartError') {
        errorMsg = 'لا يمكن الوصول إلى الميكروفون. قد يكون مستخدماً من تطبيق آخر.';
      }
      
      fail(errorMsg);
    }
  }

  function startListeningLoop() {
    if (!callActive) return;
    
    callListening = true;
    voiceButton.classList.add('listening');
    voiceButton.classList.remove('processing', 'speaking');
    
    // Start recording
    callMediaRecorder = new MediaRecorder(callStream);
    callChunks = [];
    
    callMediaRecorder.ondataavailable = (e) => {
      callChunks.push(e.data);
    };
    
    callMediaRecorder.onstop = async () => {
      if (!callActive) return;
      
      const audioBlob = new Blob(callChunks, { type: 'audio/webm' });
      callListening = false;
      
      // Process the audio
      voiceButton.classList.remove('listening');
      voiceButton.classList.add('processing');
      
      await processVoiceInput(audioBlob);
    };
    
    callMediaRecorder.start();
    
    // Monitor audio levels for silence detection
    monitorAudioLevels();
  }

  function monitorAudioLevels() {
    if (!callActive || !callListening) return;
    
    const dataArray = new Uint8Array(callAnalyser.frequencyBinCount);
    let silenceStart = null;
    const silenceThreshold = 15; // Adjust based on testing
    const silenceDuration = 1500; // 1.5 seconds of silence
    
    const check = () => {
      if (!callActive || !callListening) return;
      
      callAnalyser.getByteFrequencyData(dataArray);
      const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
      
      if (average < silenceThreshold) {
        if (!silenceStart) {
          silenceStart = Date.now();
        } else if (Date.now() - silenceStart > silenceDuration) {
          // Silence detected - stop recording
          callMediaRecorder.stop();
          return;
        }
      } else {
        silenceStart = null;
      }
      
      requestAnimationFrame(check);
    };
    
    check();
  }

  async function processVoiceInput(audioBlob) {
    if (!callActive) return;
    
    try {
      // Convert audio to base64
      const reader = new FileReader();
      const audioBase64 = await new Promise((resolve, reject) => {
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(audioBlob);
      });
      
      // Send to backend
      const result = await post('/voice/call', {
        audio: audioBase64,
        taskId: key === 'new' ? null : key,
      });
      
      if (!result.ok || !result.responses || result.responses.length === 0) {
        // No response, go back to listening
        startListeningLoop();
        return;
      }
      
      // Play all responses
      voiceButton.classList.remove('processing');
      voiceButton.classList.add('speaking');
      
      for (const response of result.responses) {
        if (response.audio && callActive) {
          await playVoiceAudio(response.audio);
        }
      }
      
      // Update UI if needed
      if (result.chatId && key === 'new') {
        await refreshSide();
      }
      
      // Go back to listening
      if (callActive) {
        startListeningLoop();
      }
      
    } catch (err) {
      console.error('Voice input processing failed:', err);
      if (callActive) {
        startListeningLoop();
      }
    }
  }

  async function playVoiceAudio(audioBase64) {
    return new Promise((resolve, reject) => {
      const audio = new Audio(audioBase64);
      audio.onended = resolve;
      audio.onerror = reject;
      audio.play().catch(reject);
    });
  }

  function endVoiceCall() {
    callActive = false;
    callListening = false;
    
    if (callMediaRecorder && callMediaRecorder.state !== 'inactive') {
      callMediaRecorder.stop();
    }
    
    if (callStream) {
      callStream.getTracks().forEach(track => track.stop());
      callStream = null;
    }
    
    if (callAudioContext) {
      callAudioContext.close();
      callAudioContext = null;
    }
    
    voiceButton.classList.remove('active', 'listening', 'processing', 'speaking');
    voiceButton.innerHTML = icon('phone');
    voiceButton.title = t('ch.voice.start');
  }
  function choose(k) { how = k; if (key === 'new') newWay = k; paint(); updateAttachVisibility(); box.focus(); }
  function paint() {
    box.placeholder = alone() ? t('way.ai.ph', { who: ai.name }) : t(`way.${how}.ph`);
  }
  paint();
  return {
    el: h('div.dock', err, form), box, grow,
    choose, use: (text, k) => { choose(k); box.value = text; box.dispatchEvent(new Event('input')); box.setSelectionRange(text.length, text.length); },
    setWay: (k) => { how = k; if (key === 'new') newWay = k; paint(); updateAttachVisibility(); box.placeholder = t(`way.${k}.ph`); },
    set: (k, on) => { if (k !== how) { how = k; paint(); updateAttachVisibility(); } busy = on; sendButton.hidden = on; stopButton.hidden = !on; },
    fail,
  };
}

// The empty screen: a greeting, the box, and one example of each way.
const findAi = async (id) => (id ? (await get('/ais')).flatMap((p) => p.models.map((m) => ({ ...m, blocker: p.blocker || m.blocker, until: p.until }))).find((m) => m.id === id) || null : null);

export async function start({ go, refreshSide, boot, query }) {
  const [est, picked] = await Promise.all([get('/estimate'), findAi(query.ai || newAi?.id)]);
  if (query.ai) { history.replaceState(null, '', '#/'); if (picked) newWay = 'chat'; }
  newAi = picked;
  const none = !boot.providers.some((p) => p.kind === 'chat' && p.hasKey); // nothing connected on this device yet
  const dock = composer({
    key: 'new', est, way: newWay, ai: newAi, fix: !none, refreshSide,
    send: async (message) => { const v = await post('/chats', message); refreshSide(); go(`#/c/${v.id}`); },
  });
  const seats = boot.members.filter((m) => m.enabled);

  // Simple Chat/Work tabs at the top
  const tabs = h('div.mode-tabs',
    Object.entries(WAYS).map(([k]) => h('button.mode-tab', {
      type: 'button',
      class: k === newWay ? 'active' : '',
      onclick: act(() => { newWay = k; dock.setWay(k); tabs.querySelectorAll('.mode-tab').forEach((b) => b.classList.remove('active')); tabs.querySelector(`[data-mode="${k}"]`).classList.add('active'); dock.box.focus(); }),
      'data-mode': k,
    }, icon(WAYS[k]), t(`way.${k}`))));

  return {
    title: t('chat.new'), kind: 'start', ready: () => { dock.grow(); if (mouse()) dock.box.focus(); },
    el: [
      h('div.greet',
        h('a.seats', { href: '#/members', 'aria-label': `${t('nav.members')}: ${seats.map(nameOf).join('، ')}` }, seats.map((m) => h('span.who', { class: `s-${m.role_key} ${m.blocker ? 'away' : ''}`, title: nameOf(m) }, avatar(m)))),
        h('h1', { tabindex: '-1' }, t('home.title'))),
      tabs,
      dock.el,
      none ? h('div.connect', boot.shared && codePanel(boot.shared.on, { go }), h('a.btn', { class: boot.shared ? '' : 'primary', href: '#/api' }, icon('api'), t('off.key')))
        : h('ul.ideas', { 'aria-label': t('ideas.label') }, Object.keys(WAYS).map((k) => h('li', h('button', { type: 'button', onclick: () => dock.use(t(`idea.${k}`), k) }, icon(WAYS[k]), h('span', h('b', t(`way.${k}`)), t(`idea.${k}`)))))),
    ],
  };
}

export default async function chat({ id, every, refreshSide, query }) {
  let [v, est, picked] = await Promise.all([get(`/chats/${id}`), get('/estimate'), findAi(query.ai)]); // eslint-disable-line prefer-const
  if (query.ai) history.replaceState(null, '', `#/c/${id}`);
  const wayNow = () => (picked ? 'chat' : nextWay(v));
  const log = h('div.chat-log', { role: 'log', 'aria-label': t('ch.log'), 'aria-live': 'off' });
  const live = h('p.sr', { role: 'status' });
  const nodes = new Map(); const runs = new Map();
  const seat = (role) => v.members.find((m) => m.role_key === role);
  let follow = true; let stopWatch = null;

  const take = (n) => { const was = v; v = n; draw(was); if (v.busy) watch(); };
  const say = async (message) => { follow = true; picked = null; take(await post(`/chats/${id}/say`, message)); refreshSide(); toEnd(); };
  const again = () => say({ text: '', how: v.kind === 'task' ? 'task' : 'chat' });

  const dock = composer({ key: id, est, way: wayNow(), ai: picked || await findAi(v.ai?.id), refreshSide, send: say, stop: async () => { take(await post(`/chats/${id}/stop`)); refreshSide(); } });
  const quick = h('button.btn', { type: 'button', onclick: act(() => say({ text: t('ch.now.text'), how: 'task' })) }, t('ch.now'));

  function planCard(m) {
    const p = m.plan;
    const newest = v.items.filter((x) => x.plan).at(-1)?.id === m.id;
    return h('section.plan', { 'aria-label': t('ch.plan') },
      h('h3', t('ch.plan')),
      h('dl.brief', p.goal && [h('dt', t('ch.goal')), h('dd', p.goal)], p.deliverable && [h('dt', t('ch.deliver')), h('dd', p.deliverable)],
        p.facts.length > 0 && [h('dt', t('ch.facts')), h('dd', h('ul.dots', p.facts.map((x) => h('li', x))))]),
      h('ol.orders', p.parts.map((x, i) => h('li', { class: `s-${x.to}` }, h('span.who', avatar(seat(x.to))),
        h('div', h('b', `${i + 1}. ${x.title}`), h('p.small', h('span.name', nameOf(seat(x.to))), x.needs.length > 0 && h('span.muted', ` · ${t('ch.after', { n: x.needs.join('، ') })}`)),
          h('details', h('summary', t('ch.detail')), h('div.more', h('p', x.instructions), x.output && h('p.muted', `${t('ch.output')}: ${x.output}`))))))),
      m.run && m.run.status !== 'failed' ? h('p.row.muted.small', statusTag(m.run.status))
        : !newest ? h('p.muted.small', t('ch.old'))
          : !v.busy && h('div.row', h('button.btn.primary', { type: 'button', onclick: act(async () => { await post(`/tasks/${id}/chair/start`); follow = true; take(await get(`/chats/${id}`)); refreshSide(); toEnd(); }) }, icon('play'), t('ch.start')), h('span.muted.small', t('ch.change'))));
  }

  function chairSays(m) {
    return h('article.speech', { class: `s-${m.role_key}`, ...dirOf(v.language) }, h('span.who', avatar(m)),
      h('div', by(m, h('span', h('b', said(nameOf(m))))), rich(m.content),
        m.plan ? planCard(m) : h('footer.tools', copyButton(() => m.content))));
  }

  function node(m) {
    if (m.type === 'meeting') {
      if (runs.has(m.id)) runs.get(m.id).update(m, { still: !follow });
      else runs.set(m.id, runView(m, { onchange: async () => { follow = true; take(await get(`/chats/${id}`)); refreshSide(); } }));
      return runs.get(m.id).el;
    }
    // A plan's button depends on what came after it, so that message is built again when this changes.
    const key = m.plan ? `${m.id} ${m.run?.status} ${!!v.busy} ${v.items.filter((x) => x.plan).at(-1)?.id === m.id}` : m.id;
    const timeEl = m.created_at ? h('span.msg-time', fmt.time(m.created_at)) : null;
    if (nodes.get(m.id)?.key !== key) nodes.set(m.id, { key, el: m.type === 'user' ? h('div.mine', { dir: 'auto' }, h('p', m.content), m.attachments?.length ? h('div.mine-files', m.attachments.map((f) => h('span.mine-file', '📎 ', f.name))) : null, timeEl) : chairSays(m) });
    return nodes.get(m.id).el;
  }

  function tail() {
    if (v.busy?.kind === 'chair') {
      const m = v.members.find((x) => x.id === v.busy.member_id);
      const chair = v.members.find((x) => x.is_chair);
      return h('div.speech.pending', { class: `s-${v.busy.ai ? 'ai' : m?.role_key}` }, h('span.who', v.busy.ai ? icon('bot') : avatar(chair)), h('p.state.busy', v.busy.until ? t('rm.waiting', { at: fmt.time(v.busy.until) }) : t('ch.writing', { who: v.busy.ai || (m ? nameOf(m) : nameOf(chair)) })));
    }
    if (v.busy) return null;
    if (v.draft) return note('', 'alert', t('ch.draft'), h('div.row', Object.keys(WAYS).map((k) => h('button.btn', { type: 'button', onclick: act(() => say({ text: '', how: k })) }, icon(WAYS[k]), t(`way.${k}`)))));
    if (v.items.at(-1).type !== 'user') return null;
    const stopped = v.error === 'STOPPED_BY_USER';
    return note(v.error && !stopped ? 'bad' : 'warn', 'alert', stopped ? t('ch.stopped') : t('ch.failed', { why: v.error ? errText(v.error) : t('ch.cut') }),
      h('div.row', h('button.btn', { type: 'button', onclick: act(again) }, icon('refresh'), t('act.retry')), v.error && !stopped && (v.ai && v.kind === 'chat' ? link(`#/ais?chat=${id}`, t('ch.pick.ai')) : link('#/members', t('ch.pick')))));
  }

  function draw(was) {
    const last = v.items.at(-1);
    arrange(log, [...v.items.map(node), tail(), v.kind === 'task' && !v.busy && last.type === 'chair' && !v.items.some((m) => m.plan) && h('div.row', quick)]);
    if (was && (was.items.length !== v.items.length || !!was.busy !== !!v.busy)) dock.set(nextWay(v), !!v.busy); else if (!was) dock.set(wayNow(), !!v.busy);
    const speaker = v.busy?.kind === 'chair' && v.members.find((m) => m.id === v.busy.member_id);
    const run = v.busy?.kind === 'meeting' && v.items.find((m) => m.id === v.busy.id);
    const text = speaker || v.busy?.ai ? t('ch.writing', { who: v.busy.ai || nameOf(speaker) }) : run ? t(`sg.${run.stage}`) : was?.busy ? t('ch.ready') : '';
    if (live.textContent !== text) live.textContent = text;
  }

  // The page follows new text while the reader is at its end. A finished answer is shown from its first line.
  const scroller = document.scrollingElement;
  const toEnd = () => scrollTo(0, scroller.scrollHeight);
  const answerNode = () => { const last = v.items.at(-1); return last?.type === 'meeting' ? runs.get(last.id).answer : last?.type === 'chair' ? nodes.get(last.id).el : null; };
  const onScroll = () => { follow = scroller.scrollHeight - innerHeight - scrollY < 90; };

  function watch() {
    stopWatch?.();
    stopWatch = every(900, async () => {
      const n = await get(`/chats/${id}?rev=${v.rev}`);
      if (n.unchanged) return;
      const had = answerNode(); const was = follow;
      take(n);
      if (!v.busy) { stopWatch(); refreshSide(); }
      if (!was) return;
      const now = answerNode();
      if (now && now !== had) now.scrollIntoView({ block: 'start' }); else toEnd();
    });
  }
  draw();
  if (v.busy) watch();

  // ---- new: chat toolbar with export & pin ----
  const toolbar = h('div.chat-toolbar',
    h('div.tools-left', h('span.msg-time', icon('clock'), fmt.dateTime(v.items.at(-1)?.created_at || Date.now()))),
    h('div.tools-right',
      h('button.btn.quiet', { type: 'button', onclick: act(async () => exportChat(v)), title: t('act.export'), 'aria-label': t('act.export') }, icon('download'), h('span.sr', t('act.export')))));

  return {
    title: v.title, kind: 'chat', bar: [h('h1', { tabindex: '-1' }, said(v.title))],
    el: [toolbar, log, live, dock.el],
    ready: () => {
      dock.grow(); if (mouse()) dock.box.focus({ preventScroll: true });
      if (v.busy) toEnd(); else { const asked = v.items.findLast((m) => m.type === 'user'); if (v.items.length > 2) nodes.get(asked.id).el.scrollIntoView({ block: 'start' }); }
      addEventListener('scroll', onScroll, { passive: true });
    },
    leave: () => removeEventListener('scroll', onScroll),
  };
}

// After a debate or a finished task the natural next message goes to the chair alone. While a plan is being agreed it stays with the plan.
function nextWay(v) {
  const last = v.items.findLast((m) => m.type !== 'user');
  if (!last) return v.kind === 'task' ? 'work' : 'chat';
  return last.type === 'chair' && v.kind === 'task' ? 'work' : 'chat';
}

// Links from before 1.4.0 named a session, not a conversation.
export async function oldSession({ id }) { const m = await get(`/meetings/${id}`); location.replace(`#/c/${m.task_id}`); return { title: '', el: [] }; }
export async function oldTask({ id }) { location.replace(id ? `#/c/${id}` : '#/'); return { title: '', el: [] }; }
