// Фасад индексатора (UX-v18 REQ-04): публичный API сохранён, фоновая работа — в persistent Worker (indexer-supervisor.js).
// Здесь же — единственный владелец DML index_channel_cursor / index_runs (dag-gate single-writer): CURSOR_API.
import path from 'node:path';
import { buildIndexProgress, buildIndexStatusExtras, countChannelPhases, SIX_MONTHS_MS } from './indexer-progress.js';
export { SIX_MONTHS_MS };
import { withTransaction, getMeta, setMeta } from './db.js';
import { applyBatch2Migrations } from './migrations-batch2.js';
import { applySchemaV3 } from './schema-v3.js';
import { addCursorColumns } from './schema-v4.js';
import { readRepairState } from './fts-repair.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import { applyPostsBatch, createDbStore } from './indexer-apply.js';
import { createSupervisor } from './indexer-supervisor.js';
import { createSessionResolver, createBusWaker, applyMainPragmas } from './indexer-boot.js';
import { assertSafeMmOrigin } from './mm-allowlist.js';
import { fail, str, num, clampInt, newId } from './util.js';
export const WRITE_PRIORITY = Object.freeze({
  USER: 0, REALTIME: 1, CRT: 2, CHAT: 3, BACKFILL: 4, MAINTENANCE: 5,
});
export const DEFAULT_INDEXER_BUDGETS = Object.freeze({
  cutoffMs: SIX_MONTHS_MS, maxPagesPerCycle: 8, perPage: 60, softCapMs: 45_000,
  pacingMs: 120, overlapMs: 6 * 3600 * 1000,
});
export function createSerializedWriter({ userQueueLimit = 64, backfillQueueLimit = 2 } = {}) {
  const queues = Array.from({ length: 6 }, () => []);
  let active = false;
  let pendingUser = 0;
  let pendingBackfill = 0;
  const idleWaiters = new Set();
  const notifyIdle = () => {
    if (active || queues.some((q) => q.length)) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  };
  const pump = async () => {
    if (active) return;
    const item = queues.find((q) => q.length)?.shift();
    if (!item) { notifyIdle(); return; }
    active = true;
    if (item.priority === WRITE_PRIORITY.USER) pendingUser -= 1;
    if (item.priority === WRITE_PRIORITY.BACKFILL) pendingBackfill -= 1;
    try { item.resolve(await item.fn()); } catch (err) { item.reject(err); }
    active = false;
    queueMicrotask(pump);
  };
  const enqueueWrite = (priority, fn) => {
    if (typeof fn !== 'function') return Promise.reject(new TypeError('Writer function required'));
    const p = clampInt(priority, 0, 5, WRITE_PRIORITY.BACKFILL);
    if (p === WRITE_PRIORITY.USER && pendingUser >= userQueueLimit) {
      return Promise.reject(fail(429, 'WRITER_QUEUE_FULL', 'Очередь пользовательских записей заполнена'));
    }
    if (p === WRITE_PRIORITY.BACKFILL && pendingBackfill >= backfillQueueLimit) {
      return Promise.reject(fail(429, 'BACKFILL_QUEUE_FULL', 'Backfill ждёт commit предыдущих страниц'));
    }
    return new Promise((resolve, reject) => {
      queues[p].push({ priority: p, fn, resolve, reject });
      if (p === WRITE_PRIORITY.USER) pendingUser += 1;
      if (p === WRITE_PRIORITY.BACKFILL) pendingBackfill += 1;
      queueMicrotask(pump);
    });
  };
  const drain = async () => {
    if (active || queues.some((q) => q.length)) {
      await new Promise((resolve) => { idleWaiters.add(resolve); queueMicrotask(pump); });
    }
  };
  return { enqueueWrite, drain, get pending() { return queues.reduce((n, q) => n + q.length, 0) + Number(active); } };
}

// ---- DML курсоров и запусков (единственный писатель; Worker и миграция вызывают через CURSOR_API) ----
const CURSOR_FIELDS = new Set(['team_id', 'phase', 'newest_before', 'next_before', 'newest_create_at', 'newest_post_id',
  'oldest_create_at', 'last_page_hash', 'stagnant_runs', 'pages_in_run', 'last_error_code', 'last_error_at', 'next_retry_at',
  'consecutive_failures', 'retry_count', 'incremental_since', 'incremental_next_at']);
