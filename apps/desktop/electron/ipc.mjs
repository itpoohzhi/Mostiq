// Core-клиент (loopback-only), SSE-подписка и типизированные IPC-хендлеры.
import fs from 'node:fs';
import {
  API_PREFIX,
  CORE_HOST,
  coreBaseUrl,
  isLoopbackUrl,
  parseSafeExternalUrl,
  readApiToken,
  sanitizeApiRequest,
} from './security.mjs';
import {
  handleMoveChannelCategory,
  handleSetCustomStatus,
  handleSetStatus,
  handleToggleFavorite,
} from './security-sidebar.mjs';
import { registerReactionIpc } from './ipc-reactions.mjs';
import { confirmSendViaCore } from './ipc-send.mjs';
export const CHANNELS = Object.freeze({
  request: 'mm:request',
  requestBinary: 'mm:request-binary',
  status: 'mm:status',
  toast: 'mm:toast',
  event: 'mm:event',
  config: 'mm:core-config',
  external: 'mm:open-external',
  info: 'mm:app-info',
  notifyTest: 'mm:notify-test',
  mmAuthLogin: 'mm:auth-login',
  mmAuthLogout: 'mm:auth-logout',
  mmConfirmSend: 'mm:confirm-send',
  mmReaction: 'mm:reaction',
  setMyStatus: 'mostiq:set-status',
  setCustomStatus: 'mostiq:set-custom-status',
  toggleFavorite: 'mostiq:toggle-favorite',
  moveChannelCategory: 'mostiq:move-channel-category',
  cancelRequest: 'mm:cancel-request',
});

// UX-v20 REQ-02: отменяемые запросы рендерера (requestId → AbortController в Main), не больше 32 активных.
export const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
export const MAX_ACTIVE_REQUESTS = 32;
const validRequestId = (value) => (typeof value === 'string' && REQUEST_ID_RE.test(value) ? value : null);

function isConnRefused(err) {
  return err?.code === 'ECONNREFUSED' || err?.cause?.code === 'ECONNREFUSED';
}

