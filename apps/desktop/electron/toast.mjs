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
const MAX_TITLE_CP = 120;
const MAX_BODY_CP = 400;

const TOAST_CSS = `
:root {
  --toast-bg: #141821;
  --toast-fg: #e8ecf5;
  --toast-muted: #a9b3c7;
  --toast-accent: #5b8cff;
  /* Автономный data: CSP тоста не грузит tokens.css; согласовано с --text-muted */
  --toast-accent-silent: #64748b;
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
body.toast-silent { border-left-color: var(--toast-accent-silent); }
.meta { color: var(--toast-muted); font-size: 11px; margin-bottom: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.title { font-weight: 600; margin-bottom: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.text { color: var(--toast-muted); line-height: 1.35; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
`;

let toastWin = null;
let toastTimer = null;
let lastSoundAt = 0;
let activeOnClick = null;
let activeClickTarget = null;

function str(v) {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

function escapeHtml(value) {
  return str(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function sliceCodePoints(value, max) {
  const chars = Array.from(str(value));
  return chars.length <= max ? chars.join('') : chars.slice(0, Math.max(0, max)).join('');
}

function safeId(value) {
  const s = str(value).trim();
  if (!s || s.includes('://') || /[/\\?#\s]/.test(s)) return '';
  return /^[A-Za-z0-9._:-]{1,128}$/.test(s) ? s : '';
}

// Событие Core может нести данные в корне, в `notification`, `event` или `data`.
export function unwrap(event) {
  const base = event && typeof event === 'object' ? event : {};
  const inner = [base.notification, base.event, base.data].find(
    (v) => v && typeof v === 'object' && !Array.isArray(v),
  );
  return inner ?? base;
}

export function shouldNotify(event) {
  const base = event && typeof event === 'object' ? event : {};
  const data = unwrap(base);
  if (base.shouldNotify === false || data.shouldNotify === false) return false;
  if (base.suppressed === true || data.suppressed === true) return false;
  return true;
}

function sanitizeClickTarget(base, data) {
  const clickSrc = (data.click && typeof data.click === 'object' ? data.click : null)
    ?? (base.click && typeof base.click === 'object' ? base.click : null) ?? {};
  const thread_id = safeId(clickSrc.thread_id ?? clickSrc.threadId ?? data.thread_id ?? data.threadId);
  const channel_id = safeId(clickSrc.channel_id ?? clickSrc.channelId ?? data.channel_id ?? data.channelId);
  return thread_id ? { kind: 'thread', thread_id, channel_id } : null;
}

export function normalizeToastPayload(raw) {
  const base = raw && typeof raw === 'object' ? raw : {};
  const data = unwrap(base);
  const channel_name = str(data.channel_name ?? data.channelName).trim();
  const thread_title = str(data.thread_title ?? data.threadTitle).trim();
  const author_name = str(data.author_name ?? data.authorName).trim();
  const rawTitle = author_name && channel_name
    ? `${author_name} · ${channel_name}`
    : (author_name || channel_name || str(data.title || data.subject).trim() || 'Mostiq');
  const attachments = Array.isArray(data.attachments) ? data.attachments : [];
  const attNames = attachments.map((a) => str(typeof a === 'string' ? a : a?.name ?? a?.filename).trim()).filter(Boolean);
  const attCount = Math.max(attachments.length, Number(data.attachment_count ?? data.attachmentCount ?? 0) || 0);
  let rawBody = [data.body, data.text, data.message].map((v) => str(v).trim()).find(Boolean) ?? '';
  if (!rawBody) {
    if (attNames.length > 0) rawBody = attNames.join(', ');
    else if (attCount > 0) rawBody = `Вложения: ${attCount}`;
    else if (thread_title) rawBody = thread_title;
  }
  const reason = str(base.reason ?? data.reason).trim().toLowerCase();
  const isAlertOrMention = reason === 'mention' || reason === 'mention_override' || reason === 'alert' || reason === 'alert_channel';
  const explicitSilentFalse = base.default_silent === false || data.default_silent === false;
  const forceSilent = !isAlertOrMention && (reason === 'default_silent' || (!explicitSilentFalse && (base.default_silent === true || data.default_silent === true)));
  const requestedSound = base.play_sound === true || base.playSound === true || data.play_sound === true || data.playSound === true;
  return {
    channel_name, thread_title, author_name,
    title: sliceCodePoints(rawTitle, MAX_TITLE_CP),
    body: sliceCodePoints(rawBody, MAX_BODY_CP),
    play_sound: !forceSilent && requestedSound,
    click: sanitizeClickTarget(base, data),
  };
}

export function buildToastHtml(raw) {
  const { title, body, channel_name, thread_title, author_name, play_sound } = normalizeToastPayload(raw);
  const metaText = [channel_name, thread_title].map((v) => str(v).trim()).filter(Boolean).join(' · ');
  const metaHtml = metaText
    ? `<div class="meta">${escapeHtml(sliceCodePoints(metaText, MAX_TITLE_CP))}</div>`
    : '';
  const heading = str(author_name).trim() || str(title).trim();
  const textContent = str(body).trim() || str(thread_title).trim() || heading || 'Новое уведомление';
  const bodyClass = play_sound === false ? ' class="toast-silent"' : '';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`
    + `<style>${TOAST_CSS}</style></head><body${bodyClass}>`
    + metaHtml
    + `<div class="title">${escapeHtml(heading)}</div>`
    + `<div class="text">${escapeHtml(textContent)}</div></body></html>`;
}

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

export function handleToastClick(rawTarget) {
  const target = rawTarget && typeof rawTarget === 'object'
    ? sanitizeClickTarget({}, rawTarget)
    : activeClickTarget;
  if (toastWin && !toastWin.isDestroyed()) toastWin.hide();
  if (!target || typeof activeOnClick !== 'function') return null;
  activeOnClick(target);
  return target;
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
  toastWin.webContents?.on?.('input-event', (_ev, ev) => {
    if (ev?.type === 'mouseUp') handleToastClick();
  });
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
