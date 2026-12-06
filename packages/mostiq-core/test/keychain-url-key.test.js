// REQ-04: macOS Keychain "key = URL, value = token". Все тесты — только DI-мок execFile, реальный `security` не вызывается.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deleteGenericPassword, normalizeKeychainUrlKey, readGenericPassword, writeGenericPassword,
} from '../src/keychain-darwin.js';
import fs from 'node:fs';
import path from 'node:path';
import { isLoopbackLlmUrl } from '../src/llm-defaults.js';
import { readTokenForUrl, tokenFile, tokenUrlFile, writeTokenForUrl } from '../src/llm-token.js';
import { readLlmTokenWithSource, updateLlmConfig, writeLlmToken } from '../src/llm-settings.js';
import { LlmHealthMonitor } from '../src/llm-status.js';
import { getAppSetting, setAppSetting } from '../src/notification-settings.js';
import { testDb } from './helpers.js';

const CLOUDRU = 'https://foundation-models.api.cloud.ru/v1';
const GIGA = 'https://gigagateway.eye.salute.ru/litellm/v1';
const ENV_ALL = { CLOUDRU_API_KEY: 'cloudru-secret', GIGAGATEWAY_API_KEY: 'giga-secret', LITELLM_KEY: 'litellm-secret', MM_LLM_API_KEY: 'generic' };
const emptyKc = { platform: 'darwin', readGenericPassword: async () => '', secretStore: {} };

// F-001 (BLOCKER-SAFETY): env-ключи разграничены по провайдеру baseUrl.
test('readTokenForUrl: env-ключ провайдера не уходит на чужой хост', async () => {
  const read = async (url, env) => (await readTokenForUrl({ ...emptyKc, env }, url)).token;
  assert.equal(await read('https://evil.example/v1', { CLOUDRU_API_KEY: 'cloudru-secret' }), '');
  assert.equal(await read('https://evil.example/v1', { GIGAGATEWAY_API_KEY: 'g', LITELLM_KEY: 'l' }), '');
  assert.equal(await read('https://evil.example/v1', ENV_ALL), 'generic');
  assert.equal(await read(GIGA, { CLOUDRU_API_KEY: 'cloudru-secret' }), '');
  assert.equal(await read(GIGA, ENV_ALL), 'giga-secret');
  assert.equal(await read(GIGA, { LITELLM_KEY: 'litellm-secret', MM_LLM_API_KEY: 'generic' }), 'litellm-secret');
  assert.equal(await read(CLOUDRU, { GIGAGATEWAY_API_KEY: 'giga-secret', LITELLM_KEY: 'l' }), '');
  assert.equal(await read(CLOUDRU, ENV_ALL), 'cloudru-secret');
  assert.equal(await read(CLOUDRU, { MM_LLM_API_KEY: 'generic' }), 'generic');
});

// F-002: очистка токена снимает и URL-запись, и legacy mostiq-llm/default.
test('writeLlmToken(""): удаляются URL-ключ и legacy-запись Keychain, токен больше не читается', async () => {
  const store = new Map([[`${CLOUDRU}|mostiq`, 'url-tok'], ['mostiq-llm|default', 'legacy-tok']]);
  const deps = {
    platform: 'darwin', env: {}, secretStore: {},
    readGenericPassword: async ({ service, account }) => store.get(`${service}|${account ?? 'mostiq'}`) || store.get(`${service}|default`) || '',
    deleteGenericPassword: async ({ service, account }) => store.delete(`${service}|${account}`),
  };
  assert.equal((await readTokenForUrl(deps, CLOUDRU)).token, 'url-tok');
  await writeLlmToken(deps, '', { baseUrl: CLOUDRU });
  assert.equal(store.size, 0);
  assert.equal((await readTokenForUrl(deps, CLOUDRU)).token, '');
});

const URL_KEY = 'https://foundation-models.api.cloud.ru/v1';

test('normalizeKeychainUrlKey: только http/https, без query/hash/хвостового "/", без пробелов и CR/LF', () => {
  assert.equal(normalizeKeychainUrlKey('https://foundation-models.api.cloud.ru/v1/'), URL_KEY);
  assert.equal(normalizeKeychainUrlKey('HTTPS://Foundation-Models.API.cloud.ru/v1?x=1#frag'), URL_KEY);
  assert.equal(normalizeKeychainUrlKey('http://127.0.0.1:1234/v1'), 'http://127.0.0.1:1234/v1');
  const bad = [
    'ftp://example.com/v1', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url', '', null, undefined,
    'https://example.com/v1 --evil', 'https://example.com/v1\n', 'https://example.com/\r\nx',
    'https://user:pass@example.com/v1', `https://example.com/${'a'.repeat(300)}`,
  ];
  for (const value of bad) {
    assert.equal(normalizeKeychainUrlKey(value), null, `должен отклонить: ${String(value).slice(0, 40)}`);
  }
});

