// Explicit Vercel function route: /api/dropbox/disconnect
// The catch-all api/[[...path]].mjs is unreliable for multi-segment paths
// on this deployment (requests never reached it and returned a platform
// 404), so each Dropbox route also gets its own file — the same pattern
// as api/ai.mjs. All logic lives in the shared handler.
export { default } from '../[[...path]].mjs';