const MONOTONIC = new Set(['incremental_since', 'newest_create_at']); // якоря никогда не уменьшаются
const PERMANENT_CODES = "('MM_FORBIDDEN','MM_NOT_FOUND','MM_ALLOWLIST_DENIED')";

// Частичное обновление: меняются только переданные поля, остальные курсорные поля сохраняются.
export function patchCursor(db, channelId, fields = {}, now = Date.now()) {
  const cid = str(channelId).trim();
  if (!cid) throw new TypeError('channel_id is required');
  const keys = Object.keys(fields).filter((k) => CURSOR_FIELDS.has(k) && fields[k] !== undefined);
  db.prepare('INSERT OR IGNORE INTO index_channel_cursor(channel_id, team_id, updated_at) VALUES(?,?,?)').run(cid, str(fields.team_id), now);
  const sets = keys.map((k) => (MONOTONIC.has(k) ? `${k} = MAX(COALESCE(${k}, 0), ?)` : `${k} = ?`));
  db.prepare(`UPDATE index_channel_cursor SET ${[...sets, 'revision = revision + 1', 'updated_at = ?'].join(', ')} WHERE channel_id = ?`)
    .run(...keys.map((k) => fields[k]), now, cid);
}
export function ensureCursors(db, channels, now = Date.now()) {
  const stmt = db.prepare("INSERT OR IGNORE INTO index_channel_cursor(channel_id, team_id, phase, updated_at) VALUES(?,?,'idle',?)");
  for (const ch of channels) stmt.run(str(ch.id || ch.channel_id), str(ch.team_id), now);
}
// Ручной Run: сбрасывает backoff degraded и ошибочных complete-каналов — они сразу попадают в очередь.
export function resetDegraded(db, now = Date.now()) {
  db.prepare('UPDATE index_channel_cursor SET next_retry_at = 0, retry_count = 0, updated_at = ? WHERE phase = ? OR next_retry_at > 0')
    .run(now, 'degraded');
  db.prepare("UPDATE index_channel_cursor SET incremental_next_at = 0 WHERE phase = 'complete' AND last_error_code <> ''").run();
}
export function writeRun(db, { id = '', mode = 'backfill', now = Date.now(), pages = 0, posts = 0, errors = 0, finished = false } = {}) {
  const detail = JSON.stringify({ mode, errors });
  if (id) {
    db.prepare('UPDATE index_runs SET finished_at = ?, pages_fetched = ?, posts_upserted = ?, detail_json = ? WHERE id = ?')
      .run(finished ? now : 0, pages, posts, detail, id);
    return id;
  }
  const rid = newId('run');
  db.prepare('INSERT INTO index_runs(id,started_at,finished_at,phase,pages_fetched,posts_upserted,detail_json) VALUES(?,?,?,?,?,?,?)')
    .run(rid, now, finished ? now : 0, mode, pages, posts, detail);
  return rid;
}
// Миграция v4 (однократно): якорь incremental_since и возврат залипших degraded в retryable backfill с сохранением курсора.
export function recoverCursors(db, now = Date.now()) {
  if (getMeta(db, 'indexer_v4_cursors') === '1') return false;
  withTransaction(db, () => {
    db.exec(`UPDATE index_channel_cursor SET incremental_since = COALESCE(incremental_since,
      (SELECT max(p.create_at) FROM posts p WHERE p.channel_id = index_channel_cursor.channel_id)) WHERE incremental_since IS NULL`);
    db.prepare(`UPDATE index_channel_cursor SET phase = 'backfill', retry_count = 0, next_retry_at = 0, consecutive_failures = 0,
      last_error_code = '', last_error_at = NULL, last_page_hash = '', stagnant_runs = 0, revision = revision + 1, updated_at = ?,
      next_before = CASE WHEN last_error_code = 'REPEATED_PAGE_HASH' OR next_before = '' THEN COALESCE(
        (SELECT p.id FROM posts p WHERE p.channel_id = index_channel_cursor.channel_id ORDER BY p.create_at ASC LIMIT 1), '') ELSE next_before END
      WHERE phase = 'degraded' AND last_error_code NOT IN ${PERMANENT_CODES}`).run(now);
  });
  setMeta(db, 'indexer_v4_cursors', '1');
  return true;
}
export const CURSOR_API = Object.freeze({ patchCursor, ensureCursors, resetDegraded, writeRun, recoverCursors });

