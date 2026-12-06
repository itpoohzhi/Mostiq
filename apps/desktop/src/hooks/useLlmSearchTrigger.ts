import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeSearchQuery, searchQueryKey } from '../lib/searchQueryKey';

/** Фаза 1 (FTS, llm=0): быстрый дебаунс; минимальная длина — 2 символа. */
export const FTS_DEBOUNCE_MS = 225;
export const FTS_MIN_LENGTH = 2;
/** Фаза 2 (LLM, llm=1): пауза в наборе, после которой LLM стартует сам; Enter запускает сразу. */
export const LLM_IDLE_MS = 1100;
export const LLM_MIN_LENGTH = 3;

/** Запрос к LLM: `nonce` отличает повторный запуск того же текста (повтор после ошибки). */
export interface LlmSearchRequest {
  query: string;
  key: string;
  nonce: number;
}

interface Options {
  query: string;
  /** searchLlm && llmAvailable. */
  enabled: boolean;
}

/**
 * Умный триггер LLM-поиска: LLM стартует только когда включён и доступен, нормализованный запрос ≥ 3 символов,
 * нет IME-композиции и ключ запроса отличается от уже запущенного — по Enter (сразу) или после LLM_IDLE_MS тишины.
 * Лишние/хвостовые пробелы ключ не меняют, поэтому LLM на них не перезапускается.
 */
export function useLlmSearchTrigger({ query, enabled }: Options) {
  const normalized = normalizeSearchQuery(query);
  const key = searchQueryKey(query);
  const eligible = enabled && normalized.length >= LLM_MIN_LENGTH;
  const [request, setRequest] = useState<LlmSearchRequest | null>(null);
  const [composing, setComposingState] = useState(false);
  const nonceRef = useRef(0);
  const failedRef = useRef(false);
  const latest = useRef({ eligible, key, normalized, request });
  latest.current = { eligible, key, normalized, request };

  const fire = useCallback(() => {
    const cur = latest.current;
    if (!cur.eligible || (cur.request?.key === cur.key && !failedRef.current)) return;
    failedRef.current = false;
    nonceRef.current += 1;
    setRequest({ query: cur.normalized, key: cur.key, nonce: nonceRef.current });
  }, []);

  // Запрос устарел (текст изменился) или LLM выключен/недоступен: сбрасываем — это отменяет in-flight запрос.
  useEffect(() => {
    if (!enabled || (request && request.key !== key)) { setRequest(null); failedRef.current = false; }
  }, [enabled, key, request]);

  // Idle-пауза: таймер перезапускается на каждое изменение ключа/композиции; во время IME-композиции не идёт.
  // Автоповтор после ошибки исключён (только явный Enter), иначе устойчивый сбой LLM зациклил бы запросы.
  const alreadyRunning = request?.key === key;
  useEffect(() => {
    if (!eligible || composing || alreadyRunning) return undefined;
    const timer = setTimeout(fire, LLM_IDLE_MS);
    return () => clearTimeout(timer);
  }, [eligible, composing, alreadyRunning, key, fire]);

  const setComposing = useCallback((value: boolean) => setComposingState(value), []);
  const submitSearchNow = useCallback(() => { if (!composing) fire(); }, [composing, fire]);
  const markFailed = useCallback(() => { failedRef.current = true; }, []);

  return {
    llmRequest: request,
    /** LLM включён, запрос достаточно длинный, но ещё не запущен: ждём конца ввода или Enter. */
    llmPendingInput: eligible && request?.key !== key,
    submitSearchNow,
    setComposing,
    markFailed,
  };
}
