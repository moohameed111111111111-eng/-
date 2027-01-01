// Catch-all API handler for all /api/* routes except the AI proxy itself.
// Delegates to the real council core (core/app.js) with an in-memory SQLite database
// (node:sqlite, built into the Node runtime), so every route the page calls exists:
// bootstrap, chats, members, providers, meetings, work calls, images, voice, ...
// State lasts for the life of this warm instance; the browser host keeps durable
// state on the device. /api/ai is handled by api/ai.mjs (delegated to below as well,
// in case routing ever sends it here).
// node:sqlite and core/app.js are loaded lazily in getApp() below: if the
// runtime ever drops that builtin, the whole function must not die at
// load — the Dropbox/Google/health routes do not need the core database.
import { PROVIDERS } from '../core/policy.js';
import { GET as aiGet, POST as aiPost } from './ai.mjs';
import { createDropboxService } from '../core/dropbox-oauth.mjs'; // server-only OAuth; never reaches the browser graph
import { createGoogleService } from '../core/google-oauth.mjs'; // server-only Google OAuth (Drive/YouTube)

export const config = { maxDuration: 60 };

const envKey = (id) => process.env[`AI_KEY_${id.toUpperCase()}`]?.trim();
const providerByHost = Object.fromEntries(Object.entries(PROVIDERS).map(([id, p]) => [p.host, id]));

function makeDb(DatabaseSync) {
  const raw = new DatabaseSync(':memory:');
  let depth = 0;
  const all = (sql, params = []) => (params.length ? raw.prepare(sql).all(...params) : raw.prepare(sql).all()).map((r) => ({ ...r }));
  return {
    run(sql, params = []) {
      if (/^\s*(CREATE|ALTER|DROP)/i.test(sql)) { raw.exec(sql); return; }
      const stmt = raw.prepare(sql);
      if (params.length) stmt.run(...params); else stmt.run();
    },
    all,
    get: (sql, params = []) => all(sql, params)[0] ?? null,
    tx(fn) {
      if (depth) return fn();
      raw.exec('BEGIN IMMEDIATE');
      depth = 1;
      try { const v = fn(); raw.exec('COMMIT'); return v; } catch (e) { raw.exec('ROLLBACK'); throw e; } finally { depth = 0; }
    },
    getVersion: () => all('PRAGMA user_version')[0]?.user_version,
    setVersion: (v) => { raw.exec(`PRAGMA user_version = ${Number(v)}`); },
  };
}

const b64 = (buf) => Buffer.from(buf).toString('base64');
function makeVault(key) {
  return {
    async encrypt(text) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text));
      return `w1.${b64(iv)}.${b64(ct)}`;
    },
    async decrypt(packed) {
      const [v, iv, data] = String(packed).split('.');
      if (v !== 'w1') throw new Error('Unknown key format');
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: Uint8Array.from(atob(iv), (c) => c.charCodeAt(0)) }, key, Uint8Array.from(atob(data), (c) => c.charCodeAt(0)));
      return new TextDecoder().decode(pt);
    },
  };
}

