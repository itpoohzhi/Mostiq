// UX-v21 REQ-07: Int8-квантование (>0.99 cosine), semantic_vectors без правки posts_fts, фоновый индексатор, RRF и hybrid fallback.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandlers } from '../src/api.js';
import { ingestBundle } from '../src/ingest.js';
import { setAppSetting } from '../src/notification-settings.js';
import { cosineInt8, formatQueryForEmbedding, normalizeFloat32, quantizeInt8 } from '../src/embeddings-client.js';
import { countSemanticVectors, markSemanticDirty, searchSemanticVectors, upsertSemanticVectorsBatch } from '../src/semantic-store.js';
import { runSemanticTick } from '../src/semantic-indexer.js';
import { computeRrfRanks, reciprocalRankFusion } from '../src/rrf.js';
import { hybridSearch } from '../src/search-hybrid.js';
import { search } from '../src/search.js';
import { seededDb, testDb, T0 } from './helpers.js';

function floatCosine(a, b) {
  const na = normalizeFloat32(a);
  const nb = normalizeFloat32(b);
  let s = 0;
  for (let i = 0; i < na.length; i += 1) s += na[i] * nb[i];
  return s;
}

function makeVec(dims, seed) {
  const out = new Float32Array(dims);
  for (let i = 0; i < dims; i += 1) {
    out[i] = Math.sin(seed * (i + 1) * 0.37) + Math.cos((seed + i) * 0.19);
  }
  return out;
}

test('quantizeInt8 + cosineInt8 сохраняют косинусное сходство с точностью > 0.99', () => {
  const dims = 1024;
  const base = makeVec(dims, 1.5);
  const q = normalizeFloat32(base);
  const d1 = base.map((v, i) => v + 0.04 * Math.sin(i * 0.7));
  const d2 = makeVec(dims, 42.1);

  const q1 = quantizeInt8(d1);
  const q2 = quantizeInt8(d2);
  assert.equal(q1.dims, dims);
  assert.equal(q1.vec.byteLength, dims);

  const exact1 = floatCosine(q, d1);
  const int8_1 = cosineInt8(q, q1.vec, q1.scale);
  assert.ok(Math.abs(exact1 - int8_1) < 0.005, `diff=${Math.abs(exact1 - int8_1)}`);
  assert.ok(int8_1 > 0.99);

  const exact2 = floatCosine(q, d2);
  const int8_2 = cosineInt8(q, q2.vec, q2.scale);
  assert.ok(Math.abs(exact2 - int8_2) < 0.01);
});

test('formatQueryForEmbedding добавляет инструкцию только для Qwen3-Embedding', () => {
  const qwen = formatQueryForEmbedding('деплой на прод', 'web-access/Qwen/Qwen3-Embedding-0.6B');
  assert.match(qwen, /^Instruct: .*Query: деплой на прод$/s);
  assert.equal(formatQueryForEmbedding('деплой', 'web-access/BAAI/bge-m3'), 'деплой');
});

test('semantic_vectors CRUD и searchSemanticVectors не затрагивают posts_fts', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const ftsBefore = ctx.db.prepare('SELECT COUNT(*) AS n FROM posts_fts').get().n;

  const vA = quantizeInt8([1, 0, 0, 0]);
  const vB = quantizeInt8([0, 1, 0, 0]);
  upsertSemanticVectorsBatch(ctx.db, [
    { entity_id: 'p1', chunk_no: 0, model: 'm-emb', channel_id: 'c_dev', last_post_at: T0 + 100, ...vA, content_hash: 'h1', updated_at: T0 },
    { entity_id: 'p7', chunk_no: 0, model: 'm-emb', channel_id: 'c_dev', last_post_at: T0 + 200, ...vB, content_hash: 'h2', updated_at: T0 },
  ]);

  assert.equal(countSemanticVectors(ctx.db, 'm-emb'), 2);
  const hits = searchSemanticVectors(ctx.db, { model: 'm-emb', queryFloatNorm: normalizeFloat32([0.95, 0.05, 0, 0]), limit: 5 });
  assert.equal(hits[0].entity_id, 'p1');
  assert.ok(hits[0].score > 0.9);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM posts_fts').get().n, ftsBefore);
});

test('runSemanticTick: батчи, dirty-очередь, content_hash skip и пауза без токена', async (t) => {
  const ctx = seededDb();
  t.after(ctx.close);

  // Без токена — тихая пауза без падения
  const noTok = await runSemanticTick(ctx.db, { env: {}, platform: 'linux', secretStore: { getSecret: async () => '' }, dataDir: ctx.dir, now: () => T0 });
  assert.equal(noTok.status, 'paused');
  assert.equal(noTok.reason, 'LLM_NO_TOKEN');
  const state = ctx.db.prepare('SELECT status, last_error FROM semantic_index_state').get();
  assert.equal(state.status, 'paused');
  assert.equal(state.last_error, 'LLM_NO_TOKEN');

  // С mock embedClient — индексирует все треды и очищает dirty
  const calls = [];
  const embedClient = {
    async embedTexts(texts) {
      calls.push(texts);
      return texts.map((txt, i) => normalizeFloat32([txt.includes('сборка') ? 1 : 0, i + 1, 0, 0]));
    },
  };
  markSemanticDirty(ctx.db, ['p7'], T0 + 5);
  const r1 = await runSemanticTick(ctx.db, { embedClient, now: () => T0 + 10, batchSize: 10 });
  assert.equal(r1.worked, true);
  assert.equal(r1.processed, 3); // p1, p6, p7
  assert.equal(r1.status, 'idle');
  assert.equal(calls.length, 1);

  // Повторный тик с dirty и неизменённым текстом пропускает повторный вызов /embeddings
  markSemanticDirty(ctx.db, ['p7'], T0 + 20);
  const r2 = await runSemanticTick(ctx.db, { embedClient, now: () => T0 + 30 });
  assert.equal(r2.processed, 0);
  assert.equal(r2.skipped, 1);
  assert.equal(calls.length, 1);
});

