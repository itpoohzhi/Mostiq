// UX-v11 REQ-03: общая лента (listGlobalFeed + GET /api/v1/feed + индекс posts_time_id_idx).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/index.js';
import { migrate } from '../src/schema.js';
import { ensureGlobalFeedIndex } from '../src/migrations.js';
import { createMuteRule } from '../src/anti-noise.js';
import { listGlobalFeed } from '../src/global-feed.js';
import { seededDb, api, T0 } from './helpers.js';

function insertPost(db, { id, channel_id = 'c_dev', user_id = 'u_bob', create_at, message = 'msg', type = '' }) {
  db.prepare(`INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, message, message_lower, type)
    VALUES(?,?,?,?,?,?,?,?)`).run(id, id, channel_id, user_id, create_at, message, message.toLowerCase(), type);
}

test('REQ-03: индекс posts_time_id_idx создаётся идемпотентно (schema + migrations)', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const idx = () => ctx.db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='posts_time_id_idx'").get();
  assert.match(idx().sql, /posts\(create_at DESC, id DESC\)/);
  ensureGlobalFeedIndex(ctx.db);
  migrate(ctx.db);
  assert.ok(idx());
  ctx.db.exec('DROP INDEX posts_time_id_idx');
  assert.equal(idx(), undefined);
  ensureGlobalFeedIndex(ctx.db);
  assert.ok(idx());
});

test('REQ-03: порядок create_at DESC, поля источника и системные посты исключены', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  insertPost(ctx.db, { id: 'sys1', create_at: T0 + 700_000, type: 'system_join_channel' });
  const res = listGlobalFeed(ctx.db, { limit: 50, meId: 'u_me' });
  assert.equal(res.items.length, 7);
  assert.equal(res.has_more, false);
  assert.equal(res.next_cursor, null);
  const ts = res.items.map((p) => p.create_at);
  assert.deepEqual(ts, [...ts].sort((a, b) => b - a));
  assert.equal(res.items[0].id, 'p7');
  const dm = res.items.find((p) => p.id === 'p6');
  assert.equal(dm.is_dm, true);
  assert.equal(dm.channel_type, 'D');
  assert.equal(dm.channel_id, 'c_dm');
  assert.equal(dm.channel_display_name, 'Анна Иванова');
  assert.equal(dm.author, 'Анна Иванова');
  const root = res.items.find((p) => p.id === 'p1');
  assert.equal(root.channel_name, 'dev');
  assert.equal(root.channel_display_name, 'Разработка');
  assert.equal(root.is_dm, false);
  assert.equal(root.thread_id, 'p1');
  assert.equal(root.reply_count, 4);
  assert.ok(Array.isArray(root.reactions));
  const reply = res.items.find((p) => p.id === 'p2');
  assert.equal(reply.root_id, 'p1');
  assert.equal(reply.reply_to_post_id, 'p1');
  assert.ok(!res.items.some((p) => p.id === 'sys1'));
});

test('REQ-03: keyset-пагинация без дублей, включая одинаковый create_at', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  insertPost(ctx.db, { id: 'tie_a', create_at: T0 + 800_000 });
  insertPost(ctx.db, { id: 'tie_b', create_at: T0 + 800_000 });
  insertPost(ctx.db, { id: 'tie_c', create_at: T0 + 800_000 });
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const res = listGlobalFeed(ctx.db, { limit: 2, beforeTs: cursor?.before_ts ?? null, beforeId: cursor?.before_id ?? null });
    assert.ok(res.items.length <= 2);
    seen.push(...res.items.map((p) => p.id));
    if (res.has_more) assert.ok(res.next_cursor && res.next_cursor.before_ts > 0 && res.next_cursor.before_id);
    else assert.equal(res.next_cursor, null);
    cursor = res.next_cursor;
    pages += 1;
  } while (cursor && pages < 20);
  assert.equal(seen.length, 10);
  assert.equal(new Set(seen).size, 10);
  assert.deepEqual(seen.slice(0, 3), ['tie_c', 'tie_b', 'tie_a']);
  assert.equal(seen[3], 'p7');
});

