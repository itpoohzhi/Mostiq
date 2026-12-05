// Домен индексатора: единственный сериализованный SQLite writer и lifecycle worker.
import { buildIndexProgress, SIX_MONTHS_MS } from './indexer-progress.js';
export { SIX_MONTHS_MS };
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { withTransaction, getMeta } from './db.js';
import { applyBatch2Migrations } from './migrations-batch2.js';
import { applySchemaV3 } from './schema-v3.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import { readSecretFile } from './secret-store.js';
import { upsertMmPostsBatch } from './mm-post-upsert.js';
import { extractPostMentions, recomputeThreadReplyState } from './reply-state-projector.js';
import { fail, str, num, clampInt } from './util.js';
export const WRITE_PRIORITY = Object.freeze({
  USER: 0, REALTIME: 1, CRT: 2, CHAT: 3, BACKFILL: 4, MAINTENANCE: 5,
});
export const DEFAULT_INDEXER_BUDGETS = Object.freeze({
  cutoffMs: SIX_MONTHS_MS, maxPagesPerCycle: 8, perPage: 60, softCapMs: 45_000,
  pacingMs: 120, overlapMs: 6 * 3600 * 1000,
});
const CYCLE_MS = 5 * 60 * 1000;
const hasTable = (db, name) => Boolean(db.prepare(
  "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?",).get(name));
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
function writeCursor(db, patch, now) {
  const c = { ...patch, channel_id: str(patch.channel_id) };
  db.prepare(`INSERT INTO index_channel_cursor(
    channel_id,team_id,phase,newest_before,next_before,newest_create_at,newest_post_id,
    oldest_create_at,last_page_hash,stagnant_runs,pages_in_run,revision,last_error_code,
    next_retry_at,consecutive_failures,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?) ON CONFLICT(channel_id) DO UPDATE SET
    phase=excluded.phase,newest_before=excluded.newest_before,next_before=excluded.next_before,
    newest_create_at=excluded.newest_create_at,newest_post_id=excluded.newest_post_id,
    oldest_create_at=excluded.oldest_create_at,last_page_hash=excluded.last_page_hash,
    stagnant_runs=excluded.stagnant_runs,pages_in_run=excluded.pages_in_run,
    revision=index_channel_cursor.revision+1,last_error_code=excluded.last_error_code,
    next_retry_at=excluded.next_retry_at,consecutive_failures=excluded.consecutive_failures,updated_at=excluded.updated_at`)
    .run(c.channel_id, str(c.team_id), str(c.phase, 'idle'), str(c.newest_before), str(c.next_before),
      num(c.newest_create_at), str(c.newest_post_id), num(c.oldest_create_at), str(c.last_page_hash),
      num(c.stagnant_runs), num(c.pages_in_run), str(c.last_error_code),
      num(c.next_retry_at), num(c.consecutive_failures), now);
}
export function commitIndexerPage(db, page, { now = Date.now() } = {}) {
  const posts = Array.isArray(page.posts) ? page.posts : [];
  if (posts.length > 60) throw fail(400, 'INDEXER_PAGE_TOO_LARGE', 'Backfill страница ограничена 60 постами');
  const patch = page.cursorPatch;
  if (!patch?.channel_id) throw fail(400, 'INDEXER_CURSOR_REQUIRED', 'Нет channel cursor');
  return withTransaction(db, () => {
    const summary = upsertMmPostsBatch(db, posts, { incrementUnread: false, now });
    const meId = str(getMeta(db, 'me_user_id'));
    const meUsername = meId ? str(db.prepare('SELECT username FROM users WHERE id = ?').get(meId)?.username) : '';
    if (meId) for (const post of posts) extractPostMentions(db, post, meId, meUsername);
    for (const threadId of summary.touched_thread_ids) {
      recomputeThreadReplyState(db, threadId, { meId, meUsername, now, source: 'import' });
    }
    writeCursor(db, patch, now);
    return { ...summary, cursor: patch, checkpointAt: now };
  });
}
export function createIndexerService({
  db, dataDir = '', workerPath = fileURLToPath(new URL('./indexer-worker.js', import.meta.url)),
  fetchImpl = globalThis.fetch, now = Date.now, writer = createSerializedWriter(),
  budgets = {}, cycleMs = CYCLE_MS, resolveRun = null, emit = null,
} = {}) {
  if (!db) throw new TypeError('db is required');
  applyBatch2Migrations(db, { now: now() });
  applySchemaV3(db);
  const existingEnabled = db.prepare('SELECT 1 AS present FROM app_settings WHERE key = ?').get('indexer_enabled');
  if (!existingEnabled) setAppSetting(db, 'indexer_enabled', true, now());
  let emitter = typeof emit === 'function' ? emit : null;
  const state = { current_channel: '', cutoff_at: 0, cycle_started_at: 0, phase: 'idle', worker_rss_bytes: 0, pages: 0, last_checkpoint_at: 0, last_error_code: '', failed_channels: [] };
  const effectiveCutoffMs = clampInt(budgets.cutoffMs, 0, Number.MAX_SAFE_INTEGER, DEFAULT_INDEXER_BUDGETS.cutoffMs);
  const resolveCutoffAt = () => state.cutoff_at > 0 ? state.cutoff_at
    : effectiveCutoffMs > 0 ? Math.max(0, now() - effectiveCutoffMs) : 0;
  const channelLabel = (channelId) => {
    const row = db.prepare('SELECT display_name, resolved_display_name, name FROM channels WHERE id = ?').get(str(channelId));
    return str(row?.resolved_display_name) || str(row?.display_name) || str(row?.name) || str(channelId);
  };
  const getProgress = () => buildIndexProgress(db, state, resolveCutoffAt());
  const emitProgress = () => { if (typeof emitter === 'function') emitter('index.progress', getProgress()); };
  const setEmitter = (fn) => { emitter = typeof fn === 'function' ? fn : null; };
  const clearProgress = () => { state.current_channel = ''; emitProgress(); };
  let worker = null;
  let activeRun = null;
  let timer = null;
  let startTimer = null;
  let stopping = false;
  let generation = 0;
  const enabled = () => getAppSetting(db, 'indexer_enabled', true) === true;
  const channels = () => db.prepare(`SELECT c.id AS channel_id,c.team_id,COALESCE(x.phase,'idle') AS phase,
    COALESCE(x.newest_before,'') AS newest_before,COALESCE(x.next_before,'') AS next_before,
    COALESCE(x.newest_create_at,0) AS newest_create_at,COALESCE(x.newest_post_id,'') AS newest_post_id,
    COALESCE(x.oldest_create_at,0) AS oldest_create_at,COALESCE(x.last_page_hash,'') AS last_page_hash,
    COALESCE(x.stagnant_runs,0) AS stagnant_runs,COALESCE(x.pages_in_run,0) AS pages_in_run,
    COALESCE(x.next_retry_at,0) AS next_retry_at,COALESCE(x.consecutive_failures,0) AS consecutive_failures,
    COALESCE(x.updated_at,0) AS updated_at FROM channels c
    LEFT JOIN index_channel_cursor x ON x.channel_id=c.id
    WHERE COALESCE(x.next_retry_at, 0) <= ?
    ORDER BY COALESCE(x.next_retry_at, 0) ASC, c.id`).all(now());
  const commitPage = (msg) => writer.enqueueWrite(WRITE_PRIORITY.BACKFILL, async () => {
    const result = commitIndexerPage(db, msg, { now: now() });
    state.pages += 1; state.worker_rss_bytes = num(msg.rssBytes);
    state.last_checkpoint_at = result.checkpointAt; state.last_error_code = '';
    state.current_channel = channelLabel(msg.channelId || msg.cursorPatch?.channel_id);
    if (num(msg.cutoffAt) > 0) state.cutoff_at = num(msg.cutoffAt);
    emitProgress();
    return result;
  });
  const spawn = () => {
    const instance = new Worker(workerPath);
    instance.unref();
    const workerGeneration = ++generation;
    instance.on('message', async (msg) => {
      if (workerGeneration !== generation && msg.type !== 'page_committed') return;
      if (msg.type === 'commit_page' && activeRun) {
        try {
          const ack = await commitPage(msg);
          if (!activeRun || activeRun.worker !== instance) return;
          instance.postMessage({ type: 'page_committed', ack: msg.ack, ok: true, inserted: ack.inserted });
        } catch (err) {
          state.last_error_code = str(err.code, 'COMMIT_FAILED');
          instance.postMessage({ type: 'page_committed', ack: msg.ack, ok: false, code: state.last_error_code });
        }
      } else if (msg.type === 'rss_budget_exceeded') {
        state.worker_rss_bytes = num(msg.rssBytes); state.last_error_code = 'RSS_BUDGET_EXCEEDED';
        instance.postMessage({ type: 'stop' });
      } else if (msg.type === 'cycle_error') {
        state.last_error_code = str(msg.code, 'WORKER_ERROR');
        if (activeRun?.worker === instance) {
          const run = activeRun;
          activeRun = null; state.phase = 'degraded';
          run.reject(fail(502, state.last_error_code, str(msg.message, 'Ошибка фоновой индексации')));
        }
        clearProgress();
      } else if (msg.type === 'cycle_done' && activeRun?.worker === instance) {
        const run = activeRun;
        activeRun = null;
        state.failed_channels = Array.isArray(msg.failed_channels) ? msg.failed_channels : [];
        const degradedCount = num(db.prepare("SELECT COUNT(*) AS n FROM index_channel_cursor WHERE phase = 'degraded'").get()?.n);
        if (msg.session_required) {
          state.phase = 'degraded';
          state.last_error_code = 'MM_SESSION_REQUIRED';
        } else if (num(msg.pagesFetched) === 0 && state.failed_channels.length > 0 && msg.results?.length === state.failed_channels.length) {
          state.phase = 'degraded';
          state.last_error_code = str(state.failed_channels[0]?.code, 'MM_API_ERROR');
        } else if (num(msg.pagesFetched) === 0 && (msg.results?.length ?? 0) === 0 && degradedCount > 0) {
          state.phase = 'degraded';
          if (!state.last_error_code) {
            state.last_error_code = str(db.prepare("SELECT last_error_code FROM index_channel_cursor WHERE phase = 'degraded' ORDER BY updated_at DESC LIMIT 1").get()?.last_error_code, 'MM_API_ERROR');
          }
        } else {
          state.phase = 'idle';
          if (degradedCount === 0 && state.failed_channels.length === 0) state.last_error_code = '';
        }
        clearProgress(); run.resolve(msg);
      }
    });
    instance.on('error', (err) => {
      state.last_error_code = str(err.code, 'WORKER_ERROR');
      if (activeRun?.worker === instance) { activeRun.reject(err); activeRun = null; state.phase = 'degraded'; }
      clearProgress();
    });
    instance.on('exit', () => {
      if (worker === instance) worker = null;
      if (activeRun?.worker === instance) {
        activeRun.reject(fail(500, 'WORKER_EXITED', 'Worker остановлен; durable cursor сохранён'));
        activeRun = null; state.phase = stopping ? 'stopped' : 'idle';
      }
      clearProgress();
    });
    worker = instance;
    return instance;
  };
  const runCycleNow = async () => {
    if (!enabled() || stopping) return { skipped: true, pages: 0 };
    if (activeRun) return activeRun.promise;
    const context = resolveRun ? await resolveRun({ db, dataDir, fetchImpl }) : {};
    const mmUrl = str(context?.mmUrl || getAppSetting(db, 'mm_url', '')).trim();
    const token = str(context?.token || (dataDir ? readSecretFile(dataDir, 'mm-session-token') : '')).trim();
    if (!resolveRun && (!mmUrl || !token)) {
      state.phase = 'idle'; state.last_error_code = 'MM_SESSION_REQUIRED';
      return { skipped: true, reason: 'MM_SESSION_REQUIRED', pages: 0 };
    }
    state.phase = 'running';
    state.cycle_started_at = now();
    state.cutoff_at = effectiveCutoffMs > 0 ? Math.max(0, now() - effectiveCutoffMs) : 0;
    clearProgress();
    const instance = spawn();
    let resolve; let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    activeRun = { worker: instance, resolve, reject, promise };
    instance.postMessage({ type: 'run_cycle', runId: `index_${now()}`, mmUrl,
      token, cutoffAt: state.cutoff_at, channels: channels(), budgets: { ...DEFAULT_INDEXER_BUDGETS, ...budgets } });
    return promise;
  };
  const start = () => {
    stopping = false;
    if (timer || !enabled()) return;
    if (!startTimer) {
      startTimer = setTimeout(() => {
        startTimer = null;
        if (!stopping && enabled()) runCycleNow().catch((err) => { state.last_error_code = str(err.code, 'CYCLE_FAILED'); });
      }, 50);
      startTimer.unref();
    }
    timer = setInterval(() => { runCycleNow().catch((err) => { state.last_error_code = str(err.code, 'CYCLE_FAILED'); }); }, cycleMs);
    timer.unref();
  };
  const stop = async () => {
    stopping = true;
    if (startTimer) clearTimeout(startTimer);
    startTimer = null;
    if (timer) clearInterval(timer);
    timer = null;
    const instance = worker;
    instance?.postMessage({ type: 'stop' });
    await Promise.race([writer.drain(), new Promise((resolve) => setTimeout(resolve, 2000).unref())]);
    if (instance) {
      await Promise.race([new Promise((resolve) => instance.once('exit', resolve)),
        new Promise((resolve) => setTimeout(resolve, 100).unref())]);
      if (worker === instance) await instance.terminate();
    }
    worker = null; state.phase = 'stopped'; clearProgress();
  };
  const setEnabled = (value) => {
    if (typeof value !== 'boolean') throw fail(400, 'INDEXER_ENABLED_BOOLEAN', 'enabled должен быть boolean');
    setAppSetting(db, 'indexer_enabled', value, now());
    if (!value && activeRun) activeRun.worker.postMessage({ type: 'stop' });
    if (value) start(); else {
      if (startTimer) { clearTimeout(startTimer); startTimer = null; }
      if (timer) { clearInterval(timer); timer = null; }
    }
    return value;
  };
  const getStatus = () => ({ enabled: enabled(), phase: state.phase, worker_rss_bytes: state.worker_rss_bytes,
    pages: state.pages, backlog_channels: channels().filter((c) => c.phase !== 'complete' && c.phase !== 'degraded').length,
    cutoff_at: resolveCutoffAt(), index_progress: getProgress(), failed_channels: state.failed_channels,
    last_checkpoint_at: state.last_checkpoint_at, last_error_code: state.last_error_code });
  return { enqueueWrite: writer.enqueueWrite, commitPage, start, runCycleNow, stop, getStatus, getProgress, setEmitter, setEnabled };
}