test('computeRrfRanks и reciprocalRankFusion помечают matched_by (fts / vector / оба)', (t) => {
  const ranks = computeRrfRanks(['t1', 't2'], ['t2', 't3']);
  assert.equal(ranks[0].id, 't2');
  assert.deepEqual(ranks[0].matched_by, ['fts', 'vector']);

  const ctx = seededDb();
  t.after(ctx.close);
  const ftsRes = search(ctx.db, 'сборка');
  const rrf = reciprocalRankFusion({
    ftsGroups: ftsRes.groups,
    vectorHits: [
      { entity_id: 'p1', score: 0.92, channel_id: 'c_dev', last_post_at: T0 },
      { entity_id: 'p7', score: 0.85, channel_id: 'c_dev', last_post_at: T0 + 600_000 },
    ],
    db: ctx.db,
    query: 'сборка',
  });
  const byId = new Map(rrf.groups.map((g) => [g.thread_id, g]));
  assert.deepEqual(byId.get('p1').matched_by, ['fts', 'vector']);
  assert.deepEqual(byId.get('p7').matched_by, ['vector']);
  assert.equal(byId.get('p7').matches[0].match_kind, 'semantic');
});

test('hybridSearch при таймауте chat-LLM сохраняет семантические + FTS результаты и возвращает llm_status=semantic_only', async (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  ingestBundle(ctx.db, {
    meId: 'u_me',
    users: [{ id: 'u_me', username: 'me' }, { id: 'u_anna', username: 'anna', first_name: 'Анна' }],
    channels: [{ id: 'c_dev', type: 'O', name: 'dev', display_name: 'Разработка' }],
    posts: [
      { id: 'p1', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 10, message: 'Миграция БД на новую схему' },
      { id: 'p2', channel_id: 'c_dev', user_id: 'u_anna', create_at: T0 + 20, message: 'Встреча команды в пятницу' },
    ],
  }, { now: T0 + 100 });
  setAppSetting(ctx.db, 'semantic_index_settings', { enabled: true, paused: false, model: 'web-access/Qwen/Qwen3-Embedding-0.6B' }, T0);

  // Индексируем через mock embedClient
  const embedClient = {
    async embedTexts(texts) {
      return texts.map((txt) => normalizeFloat32(txt.includes('Миграция') ? [1, 0, 0, 0] : [0, 1, 0, 0]));
    },
    async embedQuery() {
      return normalizeFloat32([1, 0, 0, 0]);
    },
  };
  await runSemanticTick(ctx.db, { embedClient, now: () => T0 + 200 });

  // Chat LLM бросает таймаут
  const timeoutLlm = {
    model: 'deepseek-test',
    async chat() {
      const err = new Error('timeout');
      err.code = 'LLM_TIMEOUT';
      throw err;
    },
  };
  const fts = search(ctx.db, 'переезд базы'); // 0 FTS совпадений!
  assert.equal(fts.groups.length, 0);

  const out = await hybridSearch({
    db: ctx.db,
    query: 'переезд базы',
    searchResult: fts,
    llmClient: timeoutLlm,
    embedClient,
    searchFn: search,
  });

  assert.equal(out.llm_status, 'semantic_only');
  assert.ok(out.groups.length >= 1, 'семантические результаты сохранены несмотря на таймаут chat-LLM');
  assert.equal(out.groups[0].thread_id, 'p1');
  assert.deepEqual(out.groups[0].matched_by, ['vector']);
  assert.ok(out.timings && typeof out.timings.embed_ms === 'number' && typeof out.timings.vec_ms === 'number');
});

test('GET /api/v1/indexer/status (semantic) и POST /api/v1/indexer/semantic (pause/resume/reindex/toggle)', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const handlers = createHandlers({ db: ctx.db, dataDir: ctx.dir, now: () => T0, emit: () => {}, env: {} });

  const st1 = handlers.indexerStatus();
  assert.equal(st1.status, 200);
  assert.equal(st1.body.semantic.enabled, true);
  assert.equal(st1.body.semantic.model, 'web-access/Qwen/Qwen3-Embedding-0.6B');

  const p = handlers.indexerSemantic({ body: { action: 'pause' } });
  assert.equal(p.status, 200);
  assert.equal(p.body.semantic.status, 'paused');

  const r = handlers.indexerSemantic({ body: { action: 'resume' } });
  assert.equal(r.body.semantic.paused, false);
  assert.equal(r.body.semantic.status, 'indexing');

  const tg = handlers.indexerSemantic({ body: { action: 'toggle', enabled: false } });
  assert.equal(tg.body.semantic.enabled, false);
  assert.equal(tg.body.semantic.status, 'disabled');

  const reidx = handlers.indexerSemantic({ body: { action: 'reindex', model: 'web-access/BAAI/bge-m3' } });
  assert.equal(reidx.body.semantic.model, 'web-access/BAAI/bge-m3');
  assert.equal(reidx.body.semantic.done, 0);
});
