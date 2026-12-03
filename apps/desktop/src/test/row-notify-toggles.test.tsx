import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MmBridge, RequestOptions, ThreadSummary } from '../api';
import { ChannelTreeRow } from '../components/nav/ChannelTreeRow';
import { ThreadRowItem } from '../components/nav/ThreadRow';

function installSpyBridge() {
  const calls: Array<{ path: string; method: string; body: unknown }> = [];
  const bridge: MmBridge = {
    async request<T>(path: string, init?: RequestOptions): Promise<T> {
      calls.push({ path, method: init?.method ?? 'GET', body: init?.body });
      return { ok: true, revision: 1 } as T;
    },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 }; },
    onEvent() { return () => {}; },
  };
  window.mmApi = bridge;
  return calls;
}

afterEach(() => { cleanup(); delete window.mmApi; vi.restoreAllMocks(); });

describe('W3-C: Interactive RowNotifyToggles (REQ-01)', () => {
  it('renders sibling notify/sound toggles with 0 nested buttons and persists PATCH requests', async () => {
    const calls = installSpyBridge();
    const topic: ThreadSummary = { id: 'th-1', title: 'Инцидент', notify_enabled: 1, sound_enabled: 0, last_post_at: 1700000000000 };
    const { container } = render(
      <>
        <ChannelTreeRow
          channel={{ id: 'ch-1', type: 'O', name: 'dev', display_name: 'dev', notify_enabled: 1, sound_enabled: 1, is_alert: 0, threads_count: 2, unread_count: 0 }}
          onSelect={vi.fn()}
        />
        <ThreadRowItem thread={topic} selected={false} onSelect={vi.fn()} />
      </>,
    );
    expect(container.querySelectorAll('button button')).toHaveLength(0);

    const notifyBtn = screen.getByTestId('row-notify-btn-ch-ch-1');
    fireEvent.click(notifyBtn);
    fireEvent.click(screen.getByTestId('row-sound-btn-th-1'));

    await waitFor(() => {
      expect(calls.some((c) => c.method === 'PATCH' && c.path === '/channels/ch-1/notifications')).toBe(true);
      expect(calls.some((c) => c.method === 'PATCH' && c.path === '/threads/th-1/notifications')).toBe(true);
    });
    expect(notifyBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(notifyBtn);
    await waitFor(() => {
      const patches = calls.filter((c) => c.method === 'PATCH' && c.path === '/channels/ch-1/notifications');
      expect(patches.length).toBe(2);
      expect((patches[1].body as { notify_enabled?: number }).notify_enabled).toBe(1);
    });
  });
});
