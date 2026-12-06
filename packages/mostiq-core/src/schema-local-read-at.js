// UX-v19 REQ-05: локальная отметка прочитанного local_read_at (channels/threads/mm_crt_threads), идемпотентно.
// Состояние прочтения живёт только в локальной SQLite — в Mattermost не пишем ничего.
import { getMeta, setMeta } from './db.js';
import { isDatabaseReadOnly } from './migrations-batch2.js';

export const LOCAL_READ_AT_TABLES = ['channels', 'threads', 'mm_crt_threads'];
export const LOCAL_READ_AT_BACKFILL_KEY = 'local_read_at_backfilled_v1';

const hasTable = (db, name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

function addColumnIfMissing(db, table) {
  const cols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  if (!cols.has('local_read_at')) db.exec(`ALTER TABLE ${table} ADD COLUMN local_read_at INTEGER NOT NULL DEFAULT 0`);
}

// Разовый backfill: уже прочитанные строки не «бумерангят» после миграции.
function backfillLocalReadAt(db) {
  db.exec('UPDATE threads SET local_read_at = COALESCE(last_post_at, 0) WHERE unread_count = 0 AND local_read_at = 0');
  if (hasTable(db, 'mm_crt_threads')) {
    db.exec(`UPDATE mm_crt_threads
      SET local_read_at = MAX(COALESCE(last_reply_at, 0), COALESCE(last_post_at, 0), COALESCE(activity_at, 0))
      WHERE unread_replies = 0 AND unread_mentions = 0 AND local_read_at = 0`);
  }
  db.exec(`UPDATE channels
    SET local_read_at = COALESCE((SELECT MAX(t.last_post_at) FROM threads t WHERE t.channel_id = channels.id), 0)
    WHERE local_read_at = 0
      AND NOT EXISTS (SELECT 1 FROM threads t WHERE t.channel_id = channels.id AND t.unread_count > 0)`);
}

export function applyLocalReadAt(db) {
  if (isDatabaseReadOnly(db)) return false;
  db.exec('SAVEPOINT local_read_at_migration');
  try {
    for (const table of LOCAL_READ_AT_TABLES) {
      if (hasTable(db, table)) addColumnIfMissing(db, table);
    }
    if (getMeta(db, LOCAL_READ_AT_BACKFILL_KEY) !== '1') {
      backfillLocalReadAt(db);
      setMeta(db, LOCAL_READ_AT_BACKFILL_KEY, '1');
    }
    db.exec('RELEASE SAVEPOINT local_read_at_migration');
    return true;
  } catch (err) {
    try {
      db.exec('ROLLBACK TO SAVEPOINT local_read_at_migration');
      db.exec('RELEASE SAVEPOINT local_read_at_migration');
    } catch { /* ignore */ }
    throw err;
  }
}
