import { apiFetch } from './client';
import type { SearchHit, SearchVisited } from './types';
import type { SearchHitExtra, SearchLlmError, SearchLlmMode, SearchMessagesResult } from './searchTypes';
import { isRawTechnicalId } from '../lib/displayLabel';

function list<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const record = (payload ?? {}) as Record<string, unknown>;
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as T[];
  }
  return [];
}

export type {
  SearchLlmError, SearchHitExtra, SearchMessagesResult, SearchHitV19, SearchResponseV19, SearchLlmMode,
} from './searchTypes';

type Rec = Record<string, unknown>;

function pickLlmError(value: unknown): SearchLlmError | null {
  const rec = (value ?? null) as Rec | null;
  if (!rec || typeof rec.code !== 'string') return null;
  return { code: rec.code, message: typeof rec.message === 'string' ? rec.message : '' };
}

const nullableStr = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const LLM_MODES: SearchLlmMode[] = ['fts', 'retrieval', 'assist'];
const pickMode = (v: unknown): SearchLlmMode | undefined => LLM_MODES.find((m) => m === v);
const optNum = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const pickQueries = (v: unknown): string[] | undefined => (
  Array.isArray(v) ? v.filter((q): q is string => typeof q === 'string' && q.trim().length > 0) : undefined);
const optBool = (v: unknown): boolean | undefined => (v == null ? undefined : Boolean(v));

/** Имя автора: сырой user_id и технические ID никогда не попадают в `author`. */
function resolveMatchAuthor(match: Rec): string {
  const author = match.author ? String(match.author).trim() : '';
  const userId = match.user_id != null ? String(match.user_id).trim() : '';
  return author && author !== userId && !isRawTechnicalId(author) ? author : '';
}

function pickRanges(value: unknown): Array<[number, number]> | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .filter((r): r is [number, number] => Array.isArray(r) && typeof r[0] === 'number' && typeof r[1] === 'number')
    .map((r): [number, number] => [r[0], r[1]]);
}

/** Преобразует совпадение группы ответа ядра в SearchHit с контекстом канала и автора. */
export function mapSearchMatchToHit(group: Rec, match: Rec, index: number): SearchHit & SearchHitExtra {
  const matches = Array.isArray(group.matches) ? group.matches : [];
  return {
    is_root: typeof match.is_root === 'boolean' ? match.is_root : undefined,
    match_kind: nullableStr(match.match_kind) ?? undefined,
    author_initial: nullableStr(match.author_initial),
    user_id: nullableStr(match.user_id)?.trim() || undefined,
    llm_selected: match.llm_selected === true ? true : undefined,
    llm_rank: optNum(match.llm_rank),
    llm_reason: typeof match.llm_reason === 'string' && match.llm_reason.trim() ? match.llm_reason.trim() : undefined,
    thread_id: String(group.thread_id ?? ''),
    thread_title: String(group.title ?? group.thread_id ?? ''),
    message_id: String(match.post_id ?? match.id ?? index),
    snippet: String(match.message ?? match.snippet ?? ''),
    ts: Number(match.create_at ?? match.ts ?? 0),
    author: resolveMatchAuthor(match),
    visited: (match.visited as SearchHit['visited']) ?? null,
    channel_id: typeof group.channel_id === 'string' ? group.channel_id : undefined,
    channel_name: nullableStr(group.channel_name),
    channel_display_name: nullableStr(group.channel_display_name),
    channel_type: nullableStr(group.channel_type),
    is_dm: optBool(group.is_dm),
    peer_name: nullableStr(group.peer_name),
    reply_count: typeof group.reply_count === 'number' ? group.reply_count : null,
    matches_count: typeof group.matches_count === 'number' ? group.matches_count : matches.length,
    author_username: nullableStr(match.author_username),
    is_bot: optBool(match.is_bot),
    override_icon_url: nullableStr(match.override_icon_url),
    hydrate_state: nullableStr(match.hydrate_state),
    context: typeof match.context === 'string' ? match.context : undefined,
    context_ranges: pickRanges(match.context_ranges),
  };
}

export async function searchMessages(
  q: string,
  options: { limit?: number; llm?: boolean; signal?: AbortSignal } = {},
): Promise<SearchMessagesResult> {
  const params = new URLSearchParams({ q });
  if (options.limit != null) params.set('limit', String(options.limit));
  if (options.llm != null) params.set('llm', options.llm ? '1' : '0');

  // Сигнал доходит до fetch/IPC-отмены (client.ts → preload → Main → Core → LLM); race — страховка для мостов без отмены.
  const { signal } = options;
  let onAbort: (() => void) | null = null;
  const req = apiFetch<unknown>(`/search?${params.toString()}`, { signal });
  let raw: unknown;
  try {
    raw = signal
      ? await Promise.race([
        req,
        new Promise<never>((_, reject) => {
          onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
        }),
      ])
      : await req;
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }

  const record = (raw ?? {}) as Record<string, unknown>;
  const llm_answer = typeof record.llm_answer === 'string' ? record.llm_answer : null;
  const llm_status = typeof record.llm_status === 'string' ? record.llm_status : undefined;
  const llm_fast_mode = typeof record.llm_fast_mode === 'boolean' ? record.llm_fast_mode : undefined;
  const llm_latency_ms = typeof record.llm_latency_ms === 'number' ? record.llm_latency_ms : undefined;
  const partial_results = typeof record.partial_results === 'boolean' ? record.partial_results : undefined;
  const search_aborted_reason = typeof record.search_aborted_reason === 'string' ? record.search_aborted_reason : undefined;
  const llm_error = pickLlmError(record.llm_error);
  const expanded_query = typeof record.expanded_query === 'string' && record.expanded_query ? record.expanded_query : null;
  const llm_model = typeof record.llm_model === 'string' && record.llm_model ? record.llm_model : null;
  const extra = {
    llm_answer, llm_status, llm_error, expanded_query, llm_model, llm_fast_mode, llm_latency_ms, partial_results, search_aborted_reason,
    llm_mode: pickMode(record.llm_mode), llm_queries: pickQueries(record.llm_queries),
    llm_candidates_count: optNum(record.llm_candidates_count), llm_selected_count: optNum(record.llm_selected_count),
  };
  // groups несут контекст канала/автора — они приоритетнее плоского hits ядра UX-v18.
  const direct = Array.isArray(record.groups) && record.groups.length ? [] : list<SearchHit>(raw, ['hits', 'results', 'items']);
  if (direct.length && (direct[0].message_id || direct[0].snippet)) return { hits: direct, ...extra };

  const hits: Array<SearchHit & SearchHitExtra> = [];

  if (Array.isArray(record.groups)) {
    for (const group of record.groups as Array<Record<string, unknown>>) {
      const matches = Array.isArray(group.matches)
        ? group.matches as Array<Record<string, unknown>>
        : [];

      for (const match of matches) hits.push(mapSearchMatchToHit(group, match, hits.length));
    }
  }

  return { hits, ...extra };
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
