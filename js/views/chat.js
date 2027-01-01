import { act, arrange, autoDir, avatar, copyButton, dirOf, errText, fmt, h, hostOf, icon, link, menu, nameOf, note, rich, said, saveText, toast } from '../ui.js';
import { get, post } from '../api.js';
import { isImageFile, readAnyFile } from '../read-file.js';
import { dbxDownload, openDropboxPicker } from '../dropbox-ui.js';
import { collectCreated, collectOutputs, dropboxPlanPanel, openLightbox, outputsSection, workContent } from '../work-files.js';
import { wantsWork } from '../intent.js';
import { agentCards, buildActivity, buildTimeline, chairSummary, meetingProgress } from '../work-center.js';
import { t } from '../i18n.js';
import { by, outcomeText, statusTag } from './common.js';
import { codePanel } from './providers.js';
import { runView } from './run.js';
import { buildCharacterHead } from '../character.js';
import { analyze, profileFor, selectEmoji } from '../character-engine.js';
import { reactionBar } from '../reactions.js';
import { createBrowser } from '../browser-widget.js';

// ---- new: export chat to Markdown ----
function chatMarkdown(v) {
  const chair = v.members.find((m) => m.is_chair);
  const lines = [`# ${v.title}`, '', `> ${nameOf(chair) || v.title} · ${new Date(v.items[0]?.created_at || Date.now()).toLocaleDateString()}`, ''];
  for (const m of v.items) {
    if (m.type === 'user') {
      lines.push(`## 👤 ${t('ch.label')}`, '', m.content);
      if (m.attachments?.length) {
        lines.push('', `_${m.attachments.length} ${t('ch.attach')}_`);
        for (const f of m.attachments) lines.push(`- 📎 ${f.name}${isImageFile(f) ? ' (image)' : ''}${f.size ? ` \u00b7 ${fmtSize(f.size)}` : ''}`);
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
let pendingWorkDraft = null; // a creation request moved from Chat to Work, with its attachments
let newWay = 'chat'; let newAi = null;
const mouse = () => matchMedia('(pointer: fine)').matches;

// Uploaded files have no size or count limit: images are shown as pictures,
// other files by name, type and size.
const fmtSize = (bytes) => {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
};
const fileKind = (f) => {
  const name = String(f?.name || '');
  const ext = name.split('.').pop()?.toUpperCase();
  if (ext && ext !== name.toUpperCase() && ext.length <= 5 && /^[A-Z0-9]+$/.test(ext)) return ext;
  const sub = String(f?.type || '').split('/')[1] || '';
  return (sub.length <= 6 ? sub : '').toUpperCase();
};

// The box at the bottom of every conversation. Every answer comes from a connected model; when none can answer, the line below says why.
// ai is the one model picked to answer: { id, name, blocker }. Without it the chair answers.
function composer({ key, est, way, ai = null, fix = true, send, stop, refreshSide = () => {}, onStartCall = null, callMembers = [], onRedirectWork = null }) {
  let how = way; let busy = false;
  // Coming from Chat with a creation request: land in Work with text and files ready.
  let preDraft = null;
  if (key === 'new' && pendingWorkDraft) { preDraft = pendingWorkDraft; pendingWorkDraft = null; how = 'work'; }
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
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: async () => {
    const files = Array.from(fileInput.files || []);
    fileInput.value = '';
    for (const file of files) {
      try {
        const r = await readAnyFile(file);
        attachments.push({ name: file.name, size: file.size, ...r });
      } catch { fail(t('call.error')); }
    }
    paintAttachments();
  }});
  // Work composer: one (+) button opens a small menu — images, one file, or several files.
  const attachMenu = h('div.attach-menu', { hidden: true },
    h('button', { type: 'button', onclick: () => pickFiles('image/*', true) }, icon('eye'), ' ', t('attach.images')),
    h('button', { type: 'button', onclick: () => pickFiles('', false) }, icon('clip'), ' ', t('attach.one')),
    h('button', { type: 'button', onclick: () => pickFiles('', true) }, icon('plus'), ' ', t('attach.many')),
    h('button', { type: 'button', onclick: () => pickDropbox() }, icon('dropbox'), ' ', t('attach.dropbox')));
  // Attach from the linked Dropbox account: pick in the account, download
  // through the server, then run the exact same reader as a local file.
  async function pickDropbox() {
    attachMenu.hidden = true;
    try {
      const en = await openDropboxPicker();
      if (!en) return;
      const dl = await dbxDownload(en.path);
      const bytes = Uint8Array.from(atob(dl.content), (c) => c.charCodeAt(0));
      const file = new File([bytes], dl.name || en.name);
      const r = await readAnyFile(file);
      attachments.push({ name: file.name, size: dl.size ?? bytes.length, ...r });
      paintAttachments();
    } catch (e) { fail(errText(e)); }
  }
  function pickFiles(accept, multiple) {
    fileInput.accept = accept;
    fileInput.multiple = multiple;
    attachMenu.hidden = true;
    fileInput.click();
  }
  const attachButton = h('button.attach-btn', { type: 'button', 'aria-label': t('ch.attach'), title: t('ch.attach'), onclick: () => { attachMenu.hidden = !attachMenu.hidden; } }, icon('plus'));
  const attachWrap = h('span.attach-wrap', attachButton, attachMenu);
  const closeAttachMenu = (e) => {
    if (!attachWrap.isConnected) { document.removeEventListener('click', closeAttachMenu); return; }
    if (!attachMenu.hidden && !attachWrap.contains(e.target)) attachMenu.hidden = true;
  };
  document.addEventListener('click', closeAttachMenu);
  
  // Image generation button
  const imageButton = h('button.attach-btn', { 
    type: 'button', 
    'aria-label': t('ch.image'), 
    title: t('ch.image'), 
    onclick: () => openImageDialog() 
  }, icon('image'));

  // Voice call button: a small round purple headphones button beside the send key,
  // shown in Chat only. Pressing it opens the call setup (models, mode, options).
  const workCallButton = h('button.call-btn', {
    type: 'button',
    'aria-label': t('ch.call'),
    title: t('ch.call'),
    onclick: () => { if (onStartCall) onStartCall(key); },
    style: { display: onStartCall ? '' : 'none' },
  }, icon('headphones'), h('span.sr', t('ch.call')));

  const attachList = h('div.attach-list');
  // Previews above the box, before anything is sent: image thumbnails in one
  // scrolling row (click to enlarge, × to remove) and small cards for files.
  const paintAttachments = () => {
    const images = attachments.filter(isImageFile);
    const files = attachments.filter((f) => !isImageFile(f));
    const remove = (f) => { const i = attachments.indexOf(f); if (i >= 0) { attachments.splice(i, 1); paintAttachments(); } };
    const imgItems = images.map((f) => ({ src: f.content, name: f.name }));
    attachList.replaceChildren(
      images.length ? h('div.attach-imgs', images.map((f, i) => h('span.attach-thumb-wrap',
        h('button.attach-thumb-btn', { type: 'button', 'aria-label': f.name, title: f.name, onclick: () => openLightbox(imgItems, i) },
          h('img.attach-thumb2', { src: f.content, alt: f.name })),
        h('button.attach-thumb-x', { type: 'button', 'aria-label': t('act.delete'), onclick: () => remove(f) }, '×')))) : null,
      files.length ? h('div.attach-files', files.map((f) => h('span.attach-file',
        h('span.attach-file-tile', String(f.name.split('.').pop() || '').slice(0, 4).toUpperCase()),
        h('span.attach-meta', h('span.attach-name', f.name), h('span.attach-sub', `${fileKind(f)}${f.size ? ` \u00b7 ${fmtSize(f.size)}` : ''}`)),
        h('button.attach-file-x', { type: 'button', 'aria-label': t('act.delete'), onclick: () => remove(f) }, '×')))) : null,
    );
    attachList.style.display = attachments.length ? 'flex' : 'none';
  };
  const updateAttachVisibility = () => {
    attachWrap.style.display = ''; // Chat analyses attachments too; Work creates with them
    attachMenu.hidden = true;
    attachList.style.display = attachments.length ? 'flex' : 'none';
    imageButton.style.display = how === 'work' ? '' : 'none'; // generating images is Work's job
    workCallButton.style.display = onStartCall && how === 'chat' ? '' : 'none'; // calls live in Chat only
  };
  attachList.style.display = 'none';
  
  const form = h('form.composer', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const text = box.value.trim();
      if (busy) return;
      if (text.length < 2 && !attachments.length) { fail(errText('TEXT_REQUIRED')); box.focus(); return; }
      // Chat is for talking and analysing attachments; creating a file, image or
      // project is Work. Move the request there with its text and attachments.
      if (how === 'chat' && wantsWork(text)) {
        pendingWorkDraft = { text, attachments: [...attachments] };
        toast(t('sep.redirected'));
        if (onRedirectWork) onRedirectWork();
        return;
      }
      sendButton.disabled = true;
      try {
        const payload = { text, how: how === 'work' ? 'task' : how, ...(how === 'chat' ? { ai: alone() ? ai.id : null } : {}) };
        if (attachments.length) payload.attachments = attachments;
        await send(payload);
        drafts.delete(key); box.value = ''; attachments = []; paintAttachments(); box.dispatchEvent(new Event('input')); drafts.delete(key);
      } catch (x) { if (x.code === 'NOT_ENOUGH_CONNECTED') { est = await get('/estimate').catch(() => est); } fail(x.code === 'NOT_ENOUGH_CONNECTED' && !live() ? t('off.unsent') : errText(x)); } finally { sendButton.disabled = false; }
    },
  }, h('label.sr', { for: 'say' }, t('ch.label')), box, attachList, h('div.composer-row', attachWrap, imageButton, workCallButton, fileInput, h('span.grow'), sendButton, stopButton));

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


  const choose = (k) => { how = k; if (key === 'new') newWay = k; paint(); updateAttachVisibility(); box.placeholder = t(`way.${k}.ph`); };
  function paint() {
    box.placeholder = alone() ? t('way.ai.ph', { who: ai.name }) : t(`way.${how}.ph`);
  }
  if (preDraft) {
    attachments = Array.isArray(preDraft.attachments) ? preDraft.attachments : [];
    box.value = preDraft.text || '';
    box.dispatchEvent(new Event('input'));
    paintAttachments();
  }
  paint();
  return {
    el: h('div.dock', err, form), box, grow,
    choose, use: (text, k) => { choose(k); box.value = text; box.dispatchEvent(new Event('input')); box.setSelectionRange(text.length, text.length); },
    setWay: (k) => { how = k; if (key === 'new') newWay = k; paint(); updateAttachVisibility(); box.placeholder = t(`way.${k}.ph`); },
    set: (k, on) => { if (k !== how) { how = k; paint(); updateAttachVisibility(); } busy = on; sendButton.hidden = on; stopButton.hidden = !on; },
    applyDraft: (d) => { if (!d) return; attachments = Array.isArray(d.attachments) ? d.attachments : []; box.value = d.text || ''; box.dispatchEvent(new Event('input')); paintAttachments(); updateAttachVisibility(); },
    fail,
  };
}


