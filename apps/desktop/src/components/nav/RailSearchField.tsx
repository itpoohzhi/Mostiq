import type { KeyboardEvent } from 'react';
import { SearchIcon, XIcon } from '../iconsExtra';

export interface RailSearchFieldProps {
  query: string;
  placeholder?: string;
  ariaLabel?: string;
  matchedCount: number;
  totalCount: number;
  onChange: (next: string) => void;
  onClear: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
}

/** Встроенная строка быстрого фильтра по текущему уровню бокового меню (REQ-03). */
export function RailSearchField({
  query,
  placeholder = 'Найти канал…',
  ariaLabel = 'Найти канал',
  matchedCount,
  totalCount,
  onChange,
  onClear,
  onKeyDown,
}: RailSearchFieldProps) {
  const hasQuery = query.trim().length > 0;
  return (
    <div className="rail-search-wrap" data-testid="rail-search">
      <div className="rail-search-box">
        <span className="rail-search-icon" aria-hidden="true">
          <SearchIcon size={13} />
        </span>
        <input
          type="search"
          role="searchbox"
          className="rail-search-input"
          data-testid="rail-search-input"
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={query}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
        />
        {hasQuery && (
          <button
            type="button"
            className="rail-search-clear"
            data-testid="rail-search-clear"
            aria-label="Очистить фильтр"
            onClick={onClear}
          >
            <XIcon size={12} aria-hidden />
          </button>
        )}
      </div>
      {hasQuery && (
        <div className="rail-search-meta" data-testid="rail-search-counter">
          <span>{`Найдено ${matchedCount} из ${totalCount}`}</span>
        </div>
      )}
    </div>
  );
}
