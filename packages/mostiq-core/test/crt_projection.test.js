import test from 'node:test';
import assert from 'node:assert/strict';
import { getMeta } from '../src/db.js';
import {
  CRT_SNAPSHOT_TTL_MS,
  MAX_CRT_ENTRIES,
  fetchAndSyncMmCrtThreads,
  materializeCrtThreads,
  normalizeCrtThread,
  queryCrtThreadsPage,
} from '../src/crt-projection.js';
import { BATCH2_ROUTES, registerBatch2Routes } from '../src/api-batch2-router.js';
import { seededDb, testDb, T0 } from './helpers.js';

const TEAM_ID = 'team0000000000000000000001';

function mmJsonFetch(payload, seenUrls = []) {
  return async (url, init) => {
    seenUrls.push({ url, method: init?.method });
    return { ok: true, status: 200, redirected: false, async text() { return JSON.stringify(payload); } };
  };
}

function routeDispatch(routes, handlers) {
  return async (method, pathname, { body = {}, query = new URLSearchParams() } = {}) => {
    for (const r of routes) {
      const m = r.pattern.exec(pathname);
      if (m && r.method === method) return handlers[r.name]({ params: m.slice(1), body, query });
    }
    throw new Error(`No route: ${method} ${pathname}`);
  };
}

test('uninitialized mm_crt_threads: возвращает stale_or_empty без fallback на all_threads', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const res = queryCrtThreadsPage(ctx.db, { now: T0 });
  assert.deepEqual(res.items, []);
  assert.equal(res.crt_source, 'uninitialized');
  assert.equal(res.stale_or_empty, true);
  assert.equal(res.fallback_all_threads, false);
  assert.equal(res.has_more, false);
  assert.equal(res.next_cursor, null);
});

test('fetchAndSyncMmCrtThreads: allowlist GET, extended upsert, D/G, unread, COALESCE и tie-breaker', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const seen = [];
  const payload = {
    threads: [
      {
        id: 't_dm_1', channel_id: 'c_dm', reply_count: 3, is_following: true,
        last_reply_at: 0, last_post_at: 5000, unread_replies: 2, unread_mentions: 1,
        channel: { id: 'c_dm', team_id: TEAM_ID, type: 'D', name: 'u1__u2', display_name: 'DM Анна' },
        post: { id: 't_dm_1', channel_id: 'c_dm', user_id: 'u2', create_at: 4000, message: 'DM root' },
      },
      {
        id: 't_gm_a', channel_id: 'c_gm', reply_count: 2, is_following: true,
        last_reply_at: 5000, last_post_at: 3000, unread_replies: 0, unread_mentions: 0,
        channel: { id: 'c_gm', team_id: TEAM_ID, type: 'G', name: 'gm1', display_name: 'GM Чат' },
        post: { id: 't_gm_a', channel_id: 'c_gm', user_id: 'u3', create_at: 3000, message: 'GM root' },
      },
      {
        id: 't_gm_z', channel_id: 'c_gm', reply_count: 1, is_following: true,
        last_reply_at: 5000, last_post_at: 2000, unread_replies: 1, unread_mentions: 0,
      },
      {
        id: 't_zero_replies', channel_id: 'c_dm', reply_count: 0, is_following: true,
        last_reply_at: 9999, last_post_at: 9999, unread_replies: 1, unread_mentions: 0,
      },
      {
        id: 't_unfollowed', channel_id: 'c_gm', reply_count: 5, is_following: false,
        last_reply_at: 9999, last_post_at: 9999, unread_replies: 4, unread_mentions: 1,
      },
    ],
  };

  const sync = await fetchAndSyncMmCrtThreads(ctx.db, {
    mmUrl: 'https://mm.example.test',
    token: 'tok-123',
    teamId: TEAM_ID,
    fetchImpl: mmJsonFetch(payload, seen),
    now: T0,
  });
  assert.equal(sync.ok, true);
  assert.equal(sync.synced, 5);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].method, 'GET');
  assert.equal(
    seen[0].url,
    `https://mm.example.test/api/v4/users/me/teams/${TEAM_ID}/threads?pageSize=200&extended=true&deleted=false&unread=false&threadsOnly=true`,
  );
  assert.equal(getMeta(ctx.db, 'crt_last_synced_at'), String(T0));
  assert.equal(getMeta(ctx.db, 'crt_last_error'), '');
  assert.equal(getMeta(ctx.db, 'crt_source'), 'mm_crt');
  assert.equal(ctx.db.prepare('SELECT type FROM channels WHERE id = ?').get('c_dm').type, 'D');
  assert.equal(ctx.db.prepare('SELECT message FROM posts WHERE id = ?').get('t_dm_1').message, 'DM root');

  const all = queryCrtThreadsPage(ctx.db, { now: T0 + 100 });
  assert.equal(all.crt_source, 'mm_crt');
  assert.equal(all.stale_or_empty, false);
  assert.equal(all.fallback_all_threads, false);
  // CRT требует ответы; при равном last_reply_at порядок задаёт thread_id DESC.
  assert.deepEqual(all.items.map((r) => r.thread_id), ['t_gm_z', 't_gm_a', 't_dm_1']);
  assert.equal(all.items.find((r) => r.thread_id === 't_dm_1').unread, 3);

  const unreadOnly = queryCrtThreadsPage(ctx.db, { filterUnread: true, now: T0 + 100 });
  assert.deepEqual(unreadOnly.items.map((r) => r.thread_id), ['t_gm_z', 't_dm_1']);
});

