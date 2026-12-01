// Чистые (без Electron) политики безопасности: их удобно проверять юнит-тестами.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLoopbackAddress } from '../../../packages/mostiq-core/src/egress-policy.js';

export const CORE_HOST = '127.0.0.1';
export const DEFAULT_CORE_PORT = 8787;
export const API_PREFIX = '/api/v1';
export const ALLOWED_METHODS = ['GET', 'POST', 'PATCH', 'DELETE'];
export const TOKEN_FILES = ['api-token', 'api.token'];
export const REQUEST_FILTER_URLS = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'];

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

const LOOPBACK_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);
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
  return isLoopbackAddress(host);
}

// Единственный критерий разрешённого сетевого запроса рендерера: разбор через new URL().
export function isLoopbackUrl(raw, options = {}) {
  try {
    const url = new URL(String(raw));
    if (!isLoopbackHost(url.hostname) || !LOOPBACK_PROTOCOLS.has(url.protocol)) return false;
    const allowedPorts = options && options.allowedPorts;
    if (allowedPorts) {
      const ports = allowedPorts instanceof Set ? allowedPorts : new Set(allowedPorts.map(Number));
      const portNum = Number(url.port);
      if (!portNum || !ports.has(portNum)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// Обработчик session.webRequest.onBeforeRequest: всё, кроме разрешённых loopback-портов, отменяется.
export function createBeforeRequestHandler({ allowedPorts = [DEFAULT_CORE_PORT] } = {}) {
  return (details, callback) => callback({ cancel: !isLoopbackUrl(details && details.url, { allowedPorts }) });
}

// Внешние ссылки из рендерера: https: либо строго loopback http:, без учётных данных и длиной <= 2048.
export const ALLOWED_EXTERNAL_HTTP_HOSTS = Object.freeze([]);

export function parseSafeExternalUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (!url.hostname || url.username || url.password) return null;
    if (url.protocol === 'https:') return url.href;
    if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return url.href;
    return null;
  } catch {
    return null;
  }
}

// Корпоративный Mattermost — 100% read-only: любой не-GET запрос к нему запрещён.
export function isCorporateWrite(raw, method = 'GET') {
  try {
    const url = new URL(String(raw));
    const host = url.hostname.replace(/\.+$/, '');
    return /(^|\.)mm\.sberdevices\.ru$/i.test(host)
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

// Конфигурация LLM живёт в mostiq-core (SQLite + секреты 0600), egress-политику
// обеспечивает сам Core, поэтому здесь LLM-адрес больше не ограничивается и не передаётся.
export function buildCoreEnv(options = {}) {
  const {
    dataDir,
    port = DEFAULT_CORE_PORT,
    track = 'mostiq',
    baseEnv = process.env,
    token = '',
  } = options;
  const safeDir = assertLocalDataDir(dataDir);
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
  };
  delete env.MM_CORE_API_TOKEN;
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
    || /[\x00-\x1f\x7f]/.test(rawPath) || /^[a-z][a-z0-9+.-]*:/i.test(rawPath)) {
    throw new Error('Недопустимый путь Core API (только относительные loopback-маршруты)');
  }
  try {
    if (new URL(rawPath, 'http://127.0.0.1').origin !== 'http://127.0.0.1') {
      throw new Error('Недопустимый путь Core API');
    }
  } catch {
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
  if (devServerUrl && isLoopbackUrl(value)) {
    try {
      if (new URL(value).origin === new URL(devServerUrl).origin) return true;
    } catch {
      return false;
    }
  }
  if (value.startsWith('file://') && appRoot) {
    try {
      const filePath = fileURLToPath(value);
      const distDir = path.join(appRoot, 'dist');
      return filePath === distDir || filePath.startsWith(distDir + path.sep);
    } catch {
      return false;
    }
  }
  return false;
}
