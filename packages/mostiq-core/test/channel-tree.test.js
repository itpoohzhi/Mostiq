import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { listChannelsWithTree } from '../src/channel-tree.js';

function createDb(withCategories = false) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE channels(
    id TEXT PRIMARY KEY,
    team_id TEXT,
    type TEXT,
    name TEXT,
    display_name TEXT,
    resolved_display_name TEXT,
    is_muted INTEGER DEFAULT 0,
    notify_enabled INTEGER DEFAULT 1,
    sound_enabled INTEGER DEFAULT 0,
    is_alert INTEGER DEFAULT 0
  );
  CREATE TABLE channel_stats(
    channel_id TEXT PRIMARY KEY,
    threads_count INTEGER DEFAULT 0,
    unread_threads INTEGER DEFAULT 0,
    unread_count INTEGER DEFAULT 0,
    last_post_at INTEGER DEFAULT 0
  )`);
  if (withCategories) {
    db.exec(`CREATE TABLE channel_categories(
      id TEXT PRIMARY KEY,
      team_id TEXT,
      display_name TEXT,
      type TEXT,
      sort_order INTEGER,
      collapsed INTEGER,
      channel_ids_json TEXT
    )`);
  }
  return db;
}

function addChannel(db, id, displayName, lastPostAt = 0) {
  db.prepare(`INSERT INTO channels(id,team_id,type,name,display_name,resolved_display_name)
    VALUES(?,?,?,?,?,?)`).run(id, 'team-1', 'O', id, displayName, displayName);
  db.prepare('INSERT INTO channel_stats(channel_id,last_post_at) VALUES(?,?)').run(id, lastPostAt);
}

test('sorts before applying the limit and reports truncation', () => {
  const db = createDb();
  addChannel(db, 'c-ya', 'Яблоко', 300);
  addChannel(db, 'c-a', 'Арбуз', 100);
  addChannel(db, 'c-b', 'Банан', 200);

  const result = listChannelsWithTree(db, { limit: 2 });
  assert.deepEqual(result.channels.map((channel) => channel.id), ['c-a', 'c-b']);
  assert.equal(result.total, 3);
  assert.deepEqual(result.meta, { truncated: true, total: 3 });
  assert.deepEqual(result.categories[0].channel_ids, ['c-a', 'c-b']);
  db.close();
});

test('sorts IDs inside stored categories without changing category sort_order', () => {
  const db = createDb(true);
  addChannel(db, 'c1', 'Яблоко');
  addChannel(db, 'c2', 'Арбуз');
  addChannel(db, 'c3', 'Банан');
  const insert = db.prepare(`INSERT INTO channel_categories(
    id,team_id,display_name,type,sort_order,collapsed,channel_ids_json
  ) VALUES(?,?,?,?,?,?,?)`);
  insert.run('cat-b', 'team-1', 'Вторая', 'custom', 20, 0, JSON.stringify(['c1', 'c3']));
  insert.run('cat-a', 'team-1', 'Первая', 'custom', 10, 0, JSON.stringify(['c2']));

  const result = listChannelsWithTree(db, { limit: 10 });
  assert.deepEqual(result.categories.map((category) => category.id), ['cat-a', 'cat-b']);
  assert.deepEqual(result.categories[1].channel_ids, ['c3', 'c1']);
  assert.equal(result.meta.truncated, false);
  db.close();
});
