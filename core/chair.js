import { PROVIDERS, SEARCH_ID } from './policy.js';
import { browseContext, browseFor, wantsBrowse } from './browse.js';
import { NORMALISE, extractJson } from './parse.js';
import { REASK } from './prompts.js';
import { CONTINUE, answerPrompt, chairPrompt } from './work-prompts.js';
import { asksForFile } from './files.js';
import { CUT, KEEP_SHORT_TEXT, join, stripThinking } from './engine.js';
import { openingText, transcript } from './talk.js';
import { AppError, clean, modelName, parseJson, sleep, uid, looksBinary, displayText } from './util.js';

// The conversation between the user and the chair. Every line is stored; a chair line exists only if a provider
// call produced it. The plan in force is the newest one, and nothing runs until the user starts it.
// The chair answers in one of two ways: 'task' leads to a plan for the council, 'chat' is the chair's own direct reply.
export class Chair {
  constructor({ db, gateway, now = Date.now, getSetting, wait = sleep, onError = () => {} }) {
    Object.assign(this, { db, gateway, now, getSetting, wait, onError });
    this.running = new Map(); // taskId -> { controller, done, member, until }
    this.browseLive = new Map(); // taskId -> [{stage,query?,url?,title?}] live browse steps for the Work panel
  }

  touch(taskId) { this.db.run('UPDATE briefs SET rev = rev + 1, updated_at = ? WHERE task_id = ?', [this.now(), taskId]); }

  messages(taskId) {
    return this.db.all('SELECT * FROM brief_messages WHERE task_id = ? ORDER BY created_at, rowid', [taskId]).map((m) => ({ ...m, content: displayText(m.content), plan: parseJson(m.plan), is_chair: !!m.is_chair, attachments: parseJson(m.attachments, []), browsed: parseJson(m.browsed, []) }));
  }

