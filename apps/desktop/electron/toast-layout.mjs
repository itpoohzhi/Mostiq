// Чистая геометрия окна тоста и hit-test области закрытия «×» (main-процесс, без Electron DOM).
export const TOAST_WIDTH = 380;
export const TOAST_HEIGHT = 172;
export const TOAST_MARGIN = 16;
export const TOAST_TTL_MS = 6000;
export const SOUND_DEBOUNCE_MS = 1500;
export const CLOSE_PAD_TOP = 8;
export const CLOSE_PAD_RIGHT = 8;
export const CLOSE_SIZE = 20;

export function computeToastLayout(bounds = {}) {
  const width = Number.isFinite(Number(bounds?.width)) && Number(bounds.width) > 0
    ? Number(bounds.width)
    : TOAST_WIDTH;
  const height = Number.isFinite(Number(bounds?.height)) && Number(bounds.height) > 0
    ? Number(bounds.height)
    : TOAST_HEIGHT;
  const x = Math.max(0, width - CLOSE_PAD_RIGHT - CLOSE_SIZE);
  const y = CLOSE_PAD_TOP;
  return {
    width,
    height,
    closeRect: { x, y, width: CLOSE_SIZE, height: CLOSE_SIZE },
  };
}

export function hitTestToastClose(point, layout = computeToastLayout()) {
  if (!point || typeof point !== 'object') return false;
  const px = point.x;
  const py = point.y;
  if (typeof px !== 'number' || typeof py !== 'number' || !Number.isFinite(px) || !Number.isFinite(py)) {
    return false;
  }
  const rect = layout?.closeRect;
  if (!rect) return false;
  return px >= rect.x
    && px <= rect.x + rect.width
    && py >= rect.y
    && py <= rect.y + rect.height;
}
