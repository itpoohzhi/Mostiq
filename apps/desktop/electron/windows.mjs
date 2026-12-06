// Окна и политика сессии: жёсткая изоляция рендерера, loopback-only сеть.
import { BrowserWindow, Menu, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  WEB_PREFERENCES,
  DEFAULT_CORE_PORT,
  REQUEST_FILTER_URLS,
  createBeforeRequestHandler,
  isAllowedNavigation,
} from './security.mjs';
import { resolveAppPaths } from './paths.mjs';
import { buildContextMenuTemplate, sanitizeSelectionText } from './context-menu.mjs';
import { resolveAppIconPath } from './app-icon-path.mjs';

// Реэкспорт для обратной совместимости: main.mjs и тесты берут путь к иконке отсюда.
export { resolveAppIconPath };
export const DISPLAY_WINDOW_TITLE = 'GIGA MostIQ — МостИк';

export function hardenSession(ses = session.defaultSession, { allowedPorts = [DEFAULT_CORE_PORT], distDir } = {}) {
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  // Из рендерера физически невозможен выход за пределы разрешённых loopback-портов.
  ses.webRequest.onBeforeRequest(
    { urls: REQUEST_FILTER_URLS },
    createBeforeRequestHandler({ allowedPorts, distDir }),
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

export function enableEditShortcuts(contents) {
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.meta || input.control) || input.alt) return;
    const map = { KeyV: 'paste', KeyC: 'copy', KeyX: 'cut', KeyA: 'selectAll' };
    const action = map[input.code] || (input.code === 'KeyZ' ? (input.shift ? 'redo' : 'undo') : null);
    if (action && typeof contents[action] === 'function') {
      contents[action]();
      event.preventDefault();
    }
  });
}

// REQ-04: «Цитировать» уходит в рендерер как ui.quote_selection (Markdown собирает композер).
function attachContextMenu(win) {
  win.webContents.on('context-menu', (_e, params) => {
    const selectionText = sanitizeSelectionText(params?.selectionText);
    const isEditable = Boolean(params?.isEditable);
    if (!isEditable && !selectionText) return;
    const template = buildContextMenuTemplate({
      selectionText,
      isEditable,
      editFlags: params?.editFlags,
      onQuote: (text) => win.webContents.send('mm:event', { type: 'ui.quote_selection', text, nonce: Date.now() }),
    });
    if (!template.length) return;
    Menu.buildFromTemplate(template).popup({ window: win });
  });
}

export function createMainWindow({ appRoot, preloadPath, devServerUrl = '', appPaths = resolveAppPaths({ isPackaged: false, electronDir: path.join(appRoot, 'electron') }), onClosed }) {
  const headlessSmoke = process.env.MOSTIQ_HEADLESS_SMOKE === '1';
  const win = new BrowserWindow({
    title: DISPLAY_WINDOW_TITLE,
    width: 1280,
    height: 860,
    show: false,
    ...(headlessSmoke ? { paintWhenInitiallyHidden: true } : {}),
    ...(!headlessSmoke && fs.existsSync(resolveAppIconPath(appRoot)) ? { icon: resolveAppIconPath(appRoot) } : {}),
    backgroundColor: '#ffffff',
    webPreferences: {
      ...WEB_PREFERENCES,
      preload: preloadPath,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: !headlessSmoke,
    },
  });
  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle(DISPLAY_WINDOW_TITLE);
  });
  guardContents(win.webContents, { devServerUrl, appRoot });
  enableEditShortcuts(win.webContents);
  attachContextMenu(win);
  if (devServerUrl) win.loadURL(devServerUrl);
  else win.loadFile(appPaths.distIndexHtml);
  if (!headlessSmoke) win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (typeof onClosed === 'function') onClosed();
  });
  return win;
}