export function createCoreClient({
  port,
  dataDir,
  fsImpl = fs,
  fetchImpl = fetch,
  retryDelaysMs = [150, 250, 400, 600, 800, 1000],
}) {
  const getToken = () => readApiToken(dataDir, fsImpl);
  async function request(pathname, init = {}) {
    const url = `${coreBaseUrl(port)}${API_PREFIX}${pathname}`;
    if (!isLoopbackUrl(url)) throw new Error('Запрещён не-loopback адрес Core');
    const headers = { Accept: 'application/json', ...(init.headers || {}) };
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (init.body != null) headers['Content-Type'] = 'application/json';
    const reqInit = {
      method: init.method || 'GET',
      headers,
      body: init.body != null ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    };
    let res;
    for (let i = 0; ; i += 1) {
      try {
        res = await fetchImpl(url, reqInit);
        break;
      } catch (err) {
        if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') return { ok: false, aborted: true };
        if (!isConnRefused(err) || init.signal?.aborted || i >= retryDelaysMs.length) throw err;
        await new Promise((r) => setTimeout(r, retryDelaysMs[i]));
      }
    }
    if (!res.ok) throw new Error(`Core ${res.status}: ${(await res.text()).slice(0, 400)}`);
    let text;
    try { text = await res.text(); } catch (err) { if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') return { ok: false, aborted: true }; throw err; }
    return text ? JSON.parse(text) : null;
  }
  async function requestBinary(pathname) {
    const url = `${coreBaseUrl(port)}${API_PREFIX}${pathname}`;
    if (!isLoopbackUrl(url)) throw new Error('Запрещён не-loopback адрес Core');
    const headers = {};
    const token = getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetchImpl(url, { method: 'GET', headers });
    if (!res.ok) return { ok: false, status: res.status, contentType: '', base64: '' };
    const contentType = res.headers.get('content-type') || '';
    const buf = Buffer.from(await res.arrayBuffer());
    return { ok: true, status: res.status, contentType, base64: buf.toString('base64') };
  }
  return { getToken, request, requestBinary };
}

// Разбор SSE-буфера (ожидается нормализованный '\n'): готовые кадры + недочитанный хвост.
export function parseSseFrames(buffer) {
  const parts = buffer.split('\n\n');
  const rest = parts.pop() ?? '';
  const frames = [];
  for (const part of parts) {
    let event = '';
    const data = [];
    for (const line of part.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
    if (data.length) frames.push({ event, data: data.join('\n') });
  }
  return { frames, rest };
}

export function parseEventFrame(frame) {
  let payload = null;
  try {
    payload = JSON.parse(frame.data);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const type = typeof payload.type === 'string' && payload.type ? payload.type : frame.event;
  return type ? { ...payload, type } : null;
}

// Подписка на Core SSE `/api/v1/events/stream` с автопереподключением.
export function createEventStream({ baseUrl, getToken, onEvent, onOpen, fetchImpl = fetch, retryMs = 1500 }) {
  let controller = null;
  let timer = null;
  let stopped = true;

  async function run() {
    timer = null;
    controller = new AbortController();
    try {
      const url = `${baseUrl}${API_PREFIX}/events/stream`;
      if (!isLoopbackUrl(url)) throw new Error('Запрещён не-loopback адрес Core');
      const token = getToken();
      const res = await fetchImpl(url, {
        headers: { Accept: 'text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`SSE ${res.status}`);
      if (onOpen) onOpen();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer = (buffer + decoder.decode(value, { stream: true })).replaceAll('\r\n', '\n');
        const parsed = parseSseFrames(buffer);
        buffer = parsed.rest;
        for (const frame of parsed.frames) onEvent(frame);
      }
    } catch {
      // обрыв/ошибка — переподключаемся ниже, если не остановлены
    }
    if (!stopped) timer = setTimeout(run, retryMs);
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      run();
    },
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (controller) controller.abort();
    },
  };
}

export function registerIpc({
  ipcMain, shell, client, port, track, dataDir, getStatus, getAppInfo, showNotificationToast, isTrustedSender, openMmAuth, clearMmAuth,
  confirmSendDialog = (options) => import('electron').then(({ dialog }) => dialog.showMessageBox(options)),
  sendIpcSecret = '', env = process.env,
}) {
  const handle = (channel, fn) => ipcMain.handle(channel, (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Недоверенный отправитель IPC');
    return fn(payload || {}, event);
  });

  // Активные отменяемые запросы: ключ `${webContentsId}:${requestId}` — чужой renderer не отменит чужой запрос.
  const active = new Map();
  const hookedSenders = new WeakSet();
  const activeKey = (event, requestId) => `${event?.sender?.id ?? 0}:${requestId}`;
  const abortSender = (prefix) => {
    for (const [key, ac] of active) if (key.startsWith(prefix)) { ac.abort(); active.delete(key); }
  };
  const trackRequest = (event, requestId) => {
    const key = activeKey(event, requestId);
    if (active.has(key)) throw new Error('Дублирующийся requestId');
    if (active.size >= MAX_ACTIVE_REQUESTS) throw new Error('Слишком много активных запросов');
    const ac = new AbortController();
    active.set(key, ac);
    const sender = event?.sender;
    if (sender && typeof sender.once === 'function' && !hookedSenders.has(sender)) {
      hookedSenders.add(sender);
      sender.once('destroyed', () => { hookedSenders.delete(sender); abortSender(`${sender.id ?? 0}:`); });
    }
    return { key, ac };
  };

  handle(CHANNELS.request, (payload, event) => {
    const request = sanitizeApiRequest(payload);
    const requestId = validRequestId(payload.requestId);
    if (!requestId) return client.request(request.path, { method: request.method, body: request.body });
    const { key, ac } = trackRequest(event, requestId);
    return Promise.resolve(client.request(request.path, { method: request.method, body: request.body, signal: ac.signal }))
      .finally(() => { if (active.get(key) === ac) active.delete(key); });
  });
  handle(CHANNELS.cancelRequest, (payload, event) => {
    const requestId = validRequestId(payload.requestId);
    const ac = requestId ? active.get(activeKey(event, requestId)) : null;
    if (ac) { ac.abort(); active.delete(activeKey(event, requestId)); }
    return { ok: Boolean(ac) };
  });
  handle(CHANNELS.requestBinary, (payload) => {
    const request = sanitizeApiRequest({ ...payload, method: 'GET' });
    return client.requestBinary(request.path);
  });
  handle(CHANNELS.status, () => ({ ...getStatus(), port, host: CORE_HOST, dataDir, track }));
  handle(CHANNELS.config, () => ({
    baseUrl: coreBaseUrl(port), host: CORE_HOST, port, apiPrefix: API_PREFIX, track,
  }));
  handle(CHANNELS.info, () => getAppInfo());
  handle(CHANNELS.toast, (payload) => {
    showNotificationToast({ title: payload.title, body: payload.body });
    return true;
  });
  handle(CHANNELS.notifyTest, (payload) => {
    showNotificationToast({
      title: 'Mostiq',
      body: 'Тестовое уведомление',
      playSound: payload.playSound === true,
    });
    return true;
  });
  handle(CHANNELS.external, async (payload) => {
    const href = parseSafeExternalUrl(payload?.url);
    if (!href) return { ok: false, error_code: 'UNSAFE_EXTERNAL_URL' };
    try {
      await shell.openExternal(href);
      return { ok: true };
    } catch {
      return { ok: false, error_code: 'OPEN_EXTERNAL_FAILED' };
    }
  });
  handle(CHANNELS.mmAuthLogin, (payload) => {
    if (typeof openMmAuth !== 'function') return { ok: false };
    openMmAuth(payload.mmUrl || payload.url || '');
    return { ok: true };
  });
  handle(CHANNELS.mmAuthLogout, async (payload) => {
    if (typeof clearMmAuth !== 'function') return { ok: false };
    await clearMmAuth(payload.mmUrl || payload.url || '');
    return { ok: true };
  });
  handle(CHANNELS.mmConfirmSend, (payload) => confirmSendViaCore({ client, confirmSendDialog, sendIpcSecret, env }, payload));
  const secret = () => (typeof sendIpcSecret === 'string' && sendIpcSecret.trim()) || env.MM_SEND_IPC_SECRET;
  handle(CHANNELS.setMyStatus, (payload) => handleSetStatus({
    status: payload.status,
    dnd_end_time: payload.dnd_end_time,
    client,
    confirmSendDialog,
    secret,
  }));
  handle(CHANNELS.setCustomStatus, (payload) => handleSetCustomStatus({ ...payload, client, confirmSendDialog, secret }));
  handle(CHANNELS.toggleFavorite, (payload) => handleToggleFavorite({ ...payload, client, confirmSendDialog, secret }));
  handle(CHANNELS.moveChannelCategory, (payload) => handleMoveChannelCategory({ ...payload, client, confirmSendDialog, secret }));
  registerReactionIpc(ipcMain, {
    isTrustedSender,
    callCore: async (method, reqPath, body, headers) => {
      try {
        const clean = String(reqPath || '').replace(/^\/api\/v1/, '');
        const data = await client.request(clean, { method, body, headers });
        return { ok: true, data };
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : 'REACTION_CORE_ERROR';
        return { ok: false, data: { error: code }, error: code };
      }
    },
    getSecret: () => String((typeof sendIpcSecret === 'string' && sendIpcSecret.trim()) || env.MM_SEND_IPC_SECRET || '').trim(),
    showConfirm: async (opts) => {
      const dec = await confirmSendDialog(opts);
      const resp = dec && typeof dec === 'object' ? dec.response : dec;
      return resp === 1;
    },
  });
}
