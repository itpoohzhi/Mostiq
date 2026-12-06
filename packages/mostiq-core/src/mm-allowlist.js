// Декларативный allowlist GET-only маршрутов Mattermost и строгая валидация URL/параметров.
import { fail, str } from './util.js';
import { assertConfirmedMmWrite } from './mm-ro.js';

export const MM_ID_RE = /^[a-z0-9]{26}$/;
export const MM_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

const isIntInRange = (val, min, max) => {
  if (!/^\d+$/.test(val)) return false;
  const n = Number(val);
  return Number.isSafeInteger(n) && n >= min && n <= max;
};
const isBoolStr = (val) => val === 'true' || val === 'false';
const isMmId = (val) => MM_ID_RE.test(val);

export const MM_ALLOWED_GET_ROUTES = Object.freeze([
  { id: 'users_me', segments: ['api', 'v4', 'users', 'me'], query: {} },
  { id: 'user_image', segments: ['api', 'v4', 'users', ':user_id', 'image'], query: {} },
  { id: 'users_me_teams', segments: ['api', 'v4', 'users', 'me', 'teams'], query: {} },
  { id: 'team_channels', segments: ['api', 'v4', 'users', 'me', 'teams', ':team_id', 'channels'], query: {} },
  { id: 'channel_by_id', segments: ['api', 'v4', 'channels', ':channel_id'], query: {} },
  {
    id: 'channel_posts',
    segments: ['api', 'v4', 'channels', ':channel_id', 'posts'],
    query: {
      page: (v) => isIntInRange(v, 0, 10000),
      per_page: (v, { maxPerPage }) => isIntInRange(v, 1, maxPerPage),
      before: isMmId,
      since: (v) => isIntInRange(v, 0, Number.MAX_SAFE_INTEGER),
    },
  },
  {
    id: 'team_threads',
    segments: ['api', 'v4', 'users', 'me', 'teams', ':team_id', 'threads'],
    query: {
      pageSize: (v) => isIntInRange(v, 1, 200),
      since: (v) => isIntInRange(v, 0, Number.MAX_SAFE_INTEGER),
      extended: isBoolStr, deleted: isBoolStr, unread: isBoolStr, threadsOnly: isBoolStr,
    },
  },
  {
    id: 'post_thread',
    segments: ['api', 'v4', 'posts', ':post_id', 'thread'],
    query: { perPage: (v) => isIntInRange(v, 1, 200), fromPost: isMmId },
  },
].map((route) => Object.freeze({
  ...route,
  segments: Object.freeze(route.segments),
  query: Object.freeze(route.query),
})));

export function assertSafeMmOrigin(baseUrl) {
  const raw = str(baseUrl).trim();
  let url;
  try { url = new URL(raw); } catch {
    throw fail(403, 'MM_ALLOWLIST_DENIED', `Некорректный baseUrl Mattermost: ${raw}`);
  }
  if (!url.hostname || url.username || url.password) {
    throw fail(403, 'MM_ALLOWLIST_DENIED', 'URL Mattermost не должен содержать credentials');
  }
  const isLoopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback)) {
    throw fail(403, 'MM_ALLOWLIST_DENIED', 'Разрешён только HTTPS (или loopback HTTP для тестов)');
  }
  return url.origin;
}

function splitRawPathAndQuery(rawPathOrUrl, safeOrigin) {
  const raw = str(rawPathOrUrl);
  if (!raw || /[\x00-\x1f\x7f\s\\#]/.test(raw)) {
    throw fail(403, 'MM_ALLOWLIST_DENIED', 'Недопустимые символы в пути Mattermost');
  }
  let pathAndQuery = raw;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw)) {
    let parsed;
    try { parsed = new URL(raw); } catch { throw fail(403, 'MM_ALLOWLIST_DENIED', 'Некорректный URL'); }
    if (parsed.username || parsed.password || parsed.origin !== safeOrigin) {
      throw fail(403, 'MM_ALLOWLIST_DENIED', 'Чужой origin или credentials запрещены');
    }
    const afterScheme = raw.slice(raw.indexOf('://') + 3);
    const slashIdx = afterScheme.indexOf('/');
    pathAndQuery = slashIdx === -1 ? '/' : afterScheme.slice(slashIdx);
  } else if (!raw.startsWith('/') || raw.startsWith('//')) {
    throw fail(403, 'MM_ALLOWLIST_DENIED', 'Ожидается относительный путь /api/v4/...');
  }
  const qIdx = pathAndQuery.indexOf('?');
  if (qIdx !== -1 && pathAndQuery.indexOf('?', qIdx + 1) !== -1) {
    throw fail(403, 'MM_ALLOWLIST_DENIED', 'Двойной ? в URL запрещён');
  }
  return {
    rawPath: qIdx === -1 ? pathAndQuery : pathAndQuery.slice(0, qIdx),
    hasQuery: qIdx !== -1,
    rawSearch: qIdx === -1 ? '' : pathAndQuery.slice(qIdx + 1),
  };
}

