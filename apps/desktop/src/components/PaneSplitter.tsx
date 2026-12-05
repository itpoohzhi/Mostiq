import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';

export const RAIL_MIN_WIDTH = 220;
export const RAIL_MAX_WIDTH = 360;
export const RAIL_WIDTH_STORAGE_KEY = 'mostiq.railWidth';

export function clampPaneWidth(value: number, min = RAIL_MIN_WIDTH, max = RAIL_MAX_WIDTH): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function computeDragDelta(side: 'left' | 'right', pointerDeltaX: number): number {
  return side === 'left' ? pointerDeltaX : -pointerDeltaX;
}

interface Props {
  side?: 'left' | 'right';
  label: string;
  value: number;
  min?: number;
  max?: number;
  dragging?: boolean;
  testId?: string;
  onStartDrag: (side: 'left' | 'right', event: ReactPointerEvent<HTMLDivElement>) => void;
  onStep: (side: 'left' | 'right', delta: number) => void;
  onReset: (side: 'left' | 'right') => void;
}

export default function PaneSplitter({
  side = 'right',
  label,
  value,
  min = RAIL_MIN_WIDTH,
  max = RAIL_MAX_WIDTH,
  dragging = false,
  testId,
  onStartDrag,
  onStep,
  onReset,
}: Props) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 48 : 16;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onStep(side, side === 'left' ? -step : step);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onStep(side, side === 'left' ? step : -step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      onStep(side, min - value);
    } else if (event.key === 'End') {
      event.preventDefault();
      onStep(side, max - value);
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-testid={testId ?? `pane-splitter-${side}`}
      data-side={side}
      data-dragging={dragging ? 'true' : undefined}
      className={`pane-splitter pane-splitter--${side}${dragging ? ' is-dragging' : ''}`}
      onPointerDown={(e) => onStartDrag(side, e)}
      onDoubleClick={() => onReset(side)}
      onKeyDown={handleKeyDown}
    />
  );
}
