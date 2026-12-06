// Presence Mattermost: батч-статусы (POST /users/status/ids + POST /users/ids для customStatus), TTL-кэш и запись своего статуса.
// Запись (setMyStatus) сама НЕ проверяет согласие пользователя: confirm_token + HMAC обязан проверить вызывающий HTTP-слой.
import { readMeUserId } from './identity.js';
import { buildCustomStatusPayload, normalizePresenceStatus, toPresenceDto } from './mm-presence-normalize.js';
import { assertSafeMmUrl, getMmSession } from './mm-session.js';
import { readSecretFile } from './secret-store.js';
import { fail, num, str } from './util.js';

export { normalizeCustomStatus, normalizePresenceStatus } from './mm-presence-normalize.js';

export const PRESENCE_TTL_MS = 30_000;
export const PRESENCE_BATCH_MAX = 100; // потолок MM на один POST /users/status/ids и /users/ids
const MM_TOKEN_FILE = 'mm-session-token';
const MM_FETCH_TIMEOUT_MS = 15_000; // как в mm-session.js / mm-reactions.js
const SAFE_USER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function validateIds(userIds) {
  const list = Array.isArray(userIds) ? userIds : [];
  if (list.length === 0) throw fail(400, 'INVALID_USER_IDS', 'Нужен непустой список id пользователей');
  for (const id of list) {
    if (typeof id !== 'string' || !SAFE_USER_ID_RE.test(id)) throw fail(400, 'INVALID_USER_IDS', 'Недопустимый id пользователя');
  }
  return [...new Set(list)];
}

const chunk = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
const byKey = (rows, key) => new Map((Array.isArray(rows) ? rows : []).filter((r) => r && typeof r[key] === 'string').map((r) => [r[key], r]));

