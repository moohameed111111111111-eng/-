// Google (Drive/YouTube) in the page: every call goes to the server
// Google service (opts.server) — the browser never talks to Google
// directly and never sees a token. Used by the Integrations page.
import { get, post } from './api.js';

export const gStatus = () => get('/google/status', { server: true });
export const gDisconnect = (app) => post(`/google/${app}/disconnect`, {}, { server: true });
export const gDriveFiles = async (q = '') =>
  (await get(`/google/drive/files${q ? `?q=${encodeURIComponent(q)}` : ''}`, { server: true })).entries || [];
// Upload one file (base64 bytes) to the linked Drive; the server holds the token.
export const gDriveUpload = (name, mime, data) =>
  post('/google/drive/upload', { name, mime, data }, { server: true });
export const gYoutubeChannel = async () =>
  (await get('/google/youtube/channel', { server: true })).channel || null;

export const googleStartUrl = (app) => `/api/google/oauth/start?app=${encodeURIComponent(app)}`;
