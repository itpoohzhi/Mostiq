// Хранение и чтение LLM-токена: macOS Keychain (key = URL эндпоинта, value = токен), env, файл 0600, memory.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isGigaGatewayUrl } from './egress-policy.js';
import {
  canonicalizeLlmUrl,
  deleteGenericPassword,
  normalizeKeychainUrlKey,
  readGenericPassword,
  writeGenericPassword,
} from './keychain-darwin.js';
import {
  CLOUDRU_ENV_TOKEN_KEYS, CUSTOM_ENV_TOKEN_KEYS, GIGAGATEWAY_ENV_TOKEN_KEYS, isCloudRuUrl,
} from './llm-defaults.js';
import { getAppSetting, setAppSetting } from './notification-settings.js';
import { str } from './util.js';

const KEYCHAIN_ACCOUNT = 'mostiq';
const LEGACY_SERVICE = 'mostiq-llm'; const LEGACY_ACCOUNT = 'default';
const STORE_URL_SETTING = 'llm_secret_store_url'; // привязка токена secretStore
const LEGACY_KC_SETTING = 'llm_legacy_kc_url'; // привязка legacy Keychain (mostiq-llm/default)
const REVOKED = '__revoked__'; // токен закреплён «ни за каким» URL: не отдаётся никому
const MEM_DEFAULT = '__default__';
const memSecrets = new WeakMap(); // db -> Map<канонический URL | '__default__', токен>
const storeBoundUrl = new WeakMap(); // secretStore -> Map<dataDir, канонический URL | REVOKED>
const hostKeyPath = () => path.join(os.homedir(), '.config', 'agy-isolated', 'gigagateway.key');
function readHostGigaGatewayKey() {
  try {
    const file = hostKeyPath();
    const stat = fs.statSync(file);
    return !stat.isFile() || (stat.mode & 0o077) !== 0 ? '' : fs.readFileSync(file, 'utf8').trim();
  } catch { return ''; }
}

export async function getSecretStore(deps = {}) {
  if (deps?.secretStore) return deps.secretStore;
  try {
    const mod = await import('./secret-store.js');
    if (typeof mod.createSecretStore === 'function') return mod.createSecretStore({ dataDir: deps?.dataDir, env: deps?.env });
    if (typeof mod.getSecret === 'function' || typeof mod.setSecret === 'function') return mod;
  } catch { /* fallback ниже */ }
  return null;
}
export const tokenFile = (deps = {}) => (deps?.dataDir ? path.join(deps.dataDir, 'secrets', 'llm-token') : null);
const sidecarPath = (deps, filename) => (deps?.dataDir ? path.join(deps.dataDir, 'secrets', filename) : null);
export const tokenUrlFile = (deps = {}) => sidecarPath(deps, 'llm-token.url');

const unlinkQuiet = (file) => { if (file) try { fs.unlinkSync(file); } catch { /* уже удалён */ } };
// Три состояния URL: empty (legacy-вызов без URL), valid (key без лимита 256), invalid (непустой, но не канонизируется -> fail-closed).
function parseBindUrl(rawUrl) {
  const trimmed = str(rawUrl).trim();
  if (!trimmed) return { state: 'empty', key: '' };
  const key = canonicalizeLlmUrl(trimmed);
  return key ? { state: 'valid', key } : { state: 'invalid', key: '' };
}

// bound: '' — не привязан, REVOKED — закреплён навсегда, иначе канонический URL.
function isBackendAllowed(urlInfo, bound) {
  if (urlInfo.state === 'invalid' || bound === REVOKED) return false;
  if (urlInfo.state === 'empty') return !bound;
  return bound ? bound === urlInfo.key : isGigaGatewayUrl(urlInfo.key);
}

function readSetting(deps, name) {
  if (typeof deps?.db?.prepare !== 'function') return '';
  try { return str(getAppSetting(deps.db, name, '')); } catch { return REVOKED; } // ошибка БД — fail-closed
}
function writeSetting(deps, name, value, { required = false } = {}) {
  if (typeof deps?.db?.prepare !== 'function') return;
  try { setAppSetting(deps.db, name, value || '', Date.now()); } catch (err) { if (required && value) throw err; } // очистка — best-effort
}

// Sidecar-привязки в dataDir/secrets (НЕЗАВИСИМЫЕ файлы): токен-файл, secretStore, legacy Keychain.
const TOKEN_SIDECAR = 'llm-token.url'; const STORE_SIDECAR = 'llm-store.url'; const LEGACY_SIDECAR = 'llm-legacy-kc.url';
const normBound = (raw) => { // мусор в привязке — fail-closed
  const v = str(raw).trim();
  return v && (v === REVOKED ? REVOKED : (canonicalizeLlmUrl(v) || REVOKED));
};
function readSidecar(deps, filename) {
  const file = sidecarPath(deps, filename);
  if (!file) return '';
  try { return normBound(fs.readFileSync(file, 'utf8')) || REVOKED; } catch (err) { return err?.code === 'ENOENT' ? '' : REVOKED; } // пустой/нечитаем — fail-closed
}

