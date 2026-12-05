// UX-v11 cycle 4: F-008 (независимые привязки бэкендов токена) и F-009 (URL > 256 символов, fail-closed).
// Герметично: только DI-моки secretStore / readGenericPassword / writeGenericPassword, реальный `security` не вызывается.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createLlmClient } from '../src/llm.js';
import {
  GIGAGATEWAY_BASE_URL, readLlmTokenWithSource, tokenFile, updateLlmConfig, writeLlmToken,
} from '../src/llm-settings.js';
import { LlmHealthMonitor } from '../src/llm-status.js';
import { bindLegacyTokenToUrl, tokenUrlFile } from '../src/llm-token.js';
import { readLlmConfig } from '../src/llm-settings.js';
import { testDb, tmpDataDir, cleanup, T0 } from './helpers.js';

const URL_A = 'https://llm-a.example.com/v1';
const URL_B = 'https://other.example.com/v1';
const LONG_URL_A = `https://llm-long.example.com/${'a'.repeat(270)}/v1`;
const NONE = { token: '', source: 'none' };
const lookupImpl = async () => [{ address: '93.184.216.34', family: 4 }];

function fakeStore() {
  const s = { value: '' };
  return { getSecret: async () => s.value, setSecret: async (_n, v) => { s.value = v; }, deleteSecret: async () => { s.value = ''; } };
}
// Мок Keychain: Map<"service|account", токен>; чтение без account — по любой записи этого service.
function fakeKc(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    readGenericPassword: async ({ service, account }) => map.get(`${service}|${account ?? 'mostiq'}`) || map.get(`${service}|default`) || null,
    writeGenericPassword: async ({ service, account, secret }) => { map.set(`${service}|${account}`, secret); return true; },
    deleteGenericPassword: async ({ service, account }) => map.delete(`${service}|${account}`),
  };
}
const base = (ctx) => ({ db: ctx.db, dataDir: ctx.dir, env: {}, now: () => T0 });
const fileDeps = (ctx) => ({ ...base(ctx), platform: 'linux', secretStore: {} });
const storeDeps = (ctx) => ({ ...base(ctx), platform: 'linux', secretStore: fakeStore() });
const kcDeps = (ctx, kc) => ({ ...base(ctx), platform: 'darwin', secretStore: {}, ...kc });
const read = async (deps, url, opts) => readLlmTokenWithSource(deps, url, opts);

test('F-008: токен A в файле не воскресает на URL B после записи в secretStore', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  await writeLlmToken(fileDeps(ctx), 'tok-A', { baseUrl: URL_A });
  assert.equal(fs.existsSync(tokenFile(fileDeps(ctx))), true);
  assert.deepEqual(await read(fileDeps(ctx), URL_A), { token: 'tok-A', source: 'saved' });

  const working = storeDeps(ctx);
  await writeLlmToken(working, 'tok-B', { baseUrl: URL_B });
  assert.equal(fs.existsSync(tokenFile(working)), false, 'устаревший файл удалён');
  assert.equal(fs.existsSync(tokenUrlFile(working)), false, 'sidecar файла удалён');
  assert.deepEqual(await read(working, URL_B), { token: 'tok-B', source: 'saved' });
  assert.deepEqual(await read(fileDeps(ctx), URL_B), NONE, 'secretStore недоступен: токен A не отдаётся для B');
  assert.deepEqual(await read(fileDeps(ctx), URL_A), NONE);
});

