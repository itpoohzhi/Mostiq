import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SCHEMA_SQL, migrate } from '../src/schema.js';
import { migrateV1ToV2 } from '../src/migrations.js';
import {
  BATCH2_SCHEMA_VERSION,
  migrateBatch2,
  migrateReq01AutoPassport,
  rollbackReq01AutoPassportMigration,
} from '../src/migrations-batch2.js';
import { openMemoryDatabase, getMeta } from '../src/db.js';

const EXPECTED_TABLES = [
  'post_mentions',
  'thread_reply_state',
  'reply_state_audit',
  'thread_passports_req01_backup',
  'index_channel_cursor',
  'index_runs',
  'chat_sessions',
  'chat_messages',
  'chat_compactions',
  'mm_crt_threads',
  'crt_page_snapshot',
];

const EXPECTED_INDEXES = [
  'idx_post_mentions_user_thread',
  'idx_trs_keyset',
  'idx_rsa_thread',
  'idx_chat_msg_keyset',
  'idx_crt_activity',
  'idx_crt_snap_exp',
  'posts_thread_key_idx',
  'posts_channel_key_idx',
];

function listNames(db, type) {
  return new Set(db.prepare('SELECT name FROM sqlite_master WHERE type = ?').all(type).map((r) => r.name));
}

function makeLegacyV2PreBatch2Db() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA_SQL);
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('schema_version', '2');
  return db;
}

test('batch2: создаёт все таблицы и индексы идемпотентно на чистой и v2 БД', () => {
  const fresh = openMemoryDatabase();
  const tablesFresh = listNames(fresh, 'table');
  const indexesFresh = listNames(fresh, 'index');
  for (const t of EXPECTED_TABLES) assert.ok(tablesFresh.has(t), `missing table ${t}`);
  for (const idx of EXPECTED_INDEXES) assert.ok(indexesFresh.has(idx), `missing index ${idx}`);
  assert.equal(getMeta(fresh, 'schema_version'), '3');
  assert.equal(getMeta(fresh, 'batch2_schema_version'), BATCH2_SCHEMA_VERSION);

  // Повторный запуск на уже мигрированной v3 БД идемпотентен
  assert.equal(migrate(fresh), '3');
  assert.equal(migrateBatch2(fresh), true);
  assert.equal(getMeta(fresh, 'batch2_schema_version'), BATCH2_SCHEMA_VERSION);

  // Запуск на существующей v2 БД до batch2
  const v2 = makeLegacyV2PreBatch2Db();
  assert.equal(migrateV1ToV2(v2), true);
  const tablesV2 = listNames(v2, 'table');
  const indexesV2 = listNames(v2, 'index');
  for (const t of EXPECTED_TABLES) assert.ok(tablesV2.has(t), `v2 missing table ${t}`);
  for (const idx of EXPECTED_INDEXES) assert.ok(indexesV2.has(idx), `v2 missing index ${idx}`);
});

