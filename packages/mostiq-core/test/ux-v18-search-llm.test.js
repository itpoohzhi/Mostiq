// UX-v18 REQ-03: поиск и LLM-ассистент end-to-end (ключ keychain = base_url, llm_error, plain-text, ORDER BY, AND-fallback, гидратация).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHandlers } from '../src/api.js';
import { search } from '../src/search.js';
import { parseAssist, classifyLlmError, redactMessage } from '../src/search-assist.js';
import { ingestBundle } from '../src/ingest.js';
import { setAppSetting } from '../src/notification-settings.js';
import { normalizeKeychainUrlKey } from '../src/keychain-darwin.js';
import { writeSecretFile } from '../src/secret-store.js';
import { toWireReasoningEffort, isEffortHttp400Error } from '../src/llm-reasoning.js';
import { testDb, T0 } from './helpers.js';

const BASE = 'https://gigagateway.eye.salute.ru/litellm/v1';
const TOKEN = 'sk-live-secret-token-123';
const here = path.dirname(fileURLToPath(import.meta.url));

function bundle(posts) {
  return {
    meId: 'u_me',
    users: [{ id: 'u_me', username: 'me', first_name: 'Я', last_name: 'Сам' }, { id: 'u_anna', username: 'anna', first_name: 'Анна', last_name: 'Иванова' }],
    channels: [{ id: 'c_dev', type: 'O', name: 'dev', display_name: 'Разработка' }],
    posts,
  };
}
const post = (id, message, at, user = 'u_anna') => ({ id, channel_id: 'c_dev', user_id: user, create_at: at, message });

function chatFetch(content, seen = [], status = 200) {
  return async (url, init) => {
    seen.push({ url: String(url), headers: init?.headers || {} });
    if (status !== 200) return { ok: false, status, text: async () => `denied Bearer ${TOKEN}` };
    return { ok: true, status: 200, json: async () => ({ model: 'deepseek-test', choices: [{ message: { content } }] }) };
  };
}

// Токен лежит в Keychain под КЛЮЧОМ base_url; host-файл ключа отключён заглушкой secretStore.
function makeDeps(ctx, extra = {}) {
  const key = normalizeKeychainUrlKey(BASE);
  return {
    db: ctx.db, dataDir: ctx.dir, now: () => T0, emit: () => {}, env: {},
    platform: 'darwin', secretStore: { getSecret: async () => '' },
    readGenericPassword: async ({ service }) => (service === key ? TOKEN : ''),
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    ...extra,
  };
}
const call = (deps, qs) => createHandlers(deps).search({ query: new URLSearchParams(qs), req: {} });

function seed(ctx, llm = {}) {
  ingestBundle(ctx.db, bundle([post('p1', 'Когда будет деплой на прод?', T0 + 10), post('p2', 'Деплой завтра утром', T0 + 20)]), { now: T0 + 1000 });
  setAppSetting(ctx.db, 'llm_settings', { base_url: BASE, model: 'web-access/deepseek/deepseek-v4.1-flash-1017', ...llm }, T0);
}

test('reasoning off: GigaGateway/LiteLLM получает none, Cloud.ru и пустой URL — off', () => {
  assert.equal(toWireReasoningEffort('off', BASE), 'none');
  assert.equal(toWireReasoningEffort('off', 'https://proxy.example/litellm/v1'), 'none');
  assert.equal(toWireReasoningEffort('off', 'https://foundation-models.api.cloud.ru/v1'), 'off');
  assert.equal(toWireReasoningEffort('off', ''), 'off');
  assert.equal(toWireReasoningEffort('auto', BASE), undefined);
});

test('HTTP 422: Pydantic/LiteLLM validation требует упоминания reasoning effort', () => {
  const body = '{"detail":[{"type":"literal_error","loc":["body","reasoning_effort"],"msg":"Input should be ..."}]}';
  assert.equal(isEffortHttp400Error(422, body), true);
  for (const message of ['literal_error', 'Input should be none', 'not allowed']) {
    assert.equal(isEffortHttp400Error(422, `reasoning_effort: ${message}`), true);
    assert.equal(isEffortHttp400Error(422, `model: ${message}`), false);
  }
});

