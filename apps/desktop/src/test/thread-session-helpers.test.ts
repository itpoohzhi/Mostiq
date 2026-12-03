import { describe, expect, it } from 'vitest';
import { parseThreadsPage } from '../hooks/threadSessionHelpers';

describe('threadSessionHelpers (REQ-01/REQ-11)', () => {
  it('propagates notify_enabled, sound_enabled, is_alert, reply_count and last_reply_at', () => {
    const parsed = parseThreadsPage({
      threads: [
        {
          id: 'th-1',
          channel_id: 'ch-1',
          title: 'Тред с ответами',
          reply_count: 3,
          notify_enabled: 0,
          sound_enabled: 1,
          is_alert: 1,
          last_post_at: 1000,
          last_reply_at: 2500,
        },
      ],
    }, 'all_threads');
    expect(parsed.threads).toHaveLength(1);
    expect(parsed.threads[0]).toMatchObject({
      id: 'th-1',
      channel_id: 'ch-1',
      reply_count: 3,
      notify_enabled: 0,
      sound_enabled: 1,
      is_alert: 1,
      last_reply_at: 2500,
    });
  });
});
