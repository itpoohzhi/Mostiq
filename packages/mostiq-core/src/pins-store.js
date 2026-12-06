// Порядок закрепления хранится только в ui_pins.
import { fail } from './util.js';

function validate(entityType, entityId) {
  if (!['channel', 'thread'].includes(entityType)) throw fail(400, 'INVALID_PIN_TYPE', 'Неизвестный тип закрепления');
  if (entityId !== undefined && (typeof entityId !== 'string' || !entityId.trim())) throw fail(400, 'INVALID_PIN_ID', 'Обязателен entityId');
}
const hasPins = (db) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ui_pins'").get());
export function listPins(db, { entityType, scopeKey = '' } = {}) {
  if (entityType !== undefined) validate(entityType);
  if (!hasPins(db)) return [];
  return db.prepare(`SELECT entity_type AS entityType, entity_id AS entityId, pinned_at AS pinnedAt
    FROM ui_pins WHERE scope_key = ? ${entityType === undefined ? '' : 'AND entity_type = ?'}
    ORDER BY pinned_at ASC, entity_id ASC, entity_type ASC`).all(...(entityType === undefined ? [scopeKey] : [scopeKey, entityType])).map((row) => ({ ...row }));
}
export function getPinsMap(db, entityType, scopeKey = '') {
  return new Map(listPins(db, { entityType, scopeKey }).map((p) => [p.entityId, p.pinnedAt]));
}
export function pinEntity(db, { entityType, entityId, scopeKey = '', now = Date.now() } = {}) {
  validate(entityType, entityId ?? null);
  const id = entityId.trim();
  const exists = entityType === 'channel'
    ? db.prepare('SELECT 1 FROM channels WHERE id = ?').get(id)
    : db.prepare("SELECT 1 FROM threads WHERE id = ? UNION ALL SELECT 1 FROM posts WHERE id = ? AND (thread_id = id OR thread_id = '') LIMIT 1").get(id, id);
  if (!exists) throw fail(404, 'PIN_TARGET_NOT_FOUND', 'Цель закрепления не найдена');
  const changed = db.prepare('INSERT OR IGNORE INTO ui_pins (scope_key, entity_type, entity_id, pinned_at) VALUES (?, ?, ?, ?)').run(scopeKey, entityType, id, now).changes > 0;
  const pinnedAt = db.prepare('SELECT pinned_at FROM ui_pins WHERE scope_key = ? AND entity_type = ? AND entity_id = ?').get(scopeKey, entityType, id).pinned_at;
  return { ok: true, pinned: true, entityType, entityId: id, pinnedAt, changed };
}
export function unpinEntity(db, { entityType, entityId, scopeKey = '' } = {}) {
  validate(entityType, entityId ?? null);
  const id = entityId.trim();
  const changed = db.prepare('DELETE FROM ui_pins WHERE scope_key = ? AND entity_type = ? AND entity_id = ?').run(scopeKey, entityType, id).changes > 0;
  return { ok: true, pinned: false, entityType, entityId: id, changed };
}
const rowId = (row) => String(row.id ?? row.thread_id ?? '');
export function comparePinnedFirst(a, b, fallbackCompare = () => 0) {
  const ap = a.ui_pinned === true || a.isPinned === true, bp = b.ui_pinned === true || b.isPinned === true;
  if (ap !== bp) return ap ? -1 : 1;
  if (ap) return (a.ui_pinned_at ?? a.pinned_at ?? a.pinnedAt ?? 0) - (b.ui_pinned_at ?? b.pinned_at ?? b.pinnedAt ?? 0) || (rowId(a) < rowId(b) ? -1 : rowId(a) > rowId(b) ? 1 : 0);
  return fallbackCompare(a, b);
}
export function decorateWithPins(rows, pinsMap) {
  return rows.map((r) => ({ ...r, ui_pinned: pinsMap.has(rowId(r)), ui_pinned_at: pinsMap.get(rowId(r)) ?? null }));
}
export function sortWithPins(rows, pinsMap, fallbackCompare = () => 0) {
  return decorateWithPins(rows, pinsMap).sort((a, b) => comparePinnedFirst(a, b, fallbackCompare));
}
// Совместимость с минимальными и read-only архивами без новой таблицы.
export function pinsJoin(db, entityType = 'thread', idSql = 't.id') {
  const table = hasPins(db) ? 'ui_pins' : '(SELECT NULL AS pinned_at, NULL AS entity_id, NULL AS entity_type, NULL AS scope_key)';
  return ` LEFT JOIN ${table} up ON up.entity_id = ${idSql} AND up.entity_type = '${entityType}' AND up.scope_key = ''`;
}
export const PIN_SELECT = 'up.pinned_at AS ui_pinned_at, (up.pinned_at IS NOT NULL) AS ui_pinned';
export const PIN_ORDER = '(up.pinned_at IS NULL) ASC, up.pinned_at ASC, up.entity_id ASC';
// Курсор учитывает обе части порядка: закрепления, затем обычную хронологию.
export function queryThreadPinPage(db, { joinSql = '', whereSql = '1 = 1', args = [], afterTs = null, afterId = '', limit = 200, offset = 0, selectSql = '' } = {}) {
  let cursor = '';
  const values = [...args];
  if (afterTs !== null && afterTs !== undefined) {
    const at = getPinsMap(db, 'thread').get(afterId);
    cursor = at === undefined
      ? ' AND up.pinned_at IS NULL AND (t.last_post_at < ? OR (t.last_post_at = ? AND t.id < ?))'
      : ' AND (up.pinned_at IS NULL OR up.pinned_at > ? OR (up.pinned_at = ? AND t.id > ?))';
    values.push(at ?? afterTs, at ?? afterTs, afterId);
  }
  const rows = db.prepare(`SELECT t.*, ${PIN_SELECT}${selectSql} FROM threads t${joinSql}${pinsJoin(db)}
    WHERE ${whereSql}${cursor} ORDER BY ${PIN_ORDER}, t.last_post_at DESC, t.id DESC LIMIT ? OFFSET ?`).all(...values, limit, offset);
  return rows.map((r) => ({ ...r, ui_pinned: Boolean(r.ui_pinned) }));
}