test('llm=1: поиск через GigaGateway отправляет reasoning_effort none и получает ok', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx, { reasoning_effort: 'off' });
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url: String(url), body: JSON.parse(init.body) });
    return chatFetch('{"answer":"Деплой завтра [2]","expanded_query":null}')(url, init);
  };
  const res = await call(makeDeps(ctx, { fetchImpl }), 'q=деплой&llm=1');
  assert.equal(res.body.llm_status, 'ok');
  assert.ok(requests.length > 0);
  for (const request of requests) {
    assert.equal(request.url, `${BASE}/chat/completions`);
    assert.equal(request.body.reasoning_effort, 'none');
  }
});

test('llm=1: токен читается по ключу base_url, enabled не задан → ассистент отвечает', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx);
  const seen = [];
  const res = await call(makeDeps(ctx, { fetchImpl: chatFetch('{"answer":"Деплой завтра [2]","expanded_query":null}', seen) }), 'q=деплой&llm=1');
  assert.equal(res.status, 200);
  assert.equal(res.body.llm_status, 'ok');
  assert.match(res.body.llm_answer, /Деплой завтра/);
  assert.equal(res.body.llm_error, null);
  assert.equal(seen.length >= 1, true);
  assert.equal(seen.at(-1).headers.authorization, `Bearer ${TOKEN}`);
  assert.ok(res.body.hits.length >= 2);
  assert.ok(['ok', 'unresolved', 'bot'].includes(res.body.hits[0].hydrate_state));
  assert.equal(typeof res.body.hits[0].author.initial, 'string');
  assert.ok(res.body.hydration && 'requested' in res.body.hydration);
  assert.doesNotMatch(JSON.stringify(res.body), /sk-live/);
});

test('llm=0 не обращается к LLM: llm_status off', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx);
  let calls = 0;
  const res = await call(makeDeps(ctx, { fetchImpl: async () => { calls += 1; throw new Error('no'); } }), 'q=деплой&llm=0');
  assert.equal(res.body.llm_status, 'off');
  assert.equal(res.body.llm_answer, null);
  assert.equal(calls, 0);
  assert.ok(res.body.hits.length >= 2);
});

test('enabled:false → disabled/LLM_DISABLED, хиты возвращаются; нет токена → LLM_NO_TOKEN', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx, { enabled: false });
  const off = await call(makeDeps(ctx, { fetchImpl: chatFetch('{}') }), 'q=деплой&llm=1');
  assert.equal(off.body.llm_status, 'disabled');
  assert.equal(off.body.llm_error.code, 'LLM_DISABLED');
  assert.ok(off.body.groups.length >= 1);
  setAppSetting(ctx.db, 'llm_settings', { base_url: BASE, model: 'm', enabled: true }, T0);
  const noToken = await call(makeDeps(ctx, { readGenericPassword: async () => '', fetchImpl: chatFetch('{}') }), 'q=деплой&llm=1');
  assert.equal(noToken.body.llm_status, 'disabled');
  assert.equal(noToken.body.llm_error.code, 'LLM_NO_TOKEN');
});

test('ошибка сервиса попадает в llm_error без токена; ответ 200', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx);
  const res = await call(makeDeps(ctx, { fetchImpl: chatFetch('', [], 401) }), 'q=деплой&llm=1');
  assert.equal(res.status, 200);
  assert.equal(res.body.llm_status, 'fallback');
  assert.equal(res.body.llm_error.code, 'LLM_AUTH');
  assert.ok(res.body.llm_error.message.length <= 200);
  assert.doesNotMatch(JSON.stringify(res.body), /sk-live/);
  assert.ok(res.body.hits.length >= 2);
});

test('plain-text ответ LLM принимается как answer (llm_note=plain)', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx);
  const text = 'Деплой на прод запланирован на завтра утром, см. [2].';
  const res = await call(makeDeps(ctx, { fetchImpl: chatFetch(text) }), 'q=деплой&llm=1');
  assert.equal(res.body.llm_status, 'ok');
  assert.equal(res.body.llm_answer, text);
  assert.equal(res.body.llm_note, 'plain');
});

