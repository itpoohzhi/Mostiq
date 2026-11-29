// Неактивирующий тост + локальный звук macOS. Ноль сетевых вызовов.
import { BrowserWindow, screen } from 'electron';
import { execFile } from 'node:child_process';
import { WEB_PREFERENCES } from './security.mjs';
import { guardContents } from './windows.mjs';

const TOAST_WIDTH = 380;
const TOAST_HEIGHT = 112;
const TOAST_MARGIN = 16;
const TOAST_TTL_MS = 6000;
const SOUND_DEBOUNCE_MS = 1500;

// Все цвета и размеры — только через custom properties в :root, далее var(--*).
const TOAST_CSS = `
:root {
  --toast-bg: #141821;
  --toast-fg: #e8ecf5;
  --toast-muted: #a9b3c7;
  --toast-accent: #5b8cff;
  --toast-pad: 12px 14px;
  --toast-accent-width: 4px;
  --toast-font: 13px -apple-system, system-ui, sans-serif;
}
html, body { margin: 0; height: 100%; overflow: hidden; }
body {
  box-sizing: border-box;
  padding: var(--toast-pad);
  background: var(--toast-bg);
  color: var(--toast-fg);
  font: var(--toast-font);
  border-left: var(--toast-accent-width) solid var(--toast-accent);
  user-select: none;
  cursor: default;
}
.title { font-weight: 600; margin-bottom: 4px; }
.text { color: var(--toast-muted); line-height: 1.35; overflow-wrap: anywhere; }
`;

let toastWin = null;
let toastTimer = null;
let lastSoundAt = 0;

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function clip(value, max) {
  return String(value ?? '').slice(0, max);
}

// Событие Core может нести данные в корне, в `notification` или в `data`.
function unwrap(event) {
  const base = event && typeof event === 'object' ? event : {};
  const inner = base.notification ?? base.data;
  return inner && typeof inner === 'object' ? inner : base;
}

export function shouldNotify(event) {
  const base = event && typeof event === 'object' ? event : {};
  return base.shouldNotify !== false && unwrap(base).shouldNotify !== false;
}

export function buildToastHtml({ title, body }) {
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`
    + `<style>${TOAST_CSS}</style></head><body>`
    + `<div class="title">${escapeHtml(title)}</div>`
    + `<div class="text">${escapeHtml(body)}</div></body></html>`;
}

// Звук: только локальный afplay, без shell; ошибки (нет файла / не darwin) игнорируются.
export function playGlassSound({ platform = process.platform, now = Date.now() } = {}) {
  if (platform !== 'darwin') return false;
  if (now - lastSoundAt < SOUND_DEBOUNCE_MS) return false;
  lastSoundAt = now;
  try {
    const child = execFile('/usr/bin/afplay', ['/System/Library/Sounds/Glass.aiff'], { shell: false }, () => {});
    if (child && typeof child.on === 'function') child.on('error', () => {});
  } catch {
    // звук — best-effort
  }
  return true;
}

function ensureToastWindow() {
  if (toastWin && !toastWin.isDestroyed()) return toastWin;
  toastWin = new BrowserWindow({
    width: TOAST_WIDTH,
    height: TOAST_HEIGHT,
    show: false,
    frame: false,
    transparent: false,
    resizable: false,
    movable: false,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    acceptFirstMouse: false,
    webPreferences: {
      ...WEB_PREFERENCES,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      javascript: false,
    },
  });
  toastWin.setAlwaysOnTop(true, 'screen-saver');
  toastWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  guardContents(toastWin.webContents, {});
  toastWin.on('closed', () => { toastWin = null; });
  return toastWin;
}

function positionToast(win) {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  win.setPosition(
    Math.round(workArea.x + workArea.width - TOAST_WIDTH - TOAST_MARGIN),
    Math.round(workArea.y + TOAST_MARGIN),
    false,
  );
}

export async function showNotificationToast(event) {
  const data = unwrap(event);
  const content = {
    title: clip(data.title || data.subject || 'Mostiq', 120),
    body: clip(data.body || data.text || data.message || '', 400),
  };
  const win = ensureToastWindow();
  try {
    const html = buildToastHtml(content);
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  } catch {
    // загрузка могла быть вытеснена следующим тостом или окно закрыто
  }
  if (!toastWin || toastWin.isDestroyed()) return;
  positionToast(toastWin);
  // Показ строго без активации приложения и без кражи фокуса.
  toastWin.showInactive();
  const base = event && typeof event === 'object' ? event : {};
  if (base.playSound === true || data.playSound === true) playGlassSound();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    if (toastWin && !toastWin.isDestroyed()) toastWin.hide();
  }, TOAST_TTL_MS);
}

export function disposeToast() {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  if (toastWin && !toastWin.isDestroyed()) toastWin.destroy();
  toastWin = null;
}
