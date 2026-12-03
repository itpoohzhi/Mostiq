import { describe, expect, it, vi } from 'vitest';
import { resolveUnreadCount } from '../lib/unreadCount';
import { clearThreadUnreadInList, markThreadViewedRequest } from '../lib/threadView';
import * as client from '../api/client';

describe('unreadCount & threadView (REQ-04)', () => {
  it('never falls back to reply_count and handles NaN/null safely', () => {
    expect(resolveUnreadCount({ reply_count: 7, unread: 0 })).toBe(0);
    expect(resolveUnreadCount({ reply_count: 12 })).toBe(0);
    expect(resolveUnreadCount({ unread: 3, unread_count: 9 })).toBe(3);
    expect(resolveUnreadCount({ unread_count: 4, reply_count: 10 })).toBe(4);
    expect(resolveUnreadCount({ unread: Number.NaN, unread_count: -2 })).toBe(0);
    expect(resolveUnreadCount(null)).toBe(0);
    expect(resolveUnreadCount(5)).toBe(5);
  });

  it('clears thread unread optimistically and calls POST /threads/:id/view', async () => {
    const spy = vi.spyOn(client, 'apiFetch').mockResolvedValueOnce({
      ok: true, thread_id: 'th-1', channel_id: 'ch-1', team_id: 't1', unread_count: 0, was_unread: 3,
    });
    const next = clearThreadUnreadInList([
      { id: 'th-1', title: 'One', unread: 3, unread_count: 3, reply_count: 8 },
      { id: 'th-2', title: 'Two', unread: 2, unread_count: 2 },
    ], 'th-1');
    expect(next[0].unread).toBe(0);
    expect(next[0].unread_count).toBe(0);
    expect(next[1].unread).toBe(2);

    const res = await markThreadViewedRequest('th-1');
    expect(res?.unread_count).toBe(0);
    expect(spy).toHaveBeenCalledWith('/threads/th-1/view', { method: 'POST', body: {} });
    spy.mockRestore();
  });
});
