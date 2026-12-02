import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareMmSend, sendMmMessage } from '../src/mm-send.js';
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

test('inbox tabs filter needs_reply, mentions, pinned, active and triage actions pin/done/snooze', async () => {
  const { setTriage, buildInbox } = await import('../src/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-tabs-'));
  const { db } = openDatabase({ dataDir: dir });
  db.prepare("INSERT INTO meta(key,value) VALUES('me_user_id','me1') ON CONFLICT(key) DO UPDATE SET value='me1'").run();
  db.prepare("INSERT INTO users(id,username) VALUES('me1','alice'),('u2','bob')").run();
  db.prepare("INSERT INTO channels(id,type,name,resolved_display_name) VALUES('cdm','D','dm','DM'),('cpub','P','alert-ops','AlertOps')").run();
  db.prepare("INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following) VALUES('t_dm','cdm','p1','u2','DM от Боба',2,'[]',1,20,0,0,0),('t_ment','cpub','p3','u2','Вопрос @alice',1,'[]',1,15,0,0,0),('t_bot','cpub','p4','u2','Alert bot',1,'[]',1,30,0,0,0)").run();
  db.prepare("INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id) VALUES(1,'p1','t_dm','cdm','u2',1,1,'hi','hi','','{}','[]',0,NULL),(2,'p2','t_dm','cdm','u2',20,20,'ответь плиз','ответь плиз','','{}','[]',0,NULL),(3,'p3','cpub','cpub','u2',15,15,'@alice глянь','@alice глянь','','{}','[]',0,NULL),(4,'p4','cpub','cpub','u2',30,30,'Alert alarm','alert alarm','','{}','[]',0,NULL)").run();
  db.prepare("UPDATE posts SET thread_id='t_ment' WHERE id='p3'; UPDATE posts SET thread_id='t_bot' WHERE id='p4';").run();
  db.prepare("INSERT INTO posts_fts(post_id,thread_id,message_lower) VALUES('p3','t_ment','@alice глянь'),('p4','t_bot','alert alarm')").run();

  const nr = buildInbox(db, { tab: 'needs_reply' });
  assert.deepEqual(nr.items.map((i) => i.thread_id), ['t_dm', 't_ment']);
  assert.deepEqual(buildInbox(db, { tab: 'mentions' }).items.map((i) => i.thread_id), ['t_ment']);
  assert.deepEqual(buildInbox(db, { tab: 'pinned' }).items.map((i) => i.thread_id), []);
  assert.equal(buildInbox(db, { tab: 'active' }).items.length, 3);

  setTriage(db, 't_bot', { action: 'pin' });
  assert.deepEqual(buildInbox(db, { tab: 'pinned' }).items.map((i) => i.thread_id), ['t_bot']);

  setTriage(db, 't_ment', { action: 'done' });
  assert.deepEqual(buildInbox(db, { tab: 'needs_reply' }).items.map((i) => i.thread_id), ['t_dm']);
  db.close();
});

