import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { queryRepliedThreadRows } from '../src/channel-feed.js';
import { queryNeedsReplyRows } from '../src/inbox-query.js';

function createThreads(db) {
  db.exec(`CREATE TABLE threads (
    id TEXT PRIMARY KEY, channel_id TEXT, reply_count INTEGER,
    last_post_at INTEGER, last_reply_at INTEGER
  )`);
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?)');
  insert.run('old-reply', 'c1', 2, 100, 900);
  insert.run('new-post', 'c1', 2, 300, 10);
  insert.run('tie-a', 'c1', 2, 200, 800);
  insert.run('tie-b', 'c1', 2, 200, 20);
}

test('replied threads use last_post_at DESC, id DESC without last_reply_at promotion', () => {
  const db = new DatabaseSync(':memory:');
  createThreads(db);
  const rows = queryRepliedThreadRows(db, { channelId: 'c1' });
  assert.deepEqual(rows.map((row) => row.id), ['new-post', 'tie-b', 'tie-a', 'old-reply']);
  db.close();
});

test('needs_reply ordering and keyset cursor use threads.last_post_at', () => {
  const db = new DatabaseSync(':memory:');
  createThreads(db);
  db.exec(`CREATE TABLE thread_reply_state (
    thread_id TEXT PRIMARY KEY, needs_reply INTEGER,
    activity_at INTEGER, answered_at INTEGER, revision INTEGER
  )`);
  const insert = db.prepare('INSERT INTO thread_reply_state VALUES (?, 1, ?, 0, 1)');
  insert.run('old-reply', 1000);
  insert.run('new-post', 1);
  insert.run('tie-a', 900);
  insert.run('tie-b', 2);

  const rows = queryNeedsReplyRows(db, { meId: 'me' });
  assert.deepEqual(rows.map((row) => row.id), ['new-post', 'tie-b', 'tie-a', 'old-reply']);
  const tail = queryNeedsReplyRows(db, { meId: 'me', afterLastPostAt: 200, afterId: 'tie-a' });
  assert.deepEqual(tail.map((row) => row.id), ['old-reply']);
  db.close();
});
