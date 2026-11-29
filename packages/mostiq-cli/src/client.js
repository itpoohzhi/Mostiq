// HTTP-клиент к локальному mm-core.	Write-маршрутов к Mattermost здесь нет физически.
import { normalizeBaseUrl } from './config.js';

export class ApiError extends Error {
  constructor(message, status = 0, body = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export class TransportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TransportError';
  }
}

const ALLOWED_METHODS = new Set(['GET', 'POST']);

function buildUrl(baseUrl, route, query) {
  const url = new URL(normalizeBaseUrl(baseUrl) + route);
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url;
}

async function parseBody(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { text };
  }
}

function errorMessage(data, status) {
  const raw = data && typeof data === 'object' ? (data.message || data.error) : null;
  if (typeof raw === 'string' && raw) return raw;
  if (raw && typeof raw === 'object' && typeof raw.message === 'string') return raw.message;
  if (typeof data?.text === 'string' && data.text) return data.text.slice(0, 200);
  return `HTTP ${status}`;
}

// call() перебирает совместимые варианты маршрутов API (404/405 -> следующий).
export function createClient(config) {
  async function request(method, route, { body, query } = {}) {
    if (!ALLOWED_METHODS.has(method)) throw new TransportError(`Метод ${method} запрещён политикой клиента`);
    const url = buildUrl(config.baseUrl, route, query);
    const headers = { accept: 'application/json' };
    if (config.token) headers.authorization = `Bearer ${config.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      const data = await parseBody(res);
      return { status: res.status, data };
    } catch (err) {
      throw new TransportError(`Не удалось обратиться к mm-core по ${url.origin}: ${err.message}`);
    }
  }

  async function call(method, routes, options = {}) {
    let last = null;
    for (const route of routes) {
      const res = await request(method, route, options);
      if (res.status === 404 || res.status === 405) {
        last = res;
        continue;
      }
      if (res.status >= 400) throw new ApiError(errorMessage(res.data, res.status), res.status, res.data);
      return res.data;
    }
    const status = last?.status ?? 404;
    throw new ApiError(errorMessage(last?.data, status), status, last?.data);
  }

  return { request, call, config };
}
