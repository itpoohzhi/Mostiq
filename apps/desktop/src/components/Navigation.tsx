import { useRef, type RefObject } from 'react';
import { observeElementRect as defaultObserveElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { TABS, type TabKey, type ThreadSummary } from '../api';
import { ThreadRowItem } from './nav/ThreadRow';

interface TabsProps {
  value: TabKey;
  navMode?: 'inbox' | 'channels';
  onChange: (tab: TabKey) => void;
  onToggleChannels?: () => void;
  searchQuery?: string;
  searchLlm?: boolean;
  onSearchQueryChange?: (value: string) => void;
  onSearchLlmChange?: (value: boolean) => void;
  onOpenSearch?: () => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
}

/** Triage navigation tabs with channels toggle, 2px underline styling, and inline quick search. */
export function Tabs({
  value, navMode = 'inbox', onChange, onToggleChannels,
  searchQuery = '', searchLlm = false, onSearchQueryChange, onSearchLlmChange, onOpenSearch, searchInputRef,
}: TabsProps) {
  return (
    <div className="tabs" role="tablist" aria-label="Вкладки триажа">
      {TABS.map((tab) => {
        const active = navMode === 'inbox' && value === tab.key;
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={active}
            className={active ? 'tab tab-active' : 'tab'}
            onClick={() => onChange(tab.key)}
          >
            {tab.label}
          </button>
        );
      })}
      {onToggleChannels && (
        <>
          <span className="tabs-divider" aria-hidden="true" />
          <button
            type="button"
            role="tab"
            data-testid="toggle-channels-btn"
            aria-selected={navMode === 'channels'}
            className={navMode === 'channels' ? 'tab tab-active tab-channels' : 'tab tab-channels'}
            onClick={onToggleChannels}
          >
            Каналы
          </button>
        </>
      )}
      {onSearchQueryChange && (
        <div className="tabs-search">
          <input
            ref={searchInputRef}
            type="search"
            className="tabs-search-input"
            data-testid="topbar-search-input"
            aria-label="Поиск по сообщениям"
            placeholder="Поиск ⌘K…"
            value={searchQuery}
            onChange={(e) => onSearchQueryChange(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') onOpenSearch?.(); }}
          />
          {onSearchLlmChange && (
            <label className="field-inline" title="Поиск с LLM-ассистентом">
              <input
                type="checkbox"
                data-testid="topbar-search-llm"
                checked={searchLlm}
                onChange={(e) => onSearchLlmChange(e.target.checked)}
              />
              LLM
            </label>
          )}
          <button type="button" data-testid="topbar-search-submit" onClick={() => onOpenSearch?.()}>Найти</button>
        </div>
      )}
    </div>
  );
}

interface ThreadListProps {
  threads: ThreadSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** Virtualized thread list preserving keyboard/ARIA navigation and empty-state guidance. */
export function ThreadList({ threads, selectedId, onSelect }: ThreadListProps) {
  const listRef = useRef<HTMLElement>(null);
  const virtualizer = useVirtualizer({
    count: threads.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 84,
    overscan: 6,
    initialRect: { width: 300, height: 680 },
    observeElementRect: (instance, cb) => {
      if (typeof ResizeObserver === 'undefined') {
        cb({ width: 300, height: 680 });
        return () => {};
      }
      return defaultObserveElementRect(instance, cb);
    },
    getItemKey: (index) => threads[index]?.id ?? index,
  });

  return (
    <aside ref={listRef} className="thread-list" aria-label="Треды">
      {threads.length === 0 && (
        <div className="empty-card">
          <p className="empty">Нет тредов в этой вкладке</p>
          <p className="empty-hint">Переключите фильтр или выполните синхронизацию с Mattermost.</p>
        </div>
      )}
      {threads.length > 0 && (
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
