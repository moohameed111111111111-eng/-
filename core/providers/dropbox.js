import { commonError } from './base.js';

const API = 'https://api.dropboxapi.com';
const jsonPost = (path, body) => ({
  method: 'POST',
  url: `${API}${path}`,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

// File storage, not a council member: the user's own Dropbox, connected with
// a token from their app console (App folder access recommended). The gateway
// sends every request with that token; nothing here generates text.
export default {
  id: 'dropbox',
  authHeaders: (key) => ({ authorization: `Bearer ${key}` }),
  // Dropbox access tokens are either the legacy 64-char form or the newer
  // scoped tokens starting with "sl.". Deliberately strict: a loose check
  // would misclaim other providers' keys in the KEY_WRONG_PROVIDER guard.
  looksLikeKey: (k) => /^sl\.[A-Za-z0-9_-]{20,}$/.test(k) || /^[A-Za-z0-9_-]{64}$/.test(k),

  // Costs nothing and proves the token: who the account belongs to.
  keyInfo: () => jsonPost('/2/users/get_current_account', {}),
  parseKeyInfo(json) {
    return {
      plan: 'Dropbox',
      free: true, // a token grants the account's own storage; there is no per-request price to guard
      name: json?.name?.display_name || '',
      email: json?.email || '',
      accountType: json?.account_type?.['.tag'] || '',
    };
  },

  // No catalogue of models exists for storage; these keep refreshModels harmless.
  listModels: () => jsonPost('/2/files/list_folder', { path: '', limit: 1 }),
  parseModels: () => [],

  buildListFolder: ({ path = '' }) => jsonPost('/2/files/list_folder', { path: path || '', recursive: false, limit: 100, include_deleted: false }),
  buildListFolderContinue: ({ cursor }) => jsonPost('/2/files/list_folder/continue', { cursor }),
  parseListFolder(json) {
    return {
      entries: (Array.isArray(json?.entries) ? json.entries : []).map((e) => ({
        name: String(e.name || ''),
        path: String(e.path_display || e.path_lower || ''),
        tag: e['.tag'] || '',
        size: Number.isFinite(e.size) ? e.size : null,
        modified: e.server_modified || e.client_modified || null,
      })),
      cursor: json?.cursor || null,
      hasMore: Boolean(json?.has_more),
    };
  },

  buildLink: ({ path }) => jsonPost('/2/files/get_temporary_link', { path }),
  parseLink(json) {
    return {
      link: json?.link || '',
      name: json?.metadata?.name || '',
      size: Number.isFinite(json?.metadata?.size) ? json.metadata.size : null,
    };
  },

  buildUpload: ({ path, bytes }) => ({
    method: 'POST',
    url: `${API}/2/files/upload`,
    headers: {
      'content-type': 'application/octet-stream',
      // Dropbox carries the destination in a header, not the body.
      'dropbox-api-arg': JSON.stringify({ path, mode: 'autorename', autorename: true, mute: false }),
    },
    body: bytes,
  }),
  parseUpload(json) {
    return { name: json?.name || '', path: json?.path_display || '', size: Number.isFinite(json?.size) ? json.size : null };
  },

  // No chat generation for storage providers.
  buildChat: () => { throw new Error('dropbox is storage, not a chat model'); },
  parseChat: () => ({ text: '' }),
  readLimits: () => null,
  parseError(status, headers, text) {
    const e = commonError(status, headers, text);
    // Dropbox errors carry error_summary ("path/not_found/...") instead of message.
    const summary = e.json?.error_summary;
    if (typeof summary === 'string') e.message = summary.slice(0, 300);
    if (status === 409 && /not_found/.test(summary || '')) e.code = 'NOT_FOUND';
    return e;
  },
};
