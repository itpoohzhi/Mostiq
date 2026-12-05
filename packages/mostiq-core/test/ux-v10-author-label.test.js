// Wave 0 / REQ-03 (red regression): ядро не отдаёт сырой user_id и литерал «Участник» как имя автора.
// Покрывает: loadThreadWindow, mapPost, listChannelPosts, buildAutoPassport (points), formatPromptPost, markUnresolvedAuthors.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL, migrate } from '../src/schema.js';
import { loadThreadWindow } from '../src/thread-window.js';
import { mapPost } from '../src/inbox.js';
import { listChannelPosts } from '../src/channel-feed.js';
import { buildAutoPassport } from '../src/passport-auto.js';
import { formatPromptPost } from '../src/passport-prompt.js';
import * as hydrate from '../src/mm-user-hydrate.js';

const UID = 'b'.repeat(26);
const RAW_ID_RE = /[a-z0-9]{26}/;
const PLACEHOLDER = 'Участник';
const MSG = 'Сервис отвечает ошибкой 502, смотрите https://example.org/status';

function makeDb({ withUser = false } = {}) {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  db.prepare('INSERT INTO channels(id, type, name, display_name) VALUES(?,?,?,?)').run('c1', 'O', 'town-square', 'Town Square');
  db.prepare('INSERT INTO threads(id, channel_id, root_post_id, author_id, title, reply_count, first_post_at, last_post_at) VALUES(?,?,?,?,?,?,?,?)')
    .run('t1', 'c1', 'p1', UID, 'Тред', 0, 1000, 1000);
  db.prepare('INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, message, message_lower) VALUES(?,?,?,?,?,?,?)')
    .run('p1', 't1', 'c1', UID, 1000, MSG, MSG.toLowerCase());
  // users без записи об авторе: только «чужой» пользователь, чтобы таблица существовала и была не пустой.
  db.prepare('INSERT INTO users(id, username, first_name, last_name) VALUES(?,?,?,?)').run('other-user', 'someone', 'Иван', 'Петров');
  if (withUser) db.prepare('INSERT INTO users(id, username) VALUES(?,?)').run(UID, 'vkopachev');
  return db;
}

const windowPost = (db) => loadThreadWindow(db, 't1').posts[0];

test('author-label.js: единый helper isRawId / safeAuthorLabel / authorFields (AD-001)', async () => {
  let mod = null;
  try { mod = await import('../src/author-label.js'); } catch { mod = null; }
  assert.ok(mod, 'packages/mostiq-core/src/author-label.js должен существовать');
  assert.equal(typeof mod.isRawId, 'function');
  assert.equal(typeof mod.safeAuthorLabel, 'function');
  assert.equal(typeof mod.authorFields, 'function');
  assert.equal(mod.isRawId(UID), true);
  assert.equal(mod.isRawId('aa__bb'), true);
  assert.equal(mod.isRawId('Виталий Копачев'), false);
  assert.equal(mod.safeAuthorLabel(UID), '');
  assert.equal(mod.safeAuthorLabel(PLACEHOLDER), '');
  assert.equal(mod.safeAuthorLabel(''), '');
  assert.equal(mod.safeAuthorLabel('Виталий Копачев'), 'Виталий Копачев');
});

test('loadThreadWindow: пост без users-записи не отдаёт сырой user_id как author_name', () => {
  const db = makeDb();
  const row = windowPost(db);
  assert.equal(row.user_id, UID, 'user_id остаётся техническим полем');
  assert.notEqual(row.author_name, UID, 'author_name не равен user_id');
  assert.doesNotMatch(String(row.author_name ?? ''), RAW_ID_RE);
  assert.ok(!row.author_username, 'без users-записи author_username пуст');
  assert.ok(!row.author_known, 'без users-записи author_known ложен');
  db.close();
});

