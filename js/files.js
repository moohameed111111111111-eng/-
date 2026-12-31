// Files a reply can carry (shared by the web page; the chair note is in core/files.js). The model writes one file as one code block whose first line is "file:<name>",
// for example ```file:index.html. The web page shows it as a card with a preview and a download.

const TYPES = {
  html: 'text/html', htm: 'text/html', svg: 'image/svg+xml', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript',
  json: 'application/json', csv: 'text/csv', tsv: 'text/tab-separated-values', md: 'text/markdown', xml: 'application/xml',
  txt: 'text/plain', yml: 'text/yaml', yaml: 'text/yaml', ini: 'text/plain', sql: 'application/sql', sh: 'text/x-shellscript',
  py: 'text/x-python', ts: 'text/typescript', tsx: 'text/typescript', jsx: 'text/javascript', java: 'text/x-java-source',
  c: 'text/x-csrc', h: 'text/x-csrc', cpp: 'text/x-c++src', go: 'text/x-go', rs: 'text/x-rustsrc', php: 'text/x-php', rb: 'text/x-ruby',
  pdf: 'application/pdf', zip: 'application/zip', epub: 'application/epub+zip', jar: 'application/java-archive',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  apk: 'application/vnd.android.package-archive', aab: 'application/vnd.android.package-archive',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
};
const NAME = /^\s*file:\s*([A-Za-z0-9_][A-Za-z0-9_.-]{0,79})\s*$/;

// The file name in a code block's first line, or null. Names with folders or hidden files are refused.
export function fileNameOf(info) {
  const m = NAME.exec(String(info || ''));
  if (!m || m[1].includes('..') || !m[1].includes('.')) return null;
  return m[1];
}

export const mimeOf = (name) => TYPES[String(name).split('.').pop().toLowerCase()] || 'text/plain';

// Shown as a live page in the preview (sandboxed, no access to the app).
export const isPage = (name) => /\.(html?|svg)$/i.test(name);
