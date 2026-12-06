// Гибридный поиск (UX-v21 REQ-07): FTS5 + Int8-вектора + RRF + быстрый LLM-отбор с fallback в semantic_only.
import { createSearchDeadlineBudget, classifyLlmError } from './search-assist.js';
import { searchWithLlmRetrieval, FTS_LLM_FIELDS } from './search-llm-retrieval.js';
import { compactCandidateLines, selectCandidates, parseSelection, applySelection } from './search-llm-select.js';
import { reciprocalRankFusion } from './rrf.js';
import { countSemanticVectors, searchSemanticVectors } from './semantic-store.js';
import { getSemanticSettings } from './semantic-indexer.js';
import { isFastReasoningMode } from './llm-reasoning.js';
import { str, num } from './util.js';

const HYBRID_SELECT_TIMEOUT_MS = 12_000;
const COLD_START_TIMEOUT_MS = 8_000;

function resolveFast({ fastMode, reasoningEffort }) {
  if (fastMode !== null && fastMode !== undefined) return Boolean(fastMode);
  return reasoningEffort !== null && reasoningEffort !== undefined ? isFastReasoningMode(reasoningEffort) : false;
}

export async function hybridSearch({
  db, query, searchResult, llmClient, embedClient = null, searchFn, channelId = null,
  hydrate = null, timeoutMs = HYBRID_SELECT_TIMEOUT_MS, fastMode = null, reasoningEffort = null,
  signal = null, ftsMs = 0, embeddingModel = null,
} = {}) {
  const t0 = Date.now();
  const timings = { fts_ms: num(ftsMs), embed_ms: 0, vec_ms: 0, llm_ms: 0 };
  const activeModel = str(embeddingModel || getSemanticSettings(db).model);
  const vecCount = countSemanticVectors(db, activeModel);
  const fast = resolveFast({ fastMode, reasoningEffort });
  const chatModel = str(llmClient?.model) || null;

  let vectorHits = [];
  if (vecCount >= 1 && embedClient && typeof embedClient.embedQuery === 'function' && !signal?.aborted) {
    const te0 = Date.now();
    try {
      const queryVec = await embedClient.embedQuery(query, { model: activeModel, signal });
      timings.embed_ms = Math.max(0, Date.now() - te0);
      if (queryVec) {
        const tv0 = Date.now();
        vectorHits = searchSemanticVectors(db, { model: activeModel, queryFloatNorm: queryVec, channelId, limit: 30 });
        timings.vec_ms = Math.max(0, Date.now() - tv0);
      }
    } catch {
      timings.embed_ms = Math.max(0, Date.now() - te0);
    }
  }

  // При наличии векторных совпадений пропускаем медленный planQueries и 6 LIKE-сканов.
  if (vectorHits.length >= 1) {
    const rrf = reciprocalRankFusion({ ftsGroups: searchResult?.groups || [], vectorHits, db, query, limit: 30 });
    if (typeof hydrate === 'function' && rrf.groups.length && !signal?.aborted) {
      await hydrate(rrf.groups.slice(0, 10));
    }
    const { lines, shown } = compactCandidateLines(rrf.candidates, { maxCount: 10, maxTotalChars: 3000 });
    const semanticFallback = (err = null) => ({
      ...searchResult,
      ...FTS_LLM_FIELDS,
      groups: rrf.groups,
      total: rrf.groups.length,
      llm_status: 'semantic_only',
      llm_mode: 'fts',
      llm_error: err ? classifyLlmError(err) : null,
      llm_model: chatModel,
      llm_fast_mode: fast,
      llm_candidates_count: shown.length,
      llm_latency_ms: Math.max(0, Date.now() - t0),
      timings,
    });

    if (!llmClient || typeof llmClient.chat !== 'function' || !shown.length || signal?.aborted) {
      return semanticFallback();
    }

    const budget = createSearchDeadlineBudget(Math.min(num(timeoutMs, HYBRID_SELECT_TIMEOUT_MS), HYBRID_SELECT_TIMEOUT_MS), signal);
    const tl0 = Date.now();
    try {
      const reply = await selectCandidates({
        client: llmClient, query, lines, budget, reasoningEffort, maxTokens: 420, fastPrompt: true,
      });
      timings.llm_ms = Math.max(0, Date.now() - tl0);
      const parsed = parseSelection(reply.content);
      if (parsed.error) return semanticFallback(Object.assign(new Error(parsed.error.message), { code: 'LLM_PARSE' }));
      if (parsed.kind === 'assist') {
        if (!parsed.answer) return semanticFallback(Object.assign(new Error('Пустой ответ'), { code: 'LLM_EMPTY' }));
        return {
          ...searchResult, ...FTS_LLM_FIELDS, groups: rrf.groups, total: rrf.groups.length,
          llm_status: 'ok', llm_mode: 'assist', llm_answer: parsed.answer, llm_error: null,
          llm_model: reply.model || chatModel, llm_fast_mode: fast, llm_candidates_count: shown.length,
          llm_latency_ms: Math.max(0, Date.now() - t0), timings,
          ...(parsed.note ? { llm_note: parsed.note } : {}),
        };
      }
      const applied = applySelection({ db, selected: parsed.selected, candidates: shown, query, queries: [] });
      if (!applied.selectedCount) {
        return semanticFallback({ code: 'LLM_EMPTY_SELECTION', message: 'LLM не выбрала дополнительных сообщений' });
      }
      return {
        ...searchResult, ...FTS_LLM_FIELDS, groups: applied.groups, total: applied.selectedCount,
        llm_status: 'ok', llm_mode: 'retrieval', llm_answer: parsed.answer || null, llm_error: null,
        llm_model: reply.model || chatModel, llm_fast_mode: fast,
        llm_candidates_count: shown.length, llm_selected_count: applied.selectedCount,
        llm_dropped_unknown_ids: applied.droppedUnknownIds,
        llm_latency_ms: Math.max(0, Date.now() - t0), timings,
      };
    } catch (err) {
      timings.llm_ms = Math.max(0, Date.now() - tl0);
      return semanticFallback(err);
    } finally {
      budget.cleanup();
    }
  }

  // Холодный старт (< 10 векторов или нет векторных хитов): быстрый retrieval без 6 LIKE-сканов и с лимитом 8с.
  const coldTimeout = vecCount < 10 ? Math.min(num(timeoutMs, COLD_START_TIMEOUT_MS), COLD_START_TIMEOUT_MS) : timeoutMs;
  const tl0 = Date.now();
  const out = await searchWithLlmRetrieval({
    db, query, searchResult, client: llmClient, searchFn, channelId, hydrate,
    timeoutMs: coldTimeout, fastMode, reasoningEffort, signal,
  });
  timings.llm_ms = Math.max(0, Date.now() - tl0);
  return { ...out, timings };
}
