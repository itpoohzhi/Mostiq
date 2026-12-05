import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInbox } from '../src/inbox.js';
import { materializeCrtThreads, normalizeCrtThread, queryCrtThreadsPage } from '../src/crt-projection.js';
import { upsertMmPost } from '../src/mm-post-upsert.js';
import { seededDb, testDb, T0 } from './helpers.js';

test('CRT исключает reply_count = 0, включает reply_count = 1; all_threads сохраняет корневые посты', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);

  // p6 в seededDb — корневой пост в c_dm без ответов (reply_count = 0).
  const threadsInbox = buildInbox(ctx.db, { tab: 'threads', now: T0 + 1_000_000 });
  assert.equal(threadsInbox.items.some((item) => item.thread_id === 'p6'), false);

  const allThreadsInbox = buildInbox(ctx.db, { tab: 'all_threads', now: T0 + 1_000_000 });
  assert.ok(allThreadsInbox.items.some((item) => item.thread_id === 'p6'));

  materializeCrtThreads(ctx.db, [
    normalizeCrtThread({
      id: 'p6',
      channel_id: 'c_dm',
      reply_count: 0,
      is_following: true,
      last_reply_at: 0,
      last_post_at: T0 + 500_000,
      unread_replies: 1,
      unread_mentions: 0,
    }, 'team-1'),
  ], { now: T0 + 1_000_000 });

  const crtPage = queryCrtThreadsPage(ctx.db, { now: T0 + 1_000_000 });
  assert.equal(crtPage.items.some((row) => row.thread_id === 'p6'), false);
  assert.equal(buildInbox(ctx.db, { tab: 'threads', now: T0 + 1_000_000 }).items.some((row) => row.thread_id === 'p6'), false);
  assert.ok(buildInbox(ctx.db, { tab: 'all_threads', now: T0 + 1_000_000 }).items.some((row) => row.thread_id === 'p6'));

  ctx.db.prepare('UPDATE mm_crt_threads SET reply_count = 1 WHERE thread_id = ?').run('p6');
  const eligiblePage = queryCrtThreadsPage(ctx.db, { refresh: true, now: T0 + 1_000_001 });
  assert.ok(eligiblePage.items.some((row) => row.thread_id === 'p6'));
  assert.ok(buildInbox(ctx.db, { tab: 'threads', now: T0 + 1_000_001 }).items.some((row) => row.thread_id === 'p6'));
});

test('upsertMmPost синхронизирует mm_crt_threads и crt_page_snapshot при новом посте', (t) => {
  const ctx = testDb();
  t.after(ctx.close);

  ctx.db.prepare('INSERT INTO channels(id, name, display_name, type) VALUES(?, ?, ?, ?)')
    .run('c_dm', 'u1__u2', 'DM Анна', 'D');
  ctx.db.prepare('INSERT INTO threads(id, channel_id, root_post_id, title, last_post_at, reply_count, unread_count, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run('th_1', 'c_dm', 'th_1', 'Корень', T0, 0, 0, T0);

  materializeCrtThreads(ctx.db, [
    normalizeCrtThread({
      id: 'th_1',
      channel_id: 'c_dm',
      reply_count: 0,
      is_following: true,
      last_reply_at: 0,
      last_post_at: T0,
      unread_replies: 0,
      unread_mentions: 0,
    }, 'team-1'),
  ], { now: T0 });

  const t1 = T0 + 120_000;
  upsertMmPost(ctx.db, {
    id: 'p_reply_1',
    root_id: 'th_1',
    channel_id: 'c_dm',
    user_id: 'u_anna',
    create_at: t1,
    update_at: t1,
    message: 'Новый ответ в реальном времени',
  }, { meId: 'u_me', now: t1 });

  const crtRow = ctx.db.prepare('SELECT last_post_at, last_reply_at, activity_at, reply_count, unread_replies, unread FROM mm_crt_threads WHERE thread_id = ?').get('th_1');
  assert.equal(crtRow.last_post_at, t1);
  assert.equal(crtRow.last_reply_at, t1);
  assert.equal(crtRow.activity_at, t1);
  assert.equal(crtRow.reply_count, 1);
  assert.equal(crtRow.unread_replies, 1);
  assert.equal(crtRow.unread, 1);

  const page = queryCrtThreadsPage(ctx.db, { now: t1 });
  assert.equal(page.items[0].thread_id, 'th_1');
  assert.equal(page.items[0].last_post_at, t1);

  const t2 = T0 + 240_000;
  upsertMmPost(ctx.db, {
    id: 'th_new',
    channel_id: 'c_dm',
    user_id: 'u_anna',
    create_at: t2,
    update_at: t2,
    message: 'Совсем новый тред',
  }, { meId: 'u_me', now: t2 });

  const newCrt = ctx.db.prepare('SELECT thread_id, last_post_at, activity_at, unread FROM mm_crt_threads WHERE thread_id = ?').get('th_new');
  assert.equal(newCrt, undefined);
  assert.equal(queryCrtThreadsPage(ctx.db, { refresh: true, now: t2 }).items.some((row) => row.thread_id === 'th_new'), false);
});
