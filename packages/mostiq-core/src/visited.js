// «Посещённые» результаты поиска (search_visited): upsert со счётчиком, список, очистка, карта по ключам.
import { str, num, clampInt, fail } from './util.js';

const TARGET_TYPES = ['thread', 'post'];

export function visitedKey(type, id) {
  return `${type}:${id}`;
}

function toRow(r) {
  return {
    target_type: str(r.target_type),
    target_id: str(r.target_id),
    thread_id: str(r.thread_id),
    last_query: str(r.last_query),
    visited_at: num(r.visited_at),
    visit_count: num(r.visit_count),
  };
}

function rowStmt(db) {
  return db.prepare(`SELECT target_type, target_id, thread_id, last_query, visited_at, visit_count
    FROM search_visited WHERE target_type = ? AND target_id = ?`);
}

function hasVisitedTable(db) {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'search_visited'").get();
  return row !== undefined;
}

export function markVisited(db, { target_type = 'thread', target_id, thread_id = '', last_query = '', now = Date.now() } = {}) {
  const type = str(target_type);
  const id = str(target_id).trim();
  if (!TARGET_TYPES.includes(type)) throw fail(400, 'VISITED_BAD_TYPE', `target_type должен быть thread|post: ${type}`);
  if (!id) throw fail(400, 'VISITED_BAD_ID', 'Пустой target_id');
  const at = Number.isFinite(Number(now)) ? Math.trunc(Number(now)) : Date.now();
  // Пустые thread_id / last_query не затирают ранее сохранённые значения.
  db.prepare(`INSERT INTO search_visited(target_type, target_id, thread_id, last_query, visited_at, visit_count)
    VALUES(?,?,?,?,?,1)
    ON CONFLICT(target_type, target_id) DO UPDATE SET
      thread_id = CASE WHEN excluded.thread_id <> '' THEN excluded.thread_id ELSE search_visited.thread_id END,
      last_query = CASE WHEN excluded.last_query <> '' THEN excluded.last_query ELSE search_visited.last_query END,
      visited_at = excluded.visited_at,
      visit_count = search_visited.visit_count + 1`)
    .run(type, id, str(thread_id), str(last_query), at);
  return toRow(rowStmt(db).get(type, id));
}

export function listVisited(db, { target_ids = null, limit = 200 } = {}) {
  const max = clampInt(limit, 1, 1000, 200);
  if (Array.isArray(target_ids)) {
    if (!target_ids.length) return [];
    return db.prepare(`SELECT target_type, target_id, thread_id, last_query, visited_at, visit_count
      FROM search_visited
      WHERE target_id IN (SELECT value FROM json_each(?))
      ORDER BY visited_at DESC, target_id LIMIT ?`)
      .all(JSON.stringify(target_ids.map((x) => str(x))), max).map(toRow);
  }
  return db.prepare(`SELECT target_type, target_id, thread_id, last_query, visited_at, visit_count
    FROM search_visited ORDER BY visited_at DESC, target_id LIMIT ?`).all(max).map(toRow);
}

// Без аргументов чистит всё; target_type и/или target_id сужают выборку. Возвращает число удалённых строк.
export function clearVisited(db, { target_type = null, target_id = null } = {}) {
  const type = target_type === null ? null : str(target_type);
  const id = target_id === null ? null : str(target_id);
  const res = db.prepare(`DELETE FROM search_visited
    WHERE (? IS NULL OR target_type = ?) AND (? IS NULL OR target_id = ?)`).run(type, type, id, id);
  return num(res.changes);
}

// keys: ["thread:<id>", "post:<id>", ...] -> Map<"type:id", row>. На старых снапшотах без таблицы — пустая карта.
export function getVisitedMap(db, keys) {
  const map = new Map();
  if (!hasVisitedTable(db)) return map;
  const stmt = rowStmt(db);
  for (const key of new Set(keys || [])) {
    const k = str(key);
    const idx = k.indexOf(':');
    if (idx <= 0) continue;
    const row = stmt.get(k.slice(0, idx), k.slice(idx + 1));
    if (row) map.set(k, toRow(row));
  }
  return map;
}
