// Dropbox OAuth 2.0 (Authorization Code + refresh token) — SERVER ONLY.
//
// This module is imported exclusively by api/[[...path]].mjs on the server.
// It must NEVER be imported from the browser module graph (js/*, browser-host.js,
// core/app.js): it handles the app secret and Dropbox tokens. There are no
// secret values in this file — credentials come from server environment
// variables (DROPBOX_APP_KEY, DROPBOX_APP_SECRET, DROPBOX_TOKEN_KEY), and
// tokens are never logged or returned to the client in plain text.
//
// Per-user isolation without a server database: after the OAuth callback the
// connection (access token, refresh token, account identity) is encrypted
// with AES-GCM under a server-held key and handed to that user's browser as
// an opaque HttpOnly cookie. The browser only ever carries ciphertext; every
// Dropbox call and every refresh happens here, decrypting per request. Each
// user links their own Dropbox account — the app owner's Dropbox or tokens
// are never involved, and there is intentionally no delete operation.
//
// Env: DROPBOX_APP_KEY, DROPBOX_APP_SECRET (required for OAuth),
//      DROPBOX_TOKEN_KEY (recommended; falls back to a key derived from the
//      app secret), DROPBOX_REDIRECT_URI (optional explicit override —
//      otherwise derived from the request origin as
//      <origin>/api/dropbox/oauth/callback, which is the exact value to
//      register in the Dropbox app console).

const API = 'https://api.dropboxapi.com';
const CONTENT = 'https://content.dropboxapi.com';
const COOKIE = 'dbx_conn';
const COOKIE_MAX_AGE = 365 * 24 * 3600;
// Least privilege for an App-folder app: read account, read/write metadata
// and content (create/rename/move/upload live there), create sharing links.
export const DROPBOX_SCOPES = Object.freeze([
  'account_info.read',
  'files.metadata.read',
  'files.metadata.write',
  'files.content.read',
  'files.content.write',
  'sharing.write',
]);
const MAX_UPLOAD_BYTES = 3 * 1024 * 1024; // request payload limits on serverless hosts
const MAX_DOWNLOAD_BYTES = 5 * 1024 * 1024;

class Fail extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new Fail(status, code, message); };

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const fromB64url = (s) => Buffer.from(String(s), 'base64url');

async function deriveKey(material, usage) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(material)));
  const algorithm = usage === 'AES-GCM' ? { name: 'AES-GCM' } : { name: 'HMAC', hash: 'SHA-256' };
  return crypto.subtle.importKey('raw', digest, algorithm, false, usage === 'AES-GCM' ? ['encrypt', 'decrypt'] : ['sign', 'verify']);
}

function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// Dropbox paths are literal names; keep traversal segments out of destinations.
const cleanName = (s) => String(s || '').split(/[\\/]/).pop().trim().replace(/^\.+/, '').slice(0, 255);
function cleanFolder(s) {
  const parts = String(s || '').replace(/\\/g, '/').split('/').map((p) => p.trim()).filter((p) => p && p !== '.' && p !== '..');
  return parts.length ? `/${parts.join('/')}` : '';
}
function cleanDropPath(s) {
  const p = cleanFolder(s);
  if (!p) fail(400, 'DROPBOX_BAD_REQUEST', 'A Dropbox path is required');
  return p;
}
const entryOf = (e) => ({
  tag: e?.['.tag'] || null,
  name: e?.name || '',
  path: e?.path_display || e?.path_lower || '',
  size: e?.size ?? null,
  modified: e?.server_modified || e?.client_modified || null,
});
const sortEntries = (list) => list.sort((a, b) => (a.tag === 'folder' ? 0 : 1) - (b.tag === 'folder' ? 0 : 1) || a.name.localeCompare(b.name));

