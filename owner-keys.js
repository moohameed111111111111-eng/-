// The page's side of site/api/ai.mjs. A provider connected with the owner's code holds "council-<code>" in place of a key.
import { PROVIDERS } from '/core/policy.js';

const ENDPOINT = '/api/ai';

// Null for a request that carries a key of the device itself, or none.
export function viaOwner(url, headers) {
  const code = Object.values(headers || {}).map((v) => /(?:^|\s)council-([A-Z0-9]+)$/.exec(v)?.[1]).find(Boolean);
  if (!code) return null;
  const u = new URL(url); const id = Object.keys(PROVIDERS).find((k) => PROVIDERS[k].host === u.hostname);
  return { url: ENDPOINT, headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${code}`, 'x-council-to': id + u.pathname } };
}

export async function list(code) {
  const r = await fetch(ENDPOINT, { headers: { authorization: `Bearer ${code}` }, cache: 'no-store', credentials: 'omit' });
  if (r.status === 401) throw Object.assign(new Error('CODE_WRONG'), { code: 'CODE_WRONG' });
  if (!r.ok) throw Object.assign(new Error('NETWORK'), { code: 'NETWORK' });
  return (await r.json()).providers;
}
