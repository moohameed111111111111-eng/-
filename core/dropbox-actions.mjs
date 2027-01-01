// Dropbox actions the chair can plan for Work, executed by the engine
// against the owner's/linked browser's Dropbox connection through the
// host http() (the browser host forwards /api/dropbox/* same-origin with
// the dbx_conn cookie; see browser-host.js). Platform-neutral: no Node
// or browser-only APIs beyond atob/btoa/TextEncoder, which both have.
//
// Safety: there is no delete action (the server exposes none), uploads
// use mode 'add' server-side (never overwrite), and every planned action
// with its exact paths is shown in the plan the owner approves by
// pressing Start. Binary built formats (docx/pptx/...) are refused here:
// their bytes are built in the browser (js/make-file.js), so the file
// card's "Save to Dropbox" remains the way to upload those.

import { looksBinary } from './util.js';

export const DROPBOX_TYPES = Object.freeze([
  'dropbox_list', 'dropbox_search', 'dropbox_read', 'dropbox_folder',
  'dropbox_move', 'dropbox_share', 'dropbox_upload', 'dropbox_upload_result',
]);
export const isDropboxAction = (type) => DROPBOX_TYPES.includes(type);
const UPLOAD_TYPES = new Set(['dropbox_upload', 'dropbox_upload_result']);
export const isUploadAction = (type) => UPLOAD_TYPES.has(type);

const MAX_READ_CHARS = 8000;
const MAX_UPLOAD_CHARS = 2500000; // server accepts 3MB raw; stay under it

// Absolute Dropbox paths only: no traversal, no empty segments. A folder
// may be the root '/'; a file path may not.
export function cleanDbxPath(p, { folder = false } = {}) {
  const raw = String(p ?? '').replace(/\\/g, '/').trim();
  const parts = raw.split('/').map((x) => x.trim()).filter((x) => x && x !== '.');
  if (parts.some((x) => x === '..' || x.length > 255)) return null;
  if (!parts.length) return folder ? '/' : null;
  return `/${parts.join('/')}`;
}

const cleanFileName = (raw) => {
  const name = String(raw || '').split(/[\\/]/).pop().trim().replace(/^\.+/, '').slice(0, 180);
  return name && name !== '.' && name !== '..' ? name : null;
};

// The ```file:name blocks a member wrote, as the browser UI parses them.
export function producedFiles(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const files = [];
  for (let i = 0; i < lines.length;) {
    if (/^\s*```/.test(lines[i])) {
      const info = lines[i].replace(/^\s*```/, '').trim();
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      const m = /^file:(.+)$/i.exec(info);
      if (m) {
        const name = cleanFileName(m[1]);
        if (name) files.push({ name, body: body.join('\n') });
      }
      continue;
    }
    i++;
  }
  return files.slice(0, 10);
}

const TEXT_EXTS = new Set(['txt', 'md', 'markdown', 'html', 'htm', 'csv', 'tsv', 'json', 'xml', 'svg', 'css', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'sh', 'yaml', 'yml', 'toml', 'sql', 'log', 'ini', 'tex']);
export const isTextUpload = (name) => {
  const s = String(name || '');
  return !s.includes('.') || TEXT_EXTS.has(s.split('.').pop().toLowerCase());
};

