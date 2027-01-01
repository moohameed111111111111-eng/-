// Google OAuth 2.0 for Drive and YouTube — SERVER ONLY.
//
// Imported exclusively by api/[[...path]].mjs on the server. It must
// NEVER be imported from the browser module graph (js/*, browser-host.js,
// core/app.js): it handles the client secret and Google refresh tokens.
//
// Each user links their own Google account. After the callback the
// connection (access token, refresh token, account identity) is
// encrypted with AES-GCM under a server-held key and handed to that
// user's browser as an opaque HttpOnly cookie — one cookie per app
// (gog_drive_conn / gog_youtube_conn), so linking YouTube never disturbs
// a Drive link and vice versa. The browser only ever carries ciphertext;
// every Google call and token refresh happens here, per request. The
// developer's own Google account is never used for anyone.
//
// Env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET (required for OAuth),
//      GOOGLE_TOKEN_KEY (recommended; falls back to a key derived from
//      the client secret),
//      GOOGLE_REDIRECT_URI (optional explicit override — otherwise
//      derived from the request origin as
//      <origin>/api/google/oauth/callback, the exact value to register
//      in the Google Cloud OAuth client).
//
// Scopes are least-privilege per app: Drive gets readonly metadata plus
// drive.file (files the app itself creates), YouTube gets readonly
// channel access. Both include openid/email/profile for the account name.

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const REVOKE = 'https://oauth2.googleapis.com/revoke';
const DRIVE_API = 'https://www.googleapis.com';
const APPS = Object.freeze({
  drive: Object.freeze({
    cookie: 'gog_drive_conn',
    scopes: Object.freeze([
      'openid', 'email', 'profile',
      'https://www.googleapis.com/auth/drive.metadata.readonly',
      'https://www.googleapis.com/auth/drive.file',
    ]),
  }),
  youtube: Object.freeze({
    cookie: 'gog_youtube_conn',
    scopes: Object.freeze([
      'openid', 'email', 'profile',
      'https://www.googleapis.com/auth/youtube.readonly',
    ]),
  }),
});
export const GOOGLE_APPS = Object.freeze(Object.keys(APPS));
const COOKIE_MAX_AGE = 365 * 24 * 3600;
const MAX_FILES = 100;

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

function mapGoogleError(status, json) {
  const err = String(json?.error?.message || json?.error || '');
  if (status === 401) return new Fail(401, 'GOOGLE_NOT_CONNECTED', 'The Google connection expired or was revoked — link it again');
  if (status === 429) return new Fail(429, 'GOOGLE_RATE_LIMITED', 'Google rate limit — try again shortly');
  if (status === 403) return new Fail(403, 'GOOGLE_PERMISSION', 'Google refused this operation for your account');
  return new Fail(502, 'GOOGLE_FAILED', err ? `Google error: ${err.slice(0, 160)}` : `Google HTTP ${status}`);
}