test('loadThreadWindow: users-запись (только username) даёт author_username и author_known', () => {
  const db = makeDb({ withUser: true });
  const row = windowPost(db);
  assert.equal(row.author_username, 'vkopachev');
  assert.ok(row.author_known, 'author_known истинен при наличии users-записи');
  assert.notEqual(row.author_name, UID);
  db.close();
});

test('mapPost: без users → author пуст, нет «Участник» и uid, hydrate_state pending|failed', () => {
  const db = makeDb();
  const dto = mapPost(windowPost(db), '');
  assert.notEqual(dto.author, UID);
  assert.notEqual(dto.author, PLACEHOLDER);
  assert.equal(dto.author, '');
  assert.ok(['pending', 'failed'].includes(dto.hydrate_state), `hydrate_state=${dto.hydrate_state}`);
  assert.ok(!dto.author_username, 'author_username пуст');
  assert.equal(dto.user_id, UID, 'user_id остаётся в DTO как технический ключ');
  db.close();
});

test('mapPost: сырой uid и «Участник» в author_name тоже не попадают в author', () => {
  for (const authorName of [UID, PLACEHOLDER, '']) {
    const dto = mapPost({ id: 'x', seq: 1, thread_id: 't1', channel_id: 'c1', user_id: UID, author_name: authorName, message: 'm', create_at: 1 }, '');
    assert.equal(dto.author, '', `author_name=${JSON.stringify(authorName)}`);
  }
});

test('mapPost: users-запись только с username → author_username заполнен, hydrate_state done', () => {
  const db = makeDb({ withUser: true });
  const dto = mapPost(windowPost(db), '');
  assert.equal(dto.author_username, 'vkopachev');
  assert.equal(dto.hydrate_state, 'done');
  assert.notEqual(dto.author, UID);
  assert.notEqual(dto.author, PLACEHOLDER);
  db.close();
});

test('listChannelPosts: без users → author не uid и не «Участник», hydrate_state pending|failed', () => {
  const db = makeDb();
  const { posts } = listChannelPosts(db, 'c1');
  assert.equal(posts.length, 1);
  assert.notEqual(posts[0].author, UID);
  assert.notEqual(posts[0].author, PLACEHOLDER);
  assert.equal(posts[0].author, '');
  assert.ok(['pending', 'failed'].includes(posts[0].hydrate_state), `hydrate_state=${posts[0].hydrate_state}`);
  db.close();
});

test('listChannelPosts: users-запись только с username → author_username и hydrate_state done', () => {
  const db = makeDb({ withUser: true });
  const { posts } = listChannelPosts(db, 'c1');
  assert.equal(posts[0].author_username, 'vkopachev');
  assert.equal(posts[0].hydrate_state, 'done');
  assert.notEqual(posts[0].author, UID);
  assert.notEqual(posts[0].author, PLACEHOLDER);
  db.close();
});

test('buildAutoPassport: пункты не содержат 26-символьный id (окно треда без users)', () => {
  const db = makeDb();
  const posts = loadThreadWindow(db, 't1').posts;
  const passport = buildAutoPassport(db, { id: 't1', channel_id: 'c1', title: 'Тред', last_post_at: 1000 }, { id: 'c1', type: 'O', name: 'town-square' }, posts);
  assert.ok(passport.points.length > 0, 'пункты построены');
  for (const point of [...passport.points, ...passport.pain_points]) {
    assert.doesNotMatch(point, RAW_ID_RE, `пункт содержит id: ${point}`);
    assert.ok(!point.includes(PLACEHOLDER));
  }
  db.close();
});

