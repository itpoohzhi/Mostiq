import { useCallback, useEffect, useState } from 'react';
import type { ChannelSummary, MentionInteraction } from '../api/types';
import type { MmSendResult } from '../api/realtimeTypes';
import { resolvePostContext } from '../api/channelFeed';
import { useChannelFeed } from '../hooks/useChannelFeed';
import { useMarkViewed } from '../hooks/useMarkViewed';
import { resolveBotIdentity } from '../lib/botIdentity';
import { displayChannelLabel } from '../lib/displayLabel';
import { CompactMarkdown } from './feed/CompactMarkdown';
import { ComposerShell, type ComposerReplyTarget } from './ComposerShell';
import MessageFeed from './MessageFeed';
import { DotMenu } from './menu/DotMenu';

export interface ChannelFeedPanelProps {
  channel: ChannelSummary;
  meUserId?: string | null;
  mmUrl?: string;
  mmConnected?: boolean;
  mentionContext?: MentionInteraction;
  onSelectThread?: (threadId: string, focusPostId?: string) => void;
  onOpenThread?: (threadId: string, focusPostId?: string) => void;
  aroundPostId?: string;
  focusPostId?: string;
  scrollNonce?: number;
  initialReplyTarget?: ComposerReplyTarget | null;
  onConsumeInitialReplyTarget?: () => void;
  onNotice?: (message: string) => void;
  onSent?: (result: MmSendResult) => void;
  /** Имя собеседника для заголовка личной переписки. */
  peerName?: string | null;
}

function focusComposerInput(): void {
  const run = () => document.querySelector<HTMLTextAreaElement>('[data-testid="draft-composer-input"]')?.focus();
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else run();
}

export function ChannelFeedPanel({
  channel,
  meUserId = null,
  mmUrl = '',
  mmConnected = true,
  mentionContext,
  onSelectThread,
  onOpenThread,
  aroundPostId,
  focusPostId,
  scrollNonce,
  initialReplyTarget = null,
  onConsumeInitialReplyTarget,
  onNotice,
  onSent,
  peerName = null,
}: ChannelFeedPanelProps) {
  const feed = useChannelFeed(channel.id, aroundPostId);
  const { viewChannel } = useMarkViewed();
  useEffect(() => { void viewChannel(channel.id); }, [channel.id, viewChannel]); // один POST на визит канала/ЛС (дедуп в readState)
  const [draft, setDraft] = useState('');
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    if (!initialReplyTarget) return;
    feed.setReplyTarget({ ...initialReplyTarget, excerpt: initialReplyTarget.excerpt ?? '' });
    focusComposerInput();
    onConsumeInitialReplyTarget?.();
  }, [initialReplyTarget, channel.id, feed.setReplyTarget, onConsumeInitialReplyTarget]);
  const label = displayChannelLabel({
    resolved_display_name: channel.display_name,
    channel_name: channel.name,
    peer_name: channel.type === 'D' ? (peerName ?? (channel as ChannelSummary & { peer_name?: string | null }).peer_name) : null,
    is_dm: channel.type === 'D',
    kind: channel.type,
  });
  const prefix = channel.type === 'D' ? '@' : '#';
  const handleJumpToMessage = useCallback(async (targetId: string) => {
    if (!targetId || feed.posts.some((post) => post.id === targetId)) return;
    try {
      const context = await resolvePostContext(targetId);
      onSelectThread?.(context.thread_id, targetId);
    } catch {
      onNotice?.('Сообщение не найдено локально');
    }
  }, [feed.posts, onNotice, onSelectThread]);

  return (
    <section className="channel-feed-panel" data-testid="channel-feed-panel" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <header className="thread-header channel-feed-header" data-testid="channel-feed-header" data-scrolled={scrolled ? 'true' : 'false'} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 var(--space-3)', height: 'var(--thread-head-h, 40px)', borderBottom: '1px solid var(--border-subtle)' }}>
        <strong data-testid="channel-feed-title">{prefix} <CompactMarkdown text={label.replace(/^[#@]\s*/, '')} interactive onNotice={onNotice} /></strong>
        <DotMenu
          items={[{ id: 'channel-feed-reload', label: 'Обновить ленту канала', onSelect: feed.reload }]}
          label="Действия канала"
          testId="channel-feed-menu"
          menuTestId="channel-feed-menu-surface"
        />
      </header>
      {feed.error && <div role="alert" className="banner banner-error">{feed.error}</div>}
      <MessageFeed
        messages={feed.posts}
        key={channel.id}
        threadId={channel.id}
        meUserId={meUserId}
        highlightMessageId={focusPostId}
        scrollNonce={scrollNonce}
        onScrolledChange={setScrolled}
        hasMoreBefore={feed.hasMoreBefore}
        loadingMore={feed.loading}
        onLoadMore={feed.loadMore}
        onJumpToMessage={handleJumpToMessage}
        mmUrl={mmUrl}
        channelFeed
        mentionContext={mentionContext}
        onReplyToPost={(post) => {
          feed.setReplyTarget({
            postId: post.id,
            threadId: post.root_id || (post as { thread_id?: string }).thread_id || post.id,
            author: resolveBotIdentity(post).isBot ? resolveBotIdentity(post).name : post.author,
            excerpt: post.text.slice(0, 80),
          });
          focusComposerInput();
        }}
        onReload={feed.reload}
        onOpenThread={onOpenThread ?? onSelectThread}
        onNotice={onNotice}
      />
      <ComposerShell
        threadId={feed.replyTarget?.threadId ?? null}
        channelId={channel.id}
        value={draft}
        placeholder={`Написать в ${prefix}${label.replace(/^[#@]\s*/, '')}…`}
        disabled={false}
        sendDisabled={mmConnected === false}
        replyTarget={feed.replyTarget}
        onChange={setDraft}
        onClearReplyTarget={feed.clearReplyTarget}
        onSent={(result) => {
          setDraft('');
          feed.clearReplyTarget();
          feed.reload();
          onSent?.(result);
        }}
      />
    </section>
  );
}
