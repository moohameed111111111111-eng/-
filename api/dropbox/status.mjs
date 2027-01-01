// Explicit Vercel function route: /api/dropbox/status
// The catch-all api/[[...path]].mjs is unreliable for multi-segment paths
// on this deployment (requests never reached it and returned a platform
// 404), so status and the OAuth pair get their own files — the same
// pattern as api/ai.mjs. The remaining data routes ride one vercel.json
// rewrite to api/dbx.mjs, keeping the deployment within the Hobby plan's
// 12-function limit. All logic lives in the shared handler.
export { default } from '../[[...path]].mjs';
