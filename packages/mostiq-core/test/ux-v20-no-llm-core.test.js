// UX-v20 REQ-05: приложение полностью работает без LLM — чистый 409 llm_unavailable, никаких исходящих вызовов при выключенном LLM.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandlers } from '../src/api.js';
import { startServer } from '../src/server.js';
import { assertLlmReady, isLlmDisabled, LLM_SNAPSHOT_STALE_MS } from '../src/llm-guard.js';
import { LlmHealthMonitor, probeFailureReason } from '../src/llm-status.js';
import { setAppSetting } from '../src/notification-settings.js';
import { ingestBundle } from '../src/ingest.js';
import { testDb, T0 } from './helpers.js';

const BASE = 'https://gigagateway.eye.salute.ru/litellm/v1';
// Без обращения к реальной связке ключей macOS и ~/.config/agy-isolated/gigagateway.key (как в ux-v19-llm-search).
const ISOLATED = { platform: 'darwin', secretStore: { getSecret: async () => '' }, readGenericPassword: async () => '' };
const snapshot = (extra = {}) => ({ llm_available: true, llm_status_reason: null, checked_at: T0, ...extra });
const monitorOf = (snap, probe) => ({ getSnapshot: () => snap, ...(probe ? { probe } : {}) });
const deps = (ctx, extra = {}) => ({ db: ctx.db, dataDir: ctx.dir, env: {}, now: () => T0, ...ISOLATED, ...extra });

function setLlm(ctx, patch = {}) {
  setAppSetting(ctx.db, 'llm_settings', { base_url: BASE, model: 'm', ...patch }, T0);
}
const isUnavailable = (reason) => (err) => err.status === 409 && err.code === 'llm_unavailable' && err.reason === reason;

function seedThread(ctx) {
  ingestBundle(ctx.db, {
    meId: 'u_me',
    users: [{ id: 'u_me', username: 'me' }, { id: 'u_anna', username: 'anna' }],
    channels: [{ id: 'c_dev', type: 'O', name: 'dev', display_name: 'Разработка' }],
    posts: [{ id: 'p1', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 10, message: 'Падает сборка' }],
  }, { now: T0 + 1000 });
}

test('assertLlmReady: enabled=false → 409 llm_unavailable / LLM_DISABLED; отсутствие настройки = включён', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  assert.equal(isLlmDisabled(ctx.db), false);
  setLlm(ctx, { enabled: false });
  assert.equal(isLlmDisabled(ctx.db), true);
  await assert.rejects(assertLlmReady(ctx.db, monitorOf(snapshot()), deps(ctx, { env: { MM_LLM_API_KEY: 'sk-x' } })), isUnavailable('LLM_DISABLED'));
});

test('assertLlmReady: нет токена у нелокального URL → LLM_TOKEN_MISSING; loopback без токена допустим', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  setLlm(ctx, { enabled: true });
  await assert.rejects(assertLlmReady(ctx.db, monitorOf(snapshot()), deps(ctx)), isUnavailable('LLM_TOKEN_MISSING'));
  setLlm(ctx, { enabled: true, base_url: 'http://127.0.0.1:1234/v1' });
  await assert.doesNotReject(assertLlmReady(ctx.db, monitorOf(snapshot()), deps(ctx)));
});

test('assertLlmReady: монитор «недоступен» → 409 с его причиной; «не проверялся» и «доступен» — пропуск', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  setLlm(ctx, { enabled: true });
  const d = deps(ctx, { env: { MM_LLM_API_KEY: 'sk-x' } });
  await assert.rejects(assertLlmReady(ctx.db, monitorOf(snapshot({ llm_available: false, llm_status_reason: 'LLM_UNREACHABLE' })), d), isUnavailable('LLM_UNREACHABLE'));
  await assert.rejects(assertLlmReady(ctx.db, monitorOf({ llm_available: false, llm_status_reason: 'LLM_AUTH_ERROR' }), d), isUnavailable('LLM_AUTH_ERROR'));
  await assert.doesNotReject(assertLlmReady(ctx.db, monitorOf({ llm_available: false, llm_status_reason: 'LLM_NOT_CHECKED', checked_at: 0 }), d));
  await assert.doesNotReject(assertLlmReady(ctx.db, monitorOf(snapshot()), d));
});