test('CRT сортирует по last_reply_at DESC независимо от last_post_at', (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const rows = [
    { id: 't_a', last_post_at: 100, last_reply_at: 500 },
    { id: 't_b', last_post_at: 200, last_reply_at: 200 },
    { id: 't_c', last_post_at: 200, last_reply_at: 999 },
  ].map((row) => normalizeCrtThread({
    ...row, channel_id: 'c1', reply_count: 1, is_following: true,
  }, TEAM_ID));
  assert.deepEqual(rows.map((row) => row.activity_at), [100, 200, 200]);
  materializeCrtThreads(ctx.db, rows, { now: T0 });
  materializeCrtThreads(ctx.db, rows, { now: T0 + 1 });
  assert.deepEqual(
    ctx.db.prepare('SELECT activity_at FROM mm_crt_threads ORDER BY thread_id').all().map((row) => row.activity_at),
    [100, 200, 200],
  );
  const page = queryCrtThreadsPage(ctx.db, { now: T0 + 2 });
  assert.deepEqual(page.items.map((row) => row.thread_id), ['t_c', 't_a', 't_b']);
});

test('CRT при нулевом last_post_at сортирует по last_reply_at DESC, затем thread_id DESC', (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const rows = [
    { id: 'b', last_post_at: 0, last_reply_at: 200 },
    { id: 'a', last_post_at: 0, last_reply_at: 200 },
    { id: 'z', last_post_at: 0, last_reply_at: 100 },
  ].map((row) => normalizeCrtThread({
    ...row, channel_id: 'c1', reply_count: 1, is_following: true,
  }, TEAM_ID));
  assert.deepEqual(rows.map((row) => row.activity_at), [0, 0, 0]);
  materializeCrtThreads(ctx.db, rows, { now: T0 });
  materializeCrtThreads(ctx.db, rows, { now: T0 + 1 });
  assert.deepEqual(
    ctx.db.prepare('SELECT activity_at FROM mm_crt_threads ORDER BY thread_id').all().map((row) => row.activity_at),
    [0, 0, 0],
  );
  const page = queryCrtThreadsPage(ctx.db, { now: T0 + 2 });
  assert.deepEqual(page.items.map((row) => row.thread_id), ['b', 'a', 'z']);
});

test('100-страничная устойчивость при фоновом reorder в mm_crt_threads', (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const items = [];
  for (let i = 1; i <= 300; i += 1) {
    items.push(normalizeCrtThread({
      id: `thr_${String(i).padStart(4, '0')}`,
      channel_id: i % 2 === 0 ? 'c_dm' : 'c_gm',
      reply_count: 2,
      is_following: true,
      last_reply_at: 1000 + i,
      last_post_at: 1000,
      unread_replies: i % 3,
      unread_mentions: 0,
    }, TEAM_ID));
  }
  materializeCrtThreads(ctx.db, items, { now: T0 });

  const collected = [];
  let cursor = null;
  let pages = 0;
  do {
    const page = queryCrtThreadsPage(ctx.db, { limit: 3, cursor, now: T0 + pages * 10 });
    pages += 1;
    collected.push(...page.items.map((r) => r.thread_id));
    cursor = page.next_cursor;
    if (pages === 10 || pages === 50) {
      ctx.db.prepare('UPDATE mm_crt_threads SET last_reply_at = last_reply_at + 99999, activity_at = activity_at + 99999 WHERE thread_id = ?').run('thr_0005');
      ctx.db.prepare('UPDATE mm_crt_threads SET last_reply_at = 1, activity_at = 1 WHERE thread_id = ?').run('thr_0290');
    }
  } while (cursor);

  assert.equal(pages, 100);
  assert.equal(collected.length, 300);
  assert.equal(new Set(collected).size, 300);
});

