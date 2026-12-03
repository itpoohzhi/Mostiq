// Core-клиент (loopback-only), SSE-подписка и типизированные IPC-хендлеры.
import fs from 'node:fs';
import {
  API_PREFIX,
  CORE_HOST,
  SEND_CONSENT_HEADER,
  coreBaseUrl,
  handleSetStatus,
  isLoopbackUrl,
  parseSafeExternalUrl,
  readApiToken,
  sanitizeApiRequest,
  signSendConsent,
} from './security.mjs';
import { registerReactionIpc } from './ipc-reactions.mjs';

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
  mmConfirmSend: 'mm:confirm-send',
  mmReaction: 'mm:reaction',
  setMyStatus: 'mostiq:set-status',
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

// Только доверенные поля из prepare (SQLite ядра) — метки рендерера не показываются (AD-001).
function sendPreviewDialogOptions(preview) {
  const shaShort = preview.text_sha256 ? preview.text_sha256.slice(0, 12) : '—';
  const lenLine = preview.text_truncated
    ? `Показаны первые ${preview.text_preview.length} из ${preview.text_length} символов`
    : `Длина: ${preview.text_length || preview.text_preview.length} символов`;
  return {
    type: 'question',
    buttons: ['Отмена', 'Отправить'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Отправка в Mattermost',
    message: `Отправить сообщение в «${preview.channel_name}»?`,
    detail: `Получатель: ${preview.recipient_label}\n${lenLine} · sha256: ${shaShort}\n\n${preview.text_preview}`,
  };
}

function previewOf(raw) {
  const fields = {};
  for (const key of ['confirm_token', 'channel_id', 'root_id', 'channel_name', 'recipient_label', 'text_preview', 'text_sha256']) {
    fields[key] = typeof raw?.[key] === 'string' ? raw[key] : '';
  }
  fields.text_length = Number.isFinite(Number(raw?.text_length)) ? Number(raw.text_length) : fields.text_preview.length;
  fields.text_truncated = Boolean(raw?.text_truncated);
  return fields;
}

// AD-001: prepare у core -> нативный диалог по доверенным полям -> HMAC только после «Отправить» -> send.
// confirmSendDialog инъектируется юнит-тестами; по умолчанию Electron dialog.showMessageBox.
async function confirmSendViaCore({ client, confirmSendDialog, sendIpcSecret, env }, payload) {
  const threadId = String(payload.thread_id ?? '').trim();
  const channelId = String(payload.channel_id ?? '').trim();
  const text = String(payload.text ?? '');
  if ((!threadId && !channelId) || !text.trim()) return { ok: false, error_code: 'MM_SEND_INVALID_PAYLOAD' };
  const prepBody = threadId
    ? { thread_id: threadId, text }
    : { channel_id: channelId, ...(payload.root_id ? { root_id: String(payload.root_id).trim() } : {}), text };
  const preview = previewOf(await client.request('/mm/send/prepare', { method: 'POST', body: prepBody }));
  const decision = await confirmSendDialog(sendPreviewDialogOptions(preview));
  const response = decision && typeof decision === 'object' ? decision.response : decision;
  if (response !== 1) return { cancelled: true };
  const secret = String((typeof sendIpcSecret === 'string' && sendIpcSecret.trim()) || env.MM_SEND_IPC_SECRET || '').trim();
  if (!secret) return { ok: false, error_code: 'MM_SEND_IPC_REQUIRED' };
  const consent = signSendConsent(secret, preview);
  const sendPath = threadId ? `/threads/${encodeURIComponent(threadId)}/send` : `/channels/${encodeURIComponent(channelId)}/send`;
  const sent = await client.request(sendPath, {
    method: 'POST',
    headers: { [SEND_CONSENT_HEADER]: consent },
    body: { confirm_token: preview.confirm_token, confirmed: true, text, root_id: preview.root_id },
  });
  return { ok: true, ...(sent && typeof sent === 'object' ? sent : {}) };
}

export function registerIpc({
  ipcMain, shell, client, port, track, dataDir, getStatus, getAppInfo, showNotificationToast, isTrustedSender, openMmAuth, clearMmAuth,
  confirmSendDialog = (options) => import('electron').then(({ dialog }) => dialog.showMessageBox(options)),
  sendIpcSecret = '', env = process.env,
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
  handle(CHANNELS.mmConfirmSend, (payload) => confirmSendViaCore({ client, confirmSendDialog, sendIpcSecret, env }, payload));
  handle(CHANNELS.setMyStatus, (payload) => handleSetStatus({
    status: payload.status,
    client,
    confirmSendDialog,
    secret: () => (typeof sendIpcSecret === 'string' && sendIpcSecret.trim()) || env.MM_SEND_IPC_SECRET,
  }));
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
