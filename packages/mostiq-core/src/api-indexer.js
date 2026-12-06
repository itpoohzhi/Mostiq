// HTTP-роуты управления фоновым индексатором, настройками и idle-обслуживанием БД.
import { buildIndexProgress, buildIndexStatusExtras, SIX_MONTHS_MS } from './indexer-progress.js';
import { getMeta, setMeta } from './db.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import { runIdleMaintenance } from './indexer-maintenance.js';
import { getSemanticStatus, setSemanticSettings } from './semantic-indexer.js';
import { deleteSemanticVectorsForModel, setSemanticIndexState } from './semantic-store.js';
import { fail, num, str } from './util.js';

export const INDEXER_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/indexer\/status$/, name: 'indexerStatus' },
  { method: 'POST', pattern: /^\/api\/v1\/indexer\/run$/, name: 'indexerRun' },
  { method: 'POST', pattern: /^\/api\/v1\/indexer\/stop$/, name: 'indexerStop' },
  { method: 'POST', pattern: /^\/api\/v1\/indexer\/maintenance$/, name: 'indexerMaintenance' },
  { method: 'POST', pattern: /^\/api\/v1\/indexer\/semantic$/, name: 'indexerSemantic' },
  { method: 'GET', pattern: /^\/api\/v1\/settings\/indexer$/, name: 'getIndexerSettings' },
  { method: 'PUT', pattern: /^\/api\/v1\/settings\/indexer$/, name: 'putIndexerSettings' },
  { method: 'PATCH', pattern: /^\/api\/v1\/settings\/indexer$/, name: 'patchIndexerSettings' },
];

const STATUS_EMIT_INTERVAL_MS = 1000;
const ok = (body) => ({ status: 200, body });

function readIndexerSettings(db) {
  const rawRev = getMeta(db, 'indexer_settings_revision');
  return {
    enabled: getAppSetting(db, 'indexer_enabled', true) === true,
    revision: rawRev === null ? 1 : num(rawRev, 1),
  };
}

function fallbackStatus(db, at) {
  const cutoffAt = Math.max(0, num(at, Date.now()) - SIX_MONTHS_MS);
  return {
    enabled: getAppSetting(db, 'indexer_enabled', true) === true,
    phase: 'idle', cutoff_at: cutoffAt,
    index_progress: buildIndexProgress(db, { phase: 'idle', current_channel: '' }, cutoffAt),
    worker_rss_bytes: 0,
    pages: 0,
    backlog_channels: 0,
    last_checkpoint_at: 0,
    last_error_code: '',
    ...buildIndexStatusExtras(db, {}), // UX-v18: mode, degraded_channels, incremental_last_at, worker_alive, fts_sync_ok…
    failed_channels: [], last_run_id: null,
  };
}

