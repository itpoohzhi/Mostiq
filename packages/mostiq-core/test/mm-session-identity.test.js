import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openDatabase,
  getMeta,
  saveMmSession,
  clearMmSession,
  syncMmReadOnly,
  getMmSession,
} from '../src/index.js';
import { readMeUserId, readSessionEpoch, resolveSelf } from '../src/identity.js';

function makeDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-mm-id-'));
}

function usersMe(id, username) {
  return new Response(JSON.stringify({ id, username, first_name: '', last_name: '', nickname: '', email: '' }), { status: 200 });
}

function teamsList() {
  return new Response(JSON.stringify([{ id: 'team1', name: 'sberdevices' }]), { status: 200 });
}

function channelsList() {
  return new Response(JSON.stringify([{ id: 'ch1', type: 'O', name: 'devops', display_name: 'DevOps' }]), { status: 200 });
}

function postsPage(posts, order) {
  return new Response(JSON.stringify({ posts, order }), { status: 200 });
}

function baseFetch(scenarios) {
  return async (url, init) => {
    assert.equal(init.method, 'GET');
    if (url.endsWith('/api/v4/users/me')) return scenarios.me();
    if (url.endsWith('/api/v4/users/me/teams')) return scenarios.teams();
    if (url.includes('/api/v4/users/me/teams/team1/channels')) return scenarios.channels();
    if (url.includes('/api/v4/channels/ch1/posts')) return scenarios.posts();
    return new Response('{}', { status: 404 });
  };
}

test('clearMmSession resets identity: readMeUserId null and meta.me_user_id empty', async () => {
  const dir = makeDir();
  const { db } = openDatabase({ dataDir: dir });

  const fetchA = baseFetch({
    me: () => usersMe('uA', 'alice'),
    teams: teamsList,
    channels: channelsList,
    posts: () => postsPage({}, []),
  });
  await saveMmSession(db, dir, { mm_url: 'https://mm.sberdevices.ru', token: 'tok-a' }, { fetchImpl: fetchA });
  assert.equal(readMeUserId(db), 'uA');

  const cleared = clearMmSession(db, dir);
  assert.equal(cleared.has_session, false);
  assert.equal(readMeUserId(db), null);
  assert.equal(getMeta(db, 'me_user_id'), '');
  assert.equal(readSessionEpoch(db) >= 1, true);
  db.close();
});

test('login B after A: B posts is_me true, A posts false after clear', async () => {
  const dir = makeDir();
  const { db } = openDatabase({ dataDir: dir });

  const fetchA = baseFetch({
    me: () => usersMe('uA', 'alice'),
    teams: teamsList,
    channels: channelsList,
    posts: () => postsPage({}, []),
  });
  await saveMmSession(db, dir, { mm_url: 'https://mm.sberdevices.ru', token: 'tok-a' }, { fetchImpl: fetchA });
  assert.equal(readMeUserId(db), 'uA');

  clearMmSession(db, dir);
  assert.equal(readMeUserId(db), null);

  const fetchB = baseFetch({
    me: () => usersMe('uB', 'bob'),
    teams: teamsList,
    channels: channelsList,
    posts: () => postsPage({
      pB: { id: 'pB', root_id: '', channel_id: 'ch1', user_id: 'uB', create_at: 10, update_at: 10, message: 'bob post', props: { reply_to_post_id: 'rB' }, file_ids: ['fB'] },
      pA: { id: 'pA', root_id: '', channel_id: 'ch1', user_id: 'uA', create_at: 5, update_at: 5, message: 'alice post', props: {}, file_ids: [] },
    }, ['pB', 'pA']),
  });
  await saveMmSession(db, dir, { mm_url: 'https://mm.sberdevices.ru', token: 'tok-b' }, { fetchImpl: fetchB });
  const synced = await syncMmReadOnly(db, dir, { fetchImpl: fetchB });
  assert.equal(synced.ok, true);
  assert.equal(readMeUserId(db), 'uB');

  const postB = db.prepare('SELECT user_id, props_json, file_ids_json FROM posts WHERE id = ?').get('pB');
  const postA = db.prepare('SELECT user_id FROM posts WHERE id = ?').get('pA');
  assert.equal(resolveSelf(postB, readMeUserId(db)), true);
  assert.equal(resolveSelf(postA, readMeUserId(db)), false);
  assert.equal(postB.user_id, 'uB');
  assert.equal(postA.user_id, 'uA');
  assert.equal(postB.props_json, JSON.stringify({ reply_to_post_id: 'rB' }));
  assert.equal(postB.file_ids_json, JSON.stringify(['fB']));
  db.close();
});

