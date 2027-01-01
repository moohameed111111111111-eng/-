// Single Dropbox function entry: vercel.json rewrites /api/dropbox/:path*
// here as /api/dbx?__seg=dropbox/:path* (the shared handler rebuilds the
// full pathname from __seg). One function for all data routes keeps the
// deployment under the Hobby plan's 12-function limit; status and the
// OAuth pair additionally have explicit files under api/dropbox/.
export { default } from './[[...path]].mjs';