for (const [writer, makeDeps] of [['secretStore', storeDeps], ['файл', fileDeps]]) {
  test(`F-008: legacy Keychain не уходит на URL B после записи токена B (${writer})`, async (t) => {
    const ctx = testDb();
    t.after(ctx.close);
    const kc = fakeKc({ 'mostiq-llm|default': 'legacy-A' });
    const noStore = kcDeps(ctx, kc);
    assert.equal((await read(noStore, GIGAGATEWAY_BASE_URL)).token, 'legacy-A', 'до записи legacy-токен доступен для GigaGateway');
    // Без writeGenericPassword запись идёт в secretStore / файл (Keychain для записи недоступен).
    const writerDeps = { ...makeDeps(ctx), platform: 'darwin', readGenericPassword: kc.readGenericPassword };
    await writeLlmToken(writerDeps, 'tok-B', { baseUrl: URL_B });
    const after = await read(noStore, URL_B); // secretStore недоступен
    assert.notEqual(after.token, 'legacy-A', 'legacy-A закреплён и не доступен для B');
    assert.deepEqual(after, writer === 'файл' ? { token: 'tok-B', source: 'saved' } : NONE);
    assert.notEqual((await read(noStore, GIGAGATEWAY_BASE_URL)).token, 'legacy-A');
    assert.equal(kc.map.get('mostiq-llm|default'), 'legacy-A', 'запись Keychain не тронута');
  });
}

const F009_BACKENDS = {
  secretStore: (ctx) => storeDeps(ctx),
  file: (ctx) => fileDeps(ctx),
  legacyKeychain: (ctx) => kcDeps(ctx, fakeKc()),
};
for (const [name, makeDeps] of Object.entries(F009_BACKENDS)) {
  test(`F-009 [${name}]: URL > 256 символов -> смена base_url не отдаёт токен на URL B`, async (t) => {
    const ctx = testDb();
    t.after(ctx.close);
    assert.ok(LONG_URL_A.length > 300);
    const deps = makeDeps(ctx);
    await updateLlmConfig(deps, { base_url: LONG_URL_A, token: 'tok-long-A' });
    assert.deepEqual(await read(deps, LONG_URL_A), { token: 'tok-long-A', source: 'saved' });

    await updateLlmConfig(deps, { base_url: URL_B });
    assert.deepEqual(await read(deps, URL_B), NONE);
    assert.equal((await read(deps, LONG_URL_A)).token, 'tok-long-A', 'длинный URL A сохраняет свой токен');

    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, auth: init?.headers?.authorization || null });
      return { ok: true, status: 200, async json() { return { model: 'm', data: [{ id: 'm1' }], choices: [{ message: { content: 'ok' } }] }; } };
    };
    const snap = await new LlmHealthMonitor({ ...deps, fetchImpl }).probe();
    assert.equal(snap.llm_status_reason, 'LLM_TOKEN_MISSING');
    await createLlmClient({
      db: ctx.db, dataDir: ctx.dir, model: 'm', env: {}, lookupImpl, fetchImpl, tokenDeps: deps,
    }).chat({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(calls.length, 1, 'монитор запроса не делал, клиент — один');
    assert.equal(String(calls[0].url).includes('other.example.com'), true);
    assert.equal(calls[0].auth, null, 'Authorization на URL B не отправлен');
  });
}

test('F-009: явно невалидный URL -> fail-closed при токене в secretStore / файле / legacy Keychain', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const store = storeDeps(ctx);
  await writeLlmToken(store, 'tok-store', { baseUrl: URL_A });
  assert.deepEqual(await read(store, 'not-a-url'), NONE);
  const file = fileDeps(ctx);
  await writeLlmToken(file, 'tok-file', { baseUrl: URL_A });
  assert.deepEqual(await read(file, 'not-a-url'), NONE);
  const ctx2 = testDb();
  t.after(ctx2.close);
  const kc = kcDeps(ctx2, fakeKc({ 'mostiq-llm|default': 'legacy-A' }));
  assert.deepEqual(await read(kc, 'not-a-url'), NONE);
  assert.deepEqual(await read(kc, 'ftp://example.com/v1'), NONE);
});

