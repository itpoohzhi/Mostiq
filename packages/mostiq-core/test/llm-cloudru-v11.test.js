// REQ-04 (UX-v11): Cloud.ru GigaChat по умолчанию, Keychain key=URL/value=token, 422 effort, LLM_TOKEN_MISSING/AUTH_ERROR.
// Все тесты герметичны: только DI-мок execFile / readGenericPassword / secretStore, реальный `security` не вызывается.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CLOUDRU_BASE_URL, CLOUDRU_DEFAULT_MODEL, DEFAULT_LLM_PROVIDER, GIGAGATEWAY_BASE_URL,
  buildLlmDto, migrateLegacyLlmDefault, readLlmConfig, readLlmToken, readLlmTokenWithSource,
  testLlmConfig, tokenFile, updateLlmConfig, writeLlmToken,
} from '../src/llm-settings.js';
import { LlmHealthMonitor } from '../src/llm-status.js';
import { getAppSetting, setAppSetting } from '../src/notification-settings.js';
import { cleanup, testDb, tmpDataDir, T0 } from './helpers.js';

const URL_KEY = 'https://foundation-models.api.cloud.ru/v1';
const LOOPBACK = 'http://127.0.0.1:1234/v1';

// Мок Keychain по service: Map<service, token>; журнал вызовов для проверки порядка.
function fakeKeychain(entries = {}) {
  const calls = [];
  const readGenericPassword = async ({ service, account }) => {
    calls.push({ service, account });
    return entries[service] ?? null;
  };
  return { calls, readGenericPassword, entries };
}

test('дефолты: Cloud.ru GigaChat, провайдер cloudru, reasoning off; GigaGateway экспортирован для пресета', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  assert.equal(CLOUDRU_BASE_URL, 'https://foundation-models.api.cloud.ru/v1');
  assert.equal(CLOUDRU_DEFAULT_MODEL, 'GigaChat/GigaChat-4-708B-A41');
  assert.equal(DEFAULT_LLM_PROVIDER, 'cloudru');
  assert.equal(GIGAGATEWAY_BASE_URL, 'https://gigagateway.eye.salute.ru/litellm/v1');
  const cfg = readLlmConfig(ctx.db, {});
  assert.deepEqual(
    [cfg.provider, cfg.base_url, cfg.model, cfg.reasoning_effort],
    ['cloudru', CLOUDRU_BASE_URL, CLOUDRU_DEFAULT_MODEL, 'off'],
  );
  const viaEnv = readLlmConfig(ctx.db, { MM_LLM_BASE_URL: LOOPBACK, MM_LLM_MODEL: 'local' });
  assert.deepEqual([viaEnv.base_url, viaEnv.model], [LOOPBACK, 'local']);
});

test('приоритет токена: secretStore -> Keychain(service=URL) -> env -> файл -> legacy Keychain', async (t) => {
  const dir = tmpDataDir();
  t.after(() => cleanup(dir));
  const kc = fakeKeychain({ [URL_KEY]: 'kc-url', 'mostiq-llm': 'kc-legacy' });
  const base = { dataDir: dir, platform: 'darwin', readGenericPassword: kc.readGenericPassword, baseUrl: URL_KEY };
  const env = { CLOUDRU_API_KEY: 'env-cloudru', MM_LLM_API_KEY: 'env-mm' };
  fs.mkdirSync(path.dirname(tokenFile(base)), { recursive: true });
  fs.writeFileSync(tokenFile(base), 'file-tok\n');
  for (const name of ['llm-store.url', 'llm-token.url', 'llm-legacy-kc.url']) fs.writeFileSync(path.join(path.dirname(tokenFile(base)), name), `${URL_KEY}\n`);

  const saved = await readLlmTokenWithSource({ ...base, env, secretStore: { getSecret: async () => 'store-tok' } });
  assert.deepEqual(saved, { token: 'store-tok', source: 'saved' });
  assert.equal(kc.calls.length, 0, 'secretStore обгоняет Keychain');

  const fromKc = await readLlmTokenWithSource({ ...base, env });
  assert.deepEqual(fromKc, { token: 'kc-url', source: 'keychain' });
  assert.deepEqual(kc.calls[0], { service: URL_KEY, account: 'mostiq' });

  delete kc.entries[URL_KEY];
  assert.deepEqual(await readLlmTokenWithSource({ ...base, env }), { token: 'env-cloudru', source: 'env' });
  assert.deepEqual(await readLlmTokenWithSource({ ...base, env: { MM_LLM_API_KEY: 'env-mm' } }), { token: 'env-mm', source: 'env' });
  assert.deepEqual(await readLlmTokenWithSource({ ...base, baseUrl: GIGAGATEWAY_BASE_URL, env: { LITELLM_KEY: 'env-lite' } }), { token: 'env-lite', source: 'env' });
  assert.deepEqual(await readLlmTokenWithSource({ ...base, env: { LITELLM_KEY: 'env-lite' } }), { token: 'file-tok', source: 'saved' }, 'LITELLM_KEY не утекает на Cloud.ru');
  assert.deepEqual(await readLlmTokenWithSource({ ...base, env: {} }), { token: 'file-tok', source: 'saved' });

  fs.unlinkSync(tokenFile(base));
  assert.deepEqual(await readLlmTokenWithSource({ ...base, env: {} }), { token: 'kc-legacy', source: 'keychain' });
  delete kc.entries['mostiq-llm'];
  assert.deepEqual(await readLlmTokenWithSource({ ...base, env: {} }), { token: '', source: 'none' });
});

