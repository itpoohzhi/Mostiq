import { useCallback, useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react';
import { observeElementRect as defaultObserveElementRect, useVirtualizer, type VirtualItem, type Virtualizer } from '@tanstack/react-virtual';
import { remeasureVirtualContainer } from '../../lib/virtualRemeasure';

export const FEED_INITIAL_RECT = { width: 820, height: 640 } as const;
const DENSITY_ESTIMATE: Record<string, number> = { compact: 76, cozy: 92, roomy: 112 };
const LAYOUT_ATTRS = ['data-density', 'data-feed', 'data-bubble-radius', 'data-theme', 'data-sidebar', 'data-message-layout', 'data-bubble-tail', 'style'];

interface AnchorEntry { id: string; index: number; start: number }
interface AnchorSnapshot { threadId: string | null; anchors: AnchorEntry[] }
interface TargetCallbacks<T> {
  findItemIndex?: (items: readonly T[], messageId: string) => number;
  onRevealTarget?: (item: T) => void;
}

export interface UseFeedVirtualizerOptions<T extends { message: { id: string } }> {
  items: readonly T[];
  scrollRef: RefObject<HTMLDivElement | null>;
  threadId?: string | null;
  highlightMessageId?: string | null;
  scrollNonce?: number;
  density?: string;
  feedStyle?: string;
  overscan?: number;
  findItemIndex?: (items: readonly T[], messageId: string) => number;
  onRevealTarget?: (item: T) => void;
}

export interface UseFeedVirtualizerResult {
  virtualizer: Virtualizer<HTMLDivElement, HTMLElement>;
  virtualItems: VirtualItem[];
  totalSize: number;
  measureElement: (node: HTMLElement | null) => void;
}

function estimateRowHeight(density?: string): number {
  const mode = density ?? (typeof document !== 'undefined' ? document.documentElement?.dataset?.density : undefined) ?? 'cozy';
  return DENSITY_ESTIMATE[mode] ?? DENSITY_ESTIMATE.cozy;
}

function measureRowElement(element: HTMLElement, entry: ResizeObserverEntry | undefined, instance: Virtualizer<HTMLDivElement, HTMLElement>): number {
  const box = entry?.borderBoxSize?.[0];
  if (box && box.blockSize > 0) return Math.round(box.blockSize);
  const height = element.getBoundingClientRect().height;
  return height > 0 ? Math.round(height) : instance.options.estimateSize(0);
}

function readLayoutSignature(): string {
  if (typeof document === 'undefined' || !document.documentElement) return '';
  const { dataset, style } = document.documentElement;
  return [dataset.density ?? '', dataset.feed ?? '', dataset.bubbleRadius ?? '', dataset.theme ?? '', dataset.sidebar ?? '', dataset.messageLayout ?? '', dataset.bubbleTail ?? '', style.getPropertyValue('--bubble-pad-y'), style.getPropertyValue('--bubble-pad-x'), style.getPropertyValue('--feed-gap'), style.getPropertyValue('--bubble-max-w'), style.getPropertyValue('--message-font-size')].join('|');
}

function findShiftedAnchor<T extends { message: { id: string } }>(items: readonly T[], anchors: readonly AnchorEntry[], findItemIndex?: (list: readonly T[], id: string) => number) {
  for (const anchor of anchors) {
    let nextIndex = items.findIndex((item) => item.message.id === anchor.id);
    if (nextIndex < 0 && findItemIndex) nextIndex = findItemIndex(items, anchor.id);
    if (nextIndex > anchor.index) return { prevStart: anchor.start, nextIndex };
  }
  return null;
}

function useLayoutRemeasure(scrollRef: RefObject<HTMLDivElement | null>, measureFn: () => void, layoutPropKey: string) {
  const measureRef = useRef(measureFn);
  measureRef.current = measureFn;
  const rafRef = useRef<number | null>(null);
  const queuedRef = useRef(false);
  const prevKeyRef = useRef(layoutPropKey);

  const scheduleMeasure = useCallback(() => {
    if (rafRef.current !== null || queuedRef.current) return;
    if (typeof requestAnimationFrame === 'function') {
      rafRef.current = requestAnimationFrame(() => { rafRef.current = null; measureRef.current(); });
    } else {
      queuedRef.current = true;
      queueMicrotask(() => { queuedRef.current = false; measureRef.current(); });
    }
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    let lastWidth = el && el.clientWidth > 0 ? el.clientWidth : FEED_INITIAL_RECT.width;
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width ?? el.clientWidth;
      if (width > 0 && Math.abs(width - lastWidth) > 0.5) { lastWidth = width; scheduleMeasure(); }
    }) : null;
    if (el) ro?.observe(el);
    let lastSig = readLayoutSignature();
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    const mo = root && typeof MutationObserver !== 'undefined' ? new MutationObserver(() => {
      const sig = readLayoutSignature();
      if (sig !== lastSig) { lastSig = sig; scheduleMeasure(); }
    }) : null;
    if (root) mo?.observe(root, { attributes: true, attributeFilter: LAYOUT_ATTRS });
    return () => {
      ro?.disconnect(); mo?.disconnect();
      if (rafRef.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafRef.current);
      rafRef.current = null; queuedRef.current = false;
    };
  }, [scrollRef, scheduleMeasure]);

  useEffect(() => {
    if (prevKeyRef.current !== layoutPropKey) { prevKeyRef.current = layoutPropKey; scheduleMeasure(); }
  }, [layoutPropKey, scheduleMeasure]);
}

