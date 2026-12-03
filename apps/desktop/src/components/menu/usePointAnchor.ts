import { useCallback, useState } from 'react';

export interface PointAnchorState {
  anchorMode: 'trigger' | 'point';
  pointRect: DOMRect | null;
}

function makePointRect(clientX: number, clientY: number): DOMRect {
  if (typeof DOMRect !== 'undefined' && typeof DOMRect.fromRect === 'function') {
    return DOMRect.fromRect({ x: clientX, y: clientY, width: 0, height: 0 });
  }
  return {
    x: clientX, y: clientY, top: clientY, left: clientX, right: clientX, bottom: clientY,
    width: 0, height: 0, toJSON: () => ({}),
  } as DOMRect;
}

export function usePointAnchor() {
  const [state, setState] = useState<PointAnchorState>({ anchorMode: 'trigger', pointRect: null });

  const openFromContextMenu = useCallback((clientX: number, clientY: number) => {
    setState({ anchorMode: 'point', pointRect: makePointRect(clientX, clientY) });
  }, []);

  const openFromTrigger = useCallback(() => {
    setState({ anchorMode: 'trigger', pointRect: null });
  }, []);

  return { ...state, openFromContextMenu, openFromTrigger };
}