test('Keychain по URL: сначала -a mostiq, затем без -a, затем URL с хвостовым "/"', async () => {
  const url = URL_KEY;
  const kc = fakeKeychain({ [`${url}/`]: 'kc-slash' });
  const deps = { platform: 'darwin', readGenericPassword: kc.readGenericPassword, env: {} };
  assert.equal(await readLlmToken(deps, `${url}/`), 'kc-slash');
  assert.deepEqual(kc.calls.slice(0, 3), [
    { service: url, account: 'mostiq' },
    { service: url, account: null },
    { service: `${url}/`, account: null },
  ]);
  const kcAnyAccount = fakeKeychain({ [url]: 'kc-any' });
  const found = await readLlmTokenWithSource(
    { platform: 'darwin', readGenericPassword: async (p) => (p.account === 'mostiq' ? null : kcAnyAccount.readGenericPassword(p)), env: {} },
    url,
  );
  assert.deepEqual(found, { token: 'kc-any', source: 'keychain' });
});

test('Keychain через execFile-мок: security find-generic-password -s <URL> -a mostiq -w, shell:false', async () => {
  const seen = [];
  const execFile = (bin, args, opts, cb) => {
    seen.push({ bin, args, opts });
    if (args.includes('-a')) cb(Object.assign(new Error('not found'), { code: 44 }));
    else cb(null, 'tok-any-account\n');
  };
  const res = await readLlmTokenWithSource({ platform: 'darwin', execFile, env: {} }, URL_KEY);
  assert.deepEqual(res, { token: 'tok-any-account', source: 'keychain' });
  assert.deepEqual(seen[0].args, ['find-generic-password', '-s', URL_KEY, '-a', 'mostiq', '-w']);
  assert.deepEqual(seen[1].args, ['find-generic-password', '-s', URL_KEY, '-w']);
  assert.ok(seen.every((c) => c.bin === 'security' && c.opts.shell === false));
});

