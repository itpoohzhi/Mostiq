import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { observeElementRect as defaultObserveElementRect, useVirtualizer } from '@tanstack/react-virtual';
import type { ThreadMessage } from '../api';
import { displayAuthorLabel } from '../lib/displayLabel';
import { BellOffIcon, CheckCheckIcon, CheckIcon } from './icons';

export interface BurstItem {
  kind: 'burst';
  id: string;
  author: string;
  messages: ThreadMessage[];
  startTs: number;
  endTs: number;
}

export interface SingleItem {
  kind: 'message';
  id: string;
  message: ThreadMessage;
}

export type FeedItem = BurstItem | SingleItem;

export function plural(count: number, forms: [string, string, string]): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return forms[0];
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return forms[1];
  return forms[2];
}

// Burst Coalescing: подряд идущие сообщения одного автора в окне 2 минуты.
export function coalesceBursts(messages: ThreadMessage[], windowMs = 120000, minSize = 3): FeedItem[] {
  const groups: ThreadMessage[][] = [];
  for (const message of messages) {
    const last = groups[groups.length - 1];
    const prev = last ? last[last.length - 1] : null;
    if (prev && prev.author === message.author && Math.abs(message.ts - prev.ts) <= windowMs) {
      last.push(message);
    } else {
      groups.push([message]);
    }
  }
  return groups.flatMap((group): FeedItem[] => {
    if (group.length >= minSize) {
      return [{
        kind: 'burst' as const,
        id: `burst-${group[0].id}`,
        author: group[0].author,
        messages: group,
        startTs: group[0].ts,
        endTs: group[group.length - 1].ts,
      }];
    }
    return group.map((message) => ({ kind: 'message' as const, id: message.id, message }));
  });
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function formatTimeMeta(ts: number): { short: string; iso: string; full: string } {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return { short: '', iso: '', full: '' };
  return {
    short: d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    iso: d.toISOString(),
    full: d.toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }),
  };
}

function isOwnMessage(message: ThreadMessage): boolean {
  return Boolean(message.is_me) || message.user_id === 'me';
}

const MessageRow = memo(function MessageRow({
  message,
  highlighted = false,
  canMarkReply = false,
  onMarkAnswered,
  onMarkNoReply,
}: {
  message: ThreadMessage;
  highlighted?: boolean;
  canMarkReply?: boolean;
  onMarkAnswered?: () => void;
  onMarkNoReply?: () => void;
}) {
  const mine = isOwnMessage(message);
  const cls = [mine ? 'message message-mine' : 'message message-other', highlighted ? 'message-highlighted' : ''].filter(Boolean).join(' ');
  const timeMeta = formatTimeMeta(message.ts);
  return (
    <article className={cls} data-message-id={message.id} data-highlighted={highlighted ? 'true' : undefined}>
      <header>
        {mine ? <span className="me-pill" aria-label="Отправлено из вашей сессии"><span>Вы</span><CheckCheckIcon size={13} aria-hidden /></span> : null}
        <strong>{displayAuthorLabel(message.author)}</strong>
        <time className="muted-text msg-time tabular-nums" dateTime={timeMeta.iso} title={timeMeta.full} style={{ fontVariantNumeric: 'tabular-nums' }}>{timeMeta.short}</time>
        {!mine && canMarkReply && (onMarkAnswered || onMarkNoReply) && (
          <span className="msg-reply-actions">
            {onMarkAnswered && <button type="button" className="msg-action-btn" data-testid="msg-answered-btn" onClick={onMarkAnswered}><CheckIcon size={13} aria-hidden /><span>Ответил</span></button>}
            {onMarkNoReply && <button type="button" className="msg-action-btn" data-testid="msg-no-reply-btn" onClick={onMarkNoReply}><BellOffIcon size={13} aria-hidden /><span>Без ответа</span></button>}
          </span>
        )}
      </header>
      <p className="message-text" style={{ overflowWrap: 'anywhere' }}>{message.text}</p>
    </article>
  );
});

export interface MessageFeedProps {
  messages: ThreadMessage[];
  threadId?: string | null;
  highlightMessageId?: string | null;
  scrollNonce?: number;
  totalPosts?: number;
  hasMoreBefore?: boolean;
  loadingMore?: boolean;
  canMarkReply?: boolean;
  onMarkAnswered?: () => void;
  onMarkNoReply?: () => void;
  onLoadMore?: () => void;
}

