// Чистые (без Electron) политики безопасности: их удобно проверять юнит-тестами.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const CORE_HOST = '127.0.0.1';
export const DEFAULT_CORE_PORT = 8787;
export const DEFAULT_LLM_BASE_URL = 'http://127.0.0.1:1234/v1';
export const API_PREFIX = '/api/v1';
export const ALLOWED_METHODS = ['GET', 'POST', 'PATCH', 'DELETE'];
export const TOKEN_FILES = ['api-token', 'api.token'];

export const WEB_PREFERENCES = {
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  nodeIntegrationInSubFrames: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  experimentalFeatures: false,
  spellcheck: false,
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const CLOUD_PATTERNS = [
  /мой\s*диск/iu,
  /my\s*drive/iu,
  /google\s*drive/iu,
  /googleдиск/iu,
  /google-drive/iu,
  /cloudstorage/iu,
  /team\s*drives/iu,
  /shared\s*drives/iu,
];

export function coreBaseUrl(port = DEFAULT_CORE_PORT) {
  return `http://${CORE_HOST}:${port}`;
}

export function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(String(host || '').toLowerCase());
}

export function isLoopbackUrl(raw) {
  try {
    const url = new URL(String(raw));
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
      && ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol);
  } catch {
    return false;
  }
}

// Корпоративный Mattermost — 100% read-only: любой не-GET запрос к нему запрещён.
export function isCorporateWrite(raw, method = 'GET') {
  try {
    const url = new URL(String(raw));
    return /(^|\.)mm\.sberdevices\.ru$/i.test(url.hostname)
      && String(method).toUpperCase() !== 'GET';
  } catch {
    return false;
  }
}

export function isCloudPath(target) {
  const value = String(target || '');
  return CLOUD_PATTERNS.some((re) => re.test(value));
}

export function resolveDataDir({ env = process.env, home = os.homedir(), track } = {}) {
  const resolvedTrack = track || env.MM_CLIENT_TRACK || 'mostiq';
  const configured = env.MM_CLIENT_DATA_DIR;
  if (configured && configured.trim()) return path.resolve(configured.trim());
  return path.join(home, 'work', 'mm-client-data', resolvedTrack);
}

export function assertLocalDataDir(dir) {
  const value = String(dir || '');
  if (!path.isAbsolute(value)) {
    throw new Error('MM_CLIENT_DATA_DIR должен быть абсолютным локальным путём');
  }
  if (isCloudPath(value)) {
    throw new Error(`Запрещено размещать данные клиента в Google Drive: ${value}`);
  }
  return value;
}

export function buildCoreEnv(options = {}) {
  const {
    dataDir,
    port = DEFAULT_CORE_PORT,
    track = 'mostiq',
    baseEnv = process.env,
    token = '',
    llmBaseUrl = DEFAULT_LLM_BASE_URL,
  } = options;
  const safeDir = assertLocalDataDir(dataDir);
  if (!isLoopbackUrl(llmBaseUrl)) {
    throw new Error('Локальный LLM обязан слушать loopback (127.0.0.1/localhost)');
  }
  const env = {
    ...baseEnv,
    MM_CLIENT_DATA_DIR: safeDir,
    MM_DATA_DIR: safeDir,
    MM_CLIENT_TRACK: track,
    MM_CORE_HOST: CORE_HOST,
    MM_CORE_BIND: CORE_HOST,
    MM_CORE_PORT: String(port),
    MM_MM_READONLY: '1',
    MM_DISABLE_DRIVE_WRITE: '1',
    MM_LLM_BASE_URL: llmBaseUrl,
  };
  if (token) env.MM_CORE_API_TOKEN = token;
  return env;
}

export function readApiToken(dataDir, fsImpl = fs) {
  for (const name of TOKEN_FILES) {
    try {
      const value = fsImpl.readFileSync(path.join(dataDir, name), 'utf8').trim();
      if (value) return value;
    } catch {
      // файла токена ещё нет — Core создаст его при старте
    }
  }
  return '';
}

export function sanitizeApiRequest(payload = {}) {
  const rawPath = typeof payload.path === 'string' ? payload.path : '';
  const method = String(payload.method || 'GET').toUpperCase();
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) {
    throw new Error('Некорректный путь Core API');
  }
  if (rawPath.length > 2048 || rawPath.includes('..') || rawPath.includes('\\')
    || /[\r\n\0]/.test(rawPath) || /^[a-z][a-z0-9+.-]*:/i.test(rawPath)) {
    throw new Error('Недопустимый путь Core API (только относительные loopback-маршруты)');
  }
  if (!ALLOWED_METHODS.includes(method)) {
    throw new Error(`Метод ${method} запрещён IPC-прокси`);
  }
  const body = payload.body === undefined ? null : payload.body;
  if (body !== null && typeof body !== 'object') {
    throw new Error('Тело запроса должно быть объектом или null');
  }
  return { path: rawPath, method, body };
}

export function isAllowedNavigation(raw, { devServerUrl = '', appRoot = '' } = {}) {
  const value = typeof raw === 'string' ? raw : '';
  if (!value) return false;
  if (devServerUrl && value.startsWith(devServerUrl) && isLoopbackUrl(value)) return true;
  if (value.startsWith('file://') && appRoot) {
    try {
      const filePath = fileURLToPath(value);
      return filePath.startsWith(path.join(appRoot, 'dist'));
    } catch {
      return false;
    }
  }
  return false;
}
