import { memo, useRef, type RefObject } from 'react';
import { observeElementRect as defaultObserveElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { TABS, type TabKey, type ThreadSummary } from '../api';

interface TabsProps {
  value: TabKey;
  onChange: (tab: TabKey) => void;
  searchQuery?: string;
  searchLlm?: boolean;
  onSearchQueryChange?: (value: string) => void;
  onSearchLlmChange?: (value: boolean) => void;
  onOpenSearch?: () => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
}

export function Tabs({
  value,
  onChange,
  searchQuery = '',
  searchLlm = false,
  onSearchQueryChange,
  onSearchLlmChange,
  onOpenSearch,
  searchInputRef,
}: TabsProps) {
  return (
    <div className="tabs" role="tablist" aria-label="Вкладки триажа">
      {TABS.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={value === tab.key}
          className={value === tab.key ? 'tab tab-active' : 'tab'}
          onClick={() => onChange(tab.key)}
        >
          {tab.label}
        </button>
      ))}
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
          <button type="button" data-testid="topbar-search-submit" onClick={() => onOpenSearch?.()}>
            Найти
          </button>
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

function formatReplyPill(thread: ThreadSummary): { cls: string; text: string; title?: string } | null {
  if (thread.triage_status === 'no_reply_needed') return { cls: 'reply-pill skip', text: '✕ Ответ не нужен' };
  if (thread.needs_reply_reason && thread.needs_reply !== false) {
    const shortMap: Record<string, string> = {
      direct: '💬 ЛС',
      mention: '📣 Пинг @вы',
      reply_to_me: '↩️ Ответ вам',
      manual: '📌 Вручную',
    };
    const label = (thread.needs_reply_code && shortMap[thread.needs_reply_code]) || '⏳ Нужен ответ';
    return { cls: 'reply-pill wait', text: label, title: thread.needs_reply_reason };
  }
  if (thread.triage_status === 'answered') return { cls: 'reply-pill mine', text: '✓ Ответил' };
  if (thread.last_is_me) return { cls: 'reply-pill mine', text: '✓ Вы ответили' };
  return null;
}

const ThreadRowItem = memo(function ThreadRowItem({
  thread,
  selected,
  onSelect,
}: {
  thread: ThreadSummary;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const pill = formatReplyPill(thread);
  return (
    <button
      type="button"
      className={selected ? 'thread-item thread-item-active' : 'thread-item'}
      aria-current={selected}
      onClick={() => onSelect(thread.id)}
    >
      <span className="thread-title">{thread.title}</span>
      <span className="thread-meta-row">
        <span className="thread-meta">
          {thread.is_dm
            ? `💬 ЛС · ${thread.resolved_display_name ?? 'Личные сообщения'}`
            : `# ${thread.channel_name ?? 'канал'}`}
        </span>
        {pill && <span className={pill.cls} title={pill.title}>{pill.text}</span>}
      </span>
      {thread.preview ? (
        <span className="thread-preview">
          {thread.last_is_me && !thread.preview.startsWith('Вы:') ? `Вы: ${thread.preview}` : thread.preview}
        </span>
      ) : null}
      {thread.unread ? <span className="badge">{thread.unread}</span> : null}
    </button>
  );
});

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
      {threads.length === 0 && <p className="empty">Нет тредов в этой вкладке</p>}
      {threads.length > 0 && (
        <ul style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', display: 'block' }}>
          {virtualizer.getVirtualItems().map((vRow) => {
            const thread = threads[vRow.index];
            if (!thread) return null;
            return (
              <li
                key={vRow.key}
                data-index={vRow.index}
                ref={virtualizer.measureElement}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  paddingBottom: '6px',
                  transform: `translateY(${vRow.start}px)`,
                }}
              >
                <ThreadRowItem
                  thread={thread}
                  selected={selectedId === thread.id}
                  onSelect={onSelect}
                />
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
