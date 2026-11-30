// Wave 1: миграция v1 -> v2, search_visited, search() с visited, app_settings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL, SCHEMA_VERSION, migrate } from '../src/schema.js';
import { openMemoryDatabase, getMeta, getSetting, setSetting } from '../src/db.js';
import { markVisited, listVisited, clearVisited, getVisitedMap } from '../src/visited.js';
import { search } from '../src/search.js';

function columns(db, table) {
  return db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((r) => r.name);
}

function tableNames(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
}

function makeV1Db() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('schema_version', '1');
  db.prepare('INSERT INTO channels(id, name) VALUES(?,?)').run('c1', 'town-square');
  db.prepare('INSERT INTO thread_passports(thread_id, title) VALUES(?,?)').run('t1', 'Old title');
  db.prepare('INSERT INTO notification_events(id, thread_id) VALUES(?,?)').run('n1', 't1');
  return db;
}

function schemaSnapshot(db) {
  const tables = ['channels', 'thread_passports', 'notification_events', 'search_visited', 'app_settings'];
  return JSON.stringify(tables.map((t) => [t, columns(db, t)]));
}

test('v1 -> v2: добавляет колонки/таблицы и сохраняет строки', () => {
  const db = makeV1Db();
  assert.equal(SCHEMA_VERSION, '2');
  assert.ok(!columns(db, 'channels').includes('notify_enabled'));
  assert.ok(!tableNames(db).includes('search_visited'));

  assert.equal(migrate(db), '2');

  for (const c of ['notify_enabled', 'sound_enabled', 'is_alert', 'alert_source']) {
    assert.ok(columns(db, 'channels').includes(c), `channels.${c}`);
  }
  for (const c of ['tags_json', 'points_json', 'manual_fields_json', 'last_enriched_post_seq']) {
    assert.ok(columns(db, 'thread_passports').includes(c), `thread_passports.${c}`);
  }
  assert.ok(columns(db, 'notification_events').includes('decision_json'));
  assert.ok(tableNames(db).includes('search_visited'));
  assert.ok(tableNames(db).includes('app_settings'));
  assert.equal(getMeta(db, 'schema_version'), '2');
});

test('v1 -> v2: существующие данные получают значения по умолчанию', () => {
  const db = makeV1Db();
  migrate(db);
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get('c1');
  assert.equal(ch.name, 'town-square');
  assert.equal(ch.notify_enabled, 1);
  assert.equal(ch.sound_enabled, 0);
  assert.equal(ch.is_alert, 0);
  assert.equal(ch.alert_source, 'default');
  const pp = db.prepare('SELECT * FROM thread_passports WHERE thread_id = ?').get('t1');
  assert.equal(pp.title, 'Old title');
  assert.equal(pp.tags_json, '[]');
  assert.equal(pp.points_json, '[]');
  assert.equal(pp.manual_fields_json, '[]');
  assert.equal(pp.last_enriched_post_seq, 0);
  const ev = db.prepare('SELECT * FROM notification_events WHERE id = ?').get('n1');
  assert.equal(ev.thread_id, 't1');
  assert.equal(ev.decision_json, '{}');
});

test('v1 -> v2: повторный migrate идемпотентен', () => {
  const db = makeV1Db();
  migrate(db);
  const before = schemaSnapshot(db);
  migrate(db);
  migrate(db);
  assert.equal(schemaSnapshot(db), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM channels').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notification_events').get().n, 1);
  assert.equal(getMeta(db, 'schema_version'), '2');
});

test('свежая БД сразу в версии 2', () => {
  const db = openMemoryDatabase();
  assert.equal(getMeta(db, 'schema_version'), '2');
  assert.ok(columns(db, 'search_visited').includes('visit_count'));
  assert.ok(columns(db, 'app_settings').includes('value_json'));
});

test('markVisited: upsert, счётчик и валидация', () => {
  const db = openMemoryDatabase();
  const first = markVisited(db, { target_id: 't1', thread_id: 't1', last_query: 'deploy', now: 100 });
  assert.deepEqual(first, {
    target_type: 'thread', target_id: 't1', thread_id: 't1', last_query: 'deploy', visited_at: 100, visit_count: 1,
  });
  const second = markVisited(db, { target_id: 't1', last_query: 'fail', now: 200 });
  assert.equal(second.visit_count, 2);
  assert.equal(second.visited_at, 200);
  assert.equal(second.last_query, 'fail');
  assert.equal(second.thread_id, 't1');
  const third = markVisited(db, { target_id: 't1', now: 300 });
  assert.equal(third.visit_count, 3);
  assert.equal(third.last_query, 'fail');
  assert.throws(() => markVisited(db, { target_type: 'user', target_id: 'x' }));
  assert.throws(() => markVisited(db, { target_id: '  ' }));
  assert.throws(() => markVisited(db, { target_id: '' }));
});

