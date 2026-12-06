// HTTP-клиент индексатора к MM: только allowlist (GET + read-only POST /users/ids), timeout, Retry-After, без редиректов.
import { assertAllowed, assertSafeMmOrigin, readLimitedJson, MM_ID_RE } from './mm-allowlist.js';
import { REQ_TIMEOUT_MS, USERS_BATCH } from './indexer-plan.js';
import { fail, str } from './util.js';

const parseRetryAfter = (res) => {
  const raw = res?.headers?.get?.('retry-after');
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(secs, 3600) * 1000;
  const at = Date.parse(raw || '');
  return Number.isFinite(at) ? Math.min(Math.max(0, at - Date.now()), 3600_000) : 0;
};

// `signal` — внешний AbortSignal (shutdown Worker-а), объединяется с тайм-аутом запроса.
export function createMmClient({ baseUrl, token = '', fetchImpl = globalThis.fetch, timeoutMs = REQ_TIMEOUT_MS, signal = null } = {}) {
  const origin = assertSafeMmOrigin(baseUrl);
  if (typeof fetchImpl !== 'function') throw fail(500, 'MM_NO_FETCH', 'Нет доступного fetch');
  const call = async (method, path, body) => {
    const { url } = assertAllowed(method, path, { baseUrl: origin });
    const headers = { accept: 'application/json', ...(token ? { authorization: `Bearer ${str(token)}` } : {}) };
    if (body !== undefined) headers['content-type'] = 'application/json';
    // MM_TIMEOUT вместо числового '23' (DOMException.code): тайм-аут нормализуется ниже.
    let res;
    try {
      res = await fetchImpl(url, {
        method, headers, redirect: 'error',
        signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || String(err?.code) === '23') {
        throw Object.assign(new Error('MM request timeout'), { code: 'MM_TIMEOUT', cause: err });
      }
      throw err;
    }
    if (!res || res.type === 'opaqueredirect' || res.redirected) throw fail(403, 'MM_ALLOWLIST_DENIED', 'Редиректы Mattermost запрещены');
    if (!res.ok) {
      const err = fail(res.status === 401 ? 401 : 502, 'MM_API_ERROR', `Mattermost API ${res.status}`);
      err.httpStatus = res.status;
      if (res.status === 429) err.retryAfterMs = parseRetryAfter(res);
      throw err;
    }
    return readLimitedJson(res, 8 * 1024 * 1024);
  };
  return {
    origin,
    getJson: (path) => call('GET', path),
    // Профили по id (read-only лукап). Невалидные id отбрасываются до сети.
    postUsersByIds: (ids) => {
      const list = [...new Set((ids || []).map(str).filter((id) => MM_ID_RE.test(id)))].slice(0, USERS_BATCH);
      return list.length ? call('POST', '/api/v4/users/ids', list) : Promise.resolve([]);
    },
  };
}
