import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { listTopReactions } from '../src/reactions-store.js';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE reactions (
    post_id TEXT, user_id TEXT, emoji_name TEXT, create_at INTEGER,
    PRIMARY KEY (post_id, user_id, emoji_name)
  )`);
  const insert = db.prepare('INSERT INTO reactions VALUES (?, ?, ?, ?)');
  insert.run('p1', 'me', 'fire', 10);
  insert.run('p2', 'me', 'fire', 30);
  insert.run('p3', 'me', 'heart', 100);
  insert.run('p4', 'other', 'heart', 200);
  insert.run('p5', 'other', 'heart', 300);
  insert.run('p6', 'other', 'eyes', 400);
  return db;
}

test('top reactions merge aliases and break ties by recency then name', (t) => {
  const db = fixture();
  t.after(() => db.close());
  db.exec('DELETE FROM reactions');
  const insert = db.prepare('INSERT INTO reactions VALUES (?, ?, ?, ?)');
  for (const [index, [name, at]] of [
    ['thumbsup', 10], ['+1', 20], ['fire', 30], ['fire', 40],
    ['heart', 40], ['heart', 40], ['eyes', 100],
  ].entries()) insert.run(`p${index}`, 'me', name, at);
  const expected = [
    { emoji_name: 'fire', count: 2, last_used_at: 40 },
    { emoji_name: 'heart', count: 2, last_used_at: 40 },
    { emoji_name: '+1', count: 2, last_used_at: 20 },
    { emoji_name: 'eyes', count: 1, last_used_at: 100 },
  ];
  assert.deepEqual(listTopReactions(db, { userId: 'me' }).items, expected);
  assert.deepEqual(listTopReactions(db, { userId: 'unknown' }).items, expected);
});

test('top reactions are aggregated for the current user', () => {
  const db = fixture();
  const result = listTopReactions(db, { userId: 'me' });
  assert.equal(result.source, 'user');
  assert.deepEqual(result.items, [
    { emoji_name: 'fire', count: 2, last_used_at: 30 },
    { emoji_name: 'heart', count: 1, last_used_at: 100 },
  ]);
  db.close();
});

test('top reactions fall back to global aggregation and apply the limit', () => {
  const db = fixture();
  const result = listTopReactions(db, { userId: 'nobody', limit: 2 });
  assert.equal(result.source, 'global');
  assert.deepEqual(result.items, [
    { emoji_name: 'heart', count: 3, last_used_at: 300 },
    { emoji_name: 'fire', count: 2, last_used_at: 30 },
  ]);
  db.close();
});