// Server-side http for the core gateway. Requests carrying the pseudo owner key
// ("council-<code>", see core useCode) are swapped for the real env key here;
// Cloudflare URLs gain the account id, exactly as api/ai.mjs does for browser traffic.
async function http({ method, url, headers = {}, body, timeoutMs = 120000, signal }) {
  const u = new URL(url);
  const id = providerByHost[u.hostname];
  const hdrs = { ...headers };
  const pseudo = Object.values(hdrs).some((v) => /(?:^|\s|council-)council-[A-Z0-9]+/i.test(String(v)) || /^Bearer council-/i.test(String(v)));
  if (pseudo && id && envKey(id)) {
    for (const k of Object.keys(hdrs)) {
      if (/^authorization$/i.test(k)) hdrs[k] = `Bearer ${envKey(id)}`;
      if (/^x-goog-api-key$/i.test(k)) hdrs[k] = envKey(id);
    }
  }
  if (u.hostname === 'api.cloudflare.com' && u.pathname.startsWith('/ai/') && process.env.CF_ACCOUNT_ID?.trim()) {
    u.pathname = `/client/v4/accounts/${process.env.CF_ACCOUNT_ID.trim()}${u.pathname}`;
  }
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let late = false;
  combined.addEventListener('abort', () => { if (!signal?.aborted) late = true; }, { once: true });
  try {
    const res = await fetch(u, { method, headers: hdrs, body: body ?? undefined, redirect: 'error', signal: combined });
    const contentType = res.headers.get('content-type') || '';
    const isBinary = contentType.startsWith('image/') || contentType.startsWith('audio/');
    if (isBinary) {
      return { status: res.status, headers: Object.fromEntries(res.headers), binary: new Uint8Array(await res.arrayBuffer()), contentType };
    }
    return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
  } catch (err) {
    throw Object.assign(new Error(late ? 'timeout' : err.message), { code: late ? 'TIMEOUT' : 'NETWORK' });
  }
}

let appPromise = null;
function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      const [{ DatabaseSync }, { createApp }] = await Promise.all([
        import('node:sqlite'),
        import('../core/app.js'),
      ]);
      const vaultKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      return createApp({
        db: makeDb(DatabaseSync),
        http,
        vault: makeVault(vaultKey),
        platform: 'web',
        shared: { list: async () => Object.keys(PROVIDERS).filter((id) => envKey(id)) },
        onError: (e) => console.error(e),
      });
    })().catch((e) => { appPromise = null; throw e; });
  }
  return appPromise;
}

async function handleAi(req, res, url) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers || {})) if (!/^(host|content-length)$/i.test(k)) headers[k] = v;
  const method = (req.method || 'GET').toUpperCase();
  const body = method === 'GET' || method === 'HEAD' ? undefined
    : typeof req.body === 'string' ? req.body
    : req.body ? JSON.stringify(req.body) : undefined;
  const request = new Request(url, { method, headers, body });
  const response = await (method === 'POST' ? aiPost(request) : aiGet(request));
  const buffer = Buffer.from(await response.arrayBuffer());
  const ct = response.headers.get('content-type');
  if (ct) res.setHeader('content-type', ct);
  res.status(response.status).send(buffer);
}

function parseBody(req) {
  let body = req.body ?? {};
  if (Buffer.isBuffer(body)) body = body.toString('utf8');
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  return body && typeof body === 'object' ? body : {};
}

// Dropbox OAuth + file proxy (server-only: app secret and refresh tokens
// never leave this process in plain text). Each user's connection is an
// encrypted HttpOnly cookie minted by the OAuth callback.
let dropboxService = null;
function getDropbox() {
  if (!dropboxService) {
    dropboxService = createDropboxService({
      appKey: process.env.DROPBOX_APP_KEY?.trim() || '',
      appSecret: process.env.DROPBOX_APP_SECRET?.trim() || '',
      tokenKey: process.env.DROPBOX_TOKEN_KEY?.trim() || '',
      // Fixed registered callback (public URL, not a secret): linking must
      // return to the production domain even when started from a preview
      // host, whose origin Dropbox would reject as unregistered.
      redirectUri: process.env.DROPBOX_REDIRECT_URI?.trim() || '',
    });
  }
  return dropboxService;
}

// Google OAuth (Drive/YouTube), same shape as Dropbox above: server-only,
// each user's connection is an encrypted HttpOnly cookie per app.
let googleService = null;
function getGoogle() {
  if (!googleService) {
    googleService = createGoogleService({
      clientId: process.env.GOOGLE_CLIENT_ID?.trim() || '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || '',
      tokenKey: process.env.GOOGLE_TOKEN_KEY?.trim() || '',
      redirectUri: process.env.GOOGLE_REDIRECT_URI?.trim() || '',
    });
  }
  return googleService;
}

