// Клиент локального mostiq-core для MCP: только loopback, только чтение конфигурации.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export class ConfigError extends Error {
  constructor(message) { super(message); this.name = 'ConfigError'; }
}

export class ApiError extends Error {
  constructor(message, status = 0, body = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }
}

export class TransportError extends Error {
  constructor(message) { super(message); this.name = 'TransportError'; }
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PATCH', 'DELETE']);
const enc = (id) => encodeURIComponent(String(id));

function readText(file) {
  try {
    const text = readFileSync(file, 'utf8').trim();
    return text || null;
  } catch {
    return null;
  }
}

function resolveDataDir(env) {
  if (env.MM_CLIENT_DATA_DIR) return path.resolve(env.MM_CLIENT_DATA_DIR);
  return path.join(homedir(), 'work', 'mm-client-data', env.MM_CLIENT_TRACK || 'poc-electron');
}

function urlFromServerJson(dir) {
  const text = readText(path.join(dir, 'server.json'));
  if (!text) return null;
  let info;
  try { info = JSON.parse(text); } catch { throw new ConfigError(`Некорректный server.json в ${dir}`); }
  if (info?.url) return String(info.url);
  if (info?.baseUrl) return String(info.baseUrl);
  if (info?.port) return `http://${info.host || '127.0.0.1'}:${info.port}`;
  return null;
}

export function normalizeBaseUrl(raw) {
  let value = String(raw ?? '').trim();
  if (!value) throw new ConfigError('Пустой URL mm-core');
  if (/^:?\d+$/.test(value)) value = `http://127.0.0.1:${value.replace(':', '')}`;
  let url;
  try { url = new URL(value); } catch { throw new ConfigError(`Некорректный URL mm-core: ${raw}`); }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!LOOPBACK.has(host)) throw new ConfigError(`mm-core должен быть на loopback (127.0.0.1/localhost), получено: ${url.hostname}`);
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

export function resolveConfig(_flags = {}, env = process.env) {
  const dir = resolveDataDir(env);
  const baseUrl = normalizeBaseUrl(env.MM_CLIENT_URL || urlFromServerJson(dir) || 'http://127.0.0.1:8787');
  const token = (env.MM_CLIENT_TOKEN || '').trim()
    || readText(path.join(dir, 'api.token'))
    || readText(path.join(dir, 'api-token'));
  const timeoutMs = Number(env.MM_CLIENT_TIMEOUT || 15000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new ConfigError('Некорректный MM_CLIENT_TIMEOUT');
  return { dataDir: dir, baseUrl, token, timeoutMs };
}

function errorMessage(data, status) {
  const raw = data && typeof data === 'object' ? (data.message || data.error) : null;
  if (typeof raw === 'string' && raw) return raw;
  if (raw && typeof raw === 'object' && typeof raw.message === 'string') return raw.message;
  return `HTTP ${status}`;
}

async function request(config, method, route, { body, query } = {}) {
  if (!ALLOWED_METHODS.has(method)) throw new TransportError(`Метод ${method} запрещён политикой клиента`);
  const url = new URL(normalizeBaseUrl(config.baseUrl) + route);
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  const headers = { accept: 'application/json' };
  if (config.token) headers.authorization = `Bearer ${config.token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  try {
    const res = await fetch(url, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    const text = await res.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = { text }; } }
    return { status: res.status, data };
  } catch (err) {
    throw new TransportError(`Не удалось обратиться к mm-core по ${url.origin}: ${err.message}`);
  }
}

export function createClient(config) {
  async function call(method, routes, options = {}) {
    let last = null;
    for (const route of routes) {
      const res = await request(config, method, route, options);
      if (res.status === 404 || res.status === 405) { last = res; continue; }
      if (res.status >= 400) throw new ApiError(errorMessage(res.data, res.status), res.status, res.data);
      return res.data;
    }
    const status = last?.status ?? 404;
    throw new ApiError(errorMessage(last?.data, status), status, last?.data);
  }
  return {
    call,
    config,
    me: () => call('GET', ['/api/v1/me', '/api/me']),
    search: (q, { limit, llm } = {}) => call('GET', ['/api/v1/search', '/api/search', '/search'], { query: { q, limit, llm: llm ? 1 : undefined } }),
    listVisited: (limit) => call('GET', ['/api/v1/search/visited'], { query: { limit } }),
    markVisited: (body) => call('POST', ['/api/v1/search/visited'], { body }),
    clearVisited: (query) => call('DELETE', ['/api/v1/search/visited'], { query }),
    enrichThread: (id) => call('POST', [`/api/v1/threads/${enc(id)}/passport/enrich`, `/api/threads/${enc(id)}/passport/enrich`], { body: { threadId: id } }),
    setChannelNotifications: (id, body) => call('PATCH', [`/api/v1/channels/${enc(id)}/notifications`], { body }),
    detectAlerts: (body = {}) => call('POST', ['/api/v1/channels/detect-alerts'], { body }),
    getNotificationSettings: () => call('GET', ['/api/v1/settings/notifications']),
    updateNotificationSettings: (body) => call('PATCH', ['/api/v1/settings/notifications'], { body }),
    getLlmSettings: () => call('GET', ['/api/v1/settings/llm']),
    updateLlmSettings: (body) => call('PATCH', ['/api/v1/settings/llm'], { body }),
    testLlm: () => call('POST', ['/api/v1/settings/llm/test'], { body: {} }),
  };
}
