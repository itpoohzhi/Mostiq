// Адаптер чтения macOS Keychain через execFile('security', ..., { shell: false }) без утечки секретов в логи.
import { execFile as defaultExecFile } from 'node:child_process';

const KEYCHAIN_ARG_RE = /^[\w.@-]{1,128}$/;
const SECURITY_EXIT_ITEM_NOT_FOUND = 44;
const SECURITY_TIMEOUT_MS = 5000;

const KEYCHAIN_URL_MAX_LEN = 256;
const DEFAULT_KEYCHAIN_ACCOUNT = 'mostiq';

/**
 * Канонический URL эндпоинта для привязки токена (БЕЗ лимита длины): только http/https, без credentials,
 * пробелов/управляющих символов, query/hash и хвостового "/". Возвращает null, если URL небезопасен.
 * @param {string} rawUrl
 * @returns {string|null}
 */
export function canonicalizeLlmUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl || /[\s\u0000-\u001f\u007f]/.test(rawUrl)) return null;
  // WHATWG URL схлопывает "http:///v1" в хост "v1" — пустой authority отбрасываем заранее.
  if (!/^https?:\/\/[^/]/i.test(rawUrl)) return null;
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) return null;
  url.search = '';
  url.hash = '';
  const key = url.toString().replace(/\/+$/, '');
  return key.length > 0 ? key : null;
}

/**
 * Ключ Keychain (service=URL): канонический URL, но не длиннее KEYCHAIN_URL_MAX_LEN, иначе null.
 * @param {string} rawUrl
 * @returns {string|null}
 */
export function normalizeKeychainUrlKey(rawUrl) {
  const key = canonicalizeLlmUrl(rawUrl);
  return key && key.length <= KEYCHAIN_URL_MAX_LEN ? key : null;
}

// Допускает прежний узкий формат ИЛИ валидный URL-ключ (argv через execFile, shell: false).
function assertSafeServiceArg(value) {
  if (typeof value === 'string' && (KEYCHAIN_ARG_RE.test(value) || normalizeKeychainUrlKey(value) !== null)) {
    return value;
  }
  throw new TypeError('Invalid keychain service');
}

function assertSafeArg(value, name) {
  if (typeof value !== 'string' || !KEYCHAIN_ARG_RE.test(value)) {
    throw new TypeError(`Invalid keychain ${name}`);
  }
  return value;
}

// Опциональный account: null/undefined -> без флага -a (любая учётная запись).
function accountArgs(account) {
  return account === null || account === undefined ? [] : ['-a', assertSafeArg(account, 'account')];
}

// Санитизация ошибки execFile: в err.message/cmd/stderr может быть полный argv (включая `-w <secret>`).
// Сохраняем только безопасные скалярные поля, нужные для ветвления (exit 44 и т.п.).
function sanitizeExecError(err) {
  const safe = new Error('security command failed');
  if (err && typeof err === 'object') {
    if (typeof err.code === 'number' || typeof err.code === 'string') safe.code = err.code;
    if (typeof err.status === 'number') safe.status = err.status;
    if (typeof err.killed === 'boolean') safe.killed = err.killed;
    if (typeof err.signal === 'string') safe.signal = err.signal;
  }
  return safe;
}

// Экранирование секрета для парсера `security -i`: двойные кавычки, `\\` и `"` экранируются обратным слэшем.
function quoteSecurityArg(value) {
  return `"${value.replace(/[\\"]/g, '\\$&')}"`;
}

// stdinInput (опционально) передаётся в stdin дочернего процесса, а не в argv (чтобы не светиться в `ps`).
function runExecFile(execFileFn, file, args, options, stdinInput) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, stdout) => {
      if (settled) return;
      settled = true;
      if (err) reject(sanitizeExecError(err));
      else resolve({ stdout: typeof stdout === 'string' ? stdout : String(stdout ?? '') });
    };
    try {
      const maybe = execFileFn(file, args, options, (err, stdout) => done(err, stdout));
      if (stdinInput !== undefined && maybe && maybe.stdin && typeof maybe.stdin.end === 'function') {
        // EPIPE при раннем выходе дочернего процесса не должен ронять процесс (ошибка и так придёт в callback).
        if (typeof maybe.stdin.on === 'function') maybe.stdin.on('error', () => {});
        maybe.stdin.end(stdinInput);
      }
      if (maybe && typeof maybe.then === 'function') {
        maybe.then(
          (res) => done(null, res && typeof res === 'object' && 'stdout' in res ? res.stdout : res),
          (err) => done(err),
        );
      }
    } catch (err) {
      done(err);
    }
  });
}

