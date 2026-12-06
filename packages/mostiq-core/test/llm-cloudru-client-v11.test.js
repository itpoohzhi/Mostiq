// REQ-04 (UX-v11): клиент LLM — токен из Keychain по URL, Cloud.ru reasoning (off/low/medium/high), 422, reasoning-fallback.
// Герметично: loopback URL + lookupImpl, DI readGenericPassword / secretStore; реальный `security` не вызывается.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLlmClient } from '../src/llm.js';
import { sendChatMessage } from '../src/chat-service.js';
import { getOrCreateChatSession } from '../src/chat-store.js';
import { createEffortStripCache } from '../src/llm-reasoning.js';
import { updateLlmConfig } from '../src/llm-settings.js';
import { setAppSetting } from '../src/notification-settings.js';
import { testDb, T0 } from './helpers.js';

const LOOPBACK = 'http://127.0.0.1:1234/v1';
const lookupImpl = async () => [{ address: '127.0.0.1', family: 4 }];

function chatResponses(queue, calls) {
  return async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return queue.shift();
  };
}
const okMsg = (message) => ({ ok: true, status: 200, async json() { return { model: 'm', choices: [{ message }] }; } });

test('createLlmClient: токен из Keychain по URL, reasoning off по умолчанию, minimal->low, auto не отправляется', async () => {
  const calls = [];
  const readGenericPassword = async ({ service }) => (service === LOOPBACK ? 'kc-chat' : null);
  const common = {
    baseUrl: LOOPBACK, model: 'm', env: {}, lookupImpl,
    tokenDeps: { platform: 'darwin', readGenericPassword },
  };
  const queue = () => [okMsg({ content: 'ok' })];
  const def = createLlmClient({ ...common, fetchImpl: chatResponses(queue(), calls) });
  await def.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(calls[0].init.headers.authorization, 'Bearer kc-chat');
  assert.equal(calls[0].body.reasoning_effort, 'off');

  const legacy = createLlmClient({ ...common, reasoningEffort: 'minimal', fetchImpl: chatResponses(queue(), calls) });
  await legacy.chat({ messages: [] });
  assert.equal(calls[1].body.reasoning_effort, 'low');

  const auto = createLlmClient({ ...common, reasoningEffort: 'auto', fetchImpl: chatResponses(queue(), calls) });
  await auto.chat({ messages: [] });
  assert.equal('reasoning_effort' in calls[2].body, false);

  const explicit = createLlmClient({ ...common, apiKey: 'explicit', fetchImpl: chatResponses(queue(), calls) });
  await explicit.chat({ messages: [] });
  assert.equal(calls[3].init.headers.authorization, 'Bearer explicit');
});

test('createLlmClient: HTTP 422 про reasoning_effort -> повтор без параметра и запись в stripCache', async () => {
  const stripCache = createEffortStripCache();
  const calls = [];
  const detail = '{"detail":[{"loc":["body","reasoning_effort"],"msg":"Input should be off, low, medium or high","type":"invalid"}]}';
  const queue = [{ ok: false, status: 422, async text() { return detail; } }, okMsg({ content: 'после ретрая' })];
  const client = createLlmClient({
    baseUrl: LOOPBACK, model: 'm', apiKey: 'k', env: {}, lookupImpl, stripCache, reasoningEffort: 'high',
    fetchImpl: chatResponses(queue, calls),
  });
  const reply = await client.chat({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(reply.content, 'после ретрая');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.reasoning_effort, 'high');
  assert.equal('reasoning_effort' in calls[1].body, false);
  assert.equal(stripCache.shouldStrip(LOOPBACK, 'm', 'high'), true);

  const unrelated = createLlmClient({
    baseUrl: LOOPBACK, model: 'm', apiKey: 'k', env: {}, lookupImpl, stripCache: createEffortStripCache(),
    fetchImpl: chatResponses([{ ok: false, status: 422, async text() { return 'messages: field required'; } }], []),
  });
  await assert.rejects(() => unrelated.chat({ messages: [] }), /422/);
});

test('ответ без content: createLlmClient и chat-service берут reasoning / reasoning_content', async (t) => {
  const calls = [];
  const fromReasoning = createLlmClient({
    baseUrl: LOOPBACK, model: 'm', apiKey: 'k', env: {}, lookupImpl,
    fetchImpl: chatResponses([okMsg({ content: '', reasoning: 'Ответ из reasoning' }), okMsg({ content: null, reasoning_content: 'rc' })], calls),
  });
  assert.equal((await fromReasoning.chat({ messages: [] })).content, 'Ответ из reasoning');
  assert.equal((await fromReasoning.chat({ messages: [] })).content, 'rc');

  const ctx = testDb();
  t.after(ctx.close);
  const deps = { db: ctx.db, dataDir: ctx.dir, now: () => T0, env: {}, secretStore: {}, llmAvailable: true };
  await updateLlmConfig(deps, { base_url: LOOPBACK, model: 'm' });
  const session = getOrCreateChatSession(ctx.db, { scopeKind: 'thread', scopeId: 'p1', now: T0 });
  const res = await sendChatMessage(
    { ...deps, fetchImpl: chatResponses([okMsg({ content: '', reasoning: 'Чат из reasoning' })], []) },
    { sessionId: session.session_id, text: 'Привет' },
  );
  assert.equal(res.assistant_message.content, 'Чат из reasoning');
});

// F-016 (BLOCKER-SAFETY): baseUrl, отличный от сохранённого, не получает legacy/env токен — только Keychain по своему URL.
test('createLlmClient: чужой baseUrl не получает env/legacy токен, сохранённый — получает', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  setAppSetting(ctx.db, 'llm_settings', { base_url: 'https://foundation-models.api.cloud.ru/v1' }, T0);
  const readGenericPassword = async ({ service }) => (service === 'mostiq-llm' ? 'legacy-leak' : null);
  const tokenDeps = { platform: 'darwin', readGenericPassword, secretStore: {} };
  const env = { MM_LLM_API_KEY: 'env-leak' };
  const calls = [];
  const common = { db: ctx.db, dataDir: ctx.dir, model: 'm', env, lookupImpl, tokenDeps };

  const foreign = createLlmClient({ ...common, baseUrl: LOOPBACK, fetchImpl: chatResponses([okMsg({ content: 'ok' })], calls) });
  await foreign.chat({ messages: [] });
  assert.equal(calls[0].init.headers.authorization, undefined);

  const ownKc = createLlmClient({
    ...common, baseUrl: LOOPBACK, fetchImpl: chatResponses([okMsg({ content: 'ok' })], calls),
    tokenDeps: { ...tokenDeps, readGenericPassword: async ({ service }) => (service === LOOPBACK ? 'kc-own' : null) },
  });
  await ownKc.chat({ messages: [] });
  assert.equal(calls[1].init.headers.authorization, 'Bearer kc-own');

  setAppSetting(ctx.db, 'llm_settings', { base_url: LOOPBACK }, T0);
  const same = createLlmClient({ ...common, baseUrl: LOOPBACK, fetchImpl: chatResponses([okMsg({ content: 'ok' })], calls) });
  await same.chat({ messages: [] });
  assert.equal(calls[2].init.headers.authorization, 'Bearer env-leak', 'для сохранённого URL env-токен разрешён');
});

