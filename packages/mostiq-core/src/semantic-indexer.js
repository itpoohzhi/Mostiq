// Фоновый семантический индексатор тредов (UX-v21 REQ-07): батчи по 16 тредов, приоритет dirty + 180 дней.
import { createHash } from 'node:crypto';
import { withTransaction } from './db.js';
import { withBusyRetry } from './db-busy-retry.js';
import { createEmbeddingsClient, DEFAULT_EMBEDDING_MODEL, quantizeInt8 } from './embeddings-client.js';
import { isLoopbackLlmUrl } from './llm-defaults.js';
import { readLlmConfig, readLlmToken } from './llm-settings.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import {
  clearSemanticDirty, countSemanticVectors, ensureSemanticSchema,
  getSemanticIndexState, setSemanticIndexState, upsertSemanticVectorsBatch,
} from './semantic-store.js';
import { str, num, preview } from './util.js';

const SETTING_KEY = 'semantic_index_settings';
const HORIZON_MS = 180 * 24 * 3600 * 1000;
const MAX_DOC_CHARS = 1200;
const DEFAULT_BATCH_SIZE = 16;

export function getSemanticSettings(db) {
  const raw = getAppSetting(db, SETTING_KEY, {}) || {};
  return {
    enabled: raw.enabled !== false,
    paused: Boolean(raw.paused),
    model: str(raw.model, DEFAULT_EMBEDDING_MODEL).trim() || DEFAULT_EMBEDDING_MODEL,
  };
}

export function setSemanticSettings(db, patch = {}, now = Date.now()) {
  const cur = getSemanticSettings(db);
  const next = {
    enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
    paused: patch.paused !== undefined ? Boolean(patch.paused) : cur.paused,
    model: patch.model !== undefined ? (str(patch.model, DEFAULT_EMBEDDING_MODEL).trim() || DEFAULT_EMBEDDING_MODEL) : cur.model,
  };
  setAppSetting(db, SETTING_KEY, next, num(now, Date.now()));
  return next;
}

function countTotalThreads(db) {
  try {
    return num(db.prepare('SELECT COUNT(*) AS n FROM threads').get()?.n);
  } catch { return 0; }
}

export function getSemanticStatus(db) {
  ensureSemanticSchema(db);
  const settings = getSemanticSettings(db);
  const state = getSemanticIndexState(db, settings.model);
  const done = countSemanticVectors(db, settings.model);
  const total = Math.max(done, countTotalThreads(db));
  return {
    enabled: settings.enabled,
    paused: settings.paused,
    status: !settings.enabled ? 'disabled' : (settings.paused ? 'paused' : state.status),
    model: settings.model,
    dims: state.dims,
    done,
    total,
    last_error: state.last_error,
    updated_at: state.updated_at,
  };
}

export function buildThreadDocument(db, thread) {
  const ch = db.prepare('SELECT resolved_display_name, display_name, name FROM channels WHERE id = ?').get(str(thread.channel_id));
  const channelName = str(ch?.resolved_display_name || ch?.display_name || ch?.name || thread.channel_id);
  const passport = db.prepare('SELECT title FROM thread_passports WHERE thread_id = ?').get(thread.id);
  const title = str(passport?.title || thread.title).trim();
  const rootId = str(thread.root_post_id || thread.id);
  const root = db.prepare('SELECT id, message FROM posts WHERE id = ?').get(rootId);
  const replies = db.prepare('SELECT id, message FROM posts WHERE thread_id = ? AND id <> ? ORDER BY create_at DESC, seq DESC LIMIT 4')
    .all(thread.id, rootId).reverse();
  const parts = [`#${channelName}`, title, str(root?.message), ...replies.map((r) => str(r.message))].filter((s) => s.trim());
  const text = parts.join('\n').replace(/\s+/g, ' ').trim().slice(0, MAX_DOC_CHARS);
  const contentHash = createHash('sha256').update(text).digest('hex').slice(0, 16);
  return { text, contentHash };
}

function pickBatchThreads(db, model, batchSize, cutoffAt) {
  const dirtyRows = db.prepare(`
    SELECT t.* FROM semantic_dirty d
    JOIN threads t ON t.id = d.entity_id
    ORDER BY d.marked_at ASC LIMIT ?
  `).all(batchSize);
  const seen = new Set(dirtyRows.map((r) => r.id));
  const remaining = batchSize - dirtyRows.length;
  if (remaining <= 0) return { threads: dirtyRows, dirtyIds: dirtyRows.map((r) => r.id) };

  const freshRows = db.prepare(`
    SELECT t.* FROM threads t
    LEFT JOIN semantic_vectors sv ON sv.entity_id = t.id AND sv.model = ? AND sv.chunk_no = 0
    WHERE sv.entity_id IS NULL
    ORDER BY (t.last_post_at >= ?) DESC, t.last_post_at DESC
    LIMIT ?
  `).all(model, cutoffAt, remaining + seen.size);
  const combined = [...dirtyRows];
  for (const row of freshRows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    combined.push(row);
    if (combined.length >= batchSize) break;
  }
  return { threads: combined, dirtyIds: dirtyRows.map((r) => r.id) };
}

