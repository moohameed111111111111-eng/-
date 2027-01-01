import { PROVIDERS, SEARCH_ID } from './policy.js';
import { NORMALISE, extractJson } from './parse.js';
import { REASK, buildPrompt, queryPrompt } from './prompts.js';
import { CONTINUE, workPrompt } from './work-prompts.js';
import { executeDropboxAction, uploadFiles, producedFiles, dropboxContextOf, isDropboxAction, isUploadAction } from './dropbox-actions.mjs';
import { debatedTask } from './talk.js';
import { browseFor } from './browse.js';
import { AppError, clean, parseJson, sleep, uid } from './util.js';

export const STAGES = ['independent', 'sharing', 'discussion', 'objections', 'rebuttals', 'review', 'decision'];
export const WORK_STAGES = ['parts', 'notes', 'revise', 'result']; // a task led by the chair
const MIN_VOICES = 2;
const MAX_VERSIONS = 2;
const MAX_QUERIES = 2; // one Tavily credit each
const MAX_SOURCES = 6;
const MIN_SCORE = 0.25; // the search engine's own relevance figure; below this the pages are about something else

// These cost a member one round, not the whole meeting: the next round tries again.
const TRANSIENT = new Set(['TIMEOUT', 'NETWORK', 'SERVER', 'UPSTREAM_BUSY', 'EMPTY', 'RATE_MINUTE', 'BAD_REQUEST', 'TOO_LARGE', 'TOO_LONG', 'JSON_MODE_FAILED']);

// Short stages reserve fewer output tokens, which matters under per-minute token limits.
const OUTPUT_SHARE = { proposal: 1, discussion: 0.8, objections: 0.8, rebuttals: 0.8, review: 0.9, decision: 1, vote: 0.5 };
// For a model that may write only about 1,000 tokens a minute: smaller reservations mean shorter waits.
// Sizes come from real sessions, where these replies used 90 to 490 tokens.
const TIGHT_SHARE = { proposal: 1, discussion: 0.5, objections: 0.5, rebuttals: 0.8, review: 0.75, decision: 1, vote: 0.3 };
const KEEP_SHORT = {
  ar: (n) => `\n\nاجعل ردك كله أقصر من ${n} كلمة، وأكمل صيغة JSON حتى نهايتها.`,
  en: (n) => `\n\nKeep the whole reply under ${n} words, and finish the JSON completely.`,
};

export const KEEP_SHORT_TEXT = {
  ar: (n) => `\n\nاجعل ردك كله أقصر من ${n} كلمة، وأكمله حتى نهايته.`,
  en: (n) => `\n\nKeep the whole reply under ${n} words, and finish it completely.`,
};
export const CUT = /^(length|max_tokens)$/i;
export const stripThinking = (s) => String(s || '').replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^[\s\S]*<\/think>/i, '').trim();

