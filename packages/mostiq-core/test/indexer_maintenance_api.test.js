import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openMemoryDatabase, getMeta, setMeta } from '../src/db.js';
import { getAppSetting } from '../src/notification-settings.js';
import { createIndexerService } from '../src/indexer.js';
import { runIdleMaintenance, evaluateAdaptivePacing } from '../src/indexer-maintenance.js';
import { INDEXER_ROUTES, registerIndexerRoutes } from '../src/api-indexer.js';

const match = (path, method) => INDEXER_ROUTES.find((r) => r.method === method && r.pattern.test(path));

test('runIdleMaintenance: skip при writeQueueDepth > 0 или idleDurationMs < 60s', (t) => {
  const db = openMemoryDatabase();
  t.after(() => db.close());
  const qBusy = runIdleMaintenance(db, { writeQueueDepth: 1, idleDurationMs: 120_000, now: 1000 });
  assert.equal(qBusy.ran, false);
  assert.equal(qBusy.skipped_reason, 'not_idle');

  const notIdle = runIdleMaintenance(db, { writeQueueDepth: 0, idleDurationMs: 59_999, now: 1000 });
  assert.equal(notIdle.ran, false);
  assert.equal(notIdle.skipped_reason, 'not_idle');
  assert.equal(getMeta(db, 'indexer_last_fts_opt_at'), null);
});

test('runIdleMaintenance: FTS5 merge 64 + PRAGMA optimize + PASSIVE checkpoint и интервалы', (t) => {
  const src = readFileSync(new URL('../src/indexer-maintenance.js', import.meta.url), 'utf8');
  assert.equal(/VACUUM\s*;/.test(src), false);
  assert.equal(src.includes('wal_checkpoint(PASSIVE)'), true);
  assert.equal(src.includes('TRUNCATE'), false);
  assert.equal(src.includes('RESTART'), false);

  const db = openMemoryDatabase();
  t.after(() => db.close());
  assert.equal(db.prepare('PRAGMA auto_vacuum').get().auto_vacuum, 0);
  // FTS-строку создаёт триггер v4 при вставке поста.
  db.prepare("INSERT INTO posts(id, thread_id, message, message_lower) VALUES('p1', 't1', 'hello world', 'hello world')").run();

  const t0 = 1_000_000;
  const first = runIdleMaintenance(db, { idleDurationMs: 60_000, now: t0 });
  assert.equal(first.ran, true);
  assert.equal(first.fts_merged, true);
  assert.equal(first.pragma_optimized, true);
  assert.equal(first.wal_checkpointed, true);
  assert.equal(first.auto_disabled, false);
  assert.equal(getMeta(db, 'indexer_last_fts_opt_at'), String(t0));
  assert.equal(getMeta(db, 'indexer_last_wal_ckpt_at'), String(t0));

  const tooSoon = runIdleMaintenance(db, { idleDurationMs: 60_000, now: t0 + 1000 });
  assert.equal(tooSoon.ran, false);
  assert.equal(tooSoon.skipped_reason, 'not_due');

  const walDue = runIdleMaintenance(db, { idleDurationMs: 60_000, now: t0 + 6 * 3600 * 1000 });
  assert.equal(walDue.ran, true);
  assert.equal(walDue.fts_merged, false);
  assert.equal(walDue.wal_checkpointed, true);
});

test('runIdleMaintenance: автоотключение при opt > 250ms и уважение maintenance_auto_disabled', (t) => {
  const db = openMemoryDatabase();
  t.after(() => db.close());
  let tick = 0;
  const perfNow = () => (tick++ === 0 ? 10 : 275);
  const warnings = [];
  const slow = runIdleMaintenance(db, {
    idleDurationMs: 60_000,
    now: 5000,
    perfNow,
    logger: { warn: (msg) => warnings.push(msg) },
  });
  assert.equal(slow.ran, true);
  assert.equal(slow.auto_disabled, true);
  assert.ok(slow.opt_duration_ms > 250);
  assert.equal(getMeta(db, 'maintenance_auto_disabled'), '1');
  assert.equal(warnings.length, 1);

  const forced = runIdleMaintenance(db, {
    idleDurationMs: 60_000,
    now: 6000,
    force: true,
    forceCheckpoint: true,
  });
  assert.equal(forced.fts_merged, false);
  assert.equal(forced.pragma_optimized, false);
  assert.equal(forced.wal_checkpointed, true);
});

