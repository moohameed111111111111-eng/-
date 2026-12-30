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

export async function api(method, path, body) {
  const [p, qs = ''] = path.split('?');
  if (direct) {
    const r = await direct.handle({ method, path: `/api${p}`, query: Object.fromEntries(new URLSearchParams(qs)), body: body ?? {} });
    if (r.status >= 400) throw new ApiError(r.status, r.json.error);
    return r.json;
  }
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'x-council': '1', 'content-type': 'application/json', ...(token ? { 'x-council-token': token } : {}) },
    });
  } catch { throw new ApiError(0, { code: 'SERVER_OFFLINE' }); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json.error);
  return json;
}
export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const del = (p) => api('DELETE', p);