function writeSidecar(deps, filename, value) {
  const file = sidecarPath(deps, filename);
  if (!file) return;
  if (!value) return unlinkQuiet(file);
  const tmp = `${file}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`; // атомарно: tmp в той же директории + rename
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    fs.writeFileSync(tmp, `${value}\n`, { mode: 0o600 }); fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  } catch (err) { unlinkQuiet(tmp); throw err; } // ошибки НЕ глотаем: без привязки смена base_url должна прерваться
}

// Независимые привязки secretStore, файла и legacy Keychain; конфликт/REVOKED в источниках -> REVOKED.
function mergeBounds(values) {
  const nonEmpty = values.filter(Boolean);
  return nonEmpty.includes(REVOKED) || new Set(nonEmpty).size > 1 ? REVOKED : (nonEmpty[0] || '');
}
const storeDirKey = (deps) => str(deps?.dataDir, '__no_dir__');
const getStoreMem = (store, deps) => storeBoundUrl.get(store)?.get(storeDirKey(deps)) || '';
function setStoreMem(store, deps, key) {
  if (!store) return;
  if (!key) return void storeBoundUrl.get(store)?.delete(storeDirKey(deps));
  if (!storeBoundUrl.has(store)) storeBoundUrl.set(store, new Map());
  storeBoundUrl.get(store).set(storeDirKey(deps), key);
}
const readStoreBound = (deps, store) => mergeBounds([store ? getStoreMem(store, deps) : '', normBound(readSetting(deps, STORE_URL_SETTING)), readSidecar(deps, STORE_SIDECAR)]);
const readLegacyKcBound = (deps) => mergeBounds([normBound(readSetting(deps, LEGACY_KC_SETTING)), readSidecar(deps, LEGACY_SIDECAR)]);
const writeLegacyKcBound = (deps, val) => { writeSetting(deps, LEGACY_KC_SETTING, val, { required: !sidecarPath(deps, LEGACY_SIDECAR) }); writeSidecar(deps, LEGACY_SIDECAR, val); };

function writeStoreBound(deps, store, key) {
  writeSetting(deps, STORE_URL_SETTING, key, { required: !sidecarPath(deps, STORE_SIDECAR) });
  writeSidecar(deps, STORE_SIDECAR, key); // переживает отсутствие db / рестарт
  setStoreMem(store, deps, key); // память — только после успешной записи привязки
}
const pinReadOnlyStore = (deps, store) => { // непривязанный read-only secretStore не перекрывает токен другого URL
  if (store && (store.getSecret || store.get) && !store.setSecret && !store.set && !readStoreBound(deps, store)) writeStoreBound(deps, store, REVOKED);
};

// Токен ушёл в другой бэкенд: устаревший файл удаляется, его привязка — только если файл реально удалён.
function dropStaleFile(deps) {
  const file = tokenFile(deps);
  unlinkQuiet(file);
  if (!file || !fs.existsSync(file)) unlinkQuiet(tokenUrlFile(deps));
}
// Прежняя запись legacy Keychain не должна уйти на новый URL: нет привязки — закрепляем REVOKED.
const pinLegacyKc = (deps) => { if (!readLegacyKcBound(deps)) writeLegacyKcBound(deps, REVOKED); };

// Закрепляет непривязанные бэкенды (secretStore / файл / legacy Keychain) за pinKey (URL или REVOKED); существующая привязка сохраняется.
export async function bindLegacyTokenToUrl(deps = {}, pinKey = '') {
  const pin = pinKey === REVOKED ? REVOKED : canonicalizeLlmUrl(str(pinKey));
  if (!pin) return;
  const store = await getSecretStore(deps);
  if (store && !readStoreBound(deps, store)) writeStoreBound(deps, store, pin);
  const file = tokenFile(deps);
  if (file && fs.existsSync(file) && !readSidecar(deps, TOKEN_SIDECAR)) writeSidecar(deps, TOKEN_SIDECAR, pin);
  if (!readLegacyKcBound(deps)) writeLegacyKcBound(deps, pin);
}

