import { useEffect, useRef, type RefObject } from 'react';
import { observeElementRect as defaultObserveElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { type ThreadSummary } from '../../api';
import { ThreadRowItem } from './ThreadRow';

export interface ThreadListProps {
  threads: ThreadSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const INITIAL_RECT = { width: 220, height: 680 };
const SIDEBAR_ROW_HEIGHT: Record<string, number> = {
  compact: 44,
  normal: 64,
  wide: 88,
};

function estimateRowHeight(): number {
  if (typeof document === 'undefined') return SIDEBAR_ROW_HEIGHT.normal;
  const mode = document.documentElement?.dataset?.sidebar ?? '';
  return SIDEBAR_ROW_HEIGHT[mode] ?? SIDEBAR_ROW_HEIGHT.normal;
}

function useWidthRemeasure(ref: RefObject<HTMLElement | null>, onResizeWidth: () => void) {
  const callbackRef = useRef(onResizeWidth);
  callbackRef.current = onResizeWidth;

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let lastWidth = el.clientWidth > 0 ? el.clientWidth : INITIAL_RECT.width;
    const observer = new ResizeObserver((entries) => {
      const nextWidth = entries[0]?.contentRect?.width ?? el.clientWidth;
      if (Math.abs(nextWidth - lastWidth) > 0.5) {
        lastWidth = nextWidth;
        callbackRef.current();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
}

/** Virtualized thread list preserving keyboard/ARIA navigation and empty-state guidance. */
export function ThreadList({ threads, selectedId, onSelect }: ThreadListProps) {
  const listRef = useRef<HTMLElement>(null);
  const virtualizer = useVirtualizer({
    count: threads.length,
    getScrollElement: () => listRef.current,
    estimateSize: estimateRowHeight,
    overscan: 6,
    initialRect: INITIAL_RECT,
    observeElementRect: (instance, cb) => {
      if (typeof ResizeObserver === 'undefined') { cb(INITIAL_RECT); return () => {}; }
      return defaultObserveElementRect(instance, cb);
    },
    getItemKey: (index) => threads[index]?.id ?? index,
  });
  useWidthRemeasure(listRef, () => virtualizer.measure());

  return (
    <aside ref={listRef} className="thread-list" aria-label="Треды">
      {threads.length === 0 ? (
        <div className="empty-card">
          <p className="empty">Нет тредов в этой вкладке</p>
          <p className="empty-hint">Переключите фильтр или выполните синхронизацию с Mattermost.</p>
        </div>
      ) : (
        <ul style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', display: 'block' }}>
          {virtualizer.getVirtualItems().map((vRow) => {
            const thread = threads[vRow.index];
            if (!thread) return null;
            const position = { position: 'absolute' as const, top: 0, left: 0, width: '100%', paddingBottom: '6px', transform: `translateY(${vRow.start}px)` };
            return (
              <li key={vRow.key} data-index={vRow.index} ref={virtualizer.measureElement} style={position}>
                <ThreadRowItem thread={thread} selected={selectedId === thread.id} onSelect={onSelect} />
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

export default ThreadList;