test('assertLlmReady: устаревший «недоступен» перепроверяется один раз (VPN мог подняться)', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  setLlm(ctx, { enabled: true });
  let probes = 0;
  const stale = snapshot({ llm_available: false, llm_status_reason: 'LLM_UNREACHABLE', checked_at: T0 - LLM_SNAPSHOT_STALE_MS - 1 });
  const d = deps(ctx, { env: { MM_LLM_API_KEY: 'sk-x' } });
  await assert.doesNotReject(assertLlmReady(ctx.db, monitorOf(stale, async () => { probes += 1; return snapshot(); }), d));
  assert.equal(probes, 1);
  await assert.rejects(assertLlmReady(ctx.db, monitorOf(stale, async () => stale), d), isUnavailable('LLM_UNREACHABLE'));
});

test('assertLlmReady: кастомный LLM-клиент (встраивание/тесты) проходит без проверок', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  setLlm(ctx, { enabled: false });
  const d = deps(ctx, { hasCustomLlmClient: true, llmClient: { chat: async () => ({ content: '{}' }) } });
  await assert.doesNotReject(assertLlmReady(ctx.db, monitorOf(snapshot({ llm_available: false })), d));
});

test('POST passport/enrich при выключенном LLM: 409 без единого исходящего вызова (handler)', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  seedThread(ctx);
  setLlm(ctx, { enabled: false });
  const outbound = [];
  const d = { ...deps(ctx, { env: { MM_LLM_API_KEY: 'sk-x' } }), emit: () => {}, fetchImpl: async (url) => { outbound.push(String(url)); throw new Error('не должно вызываться'); } };
  await assert.rejects(createHandlers(d).enrich({ params: ['p1'], body: {}, req: {} }), isUnavailable('LLM_DISABLED'));
  assert.deepEqual(outbound, []);
});

test('HTTP: enrich при выключенном LLM отвечает 409 { error: llm_unavailable, reason }, не 500/502', async (t) => {
  const ctx = testDb();
  seedThread(ctx);
  setLlm(ctx, { enabled: false });
  const outbound = [];
  const srv = await startServer({
    db: ctx.db, dataDir: ctx.dir, port: 0, token: 't-off', env: { MM_DISABLE_STARTUP_LLM_PROBE: '1' },
    fetchImpl: async (url) => { outbound.push(String(url)); return new Response('{}', { status: 200 }); },
    llmModelsFetch: async (url) => { outbound.push(String(url)); return new Response('{}', { status: 200 }); },
  });
  t.after(async () => { await srv.close(); ctx.close(); });
  const res = await fetch(`${srv.url}/api/v1/threads/p1/passport/enrich`, {
    method: 'POST', headers: { authorization: 'Bearer t-off', 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.error, 'llm_unavailable');
  assert.equal(body.reason, 'LLM_DISABLED');
  assert.deepEqual(outbound.filter((u) => u.includes('gigagateway')), []);
});

test('llm-status: выключенный LLM — listModels без вызова /models, models=[] и LLM_DISABLED', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  setLlm(ctx, { enabled: false });
  let calls = 0;
  const monitor = new LlmHealthMonitor(deps(ctx, { llmModelsFetch: async () => { calls += 1; return new Response('{}'); } }));
  const res = await monitor.listModels();
  assert.equal(res.llm_available, false);
  assert.equal(res.llm_status_reason, 'LLM_DISABLED');
  assert.deepEqual(res.models, []);
  const snap = await monitor.probe();
  assert.equal(snap.llm_status_reason, 'LLM_DISABLED');
  assert.equal(calls, 0);
});

test('llm-status: сетевые сбои (fetch failed / ECONNREFUSED / ENOTFOUND) нормализуются в LLM_UNREACHABLE', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  setLlm(ctx, { enabled: true });
  const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' }) });
  const monitor = new LlmHealthMonitor(deps(ctx, { env: { MM_LLM_API_KEY: 'sk-x' }, llmModelsFetch: async () => { throw refused; } }));
  const snap = await monitor.probe();
  assert.equal(snap.llm_available, false);
  assert.equal(snap.llm_status_reason, 'LLM_UNREACHABLE');
  assert.equal(probeFailureReason(new Error('getaddrinfo ENOTFOUND gigagateway.example')), 'LLM_UNREACHABLE');
  assert.equal(probeFailureReason(Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } })), 'LLM_UNREACHABLE');
  assert.equal(probeFailureReason(new Error('LLM /models: HTTP 500')), 'LLM /models: HTTP 500');
});