test('readGenericPassword: URL как service, account==null -> без -a; небезопасный URL отклоняется', async () => {
  const calls = [];
  const execFile = (bin, args, opts, cb) => { calls.push({ bin, args, opts }); cb(null, 'tok-url\n'); };
  const deps = { platform: 'darwin', execFile };
  assert.equal(await readGenericPassword({ service: URL_KEY }, deps), 'tok-url');
  assert.equal(await readGenericPassword({ service: URL_KEY, account: null }, deps), 'tok-url');
  assert.equal(await readGenericPassword({ service: URL_KEY, account: 'mostiq' }, deps), 'tok-url');
  assert.deepEqual(calls[0].args, ['find-generic-password', '-s', URL_KEY, '-w']);
  assert.deepEqual(calls[1].args, ['find-generic-password', '-s', URL_KEY, '-w']);
  assert.deepEqual(calls[2].args, ['find-generic-password', '-s', URL_KEY, '-a', 'mostiq', '-w']);
  assert.equal(calls.every((c) => c.bin === 'security' && c.opts.shell === false), true);
  await assert.rejects(() => readGenericPassword({ service: 'ftp://x/v1' }, deps), TypeError);
  await assert.rejects(() => readGenericPassword({ service: 'https://x.example.com/v1 -w' }, deps), TypeError);
  assert.equal(calls.length, 3, 'небезопасные service не должны доходить до execFile');
});

test('writeGenericPassword: account по умолчанию mostiq, shell:false, не-darwin -> false', async () => {
  const calls = [];
  const stdins = [];
  const execFile = (bin, args, opts, cb) => {
    calls.push({ bin, args, opts });
    cb(null, '');
    return { stdin: { end: (data) => stdins.push(data) } };
  };
  assert.equal(await writeGenericPassword({ service: URL_KEY, secret: 'sk-new' }, { platform: 'darwin', execFile }), true);
  // Секрет не в argv: команда уходит через stdin `security -i`.
  assert.deepEqual(calls[0].args, ['-i']);
  assert.equal(stdins[0], `add-generic-password -U -s "${URL_KEY}" -a "mostiq" -w "sk-new"\n`);
  assert.equal(calls[0].bin, 'security');
  assert.equal(calls[0].opts.shell, false);
  assert.equal(await writeGenericPassword({ service: URL_KEY, secret: 's' }, { platform: 'linux', execFile }), false);
  await assert.rejects(() => writeGenericPassword({ service: URL_KEY, secret: '' }, { platform: 'darwin', execFile }), TypeError);
  assert.equal(calls.length, 1);
});

test('deleteGenericPassword: удаление по service (+ опциональный account), exit 44 -> false', async () => {
  const calls = [];
  const ok = (_bin, args, _opts, cb) => { calls.push(args); cb(null, ''); };
  assert.equal(await deleteGenericPassword({ service: URL_KEY }, { platform: 'darwin', execFile: ok }), true);
  assert.equal(await deleteGenericPassword({ service: URL_KEY, account: 'mostiq' }, { platform: 'darwin', execFile: ok }), true);
  assert.deepEqual(calls[0], ['delete-generic-password', '-s', URL_KEY]);
  assert.deepEqual(calls[1], ['delete-generic-password', '-s', URL_KEY, '-a', 'mostiq']);
  const missing = (_b, _a, _o, cb) => cb(Object.assign(new Error('nf'), { code: 44 }));
  assert.equal(await deleteGenericPassword({ service: URL_KEY }, { platform: 'darwin', execFile: missing }), false);
});

// F-004: URL без hostname не даёт ключ Keychain.
test('normalizeKeychainUrlKey: пустой hostname отклоняется', () => {
  for (const raw of ['http://', 'https://', 'http:///v1', 'https:///v1']) assert.equal(normalizeKeychainUrlKey(raw), null, raw);
});

