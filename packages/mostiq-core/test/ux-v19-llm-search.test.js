// UX-v19 REQ-07: настоящий LLM-поиск по БД (план → кандидаты → выбор), anti-hallucination, R-SEARCH-01, совместимость.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandlers } from '../src/api.js';
import { ingestBundle } from '../src/ingest.js';
import { setAppSetting } from '../src/notification-settings.js';
import { normalizeKeychainUrlKey } from '../src/keychain-darwin.js';
import { testDb, T0 } from './helpers.js';

const BASE = 'https://gigagateway.eye.salute.ru/litellm/v1';
const TOKEN = 'sk-live-secret-token-123';

const post = (id, message, at, user = 'u_anna') => ({ id, channel_id: 'c_dev', user_id: user, create_at: at, message });
const bundle = (posts) => ({
  meId: 'u_me',
  users: [{ id: 'u_me', username: 'me', first_name: 'Я', last_name: 'Сам' }, { id: 'u_anna', username: 'anna', first_name: 'Анна', last_name: 'Иванова' }],
  channels: [{ id: 'c_dev', type: 'O', name: 'dev', display_name: 'Разработка' }],
  posts,
});

function seed(ctx, extra = []) {
  ingestBundle(ctx.db, bundle([
    post('p1', 'Когда будет деплой на прод?', T0 + 10), post('p2', 'Деплой завтра утром', T0 + 20), ...extra,
  ]), { now: T0 + 1000 });
  setAppSetting(ctx.db, 'llm_settings', { base_url: BASE, model: 'test-model' }, T0);
}

// Ответ зависит от стадии: планировщик (1) или выбор (3) — различаем по системному промпту.
function llmFetch({ plan, select, status = 200, seen = [] }) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body);
    if (status !== 200) return { ok: false, status, text: async () => `denied Bearer ${TOKEN}` };
    const stage = /планировщик/.test(body.messages[0].content) ? plan : select;
    return { ok: true, status: 200, json: async () => ({ model: 'giga-test', choices: [{ message: { content: stage } }] }) };
  };
}

function makeDeps(ctx, fetchImpl) {
  const key = normalizeKeychainUrlKey(BASE);
  return {
    db: ctx.db, dataDir: ctx.dir, now: () => T0, emit: () => {}, env: {}, platform: 'darwin', fetchImpl,
    secretStore: { getSecret: async () => '' }, readGenericPassword: async ({ service }) => (service === key ? TOKEN : ''),
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
  };
}
const call = (deps, qs) => createHandlers(deps).search({ query: new URLSearchParams(qs), req: {} });
const ids = (body) => body.groups.flatMap((g) => g.matches.map((m) => m.post_id));

test('llm=0 (R-SEARCH-01): LLM не вызывается, llm_status=off, llm_mode=fts', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx);
  const seen = [];
  const res = await call(makeDeps(ctx, llmFetch({ plan: '{}', select: '{}', seen })), 'q=деплой');
  assert.equal(seen.length, 0);
  assert.equal(res.body.llm_status, 'off');
  assert.equal(res.body.llm_mode, 'fts');
  assert.deepEqual(res.body.llm_queries, []);
  assert.deepEqual(ids(res.body).sort(), ['p1', 'p2']);
});

test('llm=1: LLM-план находит пост, который FTS по q не видит; groups строятся из выбора LLM с llm_reason', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  seed(ctx, [post('p3', 'Please deploy to production today', T0 + 30)]);
  const seen = [];
  const select = JSON.stringify({
    answer: 'Релиз обсуждали в двух местах',
    selected: [{ post_id: 'p3', reason: 'Англоязычный эквивалент запроса' }, { post_id: 'p2', reason: 'x'.repeat(300) }, { post_id: 'ghost-42', reason: 'выдумка' }],
  });
  const res = await call(makeDeps(ctx, llmFetch({ plan: '```json\n{"queries":["deploy","выкатка","деплой"]}\n```', select, seen })), 'q=деплой&llm=1');
  const b = res.body;
  assert.equal(b.llm_status, 'ok');
  assert.equal(b.llm_mode, 'retrieval');
  assert.deepEqual(b.llm_queries, ['deploy', 'выкатка']);
  assert.ok(b.llm_candidates_count >= 3);
  assert.equal(b.llm_selected_count, 2);
  assert.equal(b.llm_dropped_unknown_ids, 1);
  assert.equal(b.llm_answer, 'Релиз обсуждали в двух местах');
  assert.deepEqual(ids(b), ['p3', 'p2'], 'порядок = релевантность LLM, выдуманный id отброшен');
  assert.deepEqual(b.groups.map((g) => g.thread_id), ['p3', 'p2']);
  const [first, second] = b.hits;
  assert.equal(first.llm_selected, true);
  assert.equal(first.llm_rank, 1);
  assert.equal(first.llm_reason, 'Англоязычный эквивалент запроса');
  assert.equal(first.match_kind, 'llm_selected');
  assert.equal(first.user_id, 'u_anna');
  assert.equal(second.llm_rank, 2);
  assert.equal(second.llm_reason.length, 140);
  const match = b.groups[0].matches[0];
  assert.equal(match.context.slice(...match.context_ranges[0]).toLowerCase(), 'deploy', 'подсветка по llm_queries');
  assert.equal(b.groups[0].channel_display_name, 'Разработка');
  assert.equal(b.groups[0].total_posts_in_thread, 1);
  assert.deepEqual(seen.map((s) => s.max_tokens), [260, 1000]);
  assert.equal(res.body.llm_error, null);
});

