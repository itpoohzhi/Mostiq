// HTTP+SSE сервер: только 127.0.0.1, обязательный Bearer-токен (файл 0600 в MM_CLIENT_DATA_DIR).
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { createHandlers, matchRoute } from './api.js';
import { createLlmClient } from './llm.js';
import { restoreMmSession } from './mm-session.js';
import { ensureDataDir, ensureServerToken } from './paths.js';
import { newId, str, num, fail } from './util.js';

const SSE_PATHS = new Set(['/events/stream', '/api/v1/events/stream']);
const MAX_BODY_BYTES = 1024 * 1024;
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'];

export const SSE_EVENT_TYPES = [
  'hello',
  'search.visited',
  'passport.updated',
  'passport.enriched',
  'triage.updated',
  'mute.created',
  'mute.undone',
  'settings.updated',
  'notification.created',
  'notification.action',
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
  const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) ? await readJsonBody(req) : {};
  const out = await handlers[match.route.name]({ params: match.params, query: url.searchParams, body, req });
  return sendJson(res, (out && out.status) || 200, out ? out.body : null);
}

export function createCoreServer({ db, dataDir, token, llmClient = null, hasCustomLlmClient = false, env = process.env, now = Date.now }) {
  if (!db) throw fail(400, 'DB_REQUIRED', 'Нужна рабочая БД');
  if (!str(token)) throw fail(400, 'TOKEN_REQUIRED', 'Нужен Bearer-токен');
  const clients = new Set();
  const emit = (type, payload) => {
    for (const client of clients) {
      try { writeEvent(client.res, type, payload); } catch { clients.delete(client); }
    }
  };
  const emitNotificationCreated = (result) => {
    if (result && !result.suppressed) {
      emit('notification.created', { event: result.event, reason: result.reason, play_sound: Boolean(result.playSound) });
    }
  };
  const deps = { db, dataDir, token, llmClient, hasCustomLlmClient, env, now, emit, emitNotificationCreated };
  const handlers = createHandlers(deps);
  const server = http.createServer((req, res) => {
    handleRequest(req, res, { handlers, token, clients, deps }).catch((err) => {
      if (!res.headersSent) sendJson(res, err.status || 500, { error: err.code || 'INTERNAL', message: err.message });
      else res.end();
    });
  });
  server.on('close', () => {
    for (const client of clients) { try { client.res.end(); } catch { /* сокет уже закрыт */ } }
    clients.clear();
  });
  return { server, emit, emitNotificationCreated, clients, deps };
}

export async function startServer({ db, dataDir, port = 0, host = '127.0.0.1', token, env = process.env, llmClient = null, now = Date.now } = {}) {
  if (!LOOPBACK_HOSTS.includes(str(host))) throw fail(400, 'SERVER_NON_LOOPBACK', 'Сервер слушает только loopback');
  const dir = dataDir || ensureDataDir(env);
  const resolvedToken = str(token || ensureServerToken(dir, env).token);
  const hasCustomLlmClient = Boolean(llmClient);
  const client = llmClient || createLlmClient({ env });
  const { server, emit, emitNotificationCreated, clients } = createCoreServer({
    db, dataDir: dir, token: resolvedToken, llmClient: client, hasCustomLlmClient, env, now,
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(num(port, 0), '127.0.0.1', resolve);
  });
  const actualPort = server.address().port;
  restoreMmSession(db, dir).catch(() => {});
  return {
    server, emit, emitNotificationCreated, clients, token: resolvedToken, dataDir: dir, port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    async close() {
      for (const c of clients) { try { c.res.end(); } catch { /* уже закрыт */ } }
      clients.clear();
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
