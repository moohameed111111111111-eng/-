import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createControlServer } from '../server.js';

async function makeApp(t) {
  const app = createControlServer();
  const address = await app.listen(0, '127.0.0.1');
  const clients = [];
  t.after(async () => {
    for (const client of clients) client.ws.terminate();
    await app.close();
  });
  return {
    app,
    url: `ws://127.0.0.1:${address.port}`,
    httpUrl: `http://127.0.0.1:${address.port}`,
    async connect(role, token) {
      const query = token ? `&token=${encodeURIComponent(token)}` : '';
      const ws = new WebSocket(`${appUrl(address)}/ws?role=${role}${query}`);
      const client = createClient(ws);
      clients.push(client);
      await new Promise((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      return client;
    },
  };
}

function appUrl(address) {
  return `ws://127.0.0.1:${address.port}`;
}

function createClient(ws) {
  const messages = [];
  const waiters = [];
  ws.on('message', (data) => {
    const message = JSON.parse(data.toString());
    const index = waiters.findIndex((waiter) => waiter.predicate(message));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(message);
    } else {
      messages.push(message);
    }
  });
  return {
    ws,
    next(predicate = () => true, timeout = 2500) {
      const index = messages.findIndex(predicate);
      if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0]);
      return new Promise((resolve, reject) => {
        const waiter = { predicate, resolve, reject, timer: null };
        waiter.timer = setTimeout(() => {
          const indexToRemove = waiters.indexOf(waiter);
          if (indexToRemove >= 0) waiters.splice(indexToRemove, 1);
          reject(new Error('Timed out waiting for WebSocket message'));
        }, timeout);
        waiters.push(waiter);
      });
    },
  };
}

async function pair(phone, controller) {
  const ready = await phone.next((message) => message.type === 'phone_ready');
  controller.ws.send(JSON.stringify({ type: 'pair', pairingCode: ready.pairingCode }));
  const [controllerPaired, phonePaired] = await Promise.all([
    controller.next((message) => message.type === 'paired'),
    phone.next((message) => message.type === 'paired'),
  ]);
  return { ready, controllerPaired, phonePaired };
}

test('serves health and the controller page', async (t) => {
  const { httpUrl } = await makeApp(t);
  const health = await fetch(`${httpUrl}/api/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  const page = await fetch(`${httpUrl}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Phone Control/);
});

test('pairs a phone and relays only an allowed command result', async (t) => {
  const { connect } = await makeApp(t);
  const phone = await connect('phone');
  const controller = await connect('controller');
  const { ready, controllerPaired, phonePaired } = await pair(phone, controller);
  assert.match(ready.pairingCode, /^\d{6}$/);
  assert.equal(controllerPaired.phoneId, phonePaired.phoneId);
  assert.notEqual(controllerPaired.reconnectToken, phonePaired.reconnectToken);

  controller.ws.send(JSON.stringify({
    type: 'command',
    commandId: 'command-1',
    command: { type: 'home', params: {} },
  }));
  const command = await phone.next((message) => message.type === 'command');
  assert.equal(command.commandId, 'command-1');
  assert.equal(command.command.type, 'home');
  phone.ws.send(JSON.stringify({
    type: 'command_result',
    commandId: 'command-1',
    ok: true,
    message: 'done',
  }));
  const result = await controller.next((message) => message.type === 'command_result');
  assert.equal(result.commandId, 'command-1');
  assert.equal(result.ok, true);
});

test('restores paired sessions with their reconnect tokens', async (t) => {
  const { connect } = await makeApp(t);
  let phone = await connect('phone');
  let controller = await connect('controller');
  const { controllerPaired, phonePaired } = await pair(phone, controller);

  const phoneClosed = new Promise((resolve) => phone.ws.once('close', resolve));
  phone.ws.close();
  await phoneClosed;
  phone = await connect('phone', phonePaired.reconnectToken);
  const phoneReconnected = await phone.next((message) => message.type === 'paired');
  assert.equal(phoneReconnected.phoneId, phonePaired.phoneId);
  assert.equal(phoneReconnected.reconnectToken, phonePaired.reconnectToken);
  const online = await controller.next((message) => message.type === 'phone_status' && message.status === 'online');
  assert.equal(online.status, 'online');

  const controllerClosed = new Promise((resolve) => controller.ws.once('close', resolve));
  controller.ws.close();
  await controllerClosed;
  controller = await connect('controller', controllerPaired.reconnectToken);
  const controllerReconnected = await controller.next((message) => message.type === 'paired');
  assert.equal(controllerReconnected.phoneId, phonePaired.phoneId);
  assert.equal(controllerReconnected.reconnectToken, controllerPaired.reconnectToken);
});

test('rejects unsupported commands and revokes both sessions', async (t) => {
  const { connect, httpUrl } = await makeApp(t);
  const phone = await connect('phone');
  const controller = await connect('controller');
  const { controllerPaired, phonePaired } = await pair(phone, controller);

  controller.ws.send(JSON.stringify({
    type: 'command',
    command: { type: 'shell', params: { command: 'rm -rf /' } },
  }));
  const error = await controller.next((message) => message.type === 'error');
  assert.match(error.message, /Unsupported command/);

  const response = await fetch(`${httpUrl}/api/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      phoneId: phonePaired.phoneId,
      token: phonePaired.reconnectToken,
    }),
  });
  assert.equal(response.status, 200);
  const revoked = await response.json();
  const unpaired = await controller.next((message) => message.type === 'unpaired');
  assert.equal(unpaired.reason, 'revoked_by_phone');
  const newCode = await phone.next((message) => message.type === 'phone_ready');
  assert.notEqual(newCode.pairingCode, undefined);
  assert.equal(revoked.pairingCode, newCode.pairingCode);
  assert.equal(controllerPaired.phoneId, phonePaired.phoneId);
});
