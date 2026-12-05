import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import PaneSplitter, {
  RAIL_MAX_WIDTH,
  RAIL_MIN_WIDTH,
  RAIL_WIDTH_STORAGE_KEY,
  clampPaneWidth,
  computeDragDelta,
} from './PaneSplitter';

describe('PaneSplitter (C-20)', () => {
  it('defaults side to right and clamps width strictly within 220..360', () => {
    expect(RAIL_MIN_WIDTH).toBe(220);
    expect(RAIL_MAX_WIDTH).toBe(360);
    expect(RAIL_WIDTH_STORAGE_KEY).toBe('mostiq.railWidth');
    expect(clampPaneWidth(100)).toBe(220);
    expect(clampPaneWidth(280)).toBe(280);
    expect(clampPaneWidth(500)).toBe(360);

    const html = renderToStaticMarkup(
      <PaneSplitter
        label="Resize"
        value={280}
        onStartDrag={vi.fn()}
        onStep={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(html).toContain('data-side="right"');
    expect(html).toContain('aria-valuemin="220"');
    expect(html).toContain('aria-valuemax="360"');
  });

  it('inverts drag delta for left vs right side and renders left splitter attributes', () => {
    expect(computeDragDelta('left', 24)).toBe(24);
    expect(computeDragDelta('right', 24)).toBe(-24);

    const html = renderToStaticMarkup(
      <PaneSplitter
        side="left"
        label="Resize left rail"
        value={260}
        onStartDrag={vi.fn()}
        onStep={vi.fn()}
        onReset={vi.fn()}
      />,
    );
    expect(html).toContain('data-side="left"');
    expect(html).toContain('pane-splitter--left');
  });
});
