// Миграция v1 -> v2: идемпотентна, выполняется в одной транзакции (на RO-БД пропускается).
// Весь SQL — статические литералы (ALTER не параметризуется, поэтому полные строки перечислены явно).
import { applyBatch2Migrations, isDatabaseReadOnly } from './migrations-batch2.js';

const COLUMN_MIGRATIONS = [
  ['channels', 'notify_enabled', 'ALTER TABLE channels ADD COLUMN notify_enabled INTEGER NOT NULL DEFAULT 1'],
  ['channels', 'sound_enabled', 'ALTER TABLE channels ADD COLUMN sound_enabled INTEGER NOT NULL DEFAULT 0'],
  ['channels', 'is_alert', 'ALTER TABLE channels ADD COLUMN is_alert INTEGER NOT NULL DEFAULT 0'],
  ['channels', 'alert_source', "ALTER TABLE channels ADD COLUMN alert_source TEXT NOT NULL DEFAULT 'default'"],
  ['thread_passports', 'tags_json', "ALTER TABLE thread_passports ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'"],
  ['thread_passports', 'points_json', "ALTER TABLE thread_passports ADD COLUMN points_json TEXT NOT NULL DEFAULT '[]'"],
  ['thread_passports', 'manual_fields_json', "ALTER TABLE thread_passports ADD COLUMN manual_fields_json TEXT NOT NULL DEFAULT '[]'"],
  ['thread_passports', 'last_enriched_post_seq', 'ALTER TABLE thread_passports ADD COLUMN last_enriched_post_seq INTEGER NOT NULL DEFAULT 0'],
  ['thread_passports', 'overview', "ALTER TABLE thread_passports ADD COLUMN overview TEXT NOT NULL DEFAULT ''"],
  ['thread_passports', 'summary_posts_limit', 'ALTER TABLE thread_passports ADD COLUMN summary_posts_limit INTEGER NOT NULL DEFAULT 20'],
  ['notification_events', 'decision_json', "ALTER TABLE notification_events ADD COLUMN decision_json TEXT NOT NULL DEFAULT '{}'"],
  ['users', 'is_bot', 'ALTER TABLE users ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0'],
];

