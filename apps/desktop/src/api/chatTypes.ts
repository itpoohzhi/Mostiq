export type ChatScopeKind = 'thread' | 'dm' | 'channel' | 'global';
export type ChatRole = 'user' | 'assistant' | 'system' | 'tool';

export interface ChatSession {
  session_id: string;
  scope_kind: ChatScopeKind;
  scope_id: string;
  channel_id: string;
  generation: number;
  compacted_through_seq: number;
  summary_text: string;
  created_at: number;
  updated_at: number;
}

export interface ChatMessage {
  id: number;
  session_id: string;
  generation: number;
  seq: number;
  role: ChatRole;
  content: string;
  tool_calls?: unknown[];
  tool_results?: unknown[];
  tokens_in?: number;
  tokens_out?: number;
  client_message_id?: string | null;
  created_at: number;
}

export interface FetchChatSessionOptions {
  channel_id?: string;
  generation?: number;
  after_seq?: number;
  after_id?: number;
  limit?: number;
}
export interface ChatSessionResponse {
  active_turn?: ChatActiveTurn | null;
  session: ChatSession;
  session_id: string;
  generation: number;
  session_generation: number;
  compacted_through_seq: number;
  summary_text: string;
  messages: ChatMessage[];
  has_more: boolean;
  next_after_seq: number;
  next_after_id: number;
}
export interface SendChatMessagePayload {
  text: string;
  channel_id?: string;
  client_message_id?: string;
  expected_generation?: number;
}
export interface SendChatMessageResponse {
  session: ChatSession;
  user_message: ChatMessage;
  assistant_message: ChatMessage;
  steps?: number;
  tool_calls?: unknown[];
}
export interface ClearChatSessionResponse extends ChatSession { session: ChatSession }
export interface CompactChatPayload { channel_id?: string; expected_generation?: number }
export interface CompactChatSessionResponse extends ChatSession {
  session?: ChatSession;
  compaction_id?: number;
  compacted?: boolean;
}

export interface ChatTurnStep {
  type: 'thinking' | 'tool_call' | 'tool_result' | 'done' | 'error';
  step?: number; tool?: string; args?: unknown; result?: unknown;
  error?: { code?: string; message?: string }; [k: string]: unknown;
}
export interface ChatActiveTurn {
  turn_id: string; session_id: string; status: 'running' | 'done' | 'error'; steps: ChatTurnStep[];
  started_at?: number; finished_at?: number | null; error?: { code?: string; message?: string } | null;
}
export interface AsyncChatMessageResponse {
  accepted?: boolean; turn_id: string; session?: ChatSession; user_message?: ChatMessage; active_turn: ChatActiveTurn;
}

export interface MyPresenceResponse {
  ok?: boolean; user_id?: string; status?: import('./types-presence').PresenceStatus;
  custom_status?: import('./types-presence').CustomStatusDto | null;
}