// F-003: IPv4-mapped IPv6 loopback — тоже loopback, токен не обязателен.
test('isLoopbackLlmUrl: IPv4-mapped IPv6 loopback; LlmHealthMonitor не бросает LLM_TOKEN_MISSING', async () => {
  const loopbacks = [
    'http://[::ffff:127.0.0.1]:8787', 'http://[::ffff:7f00:1]:8787', 'http://[::1]:8787',
    'http://127.0.0.1:8787', 'http://localhost:8787',
  ];
  for (const raw of loopbacks) assert.equal(isLoopbackLlmUrl(raw), true, raw);
  for (const raw of ['http://[::ffff:8.8.8.8]:8787', 'https://example.com', 'not a url', '']) {
    assert.equal(isLoopbackLlmUrl(raw), false, raw);
  }
  let fetched = 0;
  const fetchImpl = async () => { fetched += 1; return { ok: true, status: 200, async json() { return { data: [{ id: 'm1' }] }; } }; };
  const snap = await new LlmHealthMonitor({
    baseUrl: 'http://[::ffff:127.0.0.1]:8787/v1', env: {}, platform: 'linux', secretStore: {}, fetchImpl,
  }).probe();
  assert.notEqual(snap.llm_status_reason, 'LLM_TOKEN_MISSING');
  assert.equal(snap.llm_available, true);
  assert.equal(fetched, 1);
});

// F-009: очистка снимает токен из ВСЕХ бэкендов независимо (даже при наличии secretStore).
const SECRET_STORE_VARIANTS = {
  deleteSecret: (state) => ({
    getSecret: async () => state.value, setSecret: async (_n, v) => { state.value = v; }, deleteSecret: async () => { state.value = ''; },
  }),
  delete: (state) => ({
    get: async () => state.value, set: async (_n, v) => { state.value = v; }, delete: async () => { state.value = ''; },
  }),
};
const kcKey = ({ service, account }) => `${service}|${account}`;
for (const [variant, makeStore] of Object.entries(SECRET_STORE_VARIANTS)) {
  test(`writeLlmToken(""): secretStore.${variant} + Keychain + файл/.url + memory очищаются целиком`, async (t) => {
    const ctx = testDb();
    t.after(ctx.close);
    const kc = new Map([
      [`${CLOUDRU}|mostiq`, 'kc-a'], [`${CLOUDRU}|null`, 'kc-b'], [`${CLOUDRU}/|null`, 'kc-c'], ['mostiq-llm|default', 'kc-legacy'],
    ]);
    const state = { value: 'store-tok' };
    const deps = {
      db: ctx.db, dataDir: ctx.dir, env: {}, platform: 'darwin', secretStore: makeStore(state),
      readGenericPassword: async (p) => kc.get(kcKey(p)) || '',
      deleteGenericPassword: async (p) => kc.delete(kcKey(p)),
    };
    const memDeps = { db: ctx.db, env: {}, platform: 'linux' };
    fs.mkdirSync(path.dirname(tokenFile(deps)), { recursive: true });
    fs.writeFileSync(tokenFile(deps), 'file-tok\n');
    fs.writeFileSync(tokenUrlFile(deps), `${CLOUDRU}\n`);
    fs.writeFileSync(path.join(path.dirname(tokenFile(deps)), 'llm-store.url'), `${CLOUDRU}\n`);
    await writeLlmToken(memDeps, 'mem-tok', { baseUrl: CLOUDRU });
    assert.equal((await readTokenForUrl(memDeps, CLOUDRU)).token, 'mem-tok');
    assert.equal((await readTokenForUrl(deps, CLOUDRU)).token, 'store-tok');

    await writeLlmToken(deps, '', { baseUrl: CLOUDRU });
    assert.equal(state.value, '');
    assert.equal(kc.size, 0, 'Keychain очищен, хотя secretStore присутствует');
    assert.equal(fs.existsSync(tokenFile(deps)), false);
    assert.equal(fs.existsSync(tokenUrlFile(deps)), false);
    assert.deepEqual(await readTokenForUrl(deps, CLOUDRU), { token: '', source: 'none' });
    assert.deepEqual(await readTokenForUrl(memDeps, CLOUDRU), { token: '', source: 'none' });
    assert.equal(getAppSetting(ctx.db, 'llm_token_url', ''), '');
  });
}