test('F-009: legacy-вызов без URL и URL <= 256 символов работают как раньше', async (t) => {
  const kc = fakeKc({ 'mostiq-llm|default': 'legacy-tok' });
  assert.deepEqual(
    await readLlmTokenWithSource({ env: {}, platform: 'darwin', secretStore: {}, readGenericPassword: kc.readGenericPassword }),
    { token: 'legacy-tok', source: 'keychain' },
  );
  const ctx = testDb();
  t.after(ctx.close);
  const shortUrl = `https://llm-short.example.com/${'a'.repeat(100)}/v1`;
  const kc2 = fakeKc();
  const deps = kcDeps(ctx, kc2);
  await updateLlmConfig(deps, { base_url: shortUrl, token: 'tok-short' });
  assert.deepEqual(await read(deps, shortUrl), { token: 'tok-short', source: 'keychain' });
  assert.equal(kc2.map.get(`${shortUrl}|mostiq`), 'tok-short', 'URL <= 256 пишется в Keychain по URL');
  await updateLlmConfig(deps, { base_url: URL_B });
  assert.deepEqual(await read(deps, URL_B), NONE);
  assert.equal((await read(deps, shortUrl)).token, 'tok-short');
});

// Cycle 5: RW-001 (deleteSecret падает), RW-002 (привязка secretStore без db), RW-003 (fail-closed sidecar).
const sharedStore = (backing, { failDelete = false } = {}) => ({
  getSecret: async () => backing.value,
  setSecret: async (_n, v) => { backing.value = v; },
  deleteSecret: async () => { if (failDelete) throw new Error('keychain locked'); backing.value = ''; },
});

test('RW-001: deleteSecret упал -> привязка secretStore не снимается, URL B не получает токен A', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const backing = { value: '' };
  const deps = { ...base(ctx), platform: 'linux', secretStore: sharedStore(backing, { failDelete: true }) };
  await writeLlmToken(deps, 'tok-A', { baseUrl: URL_A });
  await writeLlmToken(deps, '', { baseUrl: URL_A });
  assert.equal(backing.value, 'tok-A', 'секрет не удалился');
  assert.deepEqual(await read(deps, URL_B), NONE, 'тот же secretStore');
  const fresh = { env: {}, dataDir: ctx.dir, platform: 'linux', secretStore: sharedStore(backing) };
  assert.deepEqual(await read(fresh, URL_B), NONE, 'новый secretStore без db');
  assert.deepEqual(await read(fresh, URL_A), { token: 'tok-A', source: 'saved' });
});

test('RW-002: привязка secretStore переживает новый экземпляр без db (sidecar в dataDir)', async (t) => {
  const dir = tmpDataDir();
  t.after(() => cleanup(dir));
  const backing = { value: '' };
  const mk = () => ({ db: undefined, dataDir: dir, env: {}, platform: 'linux', secretStore: sharedStore(backing) });
  await writeLlmToken(mk(), 'tok-A', { baseUrl: URL_A });
  assert.equal(fs.existsSync(`${dir}/secrets/llm-store.url`), true);
  const store2 = mk();
  assert.deepEqual(await read(store2, URL_A), { token: 'tok-A', source: 'saved' });
  assert.deepEqual(await read(store2, URL_B), NONE);
});

const skipRoot = process.getuid?.() === 0 ? 'root обходит chmod' : false;

test('RW-003a: нечитаемый sidecar файла -> fail-closed, токен A не уходит на URL B', { skip: skipRoot }, async (t) => {
  const ctx = testDb();
  const deps = fileDeps(ctx);
  const sidecar = tokenUrlFile(deps);
  t.after(() => { if (fs.existsSync(sidecar)) fs.chmodSync(sidecar, 0o600); ctx.close(); }); // права вернуть ДО cleanup
  await updateLlmConfig(deps, { base_url: URL_A, token: 'tok-A' });
  assert.deepEqual(await read(deps, URL_A), { token: 'tok-A', source: 'saved' });
  fs.chmodSync(sidecar, 0o000);
  await updateLlmConfig(deps, { base_url: URL_B });
  assert.deepEqual(await read(deps, URL_B), NONE, 'токен A не утёк');
});

