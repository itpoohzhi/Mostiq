import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ThreadDetail } from '../api';
import { resolveCenterViewMode } from './feed/centerMode';
import ThreadOrContext, { type ThreadOrContextProps } from './feed/ThreadOrContext';

vi.mock('./ChannelFeedPanel', () => ({
  ChannelFeedPanel: (props: { aroundPostId?: string; focusPostId?: string }) => (
    <div data-testid="standalone-channel" data-around={props.aroundPostId} data-focus={props.focusPostId} />
  ),
}));
vi.mock('./ThreadHeader', () => ({ default: () => <div data-testid="normal-thread-header" className="slim-thread-header" /> }));
vi.mock('./MessageFeed', () => ({ default: () => <div data-testid="normal-feed" /> }));
vi.mock('./DraftComposer', () => ({ default: () => null }));

const detail: ThreadDetail = {
  id: 'post-1', messages: [{ id: 'post-1', author: 'Alice', text: 'Hello', ts: 1 }],
  passport: null, total_posts: 1, has_more_before: false, has_more_after: false,
};
const base: ThreadOrContextProps = {
  cameFromSearch: false, onReturnToSearch: vi.fn(), selectedId: 'post-1', selectedChannel: null,
  onSelectThread: vi.fn(), onOpenChannel: vi.fn(), selectedThread: { id: 'post-1', title: 'Thread', reply_count: 0 },
  detail, passport: null, isAlert: false, isMuted: false, enriching: false, rightPanelOpen: false,
  mmUrl: '', channelKey: 'channel-1', channelNotifyEnabled: true, meUserId: null,
  targetMessageId: 'post-1', scrollNonce: 0, loadingMore: false, canMarkReply: false, lastIsMe: false,
  onSummarize: vi.fn(), onOpenPassport: vi.fn(), onSavePassport: vi.fn(), onExplain: vi.fn(),
  onTriage: vi.fn(), onLoadMore: vi.fn(), onLoadAfter: vi.fn(), onReload: vi.fn(), onNotice: vi.fn(),
  onUndoNotice: vi.fn(), onConnectMm: vi.fn(),
};

describe('standalone channel context', () => {
  it('renders a channel feed for a single root post with no replies', () => {
    const standalone: ThreadDetail = {
      ...detail,
      passport: {
        thread_id: 'post-1', title: 'Thread', title_locked: 0, title_source: 'auto', gist: '', pains: [],
        status: 'active', channel_id: 'channel-1', channel_name: 'general',
      } as NonNullable<ThreadDetail['passport']>,
    };
    expect(resolveCenterViewMode(standalone, base.selectedThread, base.channelKey)).toBe('channel-context');
    render(<ThreadOrContext {...base} detail={standalone} />);
    expect(screen.getByTestId('standalone-channel').getAttribute('data-around')).toBe('post-1');
    expect(screen.getByTestId('standalone-channel').getAttribute('data-focus')).toBe('post-1');
    expect(screen.queryByTestId('normal-thread-header')).toBeNull();
  });

  it('keeps the regular slim thread header outside standalone mode', () => {
    const regular = { ...detail, total_posts: 2 };
    expect(resolveCenterViewMode(regular, base.selectedThread, base.channelKey)).toBe('thread');
    render(<ThreadOrContext {...base} detail={regular} />);
    expect(screen.getByTestId('normal-thread-header').classList.contains('slim-thread-header')).toBe(true);
    expect(screen.queryByTestId('standalone-channel')).toBeNull();
  });
});
