// Миграция v1 -> v2: идемпотентна, выполняется в одной транзакции.
// Весь SQL — статические литералы (ALTER не параметризуется, поэтому полные строки перечислены явно).

// [таблица, колонка, полный ALTER]
const COLUMN_MIGRATIONS = [
  ['channels', 'notify_enabled', 'ALTER TABLE channels ADD COLUMN notify_enabled INTEGER NOT NULL DEFAULT 1'],
  ['channels', 'sound_enabled', 'ALTER TABLE channels ADD COLUMN sound_enabled INTEGER NOT NULL DEFAULT 0'],
  ['channels', 'is_alert', 'ALTER TABLE channels ADD COLUMN is_alert INTEGER NOT NULL DEFAULT 0'],
  // alert_source: 'default' | 'manual' | 'mask'
  ['channels', 'alert_source', "ALTER TABLE channels ADD COLUMN alert_source TEXT NOT NULL DEFAULT 'default'"],
  ['thread_passports', 'tags_json', "ALTER TABLE thread_passports ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'"],
  ['thread_passports', 'points_json', "ALTER TABLE thread_passports ADD COLUMN points_json TEXT NOT NULL DEFAULT '[]'"],
  ['thread_passports', 'manual_fields_json', "ALTER TABLE thread_passports ADD COLUMN manual_fields_json TEXT NOT NULL DEFAULT '[]'"],
  ['thread_passports', 'last_enriched_post_seq', 'ALTER TABLE thread_passports ADD COLUMN last_enriched_post_seq INTEGER NOT NULL DEFAULT 0'],
  ['notification_events', 'decision_json', "ALTER TABLE notification_events ADD COLUMN decision_json TEXT NOT NULL DEFAULT '{}'"],
];

// app_settings НИКОГДА не хранит секреты/токены (api_key, token, bearer): это проверяет setSetting в db.js.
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

// В v1 decision_json был nullable без default: приводим старые строки к '{}'.
function backfillDecisions(db) {
  db.prepare("UPDATE notification_events SET decision_json = '{}' WHERE decision_json IS NULL").run();
}

function writeVersion(db, version) {
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run('schema_version', String(version));
}

export function migrateV1ToV2(db, version = '2') {
  db.exec('BEGIN IMMEDIATE');
  try {
    addMissingColumns(db);
    db.exec(V2_TABLES_SQL);
    backfillDecisions(db);
    writeVersion(db, version);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
