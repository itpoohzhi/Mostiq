import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { resolveBotIdentity } from '../../lib/botIdentity';
import { extractReplyQuote } from '../../lib/replyQuote';
import { openTarget } from '../../lib/openTarget';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { MentionInteraction } from '../../api/types';
import type { GlobalFeedPost } from '../../api/feed';
import { useGlobalFeed } from '../../hooks/useGlobalFeed';
import { useAutoLoadTop } from '../../hooks/useAutoLoadTop';
import { useScrollAnchor } from '../../hooks/useScrollAnchor';
import { useStickToBottom, type StickToBottom } from '../../hooks/useStickToBottom';
import { JumpToBottomPill } from './FeedExtras';
import { MessageBubble } from './MessageBubble';
import { GlobalFeedFilterBar } from './GlobalFeedFilterBar';
import { getActiveTeamIdSnapshot, subscribeActiveTeam } from '../../lib/activeTeam';
import { PostRowMenu } from './PostRowMenu';
import type { ComposerReplyTarget } from '../ComposerShell';
import type { UndoNoticeFn } from '../menu/menuActions';
import { openThreadForPost } from './openThreadForPost';
import { resolvePostContext } from '../../api/channelFeed';
import '../../styles/global-feed.css';

interface Props {
  teamId?: string | null;
  mmUrl?: string;
  meUserId?: string | null;
  /** Открыть тред; вторым аргументом — пост, к которому прокрутить (onSelectThread). */
  onOpenThread: (id: string, focusPostId?: string) => void;
  onOpenChannel?: (id: string) => void;
  onReplyToPost?: (target: ComposerReplyTarget, focusPostId: string) => void;
  onNotice?: (message: string) => void;
  onUndoNotice?: UndoNoticeFn;
  mentionContext?: MentionInteraction;
}

/** Компактная кликабельная полоса «в треде: …» над текстом ответа (R-FEED-REPLY-01). */
function ReplyContext({ item, onOpenThread }: { item: GlobalFeedPost; onOpenThread: Props['onOpenThread'] }) {
  const open = () => {
    onOpenThread(item.thread_id, item.id);
    openTarget({ channelId: item.channel_id, threadId: item.thread_id, postId: item.id, highlight: true });
  };
  return (
    <button type="button" className="global-feed-reply-context" data-testid="global-feed-reply-context" onClick={open}>
      ↳ в треде: «{item.thread_title || 'Перейти к треду'}»
    </button>
  );
}

