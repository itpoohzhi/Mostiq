import test from 'node:test';
import assert from 'node:assert/strict';
import { seededDb } from './helpers.js';
import { listGlobalFeed } from '../src/global-feed.js';
import { registerGlobalFeedRoutes } from '../src/api-global-feed.js';

test('UX-v20: exclude побеждает include OR, курсор не теряет записи', (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  const options = { channelIds: ['c_dev'], userIds: ['u_anna'], excludeUserIds: ['u_anna'] };
  assert.deepEqual(listGlobalFeed(ctx.db, options).items.map((p) => p.id), ['p7', 'p4']);
  assert.deepEqual(listGlobalFeed(ctx.db, { channelIds: ['c_dev'], excludeChannelIds: ['c_dev'] }).items, []);
  const first = listGlobalFeed(ctx.db, { ...options, limit: 1 });
  assert.equal(first.has_more, true);
  const last = listGlobalFeed(ctx.db, { ...options, limit: 1, beforeTs: first.next_cursor.before_ts, beforeId: first.next_cursor.before_id });
  assert.deepEqual([...first.items, ...last.items].map((p) => p.id), ['p7', 'p4']);
  assert.equal(last.has_more, false);
  assert.deepEqual(listGlobalFeed(ctx.db, { channelIds: ['c_dm'], userIds: ['u_bob'], excludeChannelIds: ['c_dm'] }).items.map((p) => p.id), ['p7', 'p4']);
});

test('UX-v20: маршрут валидирует оба exclude набора до чтения БД', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  const route = registerGlobalFeedRoutes({ db: ctx.db }).globalFeed;
  const result = await route({ query: new URLSearchParams({ exclude_channel_ids: 'c_dev', exclude_user_ids: 'u_anna' }) });
  assert.deepEqual(result.body.items, []);
  for (const key of ['exclude_channel_ids', 'exclude_user_ids']) {
    await assert.rejects(route({ query: new URLSearchParams({ [key]: 'bad/id' }) }), (error) => error.status === 400);
    await assert.rejects(route({ query: new URLSearchParams({ [key]: Array.from({ length: 101 }, (_, i) => `id${i}`).join(',') }) }), (error) => error.status === 400);
  }
});
