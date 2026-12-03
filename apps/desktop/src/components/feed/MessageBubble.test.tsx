import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ThreadMessage } from '../../api/types';
import { MessageBubble } from './MessageBubble';
import { openThreadForPost } from './openThreadForPost';

vi.mock('./useReactions', () => ({
  useReactionsContext: () => ({ byPostId: {}, pendingKeys: new Set<string>(), toggleReaction: vi.fn() }),
}));

const message: ThreadMessage = {
  id: 'post-1', root_id: 'root-1', author: 'Alice', text: 'Hello', ts: 1,
};

describe('MessageBubble thread opening', () => {
  it('opens the root thread from a channel-feed row', () => {
    const onOpenThread = vi.fn();
    render(<MessageBubble message={message} channelFeed onOpenThread={onOpenThread} />);
    fireEvent.click(screen.getByTestId('feed-row-open-thread'));
    expect(onOpenThread).toHaveBeenCalledWith('root-1', 'post-1');
  });

  it('does not open from an interactive descendant', () => {
    const onOpenThread = vi.fn();
    render(<MessageBubble message={message} channelFeed onOpenThread={onOpenThread} actionsSlot={<button type="button">Menu</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    expect(onOpenThread).not.toHaveBeenCalled();
  });

  it('notices instead of opening a synthetic self-thread on context failure', async () => {
    const onOpenThread = vi.fn();
    const onNotice = vi.fn();
    const rootless = { ...message, root_id: undefined };
    await openThreadForPost(rootless, onOpenThread, () => Promise.reject(new Error('missing')), onNotice);
    expect(onOpenThread).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith('Сообщение не найдено локально');
  });
});
