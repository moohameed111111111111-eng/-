// CloudPC integration point — interface only. Nothing is connected today.
//
// The council browses through its own server-side fetcher (core/browse.js):
// it opens public pages and reads them, and the built-in browser shows pages
// through the /web/proxy relay. A CloudPC / cloud-browser service is NOT part
// of this deployment, and neither the UI nor any report may claim browsing
// inside a remote computer, or anything that keeps running after the app
// closes, until a provider below actually exists and has been tested.
//
// When one is connected — a cloud-PC or cloud-browser service with an HTTP or
// WebSocket endpoint — implement the same shape here and pass it to
// createApp as deps.cloudPc. Chair and engine already route every browse
// through browseFor() in browse.js, which is the single seam to swap. The
// status endpoint below always answers honestly about what is configured.

export function createCloudPc() {
  return {
    // What the settings and status surfaces may say. `configured` stays false
    // until a real provider is wired in — never claim more than this.
    status() {
      return {
        configured: false,
        provider: null,
        label: 'CloudPC',
        reason: 'not_configured',
      };
    },
    // Runs a browsing job inside the remote computer when one exists.
    // Refuses until then, instead of pretending to work.
    async browse() {
      const e = new Error('CLOUDPC_NOT_CONFIGURED');
      e.code = 'CLOUDPC_NOT_CONFIGURED';
      throw e;
    },
  };
}