export function createPresenceService({ db, dataDir, fetchImpl = globalThis.fetch, now = Date.now, ttlMs = PRESENCE_TTL_MS } = {}) {
  const clock = () => num(typeof now === 'function' ? now() : now, Date.now());
  const cache = new Map(); // user_id -> { dto, expiresAt }
  const inflight = new Map(); // user_id -> Promise<dto>
  const userEpoch = new Map(); // user_id -> счетчик инвалидации (защита от гонки setMyStatus vs fetchBatch)
  let cacheOrigin = '';
  let cacheEpoch = 0;

  function connection() {
    const session = getMmSession(db, dataDir);
    const token = session.has_session ? str(readSecretFile(dataDir, MM_TOKEN_FILE)).trim() : '';
    if (!token) throw fail(401, 'MM_NOT_CONNECTED', 'Сессия Mattermost не подключена');
    const origin = assertSafeMmUrl(session.mm_url);
    if (cacheOrigin && cacheOrigin !== origin) { cacheEpoch += 1; cache.clear(); inflight.clear(); userEpoch.clear(); }
    cacheOrigin = origin;
    return { origin, token };
  }

  // Тело ответа апстрима в сообщение не попадает: оно может эхом вернуть токен.
  async function mmRequest({ origin, token }, method, apiPath, body) {
    if (typeof fetchImpl !== 'function') throw fail(500, 'MM_NO_FETCH', 'Нет доступного fetch');
    const res = await fetchImpl(`${origin}${apiPath}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(MM_FETCH_TIMEOUT_MS),
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const ok = typeof res?.ok === 'boolean' ? res.ok : (res?.status >= 200 && res?.status < 300);
    if (!ok) throw fail(res?.status === 401 ? 401 : 502, 'MM_PRESENCE_HTTP_ERROR', `Mattermost HTTP ${res?.status ?? 'ERR'}`);
    return res.json().catch(() => null);
  }

  async function fetchBatch(conn, ids) {
    const [statuses, users] = await Promise.all([
      mmRequest(conn, 'POST', '/api/v4/users/status/ids', ids),
      mmRequest(conn, 'POST', '/api/v4/users/ids', ids),
    ]);
    const statusById = byKey(statuses, 'user_id');
    const userById = byKey(users, 'id');
    const at = clock();
    return ids.map((id) => toPresenceDto(id, statusById.get(id), userById.get(id), { now: () => at }));
  }

  async function getPresence(userIds) {
    const ids = validateIds(userIds);
    const conn = connection();
    const at = clock();
    const result = new Map();
    const waits = [];
    const misses = [];
    for (const id of ids) {
      const hit = cache.get(id);
      if (hit && at < hit.expiresAt) result.set(id, hit.dto);
      else if (inflight.has(id)) waits.push(inflight.get(id).then((dto) => result.set(id, dto)));
      else misses.push(id);
    }
    for (const part of chunk(misses, PRESENCE_BATCH_MAX)) {
      const batchEpoch = cacheEpoch;
      const batchUserEpochs = new Map(part.map((id) => [id, userEpoch.get(id) || 0]));
      const batch = fetchBatch(conn, part).then((dtos) => {
        if (conn.origin === cacheOrigin && batchEpoch === cacheEpoch) {
          const expiresAt = clock() + Math.max(0, num(ttlMs, PRESENCE_TTL_MS));
          for (const dto of dtos) {
            if ((userEpoch.get(dto.user_id) || 0) === batchUserEpochs.get(dto.user_id)) {
              cache.set(dto.user_id, { dto, expiresAt });
            }
          }
        }
        return dtos;
      });
      const sharedById = new Map();
      const release = () => {
        for (const [id, shared] of sharedById) {
          if (inflight.get(id) === shared) inflight.delete(id);
        }
      };
      batch.then(release, release);
      part.forEach((id, i) => {
        const shared = batch.then((dtos) => dtos[i]);
        shared.catch(() => {}); // без ожидающих ошибка уходит через waits, а не в unhandledRejection
        sharedById.set(id, shared);
        inflight.set(id, shared);
      });
      waits.push(batch.then((dtos) => dtos.forEach((dto) => result.set(dto.user_id, dto))));
    }
    await Promise.all(waits);
    return ids.map((id) => result.get(id));
  }

  // setMyStatus({ status, dnd_end_time, customStatus }): PUT /users/me/status (+ /status/custom, если customStatus передан явно; null = сброс).
  async function setMyStatus({ status, dnd_end_time: dndEndTime, customStatus } = {}) {
    if (typeof status !== 'string' || normalizePresenceStatus(status) !== status) {
      throw fail(400, 'INVALID_PRESENCE_STATUS', 'Статус должен быть online|away|dnd|offline');
    }
    const meId = str(readMeUserId(db)).trim();
    if (!meId) throw fail(401, 'MM_USER_UNKNOWN', 'Неизвестен текущий пользователь Mattermost');
    const conn = connection();
    const dndEnd = Math.trunc(num(dndEndTime, 0)); // unix-секунды, как у MM
    const customPayload = customStatus == null ? null : buildCustomStatusPayload(customStatus, { now: clock });
    if (customStatus != null && !customPayload) throw fail(400, 'INVALID_CUSTOM_STATUS', 'customStatus пуст или уже истёк');
    await mmRequest(conn, 'PUT', '/api/v4/users/me/status', {
      user_id: meId, status, ...(status === 'dnd' && dndEnd > 0 ? { dnd_end_time: dndEnd } : {}),
    });
    let custom;
    try {
      if (customStatus === null) {
        await mmRequest(conn, 'DELETE', '/api/v4/users/me/status/custom');
        custom = null;
      } else if (customPayload) {
        await mmRequest(conn, 'PUT', '/api/v4/users/me/status/custom', customPayload);
        custom = customPayload;
      }
    } finally {
      userEpoch.set(meId, (userEpoch.get(meId) || 0) + 1);
      cache.delete(meId);
      inflight.delete(meId);
    }
    return { ok: true, status, ...(custom === undefined ? {} : { custom_status: custom }) };
  }

  async function getMyStatus() {
    const meId = str(readMeUserId(db));
    if (!meId || !dataDir || !getMmSession(db, dataDir).has_session) return { user_id: meId, status: 'offline', custom_status: null };
    return (await getPresence([meId]))[0];
  }
  async function setMyCustomStatus({ customStatus } = {}) {
    const meId = str(readMeUserId(db));
    if (!meId) throw fail(401, 'MM_USER_UNKNOWN', 'Неизвестен текущий пользователь Mattermost');
    const payload = customStatus === null ? null : buildCustomStatusPayload(customStatus, { now: clock });
    if (customStatus !== null && !payload) throw fail(400, 'INVALID_CUSTOM_STATUS', 'Нужен непустой customStatus');
    try { await mmRequest(connection(), payload === null ? 'DELETE' : 'PUT', '/api/v4/users/me/status/custom', payload ?? undefined); }
    finally { userEpoch.set(meId, (userEpoch.get(meId) || 0) + 1); cache.delete(meId); inflight.delete(meId); }
    return { ok: true, user_id: meId, custom_status: payload };
  }
  return { getPresence, getMyStatus, setMyStatus, setMyCustomStatus, clearCache: () => { cacheEpoch += 1; cache.clear(); inflight.clear(); userEpoch.clear(); } };
}