test('REQ-03: фильтры channelType / teamId', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const ids = (opts) => listGlobalFeed(ctx.db, opts).items.map((p) => p.id);
  assert.deepEqual(ids({ channelType: 'dm' }).sort(), ['p6']);
  assert.equal(ids({ channelType: 'channels' }).length, 6);
  assert.equal(ids({ channelType: 'bogus' }).length, 7);
  ctx.db.prepare("UPDATE channels SET team_id = 't1' WHERE id = 'c_dev'").run();
  assert.equal(ids({ teamId: 't1' }).length, 7);
  assert.deepEqual(ids({ teamId: 't2' }), ['p6']);
});

test('REQ-03: includeMuted — channels.is_muted и mute_rules', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const ids = (opts) => listGlobalFeed(ctx.db, { limit: 50, ...opts }).items.map((p) => p.id);
  ctx.db.prepare("UPDATE channels SET is_muted = 1 WHERE id = 'c_dev'").run();
  assert.deepEqual(ids({}), ['p6']);
  assert.equal(ids({ includeMuted: true }).length, 7);
  ctx.db.prepare("UPDATE channels SET is_muted = 0 WHERE id = 'c_dev'").run();
  createMuteRule(ctx.db, { scope: 'user_global', user_id: 'u_bob', reason: 'шум' }, { now: T0 });
  const visible = ids({});
  assert.ok(!visible.includes('p4') && !visible.includes('p7'));
  assert.ok(visible.includes('p1'));
  assert.equal(ids({ includeMuted: true }).length, 7);
});

test('REQ-03: has_more при массовом mute-фильтре не теряет посты за пределами батча', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  for (let i = 0; i < 12; i += 1) insertPost(ctx.db, { id: `noise_${i}`, user_id: 'u_noise', create_at: T0 + 900_000 + i });
  createMuteRule(ctx.db, { scope: 'user_global', user_id: 'u_noise', reason: 'шум' }, { now: T0 });
  const res = listGlobalFeed(ctx.db, { limit: 3 });
  assert.deepEqual(res.items.map((p) => p.id), ['p7', 'p6', 'p5']);
  assert.equal(res.has_more, true);
  assert.equal(res.items.some((p) => p.id.startsWith('noise_')), false);
});

test('REQ-03: поиск q (регистр, спецсимволы LIKE экранированы)', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  insertPost(ctx.db, { id: 'pct', create_at: T0 + 950_000, message: 'Скидка 100% точно' });
  const ids = (q) => listGlobalFeed(ctx.db, { search: q }).items.map((p) => p.id);
  assert.deepEqual(ids('посмотри PR'), ['p6']);
  assert.deepEqual(ids('100%'), ['pct']);
  assert.deepEqual(ids('%'), ['pct']);
  assert.deepEqual(ids('_'), []);
  assert.deepEqual(ids('нет такого'), []);
});

test('REQ-03: GET /api/v1/feed — query-параметры, курсор, валидация', async (t) => {
  const ctx = seededDb();
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, env: { ...process.env } });
  t.after(async () => { await srv.close(); ctx.close(); });
  const p1 = await api(srv.url, srv.token, '/api/v1/feed?limit=3');
  assert.equal(p1.status, 200);
  assert.equal(p1.body.items.length, 3);
  assert.equal(p1.body.has_more, true);
  const { before_ts, before_id } = p1.body.next_cursor;
  const p2 = await api(srv.url, srv.token, `/api/v1/feed?limit=50&before_ts=${before_ts}&before_id=${before_id}`);
  assert.equal(p2.status, 200);
  assert.equal(p2.body.items.length, 4);
  assert.equal(p2.body.has_more, false);
  assert.equal(p2.body.next_cursor, null);
  const dm = await api(srv.url, srv.token, '/api/v1/feed?channel_type=dm');
  assert.deepEqual(dm.body.items.map((p) => p.id), ['p6']);
  const q = await api(srv.url, srv.token, `/api/v1/feed?q=${encodeURIComponent('Релиз')}`);
  assert.deepEqual(q.body.items.map((p) => p.id), ['p7']);
  const bad = await api(srv.url, srv.token, '/api/v1/feed?channel_type=zzz');
  assert.equal(bad.status, 400);
});
