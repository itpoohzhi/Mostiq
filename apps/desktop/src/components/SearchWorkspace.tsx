import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { SearchHit } from '../api';
import type { SearchHitExtra } from '../api/search';
import { useLlmAvailability } from '../hooks/useLlmAvailability';
import { formatLlmReason } from '../lib/statusLabels';
import SearchLlmPanel, { type SearchLlmInfo } from './SearchLlmPanel';
import SearchResultCard from './SearchResultCard';

export type SearchHitItem = SearchHit & SearchHitExtra & {
  visited?: boolean;
  is_visited?: boolean;
  post_id?: string;
  matched_by?: Array<'fts' | 'vector'>;
  rrf_score?: number;
};

interface Props {
  query: string;
  llmAssist: boolean;
  llmAvailable?: boolean;
  llmStatusReason?: string | null;
  fastMode?: boolean;
  latencyMs?: number | null;
  hits: SearchHitItem[];
  llmAnswer: string | null;
  /** Состояние ассистента (UX-v18): спиннер, ответ, причина недоступности. Без него — режим «только llmAnswer». */
  llm?: SearchLlmInfo;
  visitedIds: Record<string, boolean>;
  loading: boolean;
  error: string | null;
  focusSignal: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onLlmAssistChange: (value: boolean) => void;
  onSelectHit: (hit: SearchHitItem) => void;
  /** UX-v20: LLM включён, запрос набран, но ещё не запущен — ждём конца ввода или Enter. */
  llmPendingInput?: boolean;
  /** Enter (не во время IME-композиции): запустить LLM-поиск немедленно. */
  onSubmitSearch?: () => void;
  /** compositionstart/compositionend: во время IME-ввода LLM не стартует. */
  onCompositionChange?: (composing: boolean) => void;
}

/** Группировка хитов по треду; порядок первого появления сохраняется. */
export function groupHits(hits: SearchHitItem[]) {
  const map = new Map<string, { title: string; hits: SearchHitItem[] }>();
  for (const hit of hits) {
    const entry = map.get(hit.thread_id) ?? { title: hit.thread_title, hits: [] };
    entry.hits.push(hit);
    map.set(hit.thread_id, entry);
  }
  return [...map.entries()];
}

/** Хук доступности подключается только если App не передал llmAvailable (одна подписка на SSE, а не две). */
function WithOwnAvailability(props: Props) {
  const availability = useLlmAvailability();
  return (
    <SearchWorkspaceView
      {...props}
      llmAvailable={availability.llmAvailable}
      llmStatusReason={props.llmStatusReason !== undefined ? props.llmStatusReason : availability.llmStatusReason}
    />
  );
}

export default function SearchWorkspace(props: Props) {
  return props.llmAvailable === undefined ? <WithOwnAvailability {...props} /> : <SearchWorkspaceView {...props} />;
}

function SearchWorkspaceView({
  query, llmAssist, llmAvailable, llmStatusReason, fastMode = false, latencyMs = null, hits, llmAnswer, llm, visitedIds,
  loading, error, focusSignal, inputRef, onQueryChange, onLlmAssistChange, onSelectHit,
  llmPendingInput = false, onSubmitSearch, onCompositionChange,
}: Props) {
  const localRef = useRef<HTMLInputElement | null>(null);
  const resolvedRef = inputRef ?? localRef;
  const llmDisabled = !llmAvailable;
  // Причина — всегда человекочитаемая (formatLlmReason), сырой код вроде LLM_TOKEN_MISSING в UI не попадает.
  const llmTitle = llmDisabled ? formatLlmReason(llmStatusReason, 'LLM недоступен — ассистент поиска отключён') : undefined;
  const llmInfo: SearchLlmInfo = llm ?? { status: llmAnswer ? 'ok' : 'off', answer: llmAnswer };

  useEffect(() => {
    if (focusSignal > 0) resolvedRef.current?.focus();
  }, [focusSignal, resolvedRef]);

  const groups = useMemo(() => groupHits(hits), [hits]);
  const ready = query.trim().length >= 2;

  return (
    <section className="search-workspace" data-testid="search-workspace" aria-label="Поиск по тредам">
      <div className="search-controls">
        <input
          ref={resolvedRef}
          className="search-input"
          data-testid="center-search-input"
          aria-label="Поисковый запрос"
          placeholder="Поиск FTS5 по тредам и сообщениям (⌘K)…"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229 || !onSubmitSearch) return;
            event.preventDefault();
            onSubmitSearch();
          }}
          onCompositionStart={() => onCompositionChange?.(true)}
          onCompositionEnd={() => onCompositionChange?.(false)}
        />
        <label className="field-inline" title={llmTitle}>
          <input
            type="checkbox"
            data-testid="center-search-llm"
            aria-label="LLM-ассистент поиска"
            checked={llmDisabled ? false : llmAssist}
            disabled={llmDisabled}
            title={llmTitle}
            onChange={(event) => onLlmAssistChange(event.target.checked)}
          />
          LLM-ассистент
        </label>
        {llmAssist && !llmDisabled && fastMode && (
          <span className="badge search-fast-badge" data-testid="search-fast-badge">Быстрый режим</span>
        )}
        {latencyMs != null && (
          <span className="muted-text tabular-nums" data-testid="search-latency-badge">{latencyMs} мс</span>
        )}
      </div>
      {error && (
        <div role="alert" className="empty-card error">
          <p>Не удалось выполнить поиск: {error}</p>
          <p className="empty-hint">Убедитесь, что ядро запущено, и повторите запрос.</p>
        </div>
      )}
      {loading && <p className="muted-text">Ищу…</p>}
      {!ready && <p className="muted-text">Введите минимум 2 символа для поиска по тредам</p>}
      {ready && !loading && !error && groups.length === 0 && (
        <div className="empty-card">
          <p className="empty">Совпадений не найдено. Уточните запрос или отключите фильтр.</p>
        </div>
      )}
      {ready && (!llmDisabled || llmInfo.status === 'semantic_only') && <SearchLlmPanel info={llmInfo} pendingInput={llmPendingInput} />}
      <div className="search-results">
        {groups.map(([threadId, group]) => (
          <SearchResultCard
            key={threadId}
            threadId={threadId}
            title={group.title}
            hits={group.hits}
            visitedIds={visitedIds}
            onSelectHit={onSelectHit}
          />
        ))}
      </div>
    </section>
  );
}
