// Чистая геометрия окна тоста и hit-test зон закрытия «×» / канала / треда (main-процесс, без Electron DOM).
export const TOAST_WIDTH = 380;
export const DEFAULT_TOAST_FONT_SIZE = 15;
export const MIN_TOAST_FONT_SIZE = 12;
export const MAX_TOAST_FONT_SIZE = 22;
export const TOAST_MARGIN = 16;
export const TOAST_TTL_MS = 6000;
export const SOUND_DEBOUNCE_MS = 1500;
export const CLOSE_PAD_TOP = 8;
export const CLOSE_PAD_RIGHT = 8;
export const CLOSE_SIZE = 20;

export function clampToastFontSize(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return DEFAULT_TOAST_FONT_SIZE;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_TOAST_FONT_SIZE;
  return Math.min(MAX_TOAST_FONT_SIZE, Math.max(MIN_TOAST_FONT_SIZE, Math.round(n)));
}

export function computeToastHeight(fontSize = DEFAULT_TOAST_FONT_SIZE, { hasAttachments = false } = {}) {
  const fs = clampToastFontSize(fontSize);
  return 144 + Math.ceil(fs * 4.05) + (hasAttachments ? 18 : 0);
}

export const TOAST_HEIGHT = computeToastHeight(DEFAULT_TOAST_FONT_SIZE);

export function computeToastLayout(opts = {}) {
  const width = Number.isFinite(Number(opts?.width)) && Number(opts.width) > 0
    ? Number(opts.width)
    : TOAST_WIDTH;
  const fs = clampToastFontSize(opts?.fontSize);
  const height = Number.isFinite(Number(opts?.height)) && Number(opts.height) > 0
    ? Number(opts.height)
    : computeToastHeight(fs, { hasAttachments: Boolean(opts?.hasAttachments) });
  const closeRect = {
    x: Math.max(0, width - CLOSE_PAD_RIGHT - CLOSE_SIZE),
    y: CLOSE_PAD_TOP,
    width: CLOSE_SIZE,
    height: CLOSE_SIZE,
  };
  const headerHeight = 34;
  const navHeight = 24;
  const navY = 12 + 16 + 34 + 6;
  let channelRect = null;
  if (opts?.hasChannel) {
    const len = Math.max(0, Number(opts.channelTextLen) || 0);
    const pillW = Math.min(168, Math.max(76, Math.round(len * (fs * 0.56) + 22)));
    channelRect = { x: 18, y: navY, width: pillW, height: navHeight };
  }
  return {
    width,
    height,
    fontSize: fs,
    headerHeight,
    navHeight,
    navY,
    closeRect,
    channelRect,
  };
}

function pointInRect(point, rect) {
  if (!point || typeof point !== 'object' || !rect) return false;
  const px = point.x;
  const py = point.y;
  if (typeof px !== 'number' || typeof py !== 'number' || !Number.isFinite(px) || !Number.isFinite(py)) {
    return false;
  }
  return px >= rect.x
    && px <= rect.x + rect.width
    && py >= rect.y
    && py <= rect.y + rect.height;
}

export function hitTestToastClose(point, layout = computeToastLayout()) {
  return pointInRect(point, layout?.closeRect);
}

export function hitTestToastTarget(point, layout = computeToastLayout()) {
  if (pointInRect(point, layout?.closeRect)) return 'close';
  if (pointInRect(point, layout?.channelRect)) return 'channel';
  return 'thread';
}