// The Work detail drawer: one sliding side panel for the whole page.
// Nothing navigates away when a card is tapped; the panel opens in place
// (full-width sheet on phones) and closes with its button, backdrop or Esc.
let wcDrawerState = null;
function ensureWorkDrawer() {
  if (wcDrawerState) return wcDrawerState;
  const body = h('div.wkc-drawer-body');
  const closeBtn = h('button.wkc-drawer-close', { type: 'button', 'aria-label': t('wkc.close'), title: t('wkc.close') }, icon('x'));
  const panel = h('aside.wkc-drawer', { role: 'dialog', 'aria-modal': 'true', 'aria-label': t('wkc.details') },
    h('div.wkc-drawer-head', h('b', t('wkc.details')), closeBtn), body);
  const wrap = h('div.wkc-backdrop', { hidden: true }, panel);
  document.body.append(wrap);
  wcDrawerState = { wrap, body, closeBtn, build: null, live: true };
  closeBtn.addEventListener('click', closeWorkDrawer);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) closeWorkDrawer(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeWorkDrawer(); });
  return wcDrawerState;
}
function openWorkDrawer(build, { live = true } = {}) {
  const d = ensureWorkDrawer();
  d.build = build; d.live = live;
  d.body.replaceChildren(...[].concat(build()));
  d.wrap.hidden = false;
  closeWorkDrawerFocus(d);
}
function closeWorkDrawerFocus(d) { try { d.closeBtn.focus(); } catch { /* panel still opens */ } }
function paintWorkDrawer() {
  const d = wcDrawerState;
  if (!d || d.wrap.hidden || !d.live || !d.build) return;
  d.body.replaceChildren(...[].concat(d.build()));
}
function closeWorkDrawer() { if (wcDrawerState) wcDrawerState.wrap.hidden = true; }