test('needs_reply: only DM, mention or reply to me (ignores channel is_following), supports answered & no_reply_needed', async () => {
  const { setTriage, buildInbox } = await import('../src/index.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-reply-policy-'));
  const { db } = openDatabase({ dataDir: dir });
  db.prepare("INSERT INTO meta(key,value) VALUES('me_user_id','me1') ON CONFLICT(key) DO UPDATE SET value='me1'").run();
  db.prepare("INSERT INTO users(id,username) VALUES('me1','alice'),('u2','bob'),('u3','carol')").run();
  db.prepare("INSERT INTO channels(id,type,name,resolved_display_name) VALUES('cdm','D','me1__u2','Bob'),('cpub','O','general','General')").run();
  db.prepare(`INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following)
    VALUES('t_dm','cdm','p1','u2','Личка',1,'[]',10,10,0,0,0),
          ('t_ping','cpub','p2','u2','Пинг',1,'[]',20,20,0,0,0),
          ('t_my','cpub','p3','me1','Мой вопрос',2,'[]',10,30,0,0,1),
          ('t_crowd','cpub','p4','u2','Чужой флуд в канале',2,'[]',10,40,0,0,1)`).run();
  db.prepare(`INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id)
    VALUES(1,'p1','t_dm','cdm','u2',10,10,'привет','привет','','{}','[]',0,NULL),
          (2,'p2','t_ping','cpub','u2',20,20,'@alice глянь','@alice глянь','','{}','[]',0,NULL),
          (3,'p3','t_my','cpub','me1',10,10,'подскажите','подскажите','','{}','[]',0,NULL),
          (4,'p3r','t_my','cpub','u3',30,30,'отвечаю тебе','отвечаю тебе','','{}','[]',0,NULL),
          (5,'p4','t_crowd','cpub','u2',10,10,'обсуждаем релиз','обсуждаем релиз','','{}','[]',0,NULL),
          (6,'p4r','t_crowd','cpub','u3',40,40,'согласен с бобом','согласен с бобом','','{}','[]',0,NULL)`).run();
  db.prepare("INSERT INTO posts_fts(post_id,thread_id,message_lower) VALUES('p2','t_ping','@alice глянь')").run();

  const nr = buildInbox(db, { tab: 'needs_reply', now: 100 });
  assert.deepEqual(nr.items.map((i) => i.thread_id), ['t_ping', 't_dm']);
  assert.equal(nr.items[0].needs_reply_code, 'mention');
  assert.equal(nr.items[1].needs_reply_code, 'direct');

  setTriage(db, 't_ping', { action: 'answered' }, { now: 50 });
  setTriage(db, 't_my', { action: 'no_reply_needed' }, { now: 50 });
  assert.deepEqual(buildInbox(db, { tab: 'needs_reply', now: 100 }).items.map((i) => i.thread_id), ['t_dm']);

  // Во вкладке Активные помеченные треды видны с понятным статусом, но без needs_reply
  const active = buildInbox(db, { tab: 'active', now: 100 }).items;
  const ap = active.find((i) => i.thread_id === 't_ping');
  assert.equal(ap?.triage_status, 'answered');
  assert.equal(active.find((i) => i.thread_id === 't_my')?.triage_status, 'no_reply_needed');
  assert.ok(ap?.needs_reply === false && ap?.status !== 'needs_reply' && typeof ap?.answered_at === 'number' && typeof ap?.reply_revision === 'number');
  // Новый пинг после answered снова поднимает тред и меняет auto-passport next_step; а no_reply_needed — нет
  const { recomputeThreadReplyState } = await import('../src/reply-state-projector.js');
  db.prepare("UPDATE threads SET last_post_at = 200 WHERE id IN ('t_ping','t_my')").run();
  db.prepare("INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id) VALUES(7,'p2b','t_ping','cpub','u2',200,200,'@alice ещё раз','@alice ещё раз','','{}','[]',0,NULL),(8,'p3b','t_my','cpub','u3',200,200,'ок','ок','','{}','[]',0,NULL)").run();
  for (const id of ['t_ping', 't_my']) recomputeThreadReplyState(db, id, { meId: 'me1', meUsername: 'alice', now: 210 });
  assert.deepEqual(buildInbox(db, { tab: 'needs_reply', now: 210 }).items.map((i) => i.thread_id), ['t_ping', 't_dm']);
  const { threadView } = await import('../src/index.js');
  const { resolveChannelDisplay } = await import('../src/passport-auto.js');
  const pingView = threadView(db, 't_ping');
  assert.equal(pingView.needs_reply.needsReply, true);
  assert.ok(pingView.passport.next_step.startsWith('Ответить '));

  // Ложное @alice_2 с mentions_count=1 не должно триггерить needs_reply для alice
  db.prepare("INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following) VALUES('t_other_ping','cpub','p10','u2','Чужой пинг',1,'[]',220,220,0,1,0)").run();
  db.prepare("INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id) VALUES(10,'p10','t_other_ping','cpub','u2',220,220,'@alice_2 глянь','@alice_2 глянь','','{}','[]',0,NULL)").run();
  assert.equal(threadView(db, 't_other_ping').needs_reply.needsReply, false);

  // Резолвинг DM на БД без таблицы users не должен падать
  const { DatabaseSync } = await import('node:sqlite');
  const noUsersDb = new DatabaseSync(':memory:');
  assert.equal(resolveChannelDisplay(noUsersDb, { type: 'D', name: 'u1__u2', display_name: '', resolved_display_name: '' }, 'u1', 'Иван'), 'Иван');
  noUsersDb.close();

  // Проверка авто-паспорта и разрешения DM-имени из id__id даже когда автор треда — я
  db.prepare("INSERT INTO channels(id,type,name,display_name,resolved_display_name) VALUES('cdm2','D','me1__u2','','me1__u2')").run();
  db.prepare("INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following) VALUES('t_dm_raw','cdm2','p9','me1','Мой вопрос Бобу',1,'[]',50,50,0,0,0)").run();
  db.prepare("INSERT INTO posts(seq,id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id) VALUES(9,'p9','t_dm_raw','cdm2','me1',50,50,'привет! глянь MR https://example.com/merge_requests/1','привет! глянь mr https://example.com/merge_requests/1','','{}','[]',0,NULL)").run();
  const tv = threadView(db, 't_dm_raw');
  assert.equal(tv.channel.resolved_display_name, 'bob');
  assert.equal(tv.channel.name, 'bob');
  assert.equal(tv.last_is_me, true);
  assert.equal(tv.passport.auto_generated, true);
  assert.ok(tv.passport.gist.includes('привет! глянь MR'));
  assert.ok(tv.passport.next_step.includes('Вы уже ответили'));
  assert.ok(tv.passport.tags.includes('MR'));
  db.close();
});