test('writeLlmToken(""): сбой secretStore.deleteSecret не мешает чистке Keychain и файла', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const kc = new Map([[`${CLOUDRU}|mostiq`, 'kc-a'], ['mostiq-llm|default', 'kc-legacy']]);
  const deps = {
    db: ctx.db, dataDir: ctx.dir, env: {}, platform: 'darwin',
    secretStore: { deleteSecret: async () => { throw new Error('store locked'); } },
    deleteGenericPassword: async (p) => kc.delete(kcKey(p)),
  };
  fs.mkdirSync(path.dirname(tokenFile(deps)), { recursive: true });
  fs.writeFileSync(tokenFile(deps), 'file-tok\n');
  await writeLlmToken(deps, '', { baseUrl: CLOUDRU });
  assert.equal(kc.size, 0);
  assert.equal(fs.existsSync(tokenFile(deps)), false);
});

// F-001: непривязанный read-only secretStore не перекрывает новый токен другого URL (с updateLlmConfig и без него).
test('read-only secretStore не перекрывает токен нового URL (updateLlmConfig и прямой writeLlmToken)', async (t) => {
  const mk = () => { const c = testDb(); t.after(c.close); setAppSetting(c.db, 'llm_settings', { base_url: CLOUDRU }); return { db: c.db, env: {}, platform: 'linux', secretStore: { getSecret: async () => 'tok-A' } }; };
  const deps = mk();
  await updateLlmConfig(deps, { base_url: CLOUDRU });
  await updateLlmConfig(deps, { base_url: GIGA, token: 'tok-B' });
  assert.equal((await readLlmTokenWithSource(deps, GIGA)).token, 'tok-B');
  const deps2 = mk();
  await writeLlmToken(deps2, 'tok-B', { baseUrl: GIGA });
  assert.equal((await readLlmTokenWithSource(deps2, GIGA)).token, 'tok-B');
});

// F-002: сбой атомарной записи sidecar (rename на директорию -> EISDIR) прерывает запись ДО перезаписи секрета.
test('writeLlmToken: сбой записи sidecar не затирает прежний секрет файла и не оставляет .tmp', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const deps = { db: ctx.db, dataDir: ctx.dir, env: {}, platform: 'linux' };
  await writeLlmToken(deps, 'tok-A', { baseUrl: CLOUDRU });
  t.after(() => fs.rmSync(tokenUrlFile(deps), { recursive: true, force: true }));
  fs.rmSync(tokenUrlFile(deps));
  fs.mkdirSync(tokenUrlFile(deps));
  await assert.rejects(() => writeLlmToken(deps, 'tok-B', { baseUrl: GIGA }), { code: 'EISDIR' });
  assert.equal(fs.readFileSync(tokenFile(deps), 'utf8').trim(), 'tok-A');
  assert.deepEqual(fs.readdirSync(path.dirname(tokenFile(deps))).filter((n) => n.includes('.tmp.')), []);
});

// F-002 (cycle 3): writable secretStore — при сбое записи привязки setSecret не вызывается, прежний секрет цел.
test('writeLlmToken: сбой БД при записи привязки не затирает writable secretStore', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  let broken = false; let setCalls = 0; let value = '';
  const db = { prepare: (sql) => { if (broken && /INSERT/i.test(sql)) throw new Error('db locked'); return ctx.db.prepare(sql); } };
  const secretStore = { getSecret: async () => value, setSecret: async (_n, v) => { setCalls += 1; value = v; } };
  const deps = { db, env: {}, platform: 'linux', secretStore };
  await writeLlmToken(deps, 'tok-A', { baseUrl: CLOUDRU });
  assert.equal((await readTokenForUrl(deps, CLOUDRU)).token, 'tok-A');
  const callsBefore = setCalls;
  broken = true;
  await assert.rejects(() => writeLlmToken(deps, 'tok-B', { baseUrl: GIGA }), /db locked/);
  assert.equal(setCalls, callsBefore, 'setSecret не должен вызываться');
  assert.equal(value, 'tok-A');
});

// RW-001: существующий пустой sidecar — fail-closed REVOKED (не «непривязан»).
test('readTokenForUrl: пустой существующий sidecar токен-файла / secretStore -> fail-closed', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const deps = { dataDir: ctx.dir, env: {}, platform: 'linux', secretStore: {} };
  fs.mkdirSync(path.dirname(tokenFile(deps)), { recursive: true });
  fs.writeFileSync(tokenFile(deps), 'file-tok\n');
  fs.writeFileSync(tokenUrlFile(deps), '');
  assert.deepEqual(await readTokenForUrl(deps, CLOUDRU), { token: '', source: 'none' });
  const storeDeps = { dataDir: ctx.dir, env: {}, platform: 'linux', secretStore: { getSecret: async () => 'store-tok' } };
  fs.writeFileSync(path.join(path.dirname(tokenFile(deps)), 'llm-store.url'), '');
  assert.deepEqual(await readTokenForUrl(storeDeps, CLOUDRU), { token: '', source: 'none' });
});

