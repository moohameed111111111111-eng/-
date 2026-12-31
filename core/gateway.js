import { CONNECTORS } from './providers/index.js';
import {
  CLOUDFLARE_AUDIO_MODELS, CLOUDFLARE_IMAGE_MODELS, PROVIDERS, PolicyError, SEARCH_ID, assertRequestAllowed, dayKey, limitsFor, nextReset, scopeKey,
} from './policy.js';
import { estimateTokens, parseJson, redact, sleep, uid } from './util.js';

const MANUAL_LOCKS = new Set(['PAID_TIER_DETECTED', 'PAYMENT_REQUIRED', 'COST_DETECTED']);
const ACCOUNT_FAULTS = new Set(['AUTH_INVALID', 'GITHUB_LINK_REQUIRED']); // only the user can fix these, and the connection test clears them
const RETRYABLE = new Set(['RATE_MINUTE', 'UPSTREAM_BUSY', 'SERVER', 'NETWORK', 'TIMEOUT']);
const MAX_WAIT_MS = 95000;
const PLAN_CHECK_MS = 10 * 60000; // reading the plan is free but limited to 10 times in 10 minutes

export class CallError extends Error {
  constructor(code, detail = {}) {
    super(code);
    this.name = 'CallError';
    this.code = code;
    this.detail = detail;
  }
}

// The only place in the project that sends anything to the internet.
export class Gateway {
  constructor({ db, http, vault, now = Date.now, wait = sleep, platform = 'server' }) {
    Object.assign(this, { db, http, vault, now, wait, platform });
    this.recent = new Map(); // scope -> [{at, tokens, out}] for the per-minute windows
    this.outCaps = new Map(); // scope -> output tokens per minute, learned from a refusal
    this.queues = new Map(); // scope -> promise, one request at a time per quota scope
  }

  row(id) { return this.db.get('SELECT * FROM providers WHERE id = ?', [id]); }

