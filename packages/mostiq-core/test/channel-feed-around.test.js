import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { listChannelPosts } from '../src/channel-feed.js';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value_json TEXT);
    CREATE TABLE channels (
      id TEXT PRIMARY KEY, type TEXT, name TEXT, display_name TEXT, resolved_display_name TEXT
    );
    CREATE TABLE threads (id TEXT PRIMARY KEY, reply_count INTEGER);
    CREATE TABLE posts (
      id TEXT PRIMARY KEY, channel_id TEXT, thread_id TEXT, root_id TEXT,
      user_id TEXT, create_at INTEGER, seq INTEGER, message TEXT,
      props_json TEXT, author_name TEXT
    );
    INSERT INTO channels VALUES ('c1', 'O', 'general', 'General', 'General');
  `);
  const insert = db.prepare('INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  for (let i = 0; i < 90; i += 1) {
    const id = `p${String(i).padStart(3, '0')}`;
    insert.run(id, 'c1', id, '', 'u1', 1000 + i, i + 1, `message ${i}`, '{}', 'User');
  }
  return db;
}

test('around_post_id returns 40 before, anchor, 20 after and accurate boundaries', () => {
  const db = fixture();
  const result = listChannelPosts(db, 'c1', { aroundPostId: 'p050', limit: 5 });
  assert.equal(result.posts.length, 61);
  assert.equal(result.posts[0].id, 'p010');
  assert.equal(result.posts[40].id, 'p050');
  assert.equal(result.posts[60].id, 'p070');
  assert.equal(result.focus_post_id, 'p050');
  assert.equal(result.has_more_before, true);
  assert.equal(result.has_more_after, true);
  assert.deepEqual(result.posts.map((post) => post.id), Array.from({ length: 61 }, (_, i) => `p${String(i + 10).padStart(3, '0')}`));
  db.close();
});

test('around_post_id falls back to the regular window when anchor is absent', () => {
  const db = fixture();
  const result = listChannelPosts(db, 'c1', { aroundPostId: 'missing', limit: 3 });
  assert.deepEqual(result.posts.map((post) => post.id), ['p087', 'p088', 'p089']);
  assert.equal(result.focus_post_id, undefined);
  db.close();
});
