// Фоновое обслуживание БД (REQ-04, CLM-04): bounded FTS5 merge, PRAGMA optimize, PASSIVE WAL checkpoint и адаптивный pacing.
import { getMeta, setMeta } from './db.js';
import { num } from './util.js';

const MIN_IDLE_MS = 60_000;
const FTS_OPT_INTERVAL_MS = 24 * 3600 * 1000;
const WAL_CKPT_INTERVAL_MS = 6 * 3600 * 1000;
const INCR_VACUUM_INTERVAL_MS = 3600 * 1000;
const DEFAULT_PACING_MS = 120;
const DEGRADED_PACING_MS = 250;
const ABOVE_15_WINDOW_MS = 120_000;
const ABOVE_25_WINDOW_MS = 600_000;

const hasTable = (db, name) => Boolean(db.prepare(
  "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?",
).get(name));

function makeResult(overrides = {}) {
  return {
    ran: false,
    fts_merged: false,
    pragma_optimized: false,
    wal_checkpointed: false,
    opt_duration_ms: 0,
    auto_disabled: false,
    skipped_reason: null,
    ...overrides,
  };
}

function runFtsOptimize(db, { now, maxOptMs, perfNow, logger }) {
  if (!hasTable(db, 'posts_fts')) {
    return { ftsMerged: false, pragmaOptimized: false, optDurationMs: 0, autoDisabled: false };
  }
  const started = perfNow();
  db.exec("INSERT INTO posts_fts(posts_fts, rank) VALUES('merge', 64);");
  db.exec('PRAGMA optimize;');
  const optDurationMs = Math.max(0, perfNow() - started);
  setMeta(db, 'indexer_last_fts_opt_at', String(now));
  let autoDisabled = false;
  if (optDurationMs > maxOptMs) {
    setMeta(db, 'maintenance_auto_disabled', '1');
    autoDisabled = true;
    logger?.warn?.(
      `[indexer-maintenance] FTS optimize took ${optDurationMs.toFixed(2)}ms (> ${maxOptMs}ms); auto-disabled`,
    );
  }
  return { ftsMerged: true, pragmaOptimized: true, optDurationMs, autoDisabled };
}

export function runIdleMaintenance(db, options = {}) {
  if (!db) throw new TypeError('db is required');
  const {
    now = Date.now(),
    writeQueueDepth = 0,
    idleDurationMs = 0,
    observedOptDisabled = false,
    maxOptMs = 250,
    force = false,
    forceCheckpoint = false,
    perfNow = () => performance.now(),
    logger = console,
  } = options;

  if (num(writeQueueDepth, 0) > 0 || num(idleDurationMs, 0) < MIN_IDLE_MS) {
    return makeResult({ skipped_reason: 'not_idle' });
  }

  // Полный VACUUM в фоновом runtime запрещён (разовая усадка после repair делает fts-repair.js).
  // Допустимы auto_vacuum = NONE (0) и INCREMENTAL (2, после усадки); FULL (1) пропускаем.
  const autoVacuum = num(db.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum, 0);
  if (autoVacuum !== 0 && autoVacuum !== 2) {
    return makeResult({ skipped_reason: 'auto_vacuum_not_none' });
  }

  const metaDisabled = getMeta(db, 'maintenance_auto_disabled') === '1';
  const optDisabled = Boolean(observedOptDisabled || metaDisabled);
  const lastFtsRaw = getMeta(db, 'indexer_last_fts_opt_at');
  const ftsDue = force === true || lastFtsRaw === null || (now - num(lastFtsRaw, 0)) >= FTS_OPT_INTERVAL_MS;

  let fts = { ftsMerged: false, pragmaOptimized: false, optDurationMs: 0, autoDisabled: false };
  if (!optDisabled && ftsDue) {
    fts = runFtsOptimize(db, { now, maxOptMs, perfNow, logger });
  }

  const lastWalRaw = getMeta(db, 'indexer_last_wal_ckpt_at');
  const walDue = forceCheckpoint === true || lastWalRaw === null || (now - num(lastWalRaw, 0)) >= WAL_CKPT_INTERVAL_MS;
  let walCheckpointed = false;
  if (walDue) {
    db.exec('PRAGMA wal_checkpoint(PASSIVE);');
    setMeta(db, 'indexer_last_wal_ckpt_at', String(now));
    walCheckpointed = true;
  }

  // Раз в час в idle возвращаем free-pages ФС (только при auto_vacuum=INCREMENTAL).
  const lastIvRaw = getMeta(db, 'indexer_last_incr_vacuum_at');
  let incrementalVacuumed = false;
  if (autoVacuum === 2 && (lastIvRaw === null || (now - num(lastIvRaw, 0)) >= INCR_VACUUM_INTERVAL_MS)) {
    db.exec('PRAGMA incremental_vacuum(2000);');
    setMeta(db, 'indexer_last_incr_vacuum_at', String(now));
    incrementalVacuumed = true;
  }

  const ran = fts.ftsMerged || fts.pragmaOptimized || walCheckpointed || incrementalVacuumed;
  const skippedReason = ran ? null : (optDisabled && ftsDue ? 'auto_disabled' : 'not_due');
  return makeResult({
    ran,
    fts_merged: fts.ftsMerged,
    pragma_optimized: fts.pragmaOptimized,
    wal_checkpointed: walCheckpointed,
    incremental_vacuumed: incrementalVacuumed,
    opt_duration_ms: fts.optDurationMs,
    auto_disabled: fts.autoDisabled,
    skipped_reason: skippedReason,
  });
}

export function evaluateAdaptivePacing({
  p95Ms = 0,
  baselineP95Ms = 0,
  sustainedAbove15MsDurationMs = 0,
  sustainedAbove25MsDurationMs = 0,
} = {}) {
  const deltaMs = num(p95Ms, 0) - num(baselineP95Ms, 0);
  const pauseBackfill = deltaMs > 25 && num(sustainedAbove25MsDurationMs, 0) >= ABOVE_25_WINDOW_MS;
  const maintenanceDisabled = pauseBackfill || (deltaMs > 15 && num(sustainedAbove15MsDurationMs, 0) >= ABOVE_15_WINDOW_MS);
  return {
    maintenanceDisabled,
    pacingMs: maintenanceDisabled ? DEGRADED_PACING_MS : DEFAULT_PACING_MS,
    pauseBackfill,
    deltaMs,
  };
}
