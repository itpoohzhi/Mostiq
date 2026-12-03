import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MmBridge, RequestOptions } from '../api';
import { ChannelFeedPanel } from '../components/ChannelFeedPanel';

afterEach(() => { cleanup(); delete window.mmApi; delete window.mostiq; vi.restoreAllMocks(); });

describe('W3-F: ChannelFeedPanel chronological feed & ComposerShell (REQ-11/REQ-05)', () => {
  it('loads chronological channel posts and sends channel root post via mmConfirmSend on Enter', async () => {
    const mmConfirmSend = vi.fn().mockResolvedValue({ ok: true, post_id: 'p-sent', channel_id: 'ch-9' });
    window.mostiq = { mmConfirmSend };
    const bridge: MmBridge = {
      async request<T>(path: string, _init?: RequestOptions): Promise<T> {
        if (path.startsWith('/channels/ch-9/posts')) {
          return {
            channel_id: 'ch-9',
            has_more_before: false,
            has_more_after: false,
            posts: [
              { id: 'p-a', author: 'Борис', text: 'Первое сообщение', ts: 1700000000000, root_id: '' },
              { id: 'p-b', author: 'Аня', text: 'Второе сообщение', ts: 1700000200000, root_id: '' },
            ],
          } as T;
        }
        return {} as T;
      },
      async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 }; },
      onEvent() { return () => {}; },
    };
    window.mmApi = bridge;

    render(
      <ChannelFeedPanel
        channel={{ id: 'ch-9', type: 'O', name: 'devops', display_name: 'DevOps', notify_enabled: 1, sound_enabled: 0, is_alert: 0, threads_count: 0, unread_count: 0 }}
        meUserId="u-me"
      />,
    );

    expect(await screen.findByText('Первое сообщение')).toBeTruthy();
    expect(screen.getByTestId('channel-feed-title').textContent).toBe('# DevOps');

    const input = screen.getByTestId('draft-composer-input');
    fireEvent.change(input, { target: { value: 'Новый пост в канал' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(mmConfirmSend).toHaveBeenCalledWith({ channel_id: 'ch-9', text: 'Новый пост в канал' }));
  });
});
