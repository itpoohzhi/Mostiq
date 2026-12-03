import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CoreEvent, MmBridge } from '../api';
import MessageFeed from '../components/MessageFeed';
import { ReactionsContext, useReactions } from '../components/feed/useReactions';

function MenuCloseHarness() {
  const ctx = useReactions();
  return (
    <ReactionsContext.Provider value={ctx}>
      <MessageFeed
        threadId="th-close-1"
        messages={[
          {
            id: 'p-menu-1',
            author: 'Аня',
            text: 'Проверьте закрытие меню',
            ts: 1700000000000,
            reactions: [],
          },
        ]}
      />
    </ReactionsContext.Provider>
  );
}

afterEach(() => {
  cleanup();
  delete window.mmApi;
  delete window.mostiq;
  vi.restoreAllMocks();
});

describe('PostRowMenu auto-close on quick reaction pick', () => {
  it('closes DotMenu and resets pickerExpanded after picking a quick reaction', async () => {
    const bridge: MmBridge = {
      async request<T>() { return {} as T; },
      async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 }; },
      onEvent(_cb: (ev: CoreEvent) => void) { return () => {}; },
    };
    window.mmApi = bridge;
    const mmReaction = vi.fn().mockResolvedValue({
      ok: true,
      reactions: [{ emoji_name: '+1', count: 1, me: true }],
    });
    window.mostiq = { mmReaction };

    render(<MenuCloseHarness />);

    fireEvent.click(screen.getByTestId('msg-dot-menu-p-menu-1'));
    expect(await screen.findByTestId('quick-reaction-row')).toBeTruthy();

    fireEvent.click(screen.getByTestId('quick-react-more'));
    expect(await screen.findByTestId('emoji-picker')).toBeTruthy();

    fireEvent.click(screen.getByTestId('quick-react-+1'));
    await waitFor(() => expect(mmReaction).toHaveBeenCalledWith({
      postId: 'p-menu-1',
      emojiName: '+1',
      action: 'add',
    }));
    await waitFor(() => expect(screen.queryByTestId('quick-reaction-row')).toBeNull());

    fireEvent.click(screen.getByTestId('msg-dot-menu-p-menu-1'));
    expect(await screen.findByTestId('quick-reaction-row')).toBeTruthy();
    expect(screen.queryByTestId('emoji-picker')).toBeNull();
  });
});
