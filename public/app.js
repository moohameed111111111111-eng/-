const $ = (id) => document.getElementById(id);
const state = {
  socket: null,
  phoneId: null,
  paired: false,
  reconnectTimer: null,
};

const storageKey = 'phone-control-controller-token';

function socketUrl() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = localStorage.getItem(storageKey);
  const query = token ? `&token=${encodeURIComponent(token)}` : '';
  return `${protocol}//${location.host}/ws?role=controller${query}`;
}

function setConnection(online) {
  $('connectionBadge').classList.toggle('online', online);
  $('connectionBadge').classList.toggle('offline', !online);
  $('connectionText').textContent = online ? 'متصل بالخادم' : 'غير متصل';
}

function setPhoneStatus(status) {
  const online = status === 'online';
  $('phoneStatus').textContent = online ? 'متصل' : state.paired ? 'غير متصل' : 'لم يقترن';
  $('phoneStatus').classList.toggle('online', online);
}

function renderPairing() {
  state.paired = false;
  state.phoneId = null;
  $('phoneId').textContent = '—';
  $('revokeButton').classList.add('hidden');
  $('pairCard').classList.remove('hidden');
  setPhoneStatus('offline');
}

function renderPaired(phoneId) {
  state.paired = true;
  state.phoneId = phoneId;
  $('phoneId').textContent = phoneId;
  $('revokeButton').classList.remove('hidden');
  $('pairCard').classList.add('hidden');
  setPhoneStatus('online');
}

function log(message, kind = '') {
  const empty = $('log').querySelector('.muted');
  if (empty) empty.remove();
  const line = document.createElement('p');
  if (kind) line.className = kind;
  line.textContent = `${new Date().toLocaleTimeString('ar')} · ${message}`;
  $('log').prepend(line);
}

function send(message) {
  if (!state.socket || state.socket.readyState !== WebSocket.OPEN) {
    log('الخادم غير متصل. انتظر إعادة الاتصال.', 'error');
    return false;
  }
  state.socket.send(JSON.stringify(message));
  return true;
}

function command(type, params = {}) {
  const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  if (send({ type: 'command', commandId: id, command: { type, params } })) {
    log(`جارٍ إرسال الأمر: ${type}`);
  }
}

function connect() {
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  if (state.socket && (state.socket.readyState === WebSocket.OPEN || state.socket.readyState === WebSocket.CONNECTING)) return;
  setConnection(false);
  const socket = new WebSocket(socketUrl());
  state.socket = socket;

  socket.addEventListener('open', () => {
    setConnection(true);
  });

  socket.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    switch (message.type) {
      case 'paired':
        localStorage.setItem(storageKey, message.reconnectToken);
        renderPaired(message.phoneId);
        setPhoneStatus(message.phoneStatus || 'online');
        log('تم اقتران الهاتف بنجاح.', 'success');
        break;
      case 'phone_status':
        setPhoneStatus(message.status);
        break;
      case 'command_result':
        log(message.ok ? `تم تنفيذ الأمر (${message.commandId})` : `فشل الأمر: ${message.message || 'خطأ غير معروف'}`, message.ok ? 'success' : 'error');
        break;
      case 'unpaired':
        localStorage.removeItem(storageKey);
        renderPairing();
        log('أُلغي الاقتران. يمكنك اقتران الهاتف برمز جديد.', 'error');
        break;
      case 'error':
        log(message.message, 'error');
        break;
      default:
        break;
    }
  });

  socket.addEventListener('close', () => {
    const isCurrentSocket = state.socket === socket;
    if (isCurrentSocket) state.socket = null;
    setConnection(false);
    setPhoneStatus('offline');
    if (isCurrentSocket && !state.reconnectTimer) {
      state.reconnectTimer = setTimeout(() => {
        state.reconnectTimer = null;
        connect();
      }, 2000);
    }
  });
  socket.addEventListener('error', () => socket.close());
}

$('pairButton').addEventListener('click', () => {
  const code = $('pairingCode').value.trim();
  if (!/^\d{6}$/.test(code)) {
    log('أدخل رمز اقتران من 6 أرقام.', 'error');
    return;
  }
  send({ type: 'pair', pairingCode: code });
});

$('pairingCode').addEventListener('input', (event) => {
  event.target.value = event.target.value.replace(/\D/g, '').slice(0, 6);
});

document.querySelectorAll('[data-command]').forEach((button) => {
  button.addEventListener('click', () => command(button.dataset.command));
});

$('clickButton').addEventListener('click', () => {
  const text = $('clickText').value.trim();
  if (!text) return log('أدخل نص العنصر أولًا.', 'error');
  command('click', { text });
});

$('clickAtButton').addEventListener('click', () => {
  if ($('clickX').value === '' || $('clickY').value === '') {
    return log('أدخل إحداثيّين صالحين.', 'error');
  }
  const x = Number($('clickX').value);
  const y = Number($('clickY').value);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
    return log('أدخل إحداثيّين صالحين.', 'error');
  }
  command('click_at', { x, y });
});

$('typeButton').addEventListener('click', () => {
  const text = $('typeText').value;
  if (!text) return log('أدخل نصًا للكتابة.', 'error');
  command('type_text', { text });
});

$('revokeButton').addEventListener('click', () => {
  if (confirm('هل تريد إلغاء صلاحية التحكم عن بُعد لهذا الهاتف؟')) {
    send({ type: 'unpair' });
  }
});

$('clearLog').addEventListener('click', () => {
  $('log').replaceChildren();
  const placeholder = document.createElement('p');
  placeholder.className = 'muted';
  placeholder.textContent = 'ستظهر نتائج الأوامر هنا.';
  $('log').append(placeholder);
});

renderPairing();
connect();
