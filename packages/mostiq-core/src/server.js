// HTTP+SSE сервер: только 127.0.0.1, обязательный Bearer-токен (файл 0600 в MM_CLIENT_DATA_DIR).
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHandlers, matchRoute } from './api.js';
import { createReadStateHandlers } from './api-read-state.js';
import { createIndexerService } from './indexer.js';
import { bootIndexer } from './indexer-boot.js';
import { createLlmClient } from './llm.js';
import { getLlmMonitor, getLlmStatusSnapshot } from './llm-status.js';
import { MmRealtimeClient } from './mm-realtime.js';
import { getMmSendConsentStore } from './mm-send.js';
import { restoreMmSession, syncMmReadOnly } from './mm-session.js';
import { buildNotificationDto } from './notification-dto.js';
import { ensureDataDir, ensureServerToken } from './paths.js';
import { newId, str, num, fail } from './util.js';

const SSE_PATHS = new Set(['/events/stream', '/api/v1/events/stream']);
const MAX_BODY_BYTES = 1024 * 1024;
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'];

// Паритет с apps/desktop/src/api/client.ts (SSE_EVENT_TYPES): тот же набор и порядок; проверяет sse-event-types.test.ts.
export const SSE_EVENT_TYPES = [
  'hello', 'search.visited', 'passport.updated', 'passport.enriched', 'triage.updated',
  'mute.created', 'mute.undone', 'settings.updated', 'ui.settings.updated', 'ui.workspace.updated',
  'notification.created', 'notification.action', 'posts.created', 'thread_updated', 'threads.updated', 'channels.updated',
  'reaction.updated', 'channel_viewed', 'mm.realtime.status', 'mm.session.updated', 'mm.synced', 'core.ready',
  'pins.changed', 'crt.updated', 'crt.refreshed', 'llm.status', 'indexer.status', 'index.progress', 'chat.updated',
];

export function isAuthorized(req, token) {
  const match = /^Bearer\s+(.+)$/i.exec(str(req.headers.authorization));
  if (!match) return false;
  const given = Buffer.from(match[1].trim());
  const expected = Buffer.from(str(token));
  return given.length === expected.length && expected.length > 0 && timingSafeEqual(given, expected);
}

export function sendJson(res, status, body) {
  const text = JSON.stringify(body === undefined ? null : body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

export function writeEvent(res, type, payload) {
  res.write(`event: ${type}\ndata: ${JSON.stringify(payload === undefined ? {} : payload)}\n\n`);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw fail(413, 'BODY_TOO_LARGE', 'Тело запроса больше 1 МБ');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : { value };
  } catch {
    throw fail(400, 'BAD_JSON', 'Некорректный JSON в теле запроса');
  }
}

function openSse(req, res, clients, deps) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const client = { id: newId('sse'), res };
  clients.add(client);
  writeEvent(res, 'hello', { ok: true, service: 'mostiq-core', time: deps.now() });
  const timer = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { clients.delete(client); }
  }, 15000);
  if (typeof timer.unref === 'function') timer.unref();
  req.on('close', () => { clearInterval(timer); clients.delete(client); });
}