test('buildAutoPassport: пункты не содержат id, даже если пост пришёл с author_name=uid', () => {
  const db = makeDb();
  const posts = [
    { id: 'p1', seq: 1, user_id: UID, author_name: UID, message: MSG, create_at: 1000 },
    { id: 'p2', seq: 2, user_id: UID, author: UID, message: 'Второй пост со ссылкой https://example.org/2', create_at: 1001 },
    { id: 'p3', seq: 3, user_id: UID, author_name: PLACEHOLDER, message: 'Что там с ошибкой?', create_at: 1002 },
  ];
  const passport = buildAutoPassport(db, { id: 't1', channel_id: 'c1', title: 'Тред', last_post_at: 1002 }, { id: 'c1', type: 'O', name: 'town-square' }, posts);
  assert.ok(passport.points.length > 0);
  for (const point of passport.points) {
    assert.doesNotMatch(point, RAW_ID_RE, `пункт содержит id: ${point}`);
    assert.ok(!point.includes(PLACEHOLDER), `пункт содержит «Участник»: ${point}`);
  }
  db.close();
});

test('buildAutoPassport: известное имя автора остаётся префиксом пункта', () => {
  const db = makeDb();
  const posts = [{ id: 'p1', seq: 1, user_id: UID, author_name: 'Виталий Копачев', message: MSG, create_at: 1000 }];
  const passport = buildAutoPassport(db, { id: 't1', channel_id: 'c1', title: 'Тред', last_post_at: 1000 }, { id: 'c1', type: 'O', name: 'town-square' }, posts);
  assert.ok(passport.points[0].startsWith('Виталий Копачев: '), passport.points[0]);
});

test('formatPromptPost: не содержит uid и «Участник» (нет автора → unknown)', () => {
  const variants = [
    { author_name: UID, user_id: UID },
    { author: UID, user_id: UID },
    { user_id: UID },
    { author_name: PLACEHOLDER, user_id: UID },
    { author: PLACEHOLDER, user_id: UID },
  ];
  for (const v of variants) {
    const line = formatPromptPost({ ...v, message: MSG });
    assert.ok(!line.includes(UID), `uid в промпте: ${line}`);
    assert.doesNotMatch(line, RAW_ID_RE);
    assert.ok(!line.includes(PLACEHOLDER), `«Участник» в промпте: ${line}`);
    assert.ok(line.startsWith('unknown: '), line);
  }
});

test('formatPromptPost: известное имя сохраняется', () => {
  assert.ok(formatPromptPost({ author_name: 'Виталий Копачев', user_id: UID, message: 'привет' }).startsWith('Виталий Копачев: '));
});

test('markUnresolvedAuthors: pending → failed, done не трогает', () => {
  assert.equal(typeof hydrate.markUnresolvedAuthors, 'function', 'mm-user-hydrate.js должен экспортировать markUnresolvedAuthors');
  const view = {
    posts: [
      { id: 'a', user_id: UID, author: '', hydrate_state: 'pending' },
      { id: 'b', user_id: 'u2', author: '', author_username: 'vk', hydrate_state: 'done' },
    ],
    items: [
      { type: 'post', id: 'c', user_id: UID, author: '', hydrate_state: 'pending' },
      { type: 'burst', id: 'd', user_id: UID, author: '', hydrate_state: 'pending', posts: [{ id: 'e', user_id: UID, hydrate_state: 'pending' }] },
    ],
  };
  const out = hydrate.markUnresolvedAuthors(view);
  assert.ok(out && typeof out === 'object', 'возвращает view');
  assert.equal(out.posts[0].hydrate_state, 'failed');
  assert.equal(out.posts[1].hydrate_state, 'done');
  assert.equal(out.items[0].hydrate_state, 'failed');
  assert.equal(out.items[1].hydrate_state, 'failed');
  assert.equal(out.items[1].posts[0].hydrate_state, 'failed');
});

test('статика: inbox.js и channel-feed.js без литерала «Участник» как фолбэка имени', () => {
  for (const f of ['inbox.js', 'channel-feed.js']) {
    const src = readFileSync(new URL(`../src/${f}`, import.meta.url), 'utf8');
    assert.ok(!src.includes(PLACEHOLDER), `${f} содержит литерал «${PLACEHOLDER}»`);
  }
});

test('схема: SCHEMA_SQL импортируется (защита от молчаливого развала фикстуры)', () => {
  assert.match(String(SCHEMA_SQL), /CREATE TABLE IF NOT EXISTS users/);
});
