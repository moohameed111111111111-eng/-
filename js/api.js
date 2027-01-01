// One client for every host: HTTP to the local server on a computer, or the same core running inside the APK or the browser.
export class ApiError extends Error {
  constructor(status, error = {}) { super(error.code || 'NETWORK'); this.status = status; this.code = error.code || 'INTERNAL'; this.detail = error; }
}

let direct = null;
let token = null;
try { token = localStorage.getItem('council.token'); } catch { /* storage blocked */ }

export async function initTransport() {
  if (document.querySelector('meta[name=council-host]')?.content === 'browser') {
    try {
      direct = await (await import('/browser-host.js')).createBrowserApp();
      return;
    } catch (e) {
      // Browser host unavailable (e.g. WebAssembly/IndexedDB blocked): fall back to the server API
      // instead of failing the whole page. The server runs the same core (api/[[...path]].mjs).
      console.error('Browser host failed, falling back to server API:', e);
      direct = null;
    }
  }
  if (!window.CouncilBridge) return;
  const host = await import('/android-host.js');
  direct = host.createAndroidApp(window.CouncilBridge);
}

export function setToken(v) { token = v; try { localStorage.setItem('council.token', v); } catch { /* memory only */ } }

function timeoutError() { const e = new ApiError(0, { code: 'NETWORK' }); e.name = 'TimeoutError'; return e; }
function raceTimeout(promise, ms) {
  if (!ms) return promise;
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(timeoutError()), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function api(method, path, body, opts = {}) {
  const timeoutMs = opts?.timeoutMs || 0;
  const [p, qs = ''] = path.split('?');
  // opts.server forces the deployed server even when the in-page core is
  // active. Edge TTS needs Node's https transport, which only the server
  // has — the browser core would decline it and the caller falls back.
  if (direct && !opts?.server) {
    const r = await raceTimeout(direct.handle({ method, path: `/api${p}`, query: Object.fromEntries(new URLSearchParams(qs)), body: body ?? {} }), timeoutMs);
    if (r.status >= 400) throw new ApiError(r.status, r.json.error);
    return r.json;
  }
  let res;
  const ctrl = timeoutMs ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    res = await fetch(`/api${path}`, {
      method, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl?.signal,
      headers: { 'x-council': '1', 'content-type': 'application/json', ...(token ? { 'x-council-token': token } : {}) },
    });
  } catch {
    if (ctrl?.signal.aborted) throw timeoutError();
    throw new ApiError(0, { code: 'SERVER_OFFLINE' });
  } finally { if (timer) clearTimeout(timer); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json.error);
  return json;
}
export const get = (p, opts) => api('GET', p, undefined, opts);
export const post = (p, b = {}, opts) => api('POST', p, b, opts);
export const put = (p, b = {}) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);
