// Supervisor: ровно один persistent Worker (node:worker_threads), жизненный цикл, recycle, relay-RPC, wake.
// stopped → starting → running ─┬→ recycling (graceful exit) → starting (через 5 с)
//                               ├→ crashed → starting (backoff 1,2,4,…,60 с)  └→ shutdown (по команде)
import { Worker } from 'node:worker_threads';
import { RELAY_OPS } from './indexer-worker.js';
import { MAX_RECYCLES_PER_HOUR, RECYCLE_RESTART_MS, RSS_SOFT_BYTES } from './indexer-plan.js';

const HOUR_MS = 3600_000;
const sleepMs = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

export function createSupervisor({
  db = null, dbFile = '', resolveSession = async () => null, makeStore = () => null, needsWorker = () => false,
  config = {}, onChange = () => {}, workerUrl = new URL('./indexer-bg-worker.js', import.meta.url),
  now = Date.now, graceMs = 3000, restartMs = RECYCLE_RESTART_MS, rssProbe = () => process.memoryUsage().rss,
} = {}) {
  const s = {
    lifecycle: 'stopped', worker: null, mode: null, restarts: 0, crashStreak: 0, startedAt: 0, recycling: false, recycles: [],
    phase: 'idle', channel: '', heapBytes: 0, pages: 0, checkpointAt: 0, lastError: '', hasSession: false, rssBytes: 0, slow: false,
  };
  let wantRun = false;
  let spawning = false;
  let timer = null;
  let store = null;
  const exitWaiters = [];
  const change = (kind, payload) => { try { onChange(kind, payload); } catch { /* слушатель не должен ломать supervisor */ } };

  async function sendSession(worker) {
    let session = null;
    try { session = await resolveSession(); } catch { session = null; }
    s.hasSession = Boolean(session);
    try {
      worker.postMessage(session ? { type: 'session', baseUrl: session.baseUrl, token: session.token, meUserId: session.meUserId }
        : { type: 'session', baseUrl: null });
    } catch { /* Worker уже завершён */ }
  }

  async function handleRpc(worker, m) {
    const reply = (body) => { try { worker.postMessage({ type: 'rpc-result', id: m.id, ...body }); } catch { /* exit */ } };
    if (!RELAY_OPS.includes(m.op)) { reply({ ok: false, error: { code: 'RPC_FORBIDDEN', message: `op ${m.op}` } }); return; }
    try {
      store ||= makeStore();
      reply({ ok: true, result: await store[m.op](...(Array.isArray(m.args) ? m.args : [])) });
    } catch (err) { reply({ ok: false, error: { code: err?.code, message: String(err?.message || err) } }); }
  }

  function probeRss(worker) {
    s.rssBytes = rssProbe();
    const slow = s.rssBytes > RSS_SOFT_BYTES;
    if (slow !== s.slow) { s.slow = slow; try { worker.postMessage({ type: 'config', pacingMult: slow ? 2 : 1 }); } catch { /* exit */ } }
  }

  function onMessage(worker, m) {
    if (worker !== s.worker || !m || typeof m !== 'object') return;
    switch (m.type) {
      case 'ready': s.lifecycle = 'running'; void sendSession(worker); change('state'); break;
      case 'progress':
        Object.assign(s, { phase: m.phase || s.phase, channel: m.current_channel || '', pages: Number(m.pages) || s.pages,
          heapBytes: Number(m.heap_bytes) || s.heapBytes, checkpointAt: Number(m.last_checkpoint_at) || s.checkpointAt });
        if (s.phase !== 'error' && s.lastError === 'MM_AUTH' && s.phase !== 'waiting_session') s.lastError = '';
        probeRss(worker);
        change('progress', m);
        break;
      case 'posts-changed': change('posts-changed', m); break;
      case 'recycle': s.recycling = true; s.lifecycle = 'recycling'; s.recycles.push(now()); change('state'); break;
      case 'error': s.lastError = String(m.code || 'WORKER_ERROR'); change('error', m); break;
      case 'rpc': void handleRpc(worker, m); break;
      default: break;
    }
  }

  function onExit(worker) {
    worker.removeAllListeners();
    if (s.worker === worker) s.worker = null;
    for (const resolve of exitWaiters.splice(0)) resolve();
    s.phase = 'idle'; s.channel = '';
    if (!wantRun) { s.lifecycle = 'stopped'; s.recycling = false; change('state'); return; }
    let delay = restartMs;
    if (s.recycling) { s.recycling = false; } else {
      s.crashStreak = now() - s.startedAt > 30_000 ? 1 : s.crashStreak + 1;
      delay = Math.min(60_000, 1000 * 2 ** (s.crashStreak - 1));
      s.restarts += 1; s.lifecycle = 'crashed';
    }
    change('state');
    clearTimeout(timer);
    timer = setTimeout(() => { void ensure(); }, delay);
    timer.unref?.();
  }

  function spawn() {
    if (s.worker) return; // инвариант: activeWorkers <= 1
    const mode = !dbFile || dbFile === ':memory:' ? 'relay' : 'direct';
    s.recycles = s.recycles.filter((t) => now() - t < HOUR_MS);
    const limited = s.recycles.length >= MAX_RECYCLES_PER_HOUR; // лимит recycle: pacing×2 и без дальнейших recycle
    const worker = new Worker(workerUrl, {
      workerData: { kind: 'mostiq-indexer', dbFile, mode, config: { ...config, recyclesLastHour: s.recycles.length, noRecycle: limited, pacingMult: limited ? 2 : 1 } },
      resourceLimits: { maxOldGenerationSizeMb: 256, maxYoungGenerationSizeMb: 32 },
    });
    worker.unref();
    s.worker = worker; s.mode = mode; s.lifecycle = 'starting'; s.startedAt = now();
    worker.on('message', (m) => onMessage(worker, m));
    worker.on('error', (err) => { s.lastError = String(err?.code || 'WORKER_ERROR'); change('error', { code: s.lastError }); });
    worker.on('exit', () => onExit(worker));
    change('state');
  }

  // Воркер нужен, если есть MM-сессия или идёт FTS-repair. Без сессии и без repair — ждём wake (waiting_session).
  async function ensure() {
    if (!wantRun || s.worker || spawning) return;
    spawning = true;
    try {
      let session = null;
      try { session = await resolveSession(); } catch { session = null; }
      s.hasSession = Boolean(session);
      if (!wantRun || s.worker) return;
      if (!session && !needsWorker()) { s.phase = 'waiting_session'; change('state'); return; }
      spawn();
    } finally { spawning = false; }
  }

  const post = (msg) => { try { s.worker?.postMessage(msg); } catch { /* exit */ } };
  return {
    start() { wantRun = true; return ensure(); },
    wake(reason = 'manual') {
      if (!wantRun) return;
      if (!s.worker) { void ensure(); return; }
      void sendSession(s.worker).then(() => post({ type: 'wake', reason }));
    },
    pause() { post({ type: 'pause' }); },
    resume() { post({ type: 'resume' }); },
    requestRecycle() { post({ type: 'recycle' }); },
    async stop() {
      wantRun = false;
      clearTimeout(timer); timer = null;
      const worker = s.worker;
      if (!worker) { s.lifecycle = 'stopped'; s.phase = 'idle'; return; }
      s.lifecycle = 'shutdown';
      const exited = new Promise((resolve) => exitWaiters.push(resolve));
      post({ type: 'shutdown' });
      await Promise.race([exited, sleepMs(graceMs)]);
      if (s.worker === worker) {
        await worker.terminate().catch(() => {});
        await Promise.race([exited, sleepMs(500)]);
      }
      s.lifecycle = 'stopped';
    },
    getState: () => ({
      lifecycle: s.lifecycle, worker_alive: Boolean(s.worker), worker_mode: s.mode, worker_restarts: s.restarts,
      worker_heap_bytes: s.heapBytes, process_rss_bytes: s.rssBytes || rssProbe(), phase: s.phase, current_channel: s.channel,
      pages: s.pages, last_checkpoint_at: s.checkpointAt, last_error_code: s.lastError, has_session: s.hasSession,
      recycles_last_hour: s.recycles.filter((t) => now() - t < HOUR_MS).length,
    }),
    clearError() { s.lastError = ''; },
    get db() { return db; },
  };
}
