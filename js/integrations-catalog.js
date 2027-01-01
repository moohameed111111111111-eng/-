// Integration app catalog for the Integrations page. Pure data + pure
// helpers (no DOM, no i18n): the view supplies translated descriptions.
// Adding an app later is one entry here plus its status/connect wiring
// in js/integrations.js — the page layout never changes.

export const INTEGRATION_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'all', labelKey: 'int.cat.all' }),
  Object.freeze({ id: 'storage', labelKey: 'int.cat.storage' }),
  Object.freeze({ id: 'video', labelKey: 'int.cat.video' }),
]);

export const INTEGRATION_APPS = Object.freeze([
  Object.freeze({
    id: 'dropbox',
    name: 'Dropbox',
    category: 'storage',
    logo: '/icons/dropbox.svg',
    descKey: 'int.app.dropbox.desc',
    longKey: 'int.app.dropbox.long',
    // search aliases in both languages, matched case-insensitively
    keywords: 'dropbox دروب بوكس تخزين سحابي ملفات cloud storage files',
  }),
  Object.freeze({
    id: 'drive',
    name: 'Google Drive',
    category: 'storage',
    logo: '/icons/google-drive.svg',
    descKey: 'int.app.drive.desc',
    longKey: 'int.app.drive.long',
    keywords: 'google drive جوجل درايف درايف تخزين سحابي ملفات cloud storage files',
  }),
  Object.freeze({
    id: 'youtube',
    name: 'YouTube',
    category: 'video',
    logo: '/icons/youtube.svg',
    descKey: 'int.app.youtube.desc',
    longKey: 'int.app.youtube.long',
    keywords: 'youtube يوتيوب فيديو قناة video channel',
  }),
]);

export const appById = (id) => INTEGRATION_APPS.find((a) => a.id === id) || null;

// One app matches when its category filter passes and every search word
// appears in its name/description/keywords haystack.
export function matchesApp(app, query, category, desc = '') {
  if (!app) return false;
  if (category && category !== 'all' && app.category !== category) return false;
  const words = String(query || '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const haystack = `${app.name} ${desc} ${app.keywords}`.toLocaleLowerCase();
  return words.every((w) => haystack.includes(w));
}

// Split the catalog by connected id set, preserving catalog order.
export function partitionApps(connectedIds) {
  const on = new Set(connectedIds || []);
  return {
    connected: INTEGRATION_APPS.filter((a) => on.has(a.id)),
    available: INTEGRATION_APPS.filter((a) => !on.has(a.id)),
  };
}