  // Everyone who may answer now, the chair first. Another member speaks only if the chair cannot, and is named.
  // A model the user picked for the conversation answers under its own name, and nothing takes its place.
  #speakers(task, how) {
    if (how === 'chat' && task.ai) {
      const i = task.ai.indexOf('|'); const provider_id = task.ai.slice(0, i); const model = task.ai.slice(i + 1);
      const name = this.db.get('SELECT label FROM models WHERE provider_id = ? AND model_id = ?', [provider_id, model])?.label;
      const blocked = this.gateway.blocker(provider_id, model);
      if (blocked) throw new AppError(409, blocked);
      return [{ id: null, role_key: 'ai', is_chair: 0, name_ar: modelName(name, model), name_en: modelName(name, model), persona: '', provider_id, model }];
    }
    return this.db.all('SELECT * FROM members WHERE enabled = 1 ORDER BY is_chair DESC, seat').filter((m) => !this.gateway.blocker(m.provider_id, m.model));
  }

  // Stores what the user said. Without new text it returns the last message if that one still waits for an answer.
  record(task, text, kind, attachments = []) {
    // Always embed file contents in the message text so the AI can see them.
    // A missing text must stay empty: `undefined + ''` would become the literal word "undefined".
    const rawText = typeof text === 'string' ? text : '';
    const safeAttachments = Array.isArray(attachments) ? attachments : [];
    const fileEmbed = safeAttachments.length ? '\n\n' + safeAttachments.map((f) => {
      const c = typeof f.content === 'string' ? f.content : '';
      if (String(f.type || '').startsWith('image/') || c.startsWith('data:image/')) return f.text ? `[Image: ${f.name}]\n${f.text}` : `[Image: ${f.name}]`;
      if (looksBinary(c) || c.startsWith('data:')) return `[File: ${f.name}]`;
      return `[File: ${f.name}]\n${c}`;
    }).join('\n\n') : '';
    const justText = clean(rawText, 100000);
    const said = clean(rawText + fileEmbed, 100000);
    const t = this.now();
    // Check if the attachments column exists (for backward compatibility with older databases)
    const hasAttachments = this.db.all("PRAGMA table_info(brief_messages)").some((col) => col.name === 'attachments');
    return this.db.tx(() => {
      if (!this.db.get('SELECT task_id FROM briefs WHERE task_id = ?', [task.id])) this.db.run('INSERT INTO briefs (task_id, mode, created_at, updated_at) VALUES (?,?,?,?)', [task.id, 'live', t, t]);
      this.db.run('UPDATE briefs SET error = NULL WHERE task_id = ?', [task.id]);
      this.db.run('UPDATE tasks SET kind = ?, updated_at = ? WHERE id = ?', [kind, t, task.id]);
      let last = this.messages(task.id).at(-1);
      const add = (content, at, att = []) => {
        last = { id: uid('msg'), author: 'user' };
        if (hasAttachments) {
          this.db.run(`INSERT INTO brief_messages (id, task_id, author, source, content, attachments, created_at) VALUES (?,?, 'user', 'user', ?,?,?)`, [last.id, task.id, content, JSON.stringify(att), at]);
        } else {
          this.db.run(`INSERT INTO brief_messages (id, task_id, author, source, content, created_at) VALUES (?,?, 'user', 'user', ?,?)`, [last.id, task.id, content, at]);
        }
      };
      if (!last) {
        // The task as the user wrote it opens the conversation. When this call carries that
        // same first text (a new chat), store it once, with any files, instead of duplicating it.
        const opening = openingText(task);
        if (!justText) add(clean(opening + fileEmbed, 100000), task.created_at, safeAttachments);
        else if (justText === opening) add(said, task.created_at, safeAttachments);
        else { add(opening, task.created_at, safeAttachments); add(said, t, safeAttachments); }
      } else if (said) add(said, t, safeAttachments);
      this.touch(task.id);
      return last.author === 'user' ? last.id : null;
    });
  }

  send(task, { text, how = 'task', attachments = [] }) {
    if (this.running.has(task.id)) throw new AppError(409, 'CHAIR_BUSY');
    if (!clean(text, 10) && !attachments.length && this.messages(task.id).at(-1)?.author === 'chair') throw new AppError(400, 'TEXT_REQUIRED');
    const ready = this.#speakers(task, how).length; const needed = how === 'chat' ? 1 : 2;
    if (ready < needed) throw new AppError(409, 'NOT_ENOUGH_CONNECTED', { ready, needed });
    this.record(task, text, how, attachments);
    const controller = new AbortController();
    const state = { controller, member: null, ai: null, until: null, done: null };
    this.running.set(task.id, state);
    state.done = this.#reply(task, state, how)
      .catch((err) => {
        if (!err.code) this.onError(err);
        this.db.run('UPDATE briefs SET error = ? WHERE task_id = ?', [err.code || 'INTERNAL', task.id]);
      })
      .finally(() => { this.running.delete(task.id); this.touch(task.id); });
  }

  stop(taskId) { this.running.get(taskId)?.controller.abort(); }

  async #reply(task, state, how) {
    const { signal } = state.controller;
    const lang = task.language;
    const members = this.db.all('SELECT * FROM members WHERE enabled = 1 ORDER BY seat');
    const messages = this.messages(task.id);
    // Some price lists are read only on first use. Until then their members look absent and would be given no work.
    for (const id of new Set(members.map((m) => m.provider_id))) if (this.gateway.row(id)?.key_cipher) await this.gateway.ensureFreshCatalogue(id).catch(() => {});
    if (how === 'chat' && task.ai) await this.gateway.ensureFreshCatalogue(task.ai.split('|')[0]).catch(() => {});
    let last = null;
    for (const m of this.#speakers(task, how)) {
      Object.assign(state, { member: m.id, ai: m.role_key === 'ai' ? m.name_en : null, until: null });
      this.touch(task.id);
      try {
        const p = PROVIDERS[m.provider_id];
        const today = new Date(this.now()).toISOString().slice(0, 10);
        const ask = (prompt, user, json) => this.gateway.generate({
          provider: m.provider_id, model: m.model, system: prompt.system, user, json, maxTokens: Math.min(p.maxOutputTokens, this.gateway.outputCap(m.provider_id, m.model)),
          purpose: how === 'chat' ? 'chair:answer' : 'chair:talk', memberId: m.id, signal, onWait: (until) => { state.until = until; this.touch(task.id); },
        });
        if (how === 'chat') {
          const history = transcript(this.db, task, lang);
          const last = [...history].reverse().find((x) => x.author === 'user');
          const wantsFile = asksForFile(last?.content);
          // The council browser enters the named sites (or searches and enters the best pages) before the reply.
          const browsed = wantsBrowse(last?.content) ? await this.#browse(task.id, last.content, signal) : null;
          const web = browsed ? browseContext(browsed, lang) : '';
          const prompt = answerPrompt({ task, lang, today, chair: m, members, messages: history, alone: m.role_key === 'ai', web }, p.maxInputTokens);
          // A file must be whole, so its reply is not asked to be short; the output cap and the continuation still apply.
          const cap = this.gateway.outputCap(m.provider_id, m.model);
          const out = await this.#answer((user) => ask(prompt, user, false), prompt.user, lang, cap, (wantsFile || web) ? cap : p.maxOutputTokens, wantsFile, !!web);
          this.#store(task.id, m, { message: out.text, plan: null, browsed }, out);
          this.browseLive.delete(task.id);
          return;
        }
        const run = this.db.get(`SELECT w.content FROM work_replies w JOIN meetings x ON x.id = w.meeting_id WHERE x.task_id = ? AND x.status = 'completed' AND w.kind = 'result' AND w.status = 'ok' ORDER BY w.created_at DESC, w.rowid DESC LIMIT 1`, [task.id]);
        const plan = messages.filter((x) => x.plan).at(-1)?.plan;
        // Only members who can work now are offered to the chair, so no part goes to an empty seat.
        const able = members.filter((x) => !this.gateway.blocker(x.provider_id, x.model));
        const ableRoles = able.map((x) => x.role_key);
        const lastUser = [...messages].reverse().find((x) => x.author === 'user');
        const browsed = wantsBrowse(lastUser?.content) ? await this.#browse(task.id, lastUser.content, signal) : null;
        const web = browsed ? browseContext(browsed, lang) : '';
        const prompt = chairPrompt({ task, lang, today, chair: m, members: able, messages: transcript(this.db, task, lang, { results: false }), plan, result: run?.content, web }, p.maxInputTokens);
        const call = (user) => ask(prompt, user);
        let out = await call(prompt.user);
        let data = NORMALISE.brief(extractJson(out.text) || {}, { roles: ableRoles });
        if (!data) {
          out = await call(prompt.user + REASK[lang]);
          data = NORMALISE.brief(extractJson(out.text) || {}, { roles: ableRoles });
        }
        // Plain words are still a real answer. Broken JSON is not something to show the user.
        if (!data && !/^\s*[{[`]/.test(out.text)) data = { message: clean(out.text, 3000), plan: null };
        if (!data) throw Object.assign(new Error('UNREADABLE'), { code: 'UNREADABLE' });
        this.#store(task.id, m, { ...data, browsed }, out);
        this.browseLive.delete(task.id);
        // Execute actions if the plan includes them (generate images, search web, etc.)
        if (data.plan?.actions?.length) {
          data.plan.actionResults = await this.#executeActions(task.id, data.plan.actions, signal);
        }
        return;
      } catch (err) {
        this.browseLive.delete(task.id); // a failed attempt must not leave stale steps on screen
        if (signal.aborted || err.code === 'ABORTED') throw Object.assign(new Error('STOPPED_BY_USER'), { code: 'STOPPED_BY_USER' });
        if (!err.code) throw err;
        last = err;
      }
    }
    throw last || Object.assign(new Error('NOT_ENOUGH_CONNECTED'), { code: 'NOT_ENOUGH_CONNECTED' });
  }

  // Open the sites the owner named (or search + enter pages) before a reply; null when nothing was browsed.
  // The caller turns it into prompt context with browseContext() and keeps the page list for the UI.
  async #browse(taskId, text, signal) {
    const steps = [];
    this.browseLive.set(taskId, steps);
    const onStep = (x) => {
      // de-duplicate consecutive identical steps (search/open of the same url)
      const prev = steps.at(-1);
      if (prev && prev.stage === x.stage && prev.url === x.url && prev.query === x.query) return;
      steps.push(x);
      if (steps.length > 12) steps.splice(0, steps.length - 12);
      this.touch(taskId); // bump the chat revision so polling clients see the step now
    };
    try {
      return await browseFor({
        search: async (q) => {
          if (this.gateway.blocker(SEARCH_ID, '')) return [];
          const r = await this.gateway.search({ query: q, maxResults: 6, purpose: 'browser', signal });
          return r.results || [];
        },
      }, text, { onStep });
    } catch { return null; }
  }

  // Plain text, as long as the question needs. A reply cut by the length limit is continued once.
  async #answer(call, prompt, lang, cap, full, wantsFile = false, longReply = false) {
    const user = cap < full ? prompt + KEEP_SHORT_TEXT[lang](Math.round(cap * 0.35 / 10) * 10) : prompt;
    const out = await call(user);
    let text = stripThinking(out.text); let { tokensOut, latency } = out;
    if (text && CUT.test(out.finish || '')) {
      try {
        const next = await call(user + CONTINUE[lang](text.slice(-500)));
        text = join(text, stripThinking(next.text)); tokensOut = (tokensOut || 0) + (next.tokensOut || 0); latency += next.latency;
      } catch (err) { if (err.code === 'ABORTED') throw err; /* keep the real text received so far */ }
    }
    // Asked for a file but none arrived: ask once more, explicitly for the ```file: block.
    if (wantsFile && text && !/```file:/i.test(text)) {
      try {
        const retry = await call(user + (lang === 'ar'
          ? '\n\nأعد كتابة ردك كاملاً، وضع الملف المطلوب كاملاً داخل كتلة كود سطرها الأول ```file:اسم.امتداد كما طُلب منك.'
          : '\n\nRewrite your reply in full, putting the whole requested file inside a code block whose first line is ```file:name.ext, as instructed.'));
        const retryText = stripThinking(retry.text);
        if (/```file:/i.test(retryText)) { text = retryText; tokensOut = (tokensOut || 0) + (retry.tokensOut || 0); latency += retry.latency; }
      } catch (err) { if (err.code === 'ABORTED') throw err; /* keep the first reply */ }
    }
    if (!text) throw Object.assign(new Error('EMPTY'), { code: 'EMPTY' });
    return { ...out, text: clean(text, (wantsFile || longReply) ? 120000 : 40000), tokensOut, latency };
  }

  #store(taskId, m, data, out) {
    if (!this.db.get('SELECT id FROM tasks WHERE id = ?', [taskId])) return; // deleted while the chair was writing
    const id = uid('msg');
    this.db.run(
      `INSERT INTO brief_messages (id, task_id, author, source, content, plan, member_id, role_key, name_ar, name_en, is_chair, provider_id, model, model_reported, provider_response_id, call_log_id, tokens_in, tokens_out, latency_ms, created_at)
       VALUES (?,?, 'chair', 'live', ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, taskId, data.message, data.plan ? JSON.stringify(data.plan) : null, m.id, m.role_key, m.name_ar, m.name_en, m.is_chair,
        out.provider, out.model, out.modelReported ?? null, out.responseId ?? null, out.logId ?? null, out.tokensIn ?? null, out.tokensOut ?? null, out.latency ?? null, this.now()],
    );
    // Pages the council browser opened for this reply: shown as sources in
    // chat and reopened as tabs in the browser view. Kept apart from `plan`
    // so a browsing reply is never mistaken for a work plan.
    const pages = (data.browsed?.pages || []).map((pg) => ({ title: String(pg.title || pg.url).slice(0, 200), url: pg.url }));
    const failed = (data.browsed?.failures || []).map((url) => ({ title: url, url, failed: true }));
    const browsed = [...pages, ...failed].slice(0, 8);
    if (browsed.length && this.db.all('PRAGMA table_info(brief_messages)').some((c) => c.name === 'browsed')) {
      this.db.run('UPDATE brief_messages SET browsed = ? WHERE id = ?', [JSON.stringify(browsed), id]);
    }
  }

  // Execute actions requested by the chair (generate images, search web, etc.)
  async #executeActions(taskId, actions, signal) {
    const results = [];
    for (const action of actions || []) {
      // Dropbox actions run in the engine at work start (they need the
      // finished parts for uploads), never here in the planning chat.
      if (String(action.type || '').startsWith('dropbox_')) continue;
      try {
        let result;
        if (action.type === 'generate_image') {
          // Use Cloudflare FLUX model for image generation
          result = await this.gateway.generateImage({
            provider: 'cloudflare',
            model: '@cf/black-forest-labs/flux-2-klein-9b',
            prompt: action.prompt,
            width: 1024,
            height: 1024,
            signal,
          });
          results.push({ ...action, result: { type: 'image', data: result.image, contentType: result.contentType } });
        } else if (action.type === 'search_web') {
          // Use Tavily for web search
          result = await this.gateway.search({
            provider: 'tavily',
            model: 'tavily-search',
            query: action.prompt,
            maxResults: 5,
            signal,
          });
          results.push({ ...action, result: { type: 'search', data: result.results } });
        } else if (action.type === 'analyze_image') {
          // For now, skip image analysis as it requires an image input
          // This would need to be handled when the user uploads an image
          results.push({ ...action, result: { type: 'error', message: 'Image analysis requires an uploaded image' } });
        }
        this.touch(taskId);
      } catch (err) {
        if (signal?.aborted) throw err;
        results.push({ ...action, result: { type: 'error', message: err.message || 'Action failed' } });
      }
    }
    return results;
  }
}
