// Единственный мост в рендерер: узкий API, никакого сырого ipcRenderer/Node.
const { contextBridge, ipcRenderer } = require('electron');

const REQUEST_CHANNEL = 'mm:request';
const STATUS_CHANNEL = 'mm:status';
const TOAST_CHANNEL = 'mm:toast';
const EVENT_CHANNEL = 'mm:event';

function normalizeInit(init) {
  const source = init && typeof init === 'object' ? init : {};
  return {
    method: typeof source.method === 'string' ? source.method : 'GET',
    body: source.body === undefined ? null : source.body,
  };
}

contextBridge.exposeInMainWorld('mmApi', {
  request(path, init) {
    const payload = { path: String(path || ''), ...normalizeInit(init) };
    return ipcRenderer.invoke(REQUEST_CHANNEL, payload);
  },
  status() {
    return ipcRenderer.invoke(STATUS_CHANNEL);
  },
  toast(payload) {
    const safe = {
      title: String((payload && payload.title) || 'Mostiq'),
      body: String((payload && payload.body) || ''),
    };
    return ipcRenderer.invoke(TOAST_CHANNEL, safe);
  },
  onEvent(callback) {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on(EVENT_CHANNEL, listener);
    return () => ipcRenderer.removeListener(EVENT_CHANNEL, listener);
  },
});
