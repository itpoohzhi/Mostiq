import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CoreEvent, MmBridge } from '../api';
import { MessageBubble } from '../components/feed/MessageBubble';
import { ReactionsContext, useReactions } from '../components/feed/useReactions';

function Harness() {
  const ctx = useReactions();
  return (
    <ReactionsContext.Provider value={ctx}>
      <MessageBubble
        message={{
          id: 'p-1', author: 'Аня', text: 'Проверьте PR', ts: 1700000000000,
          reactions: [{ emoji_name: '+1', count: 2, me: true }, { emoji_name: 'fire', count: 1, me: false }],
        }}
        self={false}
      />
    </ReactionsContext.Provider>
  );
}

afterEach(() => { cleanup(); delete window.mmApi; delete window.mostiq; vi.restoreAllMocks(); });

describe('W3-D: Reactions UI & SSE reaction.updated (REQ-07)', () => {
  it('renders reaction pills, invokes window.mostiq.mmReaction, opens QuickReactionRow, and updates on SSE', async () => {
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

    render(<Harness />);
    const plusOne = screen.getByTestId('reaction-pill-+1');
    expect(plusOne.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(plusOne);
    await waitFor(() => expect(mmReaction).toHaveBeenCalledWith({ postId: 'p-1', emojiName: '+1', action: 'remove' }));

    fireEvent.click(screen.getByTestId('post-react-add-p-1'));
    expect(screen.getByTestId('quick-reaction-row')).toBeTruthy();

    act(() => {
      listeners.forEach((fn) => fn({
        type: 'reaction.updated', post_id: 'p-1',
        reactions: [{ emoji_name: 'rocket', count: 1, me: true }],
      } as unknown as CoreEvent));
    });
    expect(screen.getByTestId('reaction-pill-rocket')).toBeTruthy();
  });
});
