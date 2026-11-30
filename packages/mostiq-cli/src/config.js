// Конфигурация CLI: только чтение локального состояния mm-core.
// Все пути состояния живут в MM_CLIENT_DATA_DIR (никогда — в Google Drive).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

const DEFAULT_PORT = 8787;
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

export function resolveDataDir(flags = {}, env = process.env) {
  const raw = flags.dataDir || env.MM_CLIENT_DATA_DIR;
  if (raw) return path.resolve(raw);
  const track = env.MM_CLIENT_TRACK || 'mostiq';
  return path.join(homedir(), 'work', 'mm-client-data', track);
}

function readText(file) {
  try {
    const text = readFileSync(file, 'utf8').trim();
    return text || null;
  } catch {
    return null;
  }
}

function readServerJson(dir) {
  const text = readText(path.join(dir, 'server.json'));
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ConfigError(`Некорректный server.json в ${dir}`);
  }
}

function urlFromServerJson(info) {
  if (!info || typeof info !== 'object') return null;
  if (info.url) return String(info.url);
  if (info.baseUrl) return String(info.baseUrl);
  if (info.port) return `http://${info.host || '127.0.0.1'}:${info.port}`;
  return null;
}

// Жёсткий инвариант: клиент общается только с локальным mm-core на loopback.
export function normalizeBaseUrl(raw) {
  let value = String(raw ?? '').trim();
  if (!value) throw new ConfigError('Пустой URL mm-core');
  if (/^:?\d+$/.test(value)) value = `http://127.0.0.1:${value.replace(':', '')}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new ConfigError(`Некорректный URL mm-core: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('Допустимы только http/https URL локального mm-core');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!LOOPBACK.has(host)) {
    throw new ConfigError(`mm-core должен быть на loopback (127.0.0.1/localhost), получено: ${url.hostname}`);
  }
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

export function resolveBaseUrl(flags = {}, env = process.env) {
  const dir = resolveDataDir(flags, env);
  const raw = flags.url || env.MM_CLIENT_URL || urlFromServerJson(readServerJson(dir))
    || `http://127.0.0.1:${DEFAULT_PORT}`;
  return normalizeBaseUrl(raw);
}

export function resolveToken(flags = {}, env = process.env) {
  if (flags.token) return String(flags.token).trim();
  if (env.MM_CLIENT_TOKEN) return String(env.MM_CLIENT_TOKEN).trim();
  const dir = resolveDataDir(flags, env);
  return readText(path.join(dir, 'api.token')) || readText(path.join(dir, 'api-token'));
}

export function resolveConfig(flags = {}, env = process.env) {
  const timeoutMs = Number(flags.timeout || env.MM_CLIENT_TIMEOUT || 15000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new ConfigError('Некорректный --timeout');
  return {
    dataDir: resolveDataDir(flags, env),
    baseUrl: resolveBaseUrl(flags, env),
    token: resolveToken(flags, env),
    timeoutMs,
  };
}
