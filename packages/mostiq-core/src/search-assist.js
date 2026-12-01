// LLM-помощник поиска с единым AbortController-дедлайном (<= 8 000 мс) и быстрым режимом (1 вызов).
import {
  DEFAULT_SEARCH_ASSIST_TIMEOUT_MS,
  createDeadlineBudget,
  isFastReasoningMode,
} from './llm-reasoning.js';
import { str, num } from './util.js';

export function createSearchDeadlineBudget(timeoutMs = DEFAULT_SEARCH_ASSIST_TIMEOUT_MS, parentSignal = null) {
  const capped = Math.min(Math.max(200, num(timeoutMs, DEFAULT_SEARCH_ASSIST_TIMEOUT_MS)), DEFAULT_SEARCH_ASSIST_TIMEOUT_MS);
  return createDeadlineBudget(capped, parentSignal);
}

function parseAssist(content) {
  const text = str(content).replace(/```json/gi, '```').split('```').join('').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    return {
      expanded_query: str(value.expanded_query),
      explanation: str(value.explanation || value.relevance_explanation || value.answer),
      ranked_ids: Array.isArray(value.ranked_ids) ? value.ranked_ids.map(String) : [],
    };
  } catch {
    return {};
  }
}

export async function assistSearch({
  query, results = [], client, timeoutMs = DEFAULT_SEARCH_ASSIST_TIMEOUT_MS,
  reasoningEffort = null, signal = null, budget = null,
} = {}) {
  if (!client || typeof client.chat !== 'function') {
    return { results, llm_status: 'disabled', llm_latency_ms: 0 };
  }
  const compact = results.slice(0, 12).map((g) => ({
    id: g.thread_id || g.id,
    title: g.title,
    snippets: Array.isArray(g.matches) ? g.matches.slice(0, 2).map((m) => m.snippet) : [],
  }));
  const prompt = [
    'Проанализируй результаты локального поиска по корпоративным чатам.',
    'Верни строго JSON: {"expanded_query":"альтернативный короткий запрос при необходимости","ranked_ids":["thread_id_1","..."],"explanation":"краткий ответ пользователю по найденным тредам"}.',
    `Запрос: ${str(query)}`,
    `Результаты: ${JSON.stringify(compact).slice(0, 12000)}`,
  ].join('\n');

  const ownBudget = budget ? null : createSearchDeadlineBudget(timeoutMs, signal);
  const activeBudget = budget || ownBudget;
  const startedAt = Date.now();
  try {
    const remaining = activeBudget.remainingMs();
    if (remaining <= 20 || activeBudget.signal.aborted) {
      throw new Error('SEARCH_BUDGET_EXHAUSTED');
    }
    const reply = await client.chat({
      messages: [
        { role: 'system', content: 'Ты ассистент поиска Mostiq. Отвечай кратко и строго по найденным сообщениям в JSON.' },
        { role: 'user', content: prompt },
      ],
      temperature: 0,
      maxTokens: 350,
      reasoningEffort,
      signal: activeBudget.signal,
      timeoutMs: remaining,
    });
    const assist = parseAssist(reply.content);
    let ordered = results;
    if (assist.ranked_ids.length) {
      const keyOf = (item) => String(item.thread_id || item.id);
      const byId = new Map(results.map((item) => [keyOf(item), item]));
      const ranked = assist.ranked_ids.map((id) => byId.get(id)).filter(Boolean);
      ordered = [...ranked, ...results.filter((item) => !assist.ranked_ids.includes(keyOf(item)))];
    }
    return {
      results: ordered,
      llm_status: 'ok',
      llm_answer: assist.explanation || null,
      llm_latency_ms: Math.max(0, Date.now() - startedAt),
      ...assist,
    };
  } catch {
    return {
      results,
      llm_status: 'fallback',
      llm_answer: null,
      llm_latency_ms: Math.max(0, Date.now() - startedAt),
    };
  } finally {
    if (ownBudget) ownBudget.cleanup();
  }
}

export async function assistSearchWithExpansion({
  db, query, searchResult, client, searchFn, channelId = null,
  timeoutMs = DEFAULT_SEARCH_ASSIST_TIMEOUT_MS, fastMode = null,
  reasoningEffort = null, signal = null,
} = {}) {
  const baseGroups = Array.isArray(searchResult?.groups) ? searchResult.groups : [];
  const effectiveFast = fastMode !== null && fastMode !== undefined
    ? Boolean(fastMode)
    : (reasoningEffort !== null && reasoningEffort !== undefined ? isFastReasoningMode(reasoningEffort) : false);
  if (!client || typeof client.chat !== 'function') {
    return { ...searchResult, llm_status: 'disabled', llm_answer: null, llm_fast_mode: effectiveFast, llm_latency_ms: 0 };
  }

  const budget = createSearchDeadlineBudget(timeoutMs, signal);
  const t0 = Date.now();
  try {
    let merged = [...baseGroups];
    const first = await assistSearch({ query, results: merged, client, reasoningEffort, budget });
    // В быстром режиме (off/minimal) выполняется строго 1 логический LLM-вызов без expansion.
    if (!effectiveFast && first.llm_status === 'ok' && first.expanded_query && first.expanded_query !== str(query).trim()
      && merged.length < 5 && typeof searchFn === 'function' && budget.remainingMs() > 300 && !budget.signal.aborted) {
      const extra = searchFn(db, first.expanded_query, { limit: 15, channelId, signal: budget.signal });
      const seen = new Set(merged.map((g) => String(g.thread_id || g.id)));
      for (const g of (extra?.groups || [])) {
        if (!seen.has(String(g.thread_id || g.id))) {
          seen.add(String(g.thread_id || g.id));
          merged.push(g);
        }
      }
      if (merged.length > baseGroups.length && budget.remainingMs() > 250 && !budget.signal.aborted) {
        const second = await assistSearch({ query, results: merged, client, reasoningEffort, budget });
        return {
          ...searchResult,
          total: Math.max(num(searchResult?.total), merged.length),
          groups: second.results,
          llm_status: second.llm_status,
          llm_answer: second.llm_answer || first.llm_answer || null,
          expanded_query: first.expanded_query,
          llm_fast_mode: false,
          llm_latency_ms: Math.max(0, Date.now() - t0),
        };
      }
    }
    return {
      ...searchResult,
      groups: first.results,
      llm_status: first.llm_status,
      llm_answer: first.llm_answer || null,
      expanded_query: first.expanded_query || null,
      llm_fast_mode: effectiveFast,
      llm_latency_ms: Math.max(0, Date.now() - t0),
    };
  } finally {
    budget.cleanup();
  }
}

export function searchLocal(db, query, { limit = 20 } = {}) {
  const text = str(query).trim();
  if (!text) return [];
  try {
    return db.prepare('SELECT rowid AS id, * FROM threads_fts WHERE threads_fts MATCH ? ORDER BY bm25(threads_fts) LIMIT ?').all(text, num(limit, 20));
  } catch {
    try {
      const like = `%${text}%`;
      return db.prepare("SELECT * FROM threads WHERE COALESCE(title,'') LIKE ? OR COALESCE(channel_id,'') LIKE ? ORDER BY create_at DESC LIMIT ?").all(like, like, num(limit, 20));
    } catch { return []; }
  }
}

export async function searchWithAssist({
  db, query, client, enabled = true, limit = 20, timeoutMs = DEFAULT_SEARCH_ASSIST_TIMEOUT_MS, reasoningEffort = null,
} = {}) {
  const results = searchLocal(db, query, { limit });
  if (!enabled) return { results, llm_status: 'disabled', llm_latency_ms: 0 };
  return assistSearch({ query, results, client, timeoutMs, reasoningEffort });
}
