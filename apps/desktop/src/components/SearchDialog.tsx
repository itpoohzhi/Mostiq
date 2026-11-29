import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type SearchHit } from '../api';

interface Props {
  open: boolean;
  onClose: () => void;
  onOpenThread: (threadId: string) => void;
}

function groupHits(hits: SearchHit[]) {
  const map = new Map<string, { title: string; hits: SearchHit[] }>();
  for (const hit of hits) {
    const entry = map.get(hit.thread_id) ?? { title: hit.thread_title, hits: [] };
    entry.hits.push(hit);
    map.set(hit.thread_id, entry);
  }
  return [...map.entries()];
}

// Cmd+K: мгновенный поиск с группировкой по тредам (debounce 120 мс).
export default function SearchDialog({ open, onClose, onOpenThread }: Props) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || query.trim().length < 2) {
      setHits([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      api.search(query.trim())
        .then((result) => { if (alive) { setHits(result.hits); setError(null); } })
        .catch((err) => { if (alive) setError(String(err)); });
    }, 120);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, open]);

  const groups = useMemo(() => groupHits(hits), [hits]);
  if (!open) return null;

  return (
    <div className="modal-overlay" role="presentation" onClick={onClose}>
      <div
        className="modal search-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Поиск по тредам"
        onClick={(event) => event.stopPropagation()}
      >
        <input
          ref={inputRef}
          className="search-input"
          aria-label="Поисковый запрос"
          placeholder="Поиск по тредам… (Esc — закрыть)"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {error && <p role="alert" className="error">{error}</p>}
        {query.trim().length < 2 && <p className="muted-text">Введите минимум 2 символа</p>}
        {query.trim().length >= 2 && groups.length === 0 && <p className="empty">Ничего не найдено</p>}
        <div className="search-results">
          {groups.map(([threadId, group]) => (
            <section className="search-group" data-testid="search-group" key={threadId}>
              <h3>{group.title}</h3>
              <ul>
                {group.hits.map((hit) => (
                  <li key={hit.message_id}>
                    <button type="button" onClick={() => onOpenThread(threadId)}>
                      {hit.snippet}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