test('parseAssist / classifyLlmError / redactMessage', () => {
  assert.equal(parseAssist('```json\n{"answer":"A","expanded_query":"x"}\n```').answer, 'A');
  assert.equal(parseAssist('Вот ответ: {"answer":"B"} спасибо').answer, 'B');
  assert.equal(parseAssist('Просто длинный текстовый ответ без json').note, 'plain');
  assert.equal(parseAssist('ок').error.code, 'LLM_PARSE');
  assert.equal(classifyLlmError(Object.assign(new Error('[LLM_HTTP_ERROR] LLM HTTP 403'), { code: 'LLM_HTTP_ERROR' })).code, 'LLM_AUTH');
  assert.equal(classifyLlmError(new Error('[LLM_HTTP_ERROR] LLM HTTP 502: bad')).code, 'LLM_HTTP_502');
  assert.equal(classifyLlmError(Object.assign(new Error('x'), { code: 'LLM_TIMEOUT' })).code, 'LLM_TIMEOUT');
  assert.equal(classifyLlmError(Object.assign(new Error('x'), { code: 'LLM_EMPTY_RESPONSE' })).code, 'LLM_EMPTY');
  assert.equal(classifyLlmError(new Error('fetch failed')).code, 'LLM_NETWORK');
  assert.doesNotMatch(redactMessage('Bearer abc.def sk-abcdefghijk'), /abc\.def|abcdefghijk/);
  assert.ok(redactMessage('я'.repeat(500)).length <= 200);
});

test('FTS: свежие посты по частому слову не теряются (ORDER BY create_at DESC)', (t) => {
  const ctx = testDb(); t.after(ctx.close);
  const posts = Array.from({ length: 12 }, (_, i) => post(`q${i + 1}`, `деплой номер ${i + 1}`, T0 + i * 1000));
  ingestBundle(ctx.db, bundle(posts), { now: T0 + 100_000 });
  const res = search(ctx.db, 'деплой', { limit: 1 });
  assert.equal(res.groups[0].matches[0].post_id, 'q12');
  assert.match(fs.readFileSync(path.join(here, '../src/search.js'), 'utf8'), /ORDER BY p\.create_at DESC/);
});

test('многословный запрос: фраза, затем AND по токенам (короткие — LIKE)', (t) => {
  const ctx = testDb(); t.after(ctx.close);
  ingestBundle(ctx.db, bundle([
    post('m1', 'деплой на прод прошёл', T0 + 1), post('m2', 'деплой прод отложили', T0 + 2), post('m3', 'прод упал', T0 + 3),
  ]), { now: T0 + 1000 });
  const and = search(ctx.db, 'прод деплой', { limit: 10 });
  const kinds = and.groups.flatMap((g) => g.matches.map((m) => [m.post_id, m.match_kind]));
  assert.deepEqual(kinds.map(([id]) => id).sort(), ['m1', 'm2']);
  assert.ok(kinds.every(([, kind]) => kind === 'all_terms'));
  const short = search(ctx.db, 'прод на деплой', { limit: 10 });
  assert.deepEqual(short.groups.flatMap((g) => g.matches.map((m) => m.post_id)), ['m1']);
  const phrase = search(ctx.db, 'деплой на прод', { limit: 10 });
  assert.equal(phrase.groups[0].matches[0].match_kind, 'phrase');
});

test('/search гидратирует недостающих авторов (ensureMissingUsersInDb) и сообщает hydration', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  ingestBundle(ctx.db, bundle([post('g1', 'Привет из прошлого деплоя', T0 + 5, 'u_ghost')]), { now: T0 + 1000 });
  writeSecretFile(ctx.dir, 'mm-session-token', 'mm-token');
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({ url: String(url), body: init?.body });
    return { ok: true, status: 200, json: async () => [{ id: 'u_ghost', username: 'ghost', first_name: 'Гость', last_name: 'Тестов' }] };
  };
  const res = await call(makeDeps(ctx, { fetchImpl }), 'q=деплоя&llm=0');
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /\/api\/v4\/users\/ids$/);
  assert.equal(res.body.hydration.resolved, 1);
  assert.equal(res.body.hits[0].author.username, 'ghost');
  assert.equal(res.body.hits[0].hydrate_state, 'ok');
  assert.equal(res.body.hits[0].author.initial, 'Г');
});

test('гидратация fail-open: сеть недоступна → поиск отвечает, author unresolved', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  ingestBundle(ctx.db, bundle([post('g2', 'Сообщение призрака про деплой', T0 + 5, 'u_offline')]), { now: T0 + 1000 });
  writeSecretFile(ctx.dir, 'mm-session-token', 'mm-token');
  const res = await call(makeDeps(ctx, { fetchImpl: async () => { throw new Error('offline'); } }), 'q=деплой&llm=0');
  assert.equal(res.status, 200);
  assert.equal(res.body.hits.length, 1);
  assert.equal(res.body.hits[0].hydrate_state, 'unresolved');
  assert.equal(res.body.hits[0].author.initial, '?');
});
