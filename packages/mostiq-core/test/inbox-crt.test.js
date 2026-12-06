// W0-02 (red-фаза до Wave 1): buildInbox(tab:'threads') при активном CRT — без reply_count = 0,
// вкладки all/unreads/favorites и порядок pinned-first + last_reply_at DESC.
// Контракт: buildInbox(db, { tab: 'threads', crtTab: 'all' | 'unreads' | 'favorites' }); favorites = pinned.
// Локальный fallback (пустой mm_crt_threads) и tab:'all_threads' остаются прежними — сообщения без ответов видны.
import test from 'node:test';
import assert from 'node:assert/strict';
import { materializeCrtThreads, normalizeCrtThread } from '../src/crt-projection.js';
import { buildInbox } from '../src/inbox.js';
import { testDb, T0 } from './helpers.js';

const TEAM = 'team0000000000000000000001';
const OTHER_TEAM = 'team0000000000000000000002';
const NOW = T0 + 1_000_000;

// last_post_at идёт в обратном порядке к last_reply_at — отличает ключ сортировки last_reply_at.
const FIXTURE = [
  { id: 't_pin_old', replies: 2, lastReply: 1000, lastPost: 900, unread: 1, pinned: true },
  { id: 't_pin_new', replies: 1, lastReply: 2000, lastPost: 800, unread: 1, pinned: true },
  { id: 't_mid', replies: 1, lastReply: 3000, lastPost: 700, unread: 2 },
  { id: 't_new', replies: 3, lastReply: 5000, lastPost: 100, unread: 0 },
  { id: 't_zero', replies: 0, lastReply: 0, lastPost: 9900, unread: 1 },
  { id: 't_unfollowed', replies: 4, following: false, lastReply: 9500, lastPost: 9950, unread: 3 },
  { id: 't_other_team', replies: 2, lastReply: 6000, lastPost: 50, unread: 1, channel: 'c_other' },
];

