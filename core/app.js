import { CHAIR_DEFAULT, CHAT_IDS, FREE_ONLY, POLICY_VERIFIED_AT, PROVIDERS, PROVIDER_IDS, SEARCH_ID, dayKey, limitsFor, scopeKey } from './policy.js';
import { CONNECTORS } from './providers/index.js';
import { migrate } from './schema.js';
import { DEFAULT_MEMBERS } from './members.js';
import { CallError, Gateway } from './gateway.js';
import { Chair } from './chair.js';
import { Engine, STAGES, WORK_STAGES, stripThinking } from './engine.js';
import { timeline, titled } from './talk.js';
import { AppError, clean, modelName, parseJson, uid } from './util.js';

export const APP_VERSION = '2.0.0';

const SESSION_TOKENS = 15000; // for each member in a full session: real ones used 33,000 to 125,000 for four members
const DEFAULT_SETTINGS = { language: 'ar', theme: 'dark' };
const SETTING_RULES = {
  language: (v) => ['ar', 'en'].includes(v),
  theme: (v) => ['dark', 'light', 'system'].includes(v),
};

// Platform-neutral application. The host (Node server or Android WebView) supplies:
//   db    { run, get, all, tx, getVersion, setVersion }   synchronous SQLite
//   http  (request) => Promise<{ status, headers, text }>
//   vault { encrypt(text), decrypt(cipher) }              key protection
//   shared.list(code) => Promise<provider ids>            optional: keys the owner keeps on the host, used with a code
export function createApp({ db, http, vault, now = Date.now, wait, platform = 'server', shared = null, onError = console.error }) {
  migrate(db);
  seed();
  const getSetting = (k) => parseJson(db.get('SELECT value FROM settings WHERE key = ?', [k])?.value, DEFAULT_SETTINGS[k]);
  const gateway = new Gateway({ db, http, vault, now, wait, platform });
  const engine = new Engine({ db, gateway, now, getSetting, wait, onError });
  engine.recoverAfterRestart();
  const chair = new Chair({ db, gateway, now, getSetting, wait, onError });

  function seed() {
    db.tx(() => {
      const t = now();
      if (!db.get('SELECT id FROM members LIMIT 1')) DEFAULT_MEMBERS.forEach((m) => insertMember(m, t));
      // One-time migration: reset all member names to clean defaults (no job titles)
      DEFAULT_MEMBERS.forEach((d) => {
        db.run('UPDATE members SET name_ar = ?, name_en = ? WHERE id = ?', [d.name_ar, d.name_en, d.id]);
      });
      for (const id of PROVIDER_IDS) {
        if (!db.get('SELECT id FROM providers WHERE id = ?', [id])) {
          db.run('INSERT INTO providers (id, model, updated_at) VALUES (?,?,?)', [id, PROVIDERS[id].defaultModel, t]);
        }
        const known = PROVIDERS[id].models;
        if (known) {
          for (const model of Object.keys(known)) {
            if (!db.get('SELECT model_id FROM models WHERE provider_id = ? AND model_id = ?', [id, model])) {
              db.run('INSERT INTO models (provider_id, model_id, label, is_free, json_mode) VALUES (?,?,?,1,1)', [id, model, model]);
            }
          }
        }
      }
    });
  }

  function insertMember(m, t) {
    db.run(
      `INSERT INTO members (id, seat, role_key, name_ar, name_en, brief_ar, brief_en, persona, provider_id, model, enabled, is_chair, updated_at)
       VALUES (?,?,?,?,?,?,?,'',?,?,1,?,?)`,
      [m.id, m.seat, m.role_key, m.name_ar, m.name_en, m.brief_ar, m.brief_en, m.provider_id, m.model, m.is_chair, t],
    );
  }

  const must = (row) => { if (!row) throw new AppError(404, 'NOT_FOUND'); return row; };
  const need = (cond, code, detail) => { if (!cond) throw new AppError(400, code, detail); };

  // ---- views ----------------------------------------------------------------------------------
  const AVATAR = { strategist: 'olivia', critic: 'ethan', researcher: 'sophia', engineer: 'liam' };
  const memberView = (m) => ({ ...m, enabled: !!m.enabled, is_chair: !!m.is_chair, blocker: gateway.blocker(m.provider_id, m.model), avatar: AVATAR[m.role_key] || null });

  function providerView(id) {
    const p = PROVIDERS[id];
    const r = db.get('SELECT * FROM providers WHERE id = ?', [id]);
    const models = db.all('SELECT model_id, label, is_free, context_length FROM models WHERE provider_id = ? AND is_free = 1 ORDER BY model_id', [id]);
    const paidCount = db.get('SELECT COUNT(*) AS n FROM models WHERE provider_id = ? AND is_free = 0', [id]).n;
    const used = [...new Set([r.model, ...db.all('SELECT model FROM members WHERE provider_id = ?', [id]).map((x) => x.model)])].filter(Boolean);
    const scopes = p.quotaScope === 'provider' ? [''] : used;
    // hasKey: true if key_cipher exists (stored locally) OR if provider has free generation (available via api/ai.mjs server proxy)
    const hasKey = !!r.key_cipher || (platform === 'web' && !!p.freeGeneration);
    return {
      id, name: p.name, kind: p.kind || 'chat', enabled: !!r.enabled, freeGeneration: p.freeGeneration,
      billingAckRequired: p.billingAckRequired, noBillingAckAt: r.no_billing_ack_at,
      relayRequired: platform === 'web' && !!p.webRelay, relayAckAt: r.relay_ack_at,
      shared: !!r.shared, hasKey, keyHint: r.key_hint, keySavedAt: r.key_saved_at, // the key itself never leaves the vault
      model: r.model, dailyCap: r.daily_cap,
      test: { status: r.test_status, code: r.test_code, message: r.test_message, at: r.tested_at },
      catalogueAt: r.catalogue_at, account: parseJson(r.account),
      models: models.map((m) => ({ id: m.model_id, label: m.label, context: m.context_length })), paidModelsHidden: paidCount,
      quotas: scopes.map((model) => ({ model: model || null, ...gateway.quota(id, model), circuit: publicCircuit(id, model) })),
      lock: publicCircuit(id, null),
      blocker: gateway.blocker(id, r.model),
      limitsBasis: p.limitsBasis, keyUrl: p.keyUrl, billingUrl: p.billingUrl, sources: p.sources, policyDate: POLICY_VERIFIED_AT,
    };
  }

  function publicCircuit(id, model) {
    const c = gateway.circuit(`${id}|*`) || (model ? gateway.circuit(scopeKey(id, model)) : null);
    return c ? { code: c.code, until: c.until, openedAt: c.opened_at, detail: c.detail } : null;
  }

  const MEETING_LIST = `
    SELECT m.id, m.number, m.status, m.stage, m.stop_code, m.language, m.created_at, m.updated_at, m.finished_at, m.task_id, m.kind, t.title AS task_title,
      (SELECT COUNT(*) FROM objections o WHERE o.meeting_id = m.id) AS objections,
      (SELECT COUNT(*) FROM responses r WHERE r.meeting_id = m.id AND r.status = 'ok') + (SELECT COUNT(*) FROM work_replies w WHERE w.meeting_id = m.id AND w.status = 'ok') AS replies,
      (SELECT outcome FROM decisions d WHERE d.meeting_id = m.id AND d.is_final = 1) AS outcome,
      (SELECT title FROM decisions d WHERE d.meeting_id = m.id AND d.is_final = 1) AS decision_title,
      (SELECT data FROM work_replies w WHERE w.meeting_id = m.id AND w.kind = 'result' AND w.status = 'ok') AS result_data
    FROM meetings m JOIN tasks t ON t.id = m.task_id`;

  const listMeetings = (rest, params = []) => db.all(`${MEETING_LIST} ${rest}`, params).map(({ result_data: d, ...m }) => ({ ...m, result_title: parseJson(d)?.title ?? null }));

  function chairView(taskId) {
    const task = must(db.get('SELECT * FROM tasks WHERE id = ?', [taskId]));
    const brief = db.get('SELECT * FROM briefs WHERE task_id = ?', [taskId]);
    const busy = chair.running.get(taskId);
    return {
      task, rev: brief?.rev ?? 0, error: busy ? null : brief?.error ?? null,
      pending: busy ? { member_id: busy.member, until: busy.until } : null,
      messages: chair.messages(taskId), members: db.all('SELECT * FROM members ORDER BY seat').map(memberView),
      runs: listMeetings('WHERE m.task_id = ? ORDER BY m.number', [taskId]).map((m) => ({ ...m, plan_message_id: db.get('SELECT plan_message_id FROM meetings WHERE id = ?', [m.id]).plan_message_id })),
    };
  }

  function decisionView(d) {
    return {
      ...d, is_final: !!d.is_final, actions: parseJson(d.actions, []), risks: parseJson(d.risks, []), conditions: parseJson(d.conditions, []),
      votes: db.all('SELECT * FROM votes WHERE decision_id = ? ORDER BY created_at, rowid', [d.id]),
    };
  }

  function objectionRows(where = '', params = []) {
    const rows = db.all(
      `SELECT o.*, m.number AS meeting_number, m.language, m.status AS meeting_status, t.title AS task_title,
         f.name_ar AS from_ar, f.name_en AS from_en, f.role_key AS from_role, g.name_ar AS to_ar, g.name_en AS to_en, g.role_key AS to_role
       FROM objections o JOIN meetings m ON m.id = o.meeting_id JOIN tasks t ON t.id = m.task_id
       JOIN meeting_members f ON f.meeting_id = o.meeting_id AND f.member_id = o.from_member_id
       JOIN meeting_members g ON g.meeting_id = o.meeting_id AND g.member_id = o.to_member_id
       ${where} ORDER BY m.number DESC, o.number LIMIT 500`, params);
    if (!rows.length) return rows;
    const ids = rows.map((o) => o.id);
    const forThese = (table) => new Map(db.all(`SELECT * FROM ${table} WHERE objection_id IN (${ids.map(() => '?').join(',')})`, ids).map((r) => [r.objection_id, r]));
    const reb = forThese('rebuttals');
    const rev = forThese('objection_reviews');
    return rows.map((o) => ({ ...o, rebuttal: reb.get(o.id) || null, review: rev.get(o.id) || null }));
  }

  function meetingView(id) {
    const m = must(listMeetings('WHERE m.id = ?', [id])[0]);
    const own = db.get('SELECT rev, plan FROM meetings WHERE id = ?', [id]);
    const work = m.kind === 'work';
    return {
      ...m, rev: own.rev, stages: work ? WORK_STAGES : STAGES, plan: parseJson(own.plan),
      parts: work ? db.all('SELECT * FROM parts WHERE meeting_id = ? ORDER BY number', [id]).map((p) => ({ ...p, needs: parseJson(p.needs, []) })) : [],
      work: work ? db.all('SELECT * FROM work_replies WHERE meeting_id = ? ORDER BY created_at, rowid', [id]).map((r) => ({ ...r, data: parseJson(r.data) })) : [],
      task: db.get('SELECT * FROM tasks WHERE id = ?', [m.task_id]),
      members: db.all('SELECT * FROM meeting_members WHERE meeting_id = ? ORDER BY seat', [id])
        .map((x) => ({
          ...x, is_chair: !!x.is_chair,
          replies: db.get(`SELECT COUNT(*) AS n FROM ${work ? 'work_replies' : 'responses'} WHERE meeting_id = ? AND member_id = ? AND status = 'ok'`, [id, x.member_id]).n,
        })),
      rounds: db.all('SELECT * FROM rounds WHERE meeting_id = ? ORDER BY seq', [id]),
      responses: db.all('SELECT * FROM responses WHERE meeting_id = ? ORDER BY created_at, rowid', [id]).map((r) => ({ ...r, data: parseJson(r.data), structured: !!r.structured })),
      shares: db.all('SELECT response_id, to_member_id, truncated FROM shares WHERE meeting_id = ?', [id]),
      objections: objectionRows('WHERE o.meeting_id = ?', [id]),
      searches: db.all('SELECT * FROM searches WHERE meeting_id = ? ORDER BY created_at, rowid', [id]),
      sources: db.all('SELECT id, search_id, number, url, title, content FROM sources WHERE meeting_id = ? ORDER BY number', [id]),
      decisions: db.all('SELECT * FROM decisions WHERE meeting_id = ? ORDER BY version', [id]).map(decisionView),
    };
  }

  function estimate() {
    const members = db.all('SELECT * FROM members WHERE enabled = 1 ORDER BY seat');
    const rows = members.map((m) => {
      const blocker = gateway.blocker(m.provider_id, m.model);
      const q = PROVIDERS[m.provider_id] ? gateway.quota(m.provider_id, m.model) : null;
      return { member_id: m.id, provider_id: m.provider_id, model: m.model, blocker, scope: q?.scope, remaining: q?.remaining ?? null, limit: q?.limit ?? null, tokens: q?.tokenLimit != null ? Math.max(0, q.tokenLimit - q.tokensUsed) : null, resetAt: q?.resetAt ?? null, calls: { min: 5, max: 9 + (m.role_key === 'researcher' && !gateway.blocker(SEARCH_ID, '') ? 1 : 0) } };
    });
    const need = {};
    for (const r of rows.filter((x) => !x.blocker)) {
      need[r.scope] ||= { scope: r.scope, max: 0, remaining: r.remaining, tokens: r.tokens, maxTokens: 0 };
      need[r.scope].max += r.calls.max; need[r.scope].maxTokens += SESSION_TOKENS;
    }
    const stop = rows.find((r) => r.blocker && r.blocker !== 'NO_KEY') || rows.find((r) => r.blocker);
    return {
      members: rows, ready: rows.filter((r) => !r.blocker).length, needed: 2,
      // Why someone cannot answer now, and when that ends by itself.
      reason: stop ? { code: stop.blocker, until: /^QUOTA/.test(stop.blocker) ? stop.resetAt : gateway.circuit(`${stop.provider_id}|*`)?.until ?? null } : null,
      search: gateway.blocker(SEARCH_ID, ''),
      tight: Object.values(need).filter((s) => (s.remaining != null && s.remaining < s.max) || (s.tokens != null && s.tokens < s.maxTokens)),
    };
  }

  // ---- input ----------------------------------------------------------------------------------
  function taskInput(b) {
    const t = {
      title: clean(b.title, 200), description: clean(b.description, 8000), constraints: clean(b.constraints, 3000),
      success: clean(b.success, 1500), language: b.language === 'en' ? 'en' : 'ar', kind: b.kind === 'task' ? 'task' : 'question',
    };
    need(t.title.length >= 3, 'TITLE_REQUIRED');
    return t;
  }

  async function testProvider(id) {
    const connector = CONNECTORS[id];
    const row = db.get('SELECT * FROM providers WHERE id = ?', [id]);
    if (!row.key_cipher) throw new AppError(409, 'NO_KEY');
    const save = (status, code, message) => db.run('UPDATE providers SET test_status = ?, test_code = ?, test_message = ?, tested_at = ? WHERE id = ?',
      [status, code, message || null, now(), id]);
    const steps = [];
    try {
      if (PROVIDERS[id].kind === 'search') {
        const info = await gateway.refreshAccount(id);
        steps.push({ step: 'key', ok: true }, { step: 'plan', ok: info.free, plan: info.plan, left: info.daily?.remaining ?? null, limit: info.daily?.limit ?? null });
        save('key_ok', null); // an old AUTH_INVALID result must not block the search below
        const blocked = gateway.blocker(id, '');
        if (blocked) { save('key_ok', blocked); steps.push({ step: 'reply', ok: false, code: blocked }); return { steps, provider: providerView(id) }; }
        const r = await gateway.search({ query: 'artificial intelligence news', maxResults: 1, purpose: 'test' });
        const title = clean(r.results[0]?.title, 120);
        save('ok', null, title);
        steps.push({ step: 'search', ok: true, text: title, latency: r.latency });
        return { steps, provider: providerView(id) };
      }
      // Reading the model list and account costs nothing on any provider.
      if (connector.keyInfo) {
        const info = await gateway.refreshAccount(id);
        steps.push({ step: 'key', ok: true });
        if (info.free != null) steps.push({ step: 'account', ok: info.free, plan: info.plan, wallet: info.walletUsd, left: info.tokens && Math.max(0, info.tokens.limit - info.tokens.used), limit: info.tokens?.limit ?? null });
      }
      const list = await gateway.refreshModels(id, { withKey: true });
      steps.push({ step: 'models', ok: true, total: list.length, free: list.filter((m) => m.free).length });
      if (!PROVIDERS[id].freeGeneration) {
        save('key_ok', 'NO_FREE_API');
        steps.push({ step: 'reply', ok: false, code: 'NO_FREE_API' });
      } else {
        // An old AUTH_INVALID result must not block the retry that would clear it.
        save('key_ok', null);
        const blocked = gateway.blocker(id, row.model);
        if (blocked) {
          save('key_ok', blocked);
          steps.push({ step: 'reply', ok: false, code: blocked });
        } else {
          const r = await gateway.generate({
            provider: id, model: row.model, purpose: 'test', json: false, maxTokens: 400,
            system: 'Reply with one short word.', user: 'Say: ready',
          });
          save('ok', null, clean(r.text, 80));
          steps.push({ step: 'reply', ok: true, model: r.modelReported || r.model, text: clean(r.text, 80), latency: r.latency });
        }
      }
    } catch (err) {
      if (!(err instanceof CallError)) throw err;
      save('failed', err.code, err.detail.message);
      steps.push({ step: 'failed', ok: false, code: err.code, message: err.detail.message || '' });
    }
    return { steps, provider: providerView(id) };
  }

  // spread: seat everyone again, so newly connected providers are used too.
  function autoAssign({ spread = false } = {}) {
    const usable = CHAT_IDS.filter((id) => PROVIDERS[id].freeGeneration && db.get(`SELECT id FROM providers WHERE id = ? AND key_cipher IS NOT NULL AND NOT (test_status = 'failed' AND test_code IN ('AUTH_INVALID', 'GITHUB_LINK_REQUIRED'))`, [id]) && !(gateway.circuit(`${id}|*`) && gateway.circuit(`${id}|*`).until == null));
    if (!usable.length) throw new AppError(409, 'NO_KEY');
    const members = db.all('SELECT * FROM members ORDER BY seat');
    const taken = new Set();
    const candidates = usable.flatMap((id) => {
      const free = db.all('SELECT model_id FROM models WHERE provider_id = ? AND is_free = 1 ORDER BY model_id', [id]).map((m) => m.model_id)
        .sort((x, y) => (limitsFor(id, y)?.rpd || 0) - (limitsFor(id, x)?.rpd || 0)); // the largest daily allowance first
      const first = (PROVIDERS[id].preferred || [PROVIDERS[id].defaultModel]).filter((m) => free.includes(m));
      return [first.concat(free.filter((m) => !first.includes(m) && m !== 'openrouter/free' && !m.startsWith('~'))).map((model) => ({ id, model }))];
    }).filter((c) => c.length);
    if (!candidates.length) throw new AppError(409, 'NO_FREE_MODELS');
    db.tx(() => {
      members.forEach((m, i) => {
        // Keep a working assignment; otherwise rotate across providers, preferring a model nobody else uses.
        if (!spread && usable.includes(m.provider_id) && gateway.modelIsFree(m.provider_id, m.model)) { taken.add(`${m.provider_id}|${m.model}`); return; }
        const order = [...candidates.slice(i % candidates.length), ...candidates.slice(0, i % candidates.length)];
        // The chair takes the chair's model when it is free, usable and not taken; the others rotate as before.
        const chairPick = m.is_chair ? candidates.flat().find((c) => c.id === CHAIR_DEFAULT.provider && c.model === CHAIR_DEFAULT.model && !taken.has(`${c.id}|${c.model}`)) : null;
        const pick = chairPick || order.flat().find((c) => !taken.has(`${c.id}|${c.model}`)) || order[0][0];
        taken.add(`${pick.id}|${pick.model}`);
        db.run('UPDATE members SET provider_id = ?, model = ?, updated_at = ? WHERE id = ?', [pick.id, pick.model, now(), m.id]);
      });
    });
  }

  // ---- routes ---------------------------------------------------------------------------------
  const routes = [];
  const on = (method, path, fn) => routes.push({ method, re: new RegExp(`^/api${path.replace(/:(\w+)/g, '(?<$1>[\\w-]+)')}$`), fn });

  on('GET', '/bootstrap', () => ({
    version: APP_VERSION, platform, shared: shared && { on: hasCode() }, freeOnly: { ...FREE_ONLY, verifiedAt: POLICY_VERIFIED_AT }, stages: STAGES,
    settings: Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((k) => [k, getSetting(k)])),
    members: db.all('SELECT * FROM members ORDER BY seat').map(memberView),
    providers: PROVIDER_IDS.map(providerView),
  }));

  on('GET', '/dashboard', () => ({
    running: listMeetings(`WHERE m.status IN ('running','paused','interrupted') ORDER BY m.number DESC LIMIT 5`),
    recent: listMeetings(`WHERE m.status = 'completed' ORDER BY m.finished_at DESC LIMIT 5`),
    drafts: db.all(`SELECT id, title, kind, created_at FROM tasks WHERE status = 'draft' ORDER BY created_at DESC LIMIT 5`),
    estimate: estimate(),
  }));

  on('GET', '/estimate', () => estimate());

  // tasks
  on('GET', '/tasks', () => db.all(`SELECT t.*, (SELECT COUNT(*) FROM meetings m WHERE m.task_id = t.id) AS meetings, (SELECT COUNT(*) FROM brief_messages b WHERE b.task_id = t.id) AS messages FROM tasks t ORDER BY t.updated_at DESC LIMIT 300`));
  on('POST', '/tasks', ({ body }) => {
    const t = taskInput(body);
    const id = uid('tsk');
    db.run('INSERT INTO tasks (id, title, description, constraints, success, language, kind, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [id, t.title, t.description, t.constraints, t.success, t.language, t.kind, now(), now()]);
    return db.get('SELECT * FROM tasks WHERE id = ?', [id]);
  });
  on('GET', '/tasks/:id', ({ p }) => ({
    ...must(db.get('SELECT * FROM tasks WHERE id = ?', [p.id])), meetings: listMeetings('WHERE m.task_id = ? ORDER BY m.number DESC', [p.id]),
  }));
  on('PUT', '/tasks/:id', ({ p, body }) => {
    const old = must(db.get('SELECT * FROM tasks WHERE id = ?', [p.id]));
    // Past meetings must keep showing the task they really discussed.
    if (db.get('SELECT id FROM meetings WHERE task_id = ? LIMIT 1', [p.id])) throw new AppError(409, 'TASK_HAS_MEETINGS');
    if (db.get('SELECT id FROM brief_messages WHERE task_id = ? LIMIT 1', [p.id])) throw new AppError(409, 'TASK_HAS_MEETINGS'); // already discussed with the chair
    const t = taskInput({ ...old, ...body });
    db.run('UPDATE tasks SET title=?, description=?, constraints=?, success=?, language=?, kind=?, updated_at=? WHERE id=?',
      [t.title, t.description, t.constraints, t.success, t.language, t.kind, now(), p.id]);
    return db.get('SELECT * FROM tasks WHERE id = ?', [p.id]);
  });
  on('DELETE', '/tasks/:id', ({ p }) => {
    must(db.get('SELECT id FROM tasks WHERE id = ?', [p.id]));
    if (db.get(`SELECT id FROM meetings WHERE task_id = ? AND status = 'running'`, [p.id])) throw new AppError(409, 'MEETING_RUNNING');
    chair.stop(p.id);
    db.run('DELETE FROM tasks WHERE id = ?', [p.id]);
    return { ok: true };
  });
  on('POST', '/tasks/:id/meetings', ({ p }) => meetingView(engine.create(must(db.get('SELECT * FROM tasks WHERE id = ?', [p.id])))));

  // the chair: a conversation, then the work it leads to
  on('GET', '/tasks/:id/chair', ({ p, q }) => {
    const v = chairView(p.id);
    return q.rev && String(v.rev) === q.rev ? { unchanged: true, rev: v.rev } : v;
  });
  on('POST', '/tasks/:id/chair', ({ p, body }) => {
    const attachments = Array.isArray(body.attachments) ? body.attachments.map((f) => ({
      name: clean(f.name, 200), content: clean(f.content, 1000000), type: f.type || 'text/plain',
    })).filter((f) => f.name && f.content) : [];
    chair.send(must(db.get('SELECT * FROM tasks WHERE id = ?', [p.id])), { text: body.text, attachments });
    return chairView(p.id); // the reply arrives later; the page watches rev
  });
  on('POST', '/tasks/:id/chair/stop', async ({ p }) => { const r = chair.running.get(p.id); chair.stop(p.id); await r?.done; return chairView(p.id); });
  on('POST', '/tasks/:id/chair/start', ({ p }) => {
    const task = must(db.get('SELECT * FROM tasks WHERE id = ?', [p.id]));
    if (chair.running.has(p.id)) throw new AppError(409, 'CHAIR_BUSY');
    const last = chair.messages(p.id).filter((m) => m.plan).at(-1);
    need(last, 'NO_PLAN');
    if (db.get(`SELECT id FROM meetings WHERE plan_message_id = ? AND status <> 'failed'`, [last.id])) throw new AppError(409, 'PLAN_USED');
    return meetingView(engine.create(task, last.plan, last.id));
  });

  // conversations: everything above as one thread, which is all the page shows
  const running = (id) => db.get(`SELECT id FROM meetings WHERE task_id = ? AND status = 'running'`, [id]);
  const chatRev = (id) => {
    const t = must(db.get('SELECT label, kind FROM tasks WHERE id = ?', [id]));
    const m = db.get('SELECT COUNT(*) AS n, COALESCE(SUM(rev), 0) AS s FROM meetings WHERE task_id = ?', [id]);
    return [db.get('SELECT rev FROM briefs WHERE task_id = ?', [id])?.rev ?? 0, m.n, m.s, chair.running.has(id) ? 1 : 0, t.kind, t.label.length].join('.');
  };
  function chatView(id) {
    const task = must(db.get('SELECT * FROM tasks WHERE id = ?', [id]));
    const line = timeline(db, task);
    const run = running(id); const busy = chair.running.get(id);
    return {
      id, rev: chatRev(id), title: task.label || task.title, language: task.language, kind: task.kind,
      ai: task.ai && { id: task.ai },
      draft: !db.get('SELECT task_id FROM briefs WHERE task_id = ?', [id]) && !line.some((x) => x.type === 'meeting'),
      items: line.map((x) => {
        if (x.type === 'meeting') return { type: 'meeting', ...meetingView(x.id) };
        if (x.type === 'user') return { type: 'user', id: x.id, content: x.content, attachments: parseJson(x.attachments, []), at: x.created_at };
        const r = x.plan && line.filter((y) => y.plan_message_id === x.id).at(-1);
        return { ...x, run: r ? { id: r.id, status: r.status } : null };
      }),
      members: db.all('SELECT * FROM members ORDER BY seat').map(memberView),
      busy: busy ? { kind: 'chair', member_id: busy.member, ai: busy.ai, until: busy.until } : run ? { kind: 'meeting', id: run.id } : null,
      error: busy ? null : db.get('SELECT error FROM briefs WHERE task_id = ?', [id])?.error ?? null,
    };
  }
  // how: 'debate' calls the whole council, 'task' asks the chair for a plan, 'chat' is the chair's own reply.
  // ai: 'provider|model' has that model answer alone from now on, null gives the answer back to the chair.
  function say(id, { text, how, ai, attachments }) {
    let task = must(db.get('SELECT * FROM tasks WHERE id = ?', [id]));
    need(['debate', 'task', 'chat'].includes(how), 'SETTING_INVALID', { key: 'how' });
    if (chair.running.has(id)) throw new AppError(409, 'CHAIR_BUSY');
    if (running(id)) throw new AppError(409, 'MEETING_RUNNING');
    if (how === 'chat' && ai !== undefined && ai !== task.ai) {
      if (ai !== null) { const [p, ...m] = String(ai).split('|'); need(CHAT_IDS.includes(p) && gateway.modelIsFree(p, m.join('|')), 'MODEL_NOT_FREE'); }
      db.run('UPDATE tasks SET ai = ? WHERE id = ?', [ai, id]); task = { ...task, ai };
    }
    const safeAttachments = Array.isArray(attachments) ? attachments.map((f) => ({
      name: clean(f.name, 200), content: clean(f.content, 1000000), type: f.type || 'text/plain',
    })).filter((f) => f.name && f.content).slice(0, 5) : [];
    if (how !== 'debate') { chair.send(task, { text, how, attachments: safeAttachments }); return chatView(id); }
    engine.assertCanStart();
    const messageId = db.tx(() => { const m = chair.record(task, text, 'question', safeAttachments); need(m, 'TEXT_REQUIRED'); return m; });
    engine.create(task, null, null, messageId);
    return chatView(id);
  }

  on('GET', '/chats', ({ q }) => {
    const text = clean(q.q, 100); const a = [];
    if (text) {
      const like = `%${text.replace(/[%_\\]/g, '\\$&')}%`;
      a.push(like, like, like, like, like, like);
    }
    return db.all(`SELECT t.id, CASE WHEN t.label <> '' THEN t.label ELSE t.title END AS title, t.kind, t.updated_at,
        (SELECT m.status FROM meetings m WHERE m.task_id = t.id ORDER BY m.number DESC LIMIT 1) AS last_run
      FROM tasks t
      ${text ? `WHERE t.title LIKE ? ESCAPE '\\' OR t.label LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM brief_messages x WHERE x.task_id = t.id AND x.content LIKE ? ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM meetings m JOIN decisions d ON d.meeting_id = m.id WHERE m.task_id = t.id AND d.is_final = 1 AND (d.title || ' ' || d.summary) LIKE ? ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM meetings m JOIN work_replies r ON r.meeting_id = m.id WHERE m.task_id = t.id AND r.kind = 'result' AND r.content LIKE ? ESCAPE '\\')` : ''}
      ORDER BY t.updated_at DESC, t.rowid DESC LIMIT 300`, a)
      .map(({ last_run: s, ...t }) => ({ ...t, state: chair.running.has(t.id) || s === 'running' ? 'busy' : ['paused', 'interrupted'].includes(s) ? 'halted' : '' }));
  });
  on('POST', '/chats', ({ body }) => {
    const text = clean(body.text, 8000);
    need(text.length > 1, 'TEXT_REQUIRED');
    const id = uid('tsk'); const { title, description } = titled(text);
    const language = /[\u0600-\u06ff]/.test(text) ? 'ar' : /[a-z]/i.test(text) ? 'en' : getSetting('language');
    db.run('INSERT INTO tasks (id, title, description, language, created_at, updated_at) VALUES (?,?,?,?,?,?)', [id, title, description, language, now(), now()]);
    try { return say(id, { how: body.how, ai: body.ai }); } catch (err) { db.run('DELETE FROM tasks WHERE id = ?', [id]); throw err; } // nothing was asked, so nothing is kept
  });
  on('GET', '/chats/:id', ({ p, q }) => { const rev = chatRev(p.id); return q.rev === rev ? { unchanged: true, rev } : chatView(p.id); });
  on('POST', '/chats/:id/say', ({ p, body }) => say(p.id, body));
  on('POST', '/chats/:id/stop', async ({ p }) => {
    const r = chair.running.get(p.id); const m = running(p.id);
    if (r) { chair.stop(p.id); await r.done; } else if (m) await engine.stop(m.id);
    return chatView(p.id);
  });
  on('PUT', '/chats/:id', ({ p, body }) => {
    must(db.get('SELECT id FROM tasks WHERE id = ?', [p.id]));
    db.run('UPDATE tasks SET label = ? WHERE id = ?', [clean(body.title, 160).replace(/\s+/g, ' '), p.id]); // the task keeps the words that were really discussed
    return { ok: true };
  });
  on('DELETE', '/chats/:id', async ({ p }) => {
    must(db.get('SELECT id FROM tasks WHERE id = ?', [p.id]));
    const r = chair.running.get(p.id); const m = running(p.id);
    if (r) { chair.stop(p.id); await r.done; }
    if (m) await engine.stop(m.id).catch(() => {});
    db.run('DELETE FROM tasks WHERE id = ?', [p.id]);
    return { ok: true };
  });

  // Audio transcription (speech-to-text)
  on('POST', '/audio/transcribe', async ({ body }) => {
    const { provider, model, audio } = body;
    if (!provider || !model || !audio) throw new AppError(400, 'MISSING_PARAMS');
    
    // Decode base64 audio
    const audioBuffer = Uint8Array.from(atob(audio.split(',')[1]), c => c.charCodeAt(0));
    
    const result = await gateway.transcribeAudio({ provider, model, audio: audioBuffer });
    
    return {
      ok: true,
      text: result.text,
      provider,
      model,
      latency: result.latency,
    };
  });

  // Text-to-speech
  on('POST', '/audio/speak', async ({ body }) => {
    const { provider, model, text } = body;
    if (!provider || !model || !text) throw new AppError(400, 'MISSING_PARAMS');
    if (text.length > 5000) throw new AppError(400, 'TEXT_TOO_LONG');
    
    const result = await gateway.textToSpeech({ provider, model, text });
    
    // Convert binary to base64
    const base64 = btoa(String.fromCharCode(...new Uint8Array(result.audio)));
    
    return {
      ok: true,
      audio: `data:${result.contentType};base64,${base64}`,
      provider,
      model,
      latency: result.latency,
    };
  });

  // Vision (image analysis)
  on('POST', '/vision/analyze', async ({ body }) => {
    const { provider, model, image, prompt } = body;
    if (!provider || !model || !image) throw new AppError(400, 'MISSING_PARAMS');
    
    const result = await gateway.analyzeImage({ provider, model, image, prompt: prompt || 'Describe this image in detail.' });
    
    return {
      ok: true,
      description: result.description,
      provider,
      model,
      latency: result.latency,
    };
  });

  // Embeddings
  on('POST', '/embeddings', async ({ body }) => {
    const { provider, model, text } = body;
    if (!provider || !model || !text) throw new AppError(400, 'MISSING_PARAMS');
    
    const result = await gateway.createEmbedding({ provider, model, text });
    
    return {
      ok: true,
      embedding: result.embedding,
      dimensions: result.dimensions,
      provider,
      model,
      latency: result.latency,
    };
  });

  // Translation
  on('POST', '/translate', async ({ body }) => {
    const { provider, model, text, targetLang, sourceLang } = body;
    if (!provider || !model || !text || !targetLang) throw new AppError(400, 'MISSING_PARAMS');
    
    const result = await gateway.translate({ provider, model, text, targetLang, sourceLang });
    
    return {
      ok: true,
      translation: result.translation,
      provider,
      model,
      latency: result.latency,
    };
  });

  // Image generation: binary provider response -> data URL the page can show directly.
  on('POST', '/images/generate', async ({ body }) => {
    const { provider, model, prompt, width, height } = body;
    if (!provider || !model || !prompt) throw new AppError(400, 'MISSING_PARAMS');
    let result;
    try { result = await gateway.generateImage({ provider, model, prompt, width, height }); }
    catch (err) { throw new AppError(err.detail?.http || 502, err.code || 'IMAGE_FAILED', { message: err.detail?.message || '' }); }
    const raw = result.image;
    const bytes = raw instanceof Uint8Array ? raw
      : ArrayBuffer.isView(raw) ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
      : raw instanceof ArrayBuffer ? new Uint8Array(raw)
      : new TextEncoder().encode(String(raw || ''));
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    return {
      ok: true,
      image: `data:${result.contentType || 'image/png'};base64,${btoa(binary)}`,
      provider,
      model,
      latency: result.latency,
    };
  });

  // Voice call endpoint - transcribe audio, hold debate, return audio responses
  on('POST', '/voice/call', async ({ body }) => {
    const { audio, taskId } = body;
    if (!audio) throw new AppError(400, 'MISSING_AUDIO');
    
    try {
      // Step 1: Transcribe audio to text
      const transcription = await gateway.transcribeAudio({
        provider: 'cloudflare',
        model: '@cf/deepgram/nova-3',
        audio: Uint8Array.from(atob(audio.split(',')[1]), c => c.charCodeAt(0)),
      });
      
      const userText = transcription.text;
      if (!userText || userText.trim().length < 2) {
        throw new AppError(400, 'EMPTY_TRANSCRIPTION');
      }
      
      // Step 2: Create or use existing chat
      let chatId = taskId;
      if (!chatId) {
        const id = uid('tsk');
        const title = userText.slice(0, 100);
        const language = /[\u0600-\u06ff]/.test(userText) ? 'ar' : /[a-z]/i.test(userText) ? 'en' : getSetting('language');
        db.run('INSERT INTO tasks (id, title, description, language, created_at, updated_at) VALUES (?,?,?,?,?,?)', 
          [id, title, userText, language, now(), now()]);
        chatId = id;
      }
      
      // Step 3: Send as debate to all council members
      const task = must(db.get('SELECT * FROM tasks WHERE id = ?', [chatId]));
      engine.assertCanStart();
      const messageId = db.tx(() => {
        const m = chair.record(task, userText, 'question', []);
        need(m, 'TEXT_REQUIRED');
        return m;
      });
      
      // Start the debate
      const meetingId = engine.create(task, null, null, messageId);
      
      // Wait for meeting to complete (poll every 2 seconds)
      let meeting;
      let attempts = 0;
      const maxAttempts = 60; // 2 minutes max
      
      while (attempts < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, 2000));
        meeting = db.get('SELECT * FROM meetings WHERE id = ?', [meetingId]);
        
        if (meeting.status === 'completed' || meeting.status === 'failed' || meeting.status === 'cancelled') {
          break;
        }
        attempts++;
      }
      
      if (meeting.status !== 'completed') {
        throw new AppError(500, 'MEETING_TIMEOUT');
      }
      
      // Step 4: Get all responses from the meeting
      const responses = db.all(`
        SELECT r.*, m.role_key, m.name_ar, m.name_en
        FROM responses r
        JOIN meeting_members m ON m.member_id = r.member_id AND m.meeting_id = r.meeting_id
        WHERE r.meeting_id = ? AND r.status = 'ok'
        ORDER BY r.created_at
      `, [meetingId]);
      
      // Step 5: Convert each response to speech
      const audioResponses = [];
      for (const response of responses) {
        try {
          const speech = await gateway.textToSpeech({
            provider: 'cloudflare',
            model: '@cf/deepgram/aura-2-en',
            text: response.content,
          });
          
          const base64 = btoa(String.fromCharCode(...new Uint8Array(speech.audio)));
          audioResponses.push({
            memberId: response.member_id,
            name: { ar: response.name_ar, en: response.name_en },
            role: response.role_key,
            content: response.content,
            audio: `data:${speech.contentType};base64,${base64}`,
          });
        } catch (err) {
          console.error('TTS failed for response:', err);
          // Continue with other responses
        }
      }
      
      return {
        ok: true,
        chatId,
        meetingId,
        transcribedText: userText,
        responses: audioResponses,
      };
      
    } catch (err) {
      if (err instanceof AppError) throw err;
      console.error('Voice meeting failed:', err);
      throw new AppError(500, 'VOICE_MEETING_FAILED');
    }
  });

  // ---- Work Call: Smart voice call system for Work mode ----
  // Start a call session
  on('POST', '/work/call/start', async ({ body }) => {
    const { taskId, input, audio } = body;
    if (!input && !audio) throw new AppError(400, 'MISSING_INPUT');

    let userText = input || '';

    if (audio && !userText) {
      try {
        const transcription = await gateway.transcribeAudio({
          provider: 'cloudflare',
          model: '@cf/deepgram/nova-3',
          audio: Uint8Array.from(atob(audio.split(',')[1]), c => c.charCodeAt(0)),
        });
        userText = transcription.text;
      } catch (err) {
        console.error('Transcription failed:', err);
        throw new AppError(500, 'TRANSCRIPTION_FAILED');
      }
    }

    if (!userText || userText.trim().length < 2) throw new AppError(400, 'EMPTY_INPUT');

    let chatId = taskId;
    if (!chatId) {
      const id = uid('tsk');
      const title = userText.slice(0, 100);
      const language = /[\u0600-\u06ff]/.test(userText) ? 'ar' : /[a-z]/i.test(userText) ? 'en' : getSetting('language');
      db.run('INSERT INTO tasks (id, title, description, language, created_at, updated_at) VALUES (?,?,?,?,?,?)',
        [id, title, userText, language, now(), now()]);
      chatId = id;
    }

    const sessionId = uid('call');
    db.run('INSERT INTO call_sessions (id, task_id, user_input, status, created_at, updated_at) VALUES (?,?,?,?,?,?)',
      [sessionId, chatId, userText, 'active', now(), now()]);

    const members = db.all('SELECT * FROM members WHERE enabled = 1 ORDER BY seat');
    const chair = members.find((m) => m.is_chair);
    const agents = members.filter((m) => !m.is_chair);

    const speakerOrder = [];
    let order = 0;

    speakerOrder.push({ memberId: chair.id, order: order++, role: 'introduction' });
    for (const agent of agents) {
      speakerOrder.push({ memberId: agent.id, order: order++, role: 'contribution' });
    }

    for (const sp of speakerOrder) {
      db.run('INSERT INTO call_speakers (session_id, member_id, speak_order, role, status) VALUES (?,?,?,?,?)',
        [sessionId, sp.memberId, sp.order, sp.role, 'pending']);
    }

    db.run('UPDATE call_sessions SET language = ?, member_count = ?, updated_at = ? WHERE id = ?',
      [getSetting('language'), members.length, now(), sessionId]);

    return {
      ok: true,
      sessionId,
      taskId: chatId,
      userText,
      speakers: speakerOrder,
      members: members.map((m) => ({
        id: m.id,
        name: { ar: m.name_ar, en: m.name_en },
        role: m.role_key,
        avatar: m.avatar || m.role_key,
        isChair: !!m.is_chair,
      })),
    };
  });

  // Get a specific speaker's response + audio
  on('POST', '/work/call/speak', async ({ body }) => {
    const { sessionId, memberId } = body;
    if (!sessionId || !memberId) throw new AppError(400, 'MISSING_PARAMS');

    const session = must(db.get('SELECT * FROM call_sessions WHERE id = ?', [sessionId]));
    if (session.status !== 'active') throw new AppError(400, 'SESSION_INACTIVE');

    const member = must(db.get('SELECT * FROM members WHERE id = ?', [memberId]));
    const speaker = must(db.get('SELECT * FROM call_speakers WHERE session_id = ? AND member_id = ? AND status = ?', [sessionId, memberId, 'pending']));

    const lang = session.language || getSetting('language') || 'ar';

    const rolePrompt = speaker.role === 'introduction'
      ? `أنت ${member.name_ar}، رئيسة المجلس. قدّمي موضوع النقاش بكلمات موجزة ورحّبي بالمستخدم. سؤال المستخدم: "${session.user_input}". لا تكتبي أكثر من 3 جمل.`
      : member.role_key === 'critic'
        ? `أنت ${member.name_ar}، الناقد. اختبر الافتراضات وابحث عن الثغرات في: "${session.user_input}". كن موجزاً (3-5 جمل).`
        : member.role_key === 'researcher'
          ? `أنت ${member.name_ar}، الباحثة. وسّعي الخيارات واقترحي حلولاً لـ: "${session.user_input}". كوني موجزة (3-5 جمل).`
          : `أنت ${member.name_ar}، المهندس. حوّل الفكرة إلى خطوات عملية لـ: "${session.user_input}". كن موجزاً (3-5 جمل).`;

    let responseText = '';
    try {
      const out = await gateway.generate({
        provider: member.provider_id,
        model: member.model,
        user: rolePrompt,
        maxTokens: 400,
        json: false,
        purpose: 'call:speak',
        memberId: member.id,
      });
      responseText = stripThinking(out.text || '').trim();
    } catch (err) {
      console.error('Member response failed:', err);
      responseText = 'عذراً، حدث خطأ في الاتصال.';
    }

    let audioData = null;
    try {
      const speech = await gateway.textToSpeech({
        provider: 'cloudflare',
        model: '@cf/deepgram/aura-2-en',
        text: responseText,
      });
      audioData = `data:${speech.contentType};base64,${btoa(String.fromCharCode(...new Uint8Array(speech.audio)))}`;
    } catch (err) {
      console.error('TTS failed:', err);
    }

    db.run('UPDATE call_speakers SET status = ?, response_text = ?, audio_data = ?, updated_at = ? WHERE session_id = ? AND member_id = ? AND speak_order = ?',
      ['completed', responseText, audioData, now(), sessionId, memberId, speaker.speak_order]);

    return { ok: true, memberId, text: responseText, audio: audioData };
  });

  // Get chair's summary
  on('POST', '/work/call/summary', async ({ body }) => {
    const { sessionId } = body;
    if (!sessionId) throw new AppError(400, 'MISSING_SESSION');

    const session = must(db.get('SELECT * FROM call_sessions WHERE id = ?', [sessionId]));
    const chair = must(db.get('SELECT * FROM members WHERE is_chair = 1 AND enabled = 1'));

    const responses = db.all('SELECT cs.response_text, m.name_ar, m.role_key FROM call_speakers cs JOIN members m ON m.id = cs.member_id WHERE cs.session_id = ? AND cs.status = ? ORDER BY cs.speak_order',
      [sessionId, 'completed']);

    const summaryPrompt = responses.map((r) => `${r.name_ar}: ${r.response_text}`).join('\n');

    let summaryText = '';
    try {
      const out = await gateway.generate({
        provider: chair.provider_id,
        model: chair.model,
        user: `أنت ${chair.name_ar}، رئيسة المجلس. لخّصي النقاش التالي في 3-4 جمل:\n\n${summaryPrompt}\n\nسؤال المستخدم: "${session.user_input}"`,
        maxTokens: 400,
        json: false,
        purpose: 'call:summary',
        memberId: chair.id,
      });
      summaryText = stripThinking(out.text || '').trim();
    } catch (err) {
      summaryText = 'شكراً لمشاركتك. تم تسجيل جميع الآراء.';
    }

    let audioData = null;
    try {
      const speech = await gateway.textToSpeech({
        provider: 'cloudflare',
        model: '@cf/deepgram/aura-2-en',
        text: summaryText,
      });
      audioData = `data:${speech.contentType};base64,${btoa(String.fromCharCode(...new Uint8Array(speech.audio)))}`;
    } catch (err) {
      console.error('Summary TTS failed:', err);
    }

    db.run('UPDATE call_sessions SET status = ?, summary = ?, ended_at = ? WHERE id = ?',
      ['completed', summaryText, now(), sessionId]);

    return { ok: true, text: summaryText, audio: audioData };
  });

  // Handle user input during call
  on('POST', '/work/call/user-input', async ({ body }) => {
    const { sessionId, text, audio } = body;
    if (!sessionId) throw new AppError(400, 'MISSING_SESSION');

    let userText = text || '';
    if (audio && !userText) {
      try {
        const transcription = await gateway.transcribeAudio({
          provider: 'cloudflare',
          model: '@cf/deepgram/nova-3',
          audio: Uint8Array.from(atob(audio.split(',')[1]), c => c.charCodeAt(0)),
        });
        userText = transcription.text;
      } catch (err) {
        throw new AppError(500, 'TRANSCRIPTION_FAILED');
      }
    }

    if (!userText || userText.trim().length < 2) throw new AppError(400, 'EMPTY_INPUT');

    const session = must(db.get('SELECT * FROM call_sessions WHERE id = ?', [sessionId]));
    const members = db.all('SELECT * FROM members WHERE enabled = 1 ORDER BY seat');
    const chair = members.find((m) => m.is_chair);
    const agents = members.filter((m) => !m.is_chair);

    const maxOrder = db.get('SELECT MAX(speak_order) as max_order FROM call_speakers WHERE session_id = ?', [sessionId])?.max_order || 0;

    const newSpeakers = [];
    let order = maxOrder + 1;

    newSpeakers.push({ memberId: chair.id, order: order++ });
    if (agents.length > 0) newSpeakers.push({ memberId: agents[0].id, order: order++ });
    if (agents.length > 1) newSpeakers.push({ memberId: agents[1].id, order: order++ });

    for (const sp of newSpeakers) {
      db.run('INSERT INTO call_speakers (session_id, member_id, speak_order, role, status, context_input) VALUES (?,?,?,?,?,?)',
        [sessionId, sp.memberId, sp.order, 'follow_up', 'pending', userText]);
    }

    // Reset session to active for new round
    db.run('UPDATE call_sessions SET status = ?, user_input = ?, updated_at = ? WHERE id = ?',
      ['active', session.user_input + '\n---\n' + userText, now(), sessionId]);

    return { ok: true, text: userText, nextSpeakers: newSpeakers };
  });

  // End the call session
  on('POST', '/work/call/end', async ({ body }) => {
    const { sessionId } = body;
    if (!sessionId) throw new AppError(400, 'MISSING_SESSION');
    db.run('UPDATE call_sessions SET status = ?, ended_at = ? WHERE id = ?', ['ended', now(), sessionId]);
    return { ok: true };
  });

  // meetings
  on('GET', '/meetings', ({ q }) => {
    const w = []; const a = [];
    if (q.status === 'active') w.push(`m.status IN ('running','paused','interrupted')`);
    else if (q.status === 'closed') w.push(`m.status IN ('completed','cancelled','failed')`);
    else if (q.status) { w.push('m.status = ?'); a.push(q.status); }
    if (q.outcome) { w.push('EXISTS (SELECT 1 FROM decisions d WHERE d.meeting_id = m.id AND d.is_final = 1 AND d.outcome = ?)'); a.push(q.outcome); }
    const text = clean(q.q, 100);
    if (text) {
      const like = `%${text.replace(/[%_\\]/g, '\\$&')}%`;
      w.push(`(t.title LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM decisions d WHERE d.meeting_id = m.id AND d.title LIKE ? ESCAPE '\\')
        OR EXISTS (SELECT 1 FROM work_replies r WHERE r.meeting_id = m.id AND r.kind = 'result' AND r.content LIKE ? ESCAPE '\\'))`);
      a.push(like, like, like, like);
    }
    return listMeetings(`${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY m.number DESC LIMIT 200`, a);
  });
  on('GET', '/meetings/:id', ({ p, q }) => {
    if (q.rev) {
      const r = must(db.get('SELECT rev FROM meetings WHERE id = ?', [p.id])).rev;
      if (String(r) === q.rev) return { unchanged: true, rev: r };
    }
    return meetingView(p.id);
  });
  on('POST', '/meetings/:id/stop', async ({ p }) => { await engine.stop(p.id); return meetingView(p.id); });
  on('POST', '/meetings/:id/resume', ({ p }) => { engine.resume(p.id); return meetingView(p.id); });
  on('DELETE', '/meetings/:id', ({ p }) => {
    const m = must(db.get('SELECT * FROM meetings WHERE id = ?', [p.id]));
    if (m.status === 'running') throw new AppError(409, 'MEETING_RUNNING');
    db.run('DELETE FROM meetings WHERE id = ?', [p.id]);
    if (!db.get('SELECT id FROM meetings WHERE task_id = ? LIMIT 1', [m.task_id])) db.run(`UPDATE tasks SET status = 'draft' WHERE id = ?`, [m.task_id]);
    return { ok: true };
  });

  on('GET', '/objections', ({ q }) => {
    const w = []; const a = [];
    if (q.meeting) { w.push('o.meeting_id = ?'); a.push(q.meeting); }
    if (q.severity) { w.push('o.severity = ?'); a.push(q.severity); }
    if (q.status) { w.push('o.status = ?'); a.push(q.status); }
    const rows = objectionRows(w.length ? `WHERE ${w.join(' AND ')}` : '', a);
    const sources = new Map([...new Set(rows.map((o) => o.meeting_id))].map((id) => [id, db.all('SELECT number, url, title FROM sources WHERE meeting_id = ? ORDER BY number', [id])]));
    return rows.map((o) => ({ ...o, sources: sources.get(o.meeting_id) }));
  });

  on('GET', '/decisions', () => db.all(
    `SELECT d.*, m.number AS meeting_number, t.title AS task_title FROM decisions d JOIN meetings m ON m.id = d.meeting_id JOIN tasks t ON t.id = m.task_id
     WHERE d.is_final = 1 ORDER BY d.created_at DESC LIMIT 200`).map(decisionView));

  // members
  on('GET', '/members', () => db.all('SELECT * FROM members ORDER BY seat').map(memberView));
  on('POST', '/members/auto-assign', () => { autoAssign(); return db.all('SELECT * FROM members ORDER BY seat').map(memberView); });
  on('PUT', '/members/:id', ({ p, body }) => {
    const m = must(db.get('SELECT * FROM members WHERE id = ?', [p.id]));
    const next = {
      name_ar: clean(body.name_ar ?? m.name_ar, 60), name_en: clean(body.name_en ?? m.name_en, 60),
      persona: clean(body.persona ?? m.persona, 1500), provider_id: body.provider_id ?? m.provider_id, model: clean(body.model ?? m.model, 160),
      enabled: (body.enabled ?? !!m.enabled) ? 1 : 0, is_chair: (body.is_chair ?? !!m.is_chair) ? 1 : 0,
    };
    need(next.name_ar && next.name_en, 'NAME_REQUIRED');
    need(CHAT_IDS.includes(next.provider_id), 'PROVIDER_UNKNOWN'); // a search service cannot hold a seat
    if (next.provider_id !== m.provider_id || next.model !== m.model) {
      need(PROVIDERS[next.provider_id].freeGeneration, 'NO_FREE_API');
      // OpenRouter's defaults are accepted before the price list has been read; the gateway still verifies them.
      const pending = PROVIDERS[next.provider_id].models === null && !db.get('SELECT 1 AS x FROM models WHERE provider_id = ? LIMIT 1', [next.provider_id]) && /[:-]free$/.test(next.model);
      need(pending || gateway.modelIsFree(next.provider_id, next.model), 'MODEL_NOT_FREE', { model: next.model });
    }
    if (!next.enabled && m.enabled) need(db.get('SELECT COUNT(*) AS n FROM members WHERE enabled = 1').n > 2, 'NOT_ENOUGH_MEMBERS');
    if (m.is_chair && (!next.is_chair || !next.enabled)) throw new AppError(400, 'CHAIR_REQUIRED');
    if (next.is_chair && !next.enabled) throw new AppError(400, 'CHAIR_REQUIRED');
    // Alias uniqueness: no two members may share the same display name (Arabic or English).
    const dupAr = db.get('SELECT id FROM members WHERE id != ? AND name_ar = ?', [p.id, next.name_ar]);
    const dupEn = db.get('SELECT id FROM members WHERE id != ? AND name_en = ?', [p.id, next.name_en]);
    if (dupAr || dupEn) throw new AppError(409, 'ALIAS_TAKEN');
    db.tx(() => {
      if (next.is_chair && !m.is_chair) db.run('UPDATE members SET is_chair = 0');
      db.run('UPDATE members SET name_ar=?, name_en=?, persona=?, provider_id=?, model=?, enabled=?, is_chair=?, updated_at=? WHERE id=?',
        [next.name_ar, next.name_en, next.persona, next.provider_id, next.model, next.enabled, next.is_chair, now(), p.id]);
    });
    return db.all('SELECT * FROM members ORDER BY seat').map(memberView);
  });
  on('POST', '/members/:id/reset', ({ p }) => {
    const d = DEFAULT_MEMBERS.find((x) => x.id === p.id);
    must(d);
    db.run(`UPDATE members SET name_ar=?, name_en=?, persona='', provider_id=?, model=?, updated_at=? WHERE id=?`,
      [d.name_ar, d.name_en, d.provider_id, d.model, now(), p.id]);
    return db.all('SELECT * FROM members ORDER BY seat').map(memberView);
  });

  // providers
  const providerId = (p) => { if (!PROVIDER_IDS.includes(p.id)) throw new AppError(404, 'PROVIDER_UNKNOWN'); return p.id; };
  on('GET', '/providers', () => PROVIDER_IDS.map(providerView));
  on('PUT', '/providers/:id', ({ p, body }) => {
    const id = providerId(p);
    const r = db.get('SELECT * FROM providers WHERE id = ?', [id]);
    const model = body.model === undefined ? r.model : clean(body.model, 160);
    if (model !== r.model) need(gateway.modelIsFree(id, model), 'MODEL_NOT_FREE', { model });
    let cap = r.daily_cap;
    if (body.dailyCap !== undefined) {
      cap = body.dailyCap === null || body.dailyCap === '' ? null : Number(body.dailyCap);
      need(cap === null || (Number.isInteger(cap) && cap >= 0 && cap <= 100000), 'CAP_INVALID');
    }
    const ack = body.noBilling === undefined ? r.no_billing_ack_at : (body.noBilling ? now() : null);
    const relay = body.relay === undefined ? r.relay_ack_at : (body.relay ? now() : null);
    const enabled = body.enabled === undefined ? r.enabled : (body.enabled ? 1 : 0);
    db.run('UPDATE providers SET model=?, daily_cap=?, no_billing_ack_at=?, relay_ack_at=?, enabled=?, updated_at=? WHERE id=?', [model, cap, ack, relay, enabled, now(), id]);
    return providerView(id);
  });
  on('PUT', '/providers/:id/key', async ({ p, body }) => {
    const id = providerId(p);
    const key = String(body.key ?? '').trim();
    need(key.length >= 12 && key.length <= 400 && /^[\x21-\x7e]+$/.test(key), 'KEY_FORMAT');
    if (!CONNECTORS[id].looksLikeKey(key)) {
      const other = PROVIDER_IDS.find((x) => x !== id && x !== 'mistral' && CONNECTORS[x].looksLikeKey(key));
      need(!other, 'KEY_WRONG_PROVIDER', { other: other && PROVIDERS[other].name });
    }
    const cipher = await vault.encrypt(key);
    db.tx(() => {
      // A new key may belong to another account: earlier tests, confirmations and locks no longer apply.
      db.run(`UPDATE providers SET shared=0, key_cipher=?, key_hint=?, key_saved_at=?, no_billing_ack_at=NULL, account=NULL,
                test_status='untested', test_code=NULL, test_message=NULL, tested_at=NULL, updated_at=? WHERE id=?`,
      [cipher, `••••${key.slice(-4)}`, now(), now(), id]);
      db.run(`DELETE FROM circuits WHERE scope LIKE ?`, [`${id}|%`]);
      db.run('UPDATE usage_daily SET reported_limit = NULL, reported_remaining = NULL, reported_at = NULL WHERE scope LIKE ?', [`${id}|%`]);
      // The first xKiro key makes its free Qwen model the chair, unless the chair already has a provider with a key.
      if (id === CHAIR_DEFAULT.provider) {
        const chair = db.get('SELECT id, provider_id FROM members WHERE is_chair = 1');
        const hasKey = (pid) => !!db.get('SELECT key_cipher FROM providers WHERE id = ?', [pid])?.key_cipher;
        if (chair && !hasKey(chair.provider_id)) db.run('UPDATE members SET provider_id = ?, model = ?, updated_at = ? WHERE id = ?', [id, CHAIR_DEFAULT.model, now(), chair.id]);
      }
    });
    return providerView(id);
  });
  on('DELETE', '/providers/:id/key', ({ p }) => {
    const id = providerId(p);
    dropKey(id);
    return providerView(id);
  });
  on('POST', '/providers/:id/test', ({ p }) => testProvider(providerId(p)));
  on('POST', '/providers/:id/models', async ({ p }) => {
    const id = providerId(p);
    if (!CHAT_IDS.includes(id)) throw new AppError(404, 'NOT_FOUND');
    if (!CONNECTORS[id].publicCatalogue && !db.get('SELECT key_cipher FROM providers WHERE id = ?', [id]).key_cipher) throw new AppError(409, 'NO_KEY');
    try { await gateway.refreshModels(id); } catch (err) {
      if (err instanceof CallError) throw new AppError(502, err.code, { message: err.detail.message });
      throw err;
    }
    return providerView(id);
  });
  on('POST', '/providers/:id/unlock', ({ p }) => {
    // Clears a financial lock after the user has fixed the account. The next paid signal locks it again.
    const id = providerId(p);
    db.run('DELETE FROM circuits WHERE scope = ?', [`${id}|*`]);
    db.run('UPDATE providers SET no_billing_ack_at = NULL WHERE id = ? AND shared = 0', [id]);
    return providerView(id);
  });

  // Every model the connected providers offer for free, for picking one to talk to.
  on('GET', '/ais', () => CHAT_IDS.filter((id) => PROVIDERS[id].freeGeneration).map((id) => {
    const v = providerView(id); const blocker = v.hasKey ? (v.lock?.code || (v.blocker === 'MODEL_NOT_FREE' ? null : v.blocker)) : 'NO_KEY'; const rank = (m) => (PROVIDERS[id].preferred || []).indexOf(m.id) >>> 0; // unlisted ones last
    return {
      id, name: v.name, hasKey: v.hasKey, shared: v.shared, test: v.test, blocker, quota: v.quotas[0],
      until: blocker ? (/^QUOTA/.test(blocker) ? v.quotas[0]?.resetAt : v.lock?.until) ?? null : null, // a pause that ends by itself
      models: v.models.filter((m) => m.id !== 'openrouter/free' && !m.id.startsWith('~')).sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
        .map((m) => ({ id: `${id}|${m.id}`, model: m.id, name: modelName(m.label, m.id), blocker: gateway.blocker(id, m.id), unproven: (PROVIDERS[id].unproven || []).includes(m.id), seats: db.all('SELECT role_key FROM members WHERE enabled = 1 AND provider_id = ? AND model = ? ORDER BY seat', [id, m.id]).map((x) => x.role_key) })),
    };
  }));

  // ---- keys the owner keeps on the host --------------------------------------------------------
  // The device holds only the owner's code, encrypted like a key. The host swaps it for the real key.
  function hasCode() { return !!db.get(`SELECT key FROM settings WHERE key = 'shared_code'`); }
  function dropKey(id) {
    db.run(`UPDATE providers SET shared=0, key_cipher=NULL, key_hint=NULL, key_saved_at=NULL, no_billing_ack_at=NULL, account=NULL,
              test_status='untested', test_code=NULL, test_message=NULL, tested_at=NULL, updated_at=? WHERE id=?`, [now(), id]);
  }
  function forgetCode() {
    db.tx(() => { db.run(`DELETE FROM settings WHERE key = 'shared_code'`); for (const r of db.all('SELECT id FROM providers WHERE shared = 1')) dropKey(r.id); });
  }
  async function useCode(code) {
    const listed = (await shared.list(code)).filter((id) => PROVIDER_IDS.includes(id));
    const cipher = await vault.encrypt(`council-${code}`);
    const fresh = [];
    db.tx(() => {
      db.run('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?,?,?)', ['shared_code', JSON.stringify(cipher), now()]);
      for (const r of db.all('SELECT id FROM providers WHERE shared = 1')) if (!listed.includes(r.id)) dropKey(r.id);
      for (const id of listed) {
        const r = db.get('SELECT key_cipher, shared FROM providers WHERE id = ?', [id]);
        if (r.key_cipher && !r.shared) continue; // a key pasted on this device goes first
        if (!r.shared) fresh.push(id);
        // Entering the code is the consent: the host is the owner's own, and it lets only free models through.
        db.run('UPDATE providers SET shared=1, key_cipher=?, key_hint=NULL, key_saved_at=?, no_billing_ack_at=?, relay_ack_at=?, enabled=CASE WHEN shared=1 THEN enabled ELSE 1 END, updated_at=? WHERE id=?', [cipher, now(), now(), now(), now(), id]);
        if (!r.shared) db.run(`DELETE FROM circuits WHERE scope LIKE ?`, [`${id}|%`]);
      }
    });
    // Accounts the provider had turned down may have been put right since.
    const stale = db.all(`SELECT id FROM providers WHERE shared = 1 AND test_status = 'failed' AND tested_at < ?`, [now() - 6 * 3600 * 1000]).map((r) => r.id);
    const tried = [...new Set([...fresh, ...stale])];
    const steps = await Promise.all(tried.map((id) => testProvider(id)));
    const opened = tried.filter((id, i) => CHAT_IDS.includes(id) && steps[i].provider.models.length && !['AUTH_INVALID', 'GITHUB_LINK_REQUIRED'].includes(steps[i].provider.test.code));
    if (opened.length) autoAssign({ spread: true });
    return { on: true, changed: tried.length > 0 };
  }
  const listFailed = (err) => new AppError(err.code === 'CODE_WRONG' ? 403 : 502, err.code === 'CODE_WRONG' ? 'CODE_WRONG' : 'NETWORK');
  on('POST', '/shared', async ({ body }) => {
    if (!shared) throw new AppError(404, 'NOT_FOUND');
    const code = clean(body.code, 60).toUpperCase().replace(/[^A-Z0-9]/g, '');
    need(code.length === 16, 'CODE_WRONG');
    try { return await useCode(code); } catch (err) { if (err instanceof AppError) throw err; throw listFailed(err); }
  });
  // At every start: providers the owner added since are connected, removed ones are dropped.
  on('POST', '/shared/sync', async () => {
    const kept = shared && parseJson(db.get(`SELECT value FROM settings WHERE key = 'shared_code'`)?.value);
    if (!kept) return { on: false, changed: false };
    try { return await useCode((await vault.decrypt(kept)).replace('council-', '')); } catch (err) {
      if (err.code !== 'CODE_WRONG') return { on: true, changed: false }; // offline: what is connected stays
      forgetCode(); return { on: false, changed: true };
    }
  });
  on('DELETE', '/shared', () => { forgetCode(); return { on: false }; });

  // monitor
  on('GET', '/monitor', () => {
    const since = now() - 24 * 3600 * 1000;
    return {
      now: now(), providers: PROVIDER_IDS.map(providerView),
      last24h: Object.fromEntries(PROVIDER_IDS.map((id) => [id, db.get(
        `SELECT COUNT(*) AS calls, SUM(CASE WHEN outcome='ok' THEN 1 ELSE 0 END) AS ok, SUM(CASE WHEN outcome='error' THEN 1 ELSE 0 END) AS errors,
           SUM(CASE WHEN outcome='blocked' THEN 1 ELSE 0 END) AS blocked, AVG(CASE WHEN outcome='ok' THEN latency_ms END) AS latency,
           SUM(COALESCE(tokens_in,0)+COALESCE(tokens_out,0)) AS tokens, SUM(COALESCE(cost,0)) AS cost
         FROM call_logs WHERE provider_id = ? AND at >= ?`, [id, since])])),
      days: db.all('SELECT * FROM usage_daily ORDER BY day DESC LIMIT 60'),
      today: Object.fromEntries(PROVIDER_IDS.map((id) => [id, dayKey(id, now())])),
    };
  });
  on('GET', '/logs', ({ q }) => {
    const w = []; const a = [];
    if (PROVIDER_IDS.includes(q.provider)) { w.push('provider_id = ?'); a.push(q.provider); }
    if (['ok', 'error', 'blocked'].includes(q.outcome)) { w.push('outcome = ?'); a.push(q.outcome); }
    return db.all(`SELECT * FROM call_logs ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY at DESC, rowid DESC LIMIT 200`, a);
  });

  // settings and data
  on('GET', '/settings', () => Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((k) => [k, getSetting(k)])));
  on('PUT', '/settings', ({ body }) => {
    for (const [k, v] of Object.entries(body)) {
      need(SETTING_RULES[k]?.(v), 'SETTING_INVALID', { key: k });
      db.run('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?,?,?)', [k, JSON.stringify(v), now()]);
    }
    return Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((k) => [k, getSetting(k)]));
  });
  on('GET', '/export', () => {
    const tables = ['tasks', 'members', 'meetings', 'meeting_members', 'rounds', 'responses', 'shares', 'objections', 'rebuttals', 'objection_reviews', 'decisions', 'votes', 'searches', 'sources', 'briefs', 'brief_messages', 'parts', 'work_replies', 'usage_daily', 'call_logs', 'settings'];
    return {
      app: 'AI Council', version: APP_VERSION, exportedAt: new Date(now()).toISOString(), note: 'API keys are not included.',
      data: Object.fromEntries(tables.map((t) => [t, db.all(`SELECT * FROM ${t}${t === 'settings' ? ` WHERE key <> 'shared_code'` : ''}`)])),
    };
  });
  on('POST', '/import', ({ body }) => {
    const d = body && body.data;
    if (!d || typeof d !== 'object') throw new AppError(400, 'IMPORT_BAD_FORMAT');
    const tables = Object.keys(d);
    let count = 0;
    db.tx(() => {
      for (const t of tables) {
        if (!Array.isArray(d[t])) continue;
        try { db.run(`DELETE FROM ${t}`); } catch { /* table might not exist */ continue; }
        for (const row of d[t]) {
          const cols = Object.keys(row);
          db.run(`INSERT OR REPLACE INTO ${t} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map((c) => row[c]));
          count++;
        }
      }
    });
    return { ok: true, rows: count };
  });

  async function handle({ method, path, query = {}, body = {} }) {
    try {
      let known = false;
      for (const r of routes) {
        const m = r.re.exec(path);
        if (!m) continue;
        known = true;
        if (r.method !== method) continue;
        return { status: 200, json: await r.fn({ p: m.groups || {}, q: query, body: body && typeof body === 'object' ? body : {} }) };
      }
      throw new AppError(known ? 405 : 404, known ? 'METHOD_NOT_ALLOWED' : 'NOT_FOUND');
    } catch (err) {
      if (err instanceof AppError) return { status: err.status, json: { error: { code: err.code, ...err.detail } } };
      onError(err);
      return { status: 500, json: { error: { code: 'INTERNAL' } } };
    }
  }

  return { handle, engine, chair, gateway, db, limitsFor };
}