export default function MessageFeed({
  messages,
  threadId = null,
  highlightMessageId = null,
  scrollNonce = 0,
  totalPosts,
  hasMoreBefore = false,
  loadingMore = false,
  canMarkReply = false,
  onMarkAnswered,
  onMarkNoReply,
  onLoadMore,
}: MessageFeedProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const scrollRef = useRef<HTMLDivElement>(null);
  const items = useMemo(() => coalesceBursts(messages), [messages]);
  const lastScrolledKeyRef = useRef<string | null>(null);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 92,
    overscan: 8,
    initialRect: { width: 820, height: 640 },
    observeElementRect: (instance, cb) => {
      if (typeof ResizeObserver === 'undefined') {
        cb({ width: 820, height: 640 });
        return () => {};
      }
      return defaultObserveElementRect(instance, cb);
    },
    getItemKey: (index) => items[index]?.id ?? index,
  });

  useEffect(() => {
    setExpanded({});
  }, [threadId]);

  useEffect(() => {
    if (!threadId || items.length === 0) return;
    const scrollKey = `${threadId}:${highlightMessageId ?? ''}:${scrollNonce}`;
    if (lastScrolledKeyRef.current === scrollKey) return;
    let targetIdx = items.length - 1;
    let align: 'center' | 'end' = 'end';
    if (highlightMessageId) {
      const idx = items.findIndex((it) => (it.kind === 'message' ? it.id === highlightMessageId : it.messages.some((m) => m.id === highlightMessageId)));
      if (idx >= 0) {
        targetIdx = idx;
        align = 'center';
        const hitItem = items[idx];
        if (hitItem?.kind === 'burst') setExpanded((prev) => ({ ...prev, [hitItem.id]: true }));
      }
    }
    lastScrolledKeyRef.current = scrollKey;
    try { virtualizer.scrollToIndex(targetIdx, { align }); } catch { /* JSDOM */ }
  }, [threadId, highlightMessageId, scrollNonce, items, virtualizer]);

  const virtualRows = virtualizer.getVirtualItems();

  return (
    <div ref={scrollRef} className="feed-scroll" aria-label="Лента сообщений" data-testid="message-feed-scroll">
      {hasMoreBefore && onLoadMore && (
        <div className="feed-load-more">
          <button type="button" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore
              ? 'Загрузка…'
              : `Загрузить предыдущие (показано ${messages.length}${totalPosts ? ` из ${totalPosts}` : ''})`}
          </button>
        </div>
      )}
      {items.length === 0 && (
        <div className="empty-card">
          <p className="empty">Сообщений нет</p>
          <p className="empty-hint">В этом треде пока нет сообщений для отображения.</p>
        </div>
      )}
      {items.length > 0 && (
        <div
          className="feed-virtual-canvas"
          style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}
        >
          {virtualRows.map((vRow) => {
            const item = items[vRow.index];
            if (!item) return null;
            return (
              <div
                key={vRow.key}
                data-index={vRow.index}
                ref={virtualizer.measureElement}
                className="feed-row"
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${vRow.start}px)`,
                }}
              >
                {item.kind === 'message' ? (
                  <MessageRow message={item.message} highlighted={item.id === highlightMessageId} canMarkReply={canMarkReply} onMarkAnswered={onMarkAnswered} onMarkNoReply={onMarkNoReply} />
                ) : (() => {
                  const open = Boolean(expanded[item.id]);
                  const label = `${item.messages.length} ${plural(item.messages.length, ['сообщение', 'сообщения', 'сообщений'])}`;
                  const burstMine = item.messages[0] ? isOwnMessage(item.messages[0]) : false;
                  return (
                    <div className={burstMine ? 'burst burst-mine' : 'burst burst-other'} data-testid="burst">
                      <button
                        type="button"
                        className="burst-toggle"
                        data-testid="burst-toggle"
                        aria-expanded={open}
                        onClick={() => setExpanded((prev) => ({ ...prev, [item.id]: !prev[item.id] }))}
                      >
                        {open ? 'Свернуть' : 'Развернуть'}
                        {burstMine ? <>{' · '}<CheckCheckIcon size={13} aria-hidden />{' Вы'}</> : null}
                        {` · ${label} от ${displayAuthorLabel(item.author)}`}
                      </button>
                      <span className="muted-text msg-time tabular-nums" style={{ fontVariantNumeric: 'tabular-nums' }}>
                        {formatTime(item.startTs)}–{formatTime(item.endTs)}
                      </span>
                      {open && item.messages.map((message) => <MessageRow key={message.id} message={message} highlighted={message.id === highlightMessageId} canMarkReply={canMarkReply} onMarkAnswered={onMarkAnswered} onMarkNoReply={onMarkNoReply} />)}
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
