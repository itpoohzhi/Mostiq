import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL, migrate } from '../src/schema.js';
import { loadThreadWindow, resolveInboxFocusPostId } from '../src/thread-window.js';

function seedThread(db, count, { lastByMe = false, replyCount = count - 1 } = {}) {
  db.prepare('INSERT OR IGNORE INTO channels(id, type, name, display_name) VALUES(?,?,?,?)').run('c1', 'O', 'ch', 'Channel');
  db.prepare('INSERT OR IGNORE INTO threads(id, channel_id, root_post_id, author_id, title, reply_count, first_post_at, last_post_at) VALUES(?,?,?,?,?,?,?,?)')
    .run('t1', 'c1', 'p-1', 'u1', 'Thread', replyCount, 1000, 1000 + count * 10);
  const ins = db.prepare('INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, message, message_lower) VALUES(?,?,?,?,?,?,?)');
  for (let i = 1; i <= count; i++) {
    const isLast = i === count;
    const uid = (isLast && lastByMe) ? 'me' : (i % 4 === 0 ? 'me' : 'u1');
    const msg = i === 18 ? 'Привет @alice посмотри это' : `Сообщение #${i}`;
    ins.run(`p-${i}`, 't1', 'c1', uid, 1000 + i * 10, msg, msg.toLowerCase());
  }
}

test('loadThreadWindow: N=1, 5, 200, 201, 260, 1445 + focus #50 и лимит строго <=200', () => {
  for (const n of [1, 5, 200, 201, 260]) {
    const db = new DatabaseSync(':memory:');
    migrate(db);
    seedThread(db, n);
    const w = loadThreadWindow(db, 't1', { limit: 999 });
    assert.equal(w.posts.length, Math.min(n, 200));
    assert.equal(w.hasMoreAfter, false);
    assert.equal(w.hasMoreBefore, n > 200);
    db.close();
  }

  const db = new DatabaseSync(':memory:');
  migrate(db);
  seedThread(db, 1445, { lastByMe: true });
  const win = loadThreadWindow(db, 't1', { focusPostId: 'p-50', limit: 200 });
  assert.equal(win.posts.length, 200);
  assert.equal(win.focusFound, true);
  assert.equal(win.posts[0].id, 'p-1');
  assert.equal(win.posts[199].id, 'p-200');
  assert.equal(win.hasMoreBefore, false);
  assert.equal(win.hasMoreAfter, true);
  // Истинный хвост от ме (lastByMe=true), несмотря на то что в окне #200 user_id=me случайно или нет.
  assert.equal(win.tailPost.id, 'p-1445');
  assert.equal(win.tailPost.user_id, 'me');

  // Догрузка вперёд через after_seq и назад через before_seq.
  const next = loadThreadWindow(db, 't1', { afterSeq: win.newestWindowSeq, limit: 50 });
  assert.equal(next.posts[0].id, 'p-201');
  assert.equal(next.posts.length, 50);
  assert.equal(next.hasMoreBefore, true);
  assert.equal(next.hasMoreAfter, true);
  db.close();
});

test('loadThreadWindow: 404 для чужого треда и 400 при конфликте курсоров + syncIncomplete', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  seedThread(db, 20, { replyCount: 50 });
  db.prepare('INSERT INTO threads(id, channel_id, root_post_id) VALUES(?,?,?)').run('t2', 'c1', 'p2-1');
  db.prepare('INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, message) VALUES(?,?,?,?,?,?)')
    .run('p2-1', 't2', 'c1', 'u1', 5000, 'foreign');

  assert.throws(() => loadThreadWindow(db, 't1', { focusPostId: 'p2-1' }), (e) => e.status === 404 && e.code === 'FOCUS_POST_NOT_FOUND');
  assert.throws(() => loadThreadWindow(db, 't1', { beforeSeq: 5, afterSeq: 10 }), (e) => e.status === 400);
  const w = loadThreadWindow(db, 't1', { limit: 200 });
  assert.equal(w.syncIncomplete, true);
  db.close();
});

test('resolveInboxFocusPostId выбирает чужой/упоминание детерминированно', () => {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  seedThread(db, 20, { lastByMe: true });
  const t = db.prepare('SELECT * FROM threads WHERE id = ?').get('t1');
  assert.equal(resolveInboxFocusPostId(db, t, { mode: 'mentions', meId: 'me', meUsername: 'alice' }), 'p-18');
  assert.equal(resolveInboxFocusPostId(db, t, { mode: 'needs_reply', meId: 'me', meUsername: 'alice' }), 'p-19');
  assert.equal(resolveInboxFocusPostId(db, t, { mode: 'active', meId: 'me', meUsername: 'alice' }), 'p-20');
  assert.equal(resolveInboxFocusPostId(db, t, { mode: 'pinned', meId: 'me', meUsername: 'alice' }), 'p-1');
  db.close();
});
