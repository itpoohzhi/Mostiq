import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../src/schema.js';
import { applySchemaV3 } from '../src/schema-v3.js';

test('REQ-07/REQ-11: applySchemaV3 creates tables, backfills last_reply_at and is idempotent', () => {
  const db = new DatabaseSync(':memory:');
  try {
    migrate(db);
    db.prepare('INSERT INTO channels(id, name) VALUES(?, ?)').run('c1', 'general');
    db.prepare('INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, message) VALUES(?, ?, ?, ?, ?, ?)')
      .run('p-root', 'p-root', 'c1', 'u1', 1000, 'root');
    db.prepare('INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, message) VALUES(?, ?, ?, ?, ?, ?)')
      .run('p-r1', 'p-root', 'c1', 'u2', 5500, 'reply 1');
    db.prepare('INSERT INTO threads(id, channel_id, root_post_id, reply_count, first_post_at, last_post_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run('p-root', 'c1', 'p-root', 1, 1000, 5500);
    db.prepare('INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, message) VALUES(?, ?, ?, ?, ?, ?)')
      .run('p-solo', 'p-solo', 'c1', 'u1', 9000, 'solo');
    db.prepare('INSERT INTO threads(id, channel_id, root_post_id, reply_count, first_post_at, last_post_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run('p-solo', 'c1', 'p-solo', 0, 9000, 9000);

    applySchemaV3(db);
    applySchemaV3(db);

    const rootRow = db.prepare('SELECT last_reply_at FROM threads WHERE id = ?').get('p-root');
    const soloRow = db.prepare('SELECT last_reply_at FROM threads WHERE id = ?').get('p-solo');
    assert.equal(rootRow.last_reply_at, 5500);
    assert.equal(soloRow.last_reply_at, 0);

    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name),
    );
    assert.ok(tables.has('reactions'));
    assert.ok(tables.has('thread_notification_overrides'));

    const cursorCols = new Set(db.prepare('PRAGMA table_info(index_channel_cursor)').all().map((c) => c.name));
    assert.ok(cursorCols.has('next_retry_at'));
    assert.ok(cursorCols.has('consecutive_failures'));
  } finally {
    db.close();
  }
});
