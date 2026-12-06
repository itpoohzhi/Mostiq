import type { ChatScopeKind, ChatSessionResponse, SendChatMessagePayload, SendChatMessageResponse, ClearChatSessionResponse, CompactChatPayload, CompactChatSessionResponse, FetchChatSessionOptions, AsyncChatMessageResponse } from './chatTypes';
export * from './chatTypes';
import { apiFetch } from './client';
import type { IndexProgress } from './realtimeTypes';

const enc = encodeURIComponent;
const chatBase = (kind: ChatScopeKind, id: string) => `/chat/sessions/${enc(kind)}/${enc(id)}`;

export interface ThreadDiagnostics {
  kind: 'thread';
  thread_id: string;
  channel_id: string;
  channel_name: string;
  channel_type: string;
  author_id: string;
  post_count: number;
  reply_count: number;
  first_post_at: number;
  last_post_at: number;
  needs_reply: boolean;
  needs_reply_code: string;
  needs_reply_reason: string | null;
  answered_at: number;
  reply_revision: number;
  manual_reopen: boolean;
  triage_status: string;
  pinned: boolean;
  snooze_until: number;
  hidden: boolean;
  mute_reason: string | null;
  mm_permalink_path: string | null;
}

export interface ChannelDiagnostics {
  kind: 'channel';
  channel_id: string;
  team_id: string;
  name: string;
  display_name: string;
  type: string;
  threads_count: number;
  post_count: number;
  unread_threads: number;
  last_post_at: number;
  notify_enabled: boolean;
  sound_enabled: boolean;
  is_alert: boolean;
  is_muted: boolean;
  index_phase: string;
  index_newest_create_at: number;
  index_oldest_create_at: number;
  index_lag_note: string;
}

export type IndexerMode = 'backfill' | 'incremental' | 'idle';
/** UX-v18 REQ-04: расширение прогресса/статуса индексатора. Все поля optional — старый Core тоже работает. */
export interface IndexerV18Fields {
  mode?: IndexerMode;
  degraded_channels?: number;
  backfill_channels?: number;
  incremental_last_at?: number | null;
  incremental_next_at?: number | null;
  worker_alive?: boolean;
  worker_mode?: 'direct' | 'relay' | null;
  fts_sync_ok?: boolean;
  fts_repair?: { phase: string; copied: number; total: number } | null;
  hydrated_users?: number;
  missing_users?: number;
}
/** Прогресс из `index.progress` / `index_progress` с расширением UX-v18 (обратно-совместимо с IndexProgress). */
export type IndexProgressV18 = IndexProgress & IndexerV18Fields;

export interface IndexerStatus extends IndexerV18Fields {
  enabled: boolean;
  phase: string;
  worker_rss_bytes: number;
  pages: number;
  backlog_channels: number;
  last_checkpoint_at: number;
  last_error_code: string;
  total_channels?: number;
  done_channels?: number;
  percent?: number;
}

export interface IndexerRunResult { skipped?: boolean; pages?: number; status: IndexerStatus }
export interface IndexerStopResult { ok: boolean; status: IndexerStatus }
export interface IndexerMaintenanceResult {
  ran: boolean;
  fts_merged: boolean;
  pragma_optimized: boolean;
  wal_checkpointed: boolean;
  opt_duration_ms: number;
  auto_disabled: boolean;
  skipped_reason: string | null;
}
export interface IndexerSettings { enabled: boolean; revision: number; status?: IndexerStatus }
export interface IndexerSettingsPatch { enabled: boolean; expected_revision?: number }

export interface AgentsFileMeta {
  exists: boolean;
  path: string | null;
  sha256: string | null;
  size_bytes: number;
  truncated: boolean;
  error?: string;
}
export interface AgentHomeSettings {
  agent_home_dir: string;
  effective_agent_home_dir?: string;
  agent_home_source?: 'explicit' | 'default' | 'unset';
  security_revision: number;
  agents_meta: AgentsFileMeta;
}
export interface AgentHomeSettingsPatch { agent_home_dir: string; expected_revision?: number }
export interface AgentsFileDocument {
  exists: boolean;
  home_dir: string;
  path: string;
  sha256: string | null;
  content: string;
  excerpt: string;
  size_bytes: number;
  truncated: boolean;
}
export interface SaveAgentsFilePayload { content: string; base_sha256: string | null }