test('batch2: read-only БД (PRAGMA query_only и { readOnly: true }) пропускается без ошибок', () => {
  const mem = openMemoryDatabase();
  mem.exec('PRAGMA query_only = ON');
  assert.equal(migrateV1ToV2(mem), false);
  assert.equal(migrateBatch2(mem), false);
  assert.deepEqual(rollbackReq01AutoPassportMigration(mem), {
    ok: false,
    readonly: true,
    restored: 0,
    skipped: 0,
  });

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'mostiq-ro-'));
  try {
    const dbPath = path.join(tmpDir, 'test.sqlite');
    const rw = new DatabaseSync(dbPath);
    rw.exec(SCHEMA_SQL);
    rw.prepare("INSERT INTO thread_passports(thread_id, status) VALUES('t_ro', 'needs_reply')").run();
    rw.close();

    const ro = new DatabaseSync(dbPath, { readOnly: true });
    assert.equal(migrateV1ToV2(ro), false);
    assert.equal(migrateBatch2(ro), false);
    assert.deepEqual(rollbackReq01AutoPassportMigration(ro), {
      ok: true,
      readonly: false,
      restored: 0,
      skipped: 0,
    });
    ro.close();

    // Если БД уже мигрирована и имеет backup-строку, rollback на { readOnly: true } также безопасно возвращает readonly: true
    const rw2 = new DatabaseSync(dbPath);
    migrate(rw2);
    rw2.close();
    const ro2 = new DatabaseSync(dbPath, { readOnly: true });
    assert.deepEqual(rollbackReq01AutoPassportMigration(ro2), {
      ok: false,
      readonly: true,
      restored: 0,
      skipped: 0,
    });
    ro2.close();
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('req01 auto-passport: бэкапит legacy needs_reply с sha256, не трогает ручные', () => {
  const db = makeLegacyV2PreBatch2Db();
  // Сначала создаём таблицы batch2 без запуска авто-миграции (эмулируем пред-состояние для audit)
  db.exec(`
    CREATE TABLE IF NOT EXISTS reply_state_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL,
      action TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'system',
      prev_needs_reply INTEGER,
      next_needs_reply INTEGER,
      prev_answered_at INTEGER,
      next_answered_at INTEGER,
      source TEXT NOT NULL DEFAULT 'recompute',
      revision INTEGER NOT NULL DEFAULT 1,
      detail_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
  `);

  db.prepare("INSERT INTO thread_passports(thread_id, status, title_source, updated_at) VALUES(?,?,?,?)")
    .run('t_auto', 'needs_reply', 'auto', 1000);
  db.prepare("INSERT INTO thread_passports(thread_id, status, title_source, updated_at) VALUES(?,?,?,?)")
    .run('t_manual_reopen', 'needs_reply', 'manual', 1001);
  db.prepare("INSERT INTO thread_passports(thread_id, status, title_source, updated_at) VALUES(?,?,?,?)")
    .run('t_manual_status', 'needs_reply', 'manual', 1002);
  db.prepare("INSERT INTO thread_passports(thread_id, status, title_source, updated_at) VALUES(?,?,?,?)")
    .run('t_other', 'answered', 'auto', 1003);

  db.prepare("INSERT INTO reply_state_audit(thread_id, action, actor, created_at) VALUES(?,?,?,?)")
    .run('t_manual_reopen', 'manual_reopen', 'user', 1010);
  db.prepare("INSERT INTO reply_state_audit(thread_id, action, actor, created_at) VALUES(?,?,?,?)")
    .run('t_manual_status', 'manual_passport_status', 'user', 1011);

  assert.equal(migrateV1ToV2(db), true);

  const getStatus = (id) => db.prepare('SELECT status FROM thread_passports WHERE thread_id = ?').get(id).status;
  assert.equal(getStatus('t_auto'), 'legacy_auto');
  assert.equal(getStatus('t_manual_reopen'), 'needs_reply');
  assert.equal(getStatus('t_manual_status'), 'needs_reply');
  assert.equal(getStatus('t_other'), 'answered');

  const backups = db.prepare('SELECT * FROM thread_passports_req01_backup').all();
  assert.equal(backups.length, 1);
  assert.equal(backups[0].thread_id, 't_auto');
  assert.equal(backups[0].status, 'needs_reply');
  assert.equal(backups[0].migration_revision, 1);
  assert.match(backups[0].row_sha256, /^[a-f0-9]{64}$/);

  // Повторный migrate не трогает новый ручной needs_reply
  db.prepare("INSERT INTO thread_passports(thread_id, status, updated_at) VALUES('t_new_manual', 'needs_reply', 2000)").run();
  assert.equal(migrateBatch2(db), true);
  assert.equal(getStatus('t_new_manual'), 'needs_reply');
});

test('req01 rollback: восстанавливает неизменённые и сохраняет новые пользовательские изменения', () => {
  const db = openMemoryDatabase();
  db.prepare("INSERT INTO thread_passports(thread_id, status, title_source, updated_at) VALUES(?,?,?,?)")
    .run('t_restore', 'needs_reply', 'auto', 1000);
  db.prepare("INSERT INTO thread_passports(thread_id, status, title_source, updated_at) VALUES(?,?,?,?)")
    .run('t_rev2', 'needs_reply', 'auto', 1000);
  db.prepare("INSERT INTO thread_passports(thread_id, status, title_source, updated_at) VALUES(?,?,?,?)")
    .run('t_audit_after', 'needs_reply', 'auto', 1000);

  const { backedUp } = migrateReq01AutoPassport(db, { now: 5000 });
  assert.equal(backedUp, 3);

  // t_rev2 получил новое состояние пользователя (revision > 1)
  db.prepare("INSERT INTO thread_reply_state(thread_id, needs_reply, revision, updated_at) VALUES('t_rev2', 0, 2, 6000)").run();
  // t_audit_after получил ручной audit после backed_up_at=5000
  db.prepare("INSERT INTO reply_state_audit(thread_id, action, actor, created_at) VALUES('t_audit_after', 'manual_ack', 'user', 6001)").run();

  const res = rollbackReq01AutoPassportMigration(db);
  assert.deepEqual(res, { ok: true, readonly: false, restored: 1, skipped: 2 });

  const getStatus = (id) => db.prepare('SELECT status FROM thread_passports WHERE thread_id = ?').get(id).status;
  assert.equal(getStatus('t_restore'), 'needs_reply');
  assert.equal(getStatus('t_rev2'), 'legacy_auto');
  assert.equal(getStatus('t_audit_after'), 'legacy_auto');
});
