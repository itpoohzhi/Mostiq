// Открытие рабочей БД (только внутри MM_CLIENT_DATA_DIR), транзакции, meta- и settings-хелперы.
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
  const db = new DatabaseSync(file, { allowExtension: false });
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA temp_store = MEMORY');
  db.exec('PRAGMA cache_size = -16384');
  db.exec('PRAGMA busy_timeout = 5000');
  migrate(db);
  return { db, dataDir: dir, file };
}

// Соединение фонового Worker: тот же файл, WAL, busy_timeout=5000, без migrate (схему ведёт main).
// node:sqlite импортируется только здесь (dag-gate sqlite-isolation): bg-worker берёт handle через эту функцию.
export function openWorkerDatabase(file) {
  const db = new DatabaseSync(path.resolve(expandHome(str(file))), { allowExtension: false });
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec('PRAGMA cache_size = -16384');
  db.exec('PRAGMA mmap_size = 0');
  db.exec('PRAGMA wal_autocheckpoint = 1000');
  return db;
}

export function openMemoryDatabase() {
  const db = new DatabaseSync(':memory:', { allowExtension: false });
  migrate(db);
  return db;
}

// Снапшот открываем строго readOnly: физически не можем писать в корпоративные данные.
export function openReadOnlySnapshot(file) {
  return new DatabaseSync(path.resolve(expandHome(str(file))), { readOnly: true, allowExtension: false });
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

// app_settings не хранит секреты: ключи с такими фрагментами отклоняются.
const SECRET_MARKERS = ['token', 'secret', 'password', 'api_key', 'api-key', 'apikey', 'bearer'];

function assertSettingKey(key) {
  const k = str(key).trim();
  if (!k) throw fail(400, 'SETTING_KEY_EMPTY', 'Пустой ключ настройки');
  const low = k.toLowerCase();
  if (SECRET_MARKERS.some((marker) => low.includes(marker))) {
    throw fail(400, 'SETTING_SECRET_FORBIDDEN', `Ключ настройки похож на секрет и не может храниться в app_settings: ${k}`);
  }
  return k;
}

export function getSetting(db, key, fallback = null) {
  const row = db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get(assertSettingKey(key));
  if (!row) return fallback;
  try {
    return JSON.parse(row.value_json);
  } catch {
    return fallback;
  }
}

export function setSetting(db, key, value, { now = Date.now() } = {}) {
  const k = assertSettingKey(key);
  const json = JSON.stringify(value);
  if (json === undefined) throw fail(400, 'SETTING_VALUE_INVALID', `Значение настройки не сериализуется в JSON: ${k}`);
  const at = Number.isFinite(Number(now)) ? Math.trunc(Number(now)) : Date.now();
  db.prepare(`INSERT INTO app_settings(key,value_json,updated_at) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json, updated_at=excluded.updated_at`)
    .run(k, json, at);
  return value;
}