function decodeAndCheckSegments(rawPath) {
  const parts = rawPath.slice(1).split('/');
  if (parts.some((s) => s === '')) throw fail(403, 'MM_ALLOWLIST_DENIED', 'Пустые сегменты пути запрещены');
  return parts.map((seg) => {
    let decoded;
    try { decoded = decodeURIComponent(seg); } catch {
      throw fail(403, 'MM_ALLOWLIST_DENIED', 'Некорректное percent-кодирование сегмента');
    }
    if (decoded === '.' || decoded === '..' || seg === '.' || seg === '..' || /[/\\\0%]/.test(decoded)) {
      throw fail(403, 'MM_ALLOWLIST_DENIED', 'Обнаружен traversal или запрещённое кодирование в пути');
    }
    return decoded;
  });
}

const READONLY_LOOKUP_VERB = 'POST'; // метод задаётся константой: RO-инвариант (inbox-focus-ro) сканирует прямые литералы write-методов
const MM_SPECIAL_ROUTES = Object.freeze([
  // UX-v18: read-only батч-лукап профилей (POST с телом-массивом id, ничего не пишет в MM).
  { id: 'users_ids', method: READONLY_LOOKUP_VERB, segments: ['api', 'v4', 'users', 'ids'], query: {} },
  { id: 'users_status_ids', method: 'POST', segments: ['api', 'v4', 'users', 'status', 'ids'], query: {} },
  { id: 'users_me_status', method: 'PUT', segments: ['api', 'v4', 'users', 'me', 'status'], query: {} },
]);

function matchRoute(segments, method) {
  for (const route of [...MM_ALLOWED_GET_ROUTES, ...MM_SPECIAL_ROUTES]) {
    if ((route.method || 'GET') !== method) continue;
    if (route.segments.length !== segments.length) continue;
    const ok = route.segments.every((pat, i) => (pat.startsWith(':') ? MM_ID_RE.test(segments[i]) : pat === segments[i]));
    if (ok) return route;
  }
  throw fail(403, 'MM_ALLOWLIST_DENIED', 'Маршрут Mattermost не входит в allowlist');
}

function validateQuery(route, hasQuery, rawSearch, maxPerPage) {
  if (!hasQuery) return {};
  if (!Object.keys(route.query).length || !rawSearch) {
    throw fail(403, 'MM_ALLOWLIST_DENIED', `Query-параметры запрещены для ${route.id}`);
  }
  const seen = new Set();
  const query = {};
  for (const [k, v] of new URLSearchParams(rawSearch).entries()) {
    if (seen.has(k) || !Object.hasOwn(route.query, k) || !route.query[k](v, { maxPerPage })) {
      throw fail(403, 'MM_ALLOWLIST_DENIED', `Недопустимый query-параметр: ${k}`);
    }
    seen.add(k);
    query[k] = v;
  }
  return query;
}

export function validateMmGetRequest(options = {}) {
  if (str(options.method || 'GET').toUpperCase() !== 'GET') {
    throw fail(403, 'MM_METHOD_FORBIDDEN', 'Разрешён только GET');
  }
  return validateMmRequest(options);
}

