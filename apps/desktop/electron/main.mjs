// Electron Main: жёсткая изоляция рендерера, loopback-only Core, тихие тосты.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  WEB_PREFERENCES,
  CORE_HOST,
  DEFAULT_CORE_PORT,
  coreBaseUrl,
  resolveDataDir,
  assertLocalDataDir,
  buildCoreEnv,
  readApiToken,
  sanitizeApiRequest,
  isAllowedNavigation,
  isLoopbackUrl,
} from './security.mjs';
import { createCoreSupervisor } from './core-process.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const preloadPath = path.join(here, 'preload.cjs');
const devServerUrl = process.env.VITE_DEV_SERVER_URL || '';
const track = process.env.MM_CLIENT_TRACK || 'mostiq';
const port = Number(process.env.MM_CORE_PORT || DEFAULT_CORE_PORT);
const coreEntry = path.resolve(appRoot, '../../packages/mostiq-core/src/index.js');
// Fail-fast: рабочие БД/WAL/кэши/логи/токены только в локальном APFS-каталоге.
const dataDir = assertLocalDataDir(resolveDataDir({ track }));

let mainWindow = null;
let toastWindow = null;
let toastTimer = null;
let supervisor = null;
let eventsAbort = null;

function coreToken() {
  return readApiToken(dataDir, fs);
}

async function coreFetch(pathname, init = {}) {
  const url = `${coreBaseUrl(port)}/api/v1${pathname}`;
  if (!isLoopbackUrl(url)) throw new Error('Запрещён не-loopback адрес Core');
  const headers = { Accept: 'application/json', ...(init.headers || {}) };
  const token = coreToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (init.body != null) headers['Content-Type'] = 'application/json';
  const res = await fetch(url, {
    method: init.method || 'GET',
    headers,
    body: init.body != null ? JSON.stringify(init.body) : undefined,
    signal: init.signal,
  });
  if (!res.ok) throw new Error(`Core ${res.status}: ${(await res.text()).slice(0, 400)}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

function registerIpc() {
  ipcMain.handle('mm:request', async (_event, payload) => {
    const request = sanitizeApiRequest(payload || {});
    return coreFetch(request.path, { method: request.method, body: request.body });
  });
  ipcMain.handle('mm:status', () => ({
    ...(supervisor ? supervisor.status() : { state: 'stopped', pid: null, restarts: 0, lastError: null }),
    port,
    host: CORE_HOST,
    dataDir,
    track,
  }));
  ipcMain.handle('mm:toast', (_event, payload) => {
    showToast(payload);
    return true;
  });
}

function hardenSession() {
  const ses = session.defaultSession;
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // Из рендерера физически невозможен выход за пределы loopback (в т.ч. в MM API).
  ses.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (details, callback) => callback({ cancel: !isLoopbackUrl(details.url) }),
  );
}

function guardContents(contents) {
  contents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, { devServerUrl, appRoot })) event.preventDefault();
  });
  contents.on('will-redirect', (event, url) => {
    if (!isAllowedNavigation(url, { devServerUrl, appRoot })) event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    backgroundColor: '#10131a',
    webPreferences: {
      ...WEB_PREFERENCES,
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: true,
    },
  });
  guardContents(mainWindow.webContents);
  if (devServerUrl) mainWindow.loadURL(devServerUrl);
  else mainWindow.loadFile(path.join(appRoot, 'dist', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
}

function ensureToastWindow() {
  if (toastWindow) return toastWindow;
  toastWindow = new BrowserWindow({
    width: 380,
    height: 132,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    acceptFirstMouse: false,
    hasShadow: false,
    webPreferences: {
      ...WEB_PREFERENCES,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  toastWindow.setAlwaysOnTop(true, 'screen-saver');
  toastWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  guardContents(toastWindow.webContents);
  toastWindow.loadURL('about:blank');
  toastWindow.on('closed', () => { toastWindow = null; });
  return toastWindow;
}

function toastScript(payload) {
  const data = JSON.stringify({
    title: String((payload && payload.title) || 'Mostiq'),
    body: String((payload && payload.body) || ''),
  });
  return `(() => { const p = ${data};
    document.body.style.cssText = 'margin:0;font:13px -apple-system,system-ui,sans-serif;background:rgba(20,24,33,.94);color:#e8ecf5;border-radius:12px;padding:12px 14px;overflow:hidden';
    const t = document.createElement('div'); t.style.cssText = 'font-weight:600;margin-bottom:4px'; t.textContent = p.title;
    const b = document.createElement('div'); b.textContent = p.body;
    document.body.replaceChildren(t, b); })()`;
}

async function showToast(payload) {
  const win = ensureToastWindow();
  if (win.webContents.isLoading()) {
    await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
  }
  try {
    await win.webContents.executeJavaScript(toastScript(payload), true);
  } catch {
    // окно могло быть уничтожено во время рендера тоста
  }
  // Тихий показ: без активации приложения и без каких-либо звуков.
  if (!win.isVisible()) win.showInactive();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (toastWindow) toastWindow.hide(); }, 6000);
}

function handleEvent(raw) {
  let payload = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    return;
  }
  if (mainWindow) mainWindow.webContents.send('mm:event', payload);
  if (payload && payload.type === 'notification' && payload.priority === 'high') {
    showToast(payload);
  }
}

function drainEvents(buffer) {
  const chunks = buffer.split('\n\n');
  const rest = chunks.pop() ?? '';
  for (const chunk of chunks) {
    const line = chunk.split('\n').find((item) => item.startsWith('data:'));
    if (line) handleEvent(line.slice(5).trim());
  }
  return rest;
}

async function subscribeEvents() {
  eventsAbort = new AbortController();
  const token = coreToken();
  try {
    const res = await fetch(`${coreBaseUrl(port)}/api/v1/events/stream`, {
      headers: { Accept: 'text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: eventsAbort.signal,
    });
    if (!res.ok || !res.body) throw new Error(`SSE ${res.status}`);
    if (supervisor) supervisor.markReady();
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = drainEvents(buffer);
    }
  } catch {
    if (eventsAbort && !eventsAbort.signal.aborted) setTimeout(subscribeEvents, 1500);
  }
}

async function waitForHealth(attempt) {
  try {
    const health = await coreFetch('/health');
    if (health) {
      if (supervisor) supervisor.markReady();
      subscribeEvents();
      return;
    }
  } catch {
    // Core ещё поднимается — продолжаем опрос
  }
  if (attempt < 120) setTimeout(() => waitForHealth(attempt + 1), 500);
}

function startCore() {
  fs.mkdirSync(dataDir, { recursive: true });
  const env = buildCoreEnv({ dataDir, port, track, baseEnv: process.env, token: coreToken() });
  supervisor = createCoreSupervisor({
    entry: coreEntry,
    env,
    cwd: path.resolve(appRoot, '../..'),
    log: (tag, message) => console.log(tag, message),
  });
  supervisor.start();
  waitForHealth(0);
}

function bootstrap() {
  hardenSession();
  registerIpc();
  startCore();
  createMainWindow();
  app.on('activate', () => { if (!mainWindow) createMainWindow(); });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (mainWindow) mainWindow.show(); });
  app.whenReady().then(bootstrap);
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => {
    if (eventsAbort) eventsAbort.abort();
    if (toastTimer) clearTimeout(toastTimer);
    if (supervisor) supervisor.stop();
  });
}
