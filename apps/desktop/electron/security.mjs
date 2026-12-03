// Чистые (без Electron) политики безопасности: их удобно проверять юнит-тестами.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isLoopbackAddress } from '../../../packages/mostiq-core/src/egress-policy.js';

export const CORE_HOST = '127.0.0.1';
export const DEFAULT_CORE_PORT = 8787;
export const API_PREFIX = '/api/v1';
export const ALLOWED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
export const ALLOWED_PUT_PATHS = Object.freeze([
  /^\/api\/v1\/settings\/indexer$/,
  /^\/api\/v1\/settings\/agent-home$/,
  /^\/api\/v1\/agent-home\/AGENTS\.md$/,
]);
const GENERIC_FORBIDDEN_WRITE_PATHS = Object.freeze([
  /^\/api\/v1\/posts\/[^/]+\/reactions(?:\/.*)?$/,
  /^\/api\/v1\/mm\/reactions(?:\/.*)?$/,
  /^\/api\/v1\/(?:threads|channels)\/[^/]+\/send$/,
  /^\/api\/v1\/mm\/send(?:\/.*)?$/,
]);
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

// Политика AD-001 для Electron/рендерера: рендерер loopback-only и не пишет в MM напрямую;
// любой прямой не-GET запрос к корпоративному Mattermost блокируется (отправка идёт только
// через mostiq-core/src/mm-send.js после confirm_token + HMAC X-Mostiq-Send-Consent).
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

export const SEND_CONSENT_HEADER = 'X-Mostiq-Send-Consent';

// Чистый хелпер подписи HMAC-SHA256 для ipc.mjs (AD-001): секрет никогда не покидает Main/Core.
export function signSendConsent(secret, fields = {}) {
  const key = typeof secret === 'string' ? secret.trim() : '';
  if (!key) throw new Error('MM_SEND_IPC_SECRET обязателен для подписи отправки в MM');
  const confirmToken = String(fields.confirm_token ?? '');
  const channelId = String(fields.channel_id ?? '');
  const rootId = String(fields.root_id ?? '');
  const textSha256 = String(fields.text_sha256 ?? '');
  if (!confirmToken || !channelId || !rootId || !textSha256) {
    throw new Error('Для подписи X-Mostiq-Send-Consent обязательны confirm_token, channel_id, root_id и text_sha256');
  }
  const message = `${confirmToken}:${channelId}:${rootId}:${textSha256}`;
  return createHmac('sha256', key).update(message).digest('hex');
}

export const PRESENCE_STATUSES = Object.freeze(['online', 'away', 'dnd', 'offline']);
export const STATUS_CONSENT_TTL_MS = 60_000;

// HMAC-SHA256 hex над `${status}:${ts}:${nonce}`; формат совпадает с verifyPresenceConsent в mostiq-core.
export function signStatusConsent(secret, { status, ts, nonce } = {}) {
  const key = typeof secret === 'string' ? secret.trim() : '';
  if (!key) throw new Error('MM_SEND_IPC_SECRET обязателен для подписи статуса');
  return createHmac('sha256', key).update(`${status}:${ts}:${nonce}`).digest('hex');
}

export function verifyStatusConsent(secret, fields = {}, now = Date.now()) {
  const { status, ts, nonce, confirm_token: token } = fields;
  if (!PRESENCE_STATUSES.includes(status) || !Number.isSafeInteger(ts) || !nonce) return false;
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token) || ts > now || now - ts >= STATUS_CONSENT_TTL_MS) return false;
  const expected = Buffer.from(signStatusConsent(secret, fields), 'hex');
  return timingSafeEqual(expected, Buffer.from(token, 'hex'));
}

// Смена своего статуса: allowlist -> нативный диалог -> секрет читается только после «Отправить» ->
// подпись и PUT выполняются в Main; confirm_token и секрет рендерер не видит. secret — строка или геттер.
export async function handleSetStatus({ status, client, confirmSendDialog, secret }) {
  if (typeof status !== 'string' || !PRESENCE_STATUSES.includes(status)) {
    return { ok: false, error_code: 'MM_STATUS_INVALID' };
  }
  const decision = await confirmSendDialog({
    type: 'question',
    buttons: ['Отмена', 'Сменить статус'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Статус в Mattermost',
    message: `Сменить ваш статус в Mattermost на «${status}»?`,
  });
  if (!(decision === true || (decision && typeof decision === 'object' && decision.response === 1))) {
    return { cancelled: true };
  }
  const key = String((typeof secret === 'function' ? secret() : secret) ?? '').trim();
  if (!key) return { ok: false, error_code: 'MM_SEND_IPC_REQUIRED' };
  const fields = { status, ts: Date.now(), nonce: randomBytes(16).toString('hex') };
  const confirmToken = signStatusConsent(key, fields);
  try {
    await client.request('/api/presence/me', {
      method: 'PUT',
      headers: { [SEND_CONSENT_HEADER]: confirmToken },
      body: { ...fields, confirmed: true, confirm_token: confirmToken },
    });
  } catch (err) {
    return {
      ok: false,
      error_code: err?.code === 'MM_SEND_IPC_REQUIRED' ? 'MM_SEND_IPC_REQUIRED' : 'MM_STATUS_REQUEST_FAILED',
    };
  }
  return { ok: true, status };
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
    sendIpcSecret = '',
  } = options;
  const safeDir = assertLocalDataDir(dataDir);
  const ipcSecret = typeof sendIpcSecret === 'string' && sendIpcSecret.trim()
    ? sendIpcSecret.trim()
    : randomBytes(32).toString('hex');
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
    MM_SEND_IPC_SECRET: ipcSecret,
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
  const pathname = new URL(rawPath, 'http://127.0.0.1').pathname;
  if (method === 'PUT' && !ALLOWED_PUT_PATHS.some((re) => re.test(pathname))) {
    throw new Error(`Метод PUT запрещён для пути ${pathname}`);
  }
  if (method !== 'GET' && GENERIC_FORBIDDEN_WRITE_PATHS.some((re) => re.test(pathname))) {
    throw new Error('Прямые запросы отправки/реакций через generic IPC-прокси запрещены; используйте mm:confirm-send / mm:reaction');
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
