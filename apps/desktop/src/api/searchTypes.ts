// Типы ответа поиска UX-v19: расширяют SearchHit из ./types (сам types.ts не меняется) полями LLM-отбора из БД.
import type { SearchHit } from './types';

/** Структурная причина отказа LLM-ассистента (REQ-03): code — LLM_NO_TOKEN, LLM_AUTH, LLM_TIMEOUT, LLM_EMPTY_SELECTION… */
export interface SearchLlmError { code: string; message: string }

/** fts — локальный FTS; retrieval — результаты отобраны LLM из БД; assist — FTS + текстовый ответ LLM. */
export type SearchLlmMode = 'fts' | 'retrieval' | 'assist';

/** Аддитивные поля хита ядра UX-v18/v19 (все опциональны ради старых ответов). */
export interface SearchHitExtra {
  is_root?: boolean;
  match_kind?: 'phrase' | 'all_terms' | 'expanded' | 'thread_meta' | 'llm_selected' | string;
  author_initial?: string | null;
  /** Mattermost user id автора: нужен для реального аватара (Avatar). */
  user_id?: string | null;
  llm_selected?: boolean;
  /** 1-based место в порядке релевантности LLM. */
  llm_rank?: number;
  /** Почему хит релевантен (≤ 140 символов). */
  llm_reason?: string;
  llm_mode?: SearchLlmMode;
  llm_queries?: string[];
  llm_candidates_count?: number;
  llm_selected_count?: number;
}

export type SearchHitV19 = SearchHit & SearchHitExtra;

export interface SearchMessagesResult {
  hits: SearchHitV19[];
  llm_answer: string | null;
  llm_status?: string;
  llm_error?: SearchLlmError | null;
  expanded_query?: string | null;
  llm_model?: string | null;
  llm_fast_mode?: boolean;
  llm_latency_ms?: number;
  llm_mode?: SearchLlmMode;
  llm_queries?: string[];
  llm_candidates_count?: number;
  llm_selected_count?: number;
  partial_results?: boolean;
  search_aborted_reason?: string | null;
}

export type SearchResponseV19 = SearchMessagesResult;