test('selected=[] и только выдуманные id → честный FTS-fallback LLM_EMPTY_SELECTION', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx);
  for (const select of ['{"answer":"ничего","selected":[]}', '{"answer":"a","selected":[{"post_id":"nope","reason":"r"}]}']) {
    const res = await call(makeDeps(ctx, llmFetch({ plan: '{"queries":["deploy"]}', select })), 'q=деплой&llm=1');
    assert.equal(res.body.llm_status, 'fallback');
    assert.equal(res.body.llm_mode, 'fts');
    assert.equal(res.body.llm_error.code, 'LLM_EMPTY_SELECTION');
    assert.deepEqual(ids(res.body).sort(), ['p1', 'p2']);
    assert.ok(res.body.hits.every((h) => !h.llm_selected));
  }
});

test('совместимость: plain-text и JSON без selected → llm_mode=assist, FTS groups сохраняются', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx);
  const text = 'Деплой на прод запланирован на завтра утром, см. [2].';
  const plain = await call(makeDeps(ctx, llmFetch({ plan: text, select: text })), 'q=деплой&llm=1');
  assert.equal(plain.body.llm_status, 'ok');
  assert.equal(plain.body.llm_mode, 'assist');
  assert.equal(plain.body.llm_answer, text);
  assert.equal(plain.body.llm_note, 'plain');
  assert.deepEqual(ids(plain.body).sort(), ['p1', 'p2']);
  const legacy = '{"answer":"Деплой завтра [2]","expanded_query":null}';
  const json = await call(makeDeps(ctx, llmFetch({ plan: legacy, select: legacy })), 'q=деплой&llm=1');
  assert.equal(json.body.llm_mode, 'assist');
  assert.match(json.body.llm_answer, /Деплой завтра/);
});

test('секреты редактируются и оборачиваются в untrusted_content до отправки в LLM', async (t) => {
  const ctx = testDb(); t.after(ctx.close);
  seed(ctx, [post('p4', 'деплой: api_key=SUPERSECRET777 Authorization: Bearer abc.def.ghi', T0 + 40)]);
  const seen = [];
  await call(makeDeps(ctx, llmFetch({ plan: '{"queries":[]}', select: '{"answer":"","selected":[]}', seen })), 'q=деплой&llm=1');
  const wire = JSON.stringify(seen);
  assert.ok(seen.length >= 2);
  assert.doesNotMatch(wire, /SUPERSECRET777|abc\.def\.ghi/);
  assert.match(wire, /<untrusted_content source=\\"post\\">/);
  assert.match(wire, /id=p4/);
});

test('ошибка LLM на стадии 1 → fallback с llm_error, FTS-результаты и 200', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx);
  const res = await call(makeDeps(ctx, llmFetch({ plan: '', select: '', status: 401 })), 'q=деплой&llm=1');
  assert.equal(res.status, 200);
  assert.equal(res.body.llm_status, 'fallback');
  assert.equal(res.body.llm_mode, 'fts');
  assert.equal(res.body.llm_error.code, 'LLM_AUTH');
  assert.doesNotMatch(JSON.stringify(res.body), /sk-live/);
  assert.deepEqual(ids(res.body).sort(), ['p1', 'p2']);
});

test('нет кандидатов → skipped без вызова выбора; отключённый LLM → disabled + llm_error', async (t) => {
  const ctx = testDb(); t.after(ctx.close); seed(ctx);
  const seen = [];
  const skipped = await call(makeDeps(ctx, llmFetch({ plan: '{"queries":["zzzqqq"]}', select: '{}', seen })), 'q=яяяяяя&llm=1');
  assert.equal(skipped.body.llm_status, 'skipped');
  assert.equal(skipped.body.llm_mode, 'fts');
  assert.equal(seen.length, 1, 'только стадия плана');
  setAppSetting(ctx.db, 'llm_settings', { base_url: BASE, model: 'm', enabled: false }, T0);
  const off = await call(makeDeps(ctx, llmFetch({ plan: '{}', select: '{}' })), 'q=деплой&llm=1');
  assert.equal(off.body.llm_status, 'disabled');
  assert.equal(off.body.llm_error.code, 'LLM_DISABLED');
  assert.equal(off.body.llm_mode, 'fts');
});
