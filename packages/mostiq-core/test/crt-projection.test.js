// W0-02 (red-фаза до Wave 1): проекция CRT — только треды с ответами и подпиской, pinned сверху,
// порядок last_reply_at DESC, вкладки All/Unreads/Favorites и неизменный 4-уровневый мьют.
// Контракт: queryCrtThreadsPage(db, { tab: 'all' | 'unreads' | 'favorites' }); favorites = pinned (triage_state.pinned).
import test from 'node:test';
import assert from 'node:assert/strict';
import { materializeCrtThreads, normalizeCrtThread, queryCrtThreadsPage } from '../src/crt-projection.js';
import { createMuteRule, listMuteRules, normalizeReplayRule, replay, SCOPE_ORDER } from '../src/anti-noise.js';
import { buildInbox, explainThread } from '../src/inbox.js';
import { seededDb, testDb, T0 } from './helpers.js';

const TEAM = 'team0000000000000000000001';
const NOW = T0 + 1_000_000;

// Фикстура: last_post_at намеренно идёт в обратном порядке к last_reply_at — различает ключи сортировки.
const FIXTURE = [
  { id: 't_pin_old', replies: 2, lastReply: 1000, lastPost: 900, unread: 1, pinned: true },
  { id: 't_pin_new', replies: 1, lastReply: 2000, lastPost: 800, unread: 1, pinned: true },
  { id: 't_mid', replies: 1, lastReply: 3000, lastPost: 700, unread: 2 },
  { id: 't_new', replies: 3, lastReply: 5000, lastPost: 100, unread: 0 },
  { id: 't_zero', replies: 0, lastReply: 9000, lastPost: 9900, unread: 1 },
  { id: 't_unfollowed', replies: 4, following: false, lastReply: 9500, lastPost: 9950, unread: 3 },
];

