import { useAutoLoadBottom } from '../../hooks/useAutoLoadBottom';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { resolveBotIdentity } from '../../lib/botIdentity';
import { extractReplyQuote } from '../../lib/replyQuote';
import { useVirtualizer } from '@tanstack/react-virtual';
import type { MentionInteraction } from '../../api/types';
import { useGlobalFeed } from '../../hooks/useGlobalFeed';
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
  onOpenThread: (id: string, focusPostId?: string) => void;
  onOpenChannel?: (id: string) => void;
  onReplyToPost?: (target: ComposerReplyTarget, focusPostId: string) => void;
  onNotice?: (message: string) => void;
  onUndoNotice?: UndoNoticeFn;
  mentionContext?: MentionInteraction;
}

export default function GlobalFeedView({ teamId, mmUrl, meUserId, onOpenThread, onOpenChannel, onReplyToPost, onNotice, onUndoNotice, mentionContext }: Props) {
  const activeTeam = useSyncExternalStore(subscribeActiveTeam, getActiveTeamIdSnapshot);
  const feed = useGlobalFeed(teamId ?? activeTeam);
  const scroll = useRef<HTMLDivElement>(null);
  const [atLatest, setAtLatest] = useState(true);
  const checkPosition = useCallback(() => {
    const latest = (scroll.current?.scrollTop ?? 0) <= 48;
    setAtLatest(latest);
    feed.setAtTop(latest);
  }, [feed.setAtTop]);
  useEffect(() => {
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(checkPosition) : null;
    if (frame === null) checkPosition();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(checkPosition) : null;
    if (scroll.current) observer?.observe(scroll.current);
    return () => { if (frame !== null) cancelAnimationFrame(frame); observer?.disconnect(); };
  }, [checkPosition, feed.items.length]);
  const postsById = useMemo(() => new Map(feed.items.map((item) => [item.id, item])), [feed.items]);
  const virtualizer = useVirtualizer({
    count: feed.items.length,
    getScrollElement: () => scroll.current,
    // Начальная оценка высоты карточки совпадает с минимальной высотой в CSS; затем measureElement.
    estimateSize: () => 160,
    getItemKey: (index) => feed.items[index].id,
  });
  const rows = virtualizer.getVirtualItems();
  const sentinel = useAutoLoadBottom({ hasMore: feed.hasMore, loadingMore: feed.loading, onLoadMore: feed.loadMore, itemCount: feed.items.length, edgeVisible: (rows.at(-1)?.index ?? -1) >= feed.items.length - 1, resetKey: JSON.stringify(feed.filters) });
  const jumpToNew = () => {
    if (scroll.current) scroll.current.scrollTop = 0;
    setAtLatest(true);
    feed.setAtTop(true);
    void feed.refresh();
  };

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
        {feed.pendingNewCount > 0 && (
          <button className="global-feed-new" type="button" onClick={jumpToNew}>
            Новые сообщения ({feed.pendingNewCount}) ↑
          </button>
        )}
      </div>
      {feed.error && <p role="alert">{feed.error}</p>}
      <div
        ref={scroll}
        className="global-feed-scroll"
        onScroll={checkPosition}
        aria-busy={feed.loading}
      >
        <div className="global-feed-track" style={{ height: virtualizer.getTotalSize() }}>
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
        {!feed.loading && !feed.items.length && <p className="empty">Сообщений пока нет</p>}
        <div ref={sentinel} data-testid="global-feed-load-more-sentinel" style={{ minHeight: 1 }} aria-hidden="true" />
        {feed.loading && <p role="status">Загрузка…</p>}
        <JumpToBottomPill visible={!atLatest && feed.items.length > 0} unreadCount={feed.pendingNewCount} direction="up" onClick={jumpToNew} />
      </div>
    </section>
  );
}
