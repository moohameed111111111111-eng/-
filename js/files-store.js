// The Files workspace store: created/imported files and their versions,
// kept on this device (IndexedDB, with a localStorage fallback). A file is
// either "source" (text the council wrote — for docx/xlsx/pptx/pdf that is
// the Markdown/CSV/slides source the binary is built from at download time)
// or "blob" (real bytes imported from the device, kept base64).
import { fileNameOf } from './files.js';

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024; // 10 MB per imported file — honest cap, shown in the UI
export const MAX_VERSIONS = 20;
const LS_KEY = 'council.files.v1';
const DB_NAME = 'council-files';

// Extensions whose content is plain text (device imports are read as text).
const TEXTUAL = new Set(('html htm css js mjs ts tsx jsx json jsonc xml md markdown txt csv tsv svg yml yaml ini sql sh py java c h cpp hpp go rs php rb rbw lua pl r swift kt scala hs ex exs erl clj groovy dart vue svelte astro scss less styl pug ejs hbs mustache tex bib org rst log lock toml env gitignore dockerignore diff patch').split(' '));
// Extensions the council builds real binaries from written source (see make-file.js).
const BUILDER_SOURCE = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'pdf', 'zip', 'jar', 'apk', 'aab', 'png', 'jpg', 'jpeg', 'webp']);

export const extOf = (name) => String(name || '').split('.').pop().toLowerCase();
export const isTextualExt = (name) => TEXTUAL.has(extOf(name));
export const isBuilderSource = (name) => BUILDER_SOURCE.has(extOf(name));
// Editable in the workspace editor: anything stored as source text.
export const isEditable = (rec) => rec && rec.kind === 'source';

// Broad job of a file, for its icon and its preview.
export function kindOf(name) {
  const e = extOf(name);
  if (e === 'html' || e === 'htm') return 'page';
  if (e === 'svg') return 'image';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp', 'ico'].includes(e)) return 'image';
  if (e === 'pdf') return 'pdf';
  if (['docx', 'odt', 'epub', 'rtf'].includes(e)) return 'doc';
  if (['xlsx', 'ods', 'csv', 'tsv'].includes(e)) return 'sheet';
  if (['pptx', 'odp'].includes(e)) return 'slides';
  if (['zip', 'jar', 'apk', 'aab', 'tar', 'gz', 'rar', '7z'].includes(e)) return 'archive';
  if (e === 'md' || e === 'markdown') return 'markdown';
  if (e === 'json' || e === 'xml' || e === 'yml' || e === 'yaml' || e === 'toml') return 'data';
  if (TEXTUAL.has(e)) return 'code';
  return 'other';
}

const uid = () => `f_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}`;
const now = () => Date.now();

// --- storage backend: IndexedDB when available, localStorage otherwise ---
let idbPromise = null;
function openDb() {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('files')) { const s = db.createObjectStore('files', { keyPath: 'id' }); s.createIndex('updated', 'updatedAt'); }
        if (!db.objectStoreNames.contains('versions')) { const s = db.createObjectStore('versions', { keyPath: 'key' }); s.createIndex('fid', 'fid'); }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
  return idbPromise;
}
const idbAll = (db, store) => new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result || []); r.onerror = () => rej(r.error); });
const idbPut = (db, store, val) => new Promise((res, rej) => { const r = db.transaction(store, 'readwrite').objectStore(store).put(val); r.onsuccess = () => res(val); r.onerror = () => rej(r.error); });
const idbDel = (db, store, key) => new Promise((res, rej) => { const r = db.transaction(store, 'readwrite').objectStore(store).delete(key); r.onsuccess = () => res(true); r.onerror = () => rej(r.error); });
const idbByIndex = (db, store, index, key) => new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).index(index).getAll(key); r.onsuccess = () => res(r.result || []); r.onerror = () => rej(r.error); });

function lsLoad() { try { return JSON.parse(localStorage.getItem(LS_KEY) || '{"files":[],"versions":[]}'); } catch { return { files: [], versions: [] }; } }
function lsSave(state) { try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch { /* quota: keep going in memory */ } }

// Test/seam: force the fallback backend (used by the jsdom suite).
let forcedFallback = false;
export const _forceFallback = (v) => { forcedFallback = v; };

async function backend() { return forcedFallback ? null : openDb().catch(() => null); }

export async function listFiles() {
  const db = await backend();
  const rows = db ? await idbAll(db, 'files') : lsLoad().files;
  return rows.sort((a, b) => b.updatedAt - a.updatedAt);
}
export async function getFile(id) {
  const db = await backend();
  if (!db) return lsLoad().files.find((f) => f.id === id) || null;
  return new Promise((res) => { const r = db.transaction('files').objectStore('files').get(id); r.onsuccess = () => res(r.result || null); r.onerror = () => res(null); });
}
async function putRecord(rec) {
  const db = await backend();
  if (db) return idbPut(db, 'files', rec);
  const s = lsLoad(); const i = s.files.findIndex((f) => f.id === rec.id);
  if (i >= 0) s.files[i] = rec; else s.files.push(rec);
  lsSave(s); return rec;
}
async function putVersion(ver) {
  const db = await backend();
  if (db) return idbPut(db, 'versions', ver);
  const s = lsLoad(); s.versions = s.versions.filter((x) => x.key !== ver.key); s.versions.push(ver);
  // prune oldest beyond the cap for this file
  const mine = s.versions.filter((x) => x.fid === ver.fid).sort((a, b) => b.v - a.v);
  const drop = new Set(mine.slice(MAX_VERSIONS).map((x) => x.key));
  s.versions = s.versions.filter((x) => !drop.has(x.key));
  lsSave(s); return ver;
}
export async function listVersions(fid) {
  const db = await backend();
  const rows = db ? await idbByIndex(db, 'versions', 'fid', fid) : lsLoad().versions.filter((x) => x.fid === fid);
  return rows.sort((a, b) => b.v - a.v);
}