export default function GlobalFeedView({ teamId, mmUrl, meUserId, onOpenThread, onOpenChannel, onReplyToPost, onNotice, onUndoNotice, mentionContext }: Props) {
  const activeTeam = useSyncExternalStore(subscribeActiveTeam, getActiveTeamIdSnapshot);
  const stickRef = useRef<StickToBottom | null>(null);
  const feed = useGlobalFeed(teamId ?? activeTeam, {
    meUserId: meUserId ?? null,
    onAppend: (count, meta) => stickRef.current?.onAppend(count, meta),
  });
  const scroll = useRef<HTMLDivElement>(null);
  const scrollAnchor = useScrollAnchor(scroll);
  const { checkPosition } = scrollAnchor;
  const postsById = useMemo(() => new Map(feed.items.map((item) => [item.id, item])), [feed.items]);
  const virtualizer = useVirtualizer({
    count: feed.items.length,
    getScrollElement: () => scroll.current,
    // Начальная оценка высоты карточки совпадает с минимальной высотой в CSS; затем measureElement.
    estimateSize: () => 160,
    getItemKey: (index) => feed.items[index].id,
  });
  const totalSize = virtualizer.getTotalSize();

  // Подгрузка истории сверху: сохраняем позицию просмотра (scrollTop += Δ totalSize).
  const edgesRef = useRef<{ first: string | null; last: string | null; total: number }>({ first: null, last: null, total: 0 });
  useLayoutEffect(() => {
    const prev = edgesRef.current, el = scroll.current;
    const first = feed.items[0]?.id ?? null, last = feed.items.at(-1)?.id ?? null;
    if (el && prev.first && first && first !== prev.first && last === prev.last && totalSize > prev.total) el.scrollTop += totalSize - prev.total;
    edgesRef.current = { first, last, total: totalSize };
  }, [feed.items, totalSize]);

  const stick = useStickToBottom({ scrollRef: scroll, totalSize, itemCount: feed.items.length, resetKey: JSON.stringify(feed.filters) });
  stickRef.current = stick;
  useEffect(() => {
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(checkPosition) : null;
    if (frame === null) checkPosition();
    return () => { if (frame !== null) cancelAnimationFrame(frame); };
  }, [checkPosition, feed.items.length, totalSize]);

  const sentinel = useAutoLoadTop({ hasMoreBefore: feed.hasMore, loadingMore: feed.loading, onLoadMore: feed.loadOlder });
  const jumpToBottom = useCallback(() => { stick.scrollToBottom(); scrollAnchor.scrollToBottom(); }, [stick, scrollAnchor]);
  const showJump = feed.items.length > 0 && (!scrollAnchor.atBottom || stick.unreadCount > 0);

  return (
    <section className="global-feed" aria-label="Общая лента">
      <div className="global-feed-toolbar">
        <GlobalFeedFilterBar
          filters={feed.filters}
          channels={mentionContext?.channels}
          users={mentionContext?.users}
          onAddChannel={feed.addChannelFilter}
          onRemoveChannel={feed.removeChannelFilter}
          onAddUser={feed.addUserFilter}
          onRemoveUser={feed.removeUserFilter}
          onAddExcludeChannel={feed.addExcludeChannelFilter} onRemoveExcludeChannel={feed.removeExcludeChannelFilter}
          onAddExcludeUser={feed.addExcludeUserFilter} onRemoveExcludeUser={feed.removeExcludeUserFilter}
          onClear={feed.clearFilters}
        />
      </div>
      {feed.error && <p role="alert">{feed.error}</p>}
      <div
        ref={scroll}
        className="global-feed-scroll"
        onScroll={() => { stick.handleScroll(); scrollAnchor.handleScroll(); }}
        aria-busy={feed.loading}
      >
        <div ref={sentinel} data-testid="global-feed-load-more-sentinel" style={{ minHeight: 1 }} aria-hidden="true" />
        {feed.loading && <p role="status">Загрузка…</p>}
        {!feed.loading && !feed.items.length && <p className="empty">Сообщений пока нет</p>}
        <div className="global-feed-track" style={{ height: totalSize }}>
          {virtualizer.getVirtualItems().map((row) => {
            const post = feed.items[row.index];
            return (
              <div
                key={post.id}
                data-index={row.index}
                ref={virtualizer.measureElement}
                className="global-feed-card"
                style={{ transform: `translateY(${row.start}px)` }}
              >
                {post.is_reply && <ReplyContext item={post} onOpenThread={onOpenThread} />}
                <MessageBubble
                  message={post}
                  channelFeed
                  replyQuote={extractReplyQuote(post, postsById)}
                  onOpenThread={onOpenThread}
                  onNotice={onNotice}
                  mentionContext={mentionContext}
                  actionsSlot={
                    <PostRowMenu
                      message={post}
                      threadKey={post.root_id || post.thread_id || post.id}
                      mmUrl={mmUrl ?? ''}
                      pinned={false}
                      self={meUserId && post.user_id ? post.user_id === meUserId : null}
                      scrollRef={scroll}
                      onReload={() => { void feed.refresh(); }}
                      onNotice={onNotice}
                      onUndoNotice={onUndoNotice ?? (() => {})}
                      onOpenThread={() => { void openThreadForPost(post, onOpenThread, resolvePostContext, onNotice); }}
                      onReplyToPost={(msg) => {
                        void openThreadForPost(
                          msg,
                          (resolved, focusId) => {
                            if (onReplyToPost) {
                              onReplyToPost(
                                { postId: msg.id, threadId: resolved, author: resolveBotIdentity(msg).isBot ? resolveBotIdentity(msg).name : msg.author, excerpt: msg.text.slice(0, 80) },
                                focusId ?? msg.id,
                              );
                            } else {
                              onOpenThread(resolved, focusId ?? msg.id);
                            }
                          },
                          resolvePostContext,
                          onNotice,
                        );
                      }}
                    />
                  }
                  channelBadge={{
                    label: post.channel_display_name || post.channel_name,
                    channelId: post.channel_id,
                    isDm: post.is_dm,
                    onOpenChannel,
                  }}
                />
              </div>
            );
          })}
        </div>
        <JumpToBottomPill visible={showJump} unreadCount={stick.unreadCount} direction="down" onClick={jumpToBottom} />
      </div>
    </section>
  );
}
