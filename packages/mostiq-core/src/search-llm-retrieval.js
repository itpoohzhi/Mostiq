// UX-v19 REQ-07: настоящий LLM-поиск по локальной БД — план запросов → кандидаты SQLite → выбор LLM → groups с llm_reason.
// Инвариант R-SEARCH-01: вызывается только при llm=1; любой сбой даёт честный FTS-fallback с llm_error.
import { DEFAULT_SEARCH_ASSIST_TIMEOUT_MS, isFastReasoningMode } from './llm-reasoning.js';
import { createSearchDeadlineBudget, classifyLlmError } from './search-assist.js';
import { planQueries } from './search-llm-plan.js';
import { selectCandidates, parseSelection, applySelection, compactCandidateLines } from './search-llm-select.js';
import { str } from './util.js';

const DISABLED_ERROR = { code: 'LLM_DISABLED', message: 'LLM-клиент не настроен' };
const MAX_FTS_CANDIDATES = 15;

// Быстрый сбор кандидатов только через FTS5 (без 6 неиндексированных LIKE-сканов по threads/passports).
async function collectFtsCandidates({ db, query, queries = [], searchFn, channelId = null, signal = null, hydrate = null }) {
  const terms = [...new Set([str(query).trim(), ...queries].filter(Boolean))];
  const gather = () => {
    const lists = terms.map((term) => {
      let groups = [];
      try { groups = searchFn(db, term, { limit: 12, channelId, signal }).groups || []; } catch { groups = []; }
      return groups.flatMap(({ matches, ...group }) => (matches || []).map((match) => ({ id: str(match.post_id), group, match, term })));
    });
    const out = new Map();
    for (let i = 0; out.size < MAX_FTS_CANDIDATES && lists.some((l) => i < l.length); i += 1) {
      for (const list of lists) {
        const item = list[i];
        if (!item?.id) continue;
        if (out.has(item.id)) out.get(item.id).found_by.push(item.term);
        else if (out.size < MAX_FTS_CANDIDATES) out.set(item.id, { ...item, found_by: [item.term] });
      }
    }
    return [...out.values()];
  };
  let candidates = gather();
  if (typeof hydrate === 'function' && candidates.length) {
    const info = await hydrate(candidates.map((c) => ({ ...c.group, matches: [c.match] })));
    if (info?.resolved > 0) candidates = gather();
  }
  return candidates;
}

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
    const all = await collectFtsCandidates({ db, query, queries: plan.queries, searchFn, channelId, signal: budget.signal, hydrate });
    const { lines, shown } = compactCandidateLines(all, { maxCount: MAX_FTS_CANDIDATES, maxTotalChars: 3000 });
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