const OTHER = 'http://127.0.0.1:5678/v1';
const publicLookup = async () => [{ address: '1.1.1.1', family: 4 }];
// secretStore — геттер: каждый spread получает свежий объект, привязка URL живёт только в БД/sidecar (не в WeakMap).
const linuxDeps = { platform: 'linux', get secretStore() { return {}; } };

// F-001: явный baseUrl при пустом сохранённом URL — env/файл/legacy токен не уходит.
test('F-001: явный baseUrl без сохранённого URL не получает env-токен (с БД и без)', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const calls = [];
  const env = { MM_LLM_API_KEY: 'x' };
  const noDb = createLlmClient({
    baseUrl: LOOPBACK, model: 'm', env, lookupImpl, tokenDeps: linuxDeps, fetchImpl: chatResponses([okMsg({ content: 'ok' })], calls),
  });
  await noDb.chat({ messages: [] });
  assert.equal(calls[0].init.headers.authorization, undefined);

  const emptyDb = createLlmClient({
    db: ctx.db, dataDir: ctx.dir, baseUrl: LOOPBACK, model: 'm', env, lookupImpl, tokenDeps: linuxDeps,
    fetchImpl: chatResponses([okMsg({ content: 'ok' })], calls),
  });
  await emptyDb.chat({ messages: [] });
  assert.equal(calls[1].init.headers.authorization, undefined);

  // Первый запуск без явного baseUrl и без сохранённого URL: env-токен дефолтного провайдера работает.
  const firstBoot = createLlmClient({
    db: ctx.db, dataDir: ctx.dir, model: 'm', env: { GIGAGATEWAY_API_KEY: 'boot-tok' }, lookupImpl: publicLookup, tokenDeps: linuxDeps,
    fetchImpl: chatResponses([okMsg({ content: 'ok' })], calls),
  });
  await firstBoot.chat({ messages: [] });
  assert.equal(calls[2].init.headers.authorization, 'Bearer boot-tok');
});

// F-002: сохранённый URL читается живьём на каждый chat(), а не фиксируется при создании клиента.
test('F-002: смена сохранённого URL после создания клиента отключает env-токен на том же клиенте', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const env = { MM_LLM_API_KEY: 'env-tok' };
  const deps = { db: ctx.db, dataDir: ctx.dir, now: () => T0, env, ...linuxDeps };
  await updateLlmConfig(deps, { base_url: LOOPBACK, model: 'm' });
  const calls = [];
  const client = createLlmClient({
    db: ctx.db, dataDir: ctx.dir, model: 'm', env, lookupImpl, tokenDeps: linuxDeps,
    fetchImpl: chatResponses([okMsg({ content: 'a' }), okMsg({ content: 'b' })], calls),
  });
  await client.chat({ messages: [] });
  assert.equal(calls[0].init.headers.authorization, 'Bearer env-tok');

  await updateLlmConfig(deps, { base_url: OTHER });
  await client.chat({ messages: [] });
  assert.equal(calls[1].init.headers.authorization, undefined);
});

// F-008: токен, сохранённый под URL A, не уходит на URL B после смены base_url без нового токена.
test('F-008: клиент после смены base_url без токена не отправляет Authorization на новый URL', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  const deps = { db: ctx.db, dataDir: ctx.dir, now: () => T0, env: {}, ...linuxDeps };
  const calls = [];
  const make = () => createLlmClient({
    db: ctx.db, dataDir: ctx.dir, model: 'm', env: {}, lookupImpl, tokenDeps: linuxDeps,
    fetchImpl: chatResponses([okMsg({ content: 'ok' })], calls),
  });
  await updateLlmConfig(deps, { base_url: LOOPBACK, token: 'tokA' });
  await make().chat({ messages: [] });
  assert.equal(calls[0].init.headers.authorization, 'Bearer tokA');

  await updateLlmConfig(deps, { base_url: OTHER });
  const clientB = make();
  assert.equal(clientB.baseUrl, OTHER);
  await clientB.chat({ messages: [] });
  assert.equal(calls[1].url, `${OTHER}/chat/completions`);
  assert.equal(calls[1].init.headers.authorization, undefined);
});