// Joins a continuation, dropping words the model repeated at the seam.
export function join(a, b) {
  for (let n = Math.min(200, a.length, b.length); n >= 12; n--) if (a.endsWith(b.slice(0, n))) return a + b.slice(n);
  // A break inside a word is glued; a new block starts on a new line.
  return /^([#|>-]|\d+[.)]\s)/.test(b) ? `${a}\n${b}` : `${a}${/[\s]$/.test(a) || /^[\s.,،؛:)]/.test(b) ? '' : ' '}${b}`;
}

// Text replies end with a line of dashes and a short remark: what changed, or what the user must check.
export function splitWork(kind, raw) {
  let text = raw.replace(/^```(?:markdown|md)?\s*\n([\s\S]*)\n```\s*$/i, '$1').trim();
  const data = {};
  if (kind === 'revision' || kind === 'result') {
    const at = [...text.matchAll(/^\s*(?:-{3,}|\*{3,}|—{2,})\s*$/gm)].at(-1);
    const tail = at && text.slice(at.index + at[0].length).trim();
    if (tail && tail.length < 1800 && at.index > text.length * 0.3) { data.remark = tail; text = text.slice(0, at.index).trim(); }
  }
  if (kind === 'result') {
    const m = /^#{1,3}\s+(.+)$/m.exec(text.split('\n').slice(0, 3).join('\n'));
    data.title = clean((m ? m[1] : text.split('\n')[0]).replace(/[*_`#]/g, '').replace(/\s*\[S\d+[^\]]*\]/g, ''), 200);
    if (m && text.startsWith(m[0])) text = text.slice(m[0].length).trim();
  }
  return { content: text, data };
}

class Halt extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }

// Runs meetings. All state lives in the database and every step checks what already exists,
// so a stopped or interrupted meeting resumes without repeating a call that already succeeded.
export class Engine {
  constructor({ db, gateway, now = Date.now, getSetting, wait = sleep, onError = () => {} }) {
    Object.assign(this, { db, gateway, now, getSetting, wait, onError });
    this.running = new Map(); // meetingId -> { controller, done }
  }

  touch(id) { this.db.run('UPDATE meetings SET rev = rev + 1, updated_at = ? WHERE id = ?', [this.now(), id]); }

  activity(id, memberId, activity, waitUntil = null) {
    this.db.run('UPDATE meeting_members SET activity = ?, wait_until = ? WHERE meeting_id = ? AND member_id = ?', [activity, waitUntil, id, memberId]);
    this.touch(id);
  }

  recoverAfterRestart() {
    this.db.run(`UPDATE meetings SET status = 'interrupted', stop_code = 'APP_RESTARTED', rev = rev + 1 WHERE status = 'running'`);
    this.db.run(`UPDATE meeting_members SET activity = 'idle', wait_until = NULL`);
    this.db.run(`UPDATE searches SET status = 'failed', code = 'APP_RESTARTED' WHERE status = 'running'`);
    this.db.run(`UPDATE parts SET status = 'waiting' WHERE status = 'working'`);
  }

  // Throws the reason a session cannot start now. Returns the seated members.
  // memberIds (voice calls) seats only that chosen subset of the enabled members.
  assertCanStart(memberIds = null) {
    let members = this.db.all('SELECT * FROM members WHERE enabled = 1 ORDER BY seat');
    if (Array.isArray(memberIds) && memberIds.length) {
      const picked = new Set(memberIds.map(String));
      members = members.filter((m) => picked.has(String(m.id)));
    }
    if (members.length < MIN_VOICES) throw new AppError(409, 'NOT_ENOUGH_MEMBERS');
    if (this.db.get(`SELECT id FROM meetings WHERE status = 'running'`)) throw new AppError(409, 'LIVE_ALREADY_RUNNING');
    const ready = members.filter((m) => !this.gateway.blocker(m.provider_id, m.model));
    if (ready.length < MIN_VOICES) throw new AppError(409, 'NOT_ENOUGH_CONNECTED', { ready: ready.length, needed: MIN_VOICES });
    return members;
  }

  // With a plan the meeting carries out the chair's division of work; without one it debates a question.
  // messageId is the user's message that asked for a debate.
  create(task, plan = null, planMessageId = null, messageId = null, memberIds = null) {
    const members = this.assertCanStart(memberIds);
    const id = uid('mtg');
    const t = this.now();
    this.db.tx(() => {
      const n = (this.db.get('SELECT MAX(number) AS n FROM meetings')?.n || 0) + 1;
      this.db.run(
        `INSERT INTO meetings (id, number, task_id, mode, status, stage, language, created_at, updated_at, kind, plan, plan_message_id, message_id) VALUES (?,?,?, 'live', 'running', ?, ?,?,?,?,?,?,?)`,
        [id, n, task.id, plan ? WORK_STAGES[0] : STAGES[0], task.language, t, t, plan ? 'work' : 'council', plan ? JSON.stringify(plan) : null, planMessageId, messageId],
      );
      plan?.parts.forEach((p, i) => {
        // The council may have changed since the plan was written: the chair takes what an absent member was given.
        const m = members.find((x) => x.role_key === p.to) || members.find((x) => x.is_chair) || members[0];
        this.db.run('INSERT INTO parts (id, meeting_id, number, assigned_to, title, instructions, output, needs, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
          [uid('prt'), id, i + 1, m.id, p.title, p.instructions, p.output, JSON.stringify(p.needs), t]);
      });
      for (const m of members) {
        this.db.run(
          `INSERT INTO meeting_members (meeting_id, member_id, seat, role_key, name_ar, name_en, brief_ar, brief_en, persona, provider_id, model, is_chair)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          [id, m.id, m.seat, m.role_key, m.name_ar, m.name_en, m.brief_ar, m.brief_en, m.persona,
            m.provider_id, m.model, m.is_chair],
        );
      }
      this.db.run(`UPDATE tasks SET status = 'in_session', updated_at = ? WHERE id = ?`, [t, task.id]);
    });
    this.start(id);
    return id;
  }

  start(id) {
    if (this.running.has(id)) return this.running.get(id).done;
    const controller = new AbortController();
    const done = this.#run(id, controller.signal)
      .catch((err) => this.#finish(id, err))
      .finally(() => this.running.delete(id));
    this.running.set(id, { controller, done });
    return done;
  }

  resume(id) {
    const m = this.db.get('SELECT * FROM meetings WHERE id = ?', [id]);
    if (!m) throw new AppError(404, 'NOT_FOUND');
    if (!['paused', 'interrupted', 'cancelled'].includes(m.status)) throw new AppError(409, 'NOT_RESUMABLE');
    if (this.db.get(`SELECT id FROM meetings WHERE status = 'running'`)) throw new AppError(409, 'LIVE_ALREADY_RUNNING');
    const ready = this.db.all('SELECT * FROM meeting_members WHERE meeting_id = ?', [id]).filter((s) => !this.gateway.blocker(s.provider_id, s.model));
    const needed = m.kind === 'work' ? 1 : MIN_VOICES; // divided work can be finished by whoever is left
    if (ready.length < needed) throw new AppError(409, 'NOT_ENOUGH_CONNECTED', { ready: ready.length, needed });
    this.db.tx(() => {
      // Bring back everyone who can still take part. A member who missed the finished first round has no proposal
      // on record and stays out, so the minutes never suggest they contributed.
      const firstRoundOver = this.db.get(`SELECT id FROM rounds WHERE meeting_id = ? AND stage = 'independent' AND status = 'completed'`, [id]);
      this.db.run(
        `UPDATE meeting_members SET state = 'active', reason = NULL, activity = 'idle' WHERE meeting_id = ?
         ${firstRoundOver ? `AND member_id IN (SELECT member_id FROM responses WHERE meeting_id = ? AND kind = 'proposal' AND status = 'ok')` : ''}`,
        firstRoundOver ? [id, id] : [id],
      );
      this.db.run(`UPDATE meetings SET status = 'running', stop_code = NULL, finished_at = NULL WHERE id = ?`, [id]);
      this.db.run(`UPDATE rounds SET status = 'running', finished_at = NULL WHERE meeting_id = ? AND status = 'stopped'`, [id]);
      this.db.run(`UPDATE tasks SET status = 'in_session' WHERE id = ?`, [m.task_id]);
    });
    this.touch(id);
    this.start(id);
  }

  async stop(id) {
    const r = this.running.get(id);
    if (!r) throw new AppError(409, 'NOT_RUNNING');
    r.controller.abort();
    await r.done;
  }

  #finish(id, err) {
    const halt = err instanceof Halt ? err : null;
    if (!halt) this.onError(err);
    const status = halt?.status || 'failed';
    const code = halt?.code || 'INTERNAL';
    const m = this.db.get('SELECT task_id FROM meetings WHERE id = ?', [id]);
    if (!m) return; // deleted while running
    this.db.tx(() => {
      this.db.run(`UPDATE meetings SET status = ?, stop_code = ?, finished_at = ? WHERE id = ?`, [status, code, this.now(), id]);
      this.db.run(`UPDATE rounds SET status = 'stopped', finished_at = ? WHERE meeting_id = ? AND status = 'running'`, [this.now(), id]);
      this.db.run(`UPDATE parts SET status = 'waiting' WHERE meeting_id = ? AND status = 'working'`, [id]);
      this.db.run(`UPDATE meeting_members SET activity = 'idle', wait_until = NULL WHERE meeting_id = ?`, [id]);
      this.db.run(`UPDATE searches SET status = 'failed', code = ? WHERE meeting_id = ? AND status = 'running'`, [code, id]);
      this.db.run(`UPDATE tasks SET status = 'stopped', updated_at = ? WHERE id = ?`, [this.now(), m.task_id]);
    });
    this.touch(id);
  }

  // ---- context ------------------------------------------------------------------------------
  #load(id) {
    const meeting = this.db.get('SELECT * FROM meetings WHERE id = ?', [id]);
    const task = debatedTask(this.db, this.db.get('SELECT * FROM tasks WHERE id = ?', [meeting.task_id]), meeting);
    const members = this.db.all('SELECT * FROM meeting_members WHERE meeting_id = ? ORDER BY seat', [id]);
    const res = this.db.all(`SELECT * FROM responses WHERE meeting_id = ? AND status = 'ok' ORDER BY created_at, rowid`, [id])
      .map((r) => ({ ...r, data: parseJson(r.data) }));
    const rebuttals = this.db.all('SELECT * FROM rebuttals WHERE meeting_id = ?', [id]);
    const objections = this.db.all('SELECT * FROM objections WHERE meeting_id = ? ORDER BY number', [id])
      .map((o) => ({ ...o, rebuttal: rebuttals.find((r) => r.objection_id === o.id) || null }));
    const kind = (k) => res.filter((r) => r.kind === k);
    const proposals = kind('proposal');
    const spoke = new Set(proposals.map((p) => p.member_id));
    return {
      meeting, task, lang: meeting.language, members, res, objections, proposals,
      voices: members.filter((m) => spoke.has(m.member_id)), // only members whose reply was actually received
      discussions: kind('discussion'), reviews: kind('review'),
      sources: this.db.all('SELECT * FROM sources WHERE meeting_id = ? ORDER BY number', [id]), today: new Date(this.now()).toISOString().slice(0, 10),
    };
  }

  #round(id, stage) {
    const existing = this.db.get('SELECT * FROM rounds WHERE meeting_id = ? AND stage = ?', [id, stage]);
    this.db.run('UPDATE meetings SET stage = ? WHERE id = ?', [stage, id]);
    if (existing) { this.touch(id); return existing; }
    const r = { id: uid('rnd'), seq: Math.max(STAGES.indexOf(stage), WORK_STAGES.indexOf(stage)) + 1 };
    this.db.run(`INSERT INTO rounds (id, meeting_id, seq, stage, status, started_at) VALUES (?,?,?,?, 'running', ?)`, [r.id, id, r.seq, stage, this.now()]);
    this.touch(id);
    return r;
  }

  // ---- one member, one reply -----------------------------------------------------------------
  // Resolves to the stored response, or null if this member has nothing valid this time.
  async #ask(id, round, kind, member, extra, signal) {
    const version = extra.version || 1;
    const done = this.db.get(
      `SELECT * FROM responses WHERE meeting_id = ? AND member_id = ? AND kind = ? AND version = ? AND status = 'ok'
         AND (structured = 1 OR kind NOT IN ('decision','vote'))`,
      [id, member.member_id, kind, version],
    );
    if (done) return { ...done, data: parseJson(done.data), reused: true };

    const base = this.#load(id);
    const ctx = { ...base, ...extra, member, members: base.voices.length ? base.voices : base.members };
    const roles = ctx.members.map((m) => m.role_key);
    const ids = [...(extra.targeted || extra.pending || [])].map((o) => `O${o.number}`);
    const check = { roles, self: member.role_key, ids };
    this.activity(id, member.member_id, 'thinking');

    try {
      const p = PROVIDERS[member.provider_id];
      const prompt = buildPrompt(kind, ctx, p.maxInputTokens);
      const call = (user) => {
        const cap = this.gateway.outputCap(member.provider_id, member.model); // may be learned during the meeting
        const tight = cap < p.maxOutputTokens;
        const maxTokens = Math.round(tight ? cap * TIGHT_SHARE[kind] : p.maxOutputTokens * OUTPUT_SHARE[kind]);
        return this.gateway.generate({
          provider: member.provider_id, model: member.model, system: prompt.system, maxTokens,
          user: tight ? user + KEEP_SHORT[ctx.lang](Math.round(maxTokens * 0.35 / 10) * 10) : user,
          purpose: `council:${kind}`, meetingId: id, memberId: member.member_id, signal,
          onWait: (until) => this.activity(id, member.member_id, until ? 'waiting' : 'thinking', until),
        });
      };
      let out = await call(prompt.user);
      let data = NORMALISE[kind](extractJson(out.text) || {}, check);
      if (!data) {
        try {
          const again = await call(prompt.user + REASK[ctx.lang]);
          const parsed = NORMALISE[kind](extractJson(again.text) || {}, check);
          if (parsed) { out = again; data = parsed; }
        } catch (err) { if (err.code === 'ABORTED') throw err; /* keep the first real reply */ }
      }
      this.#markShares(id, round, member, ctx, prompt.truncated, kind);
      return this.#store(id, round, member, kind, version, {
        source: 'live', data, content: out.text, provider: out.provider, model: out.model, reported: out.modelReported,
        responseId: out.responseId, logId: out.logId, tokensIn: out.tokensIn, tokensOut: out.tokensOut, latency: out.latency,
      });
    } catch (err) {
      if (err.code === 'ABORTED' || signal.aborted) throw new Halt('cancelled', 'STOPPED_BY_USER');
      if (!err.code) throw err;
      // A real failure is stored as a failure. No substitute text, no other model.
      this.db.run(
        `INSERT INTO responses (id, meeting_id, round_id, member_id, kind, version, status, source, provider_id, model, error_code, error_message, created_at)
         VALUES (?,?,?,?,?,?, 'failed', 'live', ?,?,?,?,?)`,
        [uid('rsp'), id, round.id, member.member_id, kind, version, member.provider_id, member.model, err.code, err.detail?.message || '', this.now()],
      );
      if (!TRANSIENT.has(err.code) || kind === 'proposal') {
        this.db.run(`UPDATE meeting_members SET state = 'unavailable', reason = ? WHERE meeting_id = ? AND member_id = ?`, [err.code, id, member.member_id]);
      }
      return null;
    } finally {
      if (this.db.get('SELECT id FROM meetings WHERE id = ?', [id])) this.activity(id, member.member_id, 'idle');
    }
  }

  #store(id, round, member, kind, version, r) {
    const row = {
      id: uid('rsp'), member_id: member.member_id, kind, version, source: r.source, data: r.data,
      content: r.content || '', created_at: this.now(),
    };
    this.db.run(
      `INSERT INTO responses (id, meeting_id, round_id, member_id, kind, version, status, source, content, data, structured,
         provider_id, model, model_reported, provider_response_id, call_log_id, tokens_in, tokens_out, latency_ms, created_at)
       VALUES (?,?,?,?,?,?, 'ok', ?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [row.id, id, round.id, member.member_id, kind, version, r.source, row.content, r.data ? JSON.stringify(r.data) : null, r.data ? 1 : 0,
        r.provider ?? null, r.model ?? null, r.reported ?? null, r.responseId ?? null, r.logId ?? null,
        r.tokensIn ?? null, r.tokensOut ?? null, r.latency ?? null, row.created_at],
    );
    this.touch(id);
    return row;
  }

  #markShares(id, round, member, ctx, truncated, kind) {
    if (kind !== 'discussion') return;
    for (const rid of truncated) this.db.run('UPDATE shares SET truncated = 1 WHERE response_id = ? AND to_member_id = ?', [rid, member.member_id]);
  }

  #active(id) {
    return this.#load(id).voices.filter((m) => m.state === 'active');
  }

  #quorum(id) {
    const { voices, meeting } = this.#load(id);
    const active = voices.filter((m) => m.state === 'active');
    if (active.length >= MIN_VOICES) return active;
    const reasons = this.db.all(`SELECT reason FROM meeting_members WHERE meeting_id = ? AND state = 'unavailable'`, [id]).map((x) => x.reason);
    throw new Halt('paused', reasons.includes('QUOTA_DAY') ? 'QUOTA_DAY' : 'QUORUM_LOST');
  }

  // Runs one stage for the given members and insists that somebody actually answered.
  async #everyone(members, fn) {
    const results = await Promise.allSettled(members.map(fn));
    const bad = results.find((r) => r.status === 'rejected');
    if (bad) throw bad.reason;
    const values = results.map((r) => r.value);
    if (values.length && values.every((v) => v === null)) throw new Halt('paused', 'STAGE_EMPTY');
    return values;
  }

  async #stage(id, stage, fn) {
    const done = this.db.get(`SELECT id FROM rounds WHERE meeting_id = ? AND stage = ? AND status = 'completed'`, [id, stage]);
    if (done) return;
    const round = this.#round(id, stage);
    await fn(round);
    this.db.run(`UPDATE rounds SET status = 'completed', finished_at = ? WHERE id = ?`, [this.now(), round.id]);
    this.touch(id);
  }

  // ---- web search ----------------------------------------------------------------------------
  // Runs once, before anybody answers, so every member starts from the same sources. The meeting goes on without
  // it if it cannot run, and the record says why.
  async #research(id, signal) {
    const ctx = this.#load(id);
    if (ctx.proposals.length) return;
    if (ctx.meeting.kind === 'work') {
      if (this.db.get('SELECT id FROM work_replies WHERE meeting_id = ? LIMIT 1', [id])) return;
      const plan = parseJson(ctx.meeting.plan);
      ctx.task = { ...ctx.task, title: clean(plan.goal || ctx.task.title, 300), description: [ctx.task.title, plan.deliverable, ...plan.facts, ...plan.parts.map((p) => p.title)].join('\n') };
    }
    if (this.db.get(`SELECT id FROM searches WHERE meeting_id = ? AND status = 'ok'`, [id])) return;
    this.db.run('DELETE FROM searches WHERE meeting_id = ?', [id]);
    const open = (query, author) => {
      const sid = uid('sch');
      this.db.run(`INSERT INTO searches (id, meeting_id, query, author_member_id, author_log_id, status, created_at) VALUES (?,?,?,?,?, 'running', ?)`,
        [sid, id, query, author?.member ?? null, author?.logId ?? null, this.now()]);
      this.touch(id);
      return sid;
    };
    const close = (sid, status, code, r) => {
      this.db.run('UPDATE searches SET status = ?, code = ?, call_log_id = ?, latency_ms = ? WHERE id = ?', [status, code, r?.logId ?? null, r?.latency ?? null, sid]);
      this.touch(id);
    };

    const first = open('');
    // Pages the owner linked in the task: the council browser enters them itself, first sources of the meeting.
    const taskText = [ctx.task.title, ctx.task.description, ctx.task.constraints, ctx.task.success].filter(Boolean).join('\n');
    const browsed = await browseFor({ search: async () => [] }, taskText, { search: false }).catch(() => null);
    const explicit = browsed?.pages || [];
    for (const page of explicit) {
      if (signal.aborted) throw new Halt('cancelled', 'STOPPED_BY_USER');
      const sid = open(page.url);
      const n = this.db.get('SELECT COUNT(*) AS n FROM sources WHERE meeting_id = ?', [id]).n + 1;
      this.db.run('INSERT INTO sources (id, meeting_id, search_id, number, url, title, content, score, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [uid('src'), id, sid, n, page.url, clean(page.title || page.url, 200), clean(String(page.text || '').replace(/\s+/g, ' '), 6000), 1, this.now()]);
      close(sid, 'ok', null, {});
    }
    if (explicit.length) this.db.run('DELETE FROM searches WHERE id = ?', [first]);
    const blocked = this.gateway.blocker(SEARCH_ID, '');
    if (blocked) { close(first, 'skipped', blocked); return; }
    const { queries, author } = await this.#queries(ctx, signal);
    this.db.run('DELETE FROM searches WHERE id = ?', [first]);

    const found = [];
    for (const query of queries) {
      const sid = open(query, author);
      try {
        const r = await this.gateway.search({ query, maxResults: 5, meetingId: id, signal });
        found.push(r.results.filter((x) => x.score >= MIN_SCORE).map((x) => ({ ...x, sid })));
        close(sid, 'ok', null, r);
      } catch (err) {
        if (err.code === 'ABORTED' || signal.aborted) throw new Halt('cancelled', 'STOPPED_BY_USER');
        if (!err.code) throw err;
        close(sid, 'failed', err.code);
      }
    }
    // Take the best of each query in turn, so one query cannot crowd out the other.
    const urls = new Set(explicit.map((x) => x.url));
    this.db.tx(() => {
      for (let i = 0; i < 5; i++) {
        for (const list of found) {
          const x = list[i];
          if (!x || urls.has(x.url) || urls.size >= MAX_SOURCES) continue;
          urls.add(x.url);
          this.db.run('INSERT INTO sources (id, meeting_id, search_id, number, url, title, content, score, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
            [uid('src'), id, x.sid, urls.size, x.url, clean(x.title, 200), clean(x.content.replace(/\s+/g, ' '), 1500), x.score, this.now()]);
        }
      }
    });
    this.touch(id);
  }

  // The researcher's model turns the task into search queries, and one colleague tries if it cannot. If neither
  // delivers, the task title is searched as written.
  async #queries({ meeting, task, lang, members, today }, signal) {
    const own = members.find((x) => x.role_key === 'researcher');
    // OpenRouter's models count as free only once its price list has been read, and this may be the first request to it.
    if (own && this.gateway.row(own.provider_id)?.key_cipher) await this.gateway.ensureFreshCatalogue(own.provider_id).catch(() => {});
    const writers = [...new Set([own, ...members])].filter((x) => x && !this.gateway.blocker(x.provider_id, x.model)).slice(0, 2);
    for (const m of writers) {
      this.activity(meeting.id, m.member_id, 'thinking');
      try {
        const out = await this.gateway.generate({
          provider: m.provider_id, model: m.model, ...queryPrompt({ task, lang, today }),
          maxTokens: 2000, // the queries are short, but reasoning models spend this allowance on thinking first
          purpose: 'council:search', meetingId: meeting.id, memberId: m.member_id, signal,
          onWait: (until) => this.activity(meeting.id, m.member_id, until ? 'waiting' : 'thinking', until),
        });
        const list = extractJson(out.text)?.queries;
        const queries = [...new Set((Array.isArray(list) ? list : []).filter((q) => typeof q === 'string').map((q) => clean(q.replace(/\s+/g, ' '), 200)).filter((q) => q.length > 2))].slice(0, MAX_QUERIES);
        if (queries.length) return { queries, author: { member: m.member_id, logId: out.logId } };
      } catch (err) {
        if (err.code === 'ABORTED' || signal.aborted) throw new Halt('cancelled', 'STOPPED_BY_USER');
        if (!err.code) throw err;
      } finally {
        if (this.db.get('SELECT id FROM meetings WHERE id = ?', [meeting.id])) this.activity(meeting.id, m.member_id, 'idle');
      }
    }
    return { queries: [clean(task.title, 380)], author: null };
  }

  // ---- the meeting ---------------------------------------------------------------------------
  async #run(id, signal) {
    await this.#research(id, signal);
    if (this.db.get('SELECT kind FROM meetings WHERE id = ?', [id]).kind === 'work') { await this.#runWork(id, signal); return; }

    // 1. Independent answers. Nobody sees anybody else's.
    await this.#stage(id, 'independent', async (round) => {
      await this.#everyone(this.#load(id).members, (m) => this.#ask(id, round, 'proposal', m, {}, signal));
      this.#quorum(id);
    });

    // 2. Share every received answer with every other member who is present.
    await this.#stage(id, 'sharing', async (round) => {
      const { proposals, voices } = this.#load(id);
      this.db.tx(() => {
        for (const p of proposals) {
          for (const m of voices) {
            if (m.member_id === p.member_id || this.db.get('SELECT id FROM shares WHERE response_id = ? AND to_member_id = ?', [p.id, m.member_id])) continue;
            this.db.run('INSERT INTO shares (id, meeting_id, round_id, response_id, to_member_id, created_at) VALUES (?,?,?,?,?,?)',
              [uid('shr'), id, round.id, p.id, m.member_id, this.now()]);
          }
        }
      });
    });

    // 3. Discussion.
    await this.#stage(id, 'discussion', async (round) => {
      await this.#everyone(this.#active(id), (m) => this.#ask(id, round, 'discussion', m, {}, signal));
      this.#quorum(id);
    });

    // 4. Objections.
    await this.#stage(id, 'objections', async (round) => {
      await this.#everyone(this.#active(id), async (m) => {
        const r = await this.#ask(id, round, 'objections', m, {}, signal);
        if (r?.data) this.#saveObjections(id, round, r);
        return r;
      });
      this.#quorum(id);
    });

    // 5. Every objection goes to the member it targets.
    await this.#stage(id, 'rebuttals', async (round) => {
      const { objections } = this.#load(id);
      const owed = (m) => objections.filter((o) => o.to_member_id === m.member_id && !o.rebuttal);
      await this.#everyone(this.#active(id).filter((m) => owed(m).length), async (m) => {
        const targeted = owed(m);
        const r = await this.#ask(id, round, 'rebuttals', m, { targeted }, signal);
        if (r?.data) this.#saveRebuttals(id, round, r, targeted);
        return r;
      });
      this.#quorum(id);
    });

    // 6. Revised proposals; each objector judges the answers received.
    await this.#stage(id, 'review', async (round) => {
      await this.#everyone(this.#active(id), async (m) => {
        const pending = this.#load(id).objections.filter((o) => o.from_member_id === m.member_id && o.rebuttal && o.status === 'answered');
        const r = await this.#ask(id, round, 'review', m, { pending }, signal);
        if (r?.data) this.#saveReviews(id, r, pending);
        return r;
      });
      this.#quorum(id);
      // No answer, or no verdict from the objector, means the objection was not settled.
      this.db.run(`UPDATE objections SET status = 'unresolved' WHERE meeting_id = ? AND status IN ('open','answered')`, [id]);
    });

    // 7. Draft, vote, and one revision if anyone rejected it.
    await this.#stage(id, 'decision', async (round) => {
      for (let version = 1; version <= MAX_VERSIONS; version++) {
        const { rejects } = await this.#decide(id, round, version, signal);
        if (rejects === 0) break;
      }
    });

    this.db.tx(() => {
      const last = this.db.get('SELECT id FROM decisions WHERE meeting_id = ? ORDER BY version DESC LIMIT 1', [id]);
      this.db.run('UPDATE decisions SET is_final = 1 WHERE id = ?', [last.id]);
      this.db.run(`UPDATE meetings SET status = 'completed', stop_code = NULL, finished_at = ? WHERE id = ?`, [this.now(), id]);
      const m = this.db.get('SELECT task_id FROM meetings WHERE id = ?', [id]);
      this.db.run(`UPDATE tasks SET status = 'decided', updated_at = ? WHERE id = ?`, [this.now(), m.task_id]);
    });
    this.touch(id);
  }

  // ---- divided work --------------------------------------------------------------------------
  // ---- Dropbox actions from the chair's plan -----------------------------------------------
  // Reads run before the parts (their texts feed the members' prompts),
  // part uploads after the revision (the final texts), result uploads
  // last. Every outcome is persisted on the meeting plan, so a resumed
  // meeting never repeats a finished write and the run view can show the
  // log. Dropbox trouble never stops the work itself.
  #dbxPlan(id) { return parseJson(this.db.get('SELECT plan FROM meetings WHERE id = ?', [id])?.plan, {}); }

  #saveDbx(id, results) {
    const plan = { ...this.#dbxPlan(id), dropboxResults: results };
    this.db.run('UPDATE meetings SET plan = ? WHERE id = ?', [JSON.stringify(plan), id]);
    this.touch(id);
  }

  async #dropboxPhase(id, signal, phase) {
    const plan = this.#dbxPlan(id);
    const actions = (plan.actions || []).filter((a) => isDropboxAction(a?.type));
    if (!actions.length) return;
    const http = this.gateway.http;
    let results = Array.isArray(plan.dropboxResults) ? plan.dropboxResults : [];
    const done = new Set(results.map((r) => r.i));
    const record = (rec) => {
      results = [...results.filter((r) => r.i !== rec.i), rec].sort((a, b) => a.i - b.i);
      this.#saveDbx(id, results);
    };
    try {
      for (let i = 0; i < actions.length; i++) {
        const a = actions[i];
        const upload = isUploadAction(a.type);
        if (phase === 'start' && upload) continue;
        if (phase === 'parts' && a.type !== 'dropbox_upload') continue;
        if (phase === 'result' && a.type !== 'dropbox_upload_result') continue;
        if (done.has(i)) continue;
        if (signal?.aborted) throw new Halt('cancelled', 'STOPPED_BY_USER');
        if (a.type === 'dropbox_upload' || a.type === 'dropbox_upload_result') {
          const source = a.type === 'dropbox_upload'
            ? this.#loadWork(id).parts.find((p) => p.number === a.forPart)?.text || ''
            : this.db.get(`SELECT content FROM work_replies WHERE meeting_id = ? AND kind = 'result' AND status = 'ok' ORDER BY created_at, rowid DESC LIMIT 1`, [id])?.content || '';
          const files = producedFiles(source);
          const up = files.length ? await uploadFiles(http, { folder: a.folder || '/', files, signal, now: () => this.now() }) : [];
          record({ i, type: a.type, forPart: a.forPart ?? null, folder: a.folder || '/', status: files.length ? 'ok' : 'error', code: files.length ? null : 'DROPBOX_WORK_NO_FILES', message: files.length ? null : 'No files in that part to upload', files: up, at: this.now() });
        } else {
          record({ i, ...(await executeDropboxAction(http, a, { signal, now: () => this.now() })) });
        }
      }
    } catch (err) {
      if (signal?.aborted || err instanceof Halt) throw err instanceof Halt ? err : new Halt('cancelled', 'STOPPED_BY_USER');
      this.onError(err); // the work goes on without Dropbox
    }
  }

  async #runWork(id, signal) {
    // 0. Planned Dropbox reads/writes that do not depend on generated text.
    await this.#dropboxPhase(id, signal, 'start');

    // 1. Every member carries out their part. A part waits only for the earlier parts it needs.
    await this.#stage(id, 'parts', async (round) => {
      for (;;) {
        const { parts } = this.#loadWork(id);
        const left = parts.filter((p) => p.status !== 'done');
        if (!left.length) break;
        const ready = left.filter((p) => p.needs.every((n) => parts.find((x) => x.number === n)?.status === 'done'));
        // One member writes one part at a time.
        const lanes = [...new Set(ready.map((p) => p.assigned_to))].map((who) => ready.filter((p) => p.assigned_to === who));
        await this.#lanes(lanes.map(async (list) => { for (const p of list) await this.#doPart(id, round, p.id, signal); }));
      }
    });

    // 2. Colleagues read each other's parts and say what must be fixed. Silence from someone here does not stop the work.
    await this.#stage(id, 'notes', async (round) => {
      const { members, parts } = this.#loadWork(id);
      const readers = members.filter((m) => m.state === 'active' && parts.some((p) => p.done_by !== m.member_id));
      await this.#lanes(readers.map((m) => this.#askWork(id, round, 'notes', m, {}, signal)));
    });

    // 3. The author of a part fixes what was called necessary.
    await this.#stage(id, 'revise', async (round) => {
      const { parts, notes } = this.#loadWork(id);
      const due = parts.filter((p) => notes.some((n) => n.part === p.number && n.must));
      await this.#lanes(due.map(async (p) => {
        const about = notes.filter((n) => n.part === p.number);
        for (const m of this.#handover(id, p.done_by)) if (await this.#askWork(id, round, 'revision', m, { part: p, notes: about }, signal)) return;
      }));
    });

    // 3b. Upload the finished parts' files where the plan asked (final texts, after revision).
    await this.#dropboxPhase(id, signal, 'parts');

    // 4. The chair combines the parts into the one result the user receives.
    await this.#stage(id, 'result', async (round) => {
      const chair = this.#loadWork(id).members.find((m) => m.is_chair)?.member_id;
      for (const m of this.#handover(id, chair)) if (await this.#askWork(id, round, 'result', m, {}, signal)) return;
      throw this.#stuck(id);
    });

    // 5. Upload the result's files where the plan asked.
    await this.#dropboxPhase(id, signal, 'result');

    this.db.tx(() => {
      this.db.run(`UPDATE meetings SET status = 'completed', stop_code = NULL, finished_at = ? WHERE id = ?`, [this.now(), id]);
      this.db.run(`UPDATE tasks SET status = 'decided', updated_at = ? WHERE id = (SELECT task_id FROM meetings WHERE id = ?)`, [this.now(), id]);
    });
    this.touch(id);
  }

  #loadWork(id) {
    const c = this.#load(id);
    const replies = this.db.all(`SELECT * FROM work_replies WHERE meeting_id = ? AND status = 'ok' ORDER BY created_at, rowid`, [id]).map((r) => ({ ...r, data: parseJson(r.data) }));
    const parts = this.db.all('SELECT * FROM parts WHERE meeting_id = ? ORDER BY number', [id])
      .map((p) => ({ ...p, needs: parseJson(p.needs, []), text: replies.filter((r) => r.part_id === p.id).at(-1)?.content || '' })); // a revision replaces the first text
    const notes = replies.filter((r) => r.kind === 'notes').flatMap((r) => r.data.notes);
    const said = this.db.all(`SELECT content FROM brief_messages WHERE task_id = ? AND author = 'user' ORDER BY created_at, rowid`, [c.task.id]).map((m) => m.content).join('\n\n');
    const plan = parseJson(c.meeting.plan);
    return { ...c, plan, replies, parts, notes, dropbox: dropboxContextOf(plan?.dropboxResults || []), said: said || [c.task.title, c.task.description].join('\n') };
  }

  // The member the work belongs to, then the chair, then the others: whoever can still answer.
  #handover(id, first) {
    const { members } = this.#loadWork(id);
    return [...members].sort((a, b) => (b.member_id === first) - (a.member_id === first) || b.is_chair - a.is_chair || a.seat - b.seat).filter((m) => m.state === 'active');
  }

  #stuck(id) {
    const reasons = this.db.all(`SELECT reason FROM meeting_members WHERE meeting_id = ? AND state = 'unavailable'`, [id]).map((x) => x.reason);
    return new Halt('paused', reasons.includes('QUOTA_DAY') ? 'QUOTA_DAY' : 'STAGE_EMPTY');
  }

  async #lanes(work) {
    const bad = (await Promise.allSettled(work)).find((r) => r.status === 'rejected');
    if (bad) throw bad.reason;
  }

  async #doPart(id, round, partId, signal) {
    const part = this.#loadWork(id).parts.find((p) => p.id === partId);
    this.db.run(`UPDATE parts SET status = 'working' WHERE id = ?`, [partId]);
    for (const { member_id: mid } of this.#handover(id, part.assigned_to)) {
      const m = this.#loadWork(id).members.find((x) => x.member_id === mid);
      if (m.state !== 'active' || !await this.#askWork(id, round, 'work', m, { part }, signal)) continue;
      this.db.run(`UPDATE parts SET status = 'done', done_by = ? WHERE id = ?`, [mid, partId]);
      this.touch(id);
      return;
    }
    throw this.#stuck(id);
  }

  // One member, one piece of work. Returns the stored reply, or null if nothing real arrived.
  async #askWork(id, round, kind, member, extra, signal) {
    const partId = extra.part?.id ?? null;
    const before = this.db.get(`SELECT id FROM work_replies WHERE round_id = ? AND member_id = ? AND kind = ? AND COALESCE(part_id, '') = ? AND status = 'ok'`, [round.id, member.member_id, kind, partId || '']);
    if (before) return before;
    if (signal.aborted) throw new Halt('cancelled', 'STOPPED_BY_USER');
    const ctx = { notes: [], ...this.#loadWork(id), member, ...extra };
    const structured = kind === 'notes';
    const check = { numbers: ctx.parts.filter((p) => p.text && p.done_by !== member.member_id).map((p) => p.number) };
    const store = (r) => {
      const row = { id: uid('wrk'), ...r };
      this.db.run(
        `INSERT INTO work_replies (id, meeting_id, round_id, member_id, part_id, kind, status, source, content, data, provider_id, model, model_reported, provider_response_id, call_log_id, tokens_in, tokens_out, latency_ms, error_code, error_message, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [row.id, id, round.id, member.member_id, partId, kind, r.status, r.source, r.content || '', r.data ? JSON.stringify(r.data) : null, r.provider ?? null, r.model ?? null, r.reported ?? null, r.responseId ?? null, r.logId ?? null,
          r.tokensIn ?? null, r.tokensOut ?? null, r.latency ?? null, r.code ?? null, r.message ?? null, this.now()],
      );
      this.touch(id);
      return row;
    };
    this.activity(id, member.member_id, 'thinking');
    try {
      const p = PROVIDERS[member.provider_id];
      const prompt = workPrompt(kind, ctx, p.maxInputTokens);
      const cut = prompt.truncated.size;
      const call = (user) => {
        const cap = this.gateway.outputCap(member.provider_id, member.model);
        const maxTokens = Math.min(cap, p.maxOutputTokens);
        return this.gateway.generate({
          provider: member.provider_id, model: member.model, system: prompt.system, maxTokens, json: structured,
          user: cap < p.maxOutputTokens ? user + KEEP_SHORT_TEXT[ctx.lang](Math.round(maxTokens * 0.35 / 10) * 10) : user,
          purpose: `work:${kind}`, meetingId: id, memberId: member.member_id, signal,
          onWait: (until) => this.activity(id, member.member_id, until ? 'waiting' : 'thinking', until),
        });
      };
      let out = await call(prompt.user);
      let body;
      if (structured) {
        let data = NORMALISE.notes(extractJson(out.text) || {}, check);
        if (!data) { out = await call(prompt.user + REASK[ctx.lang]); data = NORMALISE.notes(extractJson(out.text) || {}, check); }
        if (!data) throw Object.assign(new Error('UNREADABLE'), { code: 'UNREADABLE' });
        body = { data };
      } else {
        // A long piece can hit the reply limit. The same member goes on from where it stopped, at most twice.
        let text = stripThinking(out.text);
        const first = out; let more = 0; let short = CUT.test(first.finish || '');
        const tries = kind === 'revision' ? 1 : 2; // the first version already exists, so a rewrite that will not end is not worth chasing
        for (; short && more < tries; more++) {
          try {
            const next = await call(prompt.user + CONTINUE[ctx.lang](text.slice(-500)));
            text = join(text, stripThinking(next.text));
            out = { ...first, tokensOut: (out.tokensOut || 0) + (next.tokensOut || 0), latency: out.latency + next.latency };
            short = CUT.test(next.finish || '');
          } catch (err) { if (err.code === 'ABORTED') throw err; break; /* keep the real text received so far */ }
        }
        if (!text) throw Object.assign(new Error('EMPTY'), { code: 'EMPTY' });
        if (short && kind === 'revision') throw Object.assign(new Error('TOO_LONG'), { code: 'TOO_LONG' }); // a whole first version beats half a second one
        body = splitWork(kind, text);
        body.data = { ...body.data, ...(more ? { continued: more } : {}), ...(short ? { unfinished: true } : {}), ...(cut ? { cut } : {}) };
      }
      return store({ status: 'ok', source: 'live', ...body, provider: out.provider, model: out.model, reported: out.modelReported, responseId: out.responseId, logId: out.logId, tokensIn: out.tokensIn, tokensOut: out.tokensOut, latency: out.latency });
    } catch (err) {
      if (err.code === 'ABORTED' || signal.aborted) throw new Halt('cancelled', 'STOPPED_BY_USER');
      if (!err.code) throw err;
      store({ status: 'failed', source: 'live', provider: member.provider_id, model: member.model, code: err.code, message: err.detail?.message || '' });
      if (!TRANSIENT.has(err.code) && err.code !== 'UNREADABLE') this.db.run(`UPDATE meeting_members SET state = 'unavailable', reason = ? WHERE meeting_id = ? AND member_id = ?`, [err.code, id, member.member_id]);
      return null;
    } finally {
      if (this.db.get('SELECT id FROM meetings WHERE id = ?', [id])) this.activity(id, member.member_id, 'idle');
    }
  }

  async #decide(id, round, version, signal) {
    let row = this.db.get('SELECT * FROM decisions WHERE meeting_id = ? AND version = ?', [id, version]);
    if (!row) {
      const prev = version > 1 ? this.#decision(id, version - 1) : null;
      // The chair drafts. If the chair has dropped out, the next seated member does; the record shows who.
      const tried = new Set();
      for (;;) {
        const active = this.#quorum(id).filter((m) => !tried.has(m.member_id));
        if (!active.length) throw new Halt('paused', 'NO_DRAFT');
        const author = active.find((m) => m.is_chair) || active[0];
        tried.add(author.member_id);
        const r = await this.#ask(id, round, 'decision', author, { version, previous: prev }, signal);
        if (r?.data) {
          const d = r.data;
          this.db.run(
            `INSERT INTO decisions (id, meeting_id, response_id, version, author_member_id, source, title, summary, rationale, actions, risks, conditions, confidence, created_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [uid('dec'), id, r.id, version, author.member_id, r.source, d.title, d.summary, d.rationale,
              JSON.stringify(d.actions), JSON.stringify(d.risks), JSON.stringify(d.conditions), d.confidence, this.now()],
          );
          break;
        }
      }
      this.touch(id);
    }
    const draft = this.#decision(id, version);
    const voters = this.#active(id).filter((m) => m.member_id !== draft.author_member_id);
    await this.#everyone(voters, async (m) => {
      const r = await this.#ask(id, round, 'vote', m, { version, draft }, signal);
      if (!r?.data || this.db.get('SELECT id FROM votes WHERE decision_id = ? AND member_id = ?', [draft.id, m.member_id])) return r;
      this.db.run('INSERT INTO votes (id, decision_id, response_id, member_id, vote, reason, created_at) VALUES (?,?,?,?,?,?,?)',
        [uid('vot'), draft.id, r.id, m.member_id, r.data.vote, r.data.reason, this.now()]);
      this.touch(id);
      return r;
    });
    const { votes } = this.#decision(id, version);
    if (!votes.length) throw new Halt('paused', 'NO_VOTES'); // one voice is not a council decision
    const rejects = votes.filter((v) => v.vote === 'reject').length;
    const total = votes.length + 1; // the author stands behind their own draft
    const outcome = rejects === 0 ? 'unanimous' : (total - rejects > total / 2 ? 'majority' : 'no_consensus');
    this.db.run('UPDATE decisions SET outcome = ? WHERE id = ?', [outcome, draft.id]);
    this.touch(id);
    return { rejects, outcome };
  }

  #decision(id, version) {
    const d = this.db.get('SELECT * FROM decisions WHERE meeting_id = ? AND version = ?', [id, version]);
    return {
      ...d, actions: parseJson(d.actions, []), risks: parseJson(d.risks, []), conditions: parseJson(d.conditions, []),
      votes: this.db.all('SELECT * FROM votes WHERE decision_id = ?', [d.id]),
    };
  }

  #saveObjections(id, round, r) {
    if (this.db.get('SELECT id FROM objections WHERE response_id = ?', [r.id])) return;
    const { members } = this.#load(id);
    this.db.tx(() => {
      let n = this.db.get('SELECT MAX(number) AS n FROM objections WHERE meeting_id = ?', [id])?.n || 0;
      for (const o of r.data.objections) {
        const target = members.find((m) => m.role_key === o.to);
        this.db.run(
          `INSERT INTO objections (id, number, meeting_id, round_id, response_id, from_member_id, to_member_id, severity, title, body, suggestion, created_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
          [uid('obj'), ++n, id, round.id, r.id, r.member_id, target.member_id, o.severity, o.title, o.body, o.suggestion, this.now()],
        );
      }
    });
    this.touch(id);
  }

  #saveRebuttals(id, round, r, targeted) {
    this.db.tx(() => {
      for (const b of r.data.rebuttals) {
        const o = targeted.find((x) => `O${x.number}` === b.id);
        if (!o) continue;
        this.db.run('INSERT INTO rebuttals (id, objection_id, meeting_id, round_id, response_id, member_id, stance, body, change_made, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
          [uid('reb'), o.id, id, round.id, r.id, r.member_id, b.stance, b.body, b.change, this.now()]);
        this.db.run(`UPDATE objections SET status = 'answered' WHERE id = ?`, [o.id]);
      }
    });
    this.touch(id);
  }

  #saveReviews(id, r, pending) {
    this.db.tx(() => {
      for (const v of r.data.objection_reviews) {
        const o = pending.find((x) => `O${x.number}` === v.id);
        if (!o) continue;
        this.db.run('INSERT INTO objection_reviews (id, objection_id, meeting_id, response_id, member_id, verdict, note, created_at) VALUES (?,?,?,?,?,?,?,?)',
          [uid('orv'), o.id, id, r.id, r.member_id, v.verdict, v.note, this.now()]);
        this.db.run('UPDATE objections SET status = ? WHERE id = ?', [v.verdict, o.id]);
      }
    });
    this.touch(id);
  }
}
