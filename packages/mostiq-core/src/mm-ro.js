// Точка контроля обращений к корпоративному Mattermost: чтение GET/HEAD и подтверждённая запись POST /api/v4/posts.
import { str, fail } from './util.js';
import { createHmac, timingSafeEqual } from 'node:crypto';

export const CORE_STARTED_AT = Date.now();
export const MM_PRESENCE_NONCE_TTL_MS = 60 * 1000;
const presenceNonces = new Map();

function verifyPresenceConsent({ status, ts, nonce, confirm_token }, action = false) {
  const now = Date.now();
  const secret = process.env.MM_SEND_IPC_SECRET;
  if (!secret || typeof status !== 'string' || (!action && !['online', 'away', 'dnd', 'offline', 'custom', 'custom_delete'].includes(status))
    || !Number.isSafeInteger(ts) || ts < CORE_STARTED_AT || ts > now || now - ts >= MM_PRESENCE_NONCE_TTL_MS
    || typeof nonce !== 'string' || !nonce.trim() || typeof confirm_token !== 'string'
    || !/^[a-f0-9]{64}$/.test(confirm_token)) {
    throw fail(403, 'MM_SEND_CONSENT_REQUIRED', 'Нужно действующее IPC-подтверждение статуса');
  }
  const expected = createHmac('sha256', secret).update(`${status}:${ts}:${nonce}`).digest();
  if (!timingSafeEqual(expected, Buffer.from(confirm_token, 'hex'))) {
    throw fail(403, 'MM_SEND_CONSENT_REQUIRED', 'Некорректная подпись статуса');
  }
  for (const [key, expiresAt] of presenceNonces) if (expiresAt <= now) presenceNonces.delete(key);
  if (presenceNonces.has(nonce)) throw fail(403, 'MM_SEND_CONSENT_REQUIRED', 'Повторное подтверждение статуса');
  presenceNonces.set(nonce, now + MM_PRESENCE_NONCE_TTL_MS);
}

export const MM_BASE_URL = 'https://mm.sberdevices.ru';
export const ALLOWED_MM_METHODS = new Set(['GET', 'HEAD']);
export const ALLOWED_MM_WRITE_PATH = '/api/v4/posts';
const ALLOWED_WRITE_VERB = 'POST';

function parseAllowedOrigin(rawOrigin) {
  let allowed;
  try {
    allowed = new URL(str(rawOrigin || MM_BASE_URL));
  } catch {
    throw fail(400, 'MM_BAD_URL', `Некорректный разрешённый origin MM: ${rawOrigin}`);
  }
  if (allowed.username || allowed.password) {
    throw fail(400, 'MM_UNSAFE_URL', 'URL Mattermost не должен содержать credentials');
  }
  const isLoopback = allowed.hostname === '127.0.0.1' || allowed.hostname === 'localhost';
  if (allowed.protocol !== 'https:' && !(allowed.protocol === 'http:' && isLoopback)) {
    throw fail(400, 'MM_BAD_PROTOCOL', 'Разрешён только HTTPS (или loopback HTTP для тестов)');
  }
  return allowed;
}

export function assertReadOnlyMm(url, method = 'GET') {
  const verb = str(method, 'GET').toUpperCase();
  if (!ALLOWED_MM_METHODS.has(verb) && !(verb === 'POST' && new URL(str(url)).pathname === '/api/v4/users/status/ids'
    && !new URL(str(url)).search && !new URL(str(url)).hash)) {
    throw fail(400, 'MM_WRITE_FORBIDDEN', `Mattermost read-only guard: метод ${verb} запрещён`);
  }
  let parsed;
  try {
    parsed = new URL(str(url));
  } catch {
    throw fail(400, 'MM_BAD_URL', `Некорректный URL MM: ${url}`);
  }
  const allowedHost = new URL(MM_BASE_URL).hostname;
  if (parsed.hostname !== allowedHost) {
    throw fail(400, 'MM_HOST_FORBIDDEN', `Разрешён только ${allowedHost}, получен ${parsed.hostname}`);
  }
  return parsed;
}

const ALLOWED_MM_REACTION_DELETE_RE = /^\/api\/v4\/users\/[A-Za-z0-9_:-]{1,64}\/posts\/[A-Za-z0-9_:-]{1,64}\/reactions\/(?:[a-z0-9_-]|%2[Bb]){1,128}$/;