test('expired snapshot (409 CRT_SNAPSHOT_EXPIRED) и query_hash mismatch', (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  materializeCrtThreads(ctx.db, [
    normalizeCrtThread({ id: 't1', channel_id: 'c1', reply_count: 1, is_following: true, last_reply_at: 200, last_post_at: 200, unread_replies: 1 }, TEAM_ID),
    normalizeCrtThread({ id: 't2', channel_id: 'c1', reply_count: 1, is_following: true, last_reply_at: 100, last_post_at: 100, unread_replies: 0 }, TEAM_ID),
  ], { now: T0 });

  const first = queryCrtThreadsPage(ctx.db, { limit: 1, now: T0 });
  assert.ok(first.next_cursor);

  assert.throws(
    () => queryCrtThreadsPage(ctx.db, { limit: 1, cursor: first.next_cursor, filterUnread: true, now: T0 + 100 }),
    (e) => e.status === 409 && e.code === 'CRT_SNAPSHOT_EXPIRED',
  );
  assert.throws(
    () => queryCrtThreadsPage(ctx.db, { limit: 1, cursor: first.next_cursor, now: T0 + CRT_SNAPSHOT_TTL_MS + 1 }),
    (e) => e.status === 409 && e.code === 'CRT_SNAPSHOT_EXPIRED',
  );

  const refreshed = queryCrtThreadsPage(ctx.db, { limit: 1, cursor: first.next_cursor, refresh: true, now: T0 + CRT_SNAPSHOT_TTL_MS + 1 });
  assert.equal(refreshed.items[0].thread_id, 't1');
});

test('<= 20000 cap (MAX_CRT_ENTRIES) при материализации', (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const bulk = [];
  for (let i = 1; i <= MAX_CRT_ENTRIES + 50; i += 1) {
    bulk.push(normalizeCrtThread({
      id: `cap_${String(i).padStart(5, '0')}`,
      channel_id: 'c1',
      reply_count: 1,
      is_following: true,
      last_reply_at: i,
      last_post_at: i,
    }, TEAM_ID));
  }
  const res = materializeCrtThreads(ctx.db, bulk, { now: T0 });
  assert.equal(res.total, MAX_CRT_ENTRIES);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM mm_crt_threads').get().c, MAX_CRT_ENTRIES);
  assert.equal(ctx.db.prepare('SELECT 1 FROM mm_crt_threads WHERE thread_id = ?').get('cap_00001'), undefined);
  assert.ok(ctx.db.prepare('SELECT 1 FROM mm_crt_threads WHERE thread_id = ?').get('cap_20050'));
});

test('api-batch2-router: diagnostics и POST /api/v1/crt/refresh', async (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const events = [];
  const handlers = registerBatch2Routes({
    db: ctx.db,
    dataDir: ctx.dir,
    now: () => T0,
    emit: (type, payload) => events.push({ type, payload }),
    mmUrl: 'https://mm.example.test',
    token: 'tok-abc',
    teamId: TEAM_ID,
    fetchImpl: mmJsonFetch({ threads: [{ id: 'p1', channel_id: 'c_dev', reply_count: 4, is_following: true, last_reply_at: T0, last_post_at: T0 }] }),
  });
  const call = routeDispatch(BATCH2_ROUTES, handlers);

  const td = await call('GET', '/api/v1/threads/p1/diagnostics');
  assert.equal(td.status, 200);
  assert.equal(td.body.thread_id, 'p1');

  const cd = await call('GET', '/api/v1/channels/c_dev/diagnostics');
  assert.equal(cd.status, 200);
  assert.equal(cd.body.channel_id, 'c_dev');

  const rf = await call('POST', '/api/v1/crt/refresh', { body: {} });
  assert.equal(rf.status, 200);
  assert.equal(rf.body.crt_source, 'mm_crt');
  assert.equal(events.some((e) => e.type === 'crt.refreshed'), true);
});

test('queryCrtThreadsPage: проецирует title, channel_name, resolved_display_name и first_preview', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  await fetchAndSyncMmCrtThreads(ctx.db, {
    mmUrl: 'https://mm.example.test',
    token: 'tok-meta',
    teamId: TEAM_ID,
    now: T0,
    fetchImpl: mmJsonFetch({
      threads: [{
        id: 't_meta_1',
        channel_id: 'c_meta_1',
        reply_count: 2,
        is_following: true,
        last_reply_at: 7000,
        last_post_at: 6500,
        channel: { id: 'c_meta_1', team_id: TEAM_ID, type: 'P', name: 'gd-giga', display_name: 'GD-GigaExplorator' },
        post: { id: 't_meta_1', channel_id: 'c_meta_1', user_id: 'u1', create_at: 6000, message: 'Заголовок первого поста треда' },
      }],
    }),
  });
  const page = queryCrtThreadsPage(ctx.db, { now: T0 + 10 });
  const row = page.items.find((r) => r.thread_id === 't_meta_1');
  assert.ok(row);
  assert.equal(row.id, 't_meta_1');
  assert.equal(row.title, 'Заголовок первого поста треда');
  assert.equal(row.channel_name, 'gd-giga');
  assert.equal(row.resolved_display_name, 'GD-GigaExplorator');
  assert.equal(row.first_preview, 'Заголовок первого поста треда');
});
