import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openMemoryDatabase } from '../src/db.js';
import { createIndexerService } from '../src/indexer.js';
import { runWorkerCycle } from '../src/indexer-worker.js';

test('REQ-04: runWorkerCycle isolates per-channel 403/500 errors and continues backlog, but stops on 401', async () => {
  const chFail = 'cfail000000000000000000001';
  const chOk = 'chok0000000000000000000002';
  const chAuth = 'chauth00000000000000000003';
  const chAfter = 'chafter0000000000000000004';
  let reqCount = 0;
  const committed = [];
  const res = await runWorkerCycle({
    runId: 'run-1',
    mmUrl: 'https://mm.example.test',
    token: 'tok-1',
    channels: [
      { channel_id: chFail, team_id: 't1', phase: 'idle' },
      { channel_id: chOk, team_id: 't1', phase: 'idle' },
    ],
    budgets: { maxPagesPerCycle: 5, perPage: 60, pacingMs: 1 },
  }, {
    pacing: false,
    commitPage: async (msg) => { committed.push(msg); return { ok: true, inserted: msg.posts.length }; },
    fetchImpl: async (url) => {
      reqCount += 1;
      if (String(url).includes(`/channels/${chFail}/`)) {
        return { ok: false, status: 403, async text() { return 'forbidden'; }, async json() { return {}; } };
      }
      return {
        ok: true,
        status: 200,
        async text() { return JSON.stringify({ order: ['p1'], posts: { p1: { id: 'p1', channel_id: chOk, user_id: 'u1', create_at: 100, message: 'hi' } } }); },
        async json() { return { order: ['p1'], posts: { p1: { id: 'p1', channel_id: chOk, user_id: 'u1', create_at: 100, message: 'hi' } } }; },
      };
    },
  });

  assert.equal(reqCount, 2);
  assert.equal(res.pagesFetched, 1);
  assert.equal(res.session_required, false);
  assert.equal(res.failed_channels.length, 1);
  assert.equal(res.failed_channels[0].channel_id, chFail);

  const res401 = await runWorkerCycle({
    runId: 'run-2',
    mmUrl: 'https://mm.example.test',
    token: 'expired',
    channels: [
      { channel_id: chAuth, team_id: 't1', phase: 'idle' },
      { channel_id: chAfter, team_id: 't1', phase: 'idle' },
    ],
    budgets: { maxPagesPerCycle: 5, perPage: 60, pacingMs: 1 },
  }, {
    pacing: false,
    commitPage: async () => ({ ok: true, inserted: 0 }),
    fetchImpl: async () => ({ ok: false, status: 401, async text() { return 'unauthorized'; } }),
  });
  assert.equal(res401.session_required, true);
  assert.equal(res401.failed_channels[0].code, 'MM_SESSION_REQUIRED');
  assert.equal(res401.results.length, 0);
});

test('REQ-04: indexer starts enabled by default and triggers initial cycle without waiting 5m', async () => {
  const db = openMemoryDatabase();
  const indexer = createIndexerService({
    db,
    cycleMs: 60_000,
    resolveRun: async () => ({ mmUrl: 'https://mm.example.test', token: '' }),
  });
  try {
    const st0 = indexer.getStatus();
    assert.equal(st0.enabled, true);
    indexer.start();
    await new Promise((r) => setTimeout(r, 120));
    const st1 = indexer.getStatus();
    assert.equal(st1.enabled, true);
    assert.ok(Array.isArray(st1.failed_channels));
  } finally {
    await indexer.stop();
    db.close();
  }
});
