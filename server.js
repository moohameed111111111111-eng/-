import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WebSocket, { WebSocketServer } from 'ws';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.join(ROOT, 'public');
const PAIRING_TTL_MS = 5 * 60 * 1000;
const COMMAND_TTL_MS = 60 * 1000;
const MAX_COMMANDS_PER_WINDOW = 30;
const COMMAND_WINDOW_MS = 10 * 1000;

const GLOBAL_COMMANDS = new Set([
  'back',
  'home',
  'recents',
  'notifications',
  'quick_settings',
  'volume_up',
  'volume_down',
]);

/**
 * Create the controller server without opening a port. This keeps the pairing
 * and command protocol testable with Node's built-in test runner.
 */
export function createControlServer(options = {}) {
  const publicDir = path.resolve(options.publicDir || DEFAULT_PUBLIC_DIR);
  const phones = new Map();
  const controllers = new Map();
  const pendingPairs = new Map();
  const pendingCommands = new Map();
  // Tokens are bearer credentials. They are kept in memory only; production
  // deployments should persist them in a database with expiry and revocation.
  const tokens = new Map();

  const httpServer = http.createServer((request, response) => {
    handleHttpRequest(request, response).catch((error) => {
      if (!response.headersSent) {
        sendJson(response, 500, { ok: false, error: 'Internal server error' });
      } else {
        response.end();
      }
      console.error(error);
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });

  httpServer.on('upgrade', (request, socket, head) => {
    let pathname;
    try {
      pathname = new URL(request.url, 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', (ws, request) => {
    handleConnection(ws, request);
  });

  const heartbeat = setInterval(() => {
    const now = Date.now();
    for (const [code, entry] of pendingPairs) {
      if (entry.expiresAt <= now) pendingPairs.delete(code);
    }
    for (const [commandId, entry] of pendingCommands) {
      if (entry.expiresAt <= now) pendingCommands.delete(commandId);
    }
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);
  heartbeat.unref();

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });
  });

  function send(ws, message) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(message));
      } catch {
        // The close handler will update the peer's status.
      }
    }
  }

  function sendError(ws, message) {
    send(ws, { type: 'error', message });
  }

  function newToken() {
    return crypto.randomBytes(32).toString('base64url');
  }

  function newId() {
    return crypto.randomUUID();
  }

  function issuePairingCode(phone) {
    if (phone.pairingCode) pendingPairs.delete(phone.pairingCode);
    let code;
    do {
      code = crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
    } while (pendingPairs.has(code));
    phone.pairingCode = code;
    phone.codeExpiresAt = Date.now() + PAIRING_TTL_MS;
    pendingPairs.set(code, { phoneId: phone.id, expiresAt: phone.codeExpiresAt });
    send(phone.ws, {
      type: 'phone_ready',
      phoneId: phone.id,
      pairingCode: code,
      expiresInSeconds: PAIRING_TTL_MS / 1000,
    });
  }

  function removeTokensFor(role, id) {
    for (const [token, session] of tokens) {
      if (session.role === role && session.id === id) tokens.delete(token);
    }
  }

  function revokePair(phoneId, reason = 'revoked') {
    const phone = phones.get(phoneId);
    if (!phone) return false;
    const controller = phone.controllerId ? controllers.get(phone.controllerId) : null;

    removeTokensFor('phone', phone.id);
    if (controller) removeTokensFor('controller', controller.id);

    phone.controllerId = null;
    phone.reconnectToken = null;
    if (controller) {
      controller.phoneId = null;
      controller.reconnectToken = null;
      send(controller.ws, { type: 'unpaired', reason });
    }

    // A revoked phone gets a fresh, single-use code instead of retaining access.
    issuePairingCode(phone);
    return true;
  }

  function peerStatus(role, id, status) {
    if (role === 'phone') {
      const phone = phones.get(id);
      const controller = phone?.controllerId ? controllers.get(phone.controllerId) : null;
      if (controller) send(controller.ws, { type: 'phone_status', status });
    } else {
      const controller = controllers.get(id);
      const phone = controller?.phoneId ? phones.get(controller.phoneId) : null;
      if (phone) send(phone.ws, { type: 'controller_status', status });
    }
  }

  function handleConnection(ws, request) {
    let url;
    try {
      url = new URL(request.url, 'http://localhost');
    } catch {
      ws.close(1008, 'Invalid URL');
      return;
    }

    const role = url.searchParams.get('role');
    const suppliedToken = url.searchParams.get('token');
    if (role !== 'phone' && role !== 'controller') {
      sendError(ws, 'Role must be phone or controller');
      ws.close(1008, 'Invalid role');
      return;
    }

    let id;
    let session;
    if (suppliedToken) {
      const authenticated = tokens.get(suppliedToken);
      if (!authenticated || authenticated.role !== role) {
        sendError(ws, 'Invalid or expired session token');
        ws.close(4003, 'Invalid session');
        return;
      }
      id = authenticated.id;
      session = role === 'phone' ? phones.get(id) : controllers.get(id);
      if (!session) {
        sendError(ws, 'Session not found');
        ws.close(4003, 'Invalid session');
        return;
      }
    } else {
      id = newId();
      session = role === 'phone'
        ? { id, ws: null, controllerId: null, pairingCode: null, codeExpiresAt: 0, reconnectToken: null }
        : { id, ws: null, phoneId: null, reconnectToken: null, commandTimes: [] };
      if (role === 'phone') phones.set(id, session);
      else controllers.set(id, session);
    }

    // Replace a stale socket if the same device reconnects.
    if (session.ws && session.ws !== ws && session.ws.readyState === WebSocket.OPEN) {
      session.ws.close(4001, 'Reconnected elsewhere');
    }
    session.ws = ws;

    ws.on('message', (data) => {
      // Ignore messages from a socket that has already been replaced.
      if (session.ws !== ws) return;
      let message;
      try {
        message = JSON.parse(data.toString());
      } catch {
        sendError(ws, 'Messages must be valid JSON');
        return;
      }
      handleMessage(role, id, ws, message).catch(() => {
        sendError(ws, 'Could not process message');
      });
    });

    ws.on('close', () => {
      if (session.ws !== ws) return;
      session.ws = null;
      peerStatus(role, id, 'offline');
    });

    if (role === 'phone') {
      if (session.controllerId) {
        const token = suppliedToken || session.reconnectToken;
        send(ws, {
          type: 'paired',
          phoneId: id,
          reconnectToken: token,
          phoneStatus: 'online',
        });
        peerStatus('phone', id, 'online');
      } else {
        issuePairingCode(session);
      }
    } else {
      if (session.phoneId) {
        const phone = phones.get(session.phoneId);
        send(ws, {
          type: 'paired',
          phoneId: session.phoneId,
          reconnectToken: suppliedToken || session.reconnectToken,
          phoneStatus: phone?.ws ? 'online' : 'offline',
        });
        peerStatus('controller', id, 'online');
      } else {
        send(ws, { type: 'controller_ready' });
      }
    }
  }

  async function handleMessage(role, id, ws, message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) {
      sendError(ws, 'Invalid message');
      return;
    }
    const session = role === 'phone' ? phones.get(id) : controllers.get(id);
    if (!session || session.ws !== ws) return;

    if (message.type === 'ping') {
      send(ws, { type: 'pong' });
      return;
    }

    if (message.type === 'pair') {
      if (role !== 'controller') {
        sendError(ws, 'Only a controller can pair');
        return;
      }
      if (session.phoneId) {
        sendError(ws, 'This controller is already paired');
        return;
      }
      const code = typeof message.pairingCode === 'string' ? message.pairingCode.trim() : '';
      const entry = pendingPairs.get(code);
      if (!entry || entry.expiresAt < Date.now()) {
        sendError(ws, 'Invalid or expired pairing code');
        return;
      }
      const phone = phones.get(entry.phoneId);
      if (!phone || !phone.ws || phone.controllerId) {
        pendingPairs.delete(code);
        sendError(ws, 'The phone is unavailable or already paired');
        return;
      }

      const phoneToken = newToken();
      const controllerToken = newToken();
      tokens.set(phoneToken, { role: 'phone', id: phone.id });
      tokens.set(controllerToken, { role: 'controller', id: session.id });
      phone.controllerId = session.id;
      phone.reconnectToken = phoneToken;
      phone.pairingCode = null;
      phone.codeExpiresAt = 0;
      pendingPairs.delete(code);
      session.phoneId = phone.id;
      session.reconnectToken = controllerToken;
      session.commandTimes = [];

      send(phone.ws, { type: 'paired', phoneId: phone.id, reconnectToken: phoneToken });
      send(session.ws, {
        type: 'paired',
        phoneId: phone.id,
        reconnectToken: controllerToken,
        phoneStatus: 'online',
      });
      peerStatus('controller', session.id, 'online');
      return;
    }

    if (message.type === 'unpair') {
      const pairedPhoneId = role === 'phone' ? (session.controllerId ? id : null) : session.phoneId;
      if (!pairedPhoneId) {
        sendError(ws, 'There is no active pairing to revoke');
        return;
      }
      revokePair(pairedPhoneId, 'requested_by_user');
      return;
    }

    if (role === 'controller' && message.type === 'command') {
      const phone = session.phoneId ? phones.get(session.phoneId) : null;
      if (!phone || !phone.ws) {
        sendError(ws, 'The phone is offline or not paired');
        return;
      }
      const now = Date.now();
      session.commandTimes = (session.commandTimes || []).filter((time) => now - time < COMMAND_WINDOW_MS);
      if (session.commandTimes.length >= MAX_COMMANDS_PER_WINDOW) {
        sendError(ws, 'Command rate limit reached; try again shortly');
        return;
      }
      session.commandTimes.push(now);

      let command;
      try {
        command = validateCommand(message.command);
      } catch (error) {
        sendError(ws, error.message);
        return;
      }
      const commandId = typeof message.commandId === 'string' && message.commandId.length <= 100
        ? message.commandId
        : newId();
      pendingCommands.set(commandId, {
        phoneId: phone.id,
        controllerId: session.id,
        expiresAt: now + COMMAND_TTL_MS,
      });
      send(phone.ws, { type: 'command', commandId, command });
      return;
    }

    if (role === 'phone' && message.type === 'command_result') {
      const commandId = typeof message.commandId === 'string' ? message.commandId : '';
      const pending = pendingCommands.get(commandId);
      if (!pending || pending.phoneId !== id) return;
      pendingCommands.delete(commandId);
      const controller = controllers.get(pending.controllerId);
      send(controller?.ws, {
        type: 'command_result',
        commandId,
        ok: message.ok === true,
        message: typeof message.message === 'string' ? message.message.slice(0, 500) : '',
      });
      return;
    }

    sendError(ws, 'Unsupported message type for this role');
  }

  async function handleHttpRequest(request, response) {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/api/health' && request.method === 'GET') {
      sendJson(response, 200, { ok: true, service: 'phone-control-bridge' });
      return;
    }

    if (url.pathname === '/api/revoke' && request.method === 'POST') {
      const body = await readJsonBody(request);
      const session = tokens.get(body.token);
      if (!session || session.role !== 'phone' || session.id !== body.phoneId) {
        sendJson(response, 403, { ok: false, error: 'Invalid revocation credentials' });
        return;
      }
      revokePair(session.id, 'revoked_by_phone');
      const phone = phones.get(session.id);
      sendJson(response, 200, { ok: true, pairingCode: phone?.pairingCode || null });
      return;
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendJson(response, 405, { ok: false, error: 'Method not allowed' });
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      sendJson(response, 404, { ok: false, error: 'Not found' });
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendJson(response, 400, { ok: false, error: 'Invalid path' });
      return;
    }
    const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = path.resolve(publicDir, relativePath);
    if (filePath !== publicDir && !filePath.startsWith(`${publicDir}${path.sep}`)) {
      sendJson(response, 403, { ok: false, error: 'Forbidden' });
      return;
    }
    try {
      const contents = await readFile(filePath);
      response.writeHead(200, {
        'Content-Type': contentType(filePath),
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; base-uri 'none'; form-action 'none'",
      });
      response.end(request.method === 'HEAD' ? undefined : contents);
    } catch {
      sendJson(response, 404, { ok: false, error: 'Not found' });
    }
  }

  function listen(port = options.port ?? 8787, host = options.host || '0.0.0.0') {
    return new Promise((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(port, host, () => {
        httpServer.off('error', reject);
        resolve(httpServer.address());
      });
    });
  }

  async function close() {
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    await new Promise((resolve) => wss.close(resolve));
    if (httpServer.listening) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
  }

  return { httpServer, wss, phones, controllers, listen, close };
}