function seedCrt(db, rows, { teamId = TEAM, channelId = 'c_crt' } = {}) {
  db.prepare(`INSERT OR IGNORE INTO channels(id, team_id, type, name, display_name, resolved_display_name, updated_at)
    VALUES(?, ?, 'O', 'crt', 'CRT', 'CRT', ?)`).run(channelId, teamId, T0);
  const normalized = [];
  for (const r of rows) {
    const following = r.following !== false;
    db.prepare(`INSERT INTO threads(id, channel_id, root_post_id, author_id, title, reply_count, first_post_at,
      last_post_at, unread_count, is_following, last_reply_at, updated_at)
      VALUES(?, ?, ?, 'u_anna', ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(r.id, channelId, r.id, r.id, r.replies, r.lastPost, r.lastPost, r.unread || 0, following ? 1 : 0, r.lastReply, T0);
    if (r.pinned) db.prepare("INSERT INTO triage_state(thread_id, status, pinned, updated_at) VALUES(?, 'inbox', 1, ?)").run(r.id, T0);
    normalized.push(normalizeCrtThread({
      id: r.id, channel_id: channelId, reply_count: r.replies, is_following: following,
      last_reply_at: r.lastReply, last_post_at: r.lastPost, unread_replies: r.unread || 0, unread_mentions: 0,
    }, teamId));
  }
  materializeCrtThreads(db, normalized, { teamId, now: T0 });
}

const ids = (res) => res.items.map((r) => r.thread_id);
const isPinned = (item) => Number(item.pinned ?? item.is_pinned ?? 0) === 1;

function fixtureDb(t, rows = FIXTURE) {
  const ctx = testDb();
  t.after(ctx.close);
  seedCrt(ctx.db, rows);
  return ctx.db;
}

test('CRT All: только reply_count >= 1 и is_following = 1', (t) => {
  const db = fixtureDb(t);
  const res = queryCrtThreadsPage(db, { tab: 'all', now: NOW });
  assert.deepEqual([...ids(res)].sort(), ['t_mid', 't_new', 't_pin_new', 't_pin_old']);
  for (const item of res.items) {
    assert.ok(Number(item.reply_count) >= 1, `${item.thread_id}: reply_count >= 1`);
    assert.equal(Number(item.is_following), 1, `${item.thread_id}: is_following = 1`);
  }
  assert.equal(res.total, 4);
});

test('CRT All: pinned сверху, затем last_reply_at DESC (а не last_post_at)', (t) => {
  const db = fixtureDb(t);
  const res = queryCrtThreadsPage(db, { tab: 'all', now: NOW });
  assert.deepEqual(ids(res), ['t_pin_new', 't_pin_old', 't_new', 't_mid']);
  assert.deepEqual(res.items.map(isPinned), [true, true, false, false]);
});

test('CRT: равные last_reply_at — tie-breaker thread_id DESC внутри pinned и обычных', (t) => {
  const db = fixtureDb(t, [
    { id: 't_a', replies: 1, lastReply: 500, lastPost: 1 },
    { id: 't_b', replies: 1, lastReply: 500, lastPost: 2 },
    { id: 't_p1', replies: 1, lastReply: 400, lastPost: 3, pinned: true },
    { id: 't_p2', replies: 1, lastReply: 400, lastPost: 4, pinned: true },
  ]);
  assert.deepEqual(ids(queryCrtThreadsPage(db, { tab: 'all', now: NOW })), ['t_p2', 't_p1', 't_b', 't_a']);
});

test('CRT Unreads: reply_count >= 1, is_following = 1, unread > 0, pinned сверху', (t) => {
  const db = fixtureDb(t);
  const res = queryCrtThreadsPage(db, { tab: 'unreads', now: NOW });
  assert.deepEqual(ids(res), ['t_pin_new', 't_pin_old', 't_mid']);
  for (const item of res.items) assert.ok(Number(item.unread) > 0, `${item.thread_id}: unread > 0`);
  // Совместимость: legacy-флаг filterUnread даёт тот же набор.
  assert.deepEqual(ids(queryCrtThreadsPage(db, { filterUnread: true, now: NOW })), ids(res));
});

test('CRT Favorites: только pinned с ответами и подпиской, порядок last_reply_at DESC', (t) => {
  const db = fixtureDb(t, [
    ...FIXTURE,
    { id: 't_pin_zero', replies: 0, lastReply: 8000, lastPost: 8000, pinned: true },
    { id: 't_pin_unfollowed', replies: 2, following: false, lastReply: 7000, lastPost: 7000, pinned: true },
  ]);
  const res = queryCrtThreadsPage(db, { tab: 'favorites', now: NOW });
  assert.deepEqual(ids(res), ['t_pin_new', 't_pin_old']);
  assert.ok(res.items.every(isPinned));
});

test('CRT: пагинация снапшота сохраняет pinned-first, курсор привязан к вкладке', (t) => {
  const db = fixtureDb(t);
  const page1 = queryCrtThreadsPage(db, { tab: 'all', limit: 2, now: NOW });
  assert.deepEqual(ids(page1), ['t_pin_new', 't_pin_old']);
  assert.equal(page1.has_more, true);
  const page2 = queryCrtThreadsPage(db, { tab: 'all', limit: 2, cursor: page1.next_cursor, now: NOW + 1 });
  assert.deepEqual(ids(page2), ['t_new', 't_mid']);
  assert.equal(page2.has_more, false);
  assert.throws(
    () => queryCrtThreadsPage(db, { tab: 'favorites', cursor: page1.next_cursor, now: NOW + 2 }),
    (err) => err.code === 'CRT_SNAPSHOT_EXPIRED',
  );
});

test('мьют: приоритет thread > user_in_channel > user_global > channel (replay, чистая функция)', () => {
  const ctx = { threadId: 'p1', channelId: 'c_dev', userId: 'u_anna' };
  const mk = (scope, extra, createdAt) => normalizeReplayRule({ id: `v_${scope}`, scope, created_at: createdAt, ...extra });
  const rules = [
    mk('channel', { channel_id: 'c_dev' }, 1),
    mk('user_global', { user_id: 'u_anna' }, 2),
    mk('user_in_channel', { user_id: 'u_anna', channel_id: 'c_dev' }, 3),
    mk('thread', { thread_id: 'p1' }, 4),
  ];
  assert.deepEqual(SCOPE_ORDER, ['thread', 'user_in_channel', 'user_global', 'channel']);
  const winners = [];
  for (let i = rules.length - 1; i >= 0; i -= 1) {
    const d = replay(rules.slice(0, i + 1), ctx, { now: NOW });
    winners.push(d.winner.scope);
    assert.equal(d.hidden, true);
  }
  assert.deepEqual(winners, ['thread', 'user_in_channel', 'user_global', 'channel']);
  const unmute = replay([...rules, mk('thread', { thread_id: 'p1', unmute_override: 1, id: 'v_unmute' }, 5)], ctx, { now: NOW });
  assert.equal(unmute.hidden, false);
  assert.equal(unmute.winner.effect, 'unmute');
});

test('мьют в CRT: Explain и dry-run Replay не меняют БД, thread-правило перебивает channel', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const { db } = ctx;
  materializeCrtThreads(db, [normalizeCrtThread({
    id: 'p1', channel_id: 'c_dev', reply_count: 4, is_following: true,
    last_reply_at: T0 + 400_000, last_post_at: T0 + 400_000,
  }, TEAM)], { teamId: TEAM, now: NOW });
  createMuteRule(db, { scope: 'channel', channelId: 'c_dev' }, { now: NOW });
  createMuteRule(db, { scope: 'thread', threadId: 'p1', unmuteOverride: true }, { now: NOW + 1 });

  const counts = () => ['mute_rules', 'rule_audit_log', 'mm_crt_threads', 'threads', 'posts']
    .map((table) => db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);
  const before = counts();

  const explain = explainThread(db, 'p1', { now: NOW + 2 });
  assert.equal(explain.thread_id, 'p1');
  assert.equal(explain.decision.hidden, false);
  assert.equal(explain.decision.winner.scope, 'thread');
  assert.equal(explain.matched_rules.length, 2);
  assert.equal(explain.all_rules.length, 2);

  const ctxP1 = { threadId: 'p1', channelId: 'c_dev', userId: 'u_anna' };
  // В dry-run заменяем thread-unmute виртуальным мьютом, сохраняя правило канала.
  const channelRules = listMuteRules(db).filter((rule) => rule.scope === 'channel');
  assert.equal(replay(channelRules, ctxP1, { now: NOW + 3 }).winner.scope, 'channel');
  const dry = replay([...channelRules, normalizeReplayRule({ id: 'virt', scope: 'thread', thread_id: 'p1', created_at: NOW + 9 })], ctxP1, { now: NOW + 3 });
  assert.equal(dry.hidden, true);
  assert.equal(dry.winner.rule_id, 'virt');
  assert.equal(dry.winner.scope, 'thread');
  assert.deepEqual(counts(), before);

  const item = buildInbox(db, { tab: 'threads', now: NOW + 4 }).items.find((i) => i.thread_id === 'p1');
  assert.ok(item, 'CRT-тред p1 присутствует в inbox');
  assert.equal(item.hidden, false);
  assert.equal(item.decision.winner.scope, 'thread');
  assert.deepEqual(counts(), before);
});
