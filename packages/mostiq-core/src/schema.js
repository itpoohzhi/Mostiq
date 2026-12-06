// DDL локальной рабочей БД (Node.js v26, node:sqlite). Внешних зависимостей нет.
// SCHEMA_SQL — базовый DDL (v1); колонки и таблицы v2 добавляет migrations.js (идемпотентно).
import { migrateV1ToV2 } from './migrations.js';
import { applySchemaV3 } from './schema-v3.js';
import { applySchemaV4 } from './schema-v4.js';
import { applyLocalReadAt } from './schema-local-read-at.js';
import { applyPinsSchema } from './schema-pins.js';
import { applyTodoSchema } from './schema-todo.js';
import { applySemanticSchema } from './schema-semantic.js';

export const SCHEMA_VERSION = '3';

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL DEFAULT '',
  first_name TEXT NOT NULL DEFAULT '',
  last_name TEXT NOT NULL DEFAULT '',
  nickname TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  is_me INTEGER NOT NULL DEFAULT 0,
  is_bot INTEGER NOT NULL DEFAULT 0,
  raw_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  update_at INTEGER NOT NULL DEFAULT 0,
  icon_kind TEXT NOT NULL DEFAULT 'monogram',
  icon_monogram TEXT NOT NULL DEFAULT '',
  icon_path TEXT NOT NULL DEFAULT '',
  unread_count INTEGER NOT NULL DEFAULT 0,
  unread_threads INTEGER NOT NULL DEFAULT 0,
  channels_count INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  last_synced_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'O',
  name TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  resolved_display_name TEXT NOT NULL DEFAULT '',
  peer_user_id TEXT,
  is_muted INTEGER NOT NULL DEFAULT 0,
  raw_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS channels_team ON channels(team_id);

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL DEFAULT '',
  root_post_id TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  reply_count INTEGER NOT NULL DEFAULT 0,
  participants_json TEXT NOT NULL DEFAULT '[]',
  first_post_at INTEGER NOT NULL DEFAULT 0,
  last_post_at INTEGER NOT NULL DEFAULT 0,
  unread_count INTEGER NOT NULL DEFAULT 0,
  mentions_count INTEGER NOT NULL DEFAULT 0,
  is_following INTEGER NOT NULL DEFAULT 0,
  explicit_follow INTEGER NOT NULL DEFAULT 0,
  explicit_unfollow INTEGER NOT NULL DEFAULT 0,
  raw_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS threads_last_post_at ON threads(last_post_at DESC);
CREATE INDEX IF NOT EXISTS threads_channel ON threads(channel_id);

CREATE TABLE IF NOT EXISTS posts (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  thread_id TEXT NOT NULL,
  channel_id TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  create_at INTEGER NOT NULL DEFAULT 0,
  update_at INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  message_lower TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT '',
  props_json TEXT NOT NULL DEFAULT '{}',
  file_ids_json TEXT NOT NULL DEFAULT '[]',
  is_burst INTEGER NOT NULL DEFAULT 0,
  burst_id TEXT,
  raw_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS posts_thread_time ON posts(thread_id, create_at, seq);
CREATE INDEX IF NOT EXISTS posts_time ON posts(create_at DESC);
CREATE INDEX IF NOT EXISTS posts_time_id_idx ON posts(create_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS posts_user_time_id_idx ON posts(user_id, create_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS posts_burst ON posts(burst_id);

CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(
  post_id UNINDEXED,
  thread_id UNINDEXED,
  message_lower,
  tokenize='trigram'
);

CREATE TABLE IF NOT EXISTS thread_passports (
  thread_id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  title_locked INTEGER NOT NULL DEFAULT 0,
  title_source TEXT NOT NULL DEFAULT 'auto',
  gist TEXT NOT NULL DEFAULT '',
  pain_points_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'new',
  decisions_json TEXT NOT NULL DEFAULT '[]',
  next_steps_json TEXT NOT NULL DEFAULT '[]',
  llm_model TEXT NOT NULL DEFAULT '',
  enriched_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS mute_rules (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('thread','user_in_channel','user_global','channel')),
  thread_id TEXT,
  channel_id TEXT,
  user_id TEXT,
  unmute_override INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS mute_rules_scope ON mute_rules(scope, active);

CREATE TABLE IF NOT EXISTS triage_state (
  thread_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'inbox',
  snooze_until INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS notification_events (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL DEFAULT '',
  channel_id TEXT NOT NULL DEFAULT '',
  post_id TEXT NOT NULL DEFAULT '',
  user_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'reply',
  payload_json TEXT NOT NULL DEFAULT '{}',
  sound INTEGER NOT NULL DEFAULT 0,
  suppressed INTEGER NOT NULL DEFAULT 0,
  decision_json TEXT,
  debounce_key TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT 0,
  acted_at INTEGER NOT NULL DEFAULT 0,
  action TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS notification_debounce ON notification_events(debounce_key, created_at DESC);
CREATE INDEX IF NOT EXISTS notification_thread ON notification_events(thread_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rule_audit_log (
  id TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  rule_id TEXT NOT NULL DEFAULT '',
  before_json TEXT,
  after_json TEXT,
  actor TEXT NOT NULL DEFAULT 'user',
  created_at INTEGER NOT NULL DEFAULT 0,
  undone INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS rule_audit_time ON rule_audit_log(created_at DESC);
`;

export function migrate(db) {
  db.exec(SCHEMA_SQL);
  migrateV1ToV2(db, SCHEMA_VERSION);
  applySchemaV3(db);
  const threadColumns = new Set(db.prepare('PRAGMA table_info(threads)').all().map((column) => column.name));
  if (!threadColumns.has('explicit_follow')) {
    db.exec('ALTER TABLE threads ADD COLUMN explicit_follow INTEGER NOT NULL DEFAULT 0');
  }
  if (!threadColumns.has('explicit_unfollow')) {
    db.exec('ALTER TABLE threads ADD COLUMN explicit_unfollow INTEGER NOT NULL DEFAULT 0');
  }
  applySchemaV4(db); // posts_fts 1:1 на триггерах (UX-v18 REQ-04)
  applyLocalReadAt(db); // local_read_at + разовый backfill (UX-v19 REQ-05)
  applyPinsSchema(db);
  applyTodoSchema(db); // todo_items + миграция pinned (UX-v21 REQ-05)
  applySemanticSchema(db); // semantic_vectors + state + dirty (UX-v21 REQ-07)
  return SCHEMA_VERSION;
}