test('RW-003b: sidecar записать нельзя -> смена base_url прерывается', { skip: skipRoot }, async (t) => {
  const ctx = testDb();
  const dir = `${ctx.dir}/secrets`;
  t.after(() => { if (fs.existsSync(dir)) fs.chmodSync(dir, 0o700); ctx.close(); }); // права вернуть ДО cleanup
  const deps = { ...fileDeps(ctx), env: { MM_LLM_BASE_URL: GIGAGATEWAY_BASE_URL } }; // без миграции пустого GigaGateway в Cloud.ru
  await updateLlmConfig(deps, { base_url: GIGAGATEWAY_BASE_URL });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(tokenFile(deps), 'tok-A\n', { mode: 0o600 }); // файл без привязки
  fs.chmodSync(dir, 0o500);
  await assert.rejects(updateLlmConfig(deps, { base_url: URL_B }));
  assert.equal(readLlmConfig(ctx.db, {}).base_url, GIGAGATEWAY_BASE_URL, 'base_url не переключён');
  fs.chmodSync(dir, 0o700);
  assert.equal((await read(deps, GIGAGATEWAY_BASE_URL)).token, 'tok-A');
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { ok: true, status: 200, async json() { return { data: [{ id: 'm1' }] }; } }; };
  const snap = await new LlmHealthMonitor({ ...deps, fetchImpl }).probe({ baseUrl: URL_B });
  assert.equal(snap.llm_status_reason, 'LLM_TOKEN_MISSING');
  assert.equal(calls.length, 0, 'запросов на URL B нет');
});

// Cycle 6: F-001 (fail-closed слияние привязок, ключ (store, dataDir)), F-002 (ошибка привязки после Keychain-записи).
const dirDeps = (dir, store, db) => ({ db, dataDir: dir, env: {}, platform: 'linux', secretStore: store });
const tmpDir = (t) => { const d = tmpDataDir(); t.after(() => cleanup(d)); return d; };
const lock = (t, file) => { fs.chmodSync(file, 0o000); t.after(() => { if (fs.existsSync(file)) fs.chmodSync(file, 0o600); }); };

for (const scenario of ['URL B', 'REVOKED']) {
  test(`F-001a: db расходится с dataDir (${scenario}) -> чтение с db и новым store fail-closed`, async (t) => {
    const ctx = testDb();
    t.after(ctx.close);
    const backing = { value: '' };
    await writeLlmToken(dirDeps(ctx.dir, sharedStore(backing), ctx.db), 'tok-A', { baseUrl: URL_A });
    if (scenario === 'URL B') {
      await writeLlmToken(dirDeps(ctx.dir, sharedStore(backing), undefined), 'tok-B', { baseUrl: URL_B });
    } else {
      fs.unlinkSync(`${ctx.dir}/secrets/llm-store.url`); // привязки в dataDir нет, deleteSecret падает -> REVOKED
      await writeLlmToken(dirDeps(ctx.dir, sharedStore(backing, { failDelete: true }), undefined), '', { baseUrl: URL_A });
      assert.equal(fs.readFileSync(`${ctx.dir}/secrets/llm-store.url`, 'utf8').trim(), '__revoked__');
    }
    assert.deepEqual(await read(dirDeps(ctx.dir, sharedStore(backing), ctx.db), URL_A), NONE);
  });
}

test('F-001b: нечитаемый llm-store.url при валидной привязке в db -> fail-closed', { skip: skipRoot }, async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const backing = { value: '' };
  await writeLlmToken(dirDeps(ctx.dir, sharedStore(backing), ctx.db), 'tok-A', { baseUrl: URL_A });
  assert.equal((await read(dirDeps(ctx.dir, sharedStore(backing), ctx.db), URL_A)).token, 'tok-A');
  lock(t, `${ctx.dir}/secrets/llm-store.url`);
  assert.deepEqual(await read(dirDeps(ctx.dir, sharedStore(backing), ctx.db), URL_A), NONE);
});

