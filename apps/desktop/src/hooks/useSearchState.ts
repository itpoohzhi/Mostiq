import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getBridge } from '../api';
import { fetchLlmSettings } from '../api/settings';
import type { SearchMessagesResult } from '../api/search';
import type { SearchLlmInfo } from '../components/SearchLlmPanel';
import type { SearchHitItem } from '../components/SearchWorkspace';
import { normalizeSearchQuery } from '../lib/searchQueryKey';
import { FTS_DEBOUNCE_MS, FTS_MIN_LENGTH, useLlmSearchTrigger } from './useLlmSearchTrigger';

type ApiDynamic = Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>;
type SearchFn = (q: string, o: { llm: boolean; signal?: AbortSignal }) => Promise<SearchMessagesResult>;

export const SEARCH_LLM_STORAGE_KEY = 'mostiq.search.llm';
const LLM_CLIENT_TIMEOUT_MS = 35_000;
const OFF: SearchLlmInfo = { status: 'off' };

const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';
const searchFn = (): SearchFn => (((api as unknown as ApiDynamic).search ?? api.search) as unknown) as SearchFn;

/** Локальный выбор пользователя приоритетнее настроек; null — выбор ещё не делался. */
function readStoredLlm(): boolean | null {
  try {
    if (typeof window === 'undefined' || typeof window?.localStorage?.getItem !== 'function') return null;
    const raw = window.localStorage.getItem(SEARCH_LLM_STORAGE_KEY);
    return raw === '1' ? true : raw === '0' ? false : null;
  } catch { return null; }
}

/** Слияние: существующий порядок сохраняется, новые хиты (по message_id) добавляются в конец. */
export function mergeHits(base: SearchHitItem[], extra: SearchHitItem[]): SearchHitItem[] {
  const seen = new Set(base.map((h) => h.message_id));
  return [...base, ...extra.filter((h) => !seen.has(h.message_id))];
}

/** Ответ — реальный LLM-отбор из БД: режим retrieval и хотя бы один отобранный хит. */
export const isCurated = (data: SearchMessagesResult): boolean => data.llm_mode === 'retrieval' && (data.llm_selected_count ?? 0) > 0;

/**
 * Двухфазный поиск: быстрый FTS (llm=0, дебаунс 225 мс) рендерится сразу, LLM-ассистент (llm=1) стартует по Enter
 * либо после паузы в наборе (useLlmSearchTrigger) и дополняет ответ/расширенный запрос/хиты, не скрывая FTS-результаты.
 * `llmAvailable=false` полностью отключает фазу 2 (ни одного llm=1 запроса).
 */
