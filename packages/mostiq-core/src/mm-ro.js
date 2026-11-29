// Единственная точка обращения к корпоративному Mattermost: только GET/HEAD. Write-маршрутов нет.
import { str, fail } from './util.js';

export const MM_BASE_URL = 'https://mm.sberdevices.ru';
export const ALLOWED_MM_METHODS = new Set(['GET', 'HEAD']);

export function assertReadOnlyMm(url, method = 'GET') {
  const verb = str(method, 'GET').toUpperCase();
  if (!ALLOWED_MM_METHODS.has(verb)) {
    throw fail(400, 'MM_WRITE_FORBIDDEN', `Mattermost строго read-only, метод ${verb} запрещён`);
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
