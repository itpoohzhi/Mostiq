// Подтверждённый объём индекса в окне; оценки общего числа постов не используются.
// Legacy-DTO (state.extended !== true) не меняется. Расширенный (UX-v18): done_channels — ТОЛЬКО phase='complete',
// отдельно degraded_channels, mode backfill|incremental|idle, 100% только при done===total && degraded===0.
import { SIX_MONTHS_MS } from './indexer-worker.js';
import { ftsStatus } from './fts-repair.js';
import { str, num } from './util.js';
export { SIX_MONTHS_MS };
const FTS_CACHE_MS = 30_000;
const safeRead = (db, sql, ...params) => {
  if (!db || db.isOpen === false) return 0;
  try { return num(db.prepare(sql).get(...params)?.n); } catch { return 0; }
};
const hasTable = (db, name) => Boolean(safeRead(db,
  "SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name=?", name));

function cached(state, key, ttl, fn) {
  const bag = state && typeof state === 'object' ? (state.cache ||= {}) : {};
  const hit = bag[key];
  if (hit && Date.now() - hit.at < ttl) return hit.value;
  const value = fn();
  bag[key] = { at: Date.now(), value };
  return value;
}

// Каналы по фазам одним запросом: complete / degraded / backfill (idle + backfill).
export function countChannelPhases(db) {
  const out = { total: 0, done: 0, degraded: 0, backfill: 0 };
  if (!db || db.isOpen === false || !hasTable(db, 'channels')) return out;
  try {
    const rows = hasTable(db, 'index_channel_cursor')
      ? db.prepare(`SELECT COALESCE(x.phase,'idle') AS phase, COUNT(*) AS n FROM channels c
          LEFT JOIN index_channel_cursor x ON x.channel_id = c.id GROUP BY 1`).all()
      : [{ phase: 'idle', n: safeRead(db, 'SELECT COUNT(*) AS n FROM channels') }];
    for (const r of rows) {
      const n = num(r.n);
      out.total += n;
      if (r.phase === 'complete') out.done += n;
      else if (r.phase === 'degraded') out.degraded += n;
      else out.backfill += n;
    }
  } catch { /* закрытая/урезанная БД: нулевые счётчики */ }
  return out;
}

const getMetaNum = (db, key) => {
  try { return num(db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value) || null; } catch { return null; }
};

export function buildIndexStatusExtras(db, state = {}) {
  const c = countChannelPhases(db);
  const fts = cached(state, 'fts', FTS_CACHE_MS, () => { try { return ftsStatus(db); } catch { return { posts_count: 0, fts_rows: 0, fts_sync_ok: true, fts_repair: null }; } });
  const users = cached(state, 'users', FTS_CACHE_MS, () => ({
    hydrated: safeRead(db, 'SELECT COUNT(*) AS n FROM users'),
    missing: safeRead(db, "SELECT COUNT(DISTINCT user_id) AS n FROM posts WHERE user_id <> '' AND user_id NOT IN (SELECT id FROM users)"),
  }));
  const alive = Boolean(state?.worker_alive);
  const mode = c.backfill > 0 ? 'backfill' : (alive && state?.has_session ? 'incremental' : 'idle');
  const raw = c.total > 0 ? Math.floor((100 * c.done) / c.total) : 100;
  const nextAt = safeRead(db, "SELECT MIN(incremental_next_at) AS n FROM index_channel_cursor WHERE phase = 'complete' AND incremental_next_at > 0");
  return {
    mode, total_channels: c.total, done_channels: c.done, backfill_channels: c.backfill, degraded_channels: c.degraded,
    percent: c.total === 0 || (c.done === c.total && c.degraded === 0) ? 100 : Math.min(raw, 99),
    horizon_days: 183, posts_count: fts.posts_count, fts_rows: fts.fts_rows, fts_sync_ok: fts.fts_sync_ok, fts_repair: fts.fts_repair,
    incremental_last_at: getMetaNum(db, 'indexer_incremental_last_at'), incremental_next_at: nextAt || null,
    worker_alive: alive, worker_mode: state?.worker_mode ?? null, worker_restarts: num(state?.worker_restarts),
    worker_heap_bytes: num(state?.worker_heap_bytes), process_rss_bytes: num(state?.worker_rss_bytes),
    hydrated_users: users.hydrated, missing_users: users.missing,
  };
}

export function buildIndexProgress(db, state = {}, cutoffAt = 0) {
  const effectiveCutoff = Math.max(0, num(cutoffAt, num(state?.cutoff_at, 0)));
  const indexedPosts = hasTable(db, 'posts')
    ? safeRead(db, 'SELECT COUNT(*) AS n FROM posts WHERE create_at >= ?', effectiveCutoff) : 0;
  const cycleStartedAt = state?.phase === 'running' ? Math.max(0, num(state?.cycle_started_at, 0)) : 0;
  const extended = state?.extended === true;
  const doneChannels = hasTable(db, 'index_channel_cursor')
    ? (cycleStartedAt > 0
      ? safeRead(db, "SELECT COUNT(*) AS n FROM index_channel_cursor WHERE phase IN ('complete', 'degraded') AND updated_at >= ?", cycleStartedAt)
      : safeRead(db, "SELECT COUNT(*) AS n FROM index_channel_cursor WHERE phase IN ('complete', 'degraded')"))
    : 0;
  const totalChannels = hasTable(db, 'channels')
    ? safeRead(db, 'SELECT COUNT(*) AS n FROM channels') : 0;
  const legacy = {
    active: state?.phase === 'running', phase: str(state?.phase, 'idle'),
    indexed_posts: indexedPosts, total_posts: indexedPosts,
    done_channels: doneChannels, total_channels: totalChannels,
    percent: totalChannels > 0 ? Math.min(100, Math.round((doneChannels / totalChannels) * 100)) : 100,
    cutoff_at: effectiveCutoff, current_channel: state?.phase === 'running' ? str(state?.current_channel) : '',
  };
  if (!extended) return legacy;
  const x = buildIndexStatusExtras(db, state);
  const busy = ['discovery', 'backfill', 'incremental'].includes(str(state?.phase));
  return {
    ...legacy, ...x, active: busy, indexed_posts: indexedPosts, total_posts: indexedPosts,
    current_channel: busy ? str(state?.current_channel) : '',
  };
}