export interface RefreshCrtPayload { mm_url?: string; team_id?: string }
export interface CrtRefreshResult { ok: boolean; synced: number; total: number; crt_source: string; synced_at: number }

export const fetchThreadDiagnostics = (threadId: string) =>
  apiFetch<ThreadDiagnostics>(`/threads/${enc(threadId)}/diagnostics`);
export const fetchChannelDiagnostics = (channelId: string) =>
  apiFetch<ChannelDiagnostics>(`/channels/${enc(channelId)}/diagnostics`);

export const fetchIndexerStatus = () => apiFetch<IndexerStatus>('/indexer/status');
export const triggerIndexerRun = () => apiFetch<IndexerRunResult>('/indexer/run', { method: 'POST', body: {} });
export const triggerIndexerStop = () => apiFetch<IndexerStopResult>('/indexer/stop', { method: 'POST', body: {} });
export const triggerIndexerMaintenance = () => apiFetch<IndexerMaintenanceResult>('/indexer/maintenance', { method: 'POST', body: {} });
export const fetchIndexerSettings = () => apiFetch<IndexerSettings>('/settings/indexer');
export const updateIndexerSettings = (patch: IndexerSettingsPatch) =>
  apiFetch<IndexerSettings>('/settings/indexer', { method: 'PUT', body: patch });

export const fetchAgentHomeSettings = () => apiFetch<AgentHomeSettings>('/settings/agent-home');
export const updateAgentHomeSettings = (patch: AgentHomeSettingsPatch) =>
  apiFetch<AgentHomeSettings>('/settings/agent-home', { method: 'PUT', body: patch });
export const fetchAgentsFile = () => apiFetch<AgentsFileDocument>('/agent-home/AGENTS.md');
export const saveAgentsFile = (payload: SaveAgentsFilePayload) =>
  apiFetch<AgentsFileDocument>('/agent-home/AGENTS.md', { method: 'PUT', body: payload });

export function fetchChatSession(kind: ChatScopeKind, scopeId: string, opts: FetchChatSessionOptions = {}) {
  const params = new URLSearchParams();
  if (opts.channel_id) params.set('channel_id', opts.channel_id);
  if (opts.generation != null) params.set('generation', String(opts.generation));
  if (opts.after_seq != null) params.set('after_seq', String(opts.after_seq));
  if (opts.after_id != null) params.set('after_id', String(opts.after_id));
  if (opts.limit != null) params.set('limit', String(opts.limit));
  const qs = params.toString();
  return apiFetch<ChatSessionResponse>(`${chatBase(kind, scopeId)}${qs ? `?${qs}` : ''}`);
}

export const sendChatMessage = (kind: ChatScopeKind, scopeId: string, payload: SendChatMessagePayload) =>
  apiFetch<SendChatMessageResponse>(`${chatBase(kind, scopeId)}/messages`, { method: 'POST', body: payload });
export const clearChatSession = (kind: ChatScopeKind, scopeId: string, payload: { channel_id?: string } = {}) =>
  apiFetch<ClearChatSessionResponse>(`${chatBase(kind, scopeId)}/clear`, { method: 'POST', body: payload });
export const compactChatSession = (kind: ChatScopeKind, scopeId: string, payload: CompactChatPayload = {}) =>
  apiFetch<CompactChatSessionResponse>(`${chatBase(kind, scopeId)}/compact`, { method: 'POST', body: payload });
export const refreshCrtProjection = (payload: RefreshCrtPayload = {}) =>
  apiFetch<CrtRefreshResult>('/crt/refresh', { method: 'POST', body: payload });

export const sendChatMessageAsync = (kind: ChatScopeKind, scopeId: string, payload: SendChatMessagePayload) =>
  apiFetch<AsyncChatMessageResponse>(`${chatBase(kind, scopeId)}/messages?async=1`, { method: 'POST', body: payload });
