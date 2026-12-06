// UX-v19 REQ-07: настоящий LLM-поиск по локальной БД — план запросов → кандидаты SQLite → выбор LLM → groups с llm_reason.
// Инвариант R-SEARCH-01: вызывается только при llm=1; любой сбой даёт честный FTS-fallback с llm_error.
import { DEFAULT_SEARCH_ASSIST_TIMEOUT_MS, isFastReasoningMode } from './llm-reasoning.js';
import { createSearchDeadlineBudget, classifyLlmError } from './search-assist.js';
import { planQueries } from './search-llm-plan.js';
import { collectCandidates, buildCandidateLines } from './search-llm-candidates.js';
import { selectCandidates, parseSelection, applySelection } from './search-llm-select.js';
import { str } from './util.js';

const DISABLED_ERROR = { code: 'LLM_DISABLED', message: 'LLM-клиент не настроен' };

/** Базовые поля ответа без LLM (llm=0): мгновенный FTS. */
export const FTS_LLM_FIELDS = {
  llm_status: 'off', llm_mode: 'fts', llm_answer: null, llm_error: null, llm_latency_ms: null, llm_model: null,
  expanded_query: null, llm_queries: [], llm_candidates_count: 0, llm_selected_count: 0,
};

function resolveFast({ fastMode, reasoningEffort }) {
  if (fastMode !== null && fastMode !== undefined) return Boolean(fastMode);
  return reasoningEffort !== null && reasoningEffort !== undefined ? isFastReasoningMode(reasoningEffort) : false;
}

export async function searchWithLlmRetrieval({
  db, query, searchResult, client, searchFn, channelId = null, hydrate = null,
  timeoutMs = DEFAULT_SEARCH_ASSIST_TIMEOUT_MS, fastMode = null, reasoningEffort = null, signal = null,
} = {}) {
  const fast = resolveFast({ fastMode, reasoningEffort });
  const model = str(client?.model) || null;
  const baseFields = { ...FTS_LLM_FIELDS, llm_status: 'fallback', llm_model: model, llm_fast_mode: fast };
  if (!client || typeof client.chat !== 'function') {
    return { ...searchResult, ...baseFields, llm_status: 'disabled', llm_error: DISABLED_ERROR, llm_latency_ms: 0 };
  }
  const budget = createSearchDeadlineBudget(timeoutMs, signal);
  const t0 = Date.now();
  const state = { queries: [], candidates: 0, model };
  const done = (fields, groupsPatch = {}) => ({
    ...searchResult, ...groupsPatch, ...baseFields, llm_queries: state.queries, llm_candidates_count: state.candidates,
    expanded_query: state.queries[0] || null, llm_model: state.model, llm_latency_ms: Math.max(0, Date.now() - t0), ...fields,
  });
  const fallback = (err) => done({ llm_status: 'fallback', llm_error: classifyLlmError(err) });
  try {
    let plan;
    try {
      plan = await planQueries({ client, query, budget, reasoningEffort });
    } catch (err) { return fallback(err); }
    state.queries = plan.queries;
    state.model = plan.model || model;
    const all = await collectCandidates({ db, query, queries: plan.queries, searchFn, channelId, signal: budget.signal, hydrate });
    const { lines, shown } = buildCandidateLines(all);
    state.candidates = shown.length;
    if (!shown.length) return done({ llm_status: 'skipped', llm_error: null });
    let reply;
    try {
      reply = await selectCandidates({ client, query, lines, budget, reasoningEffort });
    } catch (err) { return fallback(err); }
    state.model = reply.model || state.model;
    const parsed = parseSelection(reply.content);
    if (parsed.error) return fallback(Object.assign(new Error(parsed.error.message), { code: 'LLM_PARSE' }));
    if (parsed.kind === 'assist') {
      // Совместимость (старый формат / plain-text): FTS-группы + ответ ассистента, без подмены результатов.
      if (!parsed.answer) return fallback(Object.assign(new Error('Пустой ответ'), { code: 'LLM_EMPTY' }));
      return done({
        llm_status: 'ok', llm_mode: 'assist', llm_answer: parsed.answer, llm_error: null, key_post_ids: parsed.key_post_ids,
        ...(parsed.note ? { llm_note: parsed.note } : {}),
      });
    }
    const applied = applySelection({ db, selected: parsed.selected, candidates: shown, query, queries: plan.queries });
    if (!applied.selectedCount) {
      return done({
        llm_status: 'fallback', llm_dropped_unknown_ids: applied.droppedUnknownIds,
        llm_error: { code: 'LLM_EMPTY_SELECTION', message: 'LLM не выбрала подходящих сообщений — показан полнотекстовый поиск' },
      });
    }
    return done({
      llm_status: 'ok', llm_mode: 'retrieval', llm_answer: parsed.answer || null, llm_error: null,
      llm_selected_count: applied.selectedCount, llm_dropped_unknown_ids: applied.droppedUnknownIds,
    }, { groups: applied.groups, total: applied.selectedCount });
  } catch (err) {
    return fallback(err);
  } finally {
    budget.cleanup();
  }
}
