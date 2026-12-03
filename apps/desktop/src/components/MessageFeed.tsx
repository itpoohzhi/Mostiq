import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { MentionInteraction, ThreadMessage } from '../api';
import { buildGroupedFeed, type GroupedFeedItem, type SelfState } from '../lib/feedGrouping';
import { MessageBubble } from './feed/MessageBubble';
import SelfUnknownBanner from './feed/SelfUnknownBanner';
import { useFeedVirtualizer } from './feed/useFeedVirtualizer';
import { DotMenu } from './menu/DotMenu';
import { UNDO_WINDOW_MS, type ThreadTriageAction, type UndoNoticeFn } from './menu/menuActions';
import { buildPostMenuItems, type PostMenuEntry } from './menu/postMenuItems';

export interface MessageFeedProps {
  messages: ThreadMessage[];
  threadId?: string | null;
  meUserId?: string | null;
  highlightMessageId?: string | null;
  scrollNonce?: number;
  totalPosts?: number;
  hasMoreBefore?: boolean;
  loadingMore?: boolean;
  canMarkReply?: boolean;
  mmUrl?: string;
  pinned?: boolean;
  threadStatus?: string;
  density?: string;
  feedStyle?: string;
  /** AD-005: единый DTO интерактива @упоминаний (чисто локальный, 0 вызовов к MM). */
  mentionContext?: MentionInteraction; channelFeed?: boolean;
  onQuoteToDraft?: (message: ThreadMessage) => void; onReplyToPost?: (message: ThreadMessage) => void;
  onOpenReactionPicker?: (message: ThreadMessage) => void; onJumpToMessage?: (targetId: string) => void;
  onTriageThread?: (action: ThreadTriageAction) => void;
  onMarkAnswered?: () => void;
  onMarkNoReply?: () => void;
  onLoadMore?: () => void;
  onReload?: () => void;
  onNotice?: (message: string) => void;
  onUndoNotice?: UndoNoticeFn;
  onConnectMm?: () => void;
}

interface UndoToastState { message: string; onUndo: () => void }
interface RowMenuProps {
  message: ThreadMessage; threadKey: string; mmUrl: string; pinned: boolean; threadStatus?: string; self: SelfState;
  scrollRef: RefObject<HTMLDivElement | null>;
  onQuoteToDraft?: (message: ThreadMessage) => void;
  onReplyToPost?: (message: ThreadMessage) => void;
  onOpenReactionPicker?: (message: ThreadMessage) => void;
  onTriageThread?: (action: ThreadTriageAction) => void;
  onMarkAnswered?: () => void; onMarkNoReply?: () => void;
  onReload?: () => void; onNotice?: (message: string) => void; onUndoNotice: UndoNoticeFn;
}

const NOOP = () => {};
const UNDO_TOAST_STYLE = { position: 'fixed', right: 'var(--space-4)', bottom: 'var(--space-4)', zIndex: 60 } as const;
const TRIAGE_BY_ID: Readonly<Record<string, ThreadTriageAction>> = { 'thread-answered': 'answered', 'thread-no-reply': 'no_reply_needed', 'thread-reopen': 'reopen' };
const selfAttr = (self: SelfState) => (self === null ? 'unknown' : String(self));
const findGroupedIndex = (items: readonly GroupedFeedItem[], id: string) => items.findIndex((it) => it.id === id);

const PostRowMenu = memo(function PostRowMenu({
  message, threadKey, mmUrl, pinned, threadStatus, self, scrollRef,
  onQuoteToDraft, onReplyToPost, onOpenReactionPicker, onTriageThread, onMarkAnswered, onMarkNoReply, onReload, onNotice, onUndoNotice,
}: RowMenuProps) {
  const items = useMemo<PostMenuEntry[]>(() => buildPostMenuItems({
    message, threadId: threadKey, mmUrl, pinned, status: threadStatus, onReload, onNotice, onUndoNotice,
    onReplyToPost, onOpenReactionPicker,
  }).map((entry) => {
    if (entry.kind === 'separator') return entry;
    if (entry.id === 'quote-to-draft' && onQuoteToDraft) return { ...entry, onSelect: () => { entry.onSelect?.(); onQuoteToDraft(message); } };
    const action = entry.id === 'thread-pin-toggle' ? (pinned ? 'unpin' : 'pin') : TRIAGE_BY_ID[entry.id];
    if (action && onTriageThread) return { ...entry, onSelect: () => onTriageThread(action) };
    if (entry.id === 'thread-answered' && onMarkAnswered) return { ...entry, onSelect: onMarkAnswered };
    if (entry.id === 'thread-no-reply' && onMarkNoReply) return { ...entry, onSelect: onMarkNoReply };
    return entry;
  }), [message, threadKey, mmUrl, pinned, threadStatus, onReload, onNotice, onUndoNotice, onReplyToPost, onOpenReactionPicker, onQuoteToDraft, onTriageThread, onMarkAnswered, onMarkNoReply]);
  return <DotMenu items={items} label="Действия с сообщением" placement={self === true ? 'bottom-end' : 'bottom-start'} postId={message.id} rowKey={message.id} ownerScrollRef={scrollRef} testId={`msg-dot-menu-${message.id}`} menuTestId={`msg-dot-menu-surface-${message.id}`} className="msg-dot-menu" />;
});

