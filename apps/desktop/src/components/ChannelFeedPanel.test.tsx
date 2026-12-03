import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolvePostContext } from '../api/channelFeed';
import type { ChannelSummary } from '../api/types';
import { useChannelFeed } from '../hooks/useChannelFeed';
import { ChannelFeedPanel } from './ChannelFeedPanel';

vi.mock('../api/channelFeed', () => ({ resolvePostContext: vi.fn() }));
vi.mock('../hooks/useChannelFeed', () => ({ useChannelFeed: vi.fn() }));
vi.mock('./ComposerShell', () => ({ ComposerShell: () => null }));
vi.mock('./menu/DotMenu', () => ({ DotMenu: () => null }));
vi.mock('./MessageFeed', () => ({
  default: (props: {
    highlightMessageId?: string | null;
    onJumpToMessage?: (id: string) => void;
    onScrolledChange?: (scrolled: boolean) => void;
  }) => (
    <div data-testid="feed-mock" data-highlight={props.highlightMessageId}>
      <button type="button" data-testid="jump-missing" onClick={() => props.onJumpToMessage?.('missing')} />
      <button type="button" data-testid="scroll-feed" onClick={() => props.onScrolledChange?.(true)} />
    </div>
  ),
}));

const channel: ChannelSummary = {
  id: 'channel-1', type: 'O', name: 'general', display_name: 'General', threads_count: 0, unread_count: 0,
};
const feed = {
  posts: [], hasMoreBefore: false, loading: false, error: null, replyTarget: null,
  setReplyTarget: vi.fn(), clearReplyTarget: vi.fn(), reload: vi.fn(), loadMore: vi.fn(),
};

describe('ChannelFeedPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useChannelFeed).mockReturnValue(feed);
  });

  it('resolves missing jump targets to their real thread', async () => {
    const onSelectThread = vi.fn();
    vi.mocked(resolvePostContext).mockResolvedValue({
      ok: true, post_id: 'missing', thread_id: 'root-9', root_id: 'root-9',
      channel_id: 'channel-1', channel_type: 'O', channel_name: 'general',
    });
    render(<ChannelFeedPanel channel={channel} onSelectThread={onSelectThread} />);
    fireEvent.click(screen.getByTestId('jump-missing'));
    await waitFor(() => expect(onSelectThread).toHaveBeenCalledWith('root-9', 'missing'));
    expect(onSelectThread).not.toHaveBeenCalledWith('missing', 'missing');
  });

  it('passes focus and around context and exposes the scrolled state', () => {
    render(<ChannelFeedPanel channel={channel} aroundPostId="post-7" focusPostId="post-7" />);
    expect(useChannelFeed).toHaveBeenCalledWith('channel-1', 'post-7');
    expect(screen.getByTestId('feed-mock').getAttribute('data-highlight')).toBe('post-7');
    fireEvent.click(screen.getByTestId('scroll-feed'));
    expect(screen.getByTestId('channel-feed-header').getAttribute('data-scrolled')).toBe('true');
  });
});