function mapDropboxError(status, json, headers) {
  const summary = String(json?.error_summary || json?.error || '');
  if (status === 429 || summary.includes('rate_limit')) return new Fail(429, 'DROPBOX_RATE_LIMITED', 'Dropbox rate limit — retry after ' + (headers?.get?.('retry-after') || '?') + 's');
  if (summary.includes('path/not_found') || summary.includes('id/not_found')) return new Fail(404, 'DROPBOX_NOT_FOUND', 'Not found in Dropbox');
  if (summary.includes('conflict') || summary.includes('already_exists')) return new Fail(409, 'DROPBOX_CONFLICT', 'That name already exists in Dropbox');
  if (summary.includes('no_permission') || summary.includes('access_error') || summary.includes('not_allowed') || summary.includes('disabled')) return new Fail(403, 'DROPBOX_PERMISSION', 'Dropbox refused this operation for your account');
  if (status === 401) return new Fail(401, 'DROPBOX_AUTH_FAILED', 'Dropbox rejected the connection');
  return new Fail(502, 'DROPBOX_FAILED', summary ? `Dropbox error: ${summary.slice(0, 160)}` : `Dropbox HTTP ${status}`);
}

export function createDropboxService({ appKey = '', appSecret = '', tokenKey = '', redirectUri = '', fetchImpl = fetch, now = Date.now } = {}) {
  const configured = Boolean(appKey && appSecret);
  const stateKeyP = configured ? deriveKey(`dropbox-oauth-state:${appSecret}`, 'HMAC') : null;
  const tokenKeyP = configured ? deriveKey(tokenKey || `dropbox-token:${appSecret}`, 'AES-GCM') : null;

  const redirectFor = (origin) => redirectUri || (origin ? `${String(origin).replace(/\/$/, '')}/api/dropbox/oauth/callback` : '');

  async function signState(payload) {
    const data = b64url(new TextEncoder().encode(JSON.stringify(payload)));
    const key = await stateKeyP;
    const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
    return `${data}.${b64url(new Uint8Array(sig))}`;
  }
  async function verifyState(state) {
    const [data, sig] = String(state || '').split('.');
    if (!data || !sig || !stateKeyP) return null;
    const key = await stateKeyP;
    const expect = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
    if (!timingSafeEqual(fromB64url(sig), Buffer.from(expect))) return null;
    try {
      const payload = JSON.parse(new TextDecoder().decode(fromB64url(data)));
      return payload && payload.exp > now() ? payload : null;
    } catch { return null; }
  }

  async function encryptConn(conn) {
    const key = await tokenKeyP;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(conn)));
    return `v1.${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
  }
  async function decryptConn(text) {
    try {
      const [v, iv, ct] = String(text || '').split('.');
      if (v !== 'v1' || !iv || !ct) return null;
      const key = await tokenKeyP;
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(iv) }, key, fromB64url(ct));
      const conn = JSON.parse(new TextDecoder().decode(pt));
      return conn && conn.refreshToken ? conn : null;
    } catch { return null; }
  }
  const cookieOf = (headers) => {
    const raw = String(headers.cookie || '');
    for (const part of raw.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === COOKIE) return rest.join('=');
    }
    return '';
  };
  const setCookie = (value, secure, maxAge = COOKIE_MAX_AGE) =>
    `${COOKIE}=${value}; HttpOnly; Path=/api/dropbox; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  async function tokenRequest(form) {
    let res;
    try {
      res = await fetchImpl(`${API}/oauth2/token`, {
        method: 'POST',
        headers: {
          authorization: `Basic ${Buffer.from(`${appKey}:${appSecret}`).toString('base64')}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams(form).toString(),
      });
    } catch { fail(502, 'DROPBOX_FAILED', 'Could not reach Dropbox'); }
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = JSON.parse(text); } catch { /* handled below */ }
    if (res.status < 200 || res.status >= 300 || !json?.access_token) {
      if (json?.error === 'invalid_grant') fail(401, 'DROPBOX_NOT_CONNECTED', 'The Dropbox connection was revoked or expired — link it again');
      fail(502, 'DROPBOX_AUTH_FAILED', `Dropbox token endpoint HTTP ${res.status}`);
    }
    return json;
  }

  async function refresh(conn) {
    const json = await tokenRequest({ grant_type: 'refresh_token', refresh_token: conn.refreshToken });
    conn.accessToken = json.access_token;
    if (json.refresh_token) conn.refreshToken = json.refresh_token; // in case Dropbox rotates it
    conn.expiresAt = now() + (Number(json.expires_in) || 14400) * 1000;
    conn._rotated = true;
  }
  const fresh = async (conn) => { if (!conn.accessToken || !conn.expiresAt || conn.expiresAt - now() < 60000) await refresh(conn); };

  async function dropboxApi(conn, route, bodyJson, { content = false, arg = null, raw = null, binary = false, retry = true } = {}) {
    await fresh(conn);
    const send = () => fetchImpl(`${content ? CONTENT : API}/2${route}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${conn.accessToken}`,
        ...(arg ? { 'dropbox-api-arg': JSON.stringify(arg) } : { 'content-type': 'application/json' }),
      },
      body: arg ? (raw ?? undefined) : JSON.stringify(bodyJson ?? {}),
    }).catch(() => fail(502, 'DROPBOX_FAILED', 'Could not reach Dropbox'));
    let res = await send();
    if (res.status === 401 && retry) {
      // One forced refresh + retry when Dropbox says the access token died early.
      try { const t = await res.text(); if (/token_expired|invalid_access_token/.test(t)) { await refresh(conn); res = await send(); } else res = { ...res, _text: t, status: 401, headers: res.headers, text: async () => t, json: async () => { try { return JSON.parse(t); } catch { return null; } } }; }
      catch (e) { if (e instanceof Fail && e.code === 'DROPBOX_NOT_CONNECTED') throw e; }
    }
    if (binary) {
      if (res.status >= 200 && res.status < 300) return new Uint8Array(await res.arrayBuffer());
      const text = typeof res._text === 'string' ? res._text : await res.text().catch(() => '');
      let json = null; try { json = JSON.parse(text); } catch { /* below */ }
      throw mapDropboxError(res.status, json, res.headers);
    }
    const text = typeof res._text === 'string' ? res._text : await res.text().catch(() => '');
    let json = null;
    try { json = JSON.parse(text); } catch { fail(502, 'DROPBOX_FAILED', 'Dropbox sent an unreadable reply'); }
    if (res.status < 200 || res.status >= 300) throw mapDropboxError(res.status, json, res.headers);
    return json;
  }

  async function handle(req) {
    const method = req.method || 'GET';
    const path = String(req.path || '').replace(/^\/api\/dropbox/, '') || '/';
    const query = req.query || {};
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const headers = {};
    for (const [k, v] of Object.entries(req.headers || {})) headers[k.toLowerCase()] = v;
    const origin = String(req.origin || '').replace(/\/$/, '');
    const secure = origin.startsWith('https://');
    let conn = null;
    const respond = async (status, json) => {
      const hdrs = {};
      if (conn?._rotated) { hdrs['set-cookie'] = setCookie(await encryptConn(conn), secure); conn._rotated = false; }
      return { status, json, headers: hdrs };
    };
    try {
      if (path === '/oauth/start' && method === 'GET') {
        if (!configured) fail(503, 'DROPBOX_NOT_CONFIGURED', 'Dropbox is not configured on the server');
        const next = typeof query.next === 'string' && query.next.startsWith('#/') ? query.next.slice(0, 80) : '#/integrations';
        const state = await signState({ n: b64url(crypto.getRandomValues(new Uint8Array(16))), exp: now() + 10 * 60000, next });
        const url = new URL('https://www.dropbox.com/oauth2/authorize');
        url.searchParams.set('client_id', appKey);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('redirect_uri', redirectFor(origin));
        url.searchParams.set('state', state);
        url.searchParams.set('token_access_type', 'offline'); // ask for a refresh token
        url.searchParams.set('scope', DROPBOX_SCOPES.join(' '));
        return { status: 302, json: null, headers: { location: url.toString() } };
      }
      if (path === '/oauth/callback' && method === 'GET') {
        if (!configured) fail(503, 'DROPBOX_NOT_CONFIGURED', 'Dropbox is not configured on the server');
        const back = (mark) => ({ status: 302, json: null, headers: { location: `${origin}/?dbx=${mark}#/integrations` } });
        if (query.error || !query.code) return back('error');
        const payload = await verifyState(query.state);
        if (!payload) fail(400, 'DROPBOX_STATE_INVALID', 'Invalid or expired OAuth state');
        const json = await tokenRequest({ grant_type: 'authorization_code', code: String(query.code), redirect_uri: redirectFor(origin) });
        conn = {
          accessToken: json.access_token,
          refreshToken: json.refresh_token || '',
          expiresAt: now() + (Number(json.expires_in) || 14400) * 1000,
          accountId: '',
          name: '',
          email: '',
        };
        if (!conn.refreshToken) fail(502, 'DROPBOX_AUTH_FAILED', 'Dropbox did not issue a refresh token');
        const account = await dropboxApi(conn, '/users/get_current_account', {});
        conn.accountId = account.account_id || '';
        conn.name = account.name?.display_name || '';
        conn.email = account.email || '';
        const ct = await encryptConn(conn);
        conn._rotated = false;
        return { status: 302, json: null, headers: { location: `${origin}/?dbx=connected${payload.next || '#/integrations'}`, 'set-cookie': setCookie(ct, secure) } };
      }

      // Everything below is called by the app itself (a custom header a
      // cross-site page cannot set without a preflight) — never by navigation.
      if (headers['x-council'] !== '1') fail(403, 'BAD_ORIGIN', 'Refused: not called from the app');
      if (path === '/status' && method === 'GET') {
        // Presence booleans only (never values): lets the owner see exactly
        // which env var is missing without exposing any secret.
        const presence = { appKeySet: Boolean(appKey), appSecretSet: Boolean(appSecret), tokenKeySet: Boolean(tokenKey) };
        if (!configured) return { status: 200, json: { configured: false, connected: false, account: null, ...presence }, headers: { 'cache-control': 'no-store' } };
        conn = await decryptConn(cookieOf(headers));
        return { status: 200, json: { configured: true, connected: Boolean(conn), account: conn ? { name: conn.name || '', email: conn.email || '' } : null, ...presence }, headers: { 'cache-control': 'no-store' } };
      }
      if (!configured) fail(503, 'DROPBOX_NOT_CONFIGURED', 'Dropbox is not configured on the server');
      conn = await decryptConn(cookieOf(headers));
      if (!conn) fail(401, 'DROPBOX_NOT_CONNECTED', 'Dropbox is not linked in this browser');

      if (path === '/disconnect' && method === 'POST') {
        try { await dropboxApi(conn, '/auth/token/revoke', {}, { retry: false }); } catch { /* best effort: clearing the cookie disconnects here regardless */ }
        return { status: 200, json: { ok: true, connected: false }, headers: { 'set-cookie': setCookie('', secure, 0) } };
      }
      if (path === '/files' && method === 'GET') {
        const folder = cleanFolder(query.path);
        const entries = [];
        let page = await dropboxApi(conn, '/files/list_folder', { path: folder, recursive: false, limit: 1000, include_non_downloadable_files: true });
        entries.push(...(page.entries || []).map(entryOf));
        let pages = 0;
        while (page.has_more && page.cursor && pages < 10 && entries.length < 2000) {
          page = await dropboxApi(conn, '/files/list_folder/continue', { cursor: page.cursor });
          entries.push(...(page.entries || []).map(entryOf));
          pages++;
        }
        return respond(200, { entries: sortEntries(entries) });
      }
      if (path === '/search' && method === 'GET') {
        const q = String(query.q || '').trim().slice(0, 200);
        if (!q) return respond(200, { entries: [] });
        const res = await dropboxApi(conn, '/files/search_v2', { query: q, options: { max_results: 100, file_status: { '.tag': 'active' } } });
        const entries = (res.matches || []).map((m) => m?.match?.metadata).filter(Boolean).map(entryOf);
        return respond(200, { entries: sortEntries(entries) });
      }
      if (path === '/info' && method === 'GET') {
        const meta = await dropboxApi(conn, '/files/get_metadata', { path: cleanDropPath(query.path) });
        return respond(200, entryOf(meta));
      }
      if (path === '/download' && method === 'POST') {
        const p = cleanDropPath(body.path);
        const meta = await dropboxApi(conn, '/files/get_metadata', { path: p });
        if (meta?.['.tag'] !== 'file') fail(400, 'DROPBOX_BAD_REQUEST', 'That is not a file');
        if ((meta.size || 0) > MAX_DOWNLOAD_BYTES) fail(413, 'DROPBOX_TOO_LARGE', 'File is larger than the 5MB download limit');
        const bytes = await dropboxApi(conn, '/files/download', null, { content: true, arg: { path: p }, binary: true });
        if (bytes.length > MAX_DOWNLOAD_BYTES) fail(413, 'DROPBOX_TOO_LARGE', 'File is larger than the 5MB download limit');
        return respond(200, { name: meta.name, size: bytes.length, content: Buffer.from(bytes).toString('base64') });
      }
      if (path === '/upload' && method === 'POST') {
        const name = cleanName(body.name);
        if (!name || typeof body.content !== 'string' || !body.content) fail(400, 'DROPBOX_BAD_REQUEST', 'A file name and content are required');
        const bytes = Buffer.from(body.content, 'base64');
        if (!bytes.length) fail(400, 'DROPBOX_BAD_REQUEST', 'Empty file');
        if (bytes.length > MAX_UPLOAD_BYTES) fail(413, 'DROPBOX_TOO_LARGE', 'File is larger than the 3MB upload limit');
        const target = `${cleanFolder(body.path)}/${name}`;
        const meta = await dropboxApi(conn, '/files/upload', null, { content: true, arg: { path: target, mode: 'add', autorename: false, mute: true }, raw: bytes });
        return respond(200, entryOf(meta));
      }
      if (path === '/folder' && method === 'POST') {
        const meta = await dropboxApi(conn, '/files/create_folder_v2', { path: cleanDropPath(body.path), autorename: false });
        return respond(200, entryOf(meta?.metadata || meta));
      }
      if (path === '/move' && method === 'POST') {
        const from = cleanDropPath(body.from);
        const to = cleanDropPath(body.to);
        if (from === to) fail(400, 'DROPBOX_BAD_REQUEST', 'Source and destination are the same');
        const meta = await dropboxApi(conn, '/files/move_v2', { from_path: from, to_path: to, autorename: false });
        return respond(200, entryOf(meta?.metadata || meta));
      }
      if (path === '/share' && method === 'POST') {
        const p = cleanDropPath(body.path);
        const res = await dropboxApi(conn, '/sharing/create_shared_link_with_settings', { path: p, settings: { requested_visibility: { '.tag': 'public' } } });
        return respond(200, { link: res.link || res.url || '', name: res.name || '' });
      }
      fail(404, 'NOT_FOUND', 'No such Dropbox route');
    } catch (e) {
      if (e instanceof Fail) return { status: e.status, json: { error: { code: e.code, message: e.message } }, headers: {} };
      return { status: 500, json: { error: { code: 'DROPBOX_FAILED', message: 'Dropbox service failed' } }, headers: {} };
    }
  }

  return { handle, configured };
}
