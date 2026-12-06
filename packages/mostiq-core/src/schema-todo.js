// Аддитивная схема ToDo (UX-v21 REQ-05) и идемпотентная миграция triage_state.pinned = 1.
import { num } from './util.js';

export const TODO_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS todo_items (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('post','thread')),
  channel_id  TEXT NOT NULL,
  thread_id   TEXT NOT NULL,
  post_id     TEXT,
  note        TEXT,
  source      TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','migrated_pin')),
  created_at  INTEGER NOT NULL,
  done_at     INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_todo_open_target
  ON todo_items (thread_id, IFNULL(post_id, '')) WHERE done_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_todo_open_created
  ON todo_items (done_at, created_at);
`;

/** Создаёт таблицу todo_items и идемпотентно переносит закреплённые треды (triage_state.pinned = 1). */
export function applyTodoSchema(db, { now = Date.now } = {}) {
  db.exec(TODO_SCHEMA_SQL);
  const ts = Math.max(1, num(typeof now === 'function' ? now() : now, Date.now()));
  db.prepare(`
    INSERT OR IGNORE INTO todo_items (id, kind, channel_id, thread_id, post_id, note, source, created_at, done_at)
    SELECT 'pin:' || ts.thread_id, 'thread', COALESCE(t.channel_id, ''), ts.thread_id, NULL, NULL, 'migrated_pin',
      CASE WHEN ts.updated_at > 0 THEN ts.updated_at ELSE ? END, NULL
    FROM triage_state ts
    LEFT JOIN threads t ON t.id = ts.thread_id
    WHERE ts.pinned = 1
      AND NOT EXISTS (
        SELECT 1 FROM todo_items ti
        WHERE ti.thread_id = ts.thread_id AND IFNULL(ti.post_id, '') = '' AND ti.done_at IS NULL
      )
  `).run(ts);
}
