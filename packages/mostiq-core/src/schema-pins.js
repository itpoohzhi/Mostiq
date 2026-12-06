// Локальные закрепления разделов, независимые от ToDo.
export function applyPinsSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ui_pins (
    scope_key TEXT NOT NULL DEFAULT '',
    entity_type TEXT NOT NULL CHECK(entity_type IN ('channel', 'thread')),
    entity_id TEXT NOT NULL CHECK(length(trim(entity_id)) > 0),
    pinned_at INTEGER NOT NULL,
    PRIMARY KEY (scope_key, entity_type, entity_id)
  );
  CREATE INDEX IF NOT EXISTS idx_ui_pins_order
    ON ui_pins (scope_key, entity_type, pinned_at ASC, entity_id ASC);`);
}
