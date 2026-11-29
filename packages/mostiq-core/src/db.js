// Открытие рабочей БД (только внутри MM_CLIENT_DATA_DIR), транзакции, meta-хелперы.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { ensureDataDir, assertWritablePath, expandHome, isDrivePath } from './paths.js';
import { migrate } from './schema.js';
import { str, fail } from './util.js';

export function openDatabase({ dataDir, env = process.env, filename = 'mm-client.sqlite' } = {}) {
  const dir = dataDir ? path.resolve(expandHome(str(dataDir))) : ensureDataDir(env);
  if (isDrivePath(dir)) throw fail(400, 'DRIVE_WRITE_FORBIDDEN', `Каталог БД в Drive: ${dir}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = assertWritablePath(path.join(dir, filename), dir);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA temp_store = MEMORY');
  db.exec('PRAGMA cache_size = -16384');
  db.exec('PRAGMA busy_timeout = 3000');
  migrate(db);
  return { db, dataDir: dir, file };
}

export function openMemoryDatabase() {
  const db = new DatabaseSync(':memory:');
  migrate(db);
  return db;
}

// Снапшот открываем строго readOnly: физически не можем писать в корпоративные данные.
export function openReadOnlySnapshot(file) {
  return new DatabaseSync(path.resolve(expandHome(str(file))), { readOnly: true });
}

export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(str(key));
  return row ? row.value : null;
}

export function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(str(key), str(value));
}