async function handleRequest(req, res, { handlers, token, clients, deps }) {
  const host = (req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
  if (!host || (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]')) {
    return sendJson(res, 403, { error: 'FORBIDDEN_HOST', message: 'Разрешён только loopback Host' });
  }
  const url = new URL(req.url, 'http://127.0.0.1');
  res.setHeader('x-content-type-options', 'nosniff');
  if (!isAuthorized(req, token)) return sendJson(res, 401, { error: 'UNAUTHORIZED', message: 'Нужен Bearer-токен' });
  if (url.searchParams.has('token') || url.searchParams.has('access_token')) {
    return sendJson(res, 400, { error: 'TOKEN_IN_QUERY_FORBIDDEN' });
  }
  const rawPath = (req.url || '/').split('?')[0];
  if (rawPath.includes('//') || rawPath.includes('..') || rawPath.includes('\\') || /%2e/i.test(rawPath)) {
    return sendJson(res, 400, { error: 'BAD_PATH' });
  }
  let pathname = url.pathname;
  if (pathname === '/health') pathname = '/api/v1/health';
  else if (pathname.startsWith('/api/') && !/^\/api\/v1(\/|$)/.test(pathname)) pathname = pathname.replace(/^\/api\//, '/api/v1/');
  if (SSE_PATHS.has(pathname)) {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    return openSse(req, res, clients, deps);
  }
  const match = matchRoute(pathname, req.method);
  if (!match) return sendJson(res, 404, { error: 'NOT_FOUND', path: pathname });
  if (match.methodMismatch) return sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED', path: url.pathname });
  // UX-v20 REQ-02: обрыв клиентского соединения до окончания ответа отменяет всю цепочку (search → LLM fetch).
  const ac = new AbortController();
  Object.defineProperty(req, 'signal', { value: ac.signal, configurable: true }); // defineProperty: не зависит от прототипа IncomingMessage
  if (typeof res?.on === 'function') res.on('close', () => { if (!res.writableFinished) ac.abort(); });
  const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? await readJsonBody(req) : {};
  const out = await handlers[match.route.name]({ params: match.params, query: url.searchParams, body, req });
  if (out && Buffer.isBuffer(out.body)) {
    res.writeHead(out.status || 200, { ...out.headers, 'x-content-type-options': 'nosniff', 'content-length': out.body.length });
    return res.end(out.body);
  }
  return sendJson(res, (out && out.status) || 200, out ? out.body : null);
}

function wrapHealthHandler(baseHealth, deps) {
  return (ctx) => {
    const res = baseHealth(ctx);
    const llm = getLlmStatusSnapshot(deps);
    const ws = deps.mmRealtime?.getStatusSnapshot?.() || null;
    const hasIpcSecret = Boolean(str(deps.env?.MM_SEND_IPC_SECRET).trim());
    return {
      ...res,
      body: {
        ...res.body,
        index_progress: deps.indexer?.getProgress?.() ?? null,
        mm_write_policy: hasIpcSecret ? 'confirmed_ipc_only' : 'ipc_required',
        mm_ws_status: ws ? ws.status : 'stopped',
        llm_available: Boolean(llm.llm_available),
        llm_status_reason: llm.llm_status_reason ?? null,
        llm_checked_at: llm.llm_checked_at ?? null,
      },
    };
  };
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

function acquireCoreLock(dir, now) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lockPath = path.join(dir, 'core.lock');
  if (existsSync(lockPath)) {
    let pid = 0;
    try { pid = Number(JSON.parse(readFileSync(lockPath, 'utf8'))?.pid); } catch { pid = 0; }
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && isPidAlive(pid)) {
      const err = fail(409, 'CORE_LOCKED', `EADDRINUSE: core.lock занят живым процессом PID ${pid}`);
      err.errno = 'EADDRINUSE';
      throw err;
    }
    rmSync(lockPath, { force: true });
  }
  writeFileSync(lockPath, `${JSON.stringify({ pid: process.pid, started_at: now() })}\n`, { mode: 0o600 });
  return lockPath;
}

function releaseCoreLock(lockPath) {
  try {
    const cur = JSON.parse(readFileSync(lockPath, 'utf8'));
    if (cur?.pid === process.pid) rmSync(lockPath, { force: true });
  } catch { rmSync(lockPath, { force: true }); }
}

export function createCoreServer({
  db, dataDir, token, llmClient = null, hasCustomLlmClient = false, env = process.env, now = Date.now,
  consentVerifier = null, mmSendFetch = null, llmModelsFetch = null, fetchImpl = null, llmMonitor = null, mmRealtime = null, indexer = null,
}) {
  if (!db) throw fail(400, 'DB_REQUIRED', 'Нужна рабочая БД');
  if (!str(token)) throw fail(400, 'TOKEN_REQUIRED', 'Нужен Bearer-токен');
  const clients = new Set();
  const emit = (type, payload) => {
    // Шина → индексатор: mm.synced / реконнект WS / обновление сессии будят Worker (UX-v18 REQ-04).
    try { indexer?.onBusEvent?.(type, payload); } catch { /* индексатор не должен ломать SSE */ }
    for (const client of clients) {
      try { writeEvent(client.res, type, payload); } catch { clients.delete(client); }
    }
  };
  const emitNotificationCreated = (result) => {
    if (!result || result.suppressed) return;
    const raw = result.notification || result.event || result;
    const dto = raw?.schema_version === 'notification/v1' && raw?.click
      ? raw
      : buildNotificationDto({ ...(raw?.payload || {}), ...raw, play_sound: Boolean(result.play_sound ?? result.playSound ?? raw?.play_sound) });
    emit('notification.created', {
      event: 'notification.created',
      notification: dto,
      reason: result.reason ?? dto.reason,
      play_sound: Boolean(dto.play_sound),
    });
  };
  const deps = {
    db, dataDir, token, llmClient, hasCustomLlmClient, env, now, emit, emitNotificationCreated,
    consentVerifier: typeof consentVerifier === 'function' ? consentVerifier : null,
    mmSendFetch, llmModelsFetch, fetchImpl, mmRealtime, indexer,
  };
  deps.llmMonitor = llmMonitor || getLlmMonitor(deps);
  const handlers = { ...createHandlers(deps), ...createReadStateHandlers(deps) }; // watermark-прочтение (UX-v19 REQ-05)
  handlers.health = wrapHealthHandler(handlers.health, deps);
  const server = http.createServer((req, res) => {
    handleRequest(req, res, { handlers, token, clients, deps }).catch((err) => {
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.code || 'INTERNAL', message: err.message, ...(err.reason ? { reason: err.reason } : {}) });
      else res.end();
    });
  });
  server.on('close', () => {
    for (const client of clients) { try { client.res.end(); } catch { /* сокет уже закрыт */ } }
    clients.clear();
  });
  return { server, emit, emitNotificationCreated, clients, deps };
}

