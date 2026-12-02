import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openMemoryDatabase,
  setMeta,
  ingestBundle,
  emitNotification,
  actOnNotification,
  listNotifications,
} from '../src/index.js';

function makeBundle(suffix, mentionedUser = 'alice') {
  const now = Date.now();
  const rootId = `post-root-${suffix}`;
  return {
    users: [
      { id: 'u-me', username: mentionedUser },
      { id: 'u-other', username: 'bob' },
    ],
    channels: [
      { id: 'ch-1', type: 'O', name: 'eng' },
    ],
    threads: [
      {
        id: rootId,
        channel_id: 'ch-1',
        root_id: rootId,
        is_following: 1,
      },
    ],
    posts: [
      {
        id: rootId,
        channel_id: 'ch-1',
        user_id: 'u-me',
        username: mentionedUser,
        message: 'Initial question',
        create_at: now - 1000,
      },
      {
        id: `post-reply-${suffix}`,
        channel_id: 'ch-1',
        root_id: rootId,
        user_id: 'u-other',
        username: 'bob',
        message: `Ping @${mentionedUser} please review`,
        create_at: now,
      },
    ],
  };
}

test('listNotifications preserves acted rows by default and hides them with includeActed: false', () => {
  const db = openMemoryDatabase();
  try {
    emitNotification(db, {
      threadId: 'thr-act-1',
      thread_id: 'thr-act-1',
      kind: 'mention',
      title: 'Mention',
      body: 'Hello @alice',
    });

    const activeBefore = listNotifications(db, { includeActed: false });
    assert.equal(activeBefore.length, 1);
    const id = activeBefore[0].id;

    actOnNotification(db, id, 'dismiss');

    assert.equal(listNotifications(db, { includeActed: false }).length, 0);
    const all = listNotifications(db);
    assert.equal(all.length, 1);
    assert.equal(all[0].id, id);
    assert.equal(all[0].action, 'dismiss');
  } finally {
    db.close?.();
  }
});

test('ingestBundle invokes onNotify once per created unsuppressed notification and skips when notify is false', () => {
  const dbSilent = openMemoryDatabase();
  const db = openMemoryDatabase();
  try {
    setMeta(dbSilent, 'me_username', 'alice');
    setMeta(dbSilent, 'me_user_id', 'u-me');
    setMeta(dbSilent, 'current_user_id', 'u-me');

    const suppressedCalls = [];
    ingestBundle(dbSilent, makeBundle('silent'), {
      notify: false,
      onNotify: (item) => suppressedCalls.push(item),
    });
    assert.equal(listNotifications(dbSilent).length, 0);
    assert.equal(suppressedCalls.length, 0);

    setMeta(db, 'me_username', 'alice');
    setMeta(db, 'me_user_id', 'u-me');
    setMeta(db, 'current_user_id', 'u-me');

    const notified = [];
    ingestBundle(db, makeBundle('loud'), {
      notify: true,
      onNotify: (item) => notified.push(item),
    });
    const stored = listNotifications(db).filter((n) => n.thread_id === 'post-root-loud');
    assert.equal(stored.length, 1);
    assert.equal(notified.length, 1);
    assert.equal(notified[0].event.id, stored[0].id);
  } finally {
    dbSilent.close?.();
    db.close?.();
  }
});