export function useSearchState(onOpenSearch: (() => void) | undefined, onNavigateHit: (threadId: string, messageId: string) => void, llmAvailable = true) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchLlm, setLlmState] = useState<boolean>(() => readStoredLlm() ?? false);
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const [visitedIds, setVisitedIds] = useState<Record<string, boolean>>({});
  const [fts, setFts] = useState<{ hits: SearchHitItem[]; loading: boolean; error: string | null }>({ hits: [], loading: false, error: null });
  const [extraHits, setExtraHits] = useState<SearchHitItem[]>([]);
  /** Выдача, отобранная LLM из БД (llm_mode=retrieval): при наличии заменяет FTS-хиты и счётчик. */
  const [curated, setCurated] = useState<SearchHitItem[] | null>(null);
  const llmSeqRef = useRef(0);
  const [llm, setLlm] = useState<SearchLlmInfo & { fastMode: boolean }>({ ...OFF, fastMode: false });
  const userChoseRef = useRef(readStoredLlm() !== null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const onOpenRef = useRef(onOpenSearch); onOpenRef.current = onOpenSearch;

  const setSearchLlm = useCallback((value: boolean) => {
    userChoseRef.current = true;
    try { window.localStorage.setItem(SEARCH_LLM_STORAGE_KEY, value ? '1' : '0'); } catch { /* хранилище недоступно */ }
    setLlmState(value);
  }, []);

  // Начальное значение — search_assist_enabled из настроек, пока пользователь сам не переключал галочку.
  useEffect(() => {
    let alive = true;
    void fetchLlmSettings().then((s) => {
      const flag = (s as { search_assist_enabled?: boolean }).search_assist_enabled;
      if (alive && !userChoseRef.current && typeof flag === 'boolean') setLlmState(flag);
    }).catch(() => { /* настройки недоступны — остаётся значение по умолчанию */ });
    return () => { alive = false; };
  }, []);

  const openSearch = useCallback(() => { onOpenRef.current?.(); setSearchFocusSignal((n) => n + 1); searchInputRef.current?.focus(); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); } };
    window.addEventListener('keydown', onKey); return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);

  // Нормализованный запрос: хвостовые/лишние пробелы (вне кавычек) не перезапускают ни FTS, ни LLM.
  const normalizedQuery = normalizeSearchQuery(searchQuery);
  const trigger = useLlmSearchTrigger({ query: searchQuery, enabled: searchLlm && llmAvailable });
  const { llmRequest, markFailed } = trigger;

  // Фаза 1: FTS без LLM — результаты показываются сразу (дебаунс FTS_DEBOUNCE_MS, минимум FTS_MIN_LENGTH символов).
  useEffect(() => {
    if (normalizedQuery.length < FTS_MIN_LENGTH) { setFts({ hits: [], loading: false, error: null }); return undefined; }
    let alive = true;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    setFts((p) => ({ ...p, loading: true, error: null }));
    const timer = setTimeout(() => {
      searchFn()(normalizedQuery, { llm: false, signal: controller?.signal }).then((data) => {
        if (alive) setFts({ hits: (data.hits ?? []) as SearchHitItem[], loading: false, error: null });
      }).catch((err) => { if (alive && !isAbort(err)) setFts((p) => ({ ...p, loading: false, error: String(err) })); });
    }, FTS_DEBOUNCE_MS);
    return () => { alive = false; clearTimeout(timer); controller?.abort(); };
  }, [normalizedQuery]);

  // Фаза 2: LLM-поиск отдельным запросом по решению триггера (Enter / пауза ввода); смена запроса или тоггла
  // сбрасывает llmRequest — cleanup эффекта отменяет in-flight запрос по всей цепочке (fetch → IPC → Core → LLM).
  // retrieval с ≥ 1 отобранным хитом ЗАМЕНЯЕТ выдачу FTS; assist/fallback оставляют FTS (assist добавляет новые хиты).
  useEffect(() => {
    const seq = ++llmSeqRef.current;
    setExtraHits([]); setCurated(null);
    if (!llmRequest) { setLlm({ ...OFF, fastMode: false }); return undefined; }
    let alive = true;
    const current = () => alive && seq === llmSeqRef.current;
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    setLlm({ status: 'loading', fastMode: false });
    const abortTimer = setTimeout(() => controller?.abort(), LLM_CLIENT_TIMEOUT_MS);
    searchFn()(llmRequest.query, { llm: true, signal: controller?.signal }).then((data) => {
      if (!current()) return;
      const hits = (data.hits ?? []) as SearchHitItem[];
      if (isCurated(data) && hits.length > 0) { setCurated(hits); setExtraHits([]); } else { setCurated(null); setExtraHits(hits); }
      const status = (data.llm_status as SearchLlmInfo['status'] | undefined) ?? (data.llm_answer ? 'ok' : 'skipped');
      if (status === 'fallback' || status === 'disabled') markFailed();
      setLlm({ status, answer: data.llm_answer, error: data.llm_error ?? null, expandedQuery: data.expanded_query ?? null,
        model: data.llm_model ?? null, latencyMs: data.llm_latency_ms ?? null, fastMode: Boolean(data.llm_fast_mode),
        mode: data.llm_mode, queries: data.llm_queries ?? [], candidatesCount: data.llm_candidates_count ?? null,
        selectedCount: data.llm_selected_count ?? null });
    }).catch((err) => {
      if (!current()) return;
      markFailed();
      const timedOut = isAbort(err);
      setLlm({ status: 'fallback', fastMode: false, error: { code: timedOut ? 'LLM_TIMEOUT' : 'LLM_NETWORK', message: timedOut ? '' : String(err) } });
    }).finally(() => clearTimeout(abortTimer));
    return () => { alive = false; clearTimeout(abortTimer); controller?.abort(); };
  }, [llmRequest, markFailed]);

  const handleSelectHit = useCallback((hit: SearchHitItem) => {
    setVisitedIds((prev) => ({ ...prev, [hit.message_id]: true })); onNavigateHit(hit.thread_id, hit.message_id);
    const apiMap = api as unknown as ApiDynamic, payload = { query: normalizedQuery, message_id: hit.message_id, thread_id: hit.thread_id };
    const bridge = getBridge() as unknown as { request?: (m: string, p: string, b?: unknown) => Promise<unknown> };
    void (typeof apiMap.markSearchVisited === 'function' ? apiMap.markSearchVisited(payload) : bridge.request?.('POST', '/search/visited', payload))?.catch(() => {});
  }, [onNavigateHit, normalizedQuery]);

  const { fastMode, ...searchLlmInfo } = llm;
  const hits = curated ?? (extraHits.length ? mergeHits(fts.hits, extraHits) : fts.hits);
  return {
    llmPendingInput: trigger.llmPendingInput, submitSearchNow: trigger.submitSearchNow, setComposing: trigger.setComposing,
    searchQuery, setSearchQuery, searchLlm, setSearchLlm, searchHits: hits, searchTotalHits: hits.length, searchCurated: curated !== null, searchLlmAnswer: searchLlmInfo.answer ?? null,
    searchLlmInfo, searchFastMode: fastMode, searchLatencyMs: searchLlmInfo.latencyMs ?? null, visitedIds,
    searchLoading: fts.loading, searchError: fts.error, searchFocusSignal, searchInputRef, openSearch, handleSelectHit,
  };
}