export async function startServer({
  db, dataDir, port = 0, host = '127.0.0.1', token, env = process.env, llmClient = null, now = Date.now,
  consentVerifier = null, mmSendFetch = null, llmModelsFetch = null, fetchImpl = null, WebSocketImpl = null, syncFn,
} = {}) {
  if (!LOOPBACK_HOSTS.includes(str(host))) throw fail(400, 'SERVER_NON_LOOPBACK', 'Сервер слушает только loopback');
  const dir = dataDir || ensureDataDir(env);
  const lockPath = acquireCoreLock(dir, now);
  try {
    const resolvedToken = str(token || ensureServerToken(dir, env).token);
    const hasCustomLlmClient = Boolean(llmClient);
    const client = llmClient || createLlmClient({ env });
    const resolvedFetch = fetchImpl || globalThis.fetch;
    const indexer = createIndexerService({ db, dataDir: dir, dbFile: db.location?.() ?? null, fetchImpl: resolvedFetch, now });
    let closed = false;
    const core = createCoreServer({
      db, dataDir: dir, token: resolvedToken, llmClient: client, hasCustomLlmClient, env, now,
      consentVerifier, mmSendFetch, llmModelsFetch, fetchImpl: resolvedFetch, indexer,
    });
    indexer.setEmitter?.(core.emit);
    const { server, emit, emitNotificationCreated, clients, deps } = core;
    const mmRealtime = new MmRealtimeClient({ db, dataDir: dir, WebSocketImpl, syncFn, emit, emitNotificationCreated, now });
    deps.mmRealtime = mmRealtime;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(num(port, 0), '127.0.0.1', resolve);
    });
    const actualPort = server.address().port;
    const skipAutoProbe = env.MM_DISABLE_STARTUP_LLM_PROBE === '1'
      || (Boolean(process.env.NODE_TEST_CONTEXT) && !llmModelsFetch && !fetchImpl);
    if (!skipAutoProbe) void deps.llmMonitor?.probe?.().catch(() => {});
    // Порядок старта (без setTimeout-гонки): restoreMmSession → indexer.start() → sync → realtime; Worker просыпается по wake.
    void (async () => {
      let sess = null;
      const started = await bootIndexer({
        restoreSession: async () => { sess = await restoreMmSession(db, dir, { fetchImpl }); },
        start: () => indexer.start(), wake: (reason) => indexer.wake(reason), isClosed: () => closed,
      });
      if (!started || closed) return;
      if (sess?.has_session) {
        await (syncFn ? syncFn(db, dir, { fetchImpl }) : syncMmReadOnly(db, dir, { fetchImpl })).catch(() => {});
        indexer.wake('mm.synced');
      }
      await mmRealtime.start().catch(() => {});
    })().catch(() => {});
    return {
      server, emit, emitNotificationCreated, clients, mmRealtime, llmMonitor: deps.llmMonitor, indexer,
      token: resolvedToken, dataDir: dir, port: actualPort,
      url: `http://127.0.0.1:${actualPort}`,
      async close() {
        closed = true;
        mmRealtime.stop();
        deps.llmMonitor?.stop?.();
        await indexer.stop();
        getMmSendConsentStore(db, { now }).pruneExpired();
        for (const c of clients) { try { c.res.end(); } catch { /* уже закрыт */ } }
        clients.clear();
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        releaseCoreLock(lockPath);
      },
    };
  } catch (err) {
    releaseCoreLock(lockPath);
    throw err;
  }
}
