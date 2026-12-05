import test from 'node:test';
import assert from 'node:assert/strict';
import { assertLoopback, createLlmClient, enrichThread, parseSuggestion, DEFAULT_LLM_BASE_URL } from '../src/llm.js';
import { setManualTitle, getPassport } from '../src/passport.js';
import { seededDb, llmReply, T0 } from './helpers.js';

const NOW = T0 + 1_000_000;
// Герметичность: без реального DNS (дефолт — Cloud.ru) и без обращения к macOS Keychain (platform: linux).
const HERMETIC = { lookupImpl: async () => [{ address: '1.1.1.1', family: 4 }], tokenDeps: { platform: 'linux' } };

test('egress policy: loopback и https разрешены, небезопасные схемы и приватный http запрещены', () => {
  assert.equal(assertLoopback('http://127.0.0.1:1234/v1').hostname, '127.0.0.1');
  assert.equal(assertLoopback('http://localhost:1234/v1').hostname, 'localhost');
  assert.equal(assertLoopback('https://litellm.eye.salute.ru/v1').hostname, 'litellm.eye.salute.ru');
  assert.throws(() => assertLoopback('http://10.1.2.3:1234/v1'));
  assert.throws(() => assertLoopback('ftp://127.0.0.1/v1'));
  assert.throws(() => createLlmClient({ env: { MM_LLM_BASE_URL: 'http://192.168.0.5:1234/v1' } }));
  assert.equal(createLlmClient({ env: {} }).baseUrl, DEFAULT_LLM_BASE_URL);
});

test('клиент бьёт только в /v1/chat/completions на loopback', async () => {
  const calls = [];
  const client = createLlmClient({
    baseUrl: 'http://127.0.0.1:1234/v1', apiKey: 'k', model: 'm',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200, async json() { return { model: 'm', choices: [{ message: { content: '{"title":"T"}' } }] }; } };
    },
  });
  const reply = await client.chat({ messages: [{ role: 'user', content: 'привет' }] });
  assert.equal(reply.content, '{"title":"T"}');
  assert.equal(calls[0].url, 'http://127.0.0.1:1234/v1/chat/completions');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.authorization, 'Bearer k');
  assert.equal(JSON.parse(calls[0].init.body).model, 'm');
});

test('enrich применяет заголовок, если он не заблокирован', async (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const client = createLlmClient({ ...HERMETIC, fetchImpl: llmReply({ title: 'Сборка падает на линковке', gist: 'CI не собирается', pain_points: ['нет логов'], status: 'triaged', next_steps: ['почистить кэш'] }) });
  const result = await enrichThread(ctx.db, 'p1', { client, now: NOW });
  assert.equal(result.title_applied, true);
  assert.equal(result.title_protected, false);
  assert.equal(result.suggested_title, null);
  assert.equal(result.passport.title, 'Сборка падает на линковке');
  assert.equal(result.passport.title_source, 'llm');
  assert.deepEqual(result.passport.pain_points, ['нет логов']);
  assert.equal(result.passport.status, 'triaged');
  assert.equal(result.passport.enriched_at, NOW);
});

test('ручной заголовок защищён: возвращается suggested_title', async (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  setManualTitle(ctx.db, 'p1', 'Мой ручной заголовок', { now: NOW });
  const client = createLlmClient({ ...HERMETIC, fetchImpl: llmReply({ title: 'LLM заголовок', gist: 'суть', pain_points: ['боль'] }) });
  const result = await enrichThread(ctx.db, 'p1', { client, now: NOW + 1 });
  assert.equal(result.title_applied, false);
  assert.equal(result.title_protected, true);
  assert.equal(result.suggested_title, 'LLM заголовок');
  const stored = getPassport(ctx.db, 'p1');
  assert.equal(stored.title, 'Мой ручной заголовок');
  assert.equal(stored.title_locked, 1);
  assert.equal(stored.title_source, 'manual');
  assert.equal(stored.gist, 'суть');
  const again = await enrichThread(ctx.db, 'p1', { client, now: NOW + 2 });
  assert.equal(again.passport.title, 'Мой ручной заголовок');
});

test('enrichThread с force: true пересуммаризирует уже обогащённый тред', async (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  let calls = 0;
  const client = {
    model: 'web-access/deepseek/deepseek-v4.1-flash',
    async chat() {
      calls += 1;
      return {
        model: 'web-access/deepseek/deepseek-v4.1-flash',
        content: JSON.stringify({ title: `Саммари #${calls}`, gist: `Суть #${calls}` }),
      };
    },
  };
  const first = await enrichThread(ctx.db, 'p1', { client, now: NOW });
  assert.equal(calls, 1);
  assert.equal(first.passport.gist, 'Суть #1');

  const skipped = await enrichThread(ctx.db, 'p1', { client, now: NOW + 1, force: false });
  assert.equal(skipped.skipped, true);
  assert.equal(calls, 1);

  const forced = await enrichThread(ctx.db, 'p1', { client, now: NOW + 2, force: true });
  assert.equal(calls, 2);
  assert.equal(forced.passport.gist, 'Суть #2');
});

test('parseSuggestion: фенсы, мусор и fallback', () => {
  const parsed = parseSuggestion('```json\n{"title":"X","pain_points":["a",2]}\n```');
  assert.equal(parsed.title, 'X');
  assert.deepEqual(parsed.pain_points, ['a', '2']);
  const fallback = parseSuggestion('Просто текст\nвторая строка');
  assert.equal(fallback.title, 'Просто текст');
  assert.equal(fallback.status, 'triaged');
});

test('createLlmClient supports reasoning_content fallback when content is empty', async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      model: 'qwen-reasoning',
      choices: [{ message: { content: '', reasoning_content: '{"title":"Ок","gist":"Итог"}' } }],
    }),
  });
  const client = createLlmClient({ baseUrl: 'http://127.0.0.1:1234/v1', model: 'qwen-reasoning', fetchImpl });
  const res = await client.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.ok(res.content.includes('"gist":"Итог"'));
});

test('createLlmClient masks sk-tokens in upstream HTTP error snippet', async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 401,
    text: async () => 'Invalid API key sk-secret1234567890abcdef in request',
  });
  const client = createLlmClient({ baseUrl: 'http://127.0.0.1:1234/v1', model: 'm1', fetchImpl });
  await assert.rejects(
    () => client.chat({ messages: [{ role: 'user', content: 'hi' }] }),
    (err) => err?.code === 'LLM_HTTP_ERROR' && err.message.includes('sk-***') && !err.message.includes('sk-secret1234567890abcdef'),
  );
});
