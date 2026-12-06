// Persistent Worker индексатора (node:worker_threads, UX-v18 REQ-04). HTTP, парсинг и запись SQLite — вне main-потока.
// direct: свой handle БД (WAL, busy_timeout=5000) через db.js; relay (:memory:): store-вызовы идут RPC в main.
// Цикл: FTS-repair → discovery → incremental (complete-каналы) → backfill (1 канал/итерация) → hydrate users → heap-check.
import { parentPort, workerData, isMainThread } from 'node:worker_threads';
import v8 from 'node:v8';
import path from 'node:path';
import { openWorkerDatabase } from './db.js';
import { createDbStore } from './indexer-apply.js';
import { createRelayStore } from './indexer-worker.js';
import { CURSOR_API } from './indexer.js';
import { createMmClient } from './indexer-mm-client.js';
import { discover } from './indexer-discovery.js';
import { backfillVisit, incrementalVisit, errorPatch } from './indexer-incremental.js';
import { hydrateUsers } from './indexer-user-hydrate.js';
import {
  backfillQueue, incrementalQueue, classifyError, defaultConfig, recycleDecision, backoffMs,
} from './indexer-plan.js';
import { isBusyError } from './db-busy-retry.js';
import { runSemanticTick } from './semantic-indexer.js';

export async function runIndexerLoop({ store, db = null, port, config = {}, fetchImpl = globalThis.fetch, now = Date.now, mode = 'direct', exit = () => {} }) {
  const cfg = defaultConfig(config);
  const abort = new AbortController();
  const st = {
    session: null, client: null, paused: false, shutdown: false, wake: true, wakeAt: 0, manual: false, discoveryAt: 0,
    pauseUntil: 0, visited: new Map(), incrDone: new Map(), run: null, phase: '', channel: '', hydrateAt: 0, semanticAt: 0, progressAt: 0,
    pacingMult: Number(cfg.pacingMult) || 1, recycle: false, reason: 'HEAP_SOFT', heap: 0, stats: { pages: 0, posts: 0, errors: 0 },
  };
  let waker = null;
  const wakeUp = () => waker?.();
  const send = (m) => { try { port.postMessage(m); } catch { /* порт закрыт */ } };
  const sleep = (ms) => new Promise((resolve) => {
    if (st.shutdown) { resolve(); return; }
    const done = () => { clearTimeout(timer); waker = null; resolve(); };
    const timer = setTimeout(done, Math.max(0, ms));
    waker = done;
  });
  const shouldStop = () => st.shutdown || st.recycle || st.paused;
  const emitProgress = (force = false) => {
    const t = now();
    if (!force && t - st.progressAt < 500) return;
    st.progressAt = t;
    send({ type: 'progress', phase: st.phase, current_channel: st.channel, pages: st.stats.pages, heap_bytes: st.heap, last_checkpoint_at: t });
  };
  const setPhase = (phase, channel = '') => {
    const changed = phase !== st.phase;
    st.phase = phase; st.channel = channel;
    emitProgress(changed);
  };
  const afterBatch = () => {
    st.heap = v8.getHeapStatistics().used_heap_size;
    const d = recycleDecision({ heapUsed: st.heap, heapSoft: cfg.heapSoftBytes, recyclesLastHour: cfg.recyclesLastHour || 0, noRecycle: cfg.noRecycle });
    st.pacingMult = Math.max(Number(cfg.pacingMult) || 1, d.pacingMult);
    if (d.recycle) { st.recycle = true; st.reason = 'HEAP_SOFT'; }
  };
  port.on('message', (m) => {
    switch (m?.type) {
      case 'session':
        st.session = m.baseUrl ? { baseUrl: m.baseUrl, token: m.token || null } : null;
        st.client = null; st.wake = true; break;
      case 'wake': st.wake = true; st.wakeAt = now(); if (m.reason === 'manual') st.manual = true; break;
      case 'pause': st.paused = true; break;
      case 'resume': st.paused = false; break;
      case 'config': st.pacingMult = Number(m.pacingMult) || 1; break;
      case 'recycle': st.recycle = true; st.reason = 'MANUAL'; break;
      case 'shutdown': st.shutdown = true; abort.abort(); break;
      default: return;
    }
    wakeUp();
  });

  // Ошибки шага: 401 → waiting_session (каналы не трогаем); 429 → глобальная пауза; прочее → backoff канала без потери курсора.
  async function guarded(channel, kind, fn) {
    try { return await fn(); } catch (err) {
      if (st.shutdown) return null;
      if (isBusyError(err)) { send({ type: 'error', code: 'SQLITE_BUSY', channel_id: channel?.channel_id }); await sleep(500); return null; }
      const cls = classifyError(err);
      if (cls.fatalAuth) { st.session = null; st.client = null; setPhase('waiting_session'); send({ type: 'error', code: 'MM_AUTH' }); return null; }
      const at = now();
      if (cls.code === 'MM_RATE_LIMITED') st.pauseUntil = at + Math.max(cls.retryAfterMs, 1000);
      let retryAt = at + backoffMs(0);
      if (channel) {
        const patch = errorPatch(kind, channel, cls, at);
        retryAt = patch.next_retry_at ?? patch.incremental_next_at;
        try { await store.patchCursor(channel.channel_id, patch); } catch { /* БД занята: повторим на следующем круге */ }
      }
      st.stats.errors += 1;
      send({ type: 'error', code: cls.code, channel_id: channel?.channel_id, retry_at: retryAt });
      return null;
    }
  }
  const makeCtx = () => ({
    store, client: st.client, now, sleep, shouldStop, report: send, afterBatch, stats: st.stats,
    config: { ...cfg, pacingMs: cfg.pacingMs * st.pacingMult },
  });
  const runStats = () => ({ pages: st.stats.pages - st.run.p0, posts: st.stats.posts - st.run.s0, errors: st.stats.errors - st.run.e0 });
  const finishRun = async () => {
    const run = st.run; st.run = null;
    await store.touchRun(run.id, { pages: st.stats.pages - run.p0, posts: st.stats.posts - run.s0, errors: st.stats.errors - run.e0, finished: true });
  };

  async function incrementalPass(ctx, due) {
    setPhase('incremental');
    const before = { ...st.stats };
    let inserted = 0;
    for (const c of due) {
      if (shouldStop()) break;
      const r = await guarded(c, 'incremental', () => incrementalVisit(ctx, c));
      st.incrDone.set(c.channel_id, now());
      inserted += r?.inserted || 0;
      await sleep(ctx.config.pacingMs);
    }
    // Сначала фиксируем run, потом meta: наблюдатель, увидевший свежий indexer_incremental_last_at, гарантированно видит и строку run.
    if (inserted > 0) {
      await store.recordRun({ mode: 'incremental', pages: st.stats.pages - before.pages, posts: inserted, errors: st.stats.errors - before.errors });
    }
    await store.setMeta('indexer_incremental_last_at', now());
    if (inserted > 0) emitProgress(true);
  }
  async function backfillStep(ctx, channel) {
    setPhase('backfill', channel.channel_id);
    if (!st.run) st.run = { id: await store.startRun('backfill'), p0: st.stats.pages, s0: st.stats.posts, e0: st.stats.errors };
    await guarded(channel, 'backfill', () => backfillVisit(ctx, channel));
    st.visited.set(channel.channel_id, now());
    await store.touchRun(st.run.id, runStats());
    emitProgress();
  }

  send({ type: 'ready', mode });
  try {
    const rep = await store.ftsRepair({ shouldStop: () => st.shutdown });
    if (rep?.phase === 'failed') send({ type: 'error', code: rep.error });
  } catch (err) { send({ type: 'error', code: 'FTS_REPAIR_FAILED', message: String(err?.message || err).slice(0, 200) }); }

  while (!st.shutdown && !st.recycle) {
    if (st.paused) { setPhase('paused'); await sleep(1000); continue; }
    if (!st.session) { setPhase('waiting_session'); await sleep(30_000); continue; }
    if (now() < st.pauseUntil) { await sleep(Math.min(st.pauseUntil - now(), 5000)); continue; }
    st.client ||= createMmClient({ baseUrl: st.session.baseUrl, token: st.session.token, fetchImpl, signal: abort.signal, timeoutMs: cfg.reqTimeoutMs });
    const ctx = makeCtx();
    let worked = false;
    if (st.manual) { st.manual = false; await store.resetBackoff(); st.discoveryAt = 0; }
    if (st.wake || now() >= st.discoveryAt) {
      st.wake = false; setPhase('discovery');
      const ok = await guarded(null, 'discovery', () => discover(ctx));
      st.discoveryAt = now() + (ok ? cfg.discoveryMs : backoffMs(0));
      worked = true;
    }
    if (shouldStop() || !st.session) continue;
    const rows = await store.listCursors();
    const due = incrementalQueue(rows, { now: now(), wakeAt: st.wakeAt, doneAt: st.incrDone });
    if (due.length) { worked = true; await incrementalPass(ctx, due); }
    if (shouldStop() || !st.session) continue;
    const queue = backfillQueue(rows, { now: now(), visited: st.visited });
    if (queue.length) { worked = true; await backfillStep(ctx, queue[0]); } else if (st.run) await finishRun();
    if (shouldStop() || !st.session) continue;
    if (now() >= st.hydrateAt) {
      const r = await guarded(null, 'hydrate', () => hydrateUsers(ctx));
      st.hydrateAt = now() + (r?.requested ? 500 : 30_000);
      worked = worked || Boolean(r?.requested);
    }
    if (!shouldStop() && db && now() >= st.semanticAt) {
      const sr = await guarded(null, 'semantic', () => runSemanticTick(db, { fetchImpl, now, signal: abort.signal }));
      st.semanticAt = now() + (sr?.worked ? 500 : 15_000);
      worked = worked || Boolean(sr?.worked);
    }
    afterBatch();
    if (worked) { await sleep(ctx.config.pacingMs); continue; }
    if (st.wake || st.manual) continue; // wake пришёл во время I/O: не засыпаем
    setPhase('idle');
    const nextAt = rows.reduce((m, c) => (c.phase === 'complete' ? Math.min(m, Number(c.incremental_next_at) || 0) : m), Infinity);
    await sleep(Math.min(cfg.idleSleepMs, Math.max(200, nextAt - now())));
  }
  if (st.run) { try { await finishRun(); } catch { /* БД закрывается */ } }
  if (st.recycle && !st.shutdown) send({ type: 'recycle', reason: st.reason });
  store.close?.();
  exit();
}

if (!isMainThread && parentPort && workerData?.kind === 'mostiq-indexer') {
  const { dbFile, mode, config } = workerData;
  const workerDb = mode === 'relay' ? null : openWorkerDatabase(dbFile);
  const store = mode === 'relay' ? createRelayStore(parentPort)
    : createDbStore(workerDb, CURSOR_API, { dir: path.dirname(dbFile) });
  runIndexerLoop({ store, db: workerDb, port: parentPort, config, mode, exit: () => { parentPort.close(); setImmediate(() => process.exit(0)); } })
    .catch((err) => { parentPort.postMessage({ type: 'error', code: 'WORKER_FATAL', message: String(err?.message || err).slice(0, 200) }); setImmediate(() => process.exit(1)); });
}