export function createGoogleService({ clientId = '', clientSecret = '', tokenKey = '', redirectUri = '', fetchImpl = fetch, now = Date.now } = {}) {
  const configured = Boolean(clientId && clientSecret);
  const stateKeyP = configured ? deriveKey(`google-oauth-state:${clientSecret}`, 'HMAC') : null;
  const tokenKeyP = configured ? deriveKey(tokenKey || `google-token:${clientSecret}`, 'AES-GCM') : null;

  const redirectFor = (origin) => redirectUri || (origin ? `${String(origin).replace(/\/$/, '')}/api/google/oauth/callback` : '');
  const cookieOf = (headers, name) => {
    const raw = String(headers.cookie || '');
    for (const part of raw.split(';')) {
      const [k, ...rest] = part.trim().split('=');
      if (k === name) return rest.join('=');
    }
    return '';
  };
  const setCookie = (app, value, secure, maxAge = COOKIE_MAX_AGE) =>
    `${APPS[app].cookie}=${value}; HttpOnly; Path=/api/google; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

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
      return payload && payload.exp > now() && GOOGLE_APPS.includes(payload.app) ? payload : null;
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

  async function tokenRequest(form) {
    let res;
    try {
      res = await fetchImpl(TOKEN, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...form }).toString(),
      });
    } catch { fail(502, 'GOOGLE_FAILED', 'Could not reach Google'); }
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = JSON.parse(text); } catch { /* handled below */ }
    if (res.status < 200 || res.status >= 300 || !json?.access_token) {
      if (json?.error === 'invalid_grant') fail(401, 'GOOGLE_NOT_CONNECTED', 'The Google connection was revoked or expired — link it again');
      fail(502, 'GOOGLE_AUTH_FAILED', `Google token endpoint HTTP ${res.status}`);
    }
    return json;
  }

  async function refresh(conn) {
    const json = await tokenRequest({ grant_type: 'refresh_token', refresh_token: conn.refreshToken });
    conn.accessToken = json.access_token;
    if (json.refresh_token) conn.refreshToken = json.refresh_token; // in case Google rotates it
    conn.expiresAt = now() + (Number(json.expires_in) || 3600) * 1000;
    conn._rotated = true;
  }
  const fresh = async (conn) => { if (!conn.accessToken || !conn.expiresAt || conn.expiresAt - now() < 60000) await refresh(conn); };

  async function googleApi(conn, url, { retry = true } = {}) {
    await fresh(conn);
    const send = () => fetchImpl(url, { headers: { authorization: `Bearer ${conn.accessToken}` } })
      .catch(() => fail(502, 'GOOGLE_FAILED', 'Could not reach Google'));
    let res = await send();
    if (res.status === 401 && retry) {
      try { await refresh(conn); res = await send(); }
      catch (e) { if (e instanceof Fail && e.code === 'GOOGLE_NOT_CONNECTED') throw e; }
    }
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = JSON.parse(text); } catch { fail(502, 'GOOGLE_FAILED', 'Google sent an unreadable reply'); }
    if (res.status < 200 || res.status >= 300) throw mapGoogleError(res.status, json);
    return json;
  }

  // Best-effort account identity: a failed profile call never unlinks a
  // token Google just issued — the card simply shows no name yet.
  async function fetchAccount(conn, app) {
    try {
      if (app === 'drive') {
        const about = await googleApi(conn, `${DRIVE_API}/drive/v3/about?fields=user(displayName,emailAddress)`, { retry: false });
        return { name: about.user?.displayName || '', email: about.user?.emailAddress || '' };
      }
      const ch = await googleApi(conn, `${DRIVE_API}/youtube/v3/channels?part=snippet&mine=true`, { retry: false });
      const item = ch.items?.[0];
      let email = '';
      try {
        const info = await googleApi(conn, 'https://openidconnect.googleapis.com/v1/userinfo', { retry: false });
        email = info.email || '';
      } catch { /* channel title is enough */ }
      return { name: item?.snippet?.title || '', email };
    } catch { return { name: '', email: '' }; }
  }

  async function handle(req) {
    const method = req.method || 'GET';
    const path = String(req.path || '').replace(/^\/api\/google/, '') || '/';
    const query = req.query || {};
    const headers = {};
    for (const [k, v] of Object.entries(req.headers || {})) headers[k.toLowerCase()] = v;
    const origin = String(req.origin || '').replace(/\/$/, '');
    const secure = origin.startsWith('https://');
    let rotated = []; // apps whose cookie must be re-set (token refreshed)
    const respond = async (parts) => {
      // parts: [connOrNull, app] pairs handled by caller via rotated list
      const hdrs = {};
      for (const [app, conn] of rotated) { hdrs['set-cookie'] = setCookie(app, await encryptConn(conn), secure); conn._rotated = false; }
      rotated = [];
      return parts(hdrs);
    };
    try {
      if (path === '/oauth/start' && method === 'GET') {
        if (!configured) fail(503, 'GOOGLE_NOT_CONFIGURED', 'Google is not configured on the server');
        const app = GOOGLE_APPS.includes(query.app) ? query.app : 'drive';
        const next = typeof query.next === 'string' && query.next.startsWith('#/') ? query.next.slice(0, 80) : '#/integrations';
        const state = await signState({ n: b64url(crypto.getRandomValues(new Uint8Array(16))), exp: now() + 10 * 60000, app, next });
        const url = new URL(AUTH);
        url.searchParams.set('client_id', clientId);
        url.searchParams.set('response_type', 'code');
        url.searchParams.set('redirect_uri', redirectFor(origin));
        url.searchParams.set('state', state);
        url.searchParams.set('scope', APPS[app].scopes.join(' '));
        url.searchParams.set('access_type', 'offline'); // ask for a refresh token
        url.searchParams.set('prompt', 'consent'); // consent again => a refresh token is issued
        url.searchParams.set('include_granted_scopes', 'true');
        return { status: 302, json: null, headers: { location: url.toString() } };
      }
      if (path === '/oauth/callback' && method === 'GET') {
        if (!configured) fail(503, 'GOOGLE_NOT_CONFIGURED', 'Google is not configured on the server');
        const preApp = GOOGLE_APPS.includes(query.app) ? query.app : 'drive';
        const back = (app, mark) => ({ status: 302, json: null, headers: { location: `${origin}/?gog=${app}:${mark}#/integrations` } });
        if (query.error || !query.code) return back(preApp, 'error');
        const payload = await verifyState(query.state);
        if (!payload) fail(400, 'GOOGLE_STATE_INVALID', 'Invalid or expired OAuth state');
        const app = payload.app;
        const json = await tokenRequest({
          grant_type: 'authorization_code', code: String(query.code), redirect_uri: redirectFor(origin),
        });
        const conn = {
          accessToken: json.access_token,
          refreshToken: json.refresh_token || '',
          expiresAt: now() + (Number(json.expires_in) || 3600) * 1000,
          name: '', email: '',
        };
        if (!conn.refreshToken) fail(502, 'GOOGLE_AUTH_FAILED', 'Google did not issue a refresh token');
        const account = await fetchAccount(conn, app);
        conn.name = account.name;
        conn.email = account.email;
        conn._rotated = false; // never persist the transient flag inside the cookie
        const ct = await encryptConn(conn);
        return { status: 302, json: null, headers: { location: `${origin}/?gog=${app}:connected${payload.next || '#/integrations'}`, 'set-cookie': setCookie(app, ct, secure) } };
      }

      // Everything below is called by the app itself (a custom header a
      // cross-site page cannot set without a preflight) — never by navigation.
      if (headers['x-council'] !== '1') fail(403, 'BAD_ORIGIN', 'Refused: not called from the app');
      // Presence booleans only (never values): lets the owner see exactly
      // which env var is missing without exposing any secret.
      const presence = { clientIdSet: Boolean(clientId), clientSecretSet: Boolean(clientSecret), tokenKeySet: Boolean(tokenKey) };
      if (path === '/status' && method === 'GET') {
        if (!configured) {
          return { status: 200, json: { configured: false, ...presence, drive: { connected: false, account: null }, youtube: { connected: false, account: null } }, headers: { 'cache-control': 'no-store' } };
        }
        const view = async (app) => {
          const conn = await decryptConn(cookieOf(headers, APPS[app].cookie));
          return { connected: Boolean(conn), account: conn ? { name: conn.name || '', email: conn.email || '' } : null };
        };
        return { status: 200, json: { configured: true, ...presence, drive: await view('drive'), youtube: await view('youtube') }, headers: { 'cache-control': 'no-store' } };
      }
      if (!configured) fail(503, 'GOOGLE_NOT_CONFIGURED', 'Google is not configured on the server');

      const appMatch = /^\/(drive|youtube)\/(disconnect|files|channel|upload)$/.exec(path);
      if (appMatch) {
        const [, app, action] = appMatch;
        if (action === 'disconnect' && method !== 'POST') fail(404, 'NOT_FOUND', 'No such Google route');
        if (action === 'files' && (app !== 'drive' || method !== 'GET')) fail(404, 'NOT_FOUND', 'No such Google route');
        if (action === 'upload' && (app !== 'drive' || method !== 'POST')) fail(404, 'NOT_FOUND', 'No such Google route');
        if (action === 'channel' && (app !== 'youtube' || method !== 'GET')) fail(404, 'NOT_FOUND', 'No such Google route');
        const conn = await decryptConn(cookieOf(headers, APPS[app].cookie));
        if (!conn) fail(401, 'GOOGLE_NOT_CONNECTED', 'Google is not linked in this browser');
        if (action === 'disconnect') {
          try {
            await fetchImpl(REVOKE, {
              method: 'POST',
              headers: { 'content-type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ token: conn.refreshToken || conn.accessToken }).toString(),
            });
          } catch { /* best effort: clearing the cookie disconnects here regardless */ }
          return { status: 200, json: { ok: true, connected: false }, headers: { 'set-cookie': setCookie(app, '', secure, 0) } };
        }
        if (action === 'files') {
          const q = String(query.q || '').trim().slice(0, 200);
          const params = new URLSearchParams({
            pageSize: String(MAX_FILES), orderBy: 'modifiedTime desc', fields: 'files(id,name,mimeType,modifiedTime,size,webViewLink)',
          });
          if (q) params.set('q', `name contains '${q.replace(/'/g, "\\'")}'`);
          const list = await googleApi(conn, `${DRIVE_API}/drive/v3/files?${params}`);
          const entries = (list.files || []).map((f) => ({
            id: f.id || '', name: f.name || '', mimeType: f.mimeType || '',
            modified: f.modifiedTime || null, size: f.size != null ? Number(f.size) : null, link: f.webViewLink || '',
          }));
          if (conn._rotated) rotated.push([app, conn]);
          return respond((hdrs) => ({ status: 200, json: { entries }, headers: hdrs }));
        }
        if (action === 'upload') {
          const body = (req && typeof req.body === 'object' && req.body) || {};
          const name = String(body.name || 'file').slice(0, 200);
          const mime = String(body.mime || 'application/octet-stream').slice(0, 100);
          const dataB64 = String(body.data || '');
          if (!dataB64 || dataB64.length > 14_000_000) fail(413, 'TOO_LARGE', 'The file is empty or larger than the upload limit');
          await fresh(conn);
          const boundary = `majlis${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
          const payload = Buffer.concat([
            Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, mimeType: mime })}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
            Buffer.from(dataB64, 'base64'),
            Buffer.from(`\r\n--${boundary}--`),
          ]);
          const send = () => fetchImpl(`${DRIVE_API}/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`, {
            method: 'POST',
            headers: { authorization: `Bearer ${conn.accessToken}`, 'content-type': `multipart/related; boundary=${boundary}` },
            body: payload,
          }).catch(() => fail(502, 'GOOGLE_FAILED', 'Could not reach Google'));
          let res = await send();
          if (res.status === 401) { try { await refresh(conn); res = await send(); } catch { /* fall through to error mapping */ } }
          const text = await res.text().catch(() => '');
          let json = null;
          try { json = JSON.parse(text); } catch { fail(502, 'GOOGLE_FAILED', 'Google sent an unreadable reply'); }
          if (res.status < 200 || res.status >= 300) throw mapGoogleError(res.status, json);
          if (conn._rotated) rotated.push([app, conn]);
          return respond((hdrs) => ({ status: 200, json: { ok: true, id: json.id || '', name: json.name || name, link: json.webViewLink || '' }, headers: hdrs }));
        }
        // youtube channel
        const ch = await googleApi(conn, `${DRIVE_API}/youtube/v3/channels?part=snippet,statistics&mine=true`);
        const item = ch.items?.[0] || null;
        const channel = item ? {
          id: item.id || '', title: item.snippet?.title || '', publishedAt: item.snippet?.publishedAt || null,
          subscribers: item.statistics?.subscriberCount != null ? Number(item.statistics.subscriberCount) : null,
          videos: item.statistics?.videoCount != null ? Number(item.statistics.videoCount) : null,
        } : null;
        if (conn._rotated) rotated.push([app, conn]);
        return respond((hdrs) => ({ status: 200, json: { channel }, headers: hdrs }));
      }
      fail(404, 'NOT_FOUND', 'No such Google route');
    } catch (e) {
      if (e instanceof Fail) return { status: e.status, json: { error: { code: e.code, message: e.message } }, headers: {} };
      return { status: 500, json: { error: { code: 'GOOGLE_FAILED', message: 'Google service failed' } }, headers: {} };
    }
  }

  return { handle, configured };
}
