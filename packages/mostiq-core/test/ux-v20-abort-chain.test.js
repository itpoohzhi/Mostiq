// UX-v20 REQ-02: сквозная цепочка AbortController — обрыв HTTP-соединения → req.signal → api-search → LLM fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHandlers } from '../src/api.js';
import { startServer } from '../src/server.js';
import { createLlmClient } from '../src/llm.js';
import { ingestBundle } from '../src/ingest.js';
import { setAppSetting } from '../src/notification-settings.js';
import { testDb, T0 } from './helpers.js';

const BASE = 'https://gigagateway.eye.salute.ru/litellm/v1';
const PUBLIC_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }];

const abortError = () => Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('until: условие не наступило вовремя');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function seed(ctx) {
  ingestBundle(ctx.db, {
    meId: 'u_me',
    users: [{ id: 'u_me', username: 'me' }, { id: 'u_anna', username: 'anna', first_name: 'Анна' }],
    channels: [{ id: 'c_dev', type: 'O', name: 'dev', display_name: 'Разработка' }],
    posts: [{ id: 'p1', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 10, message: 'Когда будет деплой на прод?' }],
  }, { now: T0 + 1000 });
}

// Клиент, который «висит» до abort своего signal и фиксирует его.
function hangingClient() {
  const probe = { signal: null, calls: 0 };
  let markStarted;
  probe.started = new Promise((resolve) => { markStarted = resolve; });
  probe.client = {
    baseUrl: BASE,
    model: 'hang-model',
    chat({ signal }) {
      probe.signal = signal;
      probe.calls += 1;
      markStarted();
      return new Promise((_, reject) => {
        if (signal?.aborted) return reject(abortError());
        signal?.addEventListener('abort', () => reject(abortError()), { once: true });
        return undefined;
      });
    },
  };
  return probe;
}

test('обрыв соединения клиентом абортит signal, дошедший до llm.chat (server.js → api-search → LLM)', async (t) => {
  const ctx = testDb();
  seed(ctx);
  const probe = hangingClient();
  const srv = await startServer({
    db: ctx.db, dataDir: ctx.dir, port: 0, token: 't-abort', env: { MM_DISABLE_STARTUP_LLM_PROBE: '1' }, llmClient: probe.client,
  });
  t.after(async () => { await srv.close(); ctx.close(); });
  const req = http.request(`${srv.url}/api/v1/search?q=${encodeURIComponent('деплой')}&llm=1`, { headers: { authorization: 'Bearer t-abort' } });
  req.on('error', () => {});
  req.end();
  await probe.started;
  assert.equal(probe.signal.aborted, false, 'пока клиент ждёт — сигнал не отменён');
  req.destroy();
  await until(() => probe.signal.aborted);
  assert.equal(probe.signal.aborted, true);
});

test('штатное завершение ответа не абортит signal: llm=1 успешно возвращается клиенту', async (t) => {
  const ctx = testDb();
  seed(ctx);
  let seen = null;
  const client = {
    baseUrl: BASE,
    model: 'ok-model',
    async chat({ signal }) { seen = signal; return { content: '{"queries":["деплой"]}', model: 'ok-model' }; },
  };
  const srv = await startServer({
    db: ctx.db, dataDir: ctx.dir, port: 0, token: 't-ok', env: { MM_DISABLE_STARTUP_LLM_PROBE: '1' }, llmClient: client,
  });
  t.after(async () => { await srv.close(); ctx.close(); });
  const res = await fetch(`${srv.url}/api/v1/search?q=${encodeURIComponent('деплой')}&llm=1`, { headers: { authorization: 'Bearer t-ok' } });
  assert.equal(res.status, 200);
  await res.json();
  assert.ok(seen, 'LLM был вызван');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(seen.aborted, false, 'после нормального ответа сигнал НЕ абортится (writableFinished)');
});

test('запрос, уже оборванный до LLM-стадии, не стартует исходящий вызов LLM', async (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  seed(ctx);
  const probe = hangingClient();
  const deps = { db: ctx.db, dataDir: ctx.dir, now: () => T0, emit: () => {}, env: {}, llmClient: probe.client, hasCustomLlmClient: true };
  const res = await createHandlers(deps).search({
    query: new URLSearchParams({ q: 'деплой', llm: '1' }),
    req: { signal: AbortSignal.abort() },
  });
  assert.equal(res.status, 200);
  assert.equal(probe.calls, 0);
  assert.equal(res.body.llm_status, 'off');
});

test('llm.js chat: внешний abort прерывает fetch и не превращается в LLM_TIMEOUT', async () => {
  let fetchSignal = null;
  let markStarted;
  const fetchStarted = new Promise((resolve) => { markStarted = resolve; });
  const fetchImpl = (_url, init) => new Promise((_, reject) => {
    fetchSignal = init.signal;
    markStarted();
    init.signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
  const client = createLlmClient({
    baseUrl: BASE, model: 'm', apiKey: 'sk-test', fetchImpl, lookupImpl: PUBLIC_LOOKUP, timeoutMs: 20_000, env: {},
  });
  const ac = new AbortController();
  const pending = client.chat({ messages: [{ role: 'user', content: 'hi' }], signal: ac.signal });
  await fetchStarted;
  assert.equal(fetchSignal.aborted, false);
  ac.abort();
  await assert.rejects(pending, (err) => err.name === 'AbortError' && err.code !== 'LLM_TIMEOUT');
  assert.equal(fetchSignal.aborted, true);
});

test('api-search + реальный createLlmClient: abort req.signal доходит до fetch LLM, ответ — fallback без 500', async (t) => {
  const ctx = testDb();
  t.after(() => ctx.close());
  seed(ctx);
  setAppSetting(ctx.db, 'llm_settings', { base_url: BASE, model: 'm' }, T0);
  let fetchSignal = null;
  let markStarted;
  const fetchStarted = new Promise((resolve) => { markStarted = resolve; });
  const fetchImpl = (_url, init) => new Promise((_, reject) => {
    fetchSignal = init.signal;
    markStarted();
    init.signal.addEventListener('abort', () => reject(abortError()), { once: true });
  });
  const deps = {
    db: ctx.db, dataDir: ctx.dir, now: () => T0, emit: () => {}, env: { MM_LLM_API_KEY: 'sk-test' }, fetchImpl, lookupImpl: PUBLIC_LOOKUP,
    // Без обращения к реальной связке ключей macOS (как в ux-v19-llm-search).
    platform: 'darwin', secretStore: { getSecret: async () => '' }, readGenericPassword: async () => '',
  };
  const ac = new AbortController();
  const pending = createHandlers(deps).search({ query: new URLSearchParams({ q: 'деплой', llm: '1' }), req: { signal: ac.signal } });
  await fetchStarted;
  ac.abort();
  const res = await pending;
  assert.equal(fetchSignal.aborted, true);
  assert.equal(res.status, 200);
  assert.equal(res.body.llm_status, 'fallback');
});
