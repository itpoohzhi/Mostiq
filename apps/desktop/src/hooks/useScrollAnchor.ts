import { useCallback, useRef, useState, type RefObject } from 'react';

export interface ScrollAnchorState {
  atBottom: boolean;
  handleScroll: () => void;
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

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAtBottom(distance <= BOTTOM_THRESHOLD_PX);
  }, [containerRef]);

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

  return { atBottom, handleScroll, scrollToBottom, captureAnchor, restoreAnchor };
}
