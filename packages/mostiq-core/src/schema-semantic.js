// Аддитивная схема семантического индекса Int8-векторов (UX-v21 REQ-07). Не затрагивает полнотекстовые таблицы.

export const SEMANTIC_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS semantic_vectors (
  entity_id    TEXT NOT NULL,
  chunk_no     INTEGER NOT NULL DEFAULT 0,
  model        TEXT NOT NULL,
  channel_id   TEXT NOT NULL DEFAULT '',
  last_post_at INTEGER NOT NULL DEFAULT 0,
  dims         INTEGER NOT NULL,
  scale        REAL NOT NULL,
  vec          BLOB NOT NULL,
  content_hash TEXT NOT NULL,
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (model, entity_id, chunk_no)
);
CREATE INDEX IF NOT EXISTS ix_semvec_recent
  ON semantic_vectors (model, last_post_at DESC);

CREATE TABLE IF NOT EXISTS semantic_index_state (
  model       TEXT PRIMARY KEY,
  dims        INTEGER NOT NULL DEFAULT 0,
  total       INTEGER NOT NULL DEFAULT 0,
  done        INTEGER NOT NULL DEFAULT 0,
  cursor      INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'idle',
  last_error  TEXT,
  updated_at  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS semantic_dirty (
  entity_id TEXT PRIMARY KEY,
  marked_at INTEGER NOT NULL
);
`;

export function applySemanticSchema(db) {
  db.exec(SEMANTIC_SCHEMA_SQL);
}
