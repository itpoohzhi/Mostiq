// Неактивирующий тост + локальный звук macOS. Ноль сетевых вызовов.
import { BrowserWindow, screen } from 'electron';
import { execFile } from 'node:child_process';
import { WEB_PREFERENCES } from './security.mjs';
import { guardContents } from './windows.mjs';
import {
  DEFAULT_TOAST_FONT_SIZE,
  SOUND_DEBOUNCE_MS,
  TOAST_HEIGHT,
  TOAST_MARGIN,
  TOAST_TTL_MS,
  TOAST_WIDTH,
  clampToastFontSize,
  computeToastHeight,
  computeToastLayout,
  hitTestToastClose,
  hitTestToastTarget,
} from './toast-layout.mjs';
import {
  normalizeToastPayload,
  renderToastHtml,
  resolveToastRenderLayout,
  sanitizeChannelClickTarget,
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
  --toast-code-bg: #232a38;
  --toast-link: #8bb8ff;
  --toast-strong-fg: #ffffff;
  --toast-accent-alert: #f25c66;
  --toast-mono: ui-monospace, Menlo, monospace;
  --toast-close-fg: #a9b3c7;
  --toast-font-size: 15px;
  --toast-pill-bg: #222b3d;
  --toast-pill-border: #33415c;
  --toast-pill-fg: #c9dafc;
  --toast-thread-fg: #a9b3c7;
  --toast-avatar-bg: #2b354b;
  --toast-avatar-fg: #e8ecf5;
  --toast-pad: 12px 14px;
  --toast-accent-width: 4px;
  --toast-font: 13px -apple-system, system-ui, sans-serif;
}
`;

export {
  DEFAULT_TOAST_FONT_SIZE,
  TOAST_HEIGHT,
  TOAST_WIDTH,
  clampToastFontSize,
  computeToastHeight,
  computeToastLayout,
  hitTestToastClose,
  hitTestToastTarget,
  normalizeToastPayload,
  resolveToastRenderLayout,
  sanitizeChannelClickTarget,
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
let activeChannelClickTarget = null;
let activeLayout = null;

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
  activeChannelClickTarget = null;
  activeLayout = null;
  activeOnClick = null;
  if (toastWin && !toastWin.isDestroyed()) toastWin.hide();
}

export function handleToastClick(rawTarget) {
  const target = rawTarget && typeof rawTarget === 'object'
    ? (rawTarget.kind === 'channel'
      ? sanitizeClickTarget({}, { channel_id: rawTarget.channel_id, post_id: rawTarget.post_id })
      : sanitizeClickTarget({}, rawTarget))
    : activeClickTarget;
  const cb = activeOnClick;
  dismissToast();
  if (!target || typeof cb !== 'function') return null;
  cb(target);
  return target;
}

export function handleToastInputEvent(win, ev) {
  if (ev?.type !== 'mouseUp') return;
  if (ev?.button === 'right') {
    dismissToast();
    return;
  }
  const bounds = typeof win?.getContentBounds === 'function'
    ? win.getContentBounds()
    : { width: TOAST_WIDTH, height: TOAST_HEIGHT };
  const layout = activeLayout || computeToastLayout(bounds);
  const hit = hitTestToastTarget({ x: ev?.x, y: ev?.y }, layout);
  if (hit === 'close') {
    dismissToast();
    return;
  }
  if (hit === 'channel') {
    if (activeChannelClickTarget) handleToastClick(activeChannelClickTarget);
    else handleToastClick();
    return;
  }
  handleToastClick();
}

function ensureToastWindow() {
  if (toastWin && !toastWin.isDestroyed()) return toastWin;
  toastWin = new BrowserWindow({
    width: TOAST_WIDTH, height: TOAST_HEIGHT, show: false, frame: false, transparent: false,
    resizable: false, movable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
    fullscreenable: false, acceptFirstMouse: true,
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

/**
 * Показывает неактивирующий системный тост уведомления и опционально проигрывает звук.
 * @param {any} event Данные уведомления или обёртка события.
 * @param {{ onClick?: ((target: any) => void) | null; fontSize?: number; avatarDataUrl?: string }} [options] Параметры отображения и обработчик клика.
 */
export async function showNotificationToast(event, { onClick = null, fontSize = DEFAULT_TOAST_FONT_SIZE, avatarDataUrl = '' } = {}) {
  if (!shouldNotify(event)) return false;
  const payload = normalizeToastPayload(event);
  const layout = resolveToastRenderLayout(payload, { fontSize });
  activeLayout = layout;
  activeOnClick = typeof onClick === 'function' ? onClick : null;
  activeClickTarget = payload.click;
  activeChannelClickTarget = payload.click_channel;
  const win = ensureToastWindow();
  if (typeof win.setSize === 'function') win.setSize(TOAST_WIDTH, layout.height, false);
  try {
    const html = buildToastHtml(payload, { fontSize: layout.fontSize, avatarDataUrl });
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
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
  activeChannelClickTarget = null;
  activeLayout = null;
  if (toastWin && !toastWin.isDestroyed()) toastWin.destroy();
  toastWin = null;
}
