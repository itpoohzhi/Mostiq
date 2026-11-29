import { apiFetch } from './client';
import type { SearchHit, SearchVisited } from './types';

function list<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const record = (payload ?? {}) as Record<string, unknown>;
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as T[];
  }
  return [];
}

export async function searchMessages(
  q: string,
  options: { limit?: number; llm?: boolean } = {},
): Promise<{ hits: SearchHit[] }> {
  const params = new URLSearchParams({ q });
  if (options.limit != null) params.set('limit', String(options.limit));
  if (options.llm != null) params.set('llm', String(options.llm));

  const raw = await apiFetch<unknown>(`/search?${params.toString()}`);
  const direct = list<SearchHit>(raw, ['hits', 'results', 'items']);
  if (direct.length) return { hits: direct };

  const record = (raw ?? {}) as Record<string, unknown>;
  const hits: SearchHit[] = [];

  if (Array.isArray(record.groups)) {
    for (const group of record.groups as Array<Record<string, unknown>>) {
      const matches = Array.isArray(group.matches)
        ? group.matches as Array<Record<string, unknown>>
        : [];

      for (const match of matches) {
        hits.push({
          thread_id: String(group.thread_id ?? ''),
          thread_title: String(group.title ?? group.thread_id ?? ''),
          message_id: String(match.post_id ?? match.id ?? hits.length),
          snippet: String(match.message ?? match.snippet ?? ''),
          ts: Number(match.create_at ?? match.ts ?? 0),
          author: match.author ? String(match.author) : String(match.user_id ?? ''),
          visited: (match.visited as SearchHit['visited']) ?? null,
        });
      }
    }
  }

  return { hits };
}

export function markSearchVisited(
  payload: Record<string, unknown>,
): Promise<unknown> {
  return apiFetch('/search/visited', { method: 'POST', body: payload });
}

export async function fetchSearchVisited(): Promise<{ visited: SearchVisited[] }> {
  const raw = await apiFetch<unknown>('/search/visited');
  return { visited: list<SearchVisited>(raw, ['visited', 'items']) };
}

export function clearSearchVisited(): Promise<unknown> {
  return apiFetch('/search/visited', { method: 'DELETE' });
}
