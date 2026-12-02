import { useEffect, useMemo, useRef, type RefObject } from 'react';
import type { SearchHit } from '../api';
import { useLlmAvailability } from '../hooks/useLlmAvailability';
import { displayThreadTitle } from '../lib/displayLabel';

export type SearchHitItem = SearchHit & {
  visited?: boolean;
  is_visited?: boolean;
  post_id?: string;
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
  visitedIds: Record<string, boolean>;
  loading: boolean;
  error: string | null;
  focusSignal: number;
  inputRef?: RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onLlmAssistChange: (value: boolean) => void;
  onSelectHit: (hit: SearchHitItem) => void;
}

function groupHits(hits: SearchHitItem[]) {
  const map = new Map<string, { title: string; hits: SearchHitItem[] }>();
  for (const hit of hits) {
    const entry = map.get(hit.thread_id) ?? { title: hit.thread_title, hits: [] };
    entry.hits.push(hit);
    map.set(hit.thread_id, entry);
  }
  return [...map.entries()];
}

export default function SearchWorkspace({
  query, llmAssist, llmAvailable, llmStatusReason, fastMode = false, latencyMs = null, hits, llmAnswer, visitedIds,
  loading, error, focusSignal, inputRef, onQueryChange, onLlmAssistChange, onSelectHit,
}: Props) {
  const localRef = useRef<HTMLInputElement | null>(null);
  const resolvedRef = inputRef ?? localRef;
  const availability = useLlmAvailability();
  const resolvedLlmAvailable = llmAvailable ?? availability.llmAvailable;
  const resolvedLlmReason = llmStatusReason !== undefined ? llmStatusReason : availability.llmStatusReason;
  const llmDisabled = !resolvedLlmAvailable;
  const llmTitle = llmDisabled
    ? (resolvedLlmReason || 'LLM недоступен — ассистент поиска отключён')
    : undefined;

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
        />
        <label className="field-inline" title={llmTitle}>
          <input
            type="checkbox"
            data-testid="center-search-llm"
            aria-label="LLM-ассистент поиска"
            checked={llmAssist}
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
      {llmAnswer && (
        <div className="search-llm-answer" data-testid="search-llm-answer">
          {llmAnswer}
        </div>
      )}
      <div className="search-results">
        {groups.map(([threadId, group]) => (
          <section className="search-group" data-testid="search-group" key={threadId}>
            <h3>{displayThreadTitle({ title: group.title })}</h3>
            <ul>
              {group.hits.map((hit) => {
                const visited = Boolean(visitedIds[hit.message_id] || hit.visited || hit.is_visited);
                return (
                  <li key={hit.message_id}>
                    <button
                      type="button"
                      className={visited ? 'search-hit is-visited' : 'search-hit'}
                      data-testid={`search-hit-${hit.message_id}`}
                      onClick={() => onSelectHit(hit)}
                    >
                      <span>{hit.snippet}</span>
                      {visited && <span className="visited-badge" data-testid="visited-badge">Просмотрено</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}
