import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CoreEvent, MmBridge } from '../api';
import MessageFeed from '../components/MessageFeed';
import { MessageBubble } from '../components/feed/MessageBubble';
import { ReactionsContext, useReactions } from '../components/feed/useReactions';

function FeedHarness() {
  const ctx = useReactions();
  return (
    <ReactionsContext.Provider value={ctx}>
      <MessageFeed
        threadId="th-1"
        messages={[
          {
            id: 'p-1', author: 'Аня', text: 'Проверьте PR', ts: 1700000000000,
            reactions: [{ emoji_name: '+1', count: 2, me: true }, { emoji_name: 'fire', count: 1, me: false }],
          },
          { id: 'p-2', author: 'Аня', text: 'Без реакций', ts: 1700000060000, reactions: [] },
        ]}
      />
    </ReactionsContext.Provider>
  );
}

function BareBubbleHarness() {
  const ctx = useReactions();
  return (
    <ReactionsContext.Provider value={ctx}>
      <MessageBubble
        message={{ id: 'p-empty', author: 'Аня', text: 'Пусто', ts: 1700000000000, reactions: [] }}
        self={false}
      />
    </ReactionsContext.Provider>
  );
}

afterEach(() => { cleanup(); delete window.mmApi; delete window.mostiq; vi.restoreAllMocks(); });

describe('UX v4 (#4): Reactions via DotMenu & SSE reaction.updated (no empty emoji row)', () => {
  it('hides ReactionBar when empty, toggles pills, opens QuickReactionRow from DotMenu, and updates on SSE', async () => {
    const bare = render(<BareBubbleHarness />);
    expect(bare.container.querySelector('[data-testid="reaction-bar-p-empty"]')).toBeNull();
    expect(bare.container.querySelector('[data-testid="post-react-add-p-empty"]')).toBeNull();
    bare.unmount();

    const listeners: ((ev: CoreEvent) => void)[] = [];
    const bridge: MmBridge = {
      async request<T>() { return {} as T; },
      async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 }; },
      onEvent(cb) { listeners.push(cb); return () => {}; },
    };
    window.mmApi = bridge;
    const mmReaction = vi.fn().mockResolvedValue({
      ok: true,
      reactions: [{ emoji_name: '+1', count: 1, me: false }, { emoji_name: 'fire', count: 1, me: false }],
    });
    window.mostiq = { mmReaction };

    render(<FeedHarness />);
    expect(screen.queryByTestId('reaction-bar-p-2')).toBeNull();
    const plusOne = screen.getByTestId('reaction-pill-+1');
    expect(plusOne.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(plusOne);
    await waitFor(() => expect(mmReaction).toHaveBeenCalledWith({ postId: 'p-1', emojiName: '+1', action: 'remove' }));

    fireEvent.click(screen.getByTestId('msg-dot-menu-p-1'));
    fireEvent.click(await screen.findByTestId('menu-item-post-react-menu'));
    expect(await screen.findByTestId('quick-reaction-row')).toBeTruthy();

    act(() => {
      listeners.forEach((fn) => fn({
        type: 'reaction.updated', post_id: 'p-1',
        reactions: [{ emoji_name: 'rocket', count: 1, me: true }],
      } as unknown as CoreEvent));
    });
    expect(screen.getByTestId('reaction-pill-rocket')).toBeTruthy();
  });
});
