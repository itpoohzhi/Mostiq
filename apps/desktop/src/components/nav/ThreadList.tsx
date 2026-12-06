import { useAutoLoadBottom } from '../../hooks/useAutoLoadBottom';
import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { observeElementRect as defaultObserveElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { type ThreadSummary } from '../../api';
import type { UndoNoticeFn } from '../menu/menuActions';
import { remeasureVirtualContainer } from '../../lib/virtualRemeasure';
import { ThreadRowItem } from './ThreadRow';
import { ThreadsEmptyState, type ThreadsEmptyReason } from './ThreadsEmptyState';

export interface ThreadListProps {
  threads: ThreadSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  threadMenu?: (thread: ThreadSummary) => ReactNode;
  onShowTechDetails?: (thread: ThreadSummary) => void;
  mmUrl?: string;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onUndoNotice?: UndoNoticeFn;
  /** REQ-08: причина пустого списка (§9.3), по умолчанию 'all'; loading — скелетон вместо пустого состояния. */
  emptyReason?: ThreadsEmptyReason;
  query?: string;
  onShowAll?: () => void;
  onClearQuery?: () => void;
  loading?: boolean;
  hasMore?: boolean; loadingMore?: boolean; onLoadMore?: () => void | Promise<void>; totalCount?: number | null;
}

const INITIAL_RECT = { width: 220, height: 680 };
const SIDEBAR_ROW_HEIGHT: Record<string, number> = { compact: 52, normal: 68, wide: 92 };

function measureRow(element: HTMLElement, entry: ResizeObserverEntry | undefined): number {
  const block = entry?.borderBoxSize?.[0]?.blockSize;
  if (block && block > 0) return Math.round(block);
  const h = element.getBoundingClientRect().height;
  return h > 0 ? Math.round(h) : estimateRowHeight();
}

function readSidebarMode(): string {
  return typeof document === 'undefined' ? 'normal' : document.documentElement?.dataset?.sidebar ?? 'normal';
}

function estimateRowHeight(): number {
  return SIDEBAR_ROW_HEIGHT[readSidebarMode()] ?? SIDEBAR_ROW_HEIGHT.normal;
}

/** Coalesces width and mode changes to one measurement and keeps the reader's offset. */
function useLayoutRemeasure(ref: RefObject<HTMLElement | null>, measure: () => void) {
  const measureRef = useRef(measure);
  measureRef.current = measure;
  const frameRef = useRef<number | null>(null);
  const queuedRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    const root = typeof document === 'undefined' ? null : document.documentElement;
    if (!el) return;
    const schedule = () => {
      if (frameRef.current !== null || queuedRef.current) return;
      const scrollTop = el.scrollTop;
      const run = () => {
        frameRef.current = null;
        queuedRef.current = false;
        measureRef.current();
        // A mode change must not become a scroll command; undo measure's adjustment.
        if (Math.abs(el.scrollTop - scrollTop) > 0.5) el.scrollTop = scrollTop;
      };
      if (typeof requestAnimationFrame === 'function') frameRef.current = requestAnimationFrame(run);
      else { queuedRef.current = true; queueMicrotask(run); }
    };
    let lastWidth = el.clientWidth > 0 ? el.clientWidth : INITIAL_RECT.width;
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width ?? el.clientWidth;
      if (width > 0 && Math.abs(width - lastWidth) > 0.5) { lastWidth = width; schedule(); }
    });
    observer?.observe(el);
    let lastMode = readSidebarMode();
    const mutations = root && typeof MutationObserver !== 'undefined' ? new MutationObserver(() => {
      const mode = readSidebarMode();
      if (mode !== lastMode) { lastMode = mode; schedule(); }
    }) : null;
    if (root) mutations?.observe(root, { attributes: true, attributeFilter: ['data-sidebar'] });
    return () => {
      observer?.disconnect();
      mutations?.disconnect();
      if (frameRef.current !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
      queuedRef.current = false;
    };
  }, [ref]);
}

/** Virtualized thread list with stable offsets and sibling row actions. */
export function ThreadList({ threads, selectedId, onSelect, threadMenu, onShowTechDetails, mmUrl, onReload, onNotice, onUndoNotice, emptyReason = 'all', query, onShowAll, onClearQuery, loading, hasMore, loadingMore, onLoadMore, totalCount }: ThreadListProps) {
  const listRef = useRef<HTMLElement>(null);
  const virtualizer = useVirtualizer({
    count: threads.length,
    getScrollElement: () => listRef.current,
    estimateSize: estimateRowHeight,
    measureElement: measureRow,
    overscan: 6,
    initialRect: INITIAL_RECT,
    observeElementRect: (instance, cb) => {
      if (typeof ResizeObserver === 'undefined') { cb(INITIAL_RECT); return () => {}; }
      return defaultObserveElementRect(instance, cb);
    },
    getItemKey: (index) => threads[index]?.id ?? index,
  });
  useLayoutRemeasure(listRef, () => remeasureVirtualContainer(virtualizer, listRef.current));

  const rows = virtualizer.getVirtualItems();
  const sentinel = useAutoLoadBottom({ hasMore, loadingMore, onLoadMore, itemCount: threads.length, edgeVisible: (rows.at(-1)?.index ?? -1) >= threads.length - 1, resetKey: `${emptyReason}:${query ?? ''}:${threads[0]?.id ?? ''}` });
  return (
    <aside ref={listRef} className="thread-list" aria-label="Треды" aria-busy={loadingMore || loading}>
      {threads.length === 0 ? (loading ? (
        <div data-testid="threads-skeleton" aria-busy="true">
          {[0, 1, 2].map((i) => <div key={i} className="skeleton-row" aria-hidden="true" />)}
        </div>
      ) : (
        <ThreadsEmptyState reason={emptyReason} query={query} onShowAll={onShowAll} onClearQuery={onClearQuery ?? onShowAll} />
      )) : (
        <ul style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', display: 'block' }}>
          {virtualizer.getVirtualItems().map((vRow) => {
            const thread = threads[vRow.index];
            if (!thread) return null;
            const position = { position: 'absolute' as const, top: 0, left: 0, width: '100%', paddingBottom: '6px', transform: `translateY(${vRow.start}px)` };
            return (
              <li key={vRow.key} data-index={vRow.index} ref={virtualizer.measureElement} style={position}>
                <ThreadRowItem thread={thread} selected={selectedId === thread.id} onSelect={onSelect} rightActionSlot={threadMenu?.(thread)} onShowTechDetails={onShowTechDetails} mmUrl={mmUrl} onReload={onReload} onNotice={onNotice} onUndoNotice={onUndoNotice} />
              </li>
            );
          })}
        </ul>
      )}
      <div ref={sentinel} data-testid="threads-load-more-sentinel" style={{ minHeight: 1 }} className="muted-text" role="status" aria-live="polite">{loadingMore ? 'Загрузка…' : totalCount != null ? (hasMore ? `${threads.length} из ${totalCount}` : `Всего ${totalCount}`) : null}</div>
    </aside>
  );
}

export default ThreadList;
