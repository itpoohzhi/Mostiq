// LLM-помощник поиска: единый дедлайн (до 30 с), структурные ошибки llm_error, query expansion и plain-text fallback.
import {
  DEFAULT_SEARCH_ASSIST_TIMEOUT_MS,
  createDeadlineBudget,
  isFastReasoningMode,
} from './llm-reasoning.js';
import { str, num } from './util.js';

export const MAX_SEARCH_ASSIST_TIMEOUT_MS = 30_000;
const MAX_CONTEXT_HITS = 12;
const MAX_CONTEXT_CHARS = 6000;
const EXPAND_TIMEOUT_MS = 6000;
const EXPAND_MIN_HITS = 3;

export function createSearchDeadlineBudget(timeoutMs = DEFAULT_SEARCH_ASSIST_TIMEOUT_MS, parentSignal = null) {
  const capped = Math.min(Math.max(200, num(timeoutMs, DEFAULT_SEARCH_ASSIST_TIMEOUT_MS)), MAX_SEARCH_ASSIST_TIMEOUT_MS);
  return createDeadlineBudget(capped, parentSignal);
}

/** Убирает токены и усекает сообщение: Bearer …, sk-…, длина ≤ 200. */
export function redactMessage(text) {
  return str(text)
    .replace(/Bearer\s+[^\s"',;]+/gi, 'Bearer ***')
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-***')
    .replace(/^\[[A-Z0-9_]+\]\s*/, '')
    .slice(0, 200);
}

/** Приводит любую ошибку LLM к {code, message}: LLM_TIMEOUT|AUTH|HTTP_<n>|NETWORK|PARSE|EMPTY|… */
export function classifyLlmError(err) {
  const raw = str(err?.message || err);
  const code = str(err?.code);
  const http = /LLM HTTP (\d{3})/.exec(raw);
  let out;
  if (code === 'LLM_TIMEOUT' || err?.name === 'AbortError' || /SEARCH_BUDGET_EXHAUSTED|timed? ?out/i.test(raw)) {
    out = { code: 'LLM_TIMEOUT', message: 'Превышено время ожидания ответа LLM' };
  } else if (http) {
    const status = Number(http[1]);
    out = status === 401 || status === 403
      ? { code: 'LLM_AUTH', message: `Токен отклонён сервисом (HTTP ${status})` }
      : { code: `LLM_HTTP_${status}`, message: raw };
  } else if (code === 'LLM_EMPTY_RESPONSE' || code === 'LLM_EMPTY') {
    out = { code: 'LLM_EMPTY', message: 'Пустой ответ LLM' };
  } else if (code === 'LLM_PARSE') {
    out = { code, message: raw };
  } else if (/^LLM_[A-Z0-9_]+$/.test(code)) {
    out = { code, message: raw };
  } else {
    out = { code: 'LLM_NETWORK', message: raw || 'Нет связи с LLM' };
  }
  return { code: out.code, message: redactMessage(out.message) };
}

function fromObject(value) {
  const answer = str(value.answer || value.explanation || value.relevance_explanation).trim();
  return {
    answer,
    expanded_query: str(value.expanded_query).trim() || null,
    key_post_ids: Array.isArray(value.key_post_ids) ? value.key_post_ids.map(String) : [],
  };
}

function tryJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

/** Разбор ответа: JSON → первый {…} → plain-text (≥ 20 символов) → LLM_PARSE. */
export function parseAssist(content) {
  const text = str(content).replace(/```[a-z]*/gi, '').trim();
  let value = tryJson(text);
  if (!value) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) value = tryJson(text.slice(start, end + 1));
  }
  if (value) return fromObject(value);
  if (text.length >= 20) return { answer: text, expanded_query: null, key_post_ids: [], note: 'plain' };
  return { error: { code: 'LLM_PARSE', message: 'Ответ LLM не распознан' } };
}

const pad = (n) => String(n).padStart(2, '0');
function formatTime(ms) {
  const d = new Date(num(ms));
  if (!num(ms) || Number.isNaN(d.getTime())) return '—';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Контекст: до 12 хитов вида «[n] #канал · автор · дата · root|reply · сниппет», общий лимит ≈ 6000 символов. */
export function buildAssistContext(groups) {
  const lines = [];
  let total = 0;
  for (const g of groups) {
    // Результаты без matches (например, строки threads) описываются заголовком.
    const entries = g.matches?.length ? g.matches : [{ snippet: str(g.title || g.id) }];
    for (const m of entries) {
      if (lines.length >= MAX_CONTEXT_HITS) return lines;
      const place = str(g.channel_display_name || g.title || g.channel_name) || 'канал';
      const snippet = str(m.context || m.snippet).replace(/\s+/g, ' ').slice(0, 400);
      const line = `[${lines.length + 1}] #${place} · ${str(m.author || m.author_username) || 'неизвестный автор'} · ${formatTime(m.create_at)} · ${m.is_root ? 'root' : 'reply'} · ${snippet}`;
      if (total + line.length > MAX_CONTEXT_CHARS) return lines;
      total += line.length;
      lines.push(line);
    }
  }
  return lines;
}

const SYSTEM_PROMPT = [
  'Ты ассистент поиска Mostiq по корпоративным чатам. Отвечай по-русски и ТОЛЬКО по приведённым фрагментам.',
  'Отмечай источники как [n], ничего не выдумывай; если ответа во фрагментах нет — так и скажи.',
  'Формат ответа — JSON: {"answer":"<markdown>","expanded_query":"<строка|null>","key_post_ids":[]}.',
].join('\n');

const countHits = (groups) => groups.reduce((n, g) => n + (g.matches?.length || 0), 0);
const elapsed = (t0) => Math.max(0, Date.now() - t0);

export async function assistSearch({
  query, results = [], client, timeoutMs = DEFAULT_SEARCH_ASSIST_TIMEOUT_MS,
  reasoningEffort = null, signal = null, budget = null,
} = {}) {
  const model = str(client?.model) || null;
  if (!client || typeof client.chat !== 'function') {
    return { results, llm_status: 'disabled', llm_answer: null, llm_error: { code: 'LLM_DISABLED', message: 'LLM-клиент не настроен' }, llm_latency_ms: 0, llm_model: model };
  }
  const lines = buildAssistContext(results);
  if (!lines.length) return { results, llm_status: 'skipped', llm_answer: null, llm_error: null, llm_latency_ms: 0, llm_model: model };
  const ownBudget = budget ? null : createSearchDeadlineBudget(timeoutMs, signal);
  const active = budget || ownBudget;
  const startedAt = Date.now();
  const fallback = (err) => ({
    results, llm_status: 'fallback', llm_answer: null, llm_error: classifyLlmError(err),
    llm_latency_ms: elapsed(startedAt), llm_model: model,
  });
  try {
    const remaining = active.remainingMs();
    if (remaining <= 20 || active.signal.aborted) throw new Error('SEARCH_BUDGET_EXHAUSTED');
    const reply = await client.chat({
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: `Запрос: ${str(query)}\nФрагменты:\n${lines.join('\n')}` },
      ],
      temperature: 0.2, maxTokens: 900, reasoningEffort, signal: active.signal, timeoutMs: remaining,
    });
    const assist = parseAssist(reply.content);
    if (assist.error) return { ...fallback(Object.assign(new Error(assist.error.message), { code: 'LLM_PARSE' })) };
    if (!assist.answer) return { ...fallback(Object.assign(new Error('Пустой ответ'), { code: 'LLM_EMPTY' })) };
    return {
      results, llm_status: 'ok', llm_answer: assist.answer, llm_error: null,
      llm_latency_ms: elapsed(startedAt), llm_model: str(reply.model) || model,
      expanded_query: assist.expanded_query, key_post_ids: assist.key_post_ids,
      ...(assist.note ? { llm_note: assist.note } : {}),
    };
  } catch (err) {
    return fallback(err);
  } finally {
    if (ownBudget) ownBudget.cleanup();
  }
}

