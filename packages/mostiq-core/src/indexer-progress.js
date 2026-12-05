// Подтверждённый объём индекса в окне; оценки общего числа постов не используются.
import { SIX_MONTHS_MS } from './indexer-worker.js';
import { str, num } from './util.js';
export { SIX_MONTHS_MS };
const safeRead = (db, sql, ...params) => {
  if (!db || db.isOpen === false) return 0;
  try { return num(db.prepare(sql).get(...params)?.n); } catch { return 0; }
};
const hasTable = (db, name) => Boolean(safeRead(db,
  "SELECT 1 AS n FROM sqlite_master WHERE type='table' AND name=?", name));

export function buildIndexProgress(db, state = {}, cutoffAt = 0) {
  const effectiveCutoff = Math.max(0, num(cutoffAt, num(state?.cutoff_at, 0)));
  const indexedPosts = hasTable(db, 'posts')
    ? safeRead(db, 'SELECT COUNT(*) AS n FROM posts WHERE create_at >= ?', effectiveCutoff) : 0;
  const cycleStartedAt = state?.phase === 'running' ? Math.max(0, num(state?.cycle_started_at, 0)) : 0;
  const doneChannels = hasTable(db, 'index_channel_cursor')
    ? (cycleStartedAt > 0
      ? safeRead(db, "SELECT COUNT(*) AS n FROM index_channel_cursor WHERE phase IN ('complete', 'degraded') AND updated_at >= ?", cycleStartedAt)
      : safeRead(db, "SELECT COUNT(*) AS n FROM index_channel_cursor WHERE phase IN ('complete', 'degraded')"))
    : 0;
  const totalChannels = hasTable(db, 'channels')
    ? safeRead(db, 'SELECT COUNT(*) AS n FROM channels') : 0;
  return {
    active: state?.phase === 'running', phase: str(state?.phase, 'idle'),
    indexed_posts: indexedPosts, total_posts: indexedPosts,
    done_channels: doneChannels, total_channels: totalChannels,
    percent: totalChannels > 0 ? Math.min(100, Math.round((doneChannels / totalChannels) * 100)) : 100,
    cutoff_at: effectiveCutoff, current_channel: state?.phase === 'running' ? str(state?.current_channel) : '',
  };
}
