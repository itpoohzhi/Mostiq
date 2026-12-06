// UX-v21: общая лента — order=asc (новые внизу), after-догон и контекст ответа (тред, автор корня).
import test from 'node:test';
import assert from 'node:assert/strict';
import { listGlobalFeed } from '../src/global-feed.js';
import { registerGlobalFeedRoutes } from '../src/api-global-feed.js';
import { createMuteRule } from '../src/anti-noise.js';
import { seededDb, T0 } from './helpers.js';

const ids = (res) => res.items.map((p) => p.id);

test('UX-v21: order=asc отдаёт посты по возрастанию (новые внизу)', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const res = listGlobalFeed(ctx.db, { order: 'asc', limit: 50, meId: 'u_me' });
  assert.deepEqual(ids(res), ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7']);
  assert.equal(res.order, 'asc');
  assert.equal(res.has_more, false);
  assert.equal(res.next_cursor, null);
  const desc = listGlobalFeed(ctx.db, { limit: 50, meId: 'u_me' });
  assert.equal(desc.order, 'desc');
  assert.equal(desc.items[0].id, 'p7');
});

test('UX-v21: asc-пагинация: первая страница — самые новые, курсор ведёт к истории без дублей', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const first = listGlobalFeed(ctx.db, { order: 'asc', limit: 3 });
  assert.deepEqual(ids(first), ['p5', 'p6', 'p7']);
  assert.equal(first.has_more, true);
  assert.equal(first.next_cursor.before_id, 'p5');
  const second = listGlobalFeed(ctx.db, { order: 'asc', limit: 3, beforeTs: first.next_cursor.before_ts, beforeId: first.next_cursor.before_id });
  assert.deepEqual(ids(second), ['p2', 'p3', 'p4']);
  assert.equal(second.has_more, true);
  const third = listGlobalFeed(ctx.db, { order: 'asc', limit: 3, beforeTs: second.next_cursor.before_ts, beforeId: second.next_cursor.before_id });
  assert.deepEqual(ids(third), ['p1']);
  assert.equal(third.has_more, false);
  assert.equal(third.next_cursor, null);
});

test('UX-v21: after-догон возвращает только более новые посты по возрастанию и next_after', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const all = listGlobalFeed(ctx.db, { afterTs: T0 + 400_000, afterId: 'p5', limit: 50 });
  assert.deepEqual(ids(all), ['p6', 'p7']);
  assert.equal(all.order, 'asc');
  assert.equal(all.next_after, null);
  assert.equal(all.next_cursor, null);
  const page = listGlobalFeed(ctx.db, { afterTs: T0 + 400_000, afterId: 'p5', limit: 1 });
  assert.deepEqual(ids(page), ['p6']);
  assert.deepEqual(page.next_after, { after_ts: T0 + 500_000, after_id: 'p6' });
  const next = listGlobalFeed(ctx.db, { afterTs: page.next_after.after_ts, afterId: page.next_after.after_id, limit: 1 });
  assert.deepEqual(ids(next), ['p7']);
  assert.equal(next.next_after, null);
  assert.deepEqual(ids(listGlobalFeed(ctx.db, { afterTs: T0 + 400_000, limit: 50 })), ['p6', 'p7']);
  const none = listGlobalFeed(ctx.db, { afterTs: T0 + 600_000, afterId: 'p7', limit: 10 });
  assert.deepEqual(ids(none), []);
  assert.equal(none.next_after, null);
});

test('UX-v21: ответ несёт контекст треда: is_reply, thread_title, root_author', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const res = listGlobalFeed(ctx.db, { order: 'asc', limit: 50, meId: 'u_me' });
  const root = res.items.find((p) => p.id === 'p1');
  const reply = res.items.find((p) => p.id === 'p2');
  assert.equal(root.is_reply, false);
  assert.equal(reply.is_reply, true);
  assert.equal(reply.thread_id, 'p1');
  assert.equal(reply.thread_title, 'Падает сборка на этапе линковки');
  assert.equal(reply.root_author, 'Анна Иванова');
  assert.equal(reply.channel_display_name, 'Разработка');
});

test('UX-v21: GET /feed валидирует order и after, принимает order=asc&after', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const { globalFeed } = registerGlobalFeedRoutes({ db: ctx.db, dataDir: ctx.dir });
  const bad = (qs) => assert.rejects(() => globalFeed({ query: new URLSearchParams(qs) }), (err) => err?.status === 400 || err?.code === 'INVALID_ORDER' || err?.code === 'INVALID_AFTER' || /INVALID_(ORDER|AFTER)/.test(String(err?.message ?? JSON.stringify(err))));
  await bad('order=sideways');
  await bad('after=abc');
  const ok = await globalFeed({ query: new URLSearchParams(`order=asc&channel_ids=c_dm&after=${T0 + 400_000}:p5`) });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.order, 'asc');
  assert.deepEqual(ids(ok.body), ['p6']);
  const asc = await globalFeed({ query: new URLSearchParams('order=asc&channel_ids=c_dm') });
  assert.deepEqual(ids(asc.body), ['p6']);
});

test('UX-v21: after-догон не падает при >MAX_SCAN_BATCHES скрытых mute постов и находит следующий видимый', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const insert = ctx.db.prepare('INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, message, message_lower, type) VALUES(?,?,?,?,?,?,?,?)');
  const afterTs = T0 + 600_000;
  const afterId = 'p7';
  for (let i = 0; i < 65; i += 1) {
    const id = `muted_${String(i).padStart(2, '0')}`;
    insert.run(id, id, 'c_dev', 'u_noise', afterTs + 1000 + i, `шум ${i}`, `шум ${i}`, '');
  }
  insert.run('visible_after', 'visible_after', 'c_dev', 'u_bob', afterTs + 10_000, 'видимый пост', 'видимый пост', '');
  createMuteRule(ctx.db, { scope: 'user_global', user_id: 'u_noise', reason: 'шум' }, { now: T0 });

  const first = listGlobalFeed(ctx.db, { afterTs, afterId, limit: 1 });
  assert.deepEqual(ids(first), []);
  assert.equal(first.has_more, true);
  assert.ok(first.next_after);
  assert.ok(first.next_after.after_ts > afterTs || (first.next_after.after_ts === afterTs && first.next_after.after_id > afterId));

  const collected = [];
  let page = first;
  for (let steps = 0; page.has_more && page.next_after && steps < 10; steps += 1) {
    page = listGlobalFeed(ctx.db, { afterTs: page.next_after.after_ts, afterId: page.next_after.after_id, limit: 1 });
    collected.push(...ids(page));
  }
  assert.deepEqual(collected, ['visible_after']);
  assert.equal(page.has_more, false);
  assert.equal(page.next_after, null);
});
