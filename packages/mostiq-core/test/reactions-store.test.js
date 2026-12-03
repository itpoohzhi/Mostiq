import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openMemoryDatabase } from '../src/db.js';
import { applyReactionEvent, getPostReactions, syncPostReactionsSnapshot } from '../src/reactions-store.js';

test('REQ-07: reactions-store syncs snapshots, applies add/remove events, normalizes aliases, sorts mine-first', () => {
  const db = openMemoryDatabase();
  try {
    db.prepare('INSERT INTO users(id, username, display_name) VALUES(?, ?, ?)').run('u-me', 'me', 'Алексей');
    db.prepare('INSERT INTO users(id, username, display_name) VALUES(?, ?, ?)').run('u-2', 'bob', 'Борис');
    db.prepare('INSERT INTO users(id, username, display_name) VALUES(?, ?, ?)').run('u-3', 'claire', 'Клара');

    syncPostReactionsSnapshot(db, 'post-1', [
      { user_id: 'u-2', emoji_name: 'fire', create_at: 100 },
      { user_id: 'u-3', emoji_name: 'fire', create_at: 110 },
      { user_id: 'u-me', emoji_name: 'thumbsup', create_at: 200 },
    ]);

    const list1 = getPostReactions(db, 'post-1', 'u-me');
    assert.equal(list1.length, 2);
    assert.equal(list1[0].emoji_name, '+1');
    assert.equal(list1[0].me, true);
    assert.equal(list1[1].emoji_name, 'fire');
    assert.equal(list1[1].count, 2);
    assert.deepEqual(list1[1].users, ['Борис', 'Клара']);

    applyReactionEvent(db, { kind: 'add', post_id: 'post-1', user_id: 'u-2', emoji_name: 'like', create_at: 300, meUserId: 'u-me' });
    assert.equal(getPostReactions(db, 'post-1', 'u-me')[0].count, 2);

    applyReactionEvent(db, { kind: 'remove', post_id: 'post-1', user_id: 'u-me', emoji_name: '+1', meUserId: 'u-me' });
    const list3 = getPostReactions(db, 'post-1', 'u-me');
    assert.equal(list3[0].emoji_name, 'fire');
    assert.equal(list3[1].emoji_name, '+1');
    assert.equal(list3[1].me, false);
  } finally {
    db.close();
  }
});