test('F-001b: нечитаемый llm-legacy-kc.url при валидной привязке в db -> legacy Keychain не отдаётся', { skip: skipRoot }, async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const deps = kcDeps(ctx, fakeKc({ 'mostiq-llm|default': 'legacy-A' }));
  await bindLegacyTokenToUrl(deps, URL_A);
  assert.deepEqual(await read(deps, URL_A), { token: 'legacy-A', source: 'keychain' });
  lock(t, `${ctx.dir}/secrets/llm-legacy-kc.url`);
  assert.deepEqual(await read(deps, URL_A), NONE);
});

test('F-001c: один secretStore на двух dataDir -> привязки не смешиваются', async (t) => {
  const [dir1, dir2] = [tmpDir(t), tmpDir(t)];
  const store = sharedStore({ value: '' });
  await writeLlmToken(dirDeps(dir2, store), 'tok-2', { baseUrl: URL_B });
  await writeLlmToken(dirDeps(dir1, store), 'tok-1', { baseUrl: URL_A });
  assert.deepEqual(await read(dirDeps(dir1, store), URL_A), { token: 'tok-1', source: 'saved' });
  assert.deepEqual(await read(dirDeps(dir2, store), URL_A), NONE, 'dataDir2 привязан к URL B');
});

for (const [name, baseUrl] of [['URL <= 256 (pinLegacyKc)', URL_A], ['URL > 256 (file fallback)', LONG_URL_A]]) {
  test(`F-002 [${name}]: Keychain записан, sidecar записать нельзя -> reject, plaintext-файла нет`, { skip: skipRoot }, async (t) => {
    const dir = tmpDir(t);
    const secrets = `${dir}/secrets`;
    fs.mkdirSync(secrets, { recursive: true, mode: 0o700 });
    t.after(() => { if (fs.existsSync(secrets)) fs.chmodSync(secrets, 0o700); }); // права вернуть ДО cleanup
    let kcCalls = 0;
    const deps = { dataDir: dir, env: {}, platform: 'darwin', secretStore: {}, writeGenericPassword: async () => { kcCalls += 1; return true; } };
    fs.chmodSync(secrets, 0o500);
    await assert.rejects(writeLlmToken(deps, 'tok-A', { baseUrl }));
    assert.equal(kcCalls, baseUrl === LONG_URL_A ? 0 : 1);
    assert.equal(fs.existsSync(`${secrets}/llm-token`), false, 'токен не ушёл в plaintext-файл');
  });
}

// Cycle 7: F-017 — ошибка чтения привязки из db fail-closed; ошибка записи без dataDir не глотается.
const boom = () => { throw new Error('db write failed'); };
const brokenDb = { prepare: boom };
const bindFailDb = (db) => new Proxy(db, { get: (d, p) => (p !== 'prepare' ? (d[p]?.bind?.(d) ?? d[p]) : (sql) => { // падают только INSERT привязок
  const st = d.prepare(sql);
  return /INSERT/.test(sql) ? { run: (k, ...r) => (/^llm_(secret_store|legacy_kc)_url$/.test(k) ? boom() : st.run(k, ...r)) } : st;
}) });
const readFailBackends = {
  secretStore: async () => { const s = fakeStore(); await s.setSecret('llm_token', 'tok-A'); return { platform: 'linux', secretStore: s }; },
  legacyKeychain: async () => ({ platform: 'darwin', secretStore: {}, ...fakeKc({ 'mostiq-llm|default': 'legacy-A' }) }),
};
for (const [name, mk] of Object.entries(readFailBackends)) {
  test(`F-017 [${name}]: db.prepare падает при чтении привязки -> токен не уходит на другой URL`, async () => {
    assert.deepEqual(await read({ ...(await mk()), db: brokenDb, env: {} }, URL_B), NONE);
  });
}
test('F-017: db.prepare падает при записи привязки без dataDir -> bindLegacyTokenToUrl и updateLlmConfig отклоняются', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const deps = { db: bindFailDb(ctx.db), env: {}, platform: 'linux', secretStore: fakeStore() };
  await assert.rejects(bindLegacyTokenToUrl(deps, URL_A), /db write failed/);
  await assert.rejects(updateLlmConfig(deps, { base_url: URL_A, token: 'tok-A' }), /db write failed/);
});
