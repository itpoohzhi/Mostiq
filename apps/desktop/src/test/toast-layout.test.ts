import { describe, expect, it } from 'vitest';
import {
  CLOSE_PAD_RIGHT,
  CLOSE_PAD_TOP,
  CLOSE_SIZE,
  TOAST_HEIGHT,
  TOAST_WIDTH,
  computeToastLayout,
  hitTestToastClose,
} from '../../electron/toast-layout.mjs';

describe('toast-layout (REQ-07)', () => {
  it('computes closeRect consistently from bounds and default dimensions', () => {
    const def = computeToastLayout();
    expect(def.width).toBe(TOAST_WIDTH);
    expect(def.height).toBe(TOAST_HEIGHT);
    expect(def.closeRect).toEqual({
      x: TOAST_WIDTH - CLOSE_PAD_RIGHT - CLOSE_SIZE,
      y: CLOSE_PAD_TOP,
      width: CLOSE_SIZE,
      height: CLOSE_SIZE,
    });
    const custom = computeToastLayout({ width: 420, height: 180 });
    expect(custom.closeRect.x).toBe(420 - CLOSE_PAD_RIGHT - CLOSE_SIZE);
  });

  it('hitTestToastClose checks inclusive boundaries and rejects NaN/undefined/outside', () => {
    const layout = computeToastLayout({ width: 380, height: 172 });
    const r = layout.closeRect;
    expect(hitTestToastClose({ x: r.x, y: r.y }, layout)).toBe(true);
    expect(hitTestToastClose({ x: r.x + r.width, y: r.y + r.height }, layout)).toBe(true);
    expect(hitTestToastClose({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, layout)).toBe(true);
    expect(hitTestToastClose({ x: r.x - 1, y: r.y }, layout)).toBe(false);
    expect(hitTestToastClose({ x: r.x, y: r.y - 1 }, layout)).toBe(false);
    expect(hitTestToastClose({ x: -5, y: 10 }, layout)).toBe(false);
    expect(hitTestToastClose({ x: Number.NaN, y: r.y }, layout)).toBe(false);
    expect(hitTestToastClose({ x: r.x, y: undefined as unknown as number }, layout)).toBe(false);
    expect(hitTestToastClose(null, layout)).toBe(false);
  });
});
