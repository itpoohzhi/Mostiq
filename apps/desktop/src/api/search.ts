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
): Promise<{ hits: SearchHit[]; llm_answer: string | null; llm_status?: string }> {
  const params = new URLSearchParams({ q });
  if (options.limit != null) params.set('limit', String(options.limit));
  if (options.llm != null) params.set('llm', options.llm ? '1' : '0');

  const raw = await apiFetch<unknown>(`/search?${params.toString()}`);
  const record = (raw ?? {}) as Record<string, unknown>;
  const llm_answer = typeof record.llm_answer === 'string' ? record.llm_answer : null;
  const llm_status = typeof record.llm_status === 'string' ? record.llm_status : undefined;
  const direct = list<SearchHit>(raw, ['hits', 'results', 'items']);
  if (direct.length && (direct[0].message_id || direct[0].snippet)) return { hits: direct, llm_answer, llm_status };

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

  return { hits, llm_answer, llm_status };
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
