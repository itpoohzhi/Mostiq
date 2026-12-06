// UX-v19 REQ-07, стадия 1: LLM строит 3–5 дополняющих поисковых запросов (RU/EN, стемы, аббревиатуры, транслит).
import { str } from './util.js';

export const MAX_PLAN_QUERIES = 5;
const MAX_QUERY_CHARS = 80;
const PLAN_TIMEOUT_MS = 8000;

const PLAN_PROMPT = [
  'Ты планировщик поиска Mostiq по локальной базе корпоративных чатов (SQLite FTS).',
  'По запросу пользователя предложи 3–5 ДОПОЛНЯЮЩИХ коротких поисковых запросов (1–3 слова):',
  'синонимы RU/EN, основы слов (морфология), аббревиатуры, транслитерация. Не повторяй исходный запрос.',
  'Ответ строго JSON без пояснений: {"queries":["…","…","…"]}.',
].join('\n');

function tryJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

export function extractJson(content) {
  const text = str(content).replace(/```[a-z]*/gi, '').trim();
  const direct = tryJson(text);
  if (direct && typeof direct === 'object') return direct;
  const open = text.indexOf('{');
  const close = text.lastIndexOf('}');
  if (open >= 0 && close > open) {
    const value = tryJson(text.slice(open, close + 1));
    if (value && typeof value === 'object') return value;
  }
  const a = text.indexOf('[');
  const b = text.lastIndexOf(']');
  return a >= 0 && b > a ? tryJson(text.slice(a, b + 1)) : null;
}

/** Чистит список: строки 2–80 символов, без дублей (регистронезависимо) и без исходного запроса, максимум 5. */
export function normalizeQueries(list, query) {
  const own = str(query).trim().toLowerCase();
  const seen = new Set([own]);
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const text = str(item).replace(/\s+/g, ' ').trim();
    const key = text.toLowerCase();
    if ([...text].length < 2 || text.length > MAX_QUERY_CHARS || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= MAX_PLAN_QUERIES) break;
  }
  return out;
}

/** Разбор ответа стадии 1: {queries}, голый массив или мусор → пустой план (структурность определяет флаг). */
export function parsePlan(content, query) {
  const value = extractJson(content);
  const raw = Array.isArray(value) ? value : value?.queries;
  return { queries: normalizeQueries(raw, query), structured: Array.isArray(raw) };
}

/** Вызов LLM стадии 1. Ошибки клиента пробрасываются (классифицирует вызывающий). */
export async function planQueries({ client, query, budget, reasoningEffort = null }) {
  const remaining = Math.min(PLAN_TIMEOUT_MS, budget.remainingMs());
  if (remaining <= 20 || budget.signal.aborted) throw new Error('SEARCH_BUDGET_EXHAUSTED');
  const reply = await client.chat({
    messages: [
      { role: 'system', content: PLAN_PROMPT },
      { role: 'user', content: `Запрос: ${str(query).trim()}` },
    ],
    temperature: 0.2, maxTokens: 260, reasoningEffort, signal: budget.signal, timeoutMs: remaining,
  });
  return { ...parsePlan(reply?.content, query), model: str(reply?.model) || null };
}