async function resolveEmbedClient(db, opts) {
  if (opts.embedClient) return { client: opts.embedClient, reason: null };
  const cfg = readLlmConfig(db, opts.env || process.env);
  const saved = getAppSetting(db, 'llm_settings', {}) || {};
  if (saved.enabled === false) return { client: null, reason: 'LLM_DISABLED' };
  if (!cfg.base_url) return { client: null, reason: 'LLM_NO_BASE_URL' };
  const token = await readLlmToken({ ...opts, db, dataDir: opts.dataDir || '', env: opts.env || process.env, baseUrl: cfg.base_url });
  if (!token && !isLoopbackLlmUrl(cfg.base_url)) return { client: null, reason: 'LLM_NO_TOKEN' };
  const settings = getSemanticSettings(db);
  return {
    reason: null,
    client: createEmbeddingsClient({
      db, dataDir: opts.dataDir || '', baseUrl: cfg.base_url, apiKey: token, model: settings.model,
      fetchImpl: opts.fetchImpl, lookupImpl: opts.lookupImpl, env: opts.env || process.env,
    }),
  };
}

/** Выполняет один неблокирующий тик фоновой семантической индексации (<= batchSize тредов). */
export async function runSemanticTick(db, opts = {}) {
  if (!db || db.isOpen === false) return { worked: false, processed: 0, status: 'idle' };
  ensureSemanticSchema(db);
  const getNow = typeof opts.now === 'function' ? opts.now : () => num(opts.now, Date.now());
  const ts = getNow();
  const settings = getSemanticSettings(db);
  const model = settings.model;
  const total = countTotalThreads(db);

  if (!settings.enabled || settings.paused) {
    const status = settings.enabled ? 'paused' : 'disabled';
    setSemanticIndexState(db, { model, total, done: countSemanticVectors(db, model), status, updated_at: ts });
    return { worked: false, processed: 0, status };
  }

  const { client, reason } = await resolveEmbedClient(db, opts);
  if (!client) {
    setSemanticIndexState(db, { model, total, done: countSemanticVectors(db, model), status: 'paused', last_error: reason, updated_at: ts });
    return { worked: false, processed: 0, status: 'paused', reason };
  }

  const batchSize = Math.max(1, num(opts.batchSize, DEFAULT_BATCH_SIZE));
  const { threads, dirtyIds } = pickBatchThreads(db, model, batchSize, ts - HORIZON_MS);
  if (!threads.length) {
    const done = countSemanticVectors(db, model);
    setSemanticIndexState(db, { model, total: Math.max(done, total), done, status: 'idle', last_error: null, updated_at: ts });
    return { worked: false, processed: 0, status: 'idle', done, total };
  }

  const existingHashes = new Map();
  if (dirtyIds.length) {
    const ph = dirtyIds.map(() => '?').join(',');
    const rows = db.prepare(`SELECT entity_id, content_hash FROM semantic_vectors WHERE model = ? AND chunk_no = 0 AND entity_id IN (${ph})`).all(model, ...dirtyIds);
    for (const r of rows) existingHashes.set(r.entity_id, r.content_hash);
  }

  const toEmbed = [];
  const skippedIds = [];
  for (const t of threads) {
    const doc = buildThreadDocument(db, t);
    if (!doc.text || existingHashes.get(t.id) === doc.contentHash) {
      skippedIds.push(t.id);
    } else {
      toEmbed.push({ thread: t, ...doc });
    }
  }

  if (!toEmbed.length) {
    withBusyRetry(() => withTransaction(db, () => {
      clearSemanticDirty(db, skippedIds);
      const done = countSemanticVectors(db, model);
      setSemanticIndexState(db, { model, total: Math.max(done, total), done, status: 'idle', last_error: null, updated_at: getNow() });
    }));
    return { worked: true, processed: 0, skipped: skippedIds.length, status: 'idle' };
  }

  try {
    const vecs = await client.embedTexts(toEmbed.map((d) => d.text), { isQuery: false, model, signal: opts.signal });
    const nowAt = getNow();
    const records = toEmbed.map((item, idx) => {
      const q = quantizeInt8(vecs[idx]);
      return {
        entity_id: item.thread.id, chunk_no: 0, model, channel_id: str(item.thread.channel_id),
        last_post_at: num(item.thread.last_post_at), dims: q.dims, scale: q.scale, vec: q.vec,
        content_hash: item.contentHash, updated_at: nowAt,
      };
    });
    const dims = records[0]?.dims || 0;
    let done = 0;
    withBusyRetry(() => withTransaction(db, () => {
      upsertSemanticVectorsBatch(db, records);
      clearSemanticDirty(db, [...toEmbed.map((d) => d.thread.id), ...skippedIds]);
      done = countSemanticVectors(db, model);
      setSemanticIndexState(db, {
        model, dims, total: Math.max(done, total), done,
        status: done >= total ? 'idle' : 'indexing', last_error: null, updated_at: nowAt,
      });
    }));
    return { worked: true, processed: records.length, done, total, status: done >= total ? 'idle' : 'indexing' };
  } catch (err) {
    const msg = str(err?.message || err).slice(0, 180);
    setSemanticIndexState(db, {
      model, total, done: countSemanticVectors(db, model), status: err?.status === 401 ? 'paused' : 'error',
      last_error: msg, updated_at: getNow(),
    });
    return { worked: false, processed: 0, status: 'error', error: msg };
  }
}
