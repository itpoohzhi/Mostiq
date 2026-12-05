import test from 'node:test';
import assert from 'node:assert/strict';
import { setMeta } from '../src/db.js';
import { startServer } from '../src/server.js';
import { testDb, api, T0 } from './helpers.js';

const RAW_DM_ID = 'u_alpha123__u_beta456';
const RAW_CH_ID = 'abcdef1234567890abcdef1234';
const RAW_USER_ID = 'xyz9876543210xyz9876543210';
const RAW_MM_ID_RE = /^[a-z0-9]{26}$/;

function seedSanitizeDb(db) {
  setMeta(db, 'me_user_id', 'u_me');
  const insUser = db.prepare('INSERT INTO users(id,username,first_name,last_name) VALUES(?,?,?,?)');
  insUser.run('u_me', 'me', 'Я', 'Сам');
  insUser.run('u_anna', 'anna', 'Анна', 'Иванова');

  const insChannel = db.prepare('INSERT INTO channels(id,type,name,display_name,resolved_display_name) VALUES(?,?,?,?,?)');
  insChannel.run('c_dm_raw', 'D', RAW_DM_ID, '', '');
  insChannel.run('c_known', 'O', 'releases', 'Релизы', 'Релизы');

  const insThread = db.prepare(`INSERT INTO threads
    (id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following)
    VALUES(?,?,?,?,?,0,'[]',?,?,1,0,1)`);
  insThread.run('t_dm_preview', 'c_dm_raw', 'p_dm_1', '', RAW_DM_ID, T0 + 1000, T0 + 1000);
  insThread.run('t_dm_empty', 'c_dm_raw', 'p_dm_2', '', RAW_DM_ID, T0 + 2000, T0 + 2000);
  insThread.run('t_unknown_ch', RAW_CH_ID, 'p_unk_1', RAW_USER_ID, RAW_DM_ID, T0 + 3000, T0 + 3000);
  insThread.run('t_known', 'c_known', 'p_kn_1', 'u_anna', 'Черновик', T0 + 4000, T0 + 4000);

  db.prepare(`INSERT INTO thread_passports(thread_id,title,title_locked,title_source)
    VALUES('t_known','Релиз 2.0',1,'manual')`).run();

  const insPost = db.prepare(`INSERT INTO posts
    (id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id)
    VALUES(?,?,?,?,?,?,?,?,'','{}','[]',0,NULL)`);
  insPost.run('p_dm_1', 't_dm_preview', 'c_dm_raw', '', T0 + 1000, T0 + 1000, 'Обсудим релиз завтра', 'обсудим релиз завтра');
  insPost.run('p_dm_2', 't_dm_empty', 'c_dm_raw', '', T0 + 2000, T0 + 2000, '', '');
  insPost.run('p_unk_1', 't_unknown_ch', RAW_CH_ID, RAW_USER_ID, T0 + 3000, T0 + 3000, 'Нужна проверка деплоя', 'нужна проверка деплоя');
  insPost.run('p_kn_1', 't_known', 'c_known', 'u_anna', T0 + 4000, T0 + 4000, 'Готово к выкладке', 'готово к выкладке');
}

async function boot(t) {
  const ctx = testDb();
  seedSanitizeDb(ctx.db);
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, port: 0, env: {} });
  t.after(async () => {
    await srv.close();
    ctx.close();
  });
  return { ctx, srv };
}

function postAuthors(items) {
  return items.flatMap((entry) => (entry.type === 'burst' ? entry.posts : [entry.post])).map((p) => p.author);
}

function assertCleanText(val) {
  assert.ok(!String(val).includes(RAW_DM_ID), `unexpected DM id in ${val}`);
  assert.equal(RAW_MM_ID_RE.test(String(val).trim()), false, `unexpected 26-char id in ${val}`);
}

test('GET /api/v1/inbox санитизирует raw DM/ID и сохраняет валидные заголовки и имена', async (t) => {
  const { srv } = await boot(t);
  const res = await api(srv.url, srv.token, '/api/v1/inbox');
  assert.equal(res.status, 200);

  const byId = new Map(res.body.items.map((item) => [item.thread_id, item]));
  for (const item of res.body.items) {
    assertCleanText(item.channel_name);
    assertCleanText(item.resolved_display_name);
    assertCleanText(item.title);
  }

  // REQ-01 UX-v11: два треда одного DM-канала схлопываются в одну строку (победитель — свежайший), unread суммируется.
  const dmRows = res.body.items.filter((item) => item.channel_id === 'c_dm_raw');
  assert.equal(dmRows.length, 1);
  const dm = dmRows[0];
  assert.equal(dm.thread_id, 't_dm_empty');
  assert.equal(dm.channel_name, 'Личные сообщения');
  assert.equal(dm.resolved_display_name, 'Личные сообщения');
  assert.equal(dm.is_dm, true);
  assert.equal(dm.peer_user_id, 'u_alpha123');
  assert.equal(dm.peer_name, null);
  assert.equal(dm.title, 'Личная переписка');
  assert.equal(dm.unread_count, 2);

  const unk = byId.get('t_unknown_ch');
  assert.equal(unk.channel_name, 'Канал');
  assert.equal(unk.resolved_display_name, 'Канал');
  assert.equal(unk.title, 'Нужна проверка деплоя');

  const known = byId.get('t_known');
  assert.equal(known.channel_name, 'Релизы');
  assert.equal(known.resolved_display_name, 'Релизы');
  assert.equal(known.title, 'Релиз 2.0');
  assert.equal(known.title_locked, 1);
  assert.equal(known.author_name, 'Анна Иванова');
});

test('GET /api/v1/threads/:id санитизирует DM-канал и неизвестных авторов, сохраняя известные', async (t) => {
  const { srv } = await boot(t);

  const dmThread = await api(srv.url, srv.token, '/api/v1/threads/t_dm_preview');
  assert.equal(dmThread.status, 200);
  assert.equal(dmThread.body.channel.name, 'Личные сообщения');
  assert.equal(dmThread.body.channel.resolved_display_name, 'Личные сообщения');
  assert.deepEqual(postAuthors(dmThread.body.items), ['']);

  const unkThread = await api(srv.url, srv.token, '/api/v1/threads/t_unknown_ch');
  assert.equal(unkThread.status, 200);
  assert.equal(unkThread.body.channel, null);
  assert.deepEqual(postAuthors(unkThread.body.items), ['']);

  const knownThread = await api(srv.url, srv.token, '/api/v1/threads/t_known');
  assert.equal(knownThread.status, 200);
  assert.equal(knownThread.body.channel.resolved_display_name, 'Релизы');
  assert.equal(knownThread.body.passport.title, 'Релиз 2.0');
  assert.equal(knownThread.body.passport.title_locked, 1);
  assert.deepEqual(postAuthors(knownThread.body.items), ['Анна Иванова']);
});
