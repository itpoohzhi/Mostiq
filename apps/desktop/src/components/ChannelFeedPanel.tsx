import { useCallback, useState } from 'react';
import type { ChannelSummary, MentionInteraction } from '../api/types';
import { useChannelFeed } from '../hooks/useChannelFeed';
import { displayChannelLabel } from '../lib/displayLabel';
import { ComposerShell } from './ComposerShell';
import MessageFeed from './MessageFeed';
import { DotMenu } from './menu/DotMenu';

export interface ChannelFeedPanelProps {
  channel: ChannelSummary;
  meUserId?: string | null;
  mmUrl?: string;
  mmConnected?: boolean;
  mentionContext?: MentionInteraction;
  onSelectThread?: (threadId: string, focusPostId?: string) => void;
  onNotice?: (message: string) => void;
  onSent?: () => void;
}

export function ChannelFeedPanel({
  channel,
  meUserId = null,
  mmUrl = '',
  mmConnected = true,
  mentionContext,
  onSelectThread,
  onNotice,
  onSent,
}: ChannelFeedPanelProps) {
  const feed = useChannelFeed(channel.id);
  const [draft, setDraft] = useState('');
  const label = displayChannelLabel({
    resolved_display_name: channel.display_name,
    channel_name: channel.name,
    is_dm: channel.type === 'D',
    kind: channel.type,
  });
  const prefix = channel.type === 'D' ? '@' : '#';
  const handleJumpToMessage = useCallback((targetId: string) => {
    if (!targetId || feed.posts.some((post) => post.id === targetId)) return;
    onSelectThread?.(targetId, targetId);
  }, [feed.posts, onSelectThread]);

  return (
    <section className="channel-feed-panel" data-testid="channel-feed-panel" style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: '1 1 auto' }}>
      <header className="thread-header channel-feed-header" data-testid="channel-feed-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 var(--space-3)', height: 'var(--thread-head-h, 40px)', borderBottom: '1px solid var(--border-subtle)' }}>
        <strong data-testid="channel-feed-title">{prefix} {label.replace(/^[#@]\s*/, '')}</strong>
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
        threadId={null}
        meUserId={meUserId}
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
            threadId: post.root_id || post.id,
            author: post.author,
            excerpt: post.text.slice(0, 80),
          });
          document.querySelector<HTMLTextAreaElement>('[data-testid="draft-composer-input"]')?.focus();
        }}
        onReload={feed.reload}
        onOpenThread={onSelectThread}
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
        onSent={() => {
          setDraft('');
          feed.clearReplyTarget();
          feed.reload();
          onSent?.();
        }}
      />
    </section>
  );
}
