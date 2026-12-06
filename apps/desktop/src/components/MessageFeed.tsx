import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MentionInteraction, ThreadMessage } from '../api';
import { buildGroupedFeed, type GroupedFeedItem, type SelfState } from '../lib/feedGrouping';
import { useAutoLoadTop } from '../hooks/useAutoLoadTop';
import { useScrollAnchor } from '../hooks/useScrollAnchor';
import { useStickToBottom } from '../hooks/useStickToBottom';
import { JumpToBottomPill } from './feed/FeedExtras';
import { MessageBubble } from './feed/MessageBubble';
import { PostRowMenu } from './feed/PostRowMenu';
import SelfUnknownBanner from './feed/SelfUnknownBanner';
import { StickyDayHeader } from './feed/StickyDayHeader';
import { useFeedVirtualizer } from './feed/useFeedVirtualizer';
import { useScrolledFlag } from './feed/useScrolledFlag';
import { formatFeedDayLabel, useStickyFeedDay } from './feed/useStickyFeedDay';
import { UNDO_WINDOW_MS, type ThreadTriageAction, type UndoNoticeFn } from './menu/menuActions';

export interface MessageFeedProps {
  messages: ThreadMessage[];
  threadId?: string | null;
  meUserId?: string | null;
  highlightMessageId?: string | null;
  scrollNonce?: number;
  totalPosts?: number;
  hasMoreBefore?: boolean;
  hasMoreAfter?: boolean;
  onLoadAfter?: () => void;
  loadingMore?: boolean;
  canMarkReply?: boolean;
  mmUrl?: string;
  pinned?: boolean;
  threadStatus?: string;
  density?: string;
  feedStyle?: string;
  mentionContext?: MentionInteraction;
  channelFeed?: boolean;
  onQuoteToDraft?: (message: ThreadMessage) => void;
  onReplyToPost?: (message: ThreadMessage) => void;
  onOpenReactionPicker?: (message: ThreadMessage) => void;
  onOpenThread?: (threadId: string, focusPostId?: string) => void;
  onScrolledChange?: (scrolled: boolean) => void;
  onJumpToMessage?: (targetId: string) => void;
  onTriageThread?: (action: ThreadTriageAction) => void;
  onMarkAnswered?: () => void;
  onMarkNoReply?: () => void;
  onLoadMore?: () => void;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onUndoNotice?: UndoNoticeFn;
  onConnectMm?: () => void;
}

const NOOP = () => {};
const UNDO_TOAST_STYLE = { position: 'fixed', right: 'var(--space-4)', bottom: 'var(--space-4)', zIndex: 60 } as const;
const selfAttr = (self: SelfState) => (self === null ? 'unknown' : String(self));
const findGroupedIndex = (items: readonly GroupedFeedItem[], id: string) => items.findIndex((it) => it.id === id);

function useLocalUndo(onUndoNotice?: UndoNoticeFn) {
  const [undo, setUndo] = useState<{ message: string; onUndo: () => void } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const emitUndo = useCallback<UndoNoticeFn>((notice) => {
    if (onUndoNotice) { onUndoNotice(notice); return; }
    if (timerRef.current) clearTimeout(timerRef.current);
    setUndo({ message: notice.message, onUndo: notice.onUndo });
    timerRef.current = setTimeout(() => setUndo(null), Math.max(notice.durationMs, UNDO_WINDOW_MS));
  }, [onUndoNotice]);
  const triggerUndo = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const action = undo?.onUndo;
    setUndo(null);
    action?.();
  }, [undo]);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);
  return { undo, emitUndo, triggerUndo };
}

