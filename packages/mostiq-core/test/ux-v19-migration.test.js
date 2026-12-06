// UX-v19 REQ-05: идемпотентная миграция local_read_at + разовый backfill (channels/threads/mm_crt_threads).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { openMemoryDatabase, getMeta } from '../src/db.js';
import { migrate } from '../src/schema.js';
import { LOCAL_READ_AT_BACKFILL_KEY, LOCAL_READ_AT_TABLES } from '../src/schema-local-read-at.js';

const cols = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
const lra = (db, table, key, id) => db.prepare(`SELECT local_read_at AS v FROM ${table} WHERE ${key} = ?`).get(id).v;

function dropColumns(db) {
  for (const table of LOCAL_READ_AT_TABLES) db.exec(`ALTER TABLE ${table} DROP COLUMN local_read_at`);
  db.prepare('DELETE FROM meta WHERE key = ?').run(LOCAL_READ_AT_BACKFILL_KEY);
}

describe('UX-v19 REQ-05: schema-local-read-at', () => {
  it('добавляет local_read_at INTEGER NOT NULL DEFAULT 0 во все три таблицы', () => {
    const db = openMemoryDatabase();
    for (const table of LOCAL_READ_AT_TABLES) {
      const info = db.prepare(`PRAGMA table_info(${table})`).all().find((c) => c.name === 'local_read_at');
      assert.ok(info, `${table}.local_read_at`);
      assert.equal(info.type, 'INTEGER');
      assert.equal(info.notnull, 1);
      assert.equal(String(info.dflt_value), '0');
    }
    assert.equal(getMeta(db, LOCAL_READ_AT_BACKFILL_KEY), '1');
    db.close();
  });

  it('migrate(db) можно вызывать многократно: колонка одна, данные и watermark не теряются', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c1','t1','O','dev')").run();
    db.prepare("INSERT INTO threads(id,channel_id,last_post_at,local_read_at) VALUES('th1','c1',100,777)").run();
    for (let i = 0; i < 3; i += 1) assert.doesNotThrow(() => migrate(db));
    for (const table of LOCAL_READ_AT_TABLES) {
      assert.equal(cols(db, table).filter((c) => c === 'local_read_at').length, 1);
    }
    assert.equal(lra(db, 'threads', 'id', 'th1'), 777);
    db.close();
  });

  it('backfill на «живой» БД без колонок: прочитанное не бумерангит, непрочитанное остаётся 0', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO channels(id,team_id,type,name) VALUES('c_read','t1','O','read'), ('c_unread','t1','O','unread')").run();
    db.prepare(`INSERT INTO threads(id,channel_id,last_post_at,unread_count) VALUES
      ('t_read','c_read',5000,0), ('t_read2','c_read',6000,0), ('t_unread','c_unread',7000,2), ('t_ok','c_unread',8000,0)`).run();
    db.prepare(`INSERT INTO mm_crt_threads(thread_id,channel_id,last_reply_at,last_post_at,activity_at,unread_replies,unread_mentions)
      VALUES('crt_read','c_read',9000,8500,8800,0,0), ('crt_unread','c_unread',9100,9000,9000,3,1)`).run();
    dropColumns(db);
    migrate(db);
    assert.equal(lra(db, 'threads', 'id', 't_read'), 5000);
    assert.equal(lra(db, 'threads', 'id', 't_ok'), 8000);
    assert.equal(lra(db, 'threads', 'id', 't_unread'), 0);
    assert.equal(lra(db, 'mm_crt_threads', 'thread_id', 'crt_read'), 9000);
    assert.equal(lra(db, 'mm_crt_threads', 'thread_id', 'crt_unread'), 0);
    assert.equal(lra(db, 'channels', 'id', 'c_read'), 6000);
    assert.equal(lra(db, 'channels', 'id', 'c_unread'), 0, 'канал с непрочитанным тредом не получает watermark');
    assert.equal(getMeta(db, LOCAL_READ_AT_BACKFILL_KEY), '1');
    db.close();
  });

  it('backfill выполняется один раз (флаг meta) и не затирает позднейший watermark', () => {
    const db = openMemoryDatabase();
    db.prepare("INSERT INTO threads(id,channel_id,last_post_at,unread_count) VALUES('th1','c1',5000,0)").run();
    dropColumns(db);
    migrate(db);
    assert.equal(lra(db, 'threads', 'id', 'th1'), 5000);
    db.prepare("UPDATE threads SET local_read_at = 0 WHERE id = 'th1'").run();
    migrate(db);
    assert.equal(lra(db, 'threads', 'id', 'th1'), 0, 'повторный migrate не запускает backfill заново');
    db.close();
  });
});