// The empty screen: a greeting, the box, and one example of each way.
// Auxiliary lookups degrade instead of blanking the page: a failed estimate
// or model list must never turn the home screen into the INTERNAL error
// card. The composer then simply reports nobody ready until a send retries.
const EMPTY_ESTIMATE = { members: [], ready: 0, needed: 2, reason: null, search: null, tight: [] };
const estimateOrEmpty = () => get('/estimate').catch(() => ({ ...EMPTY_ESTIMATE }));
const findAi = async (id) => {
  if (!id) return null;
  try {
    return (await get('/ais')).flatMap((p) => p.models.map((m) => ({ ...m, blocker: p.blocker || m.blocker, until: p.until }))).find((m) => m.id === id) || null;
  } catch { return null; }
};

export async function start({ go, refreshSide, boot, query }) {
  const [est, picked] = await Promise.all([estimateOrEmpty(), findAi(query.ai || newAi?.id)]);
  if (query.ai) { history.replaceState(null, '', '#/'); if (picked) newWay = 'chat'; }
  newAi = picked;
  // Check if any chat provider is available (via server proxy or local key)
  const none = !boot.providers.some((p) => p.kind === 'chat' && (p.hasKey || p.relayRequired));
  let homeCall = null; let homeTaskId = null; let homeView = null;
  const homeCallContainer = h('div.call-container');
  const dock = composer({
    key: 'new', est, way: newWay, ai: newAi, fix: !none, refreshSide, callMembers: boot.members,
    send: async (message) => { const v = await post('/chats', message); refreshSide(); go(`#/c/${v.id}`); },
    onRedirectWork: () => {
      newWay = 'work';
      dock.setWay('work');
      tabs.querySelectorAll('.mode-tab').forEach((b) => b.classList.toggle('active', b.dataset.mode === 'work'));
      const p = pendingWorkDraft; pendingWorkDraft = null;
      if (p) dock.applyDraft(p);
      dock.box.focus();
    },
    onStartCall: openHomeCall,
  });
  const seats = boot.members.filter((m) => m.enabled);

  async function openHomeCall() {
    if (homeCall) return;
    const { callView, pickCallSetup } = await import('./call.js');
    const setup = await pickCallSetup(seats);
    if (!setup) return;
    homeCall = callView({
      taskId: null,
      getTaskId: () => homeTaskId,
      members: setup.members,
      initialView: homeView,
      councilCall: true,
      mode: setup.mode,
      targetId: setup.targetId,
      saveHistory: setup.saveHistory,
      callLang: setup.callLang || 'auto',
      onInterrupt: () => (homeTaskId ? post(`/chats/${homeTaskId}/stop`).catch(() => {}) : undefined),
      sendText: async (text, opts = {}) => {
        const payload = { text, how: opts.how || 'debate', ...(opts.ai ? { ai: opts.ai } : {}), ...(opts.members?.length ? { members: opts.members } : {}) };
        const view = !homeTaskId ? await post('/chats', payload) : await post(`/chats/${homeTaskId}/say`, payload);
        if (!homeTaskId) homeTaskId = view.id;
        homeView = view;
        refreshSide();
        return view;
      },
      onClose: () => {
        homeCallContainer.innerHTML = ''; homeCall = null;
        // A one-model call leaves the conversation set to that model; hand it back.
        if (setup.mode === 'specific' && homeTaskId && homeView?.items?.at(-1)?.type === 'chair') post(`/chats/${homeTaskId}/say`, { text: '', how: 'chat', ai: null }).catch(() => {});
      },
    });
    homeCallContainer.appendChild(homeCall.el);
    homeCall.start();
  }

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
      homeCallContainer,
      h('div.row', { style: { justifyContent: 'center' } }, h('a.btn', { href: '#/browser' }, icon('globe'), t('br.open'))),
      none ? h('div.connect', boot.shared && codePanel(boot.shared.on, { go }), h('a.btn', { class: boot.shared ? '' : 'primary', href: '#/api' }, icon('api'), t('off.key')))
        : h('ul.ideas', { 'aria-label': t('ideas.label') }, Object.keys(WAYS).map((k) => h('li', h('button', { type: 'button', onclick: () => dock.use(t(`idea.${k}`), k) }, icon(WAYS[k]), h('span', h('b', t(`way.${k}`)), t(`idea.${k}`)))))),
    ],
  };
}