// В тестах и при secretStore реальный `security` не вызывается без явного DI (execFile/reader/enableKeychain).
export function canUseKeychain(deps = {}, fnKey = 'readGenericPassword') {
  const platform = deps?.platform ?? process.platform;
  if (platform !== 'darwin') return false;
  return (
    typeof deps?.[fnKey] === 'function'
    || typeof deps?.execFile === 'function'
    || deps?.enableKeychain === true
    || (!process.env.NODE_TEST_CONTEXT && !deps?.secretStore)
  );
}

const kcOpts = (deps) => ({ platform: deps?.platform ?? process.platform, execFile: deps?.execFile });
const legacyTarget = (deps) => ({ service: str(deps?.keychainService, LEGACY_SERVICE), account: str(deps?.keychainAccount, LEGACY_ACCOUNT) });

async function readKeychainByUrl(deps, key) {
  if (!key || !canUseKeychain(deps, 'readGenericPassword')) return '';
  const reader = deps?.readGenericPassword || readGenericPassword;
  // Порядок: -a mostiq, затем любая учётная запись (без -a), затем ключ с хвостовым "/".
  const attempts = [{ service: key, account: KEYCHAIN_ACCOUNT }, { service: key, account: null }, { service: `${key}/`, account: null }];
  for (const attempt of attempts) {
    try { const value = str(await reader(attempt, kcOpts(deps))).trim(); if (value) return value; } catch { /* следующая попытка */ }
  }
  return '';
}

async function readLegacyKeychain(deps) {
  if (!canUseKeychain(deps, 'readGenericPassword')) return '';
  try { return str(await (deps?.readGenericPassword || readGenericPassword)(legacyTarget(deps), kcOpts(deps))).trim(); } catch { return ''; }
}

async function readSavedStore(deps, store) {
  if (store?.getSecret) return str(await store.getSecret('llm_token', { dataDir: deps?.dataDir }));
  return store?.get ? str(await store.get('llm_token')) : '';
}

function envKeysForUrl(baseUrl) {
  if (isCloudRuUrl(baseUrl)) return CLOUDRU_ENV_TOKEN_KEYS;
  if (isGigaGatewayUrl(baseUrl)) return GIGAGATEWAY_ENV_TOKEN_KEYS;
  return CUSTOM_ENV_TOKEN_KEYS;
}

// Приоритет: secretStore -> Keychain(URL) -> env -> файл -> memory(URL) -> legacy Keychain -> gigagateway.key.
// Привязки независимы; непривязанные секреты доступны лишь для GigaGateway/пустого URL. urlOnly: только Keychain(URL).
export async function readTokenForUrl(deps = {}, baseUrl = '', { urlOnly = false } = {}) {
  const urlInfo = parseBindUrl(baseUrl);
  const kcKey = normalizeKeychainUrlKey(str(baseUrl));
  if (urlInfo.state === 'invalid') return { token: '', source: 'none' };
  const store = urlOnly ? null : await getSecretStore(deps);
  const saved = store && isBackendAllowed(urlInfo, readStoreBound(deps, store)) ? await readSavedStore(deps, store) : '';
  if (saved) return { token: saved, source: 'saved' };
  const kcUrl = await readKeychainByUrl(deps, kcKey);
  if (kcUrl) return { token: kcUrl, source: 'keychain' };
  if (urlOnly) return { token: '', source: 'none' };
  const env = deps?.env || {};
  const fromEnv = envKeysForUrl(baseUrl).map((name) => str(env[name]).trim()).find(Boolean);
  if (fromEnv) return { token: fromEnv, source: 'env' };
  const file = tokenFile(deps);
  if (file && isBackendAllowed(urlInfo, readSidecar(deps, TOKEN_SIDECAR))) {
    try {
      const fromFile = fs.readFileSync(file, 'utf8').trim();
      if (fromFile) return { token: fromFile, source: 'saved' };
    } catch { /* fallback ниже */ }
  }
  const mem = deps?.db ? str(memSecrets.get(deps.db)?.get(urlInfo.key || MEM_DEFAULT)) : '';
  if (mem) return { token: mem, source: 'saved' };
  const legacy = isBackendAllowed(urlInfo, readLegacyKcBound(deps)) ? await readLegacyKeychain(deps) : '';
  if (legacy) return { token: legacy, source: 'keychain' };
  if (isGigaGatewayUrl(baseUrl) && !deps?.secretStore) {
    const hostKey = readHostGigaGatewayKey();
    if (hostKey) return { token: hostKey, source: 'gigagateway_key_file' };
  }
  return { token: '', source: 'none' };
}