function validateCommand(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.type !== 'string') {
    throw new Error('Invalid command');
  }
  const type = input.type;
  const params = input.params && typeof input.params === 'object' && !Array.isArray(input.params)
    ? input.params
    : {};

  if (GLOBAL_COMMANDS.has(type)) return { type, params: {} };

  if (type === 'click') {
    const clean = {};
    for (const field of ['text', 'contentDescription']) {
      if (params[field] !== undefined) {
        if (typeof params[field] !== 'string' || params[field].length === 0 || params[field].length > 200) {
          throw new Error(`Invalid ${field}`);
        }
        clean[field] = params[field];
      }
    }
    if (!clean.text && !clean.contentDescription) throw new Error('A click target is required');
    return { type, params: clean };
  }

  if (type === 'click_at') {
    if (!Number.isFinite(params.x) || !Number.isFinite(params.y)
      || params.x < 0 || params.y < 0 || params.x > 100_000 || params.y > 100_000) {
      throw new Error('Invalid click coordinates');
    }
    return { type, params: { x: params.x, y: params.y } };
  }

  if (type === 'type_text') {
    if (typeof params.text !== 'string' || params.text.length === 0 || params.text.length > 500
      || params.text.includes('\u0000')) {
      throw new Error('Invalid text');
    }
    return { type, params: { text: params.text } };
  }

  throw new Error('Unsupported command');
}

function readJsonBody(request) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
      if (body.length > 8 * 1024) {
        reject(new Error('Request body too large'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    request.on('error', reject);
  });
}

function sendJson(response, status, body) {
  const contents = JSON.stringify(body);
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(contents),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(contents);
}

function contentType(filePath) {
  const extension = path.extname(filePath);
  return {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
  }[extension] || 'application/octet-stream';
}

const isMain = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const port = Number(process.env.PORT || 8787);
  const app = createControlServer({ port });
  app.listen(port, '0.0.0.0').then((address) => {
    const actualPort = typeof address === 'object' && address ? address.port : port;
    console.log(`Phone Control Bridge listening on 0.0.0.0:${actualPort}`);
  }).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