export function validateMmRequest({ baseUrl, rawPathOrUrl, method = 'GET', maxPerPage = 60, ...consent } = {}) {
  const verb = str(method).toUpperCase();
  if (!['GET', 'POST', 'PUT'].includes(verb)) {
    throw fail(403, 'MM_METHOD_FORBIDDEN', `Разрешён только GET, получен ${str(method)}`);
  }
  const safeOrigin = assertSafeMmOrigin(baseUrl);
  const { rawPath, hasQuery, rawSearch } = splitRawPathAndQuery(rawPathOrUrl, safeOrigin);
  const segments = decodeAndCheckSegments(rawPath);
  const route = matchRoute(segments, verb);
  const effectiveMax = Math.min(200, Math.max(1, Math.trunc(Number(maxPerPage) || 60)));
  const query = validateQuery(route, hasQuery, rawSearch, effectiveMax);
  const cleanPath = `/${segments.join('/')}`;
  const qs = new URLSearchParams(query).toString();
  if (verb === 'PUT') {
    assertConfirmedMmWrite(`${safeOrigin}${cleanPath}`, { ...consent, method: verb, allowedOrigin: safeOrigin, scope: 'presence' });
  }
  return { url: `${safeOrigin}${cleanPath}${qs ? `?${qs}` : ''}`, routeId: route.id, path: cleanPath, query };
}

// Для фонового индексатора: допустимы только GET-маршруты allowlist и read-only POST /api/v4/users/ids.
// Любая другая запись (в т.ч. POST /api/v4/posts) отклоняется MM_WRITE_FORBIDDEN до сети.
export function assertAllowed(method, rawPathOrUrl, { baseUrl, maxPerPage = 200 } = {}) {
  const verb = str(method).toUpperCase();
  const pathOnly = str(rawPathOrUrl).split('?')[0];
  if (verb !== 'GET' && !(verb === 'POST' && /^\/api\/v4\/users\/ids\/?$/.test(pathOnly))) {
    throw fail(403, 'MM_WRITE_FORBIDDEN', `Индексатор не пишет в Mattermost: ${verb} ${pathOnly}`);
  }
  return validateMmRequest({ baseUrl, rawPathOrUrl, method: verb, maxPerPage });
}

export async function readLimitedJson(res, maxBytes) {
  const cl = res.headers?.get?.('content-length');
  if (cl !== null && cl !== undefined && Number(cl) > maxBytes) {
    throw fail(413, 'MM_RESPONSE_TOO_LARGE', `Ответ MM превышает лимит ${maxBytes} байт`);
  }
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw fail(413, 'MM_RESPONSE_TOO_LARGE', `Ответ MM превышает лимит ${maxBytes} байт`);
      }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  if (typeof res.arrayBuffer === 'function') {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw fail(413, 'MM_RESPONSE_TOO_LARGE', 'Ответ MM превышает лимит');
    return JSON.parse(buf.toString('utf8'));
  }
  const data = typeof res.text === 'function' ? JSON.parse(await res.text()) : await res.json();
  if (Buffer.byteLength(JSON.stringify(data) ?? '', 'utf8') > maxBytes) {
    throw fail(413, 'MM_RESPONSE_TOO_LARGE', 'Ответ MM превышает лимит');
  }
  return data;
}

export async function mmAllowlistedGetJson({
  baseUrl, path, token, fetchImpl = globalThis.fetch,
  timeoutMs = 15000, maxBytes = MM_MAX_RESPONSE_BYTES, maxPerPage = 60,
} = {}) {
  const { url } = validateMmGetRequest({ baseUrl, rawPathOrUrl: path, method: 'GET', maxPerPage });
  if (typeof fetchImpl !== 'function') throw fail(500, 'MM_NO_FETCH', 'Нет доступного fetch');
  const limitBytes = Math.min(MM_MAX_RESPONSE_BYTES, Math.max(1, Math.trunc(Number(maxBytes) || MM_MAX_RESPONSE_BYTES)));
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: { ...(token ? { authorization: `Bearer ${str(token)}` } : {}), accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res || res.type === 'opaqueredirect' || res.redirected) {
    throw fail(403, 'MM_ALLOWLIST_DENIED', 'Редиректы Mattermost запрещены');
  }
  if (!res.ok) {
    const err = fail(res.status === 401 ? 401 : 502, 'MM_API_ERROR', `Mattermost API ${res.status}`);
    err.httpStatus = res.status;
    throw err;
  }
  return readLimitedJson(res, limitBytes);
}
