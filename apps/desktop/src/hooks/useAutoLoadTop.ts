import { useEffect, useRef } from 'react';

export interface AutoLoadTopOptions {
  hasMoreBefore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  enabled?: boolean;
}

/** REQ-02: пассивная автоподгрузка истории по верхнему сентинелу (без кнопок, с JSDOM-фолбэком). */
export function useAutoLoadTop({ hasMoreBefore = false, loadingMore = false, onLoadMore, enabled = true }: AutoLoadTopOptions) {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef({ hasMoreBefore, loadingMore, onLoadMore });
  stateRef.current = { hasMoreBefore, loadingMore, onLoadMore };
  const busyRef = useRef(false);

  useEffect(() => { if (!loadingMore) busyRef.current = false; }, [loadingMore, hasMoreBefore]);

  useEffect(() => {
    const node = sentinelRef.current;
    if (!enabled || !node) return undefined;
    const trigger = () => {
      const s = stateRef.current;
      if (!s.hasMoreBefore || s.loadingMore || busyRef.current || !s.onLoadMore) return;
      busyRef.current = true;
      s.onLoadMore();
    };
    if (typeof IntersectionObserver === 'undefined') {
      const timer = setTimeout(trigger, 0);
      return () => clearTimeout(timer);
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) trigger();
    }, { threshold: 0 });
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, hasMoreBefore]);

  return sentinelRef;
}