  log(entry) {
    const id = uid('log');
    this.db.run(
      `INSERT INTO call_logs (id, at, provider_id, model, purpose, meeting_id, member_id, outcome, http_status, code, message, latency_ms, tokens_in, tokens_out, cost, provider_request_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [id, this.now(), entry.provider, entry.model ?? null, entry.purpose, entry.meetingId ?? null, entry.memberId ?? null,
        entry.outcome, entry.http ?? null, entry.code ?? null, entry.message ?? null, entry.latency ?? null,
        entry.tokensIn ?? null, entry.tokensOut ?? null, entry.cost ?? null, entry.requestId ?? null],
    );
    return id;
  }

  // ---- circuits -----------------------------------------------------------------------------
  circuit(scope) {
    const c = this.db.get('SELECT * FROM circuits WHERE scope = ?', [scope]);
    if (!c) return null;
    if (c.until != null && c.until <= this.now()) {
      this.db.run('DELETE FROM circuits WHERE scope = ?', [scope]);
      return null;
    }
    return c;
  }

  open(scope, code, until, detail = '') {
    this.db.run('DELETE FROM circuits WHERE scope = ?', [scope]);
    this.db.run('INSERT INTO circuits (scope, code, opened_at, until, detail) VALUES (?,?,?,?,?)',
      [scope, code, this.now(), until, redact(detail)]);
  }

  // ---- usage --------------------------------------------------------------------------------
  usage(providerId, model) {
    return this.db.get('SELECT * FROM usage_daily WHERE scope = ? AND day = ?',
      [scopeKey(providerId, model), dayKey(providerId, this.now())]);
  }

  bump(providerId, model, patch) {
    const scope = scopeKey(providerId, model);
    const day = dayKey(providerId, this.now());
    if (!this.db.get('SELECT scope FROM usage_daily WHERE scope = ? AND day = ?', [scope, day])) {
      this.db.run('INSERT INTO usage_daily (scope, day) VALUES (?,?)', [scope, day]);
    }
    this.db.run(
      `UPDATE usage_daily SET requests = requests + ?, tokens_in = tokens_in + ?, tokens_out = tokens_out + ?,
         reported_limit = COALESCE(?, reported_limit),
         reported_remaining = COALESCE(?, CASE WHEN reported_remaining > ? THEN reported_remaining - ? WHEN reported_remaining IS NULL THEN NULL ELSE 0 END),
         reported_at = COALESCE(?, reported_at)
       WHERE scope = ? AND day = ?`,
      [patch.requests || 0, patch.tokensIn || 0, patch.tokensOut || 0,
        patch.limit ?? null, patch.remaining ?? null, patch.requests || 0, patch.requests || 0,
        patch.remaining != null ? this.now() : null, scope, day],
    );
  }

  quota(providerId, model) {
    const p = PROVIDERS[providerId];
    const base = limitsFor(providerId, model);
    const u = this.usage(providerId, model);
    const row = this.row(providerId);
    const used = u?.requests || 0;
    const reported = u?.reported_remaining != null;
    let limit = u?.reported_limit ?? base?.rpd ?? null;
    let remaining = reported ? u.reported_remaining : (limit == null ? null : Math.max(0, limit - used));
    const cap = row?.daily_cap;
    if (cap != null) remaining = Math.min(remaining ?? Infinity, Math.max(0, cap - used));
    // The provider's own count, when it has one, also includes what the account used outside this app.
    const account = parseJson(row?.account);
    // checkedAt must be a real time: older stored account shapes may carry
    // tokens without it, and dayKey() on an invalid time throws RangeError,
    // which used to turn /estimate (and bootstrap quotas) into INTERNAL 500s.
    const told = account?.tokens && Number.isFinite(account.checkedAt) && dayKey(providerId, account.checkedAt) === dayKey(providerId, this.now()) ? account.tokens : null;
    // It is read every ten minutes at most, so what this app has used since then is added to it.
    const since = told ? this.db.get('SELECT COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0) AS n FROM call_logs WHERE provider_id = ? AND at >= ?', [providerId, account.checkedAt]).n : 0;
    const tokensUsed = Math.max((u?.tokens_in || 0) + (u?.tokens_out || 0), (told?.used || 0) + since);
    const tokenLimit = account?.tokens?.limit ?? base?.tpd ?? null;
    if (tokenLimit && tokensUsed >= tokenLimit) remaining = 0;
    return {
      scope: scopeKey(providerId, model), used, limit, remaining, cap: cap ?? null,
      tokensUsed, tokenLimit, rpm: base?.rpm ?? null, tpm: base?.tpm ?? null,
      source: reported || told ? 'provider' : (base ? (p.limitsBasis === 'official' ? 'official' : 'reported') : 'none'),
      resetAt: nextReset(providerId, this.now()), window: p.quotaWindow || 'day',
    };
  }

  relayPending(providerId) { return this.platform === 'web' && Boolean(PROVIDERS[providerId].webRelay) && !this.row(providerId)?.relay_ack_at; }

  // ---- can this member speak right now? -------------------------------------------------------
  // Returns null when a real call is permitted, otherwise a code the UI can explain.
  blocker(providerId, model) {
    const p = PROVIDERS[providerId];
    if (!p) return 'PROVIDER_UNKNOWN';
    const row = this.row(providerId);
    if (!p.freeGeneration) return 'NO_FREE_API';
    if (!row?.key_cipher) return 'NO_KEY';
    if (!row.enabled) return 'PROVIDER_DISABLED';
    if (p.billingAckRequired && !row.no_billing_ack_at) return 'BILLING_ACK_REQUIRED';
    if (this.relayPending(providerId)) return 'RELAY_ACK_REQUIRED';
    if (p.kind !== 'search' && !this.modelIsFree(providerId, model)
      && !(providerId === 'cloudflare' && (CLOUDFLARE_IMAGE_MODELS.includes(model) || CLOUDFLARE_AUDIO_MODELS.includes(model)))) return 'MODEL_NOT_FREE'; // run-endpoint models are whitelisted in policy, not in the chat catalogue
    const c = this.circuit(`${providerId}|*`) || this.circuit(scopeKey(providerId, model));
    if (c) return c.code;
    if (this.quota(providerId, model).remaining === 0) return p.quotaWindow === 'month' ? 'QUOTA_MONTH' : 'QUOTA_DAY';
    if (row.test_status === 'failed' && ACCOUNT_FAULTS.has(row.test_code)) return row.test_code;
    return null;
  }

  modelIsFree(providerId, model) {
    const p = PROVIDERS[providerId];
    if (!model) return false;
    if (p.models) return Object.hasOwn(p.models, model);
    const m = this.db.get('SELECT is_free FROM models WHERE provider_id = ? AND model_id = ?', [providerId, model]);
    return Boolean(m?.is_free);
  }

  // ---- low-level send -------------------------------------------------------------------------
  async send(providerId, req, { purpose, model = null, meetingId, memberId, signal, needsKey = true, timeoutMs = PROVIDERS[providerId]?.timeoutMs || 90000 }) {
    const connector = CONNECTORS[providerId];
    const row = this.row(providerId);
    let key = null;
    const meta = { provider: providerId, model, purpose, meetingId, memberId };
    try {
      const routeKind = assertRequestAllowed(providerId, req, model);
      // Storage ('files') routes carry no model and no generation limits:
      // the chat blocker (free plan, quota, circuits) does not apply to
      // them, but the key requirement below still does.
      if (routeKind !== 'free-read' && routeKind !== 'files') {
        const blocked = this.blocker(providerId, model);
        if (blocked) throw new PolicyError(blocked);
      }
      if (needsKey) {
        if (!row?.key_cipher) throw new PolicyError('NO_KEY');
        if (this.relayPending(providerId)) throw new PolicyError('RELAY_ACK_REQUIRED');
        key = await this.vault.decrypt(row.key_cipher);
      }
    } catch (err) {
      const code = err instanceof PolicyError ? err.code : 'KEY_UNREADABLE';
      this.log({ ...meta, outcome: 'blocked', code });
      throw new CallError(code, { blocked: true, ...(err.detail || {}) });
    }

    const started = this.now();
    let res;
    try {
      res = await this.http({
        method: req.method, url: req.url, body: req.body, timeoutMs, signal,
        headers: { accept: 'application/json', ...req.headers, ...(key ? connector.authHeaders(key) : {}) },
      });
    } catch (err) {
      const code = signal?.aborted ? 'ABORTED' : (err?.code === 'TIMEOUT' ? 'TIMEOUT' : 'NETWORK');
      const message = redact(err?.message, key);
      this.log({ ...meta, outcome: 'error', code, message, latency: this.now() - started });
      throw new CallError(code, { message });
    }
    return { res, key, meta, latency: this.now() - started, connector };
  }

  async readJson(providerId, req, opts) {
    const { res, key, meta, latency, connector } = await this.send(providerId, req, opts);
    if (res.status < 200 || res.status >= 300) {
      const e = connector.parseError(res.status, res.headers, redactBody(res.text, key));
      this.log({ ...meta, outcome: 'error', http: res.status, code: e.code, message: e.message, latency });
      throw new CallError(e.code, { message: e.message, http: res.status });
    }
    let json;
    try { json = JSON.parse(res.text); } catch {
      this.log({ ...meta, outcome: 'error', http: res.status, code: 'BAD_JSON', latency });
      throw new CallError('BAD_JSON', { http: res.status });
    }
    this.log({ ...meta, outcome: 'ok', http: res.status, latency });
    return json;
  }

  // ---- catalogue ------------------------------------------------------------------------------
  async refreshModels(providerId, { withKey } = {}) {
    const connector = CONNECTORS[providerId];
    const hasKey = Boolean(this.row(providerId)?.key_cipher);
    const needsKey = withKey ?? (hasKey || !connector.publicCatalogue);
    const json = await this.readJson(providerId, connector.listModels(), { purpose: 'models', needsKey, timeoutMs: 30000 });
    const list = connector.parseModels(json).slice(0, 2000);
    this.db.tx(() => {
      this.db.run('DELETE FROM models WHERE provider_id = ?', [providerId]);
      for (const m of list) {
        this.db.run('INSERT OR REPLACE INTO models (provider_id, model_id, label, is_free, context_length, json_mode) VALUES (?,?,?,?,?,?)',
          [providerId, m.id, String(m.label).slice(0, 160), m.free ? 1 : 0, m.context, m.jsonMode ? 1 : 0]);
      }
      this.db.run('UPDATE providers SET catalogue_at = ? WHERE id = ?', [this.now(), providerId]);
    });
    return list;
  }

  async refreshAccount(providerId) {
    const connector = CONNECTORS[providerId];
    if (!connector.keyInfo) return null;
    const info = connector.parseKeyInfo(await this.readJson(providerId, connector.keyInfo(), { purpose: 'account', timeoutMs: 30000 }));
    info.checkedAt = this.now();
    if (PROVIDERS[providerId].kind === 'search') {
      // The provider's own count lags behind, so the lower of the two balances is the one to trust.
      if (info.daily) info.daily.remaining = Math.min(info.daily.remaining, Math.max(0, info.daily.limit - (this.usage(providerId, '')?.requests || 0)));
    }
    if (info.free === false) this.open(`${providerId}|*`, 'PAID_TIER_DETECTED', null, `plan=${info.plan} ${info.walletUsd != null ? `wallet=${info.walletUsd}` : `paygo=${info.paygoLimit}`}`);
    this.db.run('UPDATE providers SET account = ? WHERE id = ?', [JSON.stringify(info), providerId]);
    if (info.daily) this.bump(providerId, '*', { limit: info.daily.limit, remaining: info.daily.remaining });
    return info;
  }

  // Where the provider can say whether an account could be charged, ask before using it, not after.
  async ensureFreePlan(providerId) {
    const row = this.row(providerId);
    if (!PROVIDERS[providerId].planCheck || !row?.key_cipher || !row.enabled || this.relayPending(providerId)) return;
    const account = parseJson(row.account);
    if (this.now() - account?.checkedAt < PLAN_CHECK_MS && account.free) return;
    await this.refreshAccount(providerId);
  }

  async ensureFreshCatalogue(providerId) {
    const maxAge = PROVIDERS[providerId].catalogueMaxAgeMs;
    if (!maxAge) return;
    const at = this.row(providerId)?.catalogue_at;
    if (at && this.now() - at < maxAge) return;
    await this.refreshModels(providerId);
  }

  // ---- web search -----------------------------------------------------------------------------
  // One credit per call. The account's plan is confirmed first, so a paid plan never gets as far as a search.
  async search({ query, maxResults = 5, purpose = 'search', meetingId, signal }) {
    const provider = SEARCH_ID;
    const connector = CONNECTORS[provider];
    const meta = { provider, purpose, meetingId };
    const account = parseJson(this.row(provider)?.account);
    if (this.row(provider)?.key_cipher && this.row(provider).enabled && !(this.now() - account?.checkedAt < PLAN_CHECK_MS && account.free)) await this.refreshAccount(provider);

    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw new CallError('ABORTED');
      const { res, key, latency } = await this.send(provider, connector.buildSearch({ query, maxResults }), { purpose, meetingId, signal, timeoutMs: 40000 });
      if (res.status >= 200 && res.status < 300) {
        let out = null;
        try { out = connector.parseSearch(JSON.parse(res.text)); } catch { /* handled below */ }
        this.bump(provider, '', { requests: out?.credits ?? 1 });
        const logId = this.log({ ...meta, outcome: out ? 'ok' : 'error', http: res.status, code: out ? null : 'BAD_JSON', latency, requestId: out?.requestId });
        if (!out) throw new CallError('BAD_JSON');
        return { ...out, logId, latency };
      }
      const e = connector.parseError(res.status, res.headers, redactBody(res.text, key));
      this.log({ ...meta, outcome: 'error', http: res.status, code: e.code, message: e.message, latency });
      if (e.code === 'QUOTA_MONTH') this.open(`${provider}|*`, 'QUOTA_MONTH', nextReset(provider, this.now()), e.message);
      if (MANUAL_LOCKS.has(e.code)) this.open(`${provider}|*`, e.code, null, e.message);
      if (e.code === 'AUTH_INVALID') this.db.run(`UPDATE providers SET test_status = 'failed', test_code = ?, tested_at = ? WHERE id = ?`, [e.code, this.now(), provider]);
      if (attempt || !RETRYABLE.has(e.code) || e.retryAfterMs > 20000) throw new CallError(e.code, { message: e.message, http: res.status });
      await this.wait(e.retryAfterMs || 2500, signal);
    }
  }

  // ---- generation -----------------------------------------------------------------------------
  // The most a model may write in one reply: the smaller of what was asked and its per-minute output cap, if it has one.
  outputCap(provider, model) { return this.outCaps.get(scopeKey(provider, model)) ?? limitsFor(provider, model)?.otpm ?? Infinity; }

  minuteWait(scope, limits, tokens, out = 0, outCap = Infinity) {
    if (!limits) return 0;
    const t = this.now();
    const list = (this.recent.get(scope) || []).filter((x) => t - x.at < 60000);
    this.recent.set(scope, list);
    let wait = 0;
    if (limits.rpm && list.length >= limits.rpm) wait = Math.max(wait, list[list.length - limits.rpm].at + 60000 - t);
    for (const [cap, field, need] of [[limits.tpm || Infinity, 'tokens', tokens], [outCap, 'out', out]]) {
      let sum = list.reduce((a, x) => a + x[field], 0);
      for (const x of list) {
        if (sum + need <= cap) break;
        wait = Math.max(wait, x.at + 60000 - t);
        sum -= x[field];
      }
    }
    return wait > 0 ? wait + 400 : 0;
  }

  generate(opts) {
    const scope = scopeKey(opts.provider, opts.model);
    const line = PROVIDERS[opts.provider].parallelModels ? `${opts.provider}|${opts.model}` : scope;
    const prev = this.queues.get(line) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => this.#generate(scope, opts));
    this.queues.set(line, run.catch(() => {}));
    return run;
  }

  // ---- file storage (kind 'storage', e.g. Dropbox) -------------------------------------------
  // The user's own files, listed/read/written with their token. No model,
  // no generation limits; every call still goes through the policy route
  // check and the vault-decrypted key in send().
  async listFiles(providerId, { path = '' } = {}) {
    const connector = CONNECTORS[providerId];
    const entries = [];
    let page = connector.parseListFolder(await this.readJson(providerId, connector.buildListFolder({ path }), { purpose: 'files:list', timeoutMs: 30000 }));
    entries.push(...page.entries);
    while (page.hasMore && page.cursor && entries.length < 200) {
      page = connector.parseListFolder(await this.readJson(providerId, connector.buildListFolderContinue({ cursor: page.cursor }), { purpose: 'files:list', timeoutMs: 30000 }));
      entries.push(...page.entries);
    }
    return entries.slice(0, 200);
  }

  async fileLink(providerId, { path }) {
    const connector = CONNECTORS[providerId];
    const out = connector.parseLink(await this.readJson(providerId, connector.buildLink({ path }), { purpose: 'files:link', timeoutMs: 30000 }));
    if (!out.link) throw new CallError('NOT_FOUND', { message: 'no download link' });
    return out;
  }

  async uploadFile(providerId, { path, bytes }) {
    const connector = CONNECTORS[providerId];
    const json = await this.readJson(providerId, connector.buildUpload({ path, bytes }), { purpose: 'files:upload', timeoutMs: 120000 });
    return connector.parseUpload(json);
  }

  async #generate(scope, { provider, model, system, user, maxTokens: wanted, json = true, purpose, meetingId, memberId, signal, onWait }) {
    const p = PROVIDERS[provider];
    const connector = CONNECTORS[provider];
    const meta = { provider, model, purpose, meetingId, memberId };
    const limits = limitsFor(provider, model);
    const input = estimateTokens(system) + estimateTokens(user);
    let attempt = 0;
    let useJson = json;

    for (;;) {
      if (signal?.aborted) throw new CallError('ABORTED');
      if (p.freeGeneration && this.row(provider)?.key_cipher) {
        // A dropped connection here should not cost a member its turn.
        const read = async () => { await this.ensureFreePlan(provider); await this.ensureFreshCatalogue(provider); };
        await read().catch(async (e) => { if (!RETRYABLE.has(e.code)) throw e; await this.wait(3000, signal); await read(); });
      }
      const blocked = this.blocker(provider, model);
      if (blocked) {
        this.log({ ...meta, outcome: 'blocked', code: blocked });
        throw new CallError(blocked, { blocked: true });
      }

      const outCap = this.outputCap(provider, model);
      const maxTokens = Math.min(wanted, outCap);
      const pause = this.minuteWait(scope, limits, input + maxTokens, maxTokens, outCap);
      if (pause) {
        onWait?.(this.now() + pause, 'RATE_MINUTE');
        await this.wait(pause, signal);
        onWait?.(null);
        continue; // state may have changed while waiting
      }

      const jsonCapable = provider !== 'openrouter'
        || Boolean(this.db.get('SELECT json_mode FROM models WHERE provider_id = ? AND model_id = ?', [provider, model])?.json_mode);
      const req = connector.buildChat({ model, system, user, maxTokens, json: useJson && jsonCapable });

      const slot = { at: this.now(), tokens: input + maxTokens, out: maxTokens };
      this.recent.set(scope, [...(this.recent.get(scope) || []), slot]);

      let failure;
      try {
        const { res, key, latency } = await this.send(provider, req, { purpose, model, meetingId, memberId, signal });
        const lim = connector.readLimits(res.headers);
        this.bump(provider, model, { requests: 1, limit: lim?.limitDay, remaining: lim?.remainingDay });

        if (res.status >= 200 && res.status < 300) {
          let out = null;
          try { out = connector.parseChat(JSON.parse(res.text)); } catch { /* handled below */ }
          if (out?.tokensIn != null) { slot.tokens = out.tokensIn + (out.tokensOut || 0); slot.out = out.tokensOut || 0; }
          this.bump(provider, model, { tokensIn: out?.tokensIn, tokensOut: out?.tokensOut });

          const paid = lim?.paidTier ? 'PAID_TIER_DETECTED' : (out?.cost > 0 ? 'COST_DETECTED' : null);
          const empty = !out || !String(out.text).trim();
          const logId = this.log({
            ...meta, outcome: paid || empty ? 'error' : 'ok', http: res.status,
            code: paid || (empty ? 'EMPTY' : null), message: empty ? redact(out?.finish || out?.embeddedError?.message || '', key) : null,
            latency, tokensIn: out?.tokensIn, tokensOut: out?.tokensOut, cost: out?.cost, requestId: out?.responseId,
          });
          if (paid) {
            this.open(`${provider}|*`, paid, null, paid === 'COST_DETECTED' ? `cost=${out.cost}` : `limits=${lim.limitDay}/${lim.limitMinuteTokens}`);
            throw new CallError(paid, { blocked: true });
          }
          if (empty) { failure = { code: 'EMPTY', message: out?.finish || '' }; }
          else {
            if (lim?.remainingDay === 0) this.open(scope, 'QUOTA_DAY', nextReset(provider, this.now()), 'remaining=0');
            return { ...out, logId, latency, provider, model };
          }
        } else {
          failure = connector.parseError(res.status, res.headers, redactBody(res.text, key));
          this.log({ ...meta, outcome: 'error', http: res.status, code: failure.code, message: failure.message, latency });
          if (failure.outputPerMinute) {
            const tooLong = maxTokens > failure.outputPerMinute;
            this.outCaps.set(scope, failure.outputPerMinute);
            Object.assign(slot, { tokens: 0, out: 0 }); // refused before any work was done
            if (tooLong && attempt < 2) { attempt += 1; continue; } // ask again at once, for a reply that fits
          }
        }
      } catch (err) {
        if (!(err instanceof CallError)) throw err;
        if (err.detail.blocked || err.code === 'ABORTED') throw err;
        failure = { code: err.code, message: err.detail.message || '' };
      }

      // ---- failure handling: stop, wait, or give up. Never switch model or provider. ----
      const { code } = failure;
      if (code === 'QUOTA_DAY') {
        const until = failure.resetAt || (failure.retryAfterMs > 3600000 ? this.now() + failure.retryAfterMs : nextReset(provider, this.now()));
        this.open(scope, 'QUOTA_DAY', until, failure.message);
        throw new CallError('QUOTA_DAY', { until, message: failure.message });
      }
      if (MANUAL_LOCKS.has(code)) {
        this.open(`${provider}|*`, code, null, failure.message);
        throw new CallError(code, { message: failure.message });
      }
      if (ACCOUNT_FAULTS.has(code)) {
        this.db.run(`UPDATE providers SET test_status = 'failed', test_code = ?, test_message = ?, tested_at = ? WHERE id = ?`,
          [code, failure.message, this.now(), provider]);
      }
      if (code === 'JSON_MODE_FAILED' && useJson) { useJson = false; continue; }
      if (RETRYABLE.has(code) && attempt < 2) {
        const backoff = Math.max(failure.retryAfterMs || 0, code === 'RATE_MINUTE' ? 20000 : 2500 * 3 ** attempt);
        if (backoff <= MAX_WAIT_MS) {
          attempt += 1;
          onWait?.(this.now() + backoff, code);
          await this.wait(backoff + 250, signal);
          onWait?.(null);
          continue;
        }
      }
      throw new CallError(code, { message: failure.message, http: failure.http });
    }
  }

  // Generate an image using the provider's image generation model
  async generateImage({ provider, model, prompt, width, height, signal }) {
    const connector = CONNECTORS[provider];
    if (!connector.buildImage) throw new CallError('IMAGE_NOT_SUPPORTED');
    
    const req = connector.buildImage({ model, prompt, width, height });
    const { res, key, latency } = await this.send(provider, req, { purpose: 'image', model, signal });
    
    if (res.status >= 200 && res.status < 300) {
      // Binary response for images
      const buffer = res.binary || new TextEncoder().encode(res.text || '');
      const parsed = connector.parseImage(buffer);
      return {
        image: parsed.image,
        contentType: parsed.contentType || res.contentType || 'image/png',
        provider,
        model,
        latency,
      };
    } else {
      const failure = connector.parseError(res.status, res.headers || {}, redactBody(res.text || '', key));
      throw new CallError(failure.code || 'IMAGE_FAILED', { message: failure.message, http: failure.http });
    }
  }

  // Transcribe audio to text (speech-to-text)
  async transcribeAudio({ provider, model, audio, language, signal }) {
    const connector = CONNECTORS[provider];
    if (!connector.buildTranscription) throw new CallError('TRANSCRIPTION_NOT_SUPPORTED');
    
    const req = connector.buildTranscription({ model, audio, language });
    const { res, key, latency } = await this.send(provider, req, { purpose: 'transcription', model, signal });
    
    if (res.status >= 200 && res.status < 300) {
      const parsed = connector.parseTranscription(JSON.parse(res.text || '{}'));
      return {
        text: parsed.text,
        provider,
        model,
        latency,
      };
    } else {
      const failure = connector.parseError(res.status, res.headers || {}, redactBody(res.text || '', key));
      throw new CallError(failure.code || 'TRANSCRIPTION_FAILED', { message: failure.message, http: failure.http });
    }
  }

  // Convert text to speech
  async textToSpeech({ provider, model, text, speaker, signal }) {
    const connector = CONNECTORS[provider];
    if (!connector.buildSpeech) throw new CallError('TTS_NOT_SUPPORTED');
    
    const req = connector.buildSpeech({ model, text, speaker });
    const { res, key, latency } = await this.send(provider, req, { purpose: 'tts', model, signal });
    
    if (res.status >= 200 && res.status < 300) {
      const buffer = res.binary || new TextEncoder().encode(res.text || '');
      const parsed = connector.parseSpeech(buffer);
      return {
        audio: parsed.audio,
        contentType: parsed.contentType || 'audio/mpeg',
        provider,
        model,
        speaker: speaker || null,
        latency,
      };
    } else {
      const failure = connector.parseError(res.status, res.headers || {}, redactBody(res.text || '', key));
      throw new CallError(failure.code || 'TTS_FAILED', { message: failure.message, http: failure.http });
    }
  }

  // Analyze image with vision model
  async analyzeImage({ provider, model, image, prompt, signal }) {
    const connector = CONNECTORS[provider];
    if (!connector.buildVision) throw new CallError('VISION_NOT_SUPPORTED');
    
    const req = connector.buildVision({ model, image, prompt });
    const { res, key, latency } = await this.send(provider, req, { purpose: 'vision', model, signal });
    
    if (res.status >= 200 && res.status < 300) {
      const parsed = connector.parseVision(JSON.parse(res.text || '{}'));
      return {
        description: parsed.description,
        provider,
        model,
        latency,
      };
    } else {
      const failure = connector.parseError(res.status, res.headers || {}, redactBody(res.text || '', key));
      throw new CallError(failure.code || 'VISION_FAILED', { message: failure.message, http: failure.http });
    }
  }

  // Create text embeddings
  async createEmbedding({ provider, model, text, signal }) {
    const connector = CONNECTORS[provider];
    if (!connector.buildEmbedding) throw new CallError('EMBEDDING_NOT_SUPPORTED');
    
    const req = connector.buildEmbedding({ model, text });
    const { res, key, latency } = await this.send(provider, req, { purpose: 'embedding', model, signal });
    
    if (res.status >= 200 && res.status < 300) {
      const parsed = connector.parseEmbedding(JSON.parse(res.text || '{}'));
      return {
        embedding: parsed.embedding,
        dimensions: parsed.dimensions,
        provider,
        model,
        latency,
      };
    } else {
      const failure = connector.parseError(res.status, res.headers || {}, redactBody(res.text || '', key));
      throw new CallError(failure.code || 'EMBEDDING_FAILED', { message: failure.message, http: failure.http });
    }
  }

  // Translate text
  async translate({ provider, model, text, targetLang, sourceLang, signal }) {
    const connector = CONNECTORS[provider];
    if (!connector.buildTranslation) throw new CallError('TRANSLATION_NOT_SUPPORTED');
    
    const req = connector.buildTranslation({ model, text, targetLang, sourceLang });
    const { res, key, latency } = await this.send(provider, req, { purpose: 'translation', model, signal });
    
    if (res.status >= 200 && res.status < 300) {
      const parsed = connector.parseTranslation(JSON.parse(res.text || '{}'));
      return {
        translation: parsed.translation,
        provider,
        model,
        latency,
      };
    } else {
      const failure = connector.parseError(res.status, res.headers || {}, redactBody(res.text || '', key));
      throw new CallError(failure.code || 'TRANSLATION_FAILED', { message: failure.message, http: failure.http });
    }
  }
}

function redactBody(text, key) {
  return key && text ? text.split(key).join('•••') : text;
}