test('evaluateAdaptivePacing: пороги +15ms/120s и +25ms/600s', () => {
  const normal = evaluateAdaptivePacing({ p95Ms: 20, baselineP95Ms: 10, sustainedAbove15MsDurationMs: 300_000 });
  assert.equal(normal.maintenanceDisabled, false);
  assert.equal(normal.pacingMs, 120);
  assert.equal(normal.pauseBackfill, false);

  const degraded = evaluateAdaptivePacing({ p95Ms: 26, baselineP95Ms: 10, sustainedAbove15MsDurationMs: 120_000 });
  assert.equal(degraded.maintenanceDisabled, true);
  assert.equal(degraded.pacingMs, 250);
  assert.equal(degraded.pauseBackfill, false);

  const paused = evaluateAdaptivePacing({
    p95Ms: 36,
    baselineP95Ms: 10,
    sustainedAbove15MsDurationMs: 600_000,
    sustainedAbove25MsDurationMs: 600_000,
  });
  assert.equal(paused.maintenanceDisabled, true);
  assert.equal(paused.pacingMs, 250);
  assert.equal(paused.pauseBackfill, true);
});

test('api-indexer: routes status/run/stop/maintenance и settings PUT/PATCH с revision и SSE throttle', async (t) => {
  const db = openMemoryDatabase();
  t.after(() => db.close());
  let clock = 10_000;
  const events = [];
  const service = createIndexerService({ db, now: () => clock });
  t.after(() => service.stop());
  let runCalls = 0;
  let stopCalls = 0;
  const indexer = {
    ...service,
    runCycleNow: async () => { runCalls += 1; return { skipped: false, pages: 2 }; },
    stop: async () => { stopCalls += 1; return service.stop(); },
  };
  const handlers = registerIndexerRoutes({
    db,
    indexer,
    emit: (type, payload) => events.push({ type, payload, at: clock }),
    now: () => clock,
  });

  assert.equal(match('/api/v1/indexer/status', 'GET')?.name, 'indexerStatus');
  assert.equal(match('/api/v1/indexer/run', 'POST')?.name, 'indexerRun');
  assert.equal(match('/api/v1/indexer/stop', 'POST')?.name, 'indexerStop');
  assert.equal(match('/api/v1/indexer/maintenance', 'POST')?.name, 'indexerMaintenance');
  assert.equal(match('/api/v1/settings/indexer', 'GET')?.name, 'getIndexerSettings');
  assert.equal(match('/api/v1/settings/indexer', 'PUT')?.name, 'putIndexerSettings');
  assert.equal(match('/api/v1/settings/indexer', 'PATCH')?.name, 'patchIndexerSettings');

  const initial = handlers.getIndexerSettings();
  assert.equal(initial.status, 200);
  assert.deepEqual(initial.body, { enabled: true, revision: 1 });

  assert.throws(() => handlers.putIndexerSettings({ body: { enabled: 'yes' } }), { status: 400, code: 'INDEXER_ENABLED_BOOLEAN' });
  assert.throws(() => handlers.putIndexerSettings({ body: { enabled: false, expected_revision: 99 } }), { status: 409, code: 'REVISION_CONFLICT' });

  const putRes = handlers.putIndexerSettings({ body: { enabled: false, expected_revision: 1 } });
  assert.equal(putRes.status, 200);
  assert.equal(putRes.body.enabled, false);
  assert.equal(putRes.body.revision, 2);
  assert.equal(getAppSetting(db, 'indexer_enabled'), false);

  // Второй вызов через 200ms не должен эмитить второй indexer.status (throttle <= 1/s).
  clock += 200;
  const patchRes = handlers.patchIndexerSettings({ body: { enabled: true, expected_revision: 2 } });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.body.revision, 3);
  assert.equal(events.filter((e) => e.type === 'settings.updated').length, 2);
  assert.equal(events.filter((e) => e.type === 'indexer.status').length, 1);

  clock += 1000;
  const runRes = await handlers.indexerRun();
  assert.equal(runRes.status, 200);
  assert.equal(runCalls, 1);
  assert.equal(events.filter((e) => e.type === 'indexer.status').length, 2);

  const stopRes = await handlers.indexerStop();
  assert.equal(stopRes.status, 200);
  assert.equal(stopCalls, 1);

  setMeta(db, 'indexer_last_fts_opt_at', String(clock));
  const maintRes = handlers.indexerMaintenance();
  assert.equal(maintRes.status, 200);
  assert.equal(maintRes.body.ran, true);
  assert.equal(maintRes.body.fts_merged, true);
  assert.equal(maintRes.body.wal_checkpointed, true);
});