test('F-001: непривязанные secretStore, файл и legacy Keychain доступны только для GigaGateway или пустого URL', async (t) => {
  for (const backend of ['secretStore', 'file', 'legacyKeychain']) {
    const ctx = testDb();
    t.after(ctx.close);
    const deps = { dataDir: ctx.dir, env: {}, platform: 'linux', secretStore: {} };
    const source = backend === 'legacyKeychain' ? 'keychain' : 'saved';
    if (backend === 'secretStore') deps.secretStore = { getSecret: async () => 'legacy-tok' };
    if (backend === 'file') {
      fs.mkdirSync(path.dirname(tokenFile(deps)), { recursive: true });
      fs.writeFileSync(tokenFile(deps), 'legacy-tok\n');
    }
    if (backend === 'legacyKeychain') {
      deps.platform = 'darwin';
      deps.readGenericPassword = async ({ service, account }) => service === 'mostiq-llm' && account === 'default' ? 'legacy-tok' : '';
    }
    for (const url of [CLOUDRU, 'https://other.example.com/v1']) {
      assert.deepEqual(await readTokenForUrl(deps, url), { token: '', source: 'none' }, `${backend}: ${url}`);
    }
    for (const url of [GIGA, '']) assert.deepEqual(await readTokenForUrl(deps, url), { token: 'legacy-tok', source }, backend);
  }
});

test('F-004: сбой записи REVOKED для длинного URL прерывает запись до Keychain и fallback', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  const url = `https://example.com/${'a'.repeat(260)}`;
  let writeCalls = 0;
  const deps = {
    db: { prepare: (sql) => { if (/INSERT/i.test(sql)) throw new Error('db locked'); return ctx.db.prepare(sql); } },
    env: {}, platform: 'darwin', secretStore: {},
    writeGenericPassword: async () => { writeCalls += 1; return true; },
  };
  assert.equal(normalizeKeychainUrlKey(url), null);
  await assert.rejects(() => writeTokenForUrl(deps, 'new-tok', url), /db locked/);
  assert.equal(writeCalls, 0);
  assert.equal(tokenFile(deps), null, 'без dataDir путь fallback-файла отсутствует');
  assert.equal(fs.existsSync(path.join(ctx.dir, 'secrets', 'llm-token')), false);
  assert.deepEqual(await readTokenForUrl(deps, url), { token: '', source: 'none' });
});

test('F-004a: длинный URL без хранилища и невалидные URL отклоняются до Keychain', async () => {
  let calls = 0, secret = '';
  const deps = { ...emptyKc, env: {}, writeGenericPassword: async ({ secret: value }) => { calls += 1; secret = value; return true; }, readGenericPassword: async () => secret };
  await assert.rejects(writeTokenForUrl(deps, 'tok-long', `https://example.com/${'a'.repeat(260)}`), /Cannot persist URL-bound/);
  for (const url of ['not-a-url', 'ftp://example.com/v1']) await assert.rejects(writeTokenForUrl(deps, 'tok-invalid', url), TypeError);
  assert.equal(calls, 0); assert.deepEqual(await readTokenForUrl(deps, GIGA), { token: '', source: 'none' });
});
test('F-004b: длинный URL сохраняется в привязанный файл, обходя legacy Keychain', async (t) => {
  const ctx = testDb(); t.after(ctx.close); const longUrl = `https://example.com/${'a'.repeat(260)}`;
  const calls = []; const deps = { ...emptyKc, env: {}, dataDir: ctx.dir, writeGenericPassword: async (target) => { calls.push(target); return true; } };
  await writeTokenForUrl(deps, 'tok-long', longUrl); assert.equal(calls.length, 0);
  assert.equal(fs.readFileSync(tokenFile(deps), 'utf8').trim(), 'tok-long'); assert.equal(fs.readFileSync(tokenUrlFile(deps), 'utf8').trim(), longUrl);
  assert.deepEqual(await readTokenForUrl(deps, longUrl), { token: 'tok-long', source: 'saved' });
  for (const url of [GIGA, 'https://other.example.com/v1']) assert.deepEqual(await readTokenForUrl(deps, url), { token: '', source: 'none' });
});
