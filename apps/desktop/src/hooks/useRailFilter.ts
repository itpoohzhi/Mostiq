import { useCallback, useState, type KeyboardEvent } from 'react';

export interface UseRailFilterResult {
  query: string;
  setQuery: (next: string) => void;
  clear: () => void;
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
}

/** Локальное состояние фильтра для активного уровня левого меню (с очисткой по Escape). */
export function useRailFilter(): UseRailFilterResult {
  const [query, setQuery] = useState('');
  const clear = useCallback(() => setQuery(''), []);
  const onKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape' && query.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setQuery('');
    }
  }, [query]);
  return { query, setQuery, clear, onKeyDown };
}