test('listVisited / getVisitedMap / clearVisited', () => {
  const db = openMemoryDatabase();
  markVisited(db, { target_id: 't1', now: 300 });
  markVisited(db, { target_type: 'post', target_id: 'p1', thread_id: 't1', now: 400 });
  markVisited(db, { target_id: 't2', now: 50 });

  assert.deepEqual(listVisited(db).map((r) => r.target_id), ['p1', 't1', 't2']);
  assert.deepEqual(listVisited(db, { target_ids: ['t2', 'zzz'] }).map((r) => r.target_id), ['t2']);
  assert.deepEqual(listVisited(db, { target_ids: [] }), []);
  assert.deepEqual(listVisited(db, { limit: 1 }).map((r) => r.target_id), ['p1']);

  const map = getVisitedMap(db, ['thread:t1', 'post:p1', 'post:none', 'broken']);
  assert.equal(map.size, 2);
  assert.equal(map.get('thread:t1').visited_at, 300);
  assert.equal(map.get('post:p1').thread_id, 't1');

  assert.equal(clearVisited(db, { target_type: 'post', target_id: 'p1' }), 1);
  assert.equal(listVisited(db).length, 2);
  assert.equal(clearVisited(db), 2);
  assert.deepEqual(listVisited(db), []);
});

function seedSearchDb() {
  const db = openMemoryDatabase();
  const addThread = db.prepare('INSERT INTO threads(id, channel_id, title) VALUES(?,?,?)');
  const addPost = db.prepare('INSERT INTO posts(id, thread_id, channel_id, create_at, message, message_lower) VALUES(?,?,?,?,?,?)');
  const addFts = db.prepare('INSERT INTO posts_fts(post_id, thread_id, message_lower) VALUES(?,?,?)');
  addThread.run('t1', 'c1', 'Deploy thread');
  addThread.run('t2', 'c2', 'Other thread');
  const posts = [
    ['p1', 't1', 'c1', 1000, 'Deploy failed on staging'],
    ['p2', 't1', 'c1', 2000, 'second deploy attempt'],
    ['p3', 't2', 'c2', 3000, 'deploy ok'],
  ];
  for (const [id, tid, ch, at, msg] of posts) {
    addPost.run(id, tid, ch, at, msg, msg.toLowerCase());
    addFts.run(id, tid, msg.toLowerCase());
  }
  return db;
}

test('search: visited = null без посещений', () => {
  const db = seedSearchDb();
  const res = search(db, 'deploy');
  assert.equal(res.mode, 'fts_trigram');
  assert.equal(res.groups.length, 2);
  for (const g of res.groups) {
    assert.equal(g.visited, null);
    for (const m of g.matches) assert.equal(m.visited, null);
  }
});

test('search: visited для посещённых тредов и постов', () => {
  const db = seedSearchDb();
  markVisited(db, { target_type: 'thread', target_id: 't1', last_query: 'deploy', now: 1000 });
  markVisited(db, { target_type: 'post', target_id: 'p2', thread_id: 't1', last_query: 'attempt', now: 2000 });

  const res = search(db, 'deploy');
  const t1 = res.groups.find((g) => g.thread_id === 't1');
  const t2 = res.groups.find((g) => g.thread_id === 't2');
  assert.deepEqual(t1.visited, { visited_at: 1000, visit_count: 1, last_query: 'deploy' });
  assert.equal(t2.visited, null);
  assert.deepEqual(t1.matches.find((m) => m.post_id === 'p2').visited,
    { visited_at: 2000, visit_count: 1, last_query: 'attempt' });
  assert.equal(t1.matches.find((m) => m.post_id === 'p1').visited, null);
});

test('search: LIKE-режим (<3 символов) тоже содержит visited', () => {
  const db = seedSearchDb();
  markVisited(db, { target_type: 'post', target_id: 'p3', thread_id: 't2', last_query: 'ok', now: 5 });
  const res = search(db, 'ok');
  assert.equal(res.mode, 'like');
  assert.equal(res.groups.length, 1);
  assert.equal(res.groups[0].visited, null);
  assert.equal(res.groups[0].matches[0].visited.visit_count, 1);
});

test('search: фильтр channelId', () => {
  const db = seedSearchDb();
  const res = search(db, 'deploy', { channelId: 'c1' });
  assert.deepEqual(res.groups.map((g) => g.thread_id), ['t1']);
  assert.equal(search(db, 'deploy', { channelId: 'nope' }).groups.length, 0);
});

test('getSetting / setSetting: значения и fallback', () => {
  const db = openMemoryDatabase();
  assert.equal(getSetting(db, 'ui.theme'), null);
  assert.equal(getSetting(db, 'ui.theme', 'light'), 'light');
  setSetting(db, 'ui.theme', { dark: true }, { now: 5 });
  assert.deepEqual(getSetting(db, 'ui.theme'), { dark: true });
  setSetting(db, 'ui.theme', 'light', { now: 6 });
  assert.equal(getSetting(db, 'ui.theme'), 'light');
  const row = db.prepare('SELECT updated_at FROM app_settings WHERE key = ?').get('ui.theme');
  assert.equal(row.updated_at, 6);
});

test('getSetting / setSetting отклоняют ключи-секреты', () => {
  const db = openMemoryDatabase();
  setSetting(db, 'ui.density', 'compact');
  for (const key of ['api_key', 'Auth.Token', 'llm_secret', 'db_password', 'x-bearer', 'API-KEY', '']) {
    assert.throws(() => setSetting(db, key, 'v'), undefined, `set ${key}`);
    assert.throws(() => getSetting(db, key), undefined, `get ${key}`);
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM app_settings').get().n, 1);
});
