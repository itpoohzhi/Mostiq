import { useEffect, useState } from 'react';
import type { SearchLlmError } from '../api/search';
import { llmReasonText } from '../lib/searchCardFormat';
import { CompactMarkdown } from './feed/CompactMarkdown';
import '../styles/search-llm.css';

export type SearchLlmStatus = 'off' | 'loading' | 'ok' | 'fallback' | 'disabled' | 'skipped';

/** Состояние LLM-ассистента поиска, независимое от FTS-результатов. */
export interface SearchLlmInfo {
  status: SearchLlmStatus;
  answer?: string | null;
  error?: SearchLlmError | null;
  expandedQuery?: string | null;
  model?: string | null;
  latencyMs?: number | null;
}

export const SEARCH_LLM_OFF: SearchLlmInfo = { status: 'off' };

function useElapsedSeconds(active: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!active) { setSeconds(0); return undefined; }
    const timer = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return seconds;
}

/** Панель над результатами: спиннер, ответ в Markdown либо честная причина недоступности. Не блокирует FTS. */
export default function SearchLlmPanel({ info }: { info: SearchLlmInfo }) {
  const seconds = useElapsedSeconds(info.status === 'loading');
  if (info.status === 'loading') {
    return (
      <div className="search-llm search-llm--loading" role="status" aria-live="polite" data-testid="search-llm-loading">
        <span className="search-llm__spinner" aria-hidden="true" />
        LLM-ассистент анализирует… {seconds} с
      </div>
    );
  }
  if (info.status === 'ok' && info.answer) {
    return (
      <section className="search-llm search-llm--ok" data-testid="search-llm-answer" aria-label="Ответ LLM-ассистента">
        <header className="search-llm__head">
          <strong className="search-llm__title">LLM-ассистент</strong>
          {info.model && <span className="search-llm__badge" data-testid="search-llm-model">{info.model}</span>}
          {info.expandedQuery && (
            <span className="search-llm__badge search-llm__badge--expanded" data-testid="search-llm-expanded">
              расширен: «{info.expandedQuery}»
            </span>
          )}
        </header>
        <div className="search-llm__body"><CompactMarkdown text={info.answer} interactive={false} /></div>
      </section>
    );
  }
  if (info.status === 'fallback' || info.status === 'disabled') {
    return (
      <div className="search-llm search-llm--warn" role="note" data-testid="search-llm-warning">
        LLM-ассистент недоступен: {llmReasonText(info.error?.code, info.error?.message)}. Показаны результаты полнотекстового поиска.
      </div>
    );
  }
  return null;
}