const V2_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS search_visited (
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  thread_id TEXT NOT NULL DEFAULT '',
  last_query TEXT NOT NULL DEFAULT '',
  visited_at INTEGER NOT NULL,
  visit_count INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (target_type, target_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_search_visited_at ON search_visited(visited_at DESC);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS channel_categories (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'custom',
  sort_order INTEGER NOT NULL DEFAULT 0,
  collapsed INTEGER NOT NULL DEFAULT 0,
  channel_ids_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS channel_stats (
  channel_id TEXT PRIMARY KEY,
  threads_count INTEGER NOT NULL DEFAULT 0,
  unread_threads INTEGER NOT NULL DEFAULT 0,
  unread_count INTEGER NOT NULL DEFAULT 0,
  last_post_at INTEGER NOT NULL DEFAULT 0
);

CREATE TRIGGER IF NOT EXISTS trg_threads_stats_ins AFTER INSERT ON threads BEGIN
  INSERT INTO channel_stats(channel_id, threads_count, unread_threads, unread_count, last_post_at)
  VALUES (
    NEW.channel_id, 1,
    CASE WHEN NEW.unread_count > 0 THEN 1 ELSE 0 END,
    MAX(0, NEW.unread_count),
    COALESCE(NEW.last_post_at, 0)
  )
  ON CONFLICT(channel_id) DO UPDATE SET
    threads_count = threads_count + 1,
    unread_threads = unread_threads + CASE WHEN NEW.unread_count > 0 THEN 1 ELSE 0 END,
    unread_count = unread_count + MAX(0, NEW.unread_count),
    last_post_at = MAX(last_post_at, COALESCE(NEW.last_post_at, 0));
END;

CREATE TRIGGER IF NOT EXISTS trg_threads_stats_upd AFTER UPDATE OF channel_id, unread_count, last_post_at ON threads BEGIN
  INSERT INTO channel_stats(channel_id, threads_count, unread_threads, unread_count, last_post_at)
  SELECT OLD.channel_id, COUNT(*), COALESCE(SUM(CASE WHEN unread_count > 0 THEN 1 ELSE 0 END), 0),
         COALESCE(SUM(MAX(0, unread_count)), 0), COALESCE(MAX(last_post_at), 0)
  FROM threads WHERE channel_id = OLD.channel_id
  ON CONFLICT(channel_id) DO UPDATE SET
    threads_count = excluded.threads_count, unread_threads = excluded.unread_threads,
    unread_count = excluded.unread_count, last_post_at = excluded.last_post_at;
  INSERT INTO channel_stats(channel_id, threads_count, unread_threads, unread_count, last_post_at)
  SELECT NEW.channel_id, COUNT(*), COALESCE(SUM(CASE WHEN unread_count > 0 THEN 1 ELSE 0 END), 0),
         COALESCE(SUM(MAX(0, unread_count)), 0), COALESCE(MAX(last_post_at), 0)
  FROM threads WHERE channel_id = NEW.channel_id
  ON CONFLICT(channel_id) DO UPDATE SET
    threads_count = excluded.threads_count, unread_threads = excluded.unread_threads,
    unread_count = excluded.unread_count, last_post_at = excluded.last_post_at;
END;

CREATE TRIGGER IF NOT EXISTS trg_threads_stats_del AFTER DELETE ON threads BEGIN
  INSERT INTO channel_stats(channel_id, threads_count, unread_threads, unread_count, last_post_at)
  SELECT OLD.channel_id, COUNT(*), COALESCE(SUM(CASE WHEN unread_count > 0 THEN 1 ELSE 0 END), 0),
         COALESCE(SUM(MAX(0, unread_count)), 0), COALESCE(MAX(last_post_at), 0)
  FROM threads WHERE channel_id = OLD.channel_id
  ON CONFLICT(channel_id) DO UPDATE SET
    threads_count = excluded.threads_count, unread_threads = excluded.unread_threads,
    unread_count = excluded.unread_count, last_post_at = excluded.last_post_at;
END;
`;

function hasColumn(db, table, column) {
  const row = db.prepare('SELECT 1 AS ok FROM pragma_table_info(?) WHERE name = ?').get(table, column);
  return row !== undefined;
}

function addMissingColumns(db) {
  for (const [table, column, sql] of COLUMN_MIGRATIONS) {
    if (!hasColumn(db, table, column)) db.exec(sql);
  }
}

function backfillDecisions(db) {
  db.prepare("UPDATE notification_events SET decision_json = '{}' WHERE decision_json IS NULL").run();
}

// Идемпотентный пересчёт устаревших threads.last_post_at по локальным posts (индекс posts_thread_time).
// Повторные запуски дают 0 изменённых строк; channel_stats синхронизируется триггером trg_threads_stats_upd.
export function backfillThreadLastPostAt(db) {
  db.prepare(`
    UPDATE threads
    SET last_post_at = MAX(last_post_at, COALESCE((SELECT MAX(create_at) FROM posts WHERE posts.thread_id = threads.id), 0))
    WHERE COALESCE((SELECT MAX(create_at) FROM posts WHERE posts.thread_id = threads.id), 0) > last_post_at
  `).run();
}

export function backfillChannelStats(db) {
  const hasRows = db.prepare('SELECT 1 AS ok FROM channel_stats LIMIT 1').get();
  if (hasRows) return;
  db.exec(`
    INSERT OR REPLACE INTO channel_stats(channel_id, threads_count, unread_threads, unread_count, last_post_at)
    SELECT channel_id, COUNT(*), COALESCE(SUM(CASE WHEN unread_count > 0 THEN 1 ELSE 0 END), 0),
           COALESCE(SUM(MAX(0, unread_count)), 0), COALESCE(MAX(last_post_at), 0)
    FROM threads WHERE channel_id <> '' GROUP BY channel_id;
  `);
}

// UX-v11 REQ-03: keyset-индекс общей ленты (create_at DESC, id DESC); идемпотентно, только если есть таблица posts.
export function ensureGlobalFeedIndex(db) {
  if (!db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='posts'").get()) return;
  db.exec('CREATE INDEX IF NOT EXISTS posts_time_id_idx ON posts(create_at DESC, id DESC)');
  db.exec('CREATE INDEX IF NOT EXISTS posts_user_time_id_idx ON posts(user_id, create_at DESC, id DESC)');
}

function writeVersion(db, version) {
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('schema_version', String(version));
}

export function migrateV1ToV2(db, version = '2') {
  if (isDatabaseReadOnly(db)) return false;
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (err) {
    if (/readonly/i.test(String(err?.message))) return false;
    throw err;
  }
  try {
    addMissingColumns(db);
    db.exec(V2_TABLES_SQL);
    backfillDecisions(db);
    backfillThreadLastPostAt(db);
    backfillChannelStats(db);
    applyBatch2Migrations(db);
    ensureGlobalFeedIndex(db);
    writeVersion(db, version);
    db.exec('COMMIT');
    return true;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    if (/readonly/i.test(String(err?.message))) return false;
    throw err;
  }
}