function usePrependAnchor<T extends { message: { id: string } }>(scrollRef: RefObject<HTMLDivElement | null>, virtualizer: Virtualizer<HTMLDivElement, HTMLElement>, items: readonly T[], threadId: string | null, callbacksRef: MutableRefObject<TargetCallbacks<T>>) {
  const snapshotRef = useRef<AnchorSnapshot | null>(null);
  useLayoutEffect(() => {
    const prev = snapshotRef.current, scrollEl = scrollRef.current;
    if (scrollEl && prev && prev.threadId === threadId && items.length > 0 && prev.anchors.length > 0 && items[0]?.message.id !== prev.anchors[0].id) {
      const shifted = findShiftedAnchor(items, prev.anchors, callbacksRef.current.findItemIndex);
      const nextStart = shifted ? virtualizer.getOffsetForIndex(shifted.nextIndex, 'start')?.[0] : undefined;
      if (shifted && typeof nextStart === 'number' && nextStart > shifted.prevStart) {
        const nextScrollTop = scrollEl.scrollTop + (nextStart - shifted.prevStart);
        scrollEl.scrollTop = nextScrollTop;
        try { virtualizer.scrollToOffset(nextScrollTop, { align: 'start' }); } catch { /* JSDOM */ }
      }
    }
    const anchors: AnchorEntry[] = [];
    for (let i = 0; i < Math.min(items.length, 3); i += 1) {
      anchors.push({ id: items[i].message.id, index: i, start: virtualizer.getOffsetForIndex(i, 'start')?.[0] ?? 0 });
    }
    snapshotRef.current = { threadId, anchors };
  }, [items, threadId, scrollRef, virtualizer, callbacksRef]);
}

/** Virtualizer hook for MessageFeed: width/density rAF remeasure, prepend anchor preservation, and target scrolling. */
export function useFeedVirtualizer<T extends { message: { id: string } }>({
  items, scrollRef, threadId = null, highlightMessageId = null, scrollNonce = 0,
  density, feedStyle, overscan = 8, findItemIndex, onRevealTarget,
}: UseFeedVirtualizerOptions<T>): UseFeedVirtualizerResult {
  const callbacksRef = useRef<TargetCallbacks<T>>({ findItemIndex, onRevealTarget });
  callbacksRef.current = { findItemIndex, onRevealTarget };
  const lastScrolledKeyRef = useRef<string | null>(null);
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLElement>({
    count: items.length, getScrollElement: () => scrollRef.current, estimateSize: () => estimateRowHeight(density),
    measureElement: measureRowElement, overscan, initialRect: FEED_INITIAL_RECT,
    observeElementRect: (inst, cb) => (typeof ResizeObserver === 'undefined' ? (cb(FEED_INITIAL_RECT), () => {}) : defaultObserveElementRect(inst, cb)),
    getItemKey: (index) => items[index].message.id,
  });
  useLayoutRemeasure(scrollRef, () => remeasureVirtualContainer(virtualizer, scrollRef.current), `${density ?? ''}|${feedStyle ?? ''}`);
  usePrependAnchor(scrollRef, virtualizer, items, threadId, callbacksRef);
  useEffect(() => {
    if (!threadId || items.length === 0) return;
    const scrollKey = `${threadId}:${highlightMessageId ?? ''}:${scrollNonce}`;
    if (lastScrolledKeyRef.current === scrollKey) return;
    let targetIdx = items.length - 1, align: 'center' | 'end' = 'end';
    if (highlightMessageId) {
      const finder = callbacksRef.current.findItemIndex;
      const idx = finder ? finder(items, highlightMessageId) : items.findIndex((it) => it.message.id === highlightMessageId);
      if (idx < 0) return;
      targetIdx = idx;
      align = 'center';
      callbacksRef.current.onRevealTarget?.(items[idx]);
    }
    lastScrolledKeyRef.current = scrollKey;
    try { virtualizer.scrollToIndex(targetIdx, { align }); } catch { /* JSDOM */ }
  }, [threadId, highlightMessageId, scrollNonce, items, virtualizer]);
  return { virtualizer, virtualItems: virtualizer.getVirtualItems(), totalSize: virtualizer.getTotalSize(), measureElement: virtualizer.measureElement };
}
