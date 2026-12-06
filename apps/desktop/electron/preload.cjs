// Единственный мост в рендерер: узкий типизированный API, никакого сырого ipcRenderer/Node/токенов.
const { contextBridge, ipcRenderer } = require('electron');

const CH = Object.freeze({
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

// requestId отменяемого запроса (UX-v20 REQ-02): только безопасный формат, иначе поле отбрасывается.
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
function safeRequestId(value) {
  return typeof value === 'string' && REQUEST_ID_RE.test(value) ? value : '';
}

function normalizeInit(init) {
  const source = init && typeof init === 'object' ? init : {};
  const requestId = safeRequestId(source.requestId);
  return {
    method: typeof source.method === 'string' ? source.method : 'GET',
    body: source.body === undefined ? null : source.body,
    ...(requestId ? { requestId } : {}),
  };
}

function subscribe(callback) {
  if (typeof callback !== 'function') return () => {};
  // Обёртка скрывает IpcRendererEvent (и sender) от кода рендерера.
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(CH.event, listener);
  return () => ipcRenderer.removeListener(CH.event, listener);
}

// AD-001: в Main уходят только идентификаторы цели и текст; доверенные метки канала/получателя
// вычисляет ядро по SQLite (POST /mm/send/prepare), секреты рендереру недоступны.
function sendPayload(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  const threadId = String(source.thread_id || '').slice(0, 128);
  const replyToPostId = String(source.reply_to_post_id || '').slice(0, 128);
  const text = String(source.text || '').slice(0, 16000);
  if (threadId) {
    return { thread_id: threadId, ...(replyToPostId ? { reply_to_post_id: replyToPostId } : {}), text };
  }
  const channelId = String(source.channel_id || '').slice(0, 128);
  const rootId = String(source.root_id || '').slice(0, 128);
  return {
    ...(channelId ? { channel_id: channelId } : {}),
    ...(rootId ? { root_id: rootId } : {}),
    ...(replyToPostId ? { reply_to_post_id: replyToPostId } : {}),
    text,
  };
}

function reactionPayload(payload) {
  const source = payload && typeof payload === 'object' ? payload : {};
  return {
    postId: String(source.postId ?? source.post_id ?? '').slice(0, 64),
    emojiName: String(source.emojiName ?? source.emoji_name ?? '').slice(0, 64),
    action: source.action === 'add' || source.action === 'remove' ? source.action : '',
  };
}

function safeToast(payload) {
  return {
    title: String((payload && payload.title) || 'Mostiq').slice(0, 120),
    body: String((payload && payload.body) || '').slice(0, 400),
  };
}

function customStatusPayload(p) {
  const s = p && typeof p === 'object' ? p : {};
  return {
    text: String(s.text ?? '').slice(0, 100), emoji: String(s.emoji ?? '').slice(0, 64),
    ...(s.duration ? { duration: String(s.duration).slice(0, 32) } : {}),
    ...(s.expires_at ? { expires_at: s.expires_at } : {}), clear: Boolean(s.clear),
  };
}
function sidebarPayload(p) {
  const s = p && typeof p === 'object' ? p : {};
  return {
    channelId: String(s.channelId ?? s.channel_id ?? '').slice(0, 64), teamId: String(s.teamId ?? s.team_id ?? '').slice(0, 64),
    ...(s.favorite !== undefined ? { favorite: Boolean(s.favorite) } : {}),
    ...(s.categoryId !== undefined || s.category_id !== undefined ? { categoryId: String(s.categoryId ?? s.category_id ?? '').slice(0, 64) } : {}),
    ...(s.displayName !== undefined || s.display_name !== undefined ? { displayName: String(s.displayName ?? s.display_name ?? '').slice(0, 64) } : {}),
  };
}

// Новый API: window.mostiq.
contextBridge.exposeInMainWorld('mostiq', {
  getCoreConfig() {
    return ipcRenderer.invoke(CH.config); // baseUrl/port/track — без токена
  },
  openExternalSafe(url) {
    return ipcRenderer.invoke(CH.external, { url: String(url || '').slice(0, 2048) });
  },
  getAppInfo() {
    return ipcRenderer.invoke(CH.info);
  },
  notifyTest(options) {
    const playSound = Boolean(options && options.playSound === true);
    return ipcRenderer.invoke(CH.notifyTest, { playSound });
  },
  mmAuthLogin(mmUrl) {
    return ipcRenderer.invoke(CH.mmAuthLogin, { mmUrl: String(mmUrl || '').slice(0, 1024) });
  },
  mmAuthLogout(mmUrl) {
    return ipcRenderer.invoke(CH.mmAuthLogout, { mmUrl: String(mmUrl || '').slice(0, 1024) });
  },
  mmConfirmSend(payload) {
    return ipcRenderer.invoke(CH.mmConfirmSend, sendPayload(payload));
  },
  mmReaction(payload) {
    return ipcRenderer.invoke(CH.mmReaction, reactionPayload(payload));
  },
  setMyStatus(status, options) {
    const dndEnd = options && typeof options === 'object' ? Number(options.dnd_end_time) : 0;
    return ipcRenderer.invoke(CH.setMyStatus, { status, ...(Number.isFinite(dndEnd) && dndEnd > 0 ? { dnd_end_time: Math.trunc(dndEnd) } : {}) });
  },
  setCustomStatus(payload) { return ipcRenderer.invoke(CH.setCustomStatus, customStatusPayload(payload)); },
  toggleFavorite(payload) { return ipcRenderer.invoke(CH.toggleFavorite, sidebarPayload({ ...payload, favorite: Boolean(payload?.favorite) })); },
  moveChannelCategory(payload) { return ipcRenderer.invoke(CH.moveChannelCategory, sidebarPayload(payload)); },
  onCoreEvent: subscribe,
});

// Тонкий алиас desktopApi.openExternal к единому каналу mm:open-external.
contextBridge.exposeInMainWorld('desktopApi', {
  openExternal(url) {
    return ipcRenderer.invoke(CH.external, { url: String(url || '').slice(0, 2048) });
  },
});

// Обратная совместимость с текущим рендерером: window.mmApi (прокси запросов идёт через main).
contextBridge.exposeInMainWorld('mmApi', {
  request(path, init) {
    return ipcRenderer.invoke(CH.request, { path: String(path || ''), ...normalizeInit(init) });
  },
  requestBinary(path) {
    return ipcRenderer.invoke(CH.requestBinary, { path: String(path || '') });
  },
  // Отмена ранее начатого request(path, { requestId }): Main прерывает fetch к Core (а Core — LLM-вызов).
  cancelRequest(requestId) {
    return ipcRenderer.invoke(CH.cancelRequest, { requestId: safeRequestId(requestId) });
  },
  status() {
    return ipcRenderer.invoke(CH.status);
  },
  toast(payload) {
    return ipcRenderer.invoke(CH.toast, safeToast(payload));
  },
  onEvent: subscribe,
});

const updateSubscription = (channel, listener) => {
  if (typeof listener !== 'function') throw new TypeError('Требуется обработчик');
  const handler = (_event, payload) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};
contextBridge.exposeInMainWorld('mostiqDesktop', Object.freeze({
  checkUpdate: (opts) => (opts && typeof opts === 'object' && typeof opts.manual === 'boolean'
    ? ipcRenderer.invoke('update:check', { manual: opts.manual })
    : ipcRenderer.invoke('update:check')),
  downloadUpdate: () => ipcRenderer.invoke('update:download'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  setGitlabToken: (payload) => {
    if (!payload || typeof payload !== 'object' ||
      !(typeof payload.token === 'string' || payload.fromGlab === true)) return Promise.reject(new TypeError('Некорректный токен'));
    return ipcRenderer.invoke('update:set-token', payload.fromGlab === true ? { fromGlab: true } : { token: payload.token });
  },
  getCustomMenus: () => ipcRenderer.invoke('customMenus:get'),
  onOpenCustomMenus: (fn) => updateSubscription('customMenus:open', fn),
  saveCustomMenus: (config) => ipcRenderer.invoke('customMenus:save', config),
  onUpdateStatus: (listener) => updateSubscription('update:status', listener),
  onUpdateProgress: (listener) => updateSubscription('update:progress', listener),
  onUpdateReady: (listener) => updateSubscription('update:ready', listener),
}));
