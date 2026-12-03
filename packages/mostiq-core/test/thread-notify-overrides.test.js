import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openMemoryDatabase } from '../src/db.js';
import { mergeThreadEffectiveNotify, updateThreadNotifications } from '../src/thread-notify-overrides.js';

test('REQ-01: thread_notification_overrides persist, fallback to channel when NULL, and reject stale revision', () => {
  const db = openMemoryDatabase();
  try {
    db.prepare('INSERT INTO channels(id, name, notify_enabled, sound_enabled) VALUES(?, ?, ?, ?)').run('c1', 'dev', 1, 1);
    db.prepare('INSERT INTO threads(id, channel_id, root_post_id, reply_count) VALUES(?, ?, ?, ?)').run('th-1', 'c1', 'th-1', 2);

    const base = { notify_enabled: 1, sound_enabled: 1 };
    assert.deepEqual(mergeThreadEffectiveNotify(db, 'th-1', base), base);

    const res1 = updateThreadNotifications(db, 'th-1', { sound_enabled: 0 });
    assert.equal(res1.notify_enabled, 1);
    assert.equal(res1.sound_enabled, 0);
    assert.equal(res1.revision, 1);

    const eff1 = mergeThreadEffectiveNotify(db, 'th-1', base);
    assert.equal(eff1.notify_enabled, 1);
    assert.equal(eff1.sound_enabled, 0);

    assert.throws(() => updateThreadNotifications(db, 'th-1', { notify_enabled: 0, expected_revision: 0 }), /REVISION_CONFLICT/);

    const res2 = updateThreadNotifications(db, 'th-1', { sound_enabled: null, expected_revision: 1 });
    assert.equal(res2.sound_enabled, 1);
  } finally {
    db.close();
  }
});
