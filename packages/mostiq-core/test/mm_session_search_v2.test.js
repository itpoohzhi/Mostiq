import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  openDatabase,
  saveMmSession,
  getMmSession,
  restoreMmSession,
  clearMmSession,
  syncMmReadOnly,
  mmFetchGet,
  assistSearchWithExpansion,
  search,
} from '../src/index.js';

test('mm-session stores token 0600, blocks write methods, restores and syncs read-only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-mm-'));
  const { db } = openDatabase({ dataDir: dir });

  await assert.rejects(
    () => mmFetchGet('https://mm.sberdevices.ru', '/api/v4/posts', 'tok', { method: 'POST' }),
    /MM_READONLY_VIOLATION/,
  );

  const mockFetch = async (url, init) => {
    assert.equal(init.method, 'GET');
    if (url.endsWith('/api/v4/users/me')) {
      return new Response(JSON.stringify({ id: 'u1', username: 'alice', first_name: 'Alice', last_name: 'S' }), { status: 200 });
    }
    if (url.endsWith('/api/v4/users/me/teams')) {
      return new Response(JSON.stringify([{ id: 'team1', name: 'sberdevices' }]), { status: 200 });
    }
    if (url.endsWith('/api/v4/users/me/teams/team1/channels')) {
      return new Response(JSON.stringify([{ id: 'ch1', type: 'O', name: 'devops', display_name: 'DevOps' }]), { status: 200 });
    }
    if (url.includes('/api/v4/channels/ch1/posts')) {
      return new Response(JSON.stringify({
        posts: { p1: { id: 'p1', root_id: '', channel_id: 'ch1', user_id: 'u1', create_at: 1000, update_at: 1000, message: 'ClickHouse deploy ok' } },
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  const saved = await saveMmSession(db, dir, { mm_url: 'https://mm.sberdevices.ru', token: 'mm-secret-otp-tok' }, { fetchImpl: mockFetch });
  assert.equal(saved.has_session, true);
  assert.equal(saved.user.username, 'alice');
  assert.equal(JSON.stringify(saved).includes('mm-secret-otp-tok'), false);
  assert.equal(fs.statSync(path.join(dir, 'mm-session-token')).mode & 0o777, 0o600);

  const restored = await restoreMmSession(db, dir, { fetchImpl: mockFetch });
  assert.equal(restored.has_session, true);
  assert.equal(restored.user.username, 'alice');

  const synced = await syncMmReadOnly(db, dir, { fetchImpl: mockFetch });
  assert.equal(synced.ok, true);
  assert.equal(synced.channels_synced, 1);
  assert.equal(synced.posts_synced, 1);

  const cleared = clearMmSession(db, dir);
  assert.equal(cleared.has_session, false);
  assert.equal(getMmSession(db, dir).has_session, false);
  db.close();
});

test('assistSearchWithExpansion expands query, ranks results and falls back cleanly', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-srch-'));
  const { db } = openDatabase({ dataDir: dir });
  db.prepare("INSERT INTO channels(id,type,name,resolved_display_name) VALUES('c1','O','eng','Eng')").run();
  db.prepare("INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following) VALUES('t1','c1','p1','u1','База данных',1,'[]',1,1,0,0,1)").run();
  db.prepare("INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id) VALUES(1,'p1','t1','c1','u1',1,1,'clickhouse доступ','clickhouse доступ','','{}','[]',0,NULL)").run();
  db.prepare("INSERT INTO posts_fts(post_id,thread_id,message_lower) VALUES('p1','t1','clickhouse доступ')").run();

  const localRes = search(db, 'кликхаус', { limit: 10 });
  assert.equal(localRes.groups.length, 0);

  const client = {
    async chat({ messages }) {
      if (messages[1].content.includes('кликхаус')) {
        return { content: '{"expanded_query":"clickhouse","ranked_ids":["t1"],"explanation":"Найдена тема про доступ к ClickHouse"}' };
      }
      return { content: '{"ranked_ids":["t1"],"explanation":"Найдена тема про доступ к ClickHouse"}' };
    },
  };
  const assisted = await assistSearchWithExpansion({ db, query: 'кликхаус', searchResult: localRes, client, searchFn: search });
  assert.equal(assisted.llm_status, 'ok');
  assert.equal(assisted.groups.length, 1);
  assert.equal(assisted.groups[0].thread_id, 't1');
  assert.match(assisted.llm_answer, /ClickHouse/);

  const fallback = await assistSearchWithExpansion({
    db, query: 'clickhouse', searchResult: search(db, 'clickhouse'),
    client: { chat: async () => { throw new Error('offline'); } }, searchFn: search,
  });
  assert.equal(fallback.llm_status, 'fallback');
  assert.equal(fallback.groups.length, 1);
  db.close();
});

test('mm-session rejects 401 without persisting token, blocks origin switch without token, keeps seq order', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-mm-sec-'));
  const { db } = openDatabase({ dataDir: dir });
  db.prepare("INSERT INTO meta(key,value) VALUES('me_user_id','local-me') ON CONFLICT(key) DO UPDATE SET value='local-me'").run();

  const fail401 = async () => new Response('Unauthorized', { status: 401 });
  await assert.rejects(
    () => saveMmSession(db, dir, { mm_url: 'https://mm.sberdevices.ru', token: 'bad-tok' }, { fetchImpl: fail401 }),
    /MM_API_ERROR/,
  );
  assert.equal(getMmSession(db, dir).has_session, false);

  const okFetch = async (url) => {
    if (url.endsWith('/api/v4/users/me')) return new Response(JSON.stringify({ id: 'u2', username: 'bob' }), { status: 200 });
    if (url.endsWith('/api/v4/users/me/teams')) return new Response(JSON.stringify([{ id: 't1' }]), { status: 200 });
    if (url.endsWith('/api/v4/users/me/teams/t1/channels')) return new Response(JSON.stringify([{ id: 'c1', name: 'ch', display_name: 'Ch' }]), { status: 200 });
    if (url.includes('/api/v4/channels/c1/posts')) {
      return new Response(JSON.stringify({
        order: ['p2', 'p1'],
        posts: {
          p2: { id: 'p2', root_id: '', channel_id: 'c1', user_id: 'u2', create_at: 2000, update_at: 2000, message: 'second' },
          p1: { id: 'p1', root_id: '', channel_id: 'c1', user_id: 'u2', create_at: 1000, update_at: 1000, message: 'first' },
        },
      }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  await saveMmSession(db, dir, { mm_url: 'https://mm.sberdevices.ru', token: 'good-tok' }, { fetchImpl: okFetch });
  await syncMmReadOnly(db, dir, { fetchImpl: okFetch });
  const rows = db.prepare('SELECT id, seq FROM posts ORDER BY seq ASC').all();
  assert.deepEqual(rows.map((r) => r.id), ['p1', 'p2']);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key='me_user_id'").get().value, 'local-me');

  await assert.rejects(
    () => saveMmSession(db, dir, { mm_url: 'https://evil.example', token: 'bad-new' }, { fetchImpl: fail401 }),
    /MM_API_ERROR/,
  );
  assert.equal(getMmSession(db, dir).mm_url, 'https://mm.sberdevices.ru');

  await assert.rejects(
    () => saveMmSession(db, dir, { mm_url: 'https://evil.example' }, { fetchImpl: okFetch }),
    /MM_ORIGIN_CHANGED/,
  );
  assert.equal(getMmSession(db, dir).has_session, false);
  db.close();
});
