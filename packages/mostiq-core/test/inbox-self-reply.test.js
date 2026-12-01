// C3.2: 3-состояния is_me, приоритет mm_me_user_id, root_id, цитаты reply_to_* и LOC-бюджет inbox.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openMemoryDatabase, setMeta, setSetting } from '../src/db.js';
import { getMeInfo, mapPost, collapsePosts, threadView } from '../src/inbox.js';
import { buildReplyMetaIndex } from '../src/reply-meta.js';

const T0 = 1_700_000_000_000;

function memoryDb(t) {
  const db = openMemoryDatabase();
  t.after(() => db.close());
  return db;
}

function seedReplyDb(db, { meSetting = null, meMeta = null } = {}) {
  if (meSetting !== null) setSetting(db, 'mm_me_user_id', meSetting);
  if (meMeta !== null) setMeta(db, 'me_user_id', meMeta);
  const insUser = db.prepare('INSERT INTO users(id,username,first_name,last_name) VALUES(?,?,?,?)');
  insUser.run('u_me', 'meuser', 'Я', 'Сам');
  insUser.run('u_anna', 'anna', 'Анна', 'Иванова');
  insUser.run('u_bob', 'bob', '', '');
  db.prepare('INSERT INTO channels(id,type,name,display_name,resolved_display_name) VALUES(?,?,?,?,?)')
    .run('c_dev', 'O', 'dev', 'Разработка', 'Разработка');
  db.prepare(`INSERT INTO threads
    (id,channel_id,root_post_id,author_id,title,reply_count,participants_json,first_post_at,last_post_at,unread_count,mentions_count,is_following)
    VALUES('p_root','c_dev','p_root','u_anna','Сборка',2,'[]',?,?,1,0,1)`).run(T0, T0 + 4000);
  const ins = (id, uid, at, msg, props = {}) => {
    db.prepare(`INSERT INTO posts
      (id,thread_id,channel_id,user_id,create_at,update_at,message,message_lower,type,props_json,file_ids_json,is_burst,burst_id)
      VALUES(?,'p_root','c_dev',?,?,?,?,'','',?,'[]',0,NULL)`).run(id, uid, at, at, msg, JSON.stringify(props));
  };
  ins('p_root', 'u_anna', T0, 'Падает **сборка**');
  ins('p_me', 'u_me', T0 + 1000, 'Смотрю логи', { root_id: 'p_root', reply_to_post_id: 'p_root' });
  ins('p_reply', 'u_bob', T0 + 2000, 'Пробуй кэш', { root_id: 'p_root', reply_to_post_id: 'p_me' });
  ins('p_ghost', 'u_anna', T0 + 3000, 'Цитата утрачена', { root_id: 'p_root', reply_to_post_id: 'p_gone' });
  ins('p_nouid', '', T0 + 4000, 'Без автора', { root_id: 'p_root' });
  return db;
}

function viewPosts(view) {
  return view.items.flatMap((it) => (it.type === 'burst' ? it.posts : [it.post]));
}

test('mapPost: is_me=true для своего user_id и для legacy "me"', () => {
  assert.equal(mapPost({ id: 'a', user_id: 'u_me' }, 'u_me').is_me, true);
  assert.equal(mapPost({ id: 'b', user_id: 'me' }, 'u_me').is_me, true);
  assert.equal(mapPost({ id: 'c', user_id: 'me' }, '').is_me, true);
});

test('mapPost: is_me=false для чужого user_id при известной сессии', () => {
  assert.equal(mapPost({ id: 'a', user_id: 'u_anna' }, 'u_me').is_me, false);
});

test('mapPost: is_me=null без сессии и при пустом user_id', () => {
  assert.equal(mapPost({ id: 'a', user_id: 'u_anna' }, '').is_me, null);
  assert.equal(mapPost({ id: 'b', user_id: '' }, 'u_me').is_me, null);
  assert.equal(mapPost({ id: 'c', user_id: 'u_anna' }, null).is_me, null);
});

test('mapPost: root_id из props.root_id, фолбэк thread_id, пусто для корня', () => {
  assert.equal(mapPost({ id: 'r1', thread_id: 't1', props_json: '{"root_id":"t1"}' }).root_id, 't1');
  assert.equal(mapPost({ id: 'r2', thread_id: 't1', props_json: '{}' }).root_id, 't1');
  assert.equal(mapPost({ id: 't1', thread_id: 't1', props_json: '{}' }).root_id, '');
});

test('mapPost: цитата из replyMetaByPostId и дефолты без индекса', () => {
  const index = new Map([['r1', { reply_to_post_id: 'p0', reply_to_missing: false, reply_to_author: 'Анна', reply_to_excerpt: 'текст' }]]);
  const p = mapPost({ id: 'r1', user_id: 'u_me' }, 'u_me', index);
  assert.equal(p.reply_to_post_id, 'p0');
  assert.equal(p.reply_to_author, 'Анна');
  assert.equal(p.reply_to_excerpt, 'текст');
  assert.equal(p.reply_to_missing, false);
  const bare = mapPost({ id: 'r1', user_id: 'u_me' }, 'u_me');
  assert.equal(bare.reply_to_post_id, '');
  assert.equal(bare.reply_to_author, '');
  assert.equal(bare.reply_to_excerpt, '');
  assert.equal(bare.reply_to_missing, false);
});

