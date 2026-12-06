import { useEffect, useState } from 'react';
import type { SearchLlmError, SearchLlmMode } from '../api/searchTypes';
import { llmReasonText } from '../lib/searchCardFormat';
import { CompactMarkdown } from './feed/CompactMarkdown';
import '../styles/search-llm.css';

export type SearchLlmStatus = 'off' | 'loading' | 'ok' | 'semantic_only' | 'fallback' | 'disabled' | 'skipped';

/** Состояние LLM-ассистента поиска, независимое от FTS-результатов. */
export interface SearchLlmInfo {
  status: SearchLlmStatus;
  answer?: string | null;
  error?: SearchLlmError | null;
  expandedQuery?: string | null;
  model?: string | null;
  latencyMs?: number | null;
  /** UX-v19: retrieval — выдача отобрана LLM из БД; запросы плана и счётчики для шапки. */
  mode?: SearchLlmMode;
  queries?: string[];
  candidatesCount?: number | null;
  selectedCount?: number | null;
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

const isRetrieval = (info: SearchLlmInfo): boolean => info.status === 'ok' && info.mode === 'retrieval' && (info.selectedCount ?? 0) > 0;

/** Бейдж шапки: «LLM-поиск по базе · отобрано N из M» (M — число кандидатов из БД, если известно). */
function retrievalBadge(info: SearchLlmInfo): string {
  const selected = info.selectedCount ?? 0;
  const total = info.candidatesCount ?? 0;
  return `LLM-поиск по базе · отобрано ${selected}${total >= selected && total > 0 ? ` из ${total}` : ''}`;
}

function warningText(info: SearchLlmInfo): string {
  if (info.error?.code === 'LLM_EMPTY_SELECTION') {
    return 'LLM не нашла подходящих сообщений в базе. Показаны результаты полнотекстового поиска.';
  }
  return `LLM-ассистент недоступен: ${llmReasonText(info.error?.code, info.error?.message)}. Показаны результаты полнотекстового поиска.`;
}

/** Панель над результатами: спиннер, ответ в Markdown либо честная причина недоступности. Не блокирует FTS; без кнопок. */
export default function SearchLlmPanel({ info, pendingInput = false }: { info: SearchLlmInfo; pendingInput?: boolean }) {
  const seconds = useElapsedSeconds(info.status === 'loading');
  if (info.status === 'loading') {
    return (
      <div className="search-llm search-llm--loading" role="status" aria-live="polite" data-testid="search-llm-loading">
        <span className="search-llm__spinner" aria-hidden="true" />
        LLM-ассистент анализирует… {seconds} с
      </div>
    );
  }
  // UX-v20: запрос набран, LLM ещё не запущен — ненавязчивая подсказка вместо спиннера (без кнопок).
  if (pendingInput) {
    return (
      <p className="search-llm__waiting muted-text" aria-live="polite" data-testid="search-llm-waiting">
        Ожидаю окончания ввода… Нажмите Enter для запуска LLM сразу
      </p>
    );
  }
  const retrieval = isRetrieval(info);
  if (info.status === 'ok' && (info.answer || retrieval)) {
    const queries = retrieval ? (info.queries ?? []) : [];
    return (
      <section className="search-llm search-llm--ok" data-testid="search-llm-answer" aria-label="Ответ LLM-ассистента">
        <header className="search-llm__head">
          <strong className="search-llm__title">LLM-ассистент</strong>
          <span className="search-llm__badge" data-testid="search-llm-status">Готово</span>
          {retrieval && (
            <span className="search-llm__badge search-llm__badge--retrieval" data-testid="search-llm-retrieval-badge">{retrievalBadge(info)}</span>
          )}
          {info.model && <span className="search-llm__badge" data-testid="search-llm-model">{info.model}</span>}
          {!retrieval && info.expandedQuery && (
            <span className="search-llm__badge search-llm__badge--expanded" data-testid="search-llm-expanded">
              расширен: «{info.expandedQuery}»
            </span>
          )}
        </header>
        {queries.length > 0 && (
          <ul className="search-llm__chips" data-testid="search-llm-queries" aria-label="Запросы LLM к базе">
            {queries.map((q) => <li key={q} className="search-llm__chip">{q}</li>)}
          </ul>
        )}
        {info.answer && <div className="search-llm__body"><CompactMarkdown text={info.answer} interactive={false} /></div>}
      </section>
    );
  }
  if (info.status === 'semantic_only') {
    return (
      <div className="search-llm search-llm--warn" role="note" data-testid="search-llm-status">
        Показаны семантические и полнотекстовые совпадения
      </div>
    );
  }
  if (info.status === 'fallback' || info.status === 'disabled') {
    return (
      <div className="search-llm search-llm--warn" role="note" data-testid="search-llm-warning">
        {warningText(info)}
      </div>
    );
  }
  return null;
}