// Предварительное расширение запроса (короткий вызов, под-таймаут 6 с); сбой не фатален.
async function expandQuery({ query, client, budget, reasoningEffort }) {
  const remaining = Math.min(EXPAND_TIMEOUT_MS, budget.remainingMs());
  if (remaining <= 300 || budget.signal.aborted) return null;
  try {
    const reply = await client.chat({
      messages: [
        { role: 'system', content: 'Ты помогаешь искать по чатам. Верни строго JSON: {"expanded_query":"короткий альтернативный запрос (синонимы, транслитерация)"}.' },
        { role: 'user', content: `Запрос: ${str(query)}` },
      ],
      temperature: 0.2, maxTokens: 120, reasoningEffort, signal: budget.signal, timeoutMs: remaining,
    });
    const parsed = parseAssist(reply.content);
    const expanded = parsed.error ? '' : str(parsed.expanded_query).trim();
    return expanded && expanded.toLowerCase() !== str(query).trim().toLowerCase() ? expanded : null;
  } catch { return null; }
}

function mergeExpanded(base, extra) {
  const seen = new Set(base.flatMap((g) => (g.matches || []).map((m) => m.post_id)));
  const merged = [...base];
  for (const g of extra?.groups || []) {
    const fresh = (g.matches || []).filter((m) => !seen.has(m.post_id)).map((m) => ({ ...m, match_kind: 'expanded' }));
    if (!fresh.length) continue;
    fresh.forEach((m) => seen.add(m.post_id));
    const same = merged.find((x) => x.thread_id === g.thread_id);
    if (same) { same.matches = [...same.matches, ...fresh]; same.matches_count = same.matches.length; } else merged.push({ ...g, matches: fresh, matches_count: fresh.length });
  }
  return merged;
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
    return { ...searchResult, llm_status: 'disabled', llm_answer: null, llm_error: { code: 'LLM_DISABLED', message: 'LLM-клиент не настроен' }, llm_fast_mode: effectiveFast, llm_latency_ms: 0 };
  }
  const budget = createSearchDeadlineBudget(timeoutMs, signal);
  const t0 = Date.now();
  try {
    let groups = baseGroups;
    let expanded = null;
    // Расширение при малом числе хитов разрешено и в быстром режиме (общий дедлайн на оба вызова).
    if (countHits(groups) < EXPAND_MIN_HITS && typeof searchFn === 'function') {
      expanded = await expandQuery({ query, client, budget, reasoningEffort });
      if (expanded && !budget.signal.aborted) {
        try { groups = mergeExpanded(groups, searchFn(db, expanded, { limit: 15, channelId, signal: budget.signal })); } catch { expanded = null; }
      }
    }
    const res = await assistSearch({ query, results: groups, client, reasoningEffort, budget });
    return {
      ...searchResult,
      total: Math.max(num(searchResult?.total), countHits(groups)),
      groups: res.results,
      llm_status: res.llm_status,
      llm_answer: res.llm_answer || null,
      llm_error: res.llm_error || null,
      llm_model: res.llm_model || null,
      ...(res.llm_note ? { llm_note: res.llm_note } : {}),
      expanded_query: expanded || res.expanded_query || null,
      llm_fast_mode: effectiveFast,
      llm_latency_ms: elapsed(t0),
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