test('writeLlmToken: пишет в Keychain с service=канонический URL и удаляет устаревший файл; при сбое — файл 0600', async (t) => {
  const dir = tmpDataDir();
  t.after(() => cleanup(dir));
  const writes = [];
  const deps = {
    dataDir: dir, platform: 'darwin', env: {},
    writeGenericPassword: async (params) => { writes.push(params); return true; },
  };
  const file = tokenFile(deps);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'stale\n');
  await writeLlmToken(deps, '  sk-kc  ', { baseUrl: `${URL_KEY}/?x=1#h` });
  assert.deepEqual(writes, [{ service: URL_KEY, account: 'mostiq', secret: 'sk-kc' }]);
  assert.equal(fs.existsSync(file), false, 'устаревший secrets/llm-token удалён');

  await writeLlmToken(
    { ...deps, writeGenericPassword: async () => { throw new Error('keychain locked'); } },
    'sk-file',
    { baseUrl: URL_KEY },
  );
  assert.equal(fs.readFileSync(file, 'utf8'), 'sk-file\n');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('updateLlmConfig передаёт baseUrl в Keychain, DTO отдаёт keychain_key/token_source без утечки токена; testLlmConfig берёт токен по URL', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const store = {};
  const deps = {
    db: ctx.db, dataDir: ctx.dir, platform: 'darwin', env: { CLOUDRU_API_KEY: 'env-must-not-leak' },
    writeGenericPassword: async ({ service, secret }) => { store[service] = secret; return true; },
    readGenericPassword: async ({ service }) => store[service] ?? null,
  };
  const dto = await updateLlmConfig(deps, { base_url: `${URL_KEY}/`, token: 'sk-cloud-1' });
  assert.deepEqual(store, { [URL_KEY]: 'sk-cloud-1' });
  assert.equal(dto.has_token, true);
  assert.equal(dto.token_source, 'keychain');
  assert.equal(dto.keychain_key, URL_KEY);
  assert.equal(dto.keychain_supported, true);
  assert.equal(dto.settings.keychain_key, URL_KEY);
  assert.equal(JSON.stringify(dto).includes('sk-cloud-1'), false);
  assert.equal((await buildLlmDto(deps)).token_source, 'keychain');

  const auth = [];
  const fetchImpl = async (url, init) => { auth.push({ url, auth: init?.headers?.authorization || null }); return { ok: true, status: 200, async json() { return { data: [{ id: 'GigaChat/GigaChat-4-708B-A41' }] }; } }; };
  const same = await testLlmConfig({ ...deps, fetchImpl }, {});
  assert.equal(same.ok, true);
  assert.deepEqual(auth[0], { url: `${URL_KEY}/models`, auth: 'Bearer sk-cloud-1' });
  const other = await testLlmConfig({ ...deps, fetchImpl }, { base_url: 'https://other.example.com/v1' });
  assert.equal(other.has_token, false);
  assert.equal(auth[1].auth, null, 'токен Cloud.ru и env не уходят на чужой URL');
  store['https://other.example.com/v1'] = 'sk-other';
  const otherKc = await testLlmConfig({ ...deps, fetchImpl }, { base_url: 'https://other.example.com/v1' });
  assert.equal(otherKc.has_token, true);
  assert.equal(auth[2].auth, 'Bearer sk-other');
});

test('миграция: сохранённый GigaGateway без токена -> Cloud.ru; с токеном, MM_LLM_BASE_URL или кастомным URL — без изменений', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const legacy = { enabled: true, provider: 'gigagateway', base_url: GIGAGATEWAY_BASE_URL, model: 'web-access/moonshotai/Kimi-K2.6', auto_enrich_enabled: true };
  const deps = { db: ctx.db, dataDir: ctx.dir, env: {}, secretStore: {}, now: () => T0 };

  setAppSetting(ctx.db, 'llm_settings', legacy, T0);
  assert.equal(await migrateLegacyLlmDefault({ ...deps, env: { MM_LLM_BASE_URL: LOOPBACK } }), false);
  assert.equal(readLlmConfig(ctx.db, {}).base_url, GIGAGATEWAY_BASE_URL, 'MM_LLM_BASE_URL блокирует миграцию');

  await writeLlmToken(deps, 'gg-token', { baseUrl: GIGAGATEWAY_BASE_URL });
  assert.equal(await migrateLegacyLlmDefault(deps), false);
  assert.equal(readLlmConfig(ctx.db, {}).base_url, GIGAGATEWAY_BASE_URL, 'токен под GigaGateway сохраняет пресет');
  await writeLlmToken(deps, '', { baseUrl: GIGAGATEWAY_BASE_URL });

  assert.equal(await migrateLegacyLlmDefault(deps), true);
  const migrated = readLlmConfig(ctx.db, {});
  assert.deepEqual([migrated.provider, migrated.base_url, migrated.model], ['cloudru', CLOUDRU_BASE_URL, CLOUDRU_DEFAULT_MODEL]);
  assert.equal(migrated.enabled, true);
  assert.equal(getAppSetting(ctx.db, 'llm_settings').auto_enrich_enabled, true, 'прочие настройки сохранены');
  assert.equal(await migrateLegacyLlmDefault(deps), false, 'идемпотентно');

  setAppSetting(ctx.db, 'llm_settings', { ...legacy, base_url: LOOPBACK }, T0);
  assert.equal(await migrateLegacyLlmDefault(deps), false);
  assert.equal(readLlmConfig(ctx.db, {}).base_url, LOOPBACK);
});