test('AD-001: prepareMmSend по SQLite и fail-closed sendMmMessage (без секрета -> 403 MM_SEND_IPC_REQUIRED)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-mm-send-'));
  const { db } = openDatabase({ dataDir: dir });
  db.prepare("INSERT INTO meta(key,value) VALUES('me_user_id','me1') ON CONFLICT(key) DO UPDATE SET value='me1'").run();
  db.prepare("INSERT INTO users(id,username,first_name,last_name) VALUES('me1','alice','Alice','A'),('u2','bob','Bob','B')").run();
  db.prepare("INSERT INTO channels(id,type,name,resolved_display_name) VALUES('cdm','D','me1__u2','Bob B')").run();
  db.prepare("INSERT INTO threads(id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following) VALUES('t1','cdm','p1','u2','DM',1,'[]',10,10,0,0,0)").run();
  const prep = prepareMmSend(db, { thread_id: 't1', text: 'Привет Бобу' });
  assert.equal(prep.channel_id, 'cdm');
  assert.equal(prep.root_id, 'p1');
  assert.equal(prep.recipient_label, 'Bob B');
  let networkCalls = 0;
  const countingFetch = async () => { networkCalls += 1; return new Response(JSON.stringify({ id: 'p_new', channel_id: 'cdm', root_id: 'p1', user_id: 'me1', create_at: 20, message: 'Привет Бобу' }), { status: 201 }); };
  await assert.rejects(
    () => sendMmMessage(db, dir, { confirm_token: prep.confirm_token, confirmed: true, text: 'Привет Бобу' }, { env: {}, fetchImpl: countingFetch }),
    (err) => err.status === 403 && err.code === 'MM_SEND_IPC_REQUIRED',
  );
  await assert.rejects(
    () => sendMmMessage(db, dir, { confirm_token: prep.confirm_token, confirmed: true, text: 'Привет Бобу' }, { env: { MM_SEND_IPC_SECRET: 'sec' }, consentHeader: 'bad', fetchImpl: countingFetch }),
    (err) => err.status === 403 && err.code === 'MM_SEND_CONSENT_REQUIRED',
  );
  assert.equal(networkCalls, 0);
  const prep2 = prepareMmSend(db, { thread_id: 't1', text: 'Привет Бобу' });
  const sig = createHmac('sha256', 'sec').update(`${prep2.confirm_token}:${prep2.channel_id}:${prep2.root_id}:${prep2.text_sha256}`).digest('hex');
  const sent = await sendMmMessage(db, dir, { confirm_token: prep2.confirm_token, confirmed: true, text: 'Привет Бобу' }, { env: { MM_SEND_IPC_SECRET: 'sec' }, consentHeader: sig, fetchImpl: countingFetch });
  assert.equal(sent.ok, true);
  assert.equal(networkCalls, 1);
  db.close();
});

test('W06: ingest materializes thread_reply_state with source=import and tab=threads/all_threads', async () => {
  const { buildInbox, ingestBundle } = await import('../src/index.js');
  const { db } = openDatabase({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'mostiq-w06-')) });
  ingestBundle(db, {
    meId: 'me1', users: [{ id: 'me1', username: 'alice' }, { id: 'u2', username: 'bob' }],
    channels: [{ id: 'c1', type: 'O', name: 'eng', display_name: 'Eng' }],
    posts: [{ id: 'p1', root_id: '', channel_id: 'c1', user_id: 'u2', create_at: 100, message: '@alice check this' }, { id: 'p2', root_id: '', channel_id: 'c1', user_id: 'u2', create_at: 200, message: 'plain' }, { id: 'p3', root_id: 'p2', channel_id: 'c1', user_id: 'me1', create_at: 300, message: 'done' }],
  }, { now: 500, notify: false });
  const trs1 = db.prepare('SELECT needs_reply, source FROM thread_reply_state WHERE thread_id = ?').get('p1');
  assert.deepEqual([trs1.needs_reply, trs1.source], [1, 'import']);
  const fb = buildInbox(db, { tab: 'threads', now: 500 });
  assert.deepEqual([fb.crt_fallback_local, fb.crt_source, fb.items.map((i) => i.thread_id)], [true, 'local_fallback', ['p2', 'p1']]);
  db.prepare('INSERT INTO mm_crt_threads(thread_id,channel_id,root_post_id,reply_count,is_following,last_reply_at,last_post_at,activity_at) VALUES(?,?,?,?,?,?,?,?)').run('p2', 'c1', 'p2', 1, 1, 300, 300, 300);
  const crt = buildInbox(db, { tab: 'threads', now: 500 });
  assert.deepEqual([crt.crt_fallback_local, crt.crt_source, crt.items.map((i) => i.thread_id)], [false, 'mm_crt_threads', ['p2']]);
  const allT = buildInbox(db, { tab: 'all_threads', now: 500 });
  assert.deepEqual([allT.crt_source, allT.items.map((i) => i.thread_id)], ['all_threads', ['p2', 'p1']]);
  db.close();
});
