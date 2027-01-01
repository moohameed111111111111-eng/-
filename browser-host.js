// Runs the council core inside the browser, for the free link. Tasks, replies and keys are kept on this device only.
// With the owner's code, requests go through site/api/ai.mjs, which adds the owner's keys and stores nothing.
// SQLite runs as WebAssembly and is saved to IndexedDB; API keys are encrypted with a key the page cannot export.
import { createApp } from '/core/app.js';
import { PROVIDERS } from '/core/policy.js';
import { list, viaOwner } from '/owner-keys.js';

const fail = (code) => Object.assign(new Error(code), { code });
const HOSTS = new Set(Object.values(PROVIDERS).map((p) => p.host));

// ---- IndexedDB: one small key-value store ----------------------------------------------------------
const ask = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function openStore() {
  try {
    const r = indexedDB.open('ai-council', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    const idb = await ask(r);
    return {
      get: (k) => ask(idb.transaction('kv').objectStore('kv').get(k)),
      put: (k, v) => new Promise((ok, no) => { const t = idb.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error); }),
    };
  } catch { throw fail('STORAGE_BLOCKED'); }
}

// Two tabs would overwrite each other's database, so one tab holds it at a time.
function holdTab() {
  if (!navigator.locks) return Promise.resolve();
  return new Promise((ok, no) => {
    const c = new AbortController();
    const id = setTimeout(() => c.abort(), 2500);
    navigator.locks.request('ai-council', { signal: c.signal }, () => { clearTimeout(id); ok(); return new Promise(() => {}); }).catch(() => no(fail('OTHER_TAB')));
  });
}

async function openVault(store) {
  let key = await store.get('key');
  if (!key) {
    key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    await store.put('key', key);
  }
  const b64 = (a) => btoa(String.fromCharCode(...new Uint8Array(a)));
  const raw = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  return {
    async encrypt(text) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      return `w1.${b64(iv)}.${b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(text)))}`;
    },
    async decrypt(packed) {
      const [v, iv, body] = String(packed).split('.');
      if (v !== 'w1') throw new Error('Unknown key format');
      return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw(iv) }, key, raw(body)));
    },
  };
}

function openDatabase(SQL, bytes, store) {
  const raw = new SQL.Database(bytes);
  raw.run('PRAGMA foreign_keys = ON');
  let cache = new Map();
  let depth = 0;
  let dirty = false;
  let timer = 0;
  let saving = Promise.resolve();

  const save = () => {
    clearTimeout(timer); timer = 0;
    if (!dirty || depth) return saving;
    dirty = false;
    const copy = raw.export(); // closes every statement and resets the connection's settings
    cache = new Map();
    raw.run('PRAGMA foreign_keys = ON');
    saving = saving.catch(() => {}).then(() => store.put('db', copy)).catch((e) => { dirty = true; console.error(e); dispatchEvent(new CustomEvent('council-unsaved')); });
    return saving;
  };
  const touched = () => { dirty = true; timer ||= setTimeout(save, 300); };
  const stmt = (sql) => { let s = cache.get(sql); if (!s) { s = raw.prepare(sql); cache.set(sql, s); } return s; };
  const all = (sql, params = []) => {
    const s = stmt(sql); const rows = [];
    try { s.bind(params); while (s.step()) rows.push(s.getAsObject()); } finally { s.reset(); }
    return rows;
  };
  addEventListener('pagehide', save);
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  return {
    run(sql, params = []) {
      if (/^\s*(CREATE|ALTER|DROP)/i.test(sql)) raw.run(sql); else { const s = stmt(sql); try { s.run(params); } finally { s.reset(); } }
      touched();
    },
    all,
    get: (sql, params = []) => all(sql, params)[0] ?? null,
    tx(fn) {
      if (depth) return fn();
      raw.run('BEGIN IMMEDIATE');
      depth = 1;
      try { const v = fn(); raw.run('COMMIT'); return v; } catch (e) { raw.run('ROLLBACK'); throw e; } finally { depth = 0; touched(); }
    },
    getVersion: () => all('PRAGMA user_version')[0].user_version,
    setVersion: (v) => { raw.run(`PRAGMA user_version = ${Number(v)}`); touched(); },
  };
}

async function http({ method, url, headers, body, timeoutMs, signal }) {
  // The owner's linked Dropbox lives on this origin's server (encrypted
  // cookie); Work's planned Dropbox actions reach it same-origin here.
  if (String(url).startsWith('/api/dropbox/')) {
    const c = new AbortController();
    let late = false;
    const id = setTimeout(() => { late = true; c.abort(); }, timeoutMs);
    const stop = () => c.abort();
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    try {
      const res = await fetch(url, {
        method, body: body ?? undefined, credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: c.signal,
        headers: { 'x-council': '1', 'content-type': 'application/json', ...(headers || {}) },
      });
      return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
    } catch (err) {
      throw Object.assign(new Error(late ? 'timeout' : err.message), { code: late ? 'TIMEOUT' : 'NETWORK' });
    } finally { clearTimeout(id); signal?.removeEventListener('abort', stop); }
  }
  const u = new URL(url);
  if (u.protocol !== 'https:' || u.port || !HOSTS.has(u.hostname)) throw fail('NETWORK');
  // xKiro refuses web pages. vercel.json passes these three paths on to it unchanged; the gateway asks for consent first.
  const owned = viaOwner(url, headers);
  const to = owned ? owned.url : u.hostname === PROVIDERS.xkiro.host ? `/relay/xkiro${u.pathname}` : url;
  const c = new AbortController();
  let late = false;
  const id = setTimeout(() => { late = true; c.abort(); }, timeoutMs);
  const stop = () => c.abort();
  if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
  try {
    const res = await fetch(to, { method, headers: owned ? owned.headers : headers, body: body ?? undefined, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: c.signal });
    const contentType = res.headers.get('content-type') || '';
    const isBinary = contentType.startsWith('image/') || contentType.startsWith('audio/');
    if (isBinary) {
      const buffer = await res.arrayBuffer();
      return { status: res.status, headers: Object.fromEntries(res.headers), binary: new Uint8Array(buffer), contentType };
    }
    return { status: res.status, headers: Object.fromEntries(res.headers), text: await res.text() };
  } catch (err) {
    throw Object.assign(new Error(late ? 'timeout' : err.message), { code: late ? 'TIMEOUT' : 'NETWORK' });
  } finally { clearTimeout(id); signal?.removeEventListener('abort', stop); }
}

function loadSqlite() {
  return new Promise((ok, no) => {
    const s = Object.assign(document.createElement('script'), { src: '/vendor/sql-wasm-browser.js', onload: ok, onerror: () => no(fail('NETWORK')) });
    document.head.append(s);
  }).then(() => window.initSqlJs({ locateFile: () => '/vendor/sql-wasm-browser.wasm' }));
}

export async function createBrowserApp() {
  await holdTab();
  const store = await openStore();
  const [SQL, bytes, vault] = await Promise.all([loadSqlite(), store.get('db'), openVault(store)]);
  navigator.storage?.persist?.().catch(() => {});
  const app = createApp({ db: openDatabase(SQL, bytes, store), http, vault, platform: 'web', shared: { list } });

  // Keep the phone's screen on while a session runs: a sleeping page stalls it.
  let lock = null;
  setInterval(async () => {
    const busy = app.engine.running.size + app.chair.running.size > 0 && !document.hidden;
    if (busy && !lock) { lock = await navigator.wakeLock?.request('screen').catch(() => null); lock?.addEventListener('release', () => { lock = null; }); } else if (!busy && lock) lock.release().catch(() => {});
  }, 1000);
  return app;
}