export default async function handler(req, res) {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    // Some hosts surface catch-all segments without the /api prefix (or in a
    // query param at the bare /api root). Normalize to the /api-prefixed
    // shape every route below (core and Dropbox) expects, so the same
    // handler works whichever way the platform routes the request.
    let pathname = url.pathname;
    const segKey = url.searchParams.has('__seg') ? '__seg' : url.searchParams.has('path') ? 'path' : url.searchParams.has('__path') ? '__path' : null;
    const seg = segKey ? url.searchParams.get(segKey) : null;
    const segUsed = Boolean(seg && (pathname === '/' || pathname === '/api' || pathname === '/api/' || pathname === '/api/dbx' || pathname === '/api/gog'));
    if (segUsed) pathname = seg.startsWith('/') ? (seg.startsWith('/api/') ? seg : `/api${seg}`) : `/api/${seg}`;
    else if (!pathname.startsWith('/api/')) pathname = `/api${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
    const query = Object.fromEntries(url.searchParams);
    if (segUsed) delete query[segKey];
    // Public presence-only health probe (no header needed, no secrets, no
    // account data): lets the owner verify at a glance whether the OAuth
    // env vars actually reached this deployment's runtime.
    if (pathname === '/api/health' && (req.method || 'GET').toUpperCase() === 'GET') {
      res.setHeader('cache-control', 'no-store');
      return res.status(200).json({
        ok: true,
        dropbox: Boolean(process.env.DROPBOX_APP_KEY?.trim() && process.env.DROPBOX_APP_SECRET?.trim()),
        google: Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()),
      });
    }
    if (pathname === '/api/ai') return await handleAi(req, res, url);
    if (pathname.startsWith('/api/google/')) {
      const proto = String(req.headers?.['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const host = req.headers?.host || url.host;
      const r = await getGoogle().handle({
        method: (req.method || 'GET').toUpperCase(),
        path: pathname,
        query,
        headers: req.headers || {},
        body: parseBody(req),
        origin: `${proto}://${host}`,
      });
      for (const [k, v] of Object.entries(r.headers || {})) res.setHeader(k, v);
      if (!r.json && r.status >= 400) return res.status(r.status).json({ error: { code: 'NOT_FOUND', message: 'No such Google route' } });
      if (!r.json) return res.status(r.status).send('');
      return res.status(r.status).json(r.json);
    }
    if (pathname.startsWith('/api/dropbox/')) {
      const proto = String(req.headers?.['x-forwarded-proto'] || 'https').split(',')[0].trim();
      const host = req.headers?.host || url.host;
      const r = await getDropbox().handle({
        method: (req.method || 'GET').toUpperCase(),
        path: pathname,
        query,
        headers: req.headers || {},
        body: parseBody(req),
        origin: `${proto}://${host}`,
      });
      for (const [k, v] of Object.entries(r.headers || {})) res.setHeader(k, v);
      if (!r.json && r.status >= 400) return res.status(r.status).json({ error: { code: 'NOT_FOUND', message: 'No such Dropbox route' } });
      if (!r.json) return res.status(r.status).send('');
      return res.status(r.status).json(r.json);
    }
    const app = await getApp();
    const r = await app.handle({
      method: (req.method || 'GET').toUpperCase(),
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: parseBody(req),
    });
    if (r.raw) {
      for (const [k, v] of Object.entries(r.raw.headers || {})) res.setHeader(k, v);
      if (r.raw.contentType) res.setHeader('content-type', r.raw.contentType);
      return res.status(r.status).send(Buffer.from(r.raw.body));
    }
    return res.status(r.status).json(r.json);
  } catch (e) {
    console.error(e);
    if (!res.writableEnded) res.status(500).json({ error: { code: 'INTERNAL', message: e.message } });
  }
}