test('delayed A response after clearMmSession returns STALE_SESSION_EPOCH without identity write', async () => {
  const dir = makeDir();
  const { db } = openDatabase({ dataDir: dir });

  const fetchA = baseFetch({
    me: () => usersMe('uA', 'alice'),
    teams: teamsList,
    channels: channelsList,
    posts: () => postsPage({}, []),
  });
  await saveMmSession(db, dir, { mm_url: 'https://mm.sberdevices.ru', token: 'tok-a' }, { fetchImpl: fetchA });
  assert.equal(readMeUserId(db), 'uA');

  const delayedFetch = async (url) => {
    if (url.endsWith('/api/v4/users/me')) {
      await new Promise((r) => setTimeout(r, 40));
      return usersMe('uA', 'alice');
    }
    if (url.endsWith('/api/v4/users/me/teams')) return teamsList();
    if (url.includes('/api/v4/users/me/teams/team1/channels')) return channelsList();
    if (url.includes('/api/v4/channels/ch1/posts')) {
      await new Promise((r) => setTimeout(r, 40));
      return postsPage({
        pLate: { id: 'pLate', root_id: '', channel_id: 'ch1', user_id: 'uA', create_at: 1, update_at: 1, message: 'late A', props: { reply_to_post_id: 'rLate' }, file_ids: ['fLate'] },
      }, ['pLate']);
    }
    return new Response('{}', { status: 404 });
  };

  const syncPromise = syncMmReadOnly(db, dir, { fetchImpl: delayedFetch });
  await new Promise((r) => setTimeout(r, 15));
  clearMmSession(db, dir);
  const epochAfterClear = readSessionEpoch(db);

  const result = await syncPromise;
  assert.equal(result.ok, false);
  assert.equal(result.stale, true);
  assert.equal(result.reason, 'STALE_SESSION_EPOCH');
  assert.equal(readMeUserId(db), null);
  assert.equal(readSessionEpoch(db), epochAfterClear);
  const latePost = db.prepare('SELECT id FROM posts WHERE id = ?').get('pLate');
  assert.equal(latePost, undefined);
  db.close();
});

test('syncMmReadOnly preserves and updates props_json/file_ids_json on conflict', async () => {
  const dir = makeDir();
  const { db } = openDatabase({ dataDir: dir });

  const fetchB = baseFetch({
    me: () => usersMe('uB', 'bob'),
    teams: teamsList,
    channels: channelsList,
    posts: () => postsPage({
      pX: { id: 'pX', root_id: 'rootX', channel_id: 'ch1', user_id: 'uB', create_at: 1, update_at: 2, message: 'updated', props: { reply_to_post_id: 'r1' }, file_ids: ['f1', 'f2'] },
    }, ['pX']),
  });
  await saveMmSession(db, dir, { mm_url: 'https://mm.sberdevices.ru', token: 'tok-b' }, { fetchImpl: fetchB });
  db.prepare(`INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id)
    VALUES(1,'pX','rootX','ch1','uB',1,1,'old','old','','{}','[]',0,NULL)`).run();
  db.prepare(`INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following)
    VALUES('rootX','ch1','rootX','uB','Old',1,'[]',1,1,0,0,0)`).run();

  const synced = await syncMmReadOnly(db, dir, { fetchImpl: fetchB });
  assert.equal(synced.ok, true);

  const row = db.prepare('SELECT props_json, file_ids_json, message FROM posts WHERE id = ?').get('pX');
  assert.equal(row.message, 'updated');
  assert.deepEqual(JSON.parse(row.props_json), { reply_to_post_id: 'r1', root_id: 'rootX' });
  assert.equal(row.file_ids_json, JSON.stringify(['f1', 'f2']));
  db.close();
});
