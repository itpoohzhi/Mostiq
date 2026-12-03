// Неактивирующий тост + локальный звук macOS. Ноль сетевых вызовов.
import { BrowserWindow, screen } from 'electron';
import { execFile } from 'node:child_process';
import { WEB_PREFERENCES } from './security.mjs';
import { guardContents } from './windows.mjs';
import {
  SOUND_DEBOUNCE_MS,
  TOAST_HEIGHT,
  TOAST_MARGIN,
  TOAST_TTL_MS,
  TOAST_WIDTH,
  computeToastLayout,
  hitTestToastClose,
} from './toast-layout.mjs';
import {
  normalizeToastPayload,
  renderToastHtml,
  sanitizeClickTarget,
  shouldNotify,
  sliceCodePoints,
  unwrap,
} from './toast-html.mjs';

const TOAST_THEME_CSS = `
:root {
  --toast-bg: #141821;
  --toast-fg: #e8ecf5;
  --toast-muted: #a9b3c7;
  --toast-accent: #5b8cff;
  /* Автономный data: CSP тоста не грузит tokens.css; согласовано с --text-muted */
  --toast-accent-silent: #64748b;
  --toast-close-fg: #a9b3c7;
  --toast-pad: 12px 14px;
  --toast-accent-width: 4px;
  --toast-font: 13px -apple-system, system-ui, sans-serif;
}
`;

export {
  TOAST_HEIGHT,
  TOAST_WIDTH,
  computeToastLayout,
  hitTestToastClose,
  normalizeToastPayload,
  shouldNotify,
  sliceCodePoints,
  unwrap,
};

export function buildToastHtml(raw, opts) {
  return renderToastHtml(raw, TOAST_THEME_CSS, opts);
}

let toastWin = null;
let toastTimer = null;
let lastSoundAt = 0;
let activeOnClick = null;
let activeClickTarget = null;

export function playGlassSound({ platform = process.platform, now = Date.now() } = {}) {
  if (platform !== 'darwin') return false;
  if (now - lastSoundAt < SOUND_DEBOUNCE_MS) return false;
  lastSoundAt = now;
  try {
    const child = execFile('/usr/bin/afplay', ['/System/Library/Sounds/Glass.aiff'], { shell: false }, () => {});
    if (child && typeof child.on === 'function') child.on('error', () => {});
  } catch { /* звук — best-effort */ }
  return true;
}

export function dismissToast() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  activeClickTarget = null;
  activeOnClick = null;
  if (toastWin && !toastWin.isDestroyed()) toastWin.hide();
}

export function handleToastClick(rawTarget) {
  const target = rawTarget && typeof rawTarget === 'object'
    ? sanitizeClickTarget({}, rawTarget)
    : activeClickTarget;
  const cb = activeOnClick;
  dismissToast();
  if (!target || typeof cb !== 'function') return null;
  cb(target);
  return target;
}

function handleToastInputEvent(win, ev) {
  if (ev?.type !== 'mouseUp') return;
  if (ev?.button === 'right') {
    dismissToast();
    return;
  }
  const bounds = typeof win?.getContentBounds === 'function' ? win.getContentBounds() : { width: TOAST_WIDTH, height: TOAST_HEIGHT };
  if (hitTestToastClose({ x: ev?.x, y: ev?.y }, computeToastLayout(bounds))) {
    dismissToast();
    return;
  }
  handleToastClick();
}

function ensureToastWindow() {
  if (toastWin && !toastWin.isDestroyed()) return toastWin;
  toastWin = new BrowserWindow({
    width: TOAST_WIDTH, height: TOAST_HEIGHT, show: false, frame: false, transparent: false,
    resizable: false, movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
    fullscreenable: false, acceptFirstMouse: false,
    webPreferences: { ...WEB_PREFERENCES, contextIsolation: true, sandbox: true, nodeIntegration: false, javascript: false },
  });
  toastWin.setAlwaysOnTop(true, 'screen-saver');
  toastWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  guardContents(toastWin.webContents, {});
  toastWin.webContents?.on?.('input-event', (_ev, ev) => handleToastInputEvent(toastWin, ev));
  toastWin.on('closed', () => { toastWin = null; });
  return toastWin;
}

function positionToast(win) {
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  win.setPosition(Math.round(workArea.x + workArea.width - TOAST_WIDTH - TOAST_MARGIN), Math.round(workArea.y + TOAST_MARGIN), false);
}

export async function showNotificationToast(event, { onClick } = {}) {
  if (!shouldNotify(event)) return false;
  const payload = normalizeToastPayload(event);
  activeOnClick = typeof onClick === 'function' ? onClick : null;
  activeClickTarget = payload.click;
  const win = ensureToastWindow();
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(buildToastHtml(payload))}`);
  } catch { /* вытеснено или закрыто */ }
  if (!toastWin || toastWin.isDestroyed()) return false;
  positionToast(toastWin);
  toastWin.showInactive();
  if (payload.play_sound) playGlassSound();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { if (toastWin && !toastWin.isDestroyed()) toastWin.hide(); }, TOAST_TTL_MS);
  return true;
}

export function disposeToast() {
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = null;
  activeOnClick = null;
  activeClickTarget = null;
  if (toastWin && !toastWin.isDestroyed()) toastWin.destroy();
  toastWin = null;
}