test('LlmHealthMonitor: нелокальный URL без токена -> LLM_TOKEN_MISSING сразу (без fetch); loopback без токена проверяется', async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched += 1; return { ok: true, status: 200, async json() { return { data: [{ id: 'm1' }] }; } }; };
  const missing = await new LlmHealthMonitor({ baseUrl: URL_KEY, env: {}, secretStore: {}, fetchImpl }).probe();
  assert.equal(missing.llm_available, false);
  assert.equal(missing.llm_status_reason, 'LLM_TOKEN_MISSING');
  assert.equal(fetched, 0, 'проба не должна ждать сеть/таймаут');

  const local = await new LlmHealthMonitor({ baseUrl: LOOPBACK, env: {}, secretStore: {}, fetchImpl }).probe();
  assert.equal(local.llm_available, true);
  assert.equal(fetched, 1);

  const kc = fakeKeychain({ [URL_KEY]: 'kc-tok' });
  const viaKc = await new LlmHealthMonitor({
    baseUrl: URL_KEY, env: {}, platform: 'darwin', readGenericPassword: kc.readGenericPassword, fetchImpl,
  }).probe();
  assert.equal(viaKc.llm_available, true);
});

test('LlmHealthMonitor: HTTP 401/403 от /models -> LLM_AUTH_ERROR без утечки токена', async () => {
  for (const status of [401, 403]) {
    const snap = await new LlmHealthMonitor({
      baseUrl: URL_KEY, platform: 'linux', env: { CLOUDRU_API_KEY:'sk-super-secret-777' },
      fetchImpl: async () => ({ ok: false, status, async json() { return {}; } }),
    }).probe();
    assert.equal(snap.llm_available, false);
    assert.equal(snap.llm_status_reason, 'LLM_AUTH_ERROR');
    assert.equal(JSON.stringify(snap).includes('sk-super-secret-777'), false);
  }
  const server = await new LlmHealthMonitor({
    baseUrl: URL_KEY, platform: 'linux', env: { CLOUDRU_API_KEY:'k' },
    fetchImpl: async () => ({ ok: false, status: 500, async json() { return {}; } }),
  }).probe();
  assert.match(server.llm_status_reason, /HTTP 500/);
});

// F-008 (BLOCKER-SAFETY): токен, сохранённый под URL A (secretStore/файл/memory/legacy Keychain), не уходит на URL B.
const OTHER_URL = 'https://other.example.com/v1';
function fakeSecretStore() {
  const s = { value: '' };
  return { getSecret: async () => s.value, setSecret: async (_n, v) => { s.value = v; }, deleteSecret: async () => { s.value = ''; } };
}
const common = (ctx) => ({ db: ctx.db, dataDir: ctx.dir, env: {}, platform: 'linux' });
const F008_BACKENDS = {
  secretStore: { seed: 'tokA', deps: (ctx) => ({ ...common(ctx), secretStore: fakeSecretStore() }) },
  file: { seed: 'tokA', deps: (ctx) => ({ ...common(ctx), secretStore: {} }) },
  memory: { seed: 'tokA', deps: (ctx) => ({ db: ctx.db, env: {}, platform: 'linux' }), noSidecar: true },
  legacyKeychain: {
    seed: '', urlA: GIGAGATEWAY_BASE_URL,
    deps: (ctx) => ({
      ...common(ctx), platform: 'darwin', secretStore: {}, readGenericPassword: fakeKeychain({ 'mostiq-llm': 'legacy-tok' }).readGenericPassword,
    }),
  },
};

