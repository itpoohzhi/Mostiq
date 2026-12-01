import { useRef } from 'react';
import { observeElementRect as defaultObserveElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { type ThreadSummary } from '../api';
import { ThreadRowItem } from './nav/ThreadRow';

export { Tabs, NavTabs, type TabsProps } from './nav/NavTabs';

export interface ThreadListProps {
  threads: ThreadSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

const EMPTY_RECT = { width: 300, height: 680 };

/** Virtualized thread list preserving keyboard/ARIA navigation and empty-state guidance. */
export function ThreadList({ threads, selectedId, onSelect }: ThreadListProps) {
  const listRef = useRef<HTMLElement>(null);
  const virtualizer = useVirtualizer({
    count: threads.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 84,
    overscan: 6,
    initialRect: EMPTY_RECT,
    observeElementRect: (instance, cb) => {
      if (typeof ResizeObserver === 'undefined') { cb(EMPTY_RECT); return () => {}; }
      return defaultObserveElementRect(instance, cb);
    },
    getItemKey: (index) => threads[index]?.id ?? index,
  });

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
