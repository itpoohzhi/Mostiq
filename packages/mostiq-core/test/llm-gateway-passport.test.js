// Контрактные red-repro тесты: LlmHealthMonitor SSOT, /settings/llm/models, GigaGateway дефолты и Паспорт (overview + 20..50).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, ensurePassport, updatePassport, applyLlmSuggestion, enrichThread } from '../src/index.js';
import { GIGAGATEWAY_BASE_URL, readLlmConfig, updateLlmConfig } from '../src/llm-settings.js';
import { seededDb, api, T0 } from './helpers.js';

test('GigaGateway: primary дефолты без 404 модели и сохранение токена при обновлении пресета', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const cfg = readLlmConfig(ctx.db, {});
  assert.equal(cfg.base_url, 'https://gigagateway.eye.salute.ru/litellm/v1');
  assert.equal(GIGAGATEWAY_BASE_URL, 'https://gigagateway.eye.salute.ru/litellm/v1');
  assert.notEqual(cfg.model, 'web-access/deepseek/deepseek-v4.1-flash');
  const saved = await updateLlmConfig({ db: ctx.db, dataDir: ctx.dir, env: {} }, {
    base_url: GIGAGATEWAY_BASE_URL, model: 'web-access/moonshotai/Kimi-K2.6', token: 'secret-gg-tok',
  });
  assert.equal(saved.has_token, true);
  assert.equal(saved.settings.has_token, true);
  const updated = await updateLlmConfig({ db: ctx.db, dataDir: ctx.dir, env: {} }, {
    provider: 'gigagateway', base_url: GIGAGATEWAY_BASE_URL, model: 'other-model',
  });
  assert.equal(updated.has_token, true);
});

test('LlmHealthMonitor SSOT: проверка /models, SSE llm.status и /api/v1/llm/status', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const { LlmHealthMonitor } = await import('../src/llm-status.js');
  const events = [];
  const mon = new LlmHealthMonitor({
    db: ctx.db, dataDir: ctx.dir, env: {},
    emit: (type, payload) => events.push({ type, payload }),
    fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: 'web-access/moonshotai/Kimi-K2.6' }] }), { status: 200 }),
  });
  const okSnap = await mon.check();
  assert.equal(okSnap.llm_available, true);
  assert.ok(events.some((e) => e.type === 'llm.status'));
  const failMon = new LlmHealthMonitor({
    db: ctx.db, dataDir: ctx.dir, env: {},
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
  });
  const badSnap = await failMon.check();
  assert.equal(badSnap.llm_available, false);
  assert.ok(badSnap.reason);
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, env: {} });
  t.after(() => srv.close());
  const statusRes = await api(srv.url, srv.token, '/api/v1/llm/status');
  assert.equal(statusRes.status, 200);
  assert.equal(typeof statusRes.body.llm_available, 'boolean');
});

test('GET /api/v1/settings/llm/models и pickDefaultModel fallback (saved -> Kimi-K2.6 -> first)', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const { pickDefaultModel } = await import('../src/llm-status.js');
  assert.equal(pickDefaultModel(['m1', 'web-access/moonshotai/Kimi-K2.6'], 'm1'), 'm1');
  assert.equal(pickDefaultModel(['m1', 'web-access/moonshotai/Kimi-K2.6'], 'missing'), 'web-access/moonshotai/Kimi-K2.6');
  assert.equal(pickDefaultModel(['m1', 'm2'], 'missing'), 'm1');
  const srv = await startServer({
    db: ctx.db, dataDir: ctx.dir, env: {},
    llmModelsFetch: async () => new Response(JSON.stringify({ data: [{ id: 'web-access/moonshotai/Kimi-K2.6' }, { id: 'm2' }] }), { status: 200 }),
  });
  t.after(() => srv.close());
  const res = await api(srv.url, srv.token, '/api/v1/settings/llm/models');
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.body.models));
  assert.equal(res.body.default_model, 'web-access/moonshotai/Kimi-K2.6');
});

test('Паспорт: overview, защита manual_fields и summary_posts_limit 20..50 (default 20)', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const cfgDefault = readLlmConfig(ctx.db, {});
  assert.equal(cfgDefault.passport_summary_posts, 20);
  const clampedLow = await updateLlmConfig({ db: ctx.db, dataDir: ctx.dir, env: {} }, { passport_summary_posts: 5 });
  assert.equal(clampedLow.settings.passport_summary_posts, 20);
  const clampedHigh = await updateLlmConfig({ db: ctx.db, dataDir: ctx.dir, env: {} }, { passport_summary_posts: 99 });
  assert.equal(clampedHigh.settings.passport_summary_posts, 50);
  const p0 = ensurePassport(ctx.db, 'p1', { now: T0 });
  assert.equal(p0.overview, '');
  assert.equal(p0.summary_posts_limit, 20);
  updatePassport(ctx.db, 'p1', { overview: 'Ручное общее описание' }, { source: 'manual', now: T0 + 10 });
  applyLlmSuggestion(ctx.db, 'p1', { overview: 'LLM overview', gist: 'LLM gist' }, { now: T0 + 20 });
  const after = ensurePassport(ctx.db, 'p1');
  assert.equal(after.overview, 'Ручное общее описание');
  assert.equal(after.gist, 'LLM gist');
});

test('enrichThread передаёт в промпт начало треда и последние N (20..50) сообщений и сохраняет overview', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const prompts = [];
  const client = {
    async chat({ messages }) {
      prompts.push(messages[1].content);
      return { content: JSON.stringify({ overview: 'Обзор треда', gist: 'Суть треда', status: 'triaged' }), model: 'm1' };
    },
  };
  await updateLlmConfig({ db: ctx.db, dataDir: ctx.dir, env: {} }, { passport_summary_posts: 25 });
  await enrichThread(ctx.db, 'p1', { client });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /Падает сборка/);
  const p = ensurePassport(ctx.db, 'p1');
  assert.equal(p.overview, 'Обзор треда');
  assert.equal(p.summary_posts_limit, 25);
});
