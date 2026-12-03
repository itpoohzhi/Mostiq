// Electron Main: тонкий оркестратор (окна → windows.mjs, тосты → toast.mjs, IPC/SSE → ipc.mjs).
import { app, BrowserWindow, ipcMain, Menu, session, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CORE_HOST,
  DEFAULT_CORE_PORT,
  coreBaseUrl,
  resolveDataDir,
  assertLocalDataDir,
  buildCoreEnv,
  isAllowedNavigation,
} from './security.mjs';
import { createCoreSupervisor } from './core-process.mjs';
import { hardenSession, createMainWindow } from './windows.mjs';
import { clearMmPartitionSession, openMmAuthWindow, syncPartitionTokenToCore } from './mm-auth.mjs';
import { showNotificationToast, shouldNotify, disposeToast } from './toast.mjs';
import {
  CHANNELS,
  createCoreClient,
  createEventStream,
  parseEventFrame,
  registerIpc,
} from './ipc.mjs';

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
let supervisor = null;
let healthTimer = null;

const client = createCoreClient({ port, dataDir });
const stream = createEventStream({
  baseUrl: coreBaseUrl(port),
  getToken: client.getToken,
  onEvent: handleCoreEvent,
  onOpen: () => { if (supervisor) supervisor.markReady(); },
});

const SAFE_NAV_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function isSafeNavId(value) {
  return typeof value === 'string' && SAFE_NAV_ID.test(value);
}

export function handleToastNavigate(target, win = mainWindow) {
  if (!target || typeof target !== 'object' || target.kind !== 'thread') return false;
  if (!isSafeNavId(target.thread_id)) return false;
  if (!win || win.isDestroyed?.()) return false;
  const channelId = isSafeNavId(target.channel_id) ? target.channel_id : '';
  if (win.isMinimized?.()) win.restore();
  win.show();
  win.focus();
  win.webContents.send(CHANNELS.event, {
    type: 'ui.navigate_thread',
    thread_id: target.thread_id,
    channel_id: channelId,
    ...(isSafeNavId(target.post_id) ? { post_id: target.post_id } : {}),
  });
  return true;
}

export function handleCoreEvent(frame, deps = {}) {
  const payload = parseEventFrame(frame);
  if (!payload) return;
  const getWin = 'win' in deps ? () => deps.win : () => mainWindow;
  const win = getWin();
  if (win && !win.isDestroyed()) win.webContents.send(CHANNELS.event, payload);
  if (payload.type === 'notification.created' && shouldNotify(payload)) {
    showNotificationToast(payload, {
      onClick: (target) => handleToastNavigate(target, getWin()),
    });
  }
}

function getStatus() {
  return supervisor
    ? supervisor.status()
    : { state: 'stopped', pid: null, restarts: 0, lastError: null };
}

function getAppInfo() {
  return {
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
    track,
  };
}

function isTrustedSender(event) {
  const frameUrl = event && event.senderFrame && typeof event.senderFrame.url === 'string' ? event.senderFrame.url : '';
  if (!frameUrl) return false;
  return isAllowedNavigation(frameUrl, { devServerUrl, appRoot });
}

async function pollHealth(attempt = 0) {
  try {
    if (await client.request('/health')) {
      if (supervisor) supervisor.markReady();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(CHANNELS.event, { type: 'core.ready' });
      }
      stream.start();
      client.request('/mm/session').then((s) => {
        if (s && s.mm_url && !s.has_session) {
          const ses = session.fromPartition('persist:mm-auth');
          syncPartitionTokenToCore(ses, s.mm_url, client).then((saved) => {
            if (saved && saved.has_session && mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send(CHANNELS.event, { type: 'mm.session.updated', ...saved });
            }
          }).catch(() => {});
        }
      }).catch(() => {});
      return;
    }
  } catch {
    // Core ещё поднимается — продолжаем опрос
  }
  if (attempt < 120) healthTimer = setTimeout(() => pollHealth(attempt + 1), 500);
}

function startCore(coreEnv) {
  fs.mkdirSync(dataDir, { recursive: true });
  const env = coreEnv || buildCoreEnv({ dataDir, port, track, baseEnv: process.env, token: client.getToken() });
  supervisor = createCoreSupervisor({
    entry: coreEntry,
    env,
    cwd: path.resolve(appRoot, '../..'),
    log: (tag, message) => console.log(tag, message),
  });
  supervisor.start();
  pollHealth(0);
}

function openMainWindow() {
  mainWindow = createMainWindow({
    appRoot,
    preloadPath,
    devServerUrl,
    onClosed: () => { mainWindow = null; },
  });
}

function bootstrap() {
  if (process.platform === 'darwin' && Menu?.buildFromTemplate) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }]));
  }
  const allowedPorts = [port];
  if (devServerUrl) {
    try {
      const devPort = Number(new URL(devServerUrl).port);
      if (devPort) allowedPorts.push(devPort);
    } catch {
      // игнорируем некорректный devServerUrl
    }
  }
  hardenSession(undefined, { allowedPorts });
  // Единый эфемерный MM_SEND_IPC_SECRET разделяется между Main IPC и дочерним Core.
  const coreEnv = buildCoreEnv({ dataDir, port, track, baseEnv: process.env, token: client.getToken() });
  registerIpc({
    ipcMain,
    shell,
    client,
    port,
    track,
    dataDir,
    getStatus,
    getAppInfo,
    showNotificationToast,
    isTrustedSender,
    sendIpcSecret: coreEnv.MM_SEND_IPC_SECRET,
    openMmAuth: (mmUrl) => openMmAuthWindow({
      mmUrl,
      BrowserWindow,
      session,
      client,
      onUpdated: (saved) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(CHANNELS.event, { type: 'mm.session.updated', ...saved });
          mainWindow.show();
          mainWindow.focus();
        }
      },
      onSynced: (synced) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(CHANNELS.event, {
            type: 'mm.synced',
            title: 'Mattermost синхронизирован',
            body: `Каналов: ${synced?.channels_synced ?? 0}, постов: ${synced?.posts_synced ?? 0}`,
          });
        }
      },
      onCancelled: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(CHANNELS.event, { type: 'mm.auth.cancelled' });
        }
      },
    }),
    clearMmAuth: (mmUrl) => clearMmPartitionSession(session, mmUrl),
  });
  startCore(coreEnv);
  openMainWindow();
  app.on('activate', () => { if (!mainWindow) openMainWindow(); });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(bootstrap);
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => {
    stream.stop();
    if (healthTimer) clearTimeout(healthTimer);
    disposeToast();
    if (supervisor) supervisor.stop();
  });
}

export { CORE_HOST };
