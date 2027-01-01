// Single Google function entry: vercel.json rewrites /api/google/:seg*
// here as /api/gog?__seg=google/:seg* (the shared handler rebuilds the
// full pathname from __seg). One function for the data routes keeps the
// deployment under the Hobby plan's 12-function limit; status and the
// OAuth pair additionally have explicit files under api/google/.
export { default } from './[[...path]].mjs';