const sourceSize = (s) => new Blob([s]).size;
function snapshot(rec, note) {
  return { key: `${rec.id}:${rec.v}`, fid: rec.id, v: rec.v, source: rec.source || '', note: note || '', ts: rec.updatedAt };
}

export async function createFile({ name, source = '', folder = '', origin = 'manual', dataB64 = '', mime = '' }) {
  const isBlob = origin === 'import' && dataB64 && !isTextualExt(name);
  const rec = {
    id: uid(), name: String(name || 'untitled.txt'), folder: String(folder || '').slice(0, 60),
    kind: isBlob ? 'blob' : 'source',
    source: isBlob ? '' : String(source ?? ''),
    dataB64: isBlob ? dataB64 : '',
    mime: mime || '',
    size: isBlob ? Math.floor(dataB64.length * 0.75) : sourceSize(String(source ?? '')),
    v: 1, origin, createdAt: now(), updatedAt: now(),
  };
  await putRecord(rec);
  if (rec.kind === 'source') await putVersion(snapshot(rec, ''));
  return rec;
}

// Save edited/generated source as a new version (undo = restore an older one).
export async function saveSource(id, source, note = '') {
  const rec = await getFile(id);
  if (!rec) return null;
  rec.source = String(source ?? ''); rec.v += 1; rec.updatedAt = now(); rec.size = sourceSize(rec.source);
  await putRecord(rec);
  await putVersion(snapshot(rec, note));
  // prune versions beyond the cap
  const vers = await listVersions(id);
  const db = await backend();
  for (const old of vers.slice(MAX_VERSIONS)) {
    if (db) await idbDel(db, 'versions', old.key);
    else { const s = lsLoad(); s.versions = s.versions.filter((x) => x.key !== old.key); lsSave(s); }
  }
  return rec;
}

export async function restoreVersion(id, v) {
  const rec = await getFile(id);
  const vers = await listVersions(id);
  const target = vers.find((x) => x.v === v);
  if (!rec || !target) return null;
  return saveSource(id, target.source, `استعادة إصدار ${v}`);
}

export async function renameFile(id, name, folder) {
  const rec = await getFile(id);
  if (!rec) return null;
  rec.name = String(name || rec.name).slice(0, 120);
  if (folder !== undefined) rec.folder = String(folder || '').slice(0, 60);
  rec.updatedAt = now();
  return putRecord(rec);
}

export async function deleteFile(id) {
  const db = await backend();
  const vers = await listVersions(id);
  if (db) { await idbDel(db, 'files', id); for (const v of vers) await idbDel(db, 'versions', v.key); }
  else { const s = lsLoad(); s.files = s.files.filter((f) => f.id !== id); s.versions = s.versions.filter((x) => x.fid !== id); lsSave(s); }
  return true;
}

// Bytes of a blob record (for download/preview) — base64 back to bytes.
export function blobBytes(rec) {
  const bin = atob(rec.dataB64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
export const bytesToBase64 = (bytes) => {
  let s = ''; const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) s += String.fromCharCode(...bytes.subarray(i, i + CH));
  return btoa(s);
};

// Import device files: textual ones become editable source, the rest blobs.
// Oversized files are reported, not silently dropped (honest limits).
export async function importFiles(fileList, { folder = '', origin = 'import' } = {}) {
  const added = []; const skipped = [];
  for (const file of [...fileList]) {
    if (file.size > MAX_IMPORT_BYTES) { skipped.push({ name: file.name, reason: 'too-large' }); continue; }
    try {
      if (isTextualExt(file.name)) {
        const text = await file.text();
        added.push(await createFile({ name: file.name, source: text, folder, origin }));
      } else {
        const bytes = new Uint8Array(await file.arrayBuffer());
        added.push(await createFile({ name: file.name, folder, origin, dataB64: bytesToBase64(bytes), mime: file.type || '' }));
      }
    } catch { skipped.push({ name: file.name, reason: 'read-error' }); }
  }
  return { added, skipped };
}

// File blocks a council reply wrote (```file:name fences) — the same
// convention js/ui.js renders as cards; here they become workspace files.
export function parseFileBlocks(content) {
  const lines = String(content || '').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*```/.test(lines[i])) continue;
    const info = lines[i].replace(/^\s*```/, '');
    const name = fileNameOf(info);
    const body = [];
    i++;
    while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
    if (name) out.push({ name, body: body.join('\n') });
  }
  return out;
}

// Save every file block found in a message into the workspace. Returns the records.
export async function saveBlocksFromContent(content, { folder = '', origin = 'chat' } = {}) {
  const blocks = parseFileBlocks(content);
  const saved = [];
  for (const b of blocks) saved.push(await createFile({ name: b.name, source: b.body, folder, origin }));
  return saved;
}

export async function storageInfo() {
  try {
    if (navigator.storage?.estimate) { const e = await navigator.storage.estimate(); return { usage: e.usage || 0, quota: e.quota || 0 }; }
  } catch { /* ignore */ }
  return { usage: 0, quota: 0 };
}
export const fmtMB = (n) => (n / (1024 * 1024)).toFixed(1);
