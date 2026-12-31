import { act, arrange, autoDir, avatar, copyButton, dirOf, errText, fmt, h, hostOf, icon, link, menu, nameOf, note, rich, said, saveText, toast } from '../ui.js';
import { get, post } from '../api.js';
import { isImageFile, readAnyFile } from '../read-file.js';
import { openLightbox } from '../work-files.js';
import { wantsWork } from '../intent.js';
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
    h('button', { type: 'button', onclick: () => pickFiles('', true) }, icon('plus'), ' ', t('attach.many')));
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

// The empty screen: a greeting, the box, and one example of each way.
const findAi = async (id) => (id ? (await get('/ais')).flatMap((p) => p.models.map((m) => ({ ...m, blocker: p.blocker || m.blocker, until: p.until }))).find((m) => m.id === id) || null : null);

export async function start({ go, refreshSide, boot, query }) {
  const [est, picked] = await Promise.all([get('/estimate'), findAi(query.ai || newAi?.id)]);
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

  // Call overlay state
  let callOverlay = null;
  let callContainer = null;

  const dock = composer({ key: id, est, way: wayNow(), ai: picked || await findAi(v.ai?.id), refreshSide, callMembers: v.members, send: say, stop: async () => { take(await post(`/chats/${id}/stop`)); refreshSide(); }, onRedirectWork: () => { newWay = 'work'; location.hash = '#/'; }, onStartCall: openCall });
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
        m.browsed?.length ? h('div.browsed', h('p.muted.small', icon('globe'), ' ', t('ch.browsed')),
          h('div.row', m.browsed.map((x) => link(`#/browser?url=${encodeURIComponent(x.url)}`, h('bdi', x.failed ? `${hostOf(x.url)} · ${t('br.failedOpen')}` : (x.title || hostOf(x.url))))))) : null,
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
    if (nodes.get(m.id)?.key !== key) nodes.set(m.id, { key, el: m.type === 'user' ? h('div.mine', { dir: 'auto' }, h('p', m.content), m.attachments?.length ? h('div.mine-files', m.attachments.map((f) => isImageFile(f)
          ? h('figure.mine-img', h('img.mine-thumb', { src: f.content, alt: f.name, loading: 'lazy' }), h('figcaption', `${f.name}${f.size ? ` \u00b7 ${fmtSize(f.size)}` : ''}`))
          : h('span.mine-file', '📎 ', h('span.mine-fname', f.name), h('span.mine-fsub', `${fileKind(f)}${f.size ? ` \u00b7 ${fmtSize(f.size)}` : ''}`)))) : null, timeEl) : chairSays(m) });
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
      h('button.btn.quiet', { type: 'button', onclick: act(async () => exportChat(v)), title: t('act.export'), 'aria-label': t('act.export') }, icon('download'), h('span.sr', t('act.export')))));

  return {
    title: v.title, kind: 'chat', bar: [h('h1', { tabindex: '-1' }, said(v.title))],
    el: [toolbar, log, live, dock.el, callContainer],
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