/**
 * Читает generic password из macOS Keychain.
 * Возвращает null на не-darwin платформах и при отсутствии записи (exit code 44).
 * @param {{ service: string, account: string }} params
 * @param {{ platform?: string, execFile?: Function }} [deps]
 * @returns {Promise<string|null>}
 */
export async function readGenericPassword(
  { service, account },
  { platform = process.platform, execFile = defaultExecFile } = {},
) {
  if (platform !== 'darwin') return null;
  const safeService = assertSafeServiceArg(service);
  const acc = accountArgs(account);
  if (typeof execFile !== 'function') {
    throw new TypeError('execFile must be a function');
  }
  try {
    const { stdout } = await runExecFile(
      execFile,
      'security',
      ['find-generic-password', '-s', safeService, ...acc, '-w'],
      { shell: false, timeout: SECURITY_TIMEOUT_MS },
    );
    const cleaned = String(stdout).replace(/\r?\n$/, '');
    return cleaned.length > 0 ? cleaned : null;
  } catch (err) {
    if (err && (err.code === SECURITY_EXIT_ITEM_NOT_FOUND || err.status === SECURITY_EXIT_ITEM_NOT_FOUND)) {
      return null;
    }
    throw new Error('Failed to read generic password from macOS Keychain');
  }
}

/**
 * Сохраняет (или обновляет с -U) generic password в macOS Keychain.
 * @param {{ service: string, account: string, secret: string }} params
 * @param {{ platform?: string, execFile?: Function }} [deps]
 * @returns {Promise<boolean>}
 */
export async function writeGenericPassword(
  { service, account = DEFAULT_KEYCHAIN_ACCOUNT, secret },
  { platform = process.platform, execFile = defaultExecFile } = {},
) {
  if (platform !== 'darwin') return false;
  const safeService = assertSafeServiceArg(service);
  const safeAccount = assertSafeArg(account, 'account');
  if (typeof secret !== 'string' || secret.length === 0 || /[\r\n\0]/.test(secret)) {
    throw new TypeError('Invalid keychain secret');
  }
  if (typeof execFile !== 'function') {
    throw new TypeError('execFile must be a function');
  }
  try {
    // Секрет только через stdin интерактивного `security -i`, никогда через argv.
    const command = `add-generic-password -U -s ${quoteSecurityArg(safeService)} -a ${quoteSecurityArg(safeAccount)} -w ${quoteSecurityArg(secret)}\n`;
    await runExecFile(
      execFile,
      'security',
      ['-i'],
      { shell: false, timeout: SECURITY_TIMEOUT_MS },
      command,
    );
  } catch {
    // Исходная ошибка не пробрасывается: в ней может быть argv с секретом.
    throw new Error('Failed to write generic password to macOS Keychain');
  }
  return true;
}

/**
 * Удаляет generic password из macOS Keychain (игнорирует отсутствие записи).
 * @param {{ service: string, account: string }} params
 * @param {{ platform?: string, execFile?: Function }} [deps]
 * @returns {Promise<boolean>}
 */
export async function deleteGenericPassword(
  { service, account },
  { platform = process.platform, execFile = defaultExecFile } = {},
) {
  if (platform !== 'darwin') return false;
  const safeService = assertSafeServiceArg(service);
  const acc = accountArgs(account);
  if (typeof execFile !== 'function') {
    throw new TypeError('execFile must be a function');
  }
  try {
    await runExecFile(
      execFile,
      'security',
      ['delete-generic-password', '-s', safeService, ...acc],
      { shell: false, timeout: SECURITY_TIMEOUT_MS },
    );
    return true;
  } catch (err) {
    if (err && (err.code === SECURITY_EXIT_ITEM_NOT_FOUND || err.status === SECURITY_EXIT_ITEM_NOT_FOUND)) {
      return false;
    }
    throw new Error('Failed to delete generic password from macOS Keychain');
  }
}
