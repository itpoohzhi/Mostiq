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

export const CHANNELS = Object.freeze({
  request: 'mm:request',
  status: 'mm:status',
  toast: 'mm:toast',
  event: 'mm:event',
  config: 'mm:core-config',
  external: 'mm:open-external',
  info: 'mm:app-info',
  notifyTest: 'mm:notify-test',
  mmAuthLogin: 'mm:auth-login',
  mmAuthLogout: 'mm:auth-logout',
});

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
        if (!isConnRefused(err) || init.signal?.aborted || i >= retryDelaysMs.length) throw err;
        await new Promise((r) => setTimeout(r, retryDelaysMs[i]));
      }
    }
    if (!res.ok) throw new Error(`Core ${res.status}: ${(await res.text()).slice(0, 400)}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
  return { getToken, request };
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
}) {
  const handle = (channel, fn) => ipcMain.handle(channel, (event, payload) => {
    if (!isTrustedSender(event)) throw new Error('Недоверенный отправитель IPC');
    return fn(payload || {});
  });

  handle(CHANNELS.request, (payload) => {
    const request = sanitizeApiRequest(payload);
    return client.request(request.path, { method: request.method, body: request.body });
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
}
