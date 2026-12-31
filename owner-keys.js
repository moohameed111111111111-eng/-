// The page's side of site/api/ai.mjs. Routes provider requests through the server's proxy which holds the keys.
// No code required — the server uses env vars directly.
import { PROVIDERS } from '/core/policy.js';

const ENDPOINT = '/api/ai';
// Default code used when no specific code is in headers — the server ignores it since verification was removed.
const DEFAULT_CODE = 'OPEN_ACCESS';

// Always route provider requests through the server proxy (no code needed).
export function viaOwner(url, headers) {
  const u = new URL(url);
  const id = Object.keys(PROVIDERS).find((k) => PROVIDERS[k].host === u.hostname);
  if (!id) return null;
  // Storage connections (Dropbox) always use the user's own token directly:
  // proxying them through the site would send their files through a server
  // that has no part in the connection.
  if (PROVIDERS[id].kind === 'storage') return null;
  // Check if there's a specific code in headers, otherwise use default
  const code = Object.values(headers || {}).map((v) => /(?:^|\s)council-([A-Z0-9]+)$/.exec(v)?.[1]).find(Boolean) || DEFAULT_CODE;
  const originalType = headers?.['content-type'] || headers?.['Content-Type'];
  return { url: ENDPOINT, headers: { accept: 'application/json', 'content-type': originalType || 'application/json', authorization: `Bearer ${code}`, 'x-council-to': id + u.pathname } };
}

export async function list(code) {
  const r = await fetch(ENDPOINT, { headers: { authorization: `Bearer ${code || DEFAULT_CODE}` }, cache: 'no-store', credentials: 'omit' });
  if (r.status === 401) throw Object.assign(new Error('CODE_WRONG'), { code: 'CODE_WRONG' });
  if (!r.ok) throw Object.assign(new Error('NETWORK'), { code: 'NETWORK' });
  return (await r.json()).providers;
}
