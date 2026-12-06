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

// Размеры совпадают с CSS: отступы, бейдж, двухстрочный заголовок, мета, тело и футер.
export const TOAST_GEOMETRY = Object.freeze({
  padding: 24, left: 18, border: 4, right: CLOSE_PAD_RIGHT + CLOSE_SIZE + 8, avatar: 32,
  top: 18, headerGap: 4, row: 20, rowGap: 3, bodyGap: 6, footer: 20, attachment: 18,
  titleLineHeight: 1.25, bodyLineHeight: 1.35,
});
export function computeToastHeight(fontSize = DEFAULT_TOAST_FONT_SIZE, { hasAttachments = false, hasChannel = false, hasThread = false } = {}) {
  const fs = clampToastFontSize(fontSize), g = TOAST_GEOMETRY;
  const rows = Number(hasChannel) + Number(hasThread);
  return g.padding + g.top + Math.max(g.avatar, Math.ceil(fs * g.titleLineHeight * 2)) + g.headerGap
    + (rows ? rows * g.row + (rows - 1) * g.rowGap + g.bodyGap : 0)
    + Math.ceil(fs * g.bodyLineHeight * 3) + g.footer + (hasAttachments ? g.attachment : 0);
}

export const TOAST_HEIGHT = computeToastHeight(DEFAULT_TOAST_FONT_SIZE);

export function computeToastLayout(opts = {}) {
  const width = Number.isFinite(Number(opts?.width)) && Number(opts.width) > 0
    ? Number(opts.width)
    : TOAST_WIDTH;
  const fs = clampToastFontSize(opts?.fontSize);
  const height = Number.isFinite(Number(opts?.height)) && Number(opts.height) > 0
    ? Number(opts.height)
    : computeToastHeight(fs, { hasAttachments: Boolean(opts?.hasAttachments), hasChannel: Boolean(opts?.hasChannel), hasThread: Boolean(opts?.hasThread) });
  const closeRect = {
    x: Math.max(0, width - CLOSE_PAD_RIGHT - CLOSE_SIZE),
    y: CLOSE_PAD_TOP,
    width: CLOSE_SIZE,
    height: CLOSE_SIZE,
  };
  const headerHeight = Math.max(TOAST_GEOMETRY.avatar, Math.ceil(fs * TOAST_GEOMETRY.titleLineHeight * 2));
  const navHeight = TOAST_GEOMETRY.row;
  const navY = TOAST_GEOMETRY.padding / 2 + TOAST_GEOMETRY.top + headerHeight + TOAST_GEOMETRY.headerGap;
  let channelRect = null;
  if (opts?.hasChannel) {
    channelRect = { x: TOAST_GEOMETRY.left, y: navY, width: Math.max(0, width - TOAST_GEOMETRY.left - TOAST_GEOMETRY.right), height: navHeight };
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