export default async function chat({ id, every, refreshSide, query }) {
  let [v, est, picked] = await Promise.all([get(`/chats/${id}`), estimateOrEmpty(), findAi(query.ai)]); // eslint-disable-line prefer-const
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

  // Call overlay state
  let callOverlay = null;
  let callContainer = null;

  const dock = composer({ key: id, est, way: wayNow(), ai: picked || await findAi(v.ai?.id), refreshSide, callMembers: v.members, send: say, stop: async () => { take(await post(`/chats/${id}/stop`)); refreshSide(); }, onRedirectWork: () => { newWay = 'work'; location.hash = '#/'; }, onStartCall: openCall });
  const quick = h('button.btn', { type: 'button', onclick: act(() => say({ text: t('ch.now.text'), how: 'task' })) }, t('ch.now'));

  // ---- Work browser panel: the council's browsing, live, beside the task ----
  // Hidden until the council actually browses (or the user opens it): the
  // chair's page fetches stream in as v.browsing steps while it works, and
  // the pages it read open as tabs here when the reply lands.
  const browserWidget = createBrowser({});
  const browseStepsEl = h('ol.wk-browse-steps', { hidden: true });
  let browsePanelOpen = false;
  let browseUserClosed = false;
  const seenBrowseUrls = new Set();
  function setBrowsePanel(open, byUser = false) {
    browsePanelOpen = open;
    browseUserClosed = open ? false : byUser;
    browserPanelEl.hidden = !open;
  }
  const browserPanelEl = h('section.wk-browser', { hidden: true, 'aria-label': t('br.panel') },
    h('div.wk-browser-head',
      h('b', icon('globe'), ' ', t('br.panel')),
      h('span.grow'),
      h('button.btn.quiet.square', { type: 'button', 'aria-label': t('br.expand'), title: t('br.expand'), onclick: () => browserPanelEl.classList.toggle('expanded') }, icon('expand')),
      h('button.btn.quiet.square', { type: 'button', 'aria-label': t('side.close'), title: t('side.close'), onclick: () => setBrowsePanel(false, true) }, icon('x'))),
    browseStepsEl,
    ...browserWidget.el);
  const browseStepLabel = (x) => (x.stage === 'search' ? t('br.step.search', { q: x.query || '' })
    : x.stage === 'fail' ? t('br.step.fail', { host: hostOf(x.url || '') })
    : x.stage === 'follow' ? t('br.step.follow', { title: x.title || hostOf(x.url || '') })
    : t('br.step.open', { title: x.title || hostOf(x.url || '') }));
  function syncBrowsePanel() {
    const steps = v.browsing || [];
    browseStepsEl.replaceChildren(...steps.map((x) => h('li', icon('globe'), ' ', h('bdi', browseStepLabel(x)))));
    browseStepsEl.hidden = !steps.length;
    if (steps.length && !browsePanelOpen && !browseUserClosed) setBrowsePanel(true);
    const lastChair = [...v.items].reverse().find((m) => m.type === 'chair' && m.browsed?.length);
    if (!lastChair) return;
    let opened = false;
    for (const pg of lastChair.browsed) {
      if (pg.failed || seenBrowseUrls.has(pg.url)) continue;
      seenBrowseUrls.add(pg.url);
      browserWidget.openNewTab(pg.url, { activate: !opened });
      opened = true;
    }
    if (opened && !browsePanelOpen && !browseUserClosed) setBrowsePanel(true);
  }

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
      dropboxPlanPanel(p.actions),
      m.run && m.run.status !== 'failed' ? h('p.row.muted.small', statusTag(m.run.status))
        : !newest ? h('p.muted.small', t('ch.old'))
          : !v.busy && h('div.row', h('button.btn.primary', { type: 'button', onclick: act(async () => { await post(`/tasks/${id}/chair/start`); follow = true; take(await get(`/chats/${id}`)); refreshSide(); toEnd(); }) }, icon('play'), t('ch.start')), h('span.muted.small', t('ch.change'))));
  }

  // The speaking member as a living head: its face/outfit come from the
  // context engine reading this very message (emotion + topic), and the
  // same analysis may earn the character's selective emoji reaction.
  const autoEmojiFor = (text, member) => {
    const profile = profileFor(member);
    const a = analyze(text || '', { profile });
    return selectEmoji(a.emotion, a.intensity, { profile, seed: text || '' });
  };

  function characterFor(m) {
    const profile = profileFor(m);
    const a = analyze(m.content || '', { profile });
    return {
      head: buildCharacterHead(m, {
        emotion: a.emotion === 'idle' ? 'calm' : a.emotion,
        intensity: a.intensity,
        outfit: a.topicScore >= 1.4 ? a.outfit : 'none',
      }),
      autoEmoji: selectEmoji(a.emotion, a.intensity, { profile, seed: m.content || '' }),
    };
  }

  function chairSays(m) {
    const ch = characterFor(m);
    return h('article.speech', { class: `s-${m.role_key}`, ...dirOf(v.language) }, h('span.who', ch.head),
      h('div', by(m, h('span', h('b', said(nameOf(m))))), rich(m.content),
        m.browsed?.length ? h('div.browsed', h('p.muted.small', icon('globe'), ' ', t('ch.browsed')),
          h('div.row', m.browsed.map((x) => link(`#/browser?url=${encodeURIComponent(x.url)}`, h('bdi', x.failed ? `${hostOf(x.url)} · ${t('br.failedOpen')}` : (x.title || hostOf(x.url))))))) : null,
        m.plan ? planCard(m) : h('footer.tools', copyButton(() => m.content), reactionBar({ msgKey: `${id}:${m.id}`, autoEmoji: ch.autoEmoji }))));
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
    if (nodes.get(m.id)?.key !== key) nodes.set(m.id, { key, el: m.type === 'user' ? h('div.mine', { dir: 'auto' }, h('p', m.content), m.attachments?.length ? h('div.mine-files', m.attachments.map((f) => isImageFile(f)
          ? h('figure.mine-img', h('img.mine-thumb', { src: f.content, alt: f.name, loading: 'lazy' }), h('figcaption', `${f.name}${f.size ? ` \u00b7 ${fmtSize(f.size)}` : ''}`))
          : h('span.mine-file', '📎 ', h('span.mine-fname', f.name), h('span.mine-fsub', `${fileKind(f)}${f.size ? ` \u00b7 ${fmtSize(f.size)}` : ''}`)))) : null, timeEl, reactionBar({ msgKey: `${id}:${m.id}`, autoEmoji: autoEmojiFor(m.content, v.members.find((x) => x.is_chair) || v.members[0]) })) : chairSays(m) });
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

  // ---- Work command center (task conversations only; Chat pages never see it) ----
  const isWorkPage = v.kind === 'task';
  const wcTopEl = isWorkPage ? h('div.wkc-top') : null;
  const wcCenterEl = isWorkPage ? h('section.wkc') : null;
  const latestMeeting = () => [...v.items].reverse().find((x) => x.type === 'meeting') || null;
  const wcChair = () => v.members.find((x) => x.is_chair) || v.members[0];
  const wcMemberOf = (m, mid) => (m?.members || []).find((x) => x.member_id === mid) || v.members.find((x) => x.id === mid) || null;
  const wcStatusText = (m) => {
    if (v.busy?.kind === 'meeting') return m ? t(`sg.${m.stage}`) : t('wkc.live');
    if (v.busy) { const sp = v.members.find((x) => x.id === v.busy.member_id); return t('ch.writing', { who: v.busy.ai || (sp ? nameOf(sp) : nameOf(wcChair())) }); }
    if (m) return t(`st.${m.status}`);
    if (v.error) return errText(v.error);
    return t('wkc.idle');
  };
  const wcPartTitle = (m, partId) => (m.parts || []).find((p) => p.id === partId)?.title || '';
  function wcEventText(e, m) {
    const who = e.member_id ? (nameOf(wcMemberOf(m, e.member_id)) || '') : '';
    const part = e.part_id ? wcPartTitle(m, e.part_id) : '';
    switch (e.kind) {
      case 'start': return t('wkc.ev.start', { who });
      case 'plan': return t('wkc.ev.plan', { who, n: e.n });
      case 'distribute': return t('wkc.ev.distribute', { who, part });
      case 'part_result': return t('wkc.ev.part_result', { who, part });
      case 'reply': return t('wkc.ev.reply', { who });
      case 'peer_review': return t('wkc.ev.peer_review', { who });
      case 'revision': return t('wkc.ev.revision', { who });
      case 'problem': return e.why ? t('wkc.ev.problem', { who, why: errText(e.why) }) : t('wkc.ev.problemPlain', { who });
      case 'objection': return t('wkc.ev.objection', { who, title: e.title });
      case 'retry': return t('wkc.ev.retry', { n: e.n });
      case 'decision': return t('wkc.ev.decision', { who, title: e.title });
      case 'result': return t('wkc.ev.result', { who, title: e.title });
      case 'delivered': return t('wkc.ev.delivered');
      case 'search': return t('wkc.ev.search', { n: e.n });
      default: return '';
    }
  }
  function wcEventRow(e, m) {
    const mem = e.member_id ? wcMemberOf(m, e.member_id) : null;
    const inner = [h('span.who', avatar(mem || wcChair())),
      h('div.wkc-ev-main', h('span.wkc-ev-text', wcEventText(e, m)), h('span.small.muted', e.at ? fmt.time(e.at) : ''))];
    if (['result', 'decision', 'part_result', 'reply'].includes(e.kind)) {
      return h('button.wkc-ev', { type: 'button', onclick: () => openWorkDrawer(() => wcEventDetail(e)) }, ...inner);
    }
    return h('div.wkc-ev', ...inner);
  }
  function wcEventDetail(e) {
    const m = latestMeeting();
    if (!m) return h('p.muted', t('wkc.nothing'));
    if (e.kind === 'decision') {
      const d = (m.decisions || []).find((x) => x.id === e.decision_id) || (m.decisions || []).find((x) => x.is_final);
      if (!d) return h('p.muted', t('wkc.nothing'));
      return [h('h3', d.title), d.summary && h('p', rich(d.summary, m.sources)),
        h('p.muted.small', outcomeText(d.outcome, d.votes || [])),
        (d.actions || []).length > 0 && h('div', h('b', t('dc.actions')), h('ol.todo', d.actions.map((a) => h('li', a.what))))];
    }
    const r = [...(m.work || []), ...(m.responses || [])].find((x) => x.id === e.reply_id);
    if (!r) return h('p.muted', t('wkc.nothing'));
    return [...workContent(r.content, { by: wcMemberOf(m, r.member_id), sources: m.sources }), e.kind === 'result' && outputsSection(r.content, { by: wcMemberOf(m, r.member_id) })];
  }
  function wcAgentDetail(mid) {
    const m = latestMeeting();
    const mem = wcMemberOf(m, mid) || v.members.find((x) => x.id === mid);
    if (!mem) return h('p.muted', t('wkc.nothing'));
    const card = m ? agentCards(m).find((c) => (c.member.member_id || c.member.id) === mid) : null;
    const partState = (st) => st === 'done' ? t('wk.done') : st === 'working' ? t('wk.doing') : t('wk.waiting');
    const reps = m ? (m.work || []).filter((r) => r.member_id === mid && r.status === 'ok').slice(-3) : [];
    const resps = m ? (m.responses || []).filter((r) => r.member_id === mid && r.status === 'ok').slice(-3) : [];
    return [
      h('div.wkc-detail-head', h('span.wkc-detail-avatar', avatar(mem)),
        h('div', h('b', nameOf(mem)),
          card && h('span.wkc-agent-state', { class: card.state }, t(`wkc.agent.${card.state}`)),
          !card && mem.blocker && h('span.wkc-agent-state unavailable', errText(mem.blocker)))),
      card?.currentPart && h('p', h('b', `${t('wkc.currentPart')}: `), card.currentPart.title, ` · ${partState(card.currentPart.status)}`),
      card?.lastAt ? h('p.small.muted', `${t('wkc.lastUpdate')}: ${fmt.time(card.lastAt)}`) : null,
      card && card.parts.length > 0 && h('div', h('h4', t('wkc.currentPart')), h('ul.wkc-detail-list', card.parts.map((p) => h('li', h('span', `${p.number}. ${p.title}`), h('span.muted.small', partState(p.status)))))),
      reps.length > 0 && h('div', h('h4', t('wkc.agentResults')), reps.map((r) => h('div.wkc-detail-box', r.data?.title && h('b', r.data.title), workContent(r.content, { by: mem, sources: m.sources })))),
      resps.length > 0 && h('div', h('h4', t('wkc.agentResults')), resps.map((r) => h('div.wkc-detail-box', h('p', r.data?.summary || r.content)))),
      !card && !reps.length && !resps.length && h('p.muted', t('wkc.nothing')),
    ];
  }
  function wcPhaseDetail(phase) {
    const m = latestMeeting();
    if (!m) return h('p.muted', t('wkc.nothing'));
    const events = buildActivity(m, 200).filter((e) => e.phase === phase);
    const out = [h('h3', t(`wkc.phase.${phase}`))];
    if (phase === 'final') {
      const sum = chairSummary(m);
      if (sum.finalDecision) out.push(h('div.wkc-detail-box', h('b', sum.finalDecision.title), sum.finalDecision.summary && h('p', sum.finalDecision.summary), h('p.muted.small', outcomeText(sum.finalDecision.outcome, []))));
      if (sum.resultTitle) out.push(h('p', h('b', sum.resultTitle)));
    }
    if (phase === 'review' && (m.objections || []).length) {
      out.push(h('div', h('h4', t('sg.objections')), h('ul.wkc-detail-list', m.objections.map((o) => h('li', h('span', `${nameOf(wcMemberOf(m, o.from_member_id))}: ${o.title}`), h('span.muted.small', o.status === 'unresolved' ? t('wkc.unresolved') : t('wkc.settled')))))));
    }
    if (phase === 'execution' && (m.parts || []).length) {
      out.push(h('div', h('h4', t('wkc.agents')), h('ul.wkc-detail-list', m.parts.map((p) => h('li', h('span', `${p.number}. ${p.title}`), h('span.muted.small', p.status === 'done' ? t('wk.done') : p.status === 'working' ? t('wk.doing') : t('wk.waiting')))))));
    }
    out.push(...(events.length ? events.map((e) => wcEventRow(e, m)) : [h('p.muted', t('wkc.nothing'))]));
    return out;
  }
  function wcHistoryDetail() {
    const box = h('div', h('p.muted', t('wkc.loading')));
    get('/chats').then((list) => {
      const rows = (list || []).filter((c) => c.kind === 'task');
      box.replaceChildren(...(rows.length
        ? rows.map((c) => h('a.wkc-history-row', { href: `#/c/${c.id}`, onclick: () => closeWorkDrawer() }, h('bdi', c.title || '—'), c.state && h('span.state', { class: c.state === 'busy' ? 'busy' : 'warn' }, t(`chat.${c.state}`))))
        : [h('p.muted', t('wkc.historyEmpty'))]));
    }).catch((e) => box.replaceChildren(note('bad', 'alert', errText(e))));
    return box;
  }
  function wcOutputsDetail() {
    const m = latestMeeting();
    if (!m || m.kind !== 'work') return h('p.muted', t('wkc.nothing'));
    const secs = (m.work || []).filter((r) => r.status === 'ok')
      .map((r) => outputsSection(r.content, { by: wcMemberOf(m, r.member_id) })).filter(Boolean);
    return secs.length ? secs : h('p.muted', t('wkc.nothing'));
  }
  function paintWorkTop() {
    if (!isWorkPage) return;
    const m = latestMeeting();
    const chair = wcChair();
    const halted = m && ['paused', 'interrupted', 'cancelled'].includes(m.status);
    const online = navigator.onLine !== false;
    const ready = Number(est?.ready) || 0;
    const connCls = online && ready ? 'on' : online ? 'warn' : 'off';
    const connText = !online ? t('call.net.offline') : ready ? t('wkc.connected') : t('wkc.limited', { n: ready });
    wcTopEl.replaceChildren(
      h('div.wkc-brand', avatar(chair),
        h('div.wkc-brand-meta', h('bdi.wkc-title', v.title || t('wkc.workspace')), h('span.wkc-status', wcStatusText(m)))),
      h('span.wkc-conn', { class: connCls }, h('i.wkc-dot'), connText),
      h('div.wkc-actions',
        h('button.btn.wkc-act', { type: 'button', onclick: () => { newWay = 'work'; location.hash = '#/'; } }, icon('compose'), h('span', t('wkc.newTask'))),
        h('button.btn.quiet.wkc-act', { type: 'button', onclick: () => openWorkDrawer(() => wcHistoryDetail(), { live: false }) }, icon('history'), h('span', t('wkc.history'))),
        link('#/settings', [icon('settings'), h('span', t('wkc.settings'))], 'btn quiet wkc-act'),
        v.busy ? h('button.btn.quiet.wkc-act danger', { type: 'button', onclick: act(async () => { take(await post(`/chats/${id}/stop`)); refreshSide(); }) }, icon('stop'), h('span', t('wkc.stopTask')))
          : halted ? h('button.btn.primary.wkc-act', { type: 'button', onclick: act(async () => { await post(`/meetings/${m.id}/resume`); take(await get(`/chats/${id}`)); refreshSide(); }) }, icon('play'), h('span', t('wk.resume')))
          : null));
  }
  function paintWorkCenter() {
    if (!isWorkPage) return;
    const m = latestMeeting();
    const chair = wcChair();
    const sum = m ? chairSummary(m) : { agentsTotal: v.members.filter((x) => x.enabled).length, agentsActive: v.members.filter((x) => x.enabled).length, doneParts: 0, totalParts: 0, finalDecision: null };
    const prog = m ? meetingProgress(m) : { percent: 0, done: 0, total: 0 };
    const cards = m ? agentCards(m) : v.members.filter((x) => x.enabled).map((x) => ({ member: { ...x, member_id: x.id }, state: 'idle', currentPart: null, parts: [], lastAt: 0 }));
    const createdAll = m?.kind === 'work' ? collectCreated(m.work, (mid) => wcMemberOf(m, mid)) : [];
    const imgCount = (m?.work || []).reduce((a, r) => a + collectOutputs(r.content).images.length, 0);
    const outputsCount = createdAll.length + imgCount;
    const events = m ? buildActivity(m) : [];
    const stat = (label, value) => h('span.wkc-stat', h('b', String(value)), h('span.muted.small', label));
    wcCenterEl.replaceChildren(
      h('div.wkc-hero',
        h('div.wkc-hero-main', h('span.wkc-hero-avatar', avatar(chair)),
          h('div.wkc-hero-meta', h('b.wkc-hero-name', nameOf(chair)), h('span.muted.small', t('wkc.chairRole')), h('span.wkc-hero-status', wcStatusText(m)))),
        h('div.wkc-stats',
          stat(t('wkc.agents'), `${sum.agentsActive}/${sum.agentsTotal}`),
          stat(t('wkc.progress'), `${prog.percent}%`),
          sum.totalParts > 0 ? stat(t('prog.parts', { done: sum.doneParts, total: sum.totalParts }), `${sum.doneParts}/${sum.totalParts}`) : null,
          outputsCount > 0 ? h('button.wkc-stat-btn', { type: 'button', onclick: () => openWorkDrawer(() => wcOutputsDetail(), { live: false }) }, h('b', String(outputsCount)), h('span.muted.small', t('wkf.outputs'))) : null),
        h('div.wkc-bar', { role: 'progressbar', 'aria-valuenow': String(prog.percent), 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i', { style: { width: `${prog.percent}%` } })),
        sum.finalDecision && h('p.wkc-decision', icon('decisions'), h('span', `${t('wkc.lastDecision')}: ${sum.finalDecision.title}`), sum.finalDecision.outcome && h('span.muted.small', ` · ${outcomeText(sum.finalDecision.outcome, [])}`)),
        !m && h('p.muted.small', t('wkc.noMeeting'))),
      h('div.wkc-agents-head', h('b', t('wkc.agents'))),
      h('div.wkc-agents', cards.map((card) => h('button.wkc-agent', {
        type: 'button',
        onclick: () => openWorkDrawer(() => wcAgentDetail(card.member.member_id || card.member.id)),
      },
        h('span.wkc-agent-avatar', avatar(card.member)),
        h('b', nameOf(card.member)),
        h('span.wkc-agent-state', { class: card.state }, t(`wkc.agent.${card.state}`)),
        h('span.small.muted.wkc-agent-part', card.currentPart ? `${t('wkc.currentPart')}: ${card.currentPart.title}` : t('wkc.nothing')),
        card.lastAt ? h('span.small.muted', `${t('wkc.lastUpdate')}: ${fmt.time(card.lastAt)}`) : null))),
      h('div.wkc-cols',
        h('div.wkc-activity',
          h('div.wkc-sec-head', h('b', t('wkc.live')), events.length > 8 && h('button.btn.quiet.small', { type: 'button', onclick: () => openWorkDrawer(() => buildActivity(latestMeeting(), 200).map((e) => wcEventRow(e, latestMeeting()))) }, t('wkc.showAll'))),
          h('div.wkc-ev-list', events.length ? events.slice(0, 8).map((e) => wcEventRow(e, m)) : [h('p.muted.small', t('wkc.noActivity'))])),
        h('div.wkc-timeline-wrap',
          h('div.wkc-sec-head', h('b', t('wkc.timeline'))),
          h('ol.wkc-timeline', buildTimeline(m).map((row) => h('li', h('button.wkc-phase', {
            type: 'button', 'data-state': row.state,
            onclick: () => openWorkDrawer(() => wcPhaseDetail(row.phase)),
          },
            h('span.wkc-phase-dot', { class: row.state }),
            h('span.wkc-phase-label', t(`wkc.phase.${row.phase}`)),
            (row.count !== 0 && row.count !== '') ? h('span.small.muted', String(row.count)) : null,
            row.at ? h('span.small.muted', fmt.time(row.at)) : null)))))));
  }

  function draw(was) {
    const last = v.items.at(-1);
    arrange(log, [...v.items.map(node), tail(), v.kind === 'task' && !v.busy && last.type === 'chair' && !v.items.some((m) => m.plan) && h('div.row', quick)]);
    if (was && (was.items.length !== v.items.length || !!was.busy !== !!v.busy)) dock.set(nextWay(v), !!v.busy); else if (!was) dock.set(wayNow(), !!v.busy);
    const speaker = v.busy?.kind === 'chair' && v.members.find((m) => m.id === v.busy.member_id);
    const run = v.busy?.kind === 'meeting' && v.items.find((m) => m.id === v.busy.id);
    const text = speaker || v.busy?.ai ? t('ch.writing', { who: v.busy.ai || nameOf(speaker) }) : run ? t(`sg.${run.stage}`) : was?.busy ? t('ch.ready') : '';
    if (live.textContent !== text) live.textContent = text;
    if (isWorkPage) { paintWorkTop(); paintWorkCenter(); paintWorkDrawer(); }
    syncBrowsePanel();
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

  // ---- Call overlay integration ----
  callContainer = h('div.call-container');

  async function openCall(taskId) {
    if (callOverlay) return; // already open
    const { callView, pickCallSetup } = await import('./call.js');
    // memberView rows already carry each model's provider, model and availability.
    const pool = v.members.filter((m) => m.enabled);
    const setup = await pickCallSetup(pool);
    if (!setup) return;
    const originalAi = v.ai?.id || null;
    callOverlay = callView({
      taskId: id,
      members: setup.members,
      initialView: v,
      councilCall: true,
      mode: setup.mode,
      targetId: setup.targetId,
      saveHistory: setup.saveHistory,
      callLang: setup.callLang || 'auto',
      onInterrupt: () => post(`/chats/${id}/stop`).catch(() => {}),
      sendText: async (text, opts = {}) => {
        const payload = { text, how: opts.how || 'debate', ...(opts.ai ? { ai: opts.ai } : {}), ...(opts.members?.length ? { members: opts.members } : {}) };
        const nv = await post(`/chats/${id}/say`, payload);
        follow = true;
        take(nv);
        refreshSide();
        toEnd();
        return nv;
      },
      onClose: () => {
        if (callContainer) callContainer.innerHTML = '';
        callOverlay = null;
        // A one-model call leaves the conversation set to that model; restore the previous setting.
        if (setup.mode === 'specific' && v.items?.at(-1)?.type === 'chair') post(`/chats/${id}/say`, { text: '', how: 'chat', ai: originalAi }).catch(() => {});
      },
    });

    callContainer.appendChild(callOverlay.el);
    callOverlay.start();
  }

  // ---- new: chat toolbar with export & pin ----
  const toolbar = h('div.chat-toolbar',
    h('div.tools-left', h('span.msg-time', icon('clock'), fmt.dateTime(v.items.at(-1)?.created_at || Date.now()))),
    h('div.tools-right',
      h('button.btn.quiet', { type: 'button', onclick: () => setBrowsePanel(!browsePanelOpen, true), title: t('br.panel'), 'aria-label': t('br.panel') }, icon('globe'), h('span.sr', t('br.panel'))),
      h('button.btn.quiet', { type: 'button', onclick: act(async () => exportChat(v)), title: t('act.export'), 'aria-label': t('act.export') }, icon('download'), h('span.sr', t('act.export')))));

  return {
    title: v.title, kind: 'chat', bar: [h('h1', { tabindex: '-1' }, said(v.title))],
    el: isWorkPage ? [wcTopEl, wcCenterEl, toolbar, log, browserPanelEl, live, dock.el, callContainer] : [toolbar, log, browserPanelEl, live, dock.el, callContainer],
    ready: () => {
      dock.grow(); if (mouse()) dock.box.focus({ preventScroll: true });
      if (v.busy) toEnd(); else { const asked = v.items.findLast((m) => m.type === 'user'); if (v.items.length > 2) nodes.get(asked.id).el.scrollIntoView({ block: 'start' }); }
      addEventListener('scroll', onScroll, { passive: true });
    },
    leave: () => { removeEventListener('scroll', onScroll); closeWorkDrawer(); },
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
