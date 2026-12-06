// SQLite-хранилище квантованных Int8-векторов и быстрый scan-поиск (< 60 мс на 60k векторов).
import { withTransaction } from './db.js';
import { cosineInt8, DEFAULT_EMBEDDING_MODEL } from './embeddings-client.js';
import { applySemanticSchema } from './schema-semantic.js';
import { str, num } from './util.js';

const ensSet = new WeakSet();

export function ensureSemanticSchema(db) {
  if (ensSet.has(db)) return;
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='semantic_vectors'").get();
  if (!has) applySemanticSchema(db);
  ensSet.add(db);
}

export function upsertSemanticVectorsBatch(db, items = []) {
  if (!items.length) return 0;
  ensureSemanticSchema(db);
  const stmt = db.prepare(`
    INSERT INTO semantic_vectors (entity_id, chunk_no, model, channel_id, last_post_at, dims, scale, vec, content_hash, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(model, entity_id, chunk_no) DO UPDATE SET
      channel_id = excluded.channel_id,
      last_post_at = excluded.last_post_at,
      dims = excluded.dims,
      scale = excluded.scale,
      vec = excluded.vec,
      content_hash = excluded.content_hash,
      updated_at = excluded.updated_at
  `);
  for (const it of items) {
    stmt.run(
      str(it.entity_id),
      num(it.chunk_no, 0),
      str(it.model, DEFAULT_EMBEDDING_MODEL),
      str(it.channel_id),
      num(it.last_post_at),
      num(it.dims),
      Number(it.scale),
      it.vec,
      str(it.content_hash),
      num(it.updated_at, Date.now()),
    );
  }
  return items.length;
}

export function markSemanticDirty(db, entityIds = [], now = Date.now()) {
  ensureSemanticSchema(db);
  const ids = [...new Set((Array.isArray(entityIds) ? entityIds : [entityIds]).map((x) => str(x).trim()).filter(Boolean))];
  if (!ids.length) return 0;
  const stmt = db.prepare(`
    INSERT INTO semantic_dirty (entity_id, marked_at) VALUES (?, ?)
    ON CONFLICT(entity_id) DO UPDATE SET marked_at = excluded.marked_at
  `);
  for (const id of ids) stmt.run(id, num(now, Date.now()));
  return ids.length;
}

export function clearSemanticDirty(db, entityIds = []) {
  ensureSemanticSchema(db);
  const ids = [...new Set(entityIds.map((x) => str(x).trim()).filter(Boolean))];
  if (!ids.length) return;
  const placeholders = ids.map(() => '?').join(',');
  db.prepare(`DELETE FROM semantic_dirty WHERE entity_id IN (${placeholders})`).run(...ids);
}

export function countSemanticVectors(db, model = DEFAULT_EMBEDDING_MODEL) {
  ensureSemanticSchema(db);
  return num(db.prepare('SELECT COUNT(DISTINCT entity_id) AS n FROM semantic_vectors WHERE model = ?').get(str(model))?.n);
}

export function getSemanticIndexState(db, model = DEFAULT_EMBEDDING_MODEL) {
  ensureSemanticSchema(db);
  const row = db.prepare('SELECT * FROM semantic_index_state WHERE model = ?').get(str(model));
  return row ? {
    model: row.model,
    dims: num(row.dims),
    total: num(row.total),
    done: num(row.done),
    cursor: num(row.cursor),
    status: str(row.status, 'idle'),
    last_error: row.last_error ?? null,
    updated_at: num(row.updated_at),
  } : {
    model: str(model), dims: 0, total: 0, done: 0, cursor: 0, status: 'idle', last_error: null, updated_at: 0,
  };
}

export function setSemanticIndexState(db, patch = {}) {
  ensureSemanticSchema(db);
  const model = str(patch.model, DEFAULT_EMBEDDING_MODEL);
  const cur = getSemanticIndexState(db, model);
  const next = {
    model,
    dims: patch.dims !== undefined ? num(patch.dims) : cur.dims,
    total: patch.total !== undefined ? num(patch.total) : cur.total,
    done: patch.done !== undefined ? num(patch.done) : cur.done,
    cursor: patch.cursor !== undefined ? num(patch.cursor) : cur.cursor,
    status: patch.status !== undefined ? str(patch.status, 'idle') : cur.status,
    last_error: patch.last_error !== undefined ? patch.last_error : cur.last_error,
    updated_at: patch.updated_at !== undefined ? num(patch.updated_at) : Date.now(),
  };
  db.prepare(`
    INSERT INTO semantic_index_state (model, dims, total, done, cursor, status, last_error, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(model) DO UPDATE SET
      dims = excluded.dims, total = excluded.total, done = excluded.done, cursor = excluded.cursor,
      status = excluded.status, last_error = excluded.last_error, updated_at = excluded.updated_at
  `).run(next.model, next.dims, next.total, next.done, next.cursor, next.status, next.last_error, next.updated_at);
  return next;
}

export function deleteSemanticVectorsForModel(db, model = DEFAULT_EMBEDDING_MODEL) {
  ensureSemanticSchema(db);
  return withTransaction(db, () => {
    db.prepare('DELETE FROM semantic_vectors WHERE model = ?').run(str(model));
    db.prepare('DELETE FROM semantic_dirty').run();
    return setSemanticIndexState(db, { model, done: 0, cursor: 0, status: 'indexing', last_error: null, updated_at: Date.now() });
  });
}

/** Быстрый top-K косинусный скан (newest-first, Int8) с дедупликацией по entity_id. */
export function searchSemanticVectors(db, {
  model = DEFAULT_EMBEDDING_MODEL, queryFloatNorm, channelId = null, limit = 30, maxScan = 60_000, minScore = 0.05,
} = {}) {
  ensureSemanticSchema(db);
  if (!queryFloatNorm || !queryFloatNorm.length) return [];
  const rows = db.prepare(`
    SELECT entity_id, channel_id, last_post_at, dims, scale, vec
    FROM semantic_vectors
    WHERE model = ? AND (? IS NULL OR channel_id = ?)
    ORDER BY last_post_at DESC
    LIMIT ?
  `).all(str(model), channelId, channelId, num(maxScan, 60_000));

  const bestByEntity = new Map();
  for (const row of rows) {
    if (num(row.dims) !== queryFloatNorm.length) continue;
    const score = cosineInt8(queryFloatNorm, row.vec, Number(row.scale));
    if (score < minScore) continue;
    const prev = bestByEntity.get(row.entity_id);
    if (!prev || score > prev.score) {
      bestByEntity.set(row.entity_id, {
        entity_id: row.entity_id,
        score,
        channel_id: row.channel_id,
        last_post_at: num(row.last_post_at),
      });
    }
  }
  return [...bestByEntity.values()]
    .sort((a, b) => b.score - a.score || b.last_post_at - a.last_post_at)
    .slice(0, Math.max(1, num(limit, 30)));
}
