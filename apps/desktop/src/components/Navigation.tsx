import { memo, useRef, type RefObject } from 'react';
import { observeElementRect as defaultObserveElementRect, useVirtualizer } from '@tanstack/react-virtual';
import { TABS, type TabKey, type ThreadSummary } from '../api';
import { displayChannelLabel, displayThreadTitle, isRawTechnicalId } from '../lib/displayLabel';
import { formatThreadStatusLabel, type ThreadStatusTone } from '../lib/statusLabels';
import { AlertTriangleIcon, BellOffIcon, CheckIcon, HashIcon, MessageSquareIcon, PinIcon } from './icons';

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

type PillIcon = 'bell-off' | 'message' | 'alert' | 'pin' | 'check';

interface ReplyPill {
  cls: string;
  tone: ThreadStatusTone;
  icon: PillIcon;
  text: string;
  title?: string;
}

const NEEDS_REPLY_CODE_MAP: Record<string, { icon: PillIcon; text: string }> = {
  direct: { icon: 'message', text: 'ЛС' },
  mention: { icon: 'alert', text: 'Пинг @вы' },
  reply_to_me: { icon: 'message', text: 'Ответ вам' },
  manual: { icon: 'pin', text: 'Вручную' },
};

function formatReplyPill(thread: ThreadSummary): ReplyPill | null {
  if (thread.triage_status === 'no_reply_needed' || thread.status === 'no_reply_needed' || thread.status === 'not_needed') {
    const meta = formatThreadStatusLabel('no_reply_needed');
    return { cls: 'reply-pill skip', tone: meta.tone, icon: 'bell-off', text: meta.label };
  }
  if (thread.needs_reply_reason && thread.needs_reply !== false) {
    const meta = formatThreadStatusLabel('needs_reply');
    const mapped = thread.needs_reply_code ? NEEDS_REPLY_CODE_MAP[thread.needs_reply_code] : undefined;
    return { cls: 'reply-pill wait', tone: meta.tone, icon: mapped?.icon ?? 'alert', text: mapped?.text ?? meta.label, title: thread.needs_reply_reason };
  }
  if (thread.triage_status === 'answered' || thread.status === 'answered' || thread.status === 'replied') {
    const meta = formatThreadStatusLabel('answered');
    return { cls: 'reply-pill mine', tone: meta.tone, icon: 'check', text: meta.label };
  }
  if (thread.last_is_me) {
    const meta = formatThreadStatusLabel('replied');
    return { cls: 'reply-pill mine', tone: meta.tone, icon: 'check', text: 'Вы ответили' };
  }
  if (thread.status === 'needs_reply' || thread.status === 'waiting') {
    const meta = formatThreadStatusLabel(thread.status);
    return { cls: 'reply-pill wait', tone: meta.tone, icon: 'alert', text: meta.label };
  }
  return null;
}

function PillIconView({ icon }: { icon: PillIcon }) {
  if (icon === 'bell-off') return <BellOffIcon size={11} aria-hidden />;
  if (icon === 'message') return <MessageSquareIcon size={11} aria-hidden />;
  if (icon === 'pin') return <PinIcon size={11} aria-hidden />;
  if (icon === 'check') return <CheckIcon size={11} aria-hidden />;
  return <AlertTriangleIcon size={11} aria-hidden />;
}

function formatTimestamp(value?: number | null): { dateTime: string; label: string } | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  const date = new Date(value < 1e12 ? value * 1000 : value);
  if (Number.isNaN(date.getTime())) return null;
  return {
    dateTime: date.toISOString(),
    label: date.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }),
  };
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
  const title = displayThreadTitle({
    title: isRawTechnicalId(thread.title) ? thread.resolved_display_name : thread.title,
    preview: thread.preview,
    is_dm: thread.is_dm,
  });
  const place = displayChannelLabel(thread);
  const timestamp = formatTimestamp(thread.last_post_at ?? thread.last_ts);
  const cleanPreview = thread.preview && !isRawTechnicalId(thread.preview) ? thread.preview : '';
  const unread = thread.unread ?? thread.unread_count ?? 0;

  return (
    <button
      type="button"
      className={selected ? 'thread-item thread-item-active' : 'thread-item'}
      aria-current={selected}
      onClick={() => onSelect(thread.id)}
    >
      <span className="thread-title">{title}</span>
      <span className="thread-meta-row">
        <span className="thread-meta">
          {thread.is_dm ? (
            <><MessageSquareIcon size={12} aria-hidden /><span>ЛС</span><span aria-hidden="true"> · </span><span>{place}</span></>
          ) : (
            <><HashIcon size={12} aria-hidden /><span>{place}</span></>
          )}
          {timestamp && (
            <>
              <span aria-hidden="true"> · </span>
              <time className="tabular-nums" style={{ fontVariantNumeric: 'tabular-nums' }} dateTime={timestamp.dateTime} title={timestamp.dateTime}>
                {timestamp.label}
              </time>
            </>
          )}
        </span>
        {pill && (
          <span className={pill.cls} title={pill.title}>
            <span className={`status-dot status-dot--${pill.tone}`} aria-hidden="true" />
            <PillIconView icon={pill.icon} />
            <span>{pill.text}</span>
          </span>
        )}
      </span>
      {cleanPreview ? (
        <span className="thread-preview">
          {thread.last_is_me && !cleanPreview.startsWith('Вы:') ? `Вы: ${cleanPreview}` : cleanPreview}
        </span>
      ) : null}
      {unread > 0 ? <span className="badge tabular-nums" style={{ fontVariantNumeric: 'tabular-nums' }}>{unread}</span> : null}
    </button>
  );
});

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
                <ThreadRowItem thread={thread} selected={selectedId === thread.id} onSelect={onSelect} />
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
