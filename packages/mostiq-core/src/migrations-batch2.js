// Batch-2 additive schema (REQ-01..REQ-06) и обратимая миграция legacy auto-passport.
import { createHash } from 'node:crypto';

export const BATCH2_SCHEMA_VERSION = '2.1';

const BATCH2_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS post_mentions (
  post_id TEXT NOT NULL, user_id TEXT NOT NULL, thread_id TEXT NOT NULL,
  channel_id TEXT NOT NULL DEFAULT '', create_at INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'text', PRIMARY KEY (post_id, user_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_post_mentions_user_thread ON post_mentions(user_id, thread_id, create_at, post_id);

CREATE TABLE IF NOT EXISTS thread_reply_state (
  thread_id TEXT PRIMARY KEY, channel_id TEXT NOT NULL DEFAULT '',
  needs_reply INTEGER NOT NULL DEFAULT 0, reason TEXT NOT NULL DEFAULT '',
  my_last_create_at INTEGER NOT NULL DEFAULT 0, my_last_post_id TEXT NOT NULL DEFAULT '',
  trigger_create_at INTEGER NOT NULL DEFAULT 0, trigger_post_id TEXT NOT NULL DEFAULT '',
  answered_at INTEGER NOT NULL DEFAULT 0, answered_event_key TEXT NOT NULL DEFAULT '',
  manual_reopen INTEGER NOT NULL DEFAULT 0, reopen_create_at INTEGER NOT NULL DEFAULT 0,
  reopen_post_id TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'recompute',
  revision INTEGER NOT NULL DEFAULT 1, activity_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_trs_keyset ON thread_reply_state(needs_reply, activity_at DESC, thread_id DESC);

CREATE TABLE IF NOT EXISTS reply_state_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, thread_id TEXT NOT NULL, action TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'system', prev_needs_reply INTEGER, next_needs_reply INTEGER,
  prev_answered_at INTEGER, next_answered_at INTEGER, source TEXT NOT NULL DEFAULT 'recompute',
  revision INTEGER NOT NULL DEFAULT 1, detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rsa_thread ON reply_state_audit(thread_id, id DESC);

CREATE TABLE IF NOT EXISTS thread_passports_req01_backup (
  thread_id TEXT PRIMARY KEY, status TEXT NOT NULL, title_source TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0, migration_revision INTEGER NOT NULL DEFAULT 1,
  row_sha256 TEXT NOT NULL DEFAULT '', backed_up_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS index_channel_cursor (
  channel_id TEXT PRIMARY KEY, team_id TEXT NOT NULL DEFAULT '', phase TEXT NOT NULL DEFAULT 'idle',
  newest_before TEXT NOT NULL DEFAULT '', next_before TEXT NOT NULL DEFAULT '',
  newest_create_at INTEGER NOT NULL DEFAULT 0, newest_post_id TEXT NOT NULL DEFAULT '',
  oldest_create_at INTEGER NOT NULL DEFAULT 0, last_page_hash TEXT NOT NULL DEFAULT '',
  stagnant_runs INTEGER NOT NULL DEFAULT 0, pages_in_run INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1, last_error_code TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS index_runs (
  id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, finished_at INTEGER NOT NULL DEFAULT 0,
  phase TEXT NOT NULL DEFAULT 'idle', pages_fetched INTEGER NOT NULL DEFAULT 0,
  posts_upserted INTEGER NOT NULL DEFAULT 0, rss_bytes INTEGER NOT NULL DEFAULT 0,
  error_code TEXT NOT NULL DEFAULT '', detail_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS chat_sessions (
  session_id TEXT PRIMARY KEY, scope_kind TEXT NOT NULL, scope_id TEXT NOT NULL,
  channel_id TEXT NOT NULL DEFAULT '', generation INTEGER NOT NULL DEFAULT 1,
  compacted_through_seq INTEGER NOT NULL DEFAULT 0, summary_text TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(scope_kind, scope_id)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1, seq INTEGER NOT NULL, role TEXT NOT NULL,
  content TEXT NOT NULL, tool_calls_json TEXT NOT NULL DEFAULT '[]',
  tool_results_json TEXT NOT NULL DEFAULT '[]', tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_msg_keyset ON chat_messages(session_id, generation, seq, id);

CREATE TABLE IF NOT EXISTS chat_compactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, generation INTEGER NOT NULL,
  compacted_through_seq INTEGER NOT NULL, summary_text TEXT NOT NULL, created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mm_crt_threads (
  thread_id TEXT PRIMARY KEY, team_id TEXT NOT NULL DEFAULT '', channel_id TEXT NOT NULL DEFAULT '',
  root_post_id TEXT NOT NULL DEFAULT '', reply_count INTEGER NOT NULL DEFAULT 0,
  is_following INTEGER NOT NULL DEFAULT 0, last_reply_at INTEGER NOT NULL DEFAULT 0,
  last_post_at INTEGER NOT NULL DEFAULT 0, activity_at INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0, unread_replies INTEGER NOT NULL DEFAULT 0,
  unread_mentions INTEGER NOT NULL DEFAULT 0, projection_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_crt_activity ON mm_crt_threads(is_following, reply_count, activity_at DESC, thread_id DESC);

CREATE TABLE IF NOT EXISTS crt_page_snapshot (
  snapshot_id TEXT NOT NULL, pos INTEGER NOT NULL, query_hash TEXT NOT NULL,
  thread_id TEXT NOT NULL, activity_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  PRIMARY KEY (snapshot_id, pos)
);
CREATE INDEX IF NOT EXISTS idx_crt_snap_exp ON crt_page_snapshot(expires_at);
`;

const POSTS_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS posts_thread_key_idx ON posts(thread_id, create_at, id);
CREATE INDEX IF NOT EXISTS posts_channel_key_idx ON posts(channel_id, create_at, id);
`;

export function isDatabaseReadOnly(db) {
  try {
    const q = db.prepare('PRAGMA query_only').get();
    if (q && q.query_only) return true;
    const ws = db.prepare('PRAGMA writable_schema').get();
    if (ws && Number(ws.writable_schema) < 0) return true;
    return false;
  } catch {
    return false;
  }
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function readMetaFlag(db, key) {
  if (!hasTable(db, 'meta')) return null;
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

function writeMetaFlag(db, key, value) {
  if (!hasTable(db, 'meta')) return;
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value));
}

function computePassportSha256(row) {
  const payload = JSON.stringify({
    thread_id: row.thread_id,
    status: row.status,
    title_source: row.title_source || '',
    updated_at: Number(row.updated_at || 0),
  });
  return createHash('sha256').update(payload).digest('hex');
}

export function migrateReq01AutoPassport(db, { now = Date.now() } = {}) {
  if (!hasTable(db, 'thread_passports')) return { backedUp: 0 };
  const rows = db.prepare(`
    SELECT tp.thread_id, tp.status, tp.title_source, tp.updated_at
    FROM thread_passports tp
    WHERE tp.status = 'needs_reply'
      AND NOT EXISTS (
        SELECT 1 FROM reply_state_audit rsa
        WHERE rsa.thread_id = tp.thread_id AND rsa.action IN ('manual_reopen', 'manual_passport_status')
      )
  `).all();
  const insertBackup = db.prepare(`
    INSERT OR IGNORE INTO thread_passports_req01_backup
      (thread_id, status, title_source, updated_at, migration_revision, row_sha256, backed_up_at)
    VALUES (?, ?, ?, ?, 1, ?, ?)
  `);
  const markLegacy = db.prepare("UPDATE thread_passports SET status = 'legacy_auto' WHERE thread_id = ? AND status = 'needs_reply'");
  let backedUp = 0;
  for (const row of rows) {
    const sha = computePassportSha256(row);
    insertBackup.run(row.thread_id, row.status, row.title_source || '', Number(row.updated_at || 0), sha, now);
    if (markLegacy.run(row.thread_id).changes > 0) backedUp += 1;
  }
  writeMetaFlag(db, 'req01_auto_passport_migrated', '1');
  return { backedUp };
}

export function applyBatch2Migrations(db, { now = Date.now() } = {}) {
  db.exec(BATCH2_TABLES_SQL);
  if (hasTable(db, 'posts')) db.exec(POSTS_INDEXES_SQL);
  if (readMetaFlag(db, 'req01_auto_passport_migrated') !== '1') {
    migrateReq01AutoPassport(db, { now });
  }
  writeMetaFlag(db, 'batch2_schema_version', BATCH2_SCHEMA_VERSION);
}

export function migrateBatch2(db, opts = {}) {
  if (isDatabaseReadOnly(db)) return false;
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (err) {
    if (/readonly/i.test(String(err?.message))) return false;
    throw err;
  }
  try {
    applyBatch2Migrations(db, opts);
    db.exec('COMMIT');
    return true;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    if (/readonly/i.test(String(err?.message))) return false;
    throw err;
  }
}

export function rollbackReq01AutoPassportMigration(db) {
  if (isDatabaseReadOnly(db)) return { ok: false, readonly: true, restored: 0, skipped: 0 };
  try {
    db.exec('BEGIN IMMEDIATE');
  } catch (err) {
    if (/readonly/i.test(String(err?.message))) return { ok: false, readonly: true, restored: 0, skipped: 0 };
    throw err;
  }
  try {
    if (!hasTable(db, 'thread_passports_req01_backup')) {
      db.exec('COMMIT');
      return { ok: true, readonly: false, restored: 0, skipped: 0 };
    }
    const backups = db.prepare('SELECT * FROM thread_passports_req01_backup').all();
    const checkState = db.prepare('SELECT 1 AS ok FROM thread_reply_state WHERE thread_id = ? AND revision > ? LIMIT 1');
    const checkAudit = db.prepare(`
      SELECT 1 AS ok FROM reply_state_audit
      WHERE thread_id = ? AND created_at > ?
        AND (actor <> 'system' OR action IN ('manual_reopen', 'manual_passport_status'))
      LIMIT 1
    `);
    const restoreStmt = db.prepare("UPDATE thread_passports SET status = ? WHERE thread_id = ? AND status = 'legacy_auto'");
    let restored = 0;
    let skipped = 0;
    for (const b of backups) {
      if (checkState.get(b.thread_id, b.migration_revision) || checkAudit.get(b.thread_id, b.backed_up_at)) {
        skipped += 1;
        continue;
      }
      if (restoreStmt.run(b.status, b.thread_id).changes > 0) restored += 1;
    }
    db.exec('COMMIT');
    return { ok: true, readonly: false, restored, skipped };
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    if (/readonly/i.test(String(err?.message))) return { ok: false, readonly: true, restored: 0, skipped: 0 };
    throw err;
  }
}
