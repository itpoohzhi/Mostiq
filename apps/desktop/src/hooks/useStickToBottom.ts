import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

export const STICK_BOTTOM_PX = 48;
export const STICK_UNPIN_PX = 80;
export const STICK_PROGRAMMATIC_MS = 300;
export const STICK_SETTLE_MAX_MS = 1000;
const STABLE_FRAMES = 2;
const MAX_SETTLE_TICKS = 30;
const UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home']);

export interface AppendMeta { own?: boolean }

export interface UseStickToBottomOptions {
  scrollRef: RefObject<HTMLElement | null>;
  /** Полная высота содержимого (виртуализатор): рост при pinned → прилипание к низу. */
  totalSize: number;
  itemCount: number;
  /** Смена ключа (тред/канал) = новое открытие: pinned + цикл «успокоения» высоты. */
  resetKey?: string | null;
  /** Переход к конкретному посту: прилипание и settle отключены, пока не вернёмся вниз. */
  focusPostId?: string | null;
  scrollNonce?: number;
  enabled?: boolean;
}

export interface StickToBottom {
  pinned: boolean;
  unreadCount: number;
  /** Вызывать при живом добавлении count постов в конец ленты. */
  onAppend: (count: number, meta?: AppendMeta) => void;
  /** Подключить к onScroll контейнера. */
  handleScroll: () => void;
  scrollToBottom: () => void;
}

/** Общий автоскролл трёх лент: SSE-append, рост высоты, изоляция программного скролла от пользовательского. */
export function useStickToBottom({
  scrollRef, totalSize, itemCount, resetKey = null, focusPostId = null, scrollNonce = 0, enabled = true,
}: UseStickToBottomOptions): StickToBottom {
  const [pinned, setPinnedState] = useState(!focusPostId);
  const [unreadCount, setUnreadCount] = useState(0);
  const pinnedRef = useRef(!focusPostId);
  const programmaticUntil = useRef(0);
  const lastTop = useRef(0);
  const settleCancelled = useRef(false);
  const totalRef = useRef(totalSize);
  const countRef = useRef(itemCount);
  totalRef.current = totalSize;
  countRef.current = itemCount;

  const setPinned = useCallback((value: boolean) => {
    pinnedRef.current = value;
    setPinnedState(value);
    if (value) setUnreadCount(0);
  }, []);

  const snap = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    programmaticUntil.current = Date.now() + STICK_PROGRAMMATIC_MS;
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
  }, [scrollRef]);

  const unpin = useCallback(() => {
    settleCancelled.current = true;
    if (pinnedRef.current) setPinned(false);
  }, [setPinned]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.scrollTop;
    const previous = lastTop.current;
    lastTop.current = top;
    const distance = el.scrollHeight - top - el.clientHeight;
    if (distance <= STICK_BOTTOM_PX) {
      if (!pinnedRef.current) setPinned(true);
      return;
    }
    if (Date.now() < programmaticUntil.current) return;
    if (pinnedRef.current && top < previous && distance > STICK_UNPIN_PX) unpin();
  }, [scrollRef, setPinned, unpin]);

  const scrollToBottom = useCallback(() => {
    setPinned(true);
    snap();
  }, [setPinned, snap]);

  const onAppend = useCallback((count: number, meta?: AppendMeta) => {
    if (count <= 0) return;
    if (pinnedRef.current || meta?.own) {
      if (!pinnedRef.current) setPinned(true);
      snap();
      return;
    }
    setUnreadCount((value) => value + count);
  }, [setPinned, snap]);

  // Пользовательский скролл вверх (колесо, тач, клавиши) отвязывает от низа; программный — нет.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !enabled) return undefined;
    let touchY: number | null = null;
    const onWheel = (event: WheelEvent) => { if (event.deltaY < 0) unpin(); };
    const onTouchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY ?? null; };
    const onTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (touchY !== null && typeof y === 'number' && y > touchY) unpin();
      touchY = typeof y === 'number' ? y : touchY;
    };
    const onKeyDown = (event: KeyboardEvent) => { if (UP_KEYS.has(event.key)) unpin(); };
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('keydown', onKeyDown);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('keydown', onKeyDown);
    };
  }, [scrollRef, enabled, unpin]);

  // Рост высоты (measureElement, картинки, новые строки) при pinned — прилипаем, не отвязываясь.
  useLayoutEffect(() => {
    if (enabled && pinnedRef.current) snap();
  }, [totalSize, itemCount, enabled, snap]);

  // Открытие: pinned + прилипание по кадрам, пока высота не стабилизируется (2 кадра) или 1000 мс.
  useEffect(() => {
    settleCancelled.current = false;
    if (!enabled) return undefined;
    if (focusPostId) { settleCancelled.current = true; setPinned(false); return undefined; }
    setPinned(true);
    if (typeof requestAnimationFrame !== 'function') { snap(); return undefined; }
    let stopped = false;
    let stable = 0;
    let previous = -1;
    let frame = 0;
    let ticks = 0;
    let inTick = false;
    const startedAt = Date.now();
    const tick = () => {
      if (inTick || ticks >= MAX_SETTLE_TICKS || stopped || settleCancelled.current || !pinnedRef.current) return;
      ticks += 1;
      snap();
      const size = totalRef.current;
      stable = countRef.current > 0 && size === previous ? stable + 1 : 0;
      previous = size;
      if (ticks >= MAX_SETTLE_TICKS || stable >= STABLE_FRAMES || Date.now() - startedAt >= STICK_SETTLE_MAX_MS) return;
      inTick = true;
      try { frame = requestAnimationFrame(tick); } finally { inTick = false; }
    };
    frame = requestAnimationFrame(tick);
    return () => { stopped = true; if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame); };
  }, [resetKey, focusPostId, scrollNonce, enabled, setPinned, snap]);

  return { pinned, unreadCount, onAppend, handleScroll, scrollToBottom };
}
