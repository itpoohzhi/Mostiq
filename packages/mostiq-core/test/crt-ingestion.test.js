import test from 'node:test';
import assert from 'node:assert/strict';
import { upsertMmPost, upsertMmPostsBatch } from '../src/mm-post-upsert.js';
import { testDb, T0 } from './helpers.js';

function setup(t, populated = false) {
  const ctx = testDb();
  t.after(ctx.close);
  ctx.db.prepare('INSERT INTO users(id, username) VALUES(?, ?)').run('u_me', 'me');
  ctx.db.prepare('INSERT INTO channels(id, name, type) VALUES(?, ?, ?)')
    .run('c_dm', 'u_me__ocserv_bot', 'D');
  if (populated) {
    ctx.db.prepare(`INSERT INTO mm_crt_threads
      (thread_id, channel_id, root_post_id, reply_count, is_following)
      VALUES(?, ?, ?, 1, 1)`).run('unrelated', 'c_dm', 'unrelated');
  }
  return ctx.db;
}

function root(overrides = {}) {
  return {
    id: 'root', channel_id: 'c_dm', user_id: 'ocserv_bot',
    create_at: T0, update_at: T0, reply_count: 0, message: 'Статус VPN',
    ...overrides,
  };
}

function reply(overrides = {}) {
  return {
    id: 'reply', root_id: 'root', channel_id: 'c_dm', user_id: 'u_other',
    create_at: T0 + 1, update_at: T0 + 1, reply_count: 1, message: 'Ответ',
    ...overrides,
  };
}

function assertExcluded(db) {
  const row = db.prepare('SELECT * FROM mm_crt_threads WHERE thread_id = ?').get('root');
  assert.ok(!row || row.is_following === 0, 'Нет подписанной CRT-строки');
  assert.equal(db.prepare('SELECT is_following FROM threads WHERE id = ?').get('root').is_following, 0);
}

for (const populated of [false, true]) {
  test(`CRT ingestion: одиночный DM исключён, заполненная проекция=${populated}`, (t) => {
    const db = setup(t, populated);
    upsertMmPost(db, root(), { meId: 'u_me', now: T0 });
    assertExcluded(db);
  });
}

for (const role of ['author', 'participant', 'mentioned']) {
  test(`CRT ingestion: ответ включает тред для ${role} и обновляет активность`, (t) => {
    const db = setup(t);
    upsertMmPost(db, root({ user_id: role === 'author' ? 'u_me' : 'u_other' }),
      { meId: 'u_me', now: T0 });
    assertExcluded(db);
    const first = reply({
      user_id: role === 'participant' ? 'u_me' : 'u_other',
      message: role === 'mentioned' ? 'Ответ @me' : 'Ответ',
    });
    upsertMmPost(db, first, { meId: 'u_me', now: first.create_at });
    const row = db.prepare('SELECT * FROM mm_crt_threads WHERE thread_id = ?').get('root');
    assert.ok(row, 'Настоящий тред появляется даже в пустой CRT-проекции');
    assert.equal(row.is_following, 1);
    assert.ok(row.reply_count >= 1);
    assert.equal(row.last_reply_at, first.create_at);
    assert.equal(row.activity_at, first.create_at);

    const next = reply({ id: 'reply-next', create_at: T0 + 2, update_at: T0 + 2 });
    upsertMmPost(db, next, { meId: 'u_me', now: next.create_at });
    const updated = db.prepare('SELECT * FROM mm_crt_threads WHERE thread_id = ?').get('root');
    assert.equal(updated.is_following, 1, 'Подписка сохраняется при чужом ответе');
    assert.equal(updated.last_reply_at, next.create_at);
    assert.equal(updated.activity_at, next.create_at);
  });
}

test('CRT ingestion: явная отписка переживает новые ответы и повторный sync', (t) => {
  const db = setup(t, true);
  upsertMmPost(db, root({ user_id: 'u_me' }), { meId: 'u_me', now: T0 });
  // Поля намерения пользователя добавляются миграцией Wave 1, а не тестом.
  db.prepare('UPDATE threads SET explicit_unfollow = 1, explicit_follow = 0, is_following = 0 WHERE id = ?')
    .run('root');
  db.prepare('UPDATE mm_crt_threads SET is_following = 0 WHERE thread_id = ?').run('root');
  const incoming = reply({ message: 'Новый ответ @me' });
  upsertMmPost(db, incoming, { meId: 'u_me', now: incoming.create_at });
  assertExcluded(db);
  upsertMmPostsBatch(db, [root({ user_id: 'u_me', reply_count: 1 }), incoming],
    { meId: 'u_me', now: T0 + 2 });
  assertExcluded(db);
  assert.equal(db.prepare('SELECT explicit_unfollow FROM threads WHERE id = ?').get('root').explicit_unfollow, 1);
});