function b64encodeBytes(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
export const b64encodeText = (s) => b64encodeBytes(new TextEncoder().encode(String(s ?? '')));
export function b64decodeBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function dbxCall(http, { method = 'GET', path, body, signal, timeoutMs = 30000 }) {
  let res;
  try {
    res = await http({
      method, url: `/api/dropbox${path}`, signal, timeoutMs,
      headers: { 'x-council': '1', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    return { status: 0, code: e?.code || 'NETWORK', message: e?.message || 'Network error', json: null };
  }
  let json = null;
  try { json = JSON.parse(res?.text || 'null'); } catch { /* platform error page */ }
  return { status: res?.status || 0, code: json?.error?.code || null, message: json?.error?.message || null, json };
}

const fail = (base, code, message = null) => ({ ...base, status: 'error', code, message });
const done = (base, extra = {}) => ({ ...base, status: 'ok', code: null, message: null, ...extra });
const entryLine = (e) => `- ${e.name} — ${e.path}${e.tag === 'folder' ? ' [folder]' : e.size != null ? ` (${e.size} bytes)` : ''}`;

async function call(http, base, opts, signal) {
  const r = await dbxCall(http, { ...opts, signal });
  if (r.status < 200 || r.status >= 300) return { err: fail(base, r.code || `HTTP_${r.status}`, r.message || `HTTP ${r.status}`) };
  return { json: r.json || {} };
}

// One immediate (non-upload) action. `base` echoes the planned fields;
// the returned record is persisted on the meeting plan for the UI log
// and to rebuild the members' context after a resume.
export async function executeDropboxAction(http, action, { signal, now = Date.now } = {}) {
  const at = now();
  try {
    switch (action.type) {
      case 'dropbox_list': {
        const folder = cleanDbxPath(action.folder ?? action.path ?? '/', { folder: true }) || '/';
        const base = { type: action.type, folder, at };
        const { json, err } = await call(http, base, { path: `/files?path=${encodeURIComponent(folder)}` }, signal);
        if (err) return err;
        const entries = (json.entries || []).map((e) => ({ name: e.name, path: e.path, tag: e.tag, size: e.size ?? null }));
        return done(base, { entries, text: `${folder}\n${entries.map(entryLine).join('\n')}` });
      }
      case 'dropbox_search': {
        const q = String(action.prompt || '').trim().slice(0, 200);
        const base = { type: action.type, prompt: q, at };
        if (!q) return fail(base, 'BAD_ACTION', 'A search query is required');
        const { json, err } = await call(http, base, { path: `/search?q=${encodeURIComponent(q)}` }, signal);
        if (err) return err;
        const entries = (json.entries || []).map((e) => ({ name: e.name, path: e.path, tag: e.tag, size: e.size ?? null }));
        return done(base, { entries, text: `Search: ${q}\n${entries.map(entryLine).join('\n')}` });
      }
      case 'dropbox_read': {
        const p = cleanDbxPath(action.path);
        const base = { type: action.type, path: p || action.path || '', at };
        if (!p) return fail(base, 'BAD_PATH', 'A valid Dropbox file path is required');
        const { json, err } = await call(http, base, { method: 'POST', path: '/download', body: { path: p } }, signal);
        if (err) return err;
        let text = null;
        let binary = false;
        try { text = new TextDecoder('utf-8', { fatal: true }).decode(b64decodeBytes(json.content)); }
        catch { binary = true; }
        if (!binary && (looksBinary(text) || text.includes('\u0000'))) binary = true;
        const truncated = !binary && text.length > MAX_READ_CHARS;
        return done(base, {
          name: json.name || p.split('/').pop(), size: json.size ?? null, binary,
          truncated, text: binary ? '' : truncated ? `${text.slice(0, MAX_READ_CHARS)}\n[…]` : text,
        });
      }
      case 'dropbox_folder': {
        const p = cleanDbxPath(action.path, { folder: true });
        const base = { type: action.type, path: p || action.path || '', at };
        if (!p || p === '/') return fail(base, 'BAD_PATH', 'A valid Dropbox folder path is required');
        const r = await dbxCall(http, { method: 'POST', path: '/folder', body: { path: p }, signal });
        if (r.status >= 200 && r.status < 300) return done(base, {});
        if (r.code === 'DROPBOX_CONFLICT') return done(base, { exists: true });
        return fail(base, r.code || `HTTP_${r.status}`, r.message || `HTTP ${r.status}`);
      }
      case 'dropbox_move': {
        const from = cleanDbxPath(action.from);
        const to = cleanDbxPath(action.to);
        const base = { type: action.type, from: from || action.from || '', to: to || action.to || '', at };
        if (!from || !to || from === to) return fail(base, 'BAD_PATH', 'Valid source and destination paths are required');
        const { err } = await call(http, base, { method: 'POST', path: '/move', body: { from, to } }, signal);
        return err || done(base, {});
      }
      case 'dropbox_share': {
        const p = cleanDbxPath(action.path);
        const base = { type: action.type, path: p || action.path || '', at };
        if (!p) return fail(base, 'BAD_PATH', 'A valid Dropbox file path is required');
        const { json, err } = await call(http, base, { method: 'POST', path: '/share', body: { path: p } }, signal);
        if (err) return err;
        return done(base, { link: json.link || '', name: json.name || p.split('/').pop() });
      }
      default:
        return fail({ type: action.type, at }, 'UNKNOWN_ACTION', 'Unknown Dropbox action');
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    return fail({ type: action.type, at }, e?.code || 'NETWORK', e?.message || 'Action failed');
  }
}

// Upload produced text files into a folder (created if needed). One
// result per file; a failure on one file never stops the others.
export async function uploadFiles(http, { folder = '/', files = [], signal, now = Date.now } = {}) {
  const dir = cleanDbxPath(folder, { folder: true }) || '/';
  const at = now();
  if (dir !== '/') await dbxCall(http, { method: 'POST', path: '/folder', body: { path: dir }, signal }).catch(() => null);
  const out = [];
  for (const f of files.slice(0, 10)) {
    const name = cleanFileName(f.name);
    const base = { name: name || f.name, path: name ? `${dir === '/' ? '' : dir}/${name}` : dir, at };
    if (!name) { out.push(fail(base, 'BAD_NAME', 'Invalid file name')); continue; }
    if (!isTextUpload(name)) { out.push(fail(base, 'DROPBOX_WORK_BINARY', 'Built in the browser; use Save to Dropbox on the file card')); continue; }
    const body = String(f.body ?? '');
    if (body.length > MAX_UPLOAD_CHARS) { out.push(fail(base, 'DROPBOX_TOO_LARGE', 'File exceeds the upload size limit')); continue; }
    const { err } = await call(http, base, { method: 'POST', path: '/upload', body: { path: dir, name, content: b64encodeText(body) } }, signal);
    out.push(err || done(base, {}));
  }
  return out;
}

// What the members may read: file contents and listings/search results
// from the successful actions, as prompt sections (see workPrompt).
export function dropboxContextOf(results = []) {
  const out = [];
  for (const r of results || []) {
    if (r?.status !== 'ok') continue;
    if (r.type === 'dropbox_read') {
      out.push({ path: r.path, text: r.binary ? `[Binary file: ${r.name || r.path} (${r.size ?? '?'} bytes) — no text was read from it.]` : (r.text || '') });
    } else if (r.type === 'dropbox_list' || r.type === 'dropbox_search') {
      if (r.text) out.push({ path: r.type === 'dropbox_list' ? `Folder ${r.folder}` : `Search: ${r.prompt}`, text: r.text });
    }
  }
  return out;
}
