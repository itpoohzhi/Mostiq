// Чистая геометрия 3-колоночной рабочей области (900..1440px, drawer < 900px).

export const LEFT_WIDTH_MIN = 220;
export const LEFT_WIDTH_MAX = 420;
export const LEFT_WIDTH_DEFAULT = 260;

export const RIGHT_WIDTH_MIN = 260;
export const RIGHT_WIDTH_MAX = 520;
export const RIGHT_WIDTH_DEFAULT = 340;

export const CENTER_WIDTH_MIN = 380;
export const SPLITTERS_TOTAL_PX = 2;
export const DRAWER_BREAKPOINT_PX = 900;

export interface ClampedWorkspaceLayout {
  drawer: boolean;
  left: number;
  right: number;
  center: number;
}

export function clampNumber(value: number, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function clampWorkspaceWidths(
  viewportWidth: number,
  leftRaw: number,
  rightRaw: number,
  { rightPanelOpen = true }: { rightPanelOpen?: boolean } = {},
): ClampedWorkspaceLayout {
  const vw = Math.max(320, Math.round(Number(viewportWidth) || 1280));
  let left = clampNumber(leftRaw, LEFT_WIDTH_MIN, LEFT_WIDTH_MAX, LEFT_WIDTH_DEFAULT);
  let right = clampNumber(rightRaw, RIGHT_WIDTH_MIN, RIGHT_WIDTH_MAX, RIGHT_WIDTH_DEFAULT);

  if (vw < DRAWER_BREAKPOINT_PX) {
    return {
      drawer: true,
      left: clampNumber(left, LEFT_WIDTH_MIN, Math.min(340, vw - 40), LEFT_WIDTH_DEFAULT),
      right: clampNumber(right, RIGHT_WIDTH_MIN, Math.min(440, vw - 40), RIGHT_WIDTH_DEFAULT),
      center: vw,
    };
  }

  if (!rightPanelOpen) {
    const maxLeft = Math.max(LEFT_WIDTH_MIN, Math.min(LEFT_WIDTH_MAX, vw - 1 - CENTER_WIDTH_MIN));
    left = Math.min(left, maxLeft);
    return { drawer: false, left, right, center: vw - 1 - left };
  }

  const maxSides = vw - SPLITTERS_TOTAL_PX - CENTER_WIDTH_MIN;
  if (left + right > maxSides) {
    const excess = left + right - maxSides;
    const shrinkR = Math.min(excess, right - RIGHT_WIDTH_MIN);
    right -= shrinkR;
    const rem = excess - shrinkR;
    if (rem > 0) left = Math.max(LEFT_WIDTH_MIN, left - rem);
  }
  const center = vw - SPLITTERS_TOTAL_PX - left - right;
  return { drawer: false, left, right, center };
}