// Очистка токена: КАЖДЫЙ бэкенд чистится независимо (best-effort, без ранних return), иначе старый токен «воскреснет».
async function deleteToken(deps, store, urlInfo, kcKey) {
  const bound = readStoreBound(deps, store);
  let storeDeleted = !store || !(store.deleteSecret || store.delete || store.getSecret || store.get);
  if (store?.deleteSecret || store?.delete) {
    try {
      await (store.deleteSecret ? store.deleteSecret('llm_token', { dataDir: deps?.dataDir }) : store.delete('llm_token'));
      storeDeleted = true;
    } catch { /* storeDeleted остаётся false */ }
  }
  if (storeDeleted) {
    if (!bound || !urlInfo.key || bound === urlInfo.key) writeStoreBound(deps, store, '');
  } else if (store) try { writeStoreBound(deps, store, bound || REVOKED); } catch { /* секрет жив: привязку не снимаем */ }
  if (canUseKeychain(deps, 'deleteGenericPassword')) {
    const remove = deps?.deleteGenericPassword || deleteGenericPassword;
    const urlTargets = kcKey ? [{ service: kcKey, account: KEYCHAIN_ACCOUNT }, { service: kcKey, account: null }, { service: `${kcKey}/`, account: null }] : [];
    for (const target of urlTargets) {
      try { await remove(target, kcOpts(deps)); } catch { /* следующая цель */ }
    }
    let legacyGone = true;
    try { await remove(legacyTarget(deps), kcOpts(deps)); } catch { legacyGone = false; }
    writeLegacyKcBound(deps, legacyGone ? '' : REVOKED); // не смогли удалить — закрепляем «ничей»
  }
  dropStaleFile(deps);
  if (deps?.db) {
    const mem = memSecrets.get(deps.db);
    for (const name of new Set([urlInfo.key || MEM_DEFAULT, MEM_DEFAULT, 'llm_token'])) mem?.delete(name);
  }
}
function writeTokenFile(deps, file, token, bind) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeSidecar(deps, TOKEN_SIDECAR, REVOKED); // ПЕРВЫМ: EACCES до правки секрета; при краше sidecar fail-closed
  fs.chmodSync(dir, 0o700);
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  writeSidecar(deps, TOKEN_SIDECAR, bind); // финально привязываем новый секрет (пустой bind -> sidecar удаляется)
}
// Пишет токен: secretStore -> Keychain (service = URL) -> файл 0600 -> memory; чужие бэкенды НИКОГДА не перепривязываются.
export async function writeTokenForUrl(deps = {}, token, baseUrl = '') {
  const store = await getSecretStore(deps);
  const clean = token === null || token === undefined ? '' : String(token).trim();
  const urlInfo = parseBindUrl(baseUrl);
  const kcKey = normalizeKeychainUrlKey(str(baseUrl));
  if (!clean) return deleteToken(deps, store, urlInfo, kcKey);
  if (urlInfo.state === 'invalid') throw new TypeError('Invalid LLM base URL');
  const bind = urlInfo.key;
  if (store?.setSecret || store?.set) {
    writeStoreBound(deps, store, REVOKED); // ПЕРВЫМ: сбой БД/sidecar прерывает запись ДО правки secretStore
    const result = store.setSecret ? await store.setSecret('llm_token', clean, { dataDir: deps?.dataDir }) : await store.set('llm_token', clean);
    writeStoreBound(deps, store, bind); dropStaleFile(deps);
    if (bind) pinLegacyKc(deps); return result;
  }
  if (canUseKeychain(deps, 'writeGenericPassword') && (kcKey || urlInfo.state === 'empty')) {
    let saved = false;
    try {
      const target = kcKey ? { service: kcKey, account: KEYCHAIN_ACCOUNT } : legacyTarget(deps);
      saved = Boolean(await (deps?.writeGenericPassword || writeGenericPassword)({ ...target, secret: clean }, kcOpts(deps)));
    } catch { /* Keychain недоступен — пробуем файл 0600 */ }
    if (saved) { // ошибки привязки НЕ глотаем: иначе токен уедет в plaintext-файл
      dropStaleFile(deps);
      if (kcKey) pinLegacyKc(deps); else writeLegacyKcBound(deps, '');
      if (bind) pinReadOnlyStore(deps, store);
      return;
    }
  }
  const file = tokenFile(deps);
  if (file) {
    writeTokenFile(deps, file, clean, bind);
    if (bind) { pinLegacyKc(deps); pinReadOnlyStore(deps, store); }
  } else if (deps?.db) {
    if (bind) { pinLegacyKc(deps); pinReadOnlyStore(deps, store); }
    if (!memSecrets.has(deps.db)) memSecrets.set(deps.db, new Map());
    memSecrets.get(deps.db).set(urlInfo.key || MEM_DEFAULT, clean);
  } else if (urlInfo.state === 'valid') {
    throw new Error('Cannot persist URL-bound LLM token without Keychain, dataDir, or db');
  }
}
