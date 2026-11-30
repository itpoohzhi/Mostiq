// Окна и политика сессии: жёсткая изоляция рендерера, loopback-only сеть.
import { BrowserWindow, session } from 'electron';
import path from 'node:path';
import {
  WEB_PREFERENCES,
  DEFAULT_CORE_PORT,
  REQUEST_FILTER_URLS,
  createBeforeRequestHandler,
  isAllowedNavigation,
} from './security.mjs';

export function hardenSession(ses = session.defaultSession, { allowedPorts = [DEFAULT_CORE_PORT] } = {}) {
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // Из рендерера физически невозможен выход за пределы разрешённых loopback-портов.
  ses.webRequest.onBeforeRequest(
    { urls: REQUEST_FILTER_URLS },
    createBeforeRequestHandler({ allowedPorts }),
  );
}

// Пустая политика ({}) запрещает любую навигацию; программный loadURL это не затрагивает.
export function guardContents(contents, policy = {}) {
  const guard = (event, url) => {
    if (!isAllowedNavigation(url, policy)) event.preventDefault();
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', (event) => event.preventDefault());
}

export function createMainWindow({ appRoot, preloadPath, devServerUrl = '', onClosed }) {
  const win = new BrowserWindow({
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
  guardContents(win.webContents, { devServerUrl, appRoot });
  if (devServerUrl) win.loadURL(devServerUrl);
  else win.loadFile(path.join(appRoot, 'dist', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (typeof onClosed === 'function') onClosed();
  });
  return win;
}
