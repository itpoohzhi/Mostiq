// Идемпотентная миграция v3: таблицы реакций, переопределений уведомлений тредов, threads.last_reply_at и поля retry курсора индексатора.
export const SCHEMA_V3_VERSION = '3.0';

const SCHEMA_V3_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS reactions (
  post_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  emoji_name TEXT NOT NULL,
  create_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, user_id, emoji_name)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_reactions_post ON reactions(post_id, create_at);

CREATE TABLE IF NOT EXISTS thread_notification_overrides (
  thread_id TEXT PRIMARY KEY,
  notify_enabled INTEGER,
  sound_enabled INTEGER,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS posts_channel_key_idx ON posts(channel_id, create_at, id);
`;

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function tableColumns(db, table) {
  if (!hasTable(db, table)) return new Set();
  return new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
}

function addColumnIfMissing(db, table, col, ddl) {
  const cols = tableColumns(db, table);
  if (!cols.size || cols.has(col)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  return true;
}

export function applySchemaV3(db) {
  db.exec(SCHEMA_V3_TABLES_SQL);

  addColumnIfMissing(db, 'threads', 'last_reply_at', 'last_reply_at INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'index_channel_cursor', 'next_retry_at', 'next_retry_at INTEGER NOT NULL DEFAULT 0');
  addColumnIfMissing(db, 'index_channel_cursor', 'consecutive_failures', 'consecutive_failures INTEGER NOT NULL DEFAULT 0');

  if (hasTable(db, 'threads') && hasTable(db, 'posts')) {
    db.exec(`
      UPDATE threads
      SET last_reply_at = COALESCE((
        SELECT MAX(p.create_at)
        FROM posts p
        WHERE p.thread_id = threads.id
          AND p.id <> COALESCE(NULLIF(threads.root_post_id, ''), threads.id)
      ), 0)
      WHERE last_reply_at = 0 AND reply_count > 0
    `);
  }

  return SCHEMA_V3_VERSION;
}
