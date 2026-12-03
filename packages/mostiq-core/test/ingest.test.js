import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { ingestBundle, ingestFromIndex, ingestFromSnapshot } from '../src/ingest.js';
import { expandBurst, burstSummaries, computeBursts, groupSeries } from '../src/bursts.js';
import { openReadOnlySnapshot } from '../src/db.js';
import { testDb, seededDb, fixtureBundle, tmpDataDir, cleanup, T0 } from './helpers.js';

test('импорт фикстур: дедупликация по id и стабильный seq', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  assert.equal(ctx.stats.posts_inserted, 7);
  const seqBefore = ctx.db.prepare('SELECT seq FROM posts WHERE id=?').get('p1').seq;
  const again = ingestBundle(ctx.db, fixtureBundle(), { now: T0 + 2_000_000 });
  assert.equal(again.posts_inserted, 0);
  assert.equal(again.posts_updated, 7);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM posts').get().c, 7);
  assert.equal(ctx.db.prepare('SELECT seq FROM posts WHERE id=?').get('p1').seq, seqBefore);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM posts_fts').get().c, 7);
  const thread = ctx.db.prepare('SELECT * FROM threads WHERE id=?').get('p1');
  assert.equal(thread.reply_count, 4);
  assert.equal(thread.last_post_at, T0 + 400_000);
  assert.deepEqual(JSON.parse(thread.participants_json), ['u_anna', 'u_bob']);
});

test('DM-нормализация: resolved_display_name не равен me', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const dm = ctx.db.prepare('SELECT * FROM channels WHERE id=?').get('c_dm');
  assert.equal(dm.resolved_display_name, 'Анна Иванова');
  assert.equal(dm.peer_user_id, 'u_anna');
  const dm2 = ctx.db.prepare('SELECT * FROM channels WHERE id=?').get('c_dm2');
  assert.equal(dm2.resolved_display_name, 'bob');
  assert.notEqual(dm2.resolved_display_name, 'me');
  const selfDm = ingestBundle(ctx.db, { meId: 'u_me', channels: [{ id: 'c_self', type: 'D', name: 'u_me__u_me' }] });
  assert.equal(selfDm.channels, 1);
  assert.equal(ctx.db.prepare('SELECT resolved_display_name FROM channels WHERE id=?').get('c_self').resolved_display_name, 'Заметки (вы)');
});

test('Burst Coalescing: серия <=90с склеена, раскрытие в один вызов', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const bursts = burstSummaries(ctx.db, 'p1');
  assert.equal(bursts.length, 1);
  assert.equal(bursts[0].burst_id, 'p1');
  assert.equal(bursts[0].count, 3);
  assert.deepEqual(bursts[0].post_ids, ['p1', 'p2', 'p3']);
  assert.equal(expandBurst(ctx.db, 'p1').length, 3);
  assert.equal(ctx.db.prepare('SELECT burst_id FROM posts WHERE id=?').get('p5').burst_id, null);
  const recomputed = computeBursts(ctx.db, { windowMs: 1000 });
  assert.equal(recomputed.bursts, 0);
  assert.equal(groupSeries([{ user_id: 'a', create_at: 0 }, { user_id: 'a', create_at: 120_000 }]).length, 1);
  assert.equal(groupSeries([{ user_id: 'a', create_at: 0 }, { user_id: 'a', create_at: 120_001 }]).length, 2);
});

test('импорт JSONL из каталога индекса', (t) => {
  const ctx = testDb();
  const indexDir = tmpDataDir('mm-index-');
  t.after(() => { ctx.close(); cleanup(indexDir); });
  writeFileSync(path.join(indexDir, 'users.jsonl'), '{"id":"u1","username":"neo"}\n\nбитая строка\n');
  writeFileSync(path.join(indexDir, 'channels.jsonl'), '{"id":"c1","type":"O","name":"general"}\n');
  writeFileSync(path.join(indexDir, 'posts.jsonl'), '{"id":"x1","channel_id":"c1","user_id":"u1","create_at":10,"message":"первое сообщение"}\n');
  writeFileSync(path.join(indexDir, 'me.json'), '{"id":"u_me"}');
  const stats = ingestFromIndex(ctx.db, { dir: indexDir });
  assert.equal(stats.users, 1);
  assert.equal(stats.posts_inserted, 1);
  assert.equal(ctx.db.prepare('SELECT message_lower FROM posts WHERE id=?').get('x1').message_lower, 'первое сообщение');
});

test('импорт SQLite-снапшота строго read-only', (t) => {
  const ctx = testDb();
  const snapDir = tmpDataDir('mm-snap-');
  const snapFile = path.join(snapDir, 'snapshot.sqlite');
  t.after(() => { ctx.close(); cleanup(snapDir); });
  const snap = new DatabaseSync(snapFile);
  snap.exec('CREATE TABLE users(id TEXT, username TEXT); CREATE TABLE channels(id TEXT, type TEXT, name TEXT); CREATE TABLE posts(id TEXT, channel_id TEXT, user_id TEXT, create_at INTEGER, message TEXT, root_id TEXT);');
  snap.prepare('INSERT INTO users VALUES(?,?)').run('u9', 'trinity');
  snap.prepare('INSERT INTO channels VALUES(?,?,?)').run('c9', 'O', 'ops');
  snap.prepare('INSERT INTO posts VALUES(?,?,?,?,?,?)').run('s1', 'c9', 'u9', 5, 'снапшот пост', '');
  snap.close();
  const stats = ingestFromSnapshot(ctx.db, snapFile);
  assert.equal(stats.posts_inserted, 1);
  assert.equal(stats.users, 1);
  assert.equal(ctx.db.prepare('SELECT username FROM users WHERE id=?').get('u9').username, 'trinity');
  const ro = openReadOnlySnapshot(snapFile);
  assert.throws(() => ro.exec('CREATE TABLE hacked(a)'));
  ro.close();
});