export function registerIndexerRoutes({ db, indexer = null, maintenance = null, emit = null, now = Date.now } = {}) {
  if (!db) throw new TypeError('db is required');
  let lastStatusEmitAt = -Infinity;
  const emitEvent = (type, payload) => {
    if (typeof emit === 'function') emit(type, payload);
  };
  const currentStatus = () => {
    const base = indexer?.getStatus ? indexer.getStatus() : fallbackStatus(db, now());
    return { ...base, semantic: getSemanticStatus(db) };
  };
  const emitStatus = (at) => {
    if (at - lastStatusEmitAt < STATUS_EMIT_INTERVAL_MS) return false;
    lastStatusEmitAt = at;
    const status = currentStatus();
    emitEvent('indexer.status', status);
    emitEvent('index.progress', status.index_progress || indexer?.getProgress?.() || buildIndexProgress(db, status, status.cutoff_at));
    return true;
  };
  const runMaintenance = typeof maintenance === 'function'
    ? maintenance
    : (maintenance?.runIdleMaintenance || runIdleMaintenance);

  const updateSettings = ({ body = {} } = {}) => {
    if (typeof body?.enabled !== 'boolean') {
      throw fail(400, 'INDEXER_ENABLED_BOOLEAN', 'enabled должен быть boolean');
    }
    const current = readIndexerSettings(db);
    const expectedRevision = body.expected_revision ?? body.expectedRevision;
    if (expectedRevision !== undefined && expectedRevision !== null) {
      const parsed = Number(expectedRevision);
      if (!Number.isFinite(parsed) || parsed !== current.revision) {
        throw fail(409, 'REVISION_CONFLICT', `Конфликт ревизии: ожидалась ${expectedRevision}, текущая ${current.revision}`);
      }
    }
    const at = now();
    if (indexer?.setEnabled) {
      indexer.setEnabled(body.enabled);
    } else {
      setAppSetting(db, 'indexer_enabled', body.enabled, at);
    }
    const revision = current.revision + 1;
    setMeta(db, 'indexer_settings_revision', String(revision));
    const status = currentStatus();
    emitEvent('settings.updated', { scope: 'indexer', enabled: body.enabled, revision });
    emitStatus(at);
    return ok({ enabled: body.enabled, revision, status });
  };

  return {
    indexerStatus: () => ok(currentStatus()),
    // Run будит Worker немедленно (сброс backoff degraded, discovery и incremental-проход), не дожидаясь конца backfill.
    indexerRun: async () => {
      if (!indexer?.runCycleNow) throw fail(503, 'INDEXER_UNAVAILABLE', 'Индексатор не инициализирован');
      const result = await indexer.runCycleNow();
      emitStatus(now());
      return ok({ ...result, status: currentStatus() });
    },
    indexerStop: async () => {
      if (!indexer?.stop) throw fail(503, 'INDEXER_UNAVAILABLE', 'Индексатор не инициализирован');
      await indexer.stop();
      emitStatus(now());
      return ok({ ok: true, status: currentStatus() });
    },
    indexerMaintenance: () => {
      const result = runMaintenance(db, {
        force: true,
        forceCheckpoint: true,
        idleDurationMs: 60_000,
        now: now(),
      });
      emitStatus(now());
      return ok(result);
    },
    getIndexerSettings: () => ok(readIndexerSettings(db)),
    putIndexerSettings: updateSettings,
    patchIndexerSettings: updateSettings,
    indexerSemantic: ({ body = {} } = {}) => {
      const action = str(body.action).trim().toLowerCase();
      if (action && !['pause', 'resume', 'reindex', 'toggle'].includes(action)) {
        throw fail(400, 'BAD_SEMANTIC_ACTION', `Неизвестное действие semantic: ${action}`);
      }
      const at = now();
      const cur = getSemanticStatus(db);
      const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : cur.model;
      if (action === 'pause') {
        setSemanticSettings(db, { paused: true, model }, at);
        setSemanticIndexState(db, { model, status: 'paused', updated_at: at });
      } else if (action === 'resume') {
        setSemanticSettings(db, { enabled: true, paused: false, model }, at);
        setSemanticIndexState(db, { model, status: 'indexing', last_error: null, updated_at: at });
        indexer?.wake?.('semantic');
      } else if (action === 'reindex') {
        setSemanticSettings(db, { enabled: true, paused: false, model }, at);
        deleteSemanticVectorsForModel(db, model);
        indexer?.wake?.('semantic');
      } else if (action === 'toggle') {
        const nextEnabled = typeof body.enabled === 'boolean' ? body.enabled : !cur.enabled;
        setSemanticSettings(db, { enabled: nextEnabled, paused: !nextEnabled ? true : false, model }, at);
        setSemanticIndexState(db, { model, status: nextEnabled ? 'indexing' : 'disabled', updated_at: at });
        if (nextEnabled) indexer?.wake?.('semantic');
      } else if (typeof body.enabled === 'boolean' || typeof body.model === 'string') {
        setSemanticSettings(db, {
          ...(typeof body.enabled === 'boolean' ? { enabled: body.enabled, paused: !body.enabled } : {}),
          ...(typeof body.model === 'string' && body.model.trim() ? { model } : {}),
        }, at);
      }
      emitStatus(at);
      return ok({ ok: true, semantic: getSemanticStatus(db), status: currentStatus() });
    },
  };
}