function seed(db, rows, { crt = true } = {}) {
  const addChannel = db.prepare(`INSERT OR IGNORE INTO channels(id, team_id, type, name, display_name, resolved_display_name, updated_at)
    VALUES(?, ?, 'O', ?, ?, ?, ?)`);
  addChannel.run('c_crt', TEAM, 'crt', 'CRT', 'CRT', T0);
  addChannel.run('c_other', OTHER_TEAM, 'other', 'Other', 'Other', T0);
  const normalized = [];
  for (const r of rows) {
    const following = r.following !== false;
    const channelId = r.channel || 'c_crt';
    db.prepare(`INSERT INTO threads(id, channel_id, root_post_id, author_id, title, reply_count, first_post_at,
      last_post_at, unread_count, is_following, last_reply_at, updated_at)
      VALUES(?, ?, ?, 'u_anna', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(r.id, channelId, r.id, r.id, r.replies, r.lastPost, r.lastPost, r.unread || 0, following ? 1 : 0, r.lastReply, T0);
    if (r.pinned) db.prepare("INSERT INTO triage_state(thread_id, status, pinned, updated_at) VALUES(?, 'inbox', 1, ?)").run(r.id, T0);
    normalized.push(normalizeCrtThread({
      id: r.id, channel_id: channelId, reply_count: r.replies, is_following: following,
      last_reply_at: r.lastReply, last_post_at: r.lastPost, unread_replies: r.unread || 0, unread_mentions: 0,
    }, channelId === 'c_other' ? OTHER_TEAM : TEAM));
  }
  if (crt) materializeCrtThreads(db, normalized, { teamId: TEAM, now: T0 });
}

const ids = (res) => res.items.map((i) => i.thread_id);

function fixtureDb(t, opts) {
  const ctx = testDb();
  t.after(ctx.close);
  seed(ctx.db, FIXTURE, opts);
  return ctx.db;
}

test('inbox threads + CRT: треды с reply_count = 0 и без подписки отфильтрованы', (t) => {
  const db = fixtureDb(t);
  const res = buildInbox(db, { tab: 'threads', now: NOW });
  assert.equal(res.crt_source, 'mm_crt_threads');
  assert.equal(res.crt_fallback_local, false);
  assert.ok(!ids(res).includes('t_zero'), 'reply_count = 0 не попадает в CRT-вид');
  assert.ok(!ids(res).includes('t_unfollowed'), 'is_following = 0 не попадает в CRT-вид');
  for (const item of res.items) assert.ok(item.reply_count >= 1, `${item.thread_id}: reply_count >= 1`);
  assert.equal(res.total, ids(res).length, 'total не учитывает отфильтрованные треды без ответов');
});

test('inbox threads + CRT (crtTab=all): pinned сверху, затем last_reply_at DESC', (t) => {
  const db = fixtureDb(t);
  const res = buildInbox(db, { tab: 'threads', crtTab: 'all', now: NOW });
  assert.deepEqual(ids(res), ['t_pin_new', 't_pin_old', 't_other_team', 't_new', 't_mid']);
  assert.deepEqual(res.items.map((i) => Number(i.pinned)), [1, 1, 0, 0, 0]);
});

test('inbox threads + CRT: равные last_reply_at — id DESC, pinned по-прежнему сверху', (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  seed(ctx.db, [
    { id: 't_a', replies: 1, lastReply: 500, lastPost: 1 },
    { id: 't_b', replies: 1, lastReply: 500, lastPost: 2 },
    { id: 't_p1', replies: 1, lastReply: 400, lastPost: 3, pinned: true },
    { id: 't_p2', replies: 1, lastReply: 400, lastPost: 4, pinned: true },
  ]);
  assert.deepEqual(ids(buildInbox(ctx.db, { tab: 'threads', crtTab: 'all', now: NOW })), ['t_p2', 't_p1', 't_b', 't_a']);
});

test('inbox threads + CRT (crtTab=unreads): только непрочитанные с ответами', (t) => {
  const db = fixtureDb(t);
  const res = buildInbox(db, { tab: 'threads', crtTab: 'unreads', now: NOW });
  assert.deepEqual(ids(res), ['t_pin_new', 't_pin_old', 't_other_team', 't_mid']);
  for (const item of res.items) assert.ok(item.unread_count > 0, `${item.thread_id}: unread_count > 0`);
  assert.equal(res.total, 4);
});

test('inbox threads + CRT (crtTab=favorites): только pinned, порядок last_reply_at DESC', (t) => {
  const db = fixtureDb(t);
  const res = buildInbox(db, { tab: 'threads', crtTab: 'favorites', now: NOW });
  assert.deepEqual(ids(res), ['t_pin_new', 't_pin_old']);
  assert.ok(res.items.every((i) => Number(i.pinned) === 1));
  assert.equal(res.total, 2);
});

test('inbox threads + CRT: teamId сохраняет фильтры вкладок и порядок', (t) => {
  const db = fixtureDb(t);
  const res = buildInbox(db, { tab: 'threads', crtTab: 'all', teamId: TEAM, now: NOW });
  assert.deepEqual(ids(res), ['t_pin_new', 't_pin_old', 't_new', 't_mid']);
});

test('inbox threads + CRT: пагинация limit/offset держит pinned-first порядок', (t) => {
  const db = fixtureDb(t);
  const page1 = buildInbox(db, { tab: 'threads', crtTab: 'all', limit: 2, offset: 0, now: NOW });
  const page2 = buildInbox(db, { tab: 'threads', crtTab: 'all', limit: 2, offset: 2, now: NOW });
  assert.deepEqual(ids(page1), ['t_pin_new', 't_pin_old']);
  assert.equal(page1.has_more, true);
  assert.deepEqual(ids(page2), ['t_other_team', 't_new']);
  assert.equal(page2.has_more, true);
});

test('регрессия: без CRT-проекции threads исключает reply_count = 0, а all_threads сохраняет сообщения без ответов', (t) => {
  const db = fixtureDb(t, { crt: false });
  const local = buildInbox(db, { tab: 'threads', now: NOW });
  assert.equal(local.crt_fallback_local, true);
  assert.equal(local.crt_source, 'local_fallback');
  assert.equal(ids(local).includes('t_zero'), false);
  const all = buildInbox(db, { tab: 'all_threads', now: NOW });
  assert.equal(all.crt_source, 'all_threads');
  assert.ok(ids(all).includes('t_zero'));
});