// Legacy: страница с cursorPatch (тесты и совместимость). Cursor-поля пишутся частично, FTS ведут триггеры v4.
export function commitIndexerPage(db, page, { now = Date.now() } = {}) {
  const posts = Array.isArray(page.posts) ? page.posts : [];
  if (posts.length > 60) throw fail(400, 'INDEXER_PAGE_TOO_LARGE', 'Backfill страница ограничена 60 постами');
  const patch = page.cursorPatch;
  if (!patch?.channel_id) throw fail(400, 'INDEXER_CURSOR_REQUIRED', 'Нет channel cursor');
  return withTransaction(db, () => {
    const summary = applyPostsBatch(db, { posts, now });
    patchCursor(db, patch.channel_id, patch, now);
    return { ...summary, cursor: patch, checkpointAt: now };
  });
}

export function createIndexerService({
  db, dataDir = '', dbFile = null, fetchImpl = globalThis.fetch, now = Date.now, writer = createSerializedWriter(),
  budgets = {}, resolveRun = null, emit = null, workerUrl, supervisorOptions = {},
} = {}) {
  if (!db) throw new TypeError('db is required');
  applyMainPragmas(db);
  applyBatch2Migrations(db, { now: now() });
  applySchemaV3(db);
  addCursorColumns(db);
  if (!db.prepare('SELECT 1 AS present FROM app_settings WHERE key = ?').get('indexer_enabled')) setAppSetting(db, 'indexer_enabled', true, now());
  recoverCursors(db, now());
  let emitter = typeof emit === 'function' ? emit : null;
  const state = { current_channel: '', cutoff_at: 0, cycle_started_at: 0, phase: 'idle', worker_rss_bytes: 0, pages: 0, last_checkpoint_at: 0,
    last_error_code: '', failed_channels: [], extended: false, worker_alive: false, has_session: false, cache: {} };
  const cutoffMs = clampInt(budgets.cutoffMs, 0, Number.MAX_SAFE_INTEGER, DEFAULT_INDEXER_BUDGETS.cutoffMs);
  const resolveCutoffAt = () => state.cutoff_at > 0 ? state.cutoff_at : cutoffMs > 0 ? Math.max(0, now() - cutoffMs) : 0;
  const channelLabel = (id) => {
    const row = db.prepare('SELECT display_name, resolved_display_name, name FROM channels WHERE id = ?').get(str(id));
    return str(row?.resolved_display_name) || str(row?.display_name) || str(row?.name) || str(id);
  };
  const getProgress = () => buildIndexProgress(db, state, resolveCutoffAt());
  const emitProgress = () => { if (typeof emitter === 'function') emitter('index.progress', getProgress()); };
  const setEmitter = (fn) => { emitter = typeof fn === 'function' ? fn : null; };
  const enabled = () => getAppSetting(db, 'indexer_enabled', true) === true;
  let stopping = false;
  let lastEmitAt = 0;
  let lastPhase = '';

  const file = dbFile ?? (typeof db.location === 'function' ? db.location() : null) ?? '';
  const supervisor = createSupervisor({
    db, dbFile: file, resolveSession: createSessionResolver({ db, dataDir, resolveRun, fetchImpl }),
    makeStore: () => createDbStore(db, CURSOR_API, { now }), config: { ...budgets }, now, ...(workerUrl ? { workerUrl } : {}),
    needsWorker: () => Boolean(file) && file !== ':memory:' && (readRepairState(db)?.phase ?? 'done') !== 'done',
    onChange: (kind, payload) => {
      if (stopping) return;
      const w = supervisor.getState();
      Object.assign(state, { phase: w.phase, worker_rss_bytes: w.process_rss_bytes, pages: w.pages, worker_alive: w.worker_alive,
        has_session: w.has_session, last_checkpoint_at: w.last_checkpoint_at || state.last_checkpoint_at,
        last_error_code: w.last_error_code, current_channel: w.current_channel ? channelLabel(w.current_channel) : '' });
      if (kind === 'posts-changed') state.cache = {};
      const t = now();
      if (kind === 'posts-changed' || w.phase !== lastPhase || t - lastEmitAt >= 500) { lastPhase = w.phase; lastEmitAt = t; emitProgress(); }
    },
    ...supervisorOptions,
  });
  const commitPage = (msg) => writer.enqueueWrite(WRITE_PRIORITY.BACKFILL, async () => {
    const result = commitIndexerPage(db, msg, { now: now() });
    state.pages += 1; state.worker_rss_bytes = num(msg.rssBytes);
    state.last_checkpoint_at = result.checkpointAt; state.last_error_code = '';
    state.current_channel = channelLabel(msg.channelId || msg.cursorPatch?.channel_id);
    if (num(msg.cutoffAt) > 0) state.cutoff_at = num(msg.cutoffAt);
    emitProgress();
    return result;
  });
  const wake = (reason = 'manual') => { if (enabled() && !stopping) supervisor.wake(reason); };
  const start = () => {
    stopping = false; state.extended = true;
    if (enabled()) void supervisor.start();
    return supervisor;
  };
  const stop = async () => {
    stopping = true;
    await Promise.race([writer.drain(), new Promise((resolve) => setTimeout(resolve, 2000).unref())]);
    await supervisor.stop();
    state.phase = 'stopped'; state.worker_alive = false; state.current_channel = '';
    emitProgress();
  };
  // Run = немедленный wake Worker-а (сброс backoff degraded делает Worker); цикл не блокируется до конца backfill.
  const runCycleNow = async () => {
    if (!enabled()) return { skipped: true, pages: 0 };
    const session = await createSessionResolver({ db, dataDir, resolveRun, fetchImpl })();
    if (!session) {
      state.phase = 'idle'; state.last_error_code = 'MM_SESSION_REQUIRED';
      return { skipped: true, reason: 'MM_SESSION_REQUIRED', pages: 0 };
    }
    try { assertSafeMmOrigin(session.baseUrl); } catch (err) {
      state.phase = 'degraded'; state.last_error_code = str(err.code, 'MM_ALLOWLIST_DENIED');
      throw fail(502, state.last_error_code, str(err.message, 'Некорректный адрес Mattermost'));
    }
    stopping = false; state.extended = true;
    await supervisor.start();
    supervisor.wake('manual');
    return { skipped: false, woke: true, pages: state.pages };
  };
  const setEnabled = (value) => {
    if (typeof value !== 'boolean') throw fail(400, 'INDEXER_ENABLED_BOOLEAN', 'enabled должен быть boolean');
    setAppSetting(db, 'indexer_enabled', value, now());
    if (value) start(); else void supervisor.stop();
    return value;
  };
  const getStatus = () => {
    const c = countChannelPhases(db);
    const failed = db.prepare("SELECT channel_id, last_error_code AS code FROM index_channel_cursor WHERE phase = 'degraded' LIMIT 20").all();
    const w = supervisor.getState();
    Object.assign(state, { worker_alive: w.worker_alive, has_session: w.has_session, worker_mode: w.worker_mode,
      worker_restarts: w.worker_restarts, worker_heap_bytes: w.worker_heap_bytes });
    state.failed_channels = failed;
    return { enabled: enabled(), phase: state.phase, worker_rss_bytes: state.worker_rss_bytes, pages: state.pages, backlog_channels: c.backfill,
      cutoff_at: resolveCutoffAt(), index_progress: getProgress(), failed_channels: failed, last_checkpoint_at: state.last_checkpoint_at,
      last_error_code: state.last_error_code, ...buildIndexStatusExtras(db, state),
      last_run_id: db.prepare('SELECT id FROM index_runs ORDER BY started_at DESC LIMIT 1').get()?.id ?? null };
  };
  return { enqueueWrite: writer.enqueueWrite, commitPage, start, runCycleNow, stop, getStatus, getProgress, setEmitter, setEnabled,
    wake, onBusEvent: createBusWaker(wake, { now }), supervisor, dbFile: file ? path.resolve(file) : '' };
}
