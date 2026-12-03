import { describe, expect, it } from 'vitest';
import { buildGroupedFeed, DEFAULT_GROUP_WINDOW_MS } from '../lib/feedGrouping';
import type { ThreadMessage } from '../api/types';

describe('feedGrouping v3 (REQ-02)', () => {
  it('uses unified 120s window, breaks on author change, local day boundary, and channel root mismatch', () => {
    expect(DEFAULT_GROUP_WINDOW_MS).toBe(120_000);
    const day1Late = new Date(2026, 11, 2, 23, 59, 30).getTime();
    const day2Early = new Date(2026, 11, 3, 0, 0, 10).getTime();
    const msgs: ThreadMessage[] = [
      { id: 'm1', author: 'Аня', user_id: 'u1', text: '1', ts: day1Late - 20_000 },
      { id: 'm2', author: 'Аня', user_id: 'u1', text: '2', ts: day1Late },
      { id: 'm3', author: 'Аня', user_id: 'u1', text: '3 (новый день)', ts: day2Early },
      { id: 'm4', author: 'Борис', user_id: 'u2', text: '4 (другой автор)', ts: day2Early + 5_000 },
      { id: 'm5', author: 'Борис', user_id: 'u2', text: '5 (окно > 120s)', ts: day2Early + 130_000 },
    ];
    const res = buildGroupedFeed(msgs, 'u-me');
    expect(res.map((r) => [r.id, r.groupPosition, r.isDayStart])).toEqual([
      ['m1', 'first', false],
      ['m2', 'last', false],
      ['m3', 'single', true],
      ['m4', 'single', false],
      ['m5', 'single', false],
    ]);

    const chMsgs: ThreadMessage[] = [
      { id: 'c1', author: 'Аня', user_id: 'u1', text: 'root post', ts: day2Early, root_id: '' },
      { id: 'c2', author: 'Аня', user_id: 'u1', text: 'reply in thread', ts: day2Early + 5_000, root_id: 'c1' },
    ];
    const chRes = buildGroupedFeed(chMsgs, 'u-me', DEFAULT_GROUP_WINDOW_MS, 2, true);
    expect(chRes.map((r) => r.groupPosition)).toEqual(['single', 'single']);
  });
});
