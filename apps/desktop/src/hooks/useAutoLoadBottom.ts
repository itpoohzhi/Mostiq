import { useEffect, useRef } from 'react';

interface Options {
  hasMore?: boolean; loadingMore?: boolean; onLoadMore?: () => void | Promise<void>;
  enabled?: boolean; itemCount?: number; edgeVisible?: boolean;
  getScrollElement?: (sentinel: HTMLDivElement) => HTMLElement | null;
  resetKey?: string | null;
}

/** Пассивный нижний край; диапазон виртуализатора дополняет DOM-сентинел. */
export function useAutoLoadBottom({ hasMore = false, loadingMore = false, onLoadMore, enabled = true, itemCount = 0, edgeVisible = false, getScrollElement, resetKey }: Options) {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const busyRef = useRef(false);
  const firedCount = useRef<number | null>(null);
  const consecutive = useRef(0);
  const stateRef = useRef({ hasMore, loadingMore, onLoadMore });
  stateRef.current = { hasMore, loadingMore, onLoadMore };
  useEffect(() => { firedCount.current = null; consecutive.current = 0; busyRef.current = false; }, [resetKey]);
  useEffect(() => { firedCount.current = null; }, [itemCount]);
  useEffect(() => { if (!loadingMore) busyRef.current = false; }, [loadingMore, itemCount, hasMore]);
  useEffect(() => {
    const node = sentinelRef.current;
    if (!enabled || !node) return;
    // Уход от нижнего края разрешает новую последовательность автозагрузок.
    let scroll = getScrollElement?.(node);
    if (!getScrollElement) {
      for (let parent = node.parentElement; parent; parent = parent.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) { scroll = parent; break; }
      }
    }
    const trigger = () => {
      // Внешний маркер треда следует за MessageFeed: проверяем именно его прокрутку.
      if (scroll && scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 24) return;
      const state = stateRef.current;
      if (!state.hasMore || state.loadingMore || busyRef.current || firedCount.current === itemCount || consecutive.current >= 3 || !state.onLoadMore) return;
      busyRef.current = true;
      firedCount.current = itemCount;
      consecutive.current += 1;
      try {
        const pending = state.onLoadMore();
        if (pending) void Promise.resolve(pending).catch(() => { /* Повтор после выхода/входа в край. */ }).finally(() => { busyRef.current = false; });
        else busyRef.current = false;
      } catch { busyRef.current = false; }
    };
    const checkScroll = () => {
      if (scroll && scroll.scrollTop + scroll.clientHeight < scroll.scrollHeight - 24) {
        consecutive.current = 0; firedCount.current = null;
      } else trigger();
    };
    scroll?.addEventListener('scroll', checkScroll, { passive: true });
    if (edgeVisible) trigger();
    if (typeof IntersectionObserver === 'undefined') {
      const timer = setTimeout(trigger, 0);
      return () => { clearTimeout(timer); scroll?.removeEventListener('scroll', checkScroll); };
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) trigger();
      else { consecutive.current = 0; firedCount.current = null; busyRef.current = false; }
    }, { threshold: 0 });
    observer.observe(node);
    return () => { observer.disconnect(); scroll?.removeEventListener('scroll', checkScroll); };
  }, [enabled, hasMore, loadingMore, itemCount, edgeVisible, getScrollElement, resetKey]);
  return sentinelRef;
}
