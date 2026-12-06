// Миграция v4 (UX-v18, REQ-04): posts_fts 1:1 (rowid = posts.seq) на триггерах, retry/incremental-колонки курсора.
// Быстрая часть (<100 мс): DDL + shadow-таблица + триггеры. Тяжёлое копирование на больших БД делает Worker (fts-repair.js).
// DML таблиц index_channel_cursor/index_runs принадлежит indexer.js (single-writer): восстановление курсоров — там же.
import {
  copyChunk, createFtsTriggers, createShadowFts, finalizeSwap, ftsRowCount,
  readRepairState, scalar, tableExists, triggersTarget,
} from './fts-repair.js';

export const SCHEMA_V4_VERSION = '4.0';
export const INLINE_REBUILD_MAX = 5000;

const CURSOR_COLUMNS = [
  ['last_error_at', 'INTEGER'],
  ['retry_count', 'INTEGER NOT NULL DEFAULT 0'],
  ['incremental_since', 'INTEGER'],
  ['incremental_next_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['next_retry_at', 'INTEGER NOT NULL DEFAULT 0'],
  ['consecutive_failures', 'INTEGER NOT NULL DEFAULT 0'],
];

// Идемпотентно: вызывается и из migrate() (если таблица курсора уже есть), и из createIndexerService().
export function addCursorColumns(db) {
  if (!tableExists(db, 'index_channel_cursor')) return false;
  const have = new Set(db.prepare('PRAGMA table_info(index_channel_cursor)').all().map((c) => c.name));
  for (const [col, ddl] of CURSOR_COLUMNS) {
    if (!have.has(col)) db.exec(`ALTER TABLE index_channel_cursor ADD COLUMN ${col} ${ddl}`);
  }
  return true;
}

export function applySchemaV4(db) {
  if (!tableExists(db, 'posts')) return SCHEMA_V4_VERSION;
  addCursorColumns(db);
  db.exec(`CREATE TABLE IF NOT EXISTS fts_repair_state(
    id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0,
    copied INTEGER NOT NULL DEFAULT 0, rows_before INTEGER, rows_after INTEGER,
    vacuumed_at INTEGER, started_at INTEGER, updated_at INTEGER, finished_at INTEGER)`);
  db.exec(`CREATE TABLE IF NOT EXISTS user_hydrate_miss(
    user_id TEXT PRIMARY KEY, tried_at INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 1)`);
  const hasOld = tableExists(db, 'posts_fts');
  const state = readRepairState(db);
  if (state?.phase === 'done' && hasOld) {
    if (!triggersTarget(db, 'posts_fts')) createFtsTriggers(db, 'posts_fts');
    return SCHEMA_V4_VERSION;
  }
  if (!state) {
    const now = Date.now();
    db.prepare("INSERT OR IGNORE INTO fts_repair_state(id,phase,rows_before,started_at,updated_at) VALUES(1,'pending',?,?,?)")
      .run(hasOld ? ftsRowCount(db) : 0, now, now);
  }
  if (!hasOld) createShadowFts(db, 'posts_fts');
  createShadowFts(db, 'posts_fts_v4');
  if (!triggersTarget(db, 'posts_fts_v4')) createFtsTriggers(db, 'posts_fts_v4');
  if (scalar(db, 'SELECT count(*) AS n FROM posts') <= INLINE_REBUILD_MAX) {
    try {
      copyChunk(db, 'posts_fts_v4', 0, INLINE_REBUILD_MAX * 2);
      finalizeSwap(db);
    } catch { /* останется pending: Worker повторит копирование и swap */ }
  }
  return SCHEMA_V4_VERSION;
}