// Проверка подтверждённой записи: пост — строго POST /api/v4/posts; реакция (scope='reaction') — POST /api/v4/reactions или DELETE user post reaction.
// Проверка одноразового confirm_token и HMAC X-Mostiq-Send-Consent выполняется в mm-send.js / mm-reactions.js.
export function assertConfirmedMmWrite(url, { method, confirmed = false, allowedOrigin, baseUrl = MM_BASE_URL, scope = 'post', status, action, ts, nonce, confirm_token } = {}) {
  if (confirmed !== true) {
    throw fail(400, 'MM_SEND_CONFIRMATION_REQUIRED', 'Отправка в Mattermost требует явного подтверждения (confirmed === true)');
  }
  if (!['post', 'reaction', 'presence', 'sidebar'].includes(scope)) {
    throw fail(403, 'MM_WRITE_FORBIDDEN', `Неизвестная область записи в Mattermost: ${str(scope) || 'пусто'}`);
  }
  const verb = str(method === undefined ? ALLOWED_WRITE_VERB : method).toUpperCase();
  if (scope === 'post' && verb !== ALLOWED_WRITE_VERB) {
    throw fail(403, 'MM_WRITE_FORBIDDEN', `Для записи в Mattermost разрешён только ${ALLOWED_WRITE_VERB}, получен ${verb || 'пустой метод'}`);
  }
  if (scope === 'reaction' && verb !== 'POST' && verb !== 'DELETE') {
    throw fail(403, 'MM_WRITE_FORBIDDEN', `Для реакций Mattermost разрешены только POST/DELETE, получен ${verb || 'пустой метод'}`);
  }
  let parsed;
  try {
    parsed = new URL(str(url));
  } catch {
    throw fail(400, 'MM_BAD_URL', `Некорректный URL MM: ${url}`);
  }
  if (parsed.username || parsed.password) {
    throw fail(400, 'MM_UNSAFE_URL', 'URL Mattermost не должен содержать credentials');
  }
  const allowed = parseAllowedOrigin(allowedOrigin || baseUrl || MM_BASE_URL);
  if (parsed.origin !== allowed.origin) {
    throw fail(400, 'MM_HOST_FORBIDDEN', `Разрешён только origin ${allowed.origin}, получен ${parsed.origin}`);
  }
  if (scope === 'presence') {
    const custom = parsed.pathname === '/api/v4/users/me/status/custom';
    if (!(custom ? ['PUT', 'DELETE'].includes(verb) && ['custom', 'custom_delete'].includes(status)
      : verb === 'PUT' && parsed.pathname === '/api/v4/users/me/status' && ['online', 'away', 'dnd', 'offline'].includes(status)) || parsed.search || parsed.hash) {
      throw fail(403, 'MM_WRITE_PATH_FORBIDDEN', 'Для статуса разрешён только PUT /api/v4/users/me/status');
    }
    verifyPresenceConsent({ status, ts, nonce, confirm_token });
    return parsed;
  }
  if (scope === 'sidebar') {
    const allowedPath = (verb === 'POST' && parsed.pathname === '/api/v4/users/me/preferences')
      || (['POST', 'PUT'].includes(verb) && /^\/api\/v4\/users\/me\/teams\/[A-Za-z0-9_-]+\/channels\/categories(?:\/[A-Za-z0-9_-]+)?$/.test(parsed.pathname));
    if (!allowedPath || parsed.search || parsed.hash) throw fail(403, 'MM_WRITE_PATH_FORBIDDEN', 'Запрещённый путь бокового меню');
    verifyPresenceConsent({ status: `sidebar:${action || parsed.pathname}`, ts, nonce, confirm_token }, true);
    return parsed;
  }
  if (scope === 'reaction') {
    const okReaction = (verb === 'POST' && parsed.pathname === '/api/v4/reactions')
      || (verb === 'DELETE' && ALLOWED_MM_REACTION_DELETE_RE.test(parsed.pathname));
    if (!okReaction) {
      throw fail(403, 'MM_WRITE_PATH_FORBIDDEN', `Запрещённый путь реакции MM: ${verb} ${parsed.pathname}`);
    }
    return parsed;
  }
  if (parsed.pathname !== ALLOWED_MM_WRITE_PATH) {
    throw fail(403, 'MM_WRITE_PATH_FORBIDDEN', `Для записи в Mattermost разрешён только путь ${ALLOWED_MM_WRITE_PATH}, получен ${parsed.pathname}`);
  }
  return parsed;
}

export async function mmGet(pathname, { token = '', fetchImpl, method = 'GET', baseUrl = MM_BASE_URL } = {}) {
  const url = new URL(str(pathname), baseUrl).toString();
  assertReadOnlyMm(url, method);
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw fail(500, 'MM_NO_FETCH', 'Нет доступного fetch');
  const headers = { accept: 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await doFetch(url, { method: str(method, 'GET').toUpperCase(), headers });
  if (!res || res.ok === false) throw fail(502, 'MM_HTTP_ERROR', `MM HTTP ${res ? res.status : 'нет ответа'}`);
  return res.json();
}