function useLocalUndo(onUndoNotice?: UndoNoticeFn) {
  const [undo, setUndo] = useState<UndoToastState | null>(null);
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
  hasMoreBefore = false, loadingMore = false, mmUrl = '', pinned = false, threadStatus, density, feedStyle, mentionContext,
  channelFeed = false, onQuoteToDraft, onReplyToPost, onOpenReactionPicker, onJumpToMessage, onTriageThread, onMarkAnswered, onMarkNoReply, onLoadMore, onReload, onNotice, onUndoNotice, onConnectMm,
}: MessageFeedProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [jumpTargetId, setJumpTargetId] = useState<string | null>(null);
  const items = useMemo(() => buildGroupedFeed(messages, meUserId, undefined, undefined, channelFeed), [messages, meUserId, channelFeed]);
  const { virtualizer, virtualItems, totalSize, measureElement } = useFeedVirtualizer({
    items, scrollRef, threadId: threadId ?? (highlightMessageId ? '__feed__' : null), highlightMessageId, scrollNonce, density, feedStyle, findItemIndex: findGroupedIndex,
  });
  const { undo, emitUndo, triggerUndo } = useLocalUndo(onUndoNotice);
  useEffect(() => { setJumpTargetId(null); }, [threadId, highlightMessageId, scrollNonce]);
  const handleJump = useCallback((targetId: string) => {
    const idx = findGroupedIndex(items, targetId);
    if (idx >= 0) { setJumpTargetId(targetId); try { virtualizer.scrollToIndex(idx, { align: 'center' }); } catch { /* JSDOM */ } }
    onJumpToMessage?.(targetId);
  }, [items, virtualizer, onJumpToMessage]);
  const activeHighlightId = jumpTargetId ?? highlightMessageId;
  return (
    <div ref={scrollRef} className="feed-scroll" aria-label="Лента сообщений" data-testid="message-feed-scroll">
      <SelfUnknownBanner meUserId={meUserId} onConnectMm={onConnectMm ?? NOOP} />
      {hasMoreBefore && onLoadMore && (
        <div className="feed-load-more">
          <button type="button" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? 'Загрузка…' : `Загрузить предыдущие (показано ${messages.length}${totalPosts ? ` из ${totalPosts}` : ''})`}
          </button>
        </div>
      )}
      {items.length === 0 ? (
        <div className="empty-card"><p className="empty">Сообщений нет</p><p className="empty-hint">В этом треде пока нет сообщений для отображения.</p></div>
      ) : (
        <div className="feed-virtual-canvas" style={{ height: `${totalSize}px`, position: 'relative', width: '100%' }}>
          {virtualItems.map((vRow) => {
            const item = items[vRow.index];
            if (!item) return null;
            const threadKey = threadId || item.message.root_id || item.message.id;
            const rowMenu = <PostRowMenu message={item.message} threadKey={threadKey} mmUrl={mmUrl} pinned={pinned} threadStatus={threadStatus} self={item.self} scrollRef={scrollRef} onQuoteToDraft={onQuoteToDraft} onReplyToPost={onReplyToPost} onOpenReactionPicker={onOpenReactionPicker} onTriageThread={onTriageThread} onMarkAnswered={onMarkAnswered} onMarkNoReply={onMarkNoReply} onReload={onReload} onNotice={onNotice} onUndoNotice={emitUndo} />;
            const dayLabel = item.isDayStart ? new Date(item.message.ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }) : '';
            return (
              <div key={vRow.key} data-index={vRow.index} data-row-key={item.id} data-self={selfAttr(item.self)} data-group-position={item.groupPosition} ref={measureElement} className="feed-row" style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vRow.start}px)` }}>
                {item.isDayStart && <div className="feed-day-separator" data-testid={`day-sep-${item.id}`}>{dayLabel}</div>}
                <MessageBubble message={item.message} self={item.self} highlighted={item.id === activeHighlightId} groupPosition={item.groupPosition} replyQuote={item.quote} hasMoreBefore={hasMoreBefore} loadingMore={loadingMore} onJumpToMessage={handleJump} onLoadMore={onLoadMore} actionsSlot={rowMenu} mentionContext={mentionContext} onNotice={onNotice} />
              </div>
            );
          })}
        </div>
      )}
      {undo && (<div className="toast" role="status" data-testid="msg-undo-toast" style={UNDO_TOAST_STYLE}><span className="toast__body">{undo.message}</span><button type="button" className="btn-secondary" data-testid="msg-undo-btn" onClick={triggerUndo}>Отменить</button></div>)}
    </div>
  );
}
