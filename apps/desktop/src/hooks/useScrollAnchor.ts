import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export interface ScrollAnchorState {
  atBottom: boolean;
  handleScroll: () => void;
  checkPosition: () => void;
  scrollToBottom: () => void;
  captureAnchor: () => void;
  restoreAnchor: () => void;
}

const BOTTOM_THRESHOLD_PX = 48;

/** Отслеживает близость к низу ленты и сохраняет scrollHeight при подгрузке сверху. */
export function useScrollAnchor(containerRef: RefObject<HTMLElement | null>): ScrollAnchorState {
  const [atBottom, setAtBottom] = useState(true);
  const prevScrollHeightRef = useRef(0);
  const prevScrollTopRef = useRef(0);

  const checkPosition = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAtBottom(distance <= BOTTOM_THRESHOLD_PX);
  }, [containerRef]);

  useEffect(() => {
    const el = containerRef.current;
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(checkPosition) : null;
    if (frame === null) checkPosition();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(checkPosition) : null;
    if (el) observer?.observe(el);
    return () => { if (frame !== null) cancelAnimationFrame(frame); observer?.disconnect(); };
  }, [containerRef, checkPosition]);

  const scrollToBottom = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    setAtBottom(true);
  }, [containerRef]);

  const captureAnchor = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    prevScrollHeightRef.current = el.scrollHeight;
    prevScrollTopRef.current = el.scrollTop;
  }, [containerRef]);

  const restoreAnchor = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const delta = el.scrollHeight - prevScrollHeightRef.current;
    if (delta > 0) {
      el.scrollTop = prevScrollTopRef.current + delta;
    }
  }, [containerRef]);

  return { atBottom, handleScroll: checkPosition, checkPosition, scrollToBottom, captureAnchor, restoreAnchor };
}