for (const [name, backend] of Object.entries(F008_BACKENDS)) {
  test(`F-008 [${name}]: смена base_url без нового токена не отдаёт токен URL A на URL B`, async (t) => {
    const ctx = testDb();
    t.after(ctx.close);
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, auth: init?.headers?.authorization || null });
      return { ok: true, status: 200, async json() { return { data: [{ id: 'm1' }] }; } };
    };
    const missing = async (extra, opts) => (await new LlmHealthMonitor({ ...deps, ...extra, fetchImpl }).probe(opts)).llm_status_reason;
    const deps = { ...backend.deps(ctx), now: () => T0 };
    const expected = backend.seed || 'legacy-tok';
    const urlA = backend.urlA || URL_KEY;
    if (backend.urlA) setAppSetting(ctx.db, 'llm_settings', { base_url: urlA }, T0);
    if (backend.seed) await writeLlmToken(deps, backend.seed, { baseUrl: urlA });
    await updateLlmConfig(deps, { base_url: urlA });
    assert.equal((await readLlmTokenWithSource(deps, urlA)).token, expected, 'для URL A токен доступен');
    assert.equal(await missing({}, { baseUrl: OTHER_URL }), 'LLM_TOKEN_MISSING', 'override на URL B при сохранённом A');

    await updateLlmConfig(deps, { base_url: OTHER_URL });
    assert.deepEqual(await readLlmTokenWithSource(deps, OTHER_URL), { token: '', source: 'none' });
    assert.equal((await readLlmTokenWithSource(deps, urlA)).token, expected, 'URL A сохраняет свой токен');
    assert.equal(await missing({}), 'LLM_TOKEN_MISSING');
    // Без БД привязка живёт в sidecar/памяти secretStore: baseUrl B всё равно токен A не получает.
    if (!backend.noSidecar) assert.equal(await missing({ db: undefined, baseUrl: OTHER_URL }), 'LLM_TOKEN_MISSING');
    assert.deepEqual(calls, [], 'на URL B не ушёл ни один запрос (а значит и Authorization)');

    // Токен Keychain, сохранённый именно под URL B, по-прежнему работает.
    const depsKc = { ...deps, platform: 'darwin', readGenericPassword: fakeKeychain({ [OTHER_URL]: 'tokB' }).readGenericPassword };
    assert.deepEqual(await readLlmTokenWithSource(depsKc, OTHER_URL), { token: 'tokB', source: 'keychain' });
    assert.equal((await new LlmHealthMonitor({ ...depsKc, fetchImpl }).probe()).llm_available, true);
    assert.deepEqual(calls, [{ url: `${OTHER_URL}/models`, auth: 'Bearer tokB' }]);
  });
}

test('F-008: явное сохранение токена под URL B переопределяет привязку, миграция GigaGateway без токена -> source none', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const deps = { db: ctx.db, dataDir: ctx.dir, env: {}, platform: 'linux', secretStore: {}, now: () => T0 };
  await updateLlmConfig(deps, { base_url: URL_KEY, token: 'tokA' });
  await updateLlmConfig(deps, { base_url: OTHER_URL });
  assert.equal((await readLlmTokenWithSource(deps, OTHER_URL)).source, 'none');
  await updateLlmConfig(deps, { token: 'tokB' });
  assert.deepEqual(await readLlmTokenWithSource(deps, OTHER_URL), { token: 'tokB', source: 'saved' });
  assert.equal((await readLlmTokenWithSource(deps, URL_KEY)).source, 'none', 'токен B не уходит на URL A');
  // Миграция GigaGateway -> Cloud.ru на чистой БД: токена нет ни в одном источнике.
  const fresh = testDb();
  t.after(fresh.close);
  const freshDeps = { ...deps, db: fresh.db, dataDir: fresh.dir };
  setAppSetting(fresh.db, 'llm_settings', { enabled: true, provider: 'gigagateway', base_url: GIGAGATEWAY_BASE_URL }, T0);
  assert.equal(await migrateLegacyLlmDefault(freshDeps), true);
  assert.equal(readLlmConfig(fresh.db, {}).base_url, CLOUDRU_BASE_URL);
  assert.equal((await readLlmTokenWithSource(freshDeps, CLOUDRU_BASE_URL)).source, 'none');
});