test('getMeInfo: mm_me_user_id строго приоритетнее meta.me_user_id', (t) => {
  const db = seedReplyDb(memoryDb(t), { meSetting: 'u_me', meMeta: 'u_bob' });
  assert.equal(getMeInfo(db).me_id, 'u_me');
});

test('getMeInfo: фолбэк на meta.me_user_id, без обоих — null', (t) => {
  const db = seedReplyDb(memoryDb(t), { meMeta: 'u_me' });
  assert.equal(getMeInfo(db).me_id, 'u_me');
  const empty = memoryDb(t);
  assert.equal(getMeInfo(empty).me_id, null);
});

test('threadView: 3-состояния is_me, root_id и цитаты из локальных постов', (t) => {
  const db = seedReplyDb(memoryDb(t), { meSetting: 'u_me' });
  const view = threadView(db, 'p_root', { now: T0 + 5000 });
  assert.ok(view);
  const byId = new Map(viewPosts(view).map((p) => [p.id, p]));
  assert.equal(byId.get('p_me').is_me, true);
  assert.equal(byId.get('p_root').is_me, false);
  assert.equal(byId.get('p_nouid').is_me, null);
  assert.equal(byId.get('p_reply').root_id, 'p_root');
  assert.equal(byId.get('p_root').root_id, '');
  const reply = byId.get('p_reply');
  assert.equal(reply.reply_to_post_id, 'p_me');
  assert.equal(reply.reply_to_missing, false);
  assert.equal(reply.reply_to_author, 'Я Сам');
  assert.equal(reply.reply_to_excerpt, 'Смотрю логи');
  const rootReply = byId.get('p_me');
  assert.equal(rootReply.reply_to_author, 'Анна Иванова');
  assert.equal(rootReply.reply_to_excerpt, 'Падает сборка');
});

test('threadView: reply_to_missing=true для цитаты вне окна', (t) => {
  const db = seedReplyDb(memoryDb(t), { meSetting: 'u_me' });
  const view = threadView(db, 'p_root', { now: T0 + 5000 });
  const ghost = viewPosts(view).find((p) => p.id === 'p_ghost');
  assert.equal(ghost.reply_to_post_id, 'p_gone');
  assert.equal(ghost.reply_to_missing, true);
  assert.equal(ghost.reply_to_author, '');
  assert.equal(ghost.reply_to_excerpt, '');
  const windowed = threadView(db, 'p_root', { now: T0 + 5000, limit: 2 });
  const cut = viewPosts(windowed).find((p) => p.id === 'p_ghost');
  assert.equal(cut.reply_to_missing, true);
  assert.equal(windowed.has_more_before, true);
});

test('threadView: без сессии is_me=null для всех известных авторов', (t) => {
  const db = seedReplyDb(memoryDb(t));
  const view = threadView(db, 'p_root', { now: T0 + 5000 });
  assert.equal(view.me_user_id, '');
  for (const p of viewPosts(view)) assert.equal(p.is_me, null);
});

test('collapsePosts: 4-й параметр replyMetaIndex проходит в посты и burst-посты', () => {
  const rows = [
    { id: 'b1', user_id: 'u_me', burst_id: 'burst1', create_at: T0, message: 'раз', props_json: '{"reply_to_post_id":"p0"}' },
    { id: 'b2', user_id: 'u_me', burst_id: 'burst1', create_at: T0 + 1, message: 'два', props_json: '{}' },
    { id: 'p9', user_id: 'u_anna', burst_id: null, create_at: T0 + 2, message: 'три', props_json: '{"reply_to_post_id":"b1"}' },
  ];
  const index = buildReplyMetaIndex(rows);
  const items = collapsePosts(rows, true, 'u_me', index);
  assert.equal(items[0].type, 'burst');
  assert.equal(items[0].posts[0].reply_to_post_id, 'p0');
  assert.equal(items[0].posts[0].reply_to_missing, true);
  assert.equal(items[0].posts[0].is_me, true);
  assert.equal(items[1].post.reply_to_post_id, 'b1');
  assert.equal(items[1].post.reply_to_excerpt, 'раз');
  assert.equal(items[1].post.reply_to_missing, false);
});

test('LOC-бюджет: inbox.js <= 285 строк, threadView <= 40 строк', () => {
  const src = readFileSync(new URL('../src/inbox.js', import.meta.url), 'utf8');
  const lines = src.split('\n');
  const loc = lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
  assert.ok(loc <= 285, `inbox.js ${loc} строк > 285`);
  const start = lines.findIndex((l) => l.startsWith('export function threadView'));
  assert.ok(start >= 0, 'threadView не найден');
  const end = lines.findIndex((l, i) => i > start && l === '}');
  assert.ok(end > start, 'конец threadView не найден');
  assert.ok(end - start + 1 <= 40, `threadView ${end - start + 1} строк > 40`);
});