export default function MessageFeed({
  messages, threadId = null, meUserId = null, highlightMessageId = null, scrollNonce = 0, totalPosts,
  hasMoreAfter = false, onLoadAfter, hasMoreBefore = false, loadingMore = false, mmUrl = '', pinned = false, threadStatus, density, feedStyle, mentionContext,
  channelFeed = false, onQuoteToDraft, onReplyToPost, onOpenReactionPicker, onOpenThread, onJumpToMessage, onTriageThread, onMarkAnswered, onMarkNoReply, onLoadMore, onReload, onNotice, onUndoNotice, onConnectMm, onScrolledChange,
}: MessageFeedProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolled = useScrolledFlag(scrollRef);
  useEffect(() => { onScrolledChange?.(scrolled); }, [onScrolledChange, scrolled]);
  const sentinelRef = useAutoLoadTop({ hasMoreBefore, loadingMore, onLoadMore });
  const [jumpTargetId, setJumpTargetId] = useState<string | null>(null);
  const [reactionPickerPostId, setReactionPickerPostId] = useState<string | null>(null);
  const items = useMemo(() => buildGroupedFeed(messages, meUserId, undefined, undefined, channelFeed), [messages, meUserId, channelFeed]);
  const { virtualizer, virtualItems, totalSize, measureElement } = useFeedVirtualizer({
    items, scrollRef, threadId: threadId ?? (highlightMessageId ? '__feed__' : null), highlightMessageId, scrollNonce, density, feedStyle, findItemIndex: findGroupedIndex,
  });
  const stickyDay = useStickyFeedDay(scrollRef, items, virtualItems);
  const scrollAnchor = useScrollAnchor(scrollRef);
  const { checkPosition } = scrollAnchor;
  useEffect(() => {
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(checkPosition) : null;
    if (frame === null) checkPosition();
    return () => { if (frame !== null) cancelAnimationFrame(frame); };
  }, [checkPosition, threadId, items.length, totalSize, highlightMessageId, scrollNonce]);
  // Автоскролл всех лент чата: pinned прилипает к низу на SSE-append и росте высоты, иначе копит «N новых».
  const stick = useStickToBottom({ scrollRef, totalSize, itemCount: items.length, resetKey: threadId, focusPostId: highlightMessageId, scrollNonce });
  const { onAppend } = stick;
  const appendBaseRef = useRef<{ key: string; ids: Set<string>; lastTs: number }>({ key: '', ids: new Set(), lastTs: 0 });
  useEffect(() => {
    const key = `${threadId ?? ''}|${highlightMessageId ?? ''}`, prev = appendBaseRef.current;
    if (prev.key === key && prev.ids.size > 0) {
      const fresh = messages.filter((m) => !prev.ids.has(m.id) && m.ts >= prev.lastTs);
      if (fresh.length > 0) onAppend(fresh.length, { own: fresh.some((m) => m.is_me === true || Boolean(meUserId && m.user_id === meUserId)) });
    }
    appendBaseRef.current = { key, ids: new Set(messages.map((m) => m.id)), lastTs: messages.at(-1)?.ts ?? 0 };
  }, [messages, threadId, highlightMessageId, meUserId, onAppend]);
  const showJumpToBottom = (!scrollAnchor.atBottom || stick.unreadCount > 0 || Boolean(hasMoreAfter)) && items.length > 0;
  const { undo, emitUndo, triggerUndo } = useLocalUndo(onUndoNotice);
  useEffect(() => { setJumpTargetId(null); setReactionPickerPostId(null); }, [threadId, highlightMessageId, scrollNonce]);
  const handleJump = useCallback((targetId: string) => {
    const idx = findGroupedIndex(items, targetId);
    if (idx >= 0) { setJumpTargetId(targetId); try { virtualizer.scrollToIndex(idx, { align: 'center' }); } catch { /* JSDOM */ } }
    onJumpToMessage?.(targetId);
  }, [items, virtualizer, onJumpToMessage]);
  const handleOpenReactions = useCallback((msg: ThreadMessage) => {
    setReactionPickerPostId(msg.id);
    onOpenReactionPicker?.(msg);
  }, [onOpenReactionPicker]);
  const activeHighlightId = jumpTargetId ?? highlightMessageId;
  return (
    <div ref={scrollRef} className="feed-scroll" aria-label="Лента сообщений" data-testid="message-feed-scroll" onScroll={() => { stickyDay.onScroll(); scrollAnchor.handleScroll(); stick.handleScroll(); }}>
      <SelfUnknownBanner meUserId={meUserId} onConnectMm={onConnectMm ?? NOOP} />
      {hasMoreBefore && onLoadMore ? <div ref={sentinelRef} className="feed-top-sentinel" data-testid="feed-top-sentinel" data-total-posts={totalPosts ?? undefined} data-loading={loadingMore ? 'true' : undefined} aria-hidden="true" /> : null}
      {loadingMore ? <div className="feed-top-status" role="status" data-testid="feed-top-loading">Загрузка истории…</div> : null}
      <StickyDayHeader label={stickyDay.label} visible={stickyDay.visible} />
      {items.length === 0 ? (
        <div className="empty-card"><p className="empty">Сообщений нет</p><p className="empty-hint">В этом треде пока нет сообщений для отображения.</p></div>
      ) : (
        <div className="feed-virtual-canvas" style={{ height: `${totalSize}px`, position: 'relative', width: '100%' }}>
          {virtualItems.map((vRow) => {
            const item = items[vRow.index];
            if (!item) return null;
            const threadKey = threadId || item.message.root_id || item.message.id;
            const rowMenu = <PostRowMenu message={item.message} threadKey={threadKey} mmUrl={mmUrl} pinned={pinned} threadStatus={threadStatus} self={item.self} scrollRef={scrollRef} onQuoteToDraft={onQuoteToDraft} onReplyToPost={onReplyToPost} onOpenReactionPicker={handleOpenReactions} onOpenThread={channelFeed ? onOpenThread : undefined} onTriageThread={onTriageThread} onMarkAnswered={onMarkAnswered} onMarkNoReply={onMarkNoReply} onReload={onReload} onNotice={onNotice} onUndoNotice={emitUndo} />;
            const showDay = vRow.index === 0 || item.isDayStart;
            const dayLabel = showDay ? formatFeedDayLabel(item.message.ts) : '';
            return (
              <div key={vRow.key} data-index={vRow.index} data-row-key={item.id} data-self={selfAttr(item.self)} data-group-position={item.groupPosition} ref={measureElement} className="feed-row" style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vRow.start}px)` }}>
                {showDay && dayLabel && <div className="feed-day-separator" data-testid={`day-sep-${item.id}`}>{dayLabel}</div>}
                <MessageBubble message={item.message} self={item.self} highlighted={item.id === activeHighlightId} groupPosition={item.groupPosition} replyQuote={item.quote} hasMoreBefore={hasMoreBefore} loadingMore={loadingMore} onJumpToMessage={handleJump} onLoadMore={onLoadMore} actionsSlot={rowMenu} mentionContext={mentionContext} onNotice={onNotice} reactionPickerOpen={reactionPickerPostId === item.message.id} onCloseReactionPicker={() => setReactionPickerPostId(null)} onOpenThread={channelFeed ? onOpenThread : undefined} channelFeed={channelFeed} />
              </div>
            );
          })}
        </div>
      )}
      {undo && (<div className="toast" role="status" data-testid="msg-undo-toast" style={UNDO_TOAST_STYLE}><span className="toast__body">{undo.message}</span><button type="button" className="btn-secondary" data-testid="msg-undo-btn" onClick={triggerUndo}>Отменить</button></div>)}
      <JumpToBottomPill visible={showJumpToBottom} unreadCount={stick.unreadCount} onClick={() => { stick.scrollToBottom(); scrollAnchor.scrollToBottom(); if (hasMoreAfter) onLoadAfter?.(); }} />
    </div>
  );
}
