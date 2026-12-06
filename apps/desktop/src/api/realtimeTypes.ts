import type { CoreEvent } from './types';

/** Payload передаваемый рендерером в Electron Main IPC mm:confirm-send (AD-001: без доверяемых подписей канала/получателя). */
export interface MmConfirmSendPayload {
  thread_id?: string;
  channel_id?: string;
  root_id?: string;
  reply_to_post_id?: string;
  text: string;
}

/** Доверенные поля предпросмотра отправки, вычисленные ядром по SQLite (threads, channels, users). */
export interface MmSendPreview {
  thread_id?: string;
  channel_id: string;
  root_id: string;
  reply_to_post_id?: string;
  channel_name: string;
  recipient_label: string;
  text_preview: string;
  text_sha256: string;
}

/** Ответ POST /api/v1/mm/send/prepare (MmSendConsentStore TTL 120s). */
export interface MmSendPrepareResult extends MmSendPreview {
  confirm_token: string;
  expires_at: number;
}

export interface MmSentPost {
  id: string;
  channel_id: string;
  root_id?: string;
  message: string;
  create_at: number;
  user_id?: string;
}

export interface MmConfirmSendResult {
  ok: boolean;
  cancelled?: boolean;
  post?: MmSentPost;
  post_id?: string;
  thread_id?: string;
  channel_id?: string;
  root_id?: string;
  preview?: MmSendPreview;
  error_code?: string;
  error?: string;
  message?: string;
}

export type MmSendResult = MmConfirmSendResult;

export type LlmTokenSource = 'saved' | 'keychain' | 'env' | 'gigagateway_key_file' | 'none';

export interface LlmModelInfo {
  id: string;
  name?: string;
  owned_by?: string;
  object?: string;
  created?: number;
}

export interface LlmModelsResponse {
  ok?: boolean;
  models: LlmModelInfo[];
  default_model?: string | null;
  recommended_model?: string | null;
  base_url?: string;
  llm_available?: boolean;
  llm_status_reason?: string | null;
  llm_checked_at?: number | null;
  error?: string | null;
}

export interface LlmStatus {
  llm_available: boolean;
  llm_status_reason: string | null;
  llm_checked_at: number | null;
  provider?: string;
  base_url?: string;
  model?: string;
  has_token?: boolean;
  token_source?: LlmTokenSource;
  passport_summary_posts?: number;
  models?: LlmModelInfo[];
  available_models?: string[];
}

export interface MmRealtimeStatus {
  connected: boolean;
  state?: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  reconnect_attempts?: number;
  last_event_at?: number | null;
  last_error?: string | null;
}

export interface IndexProgress {
  active: boolean;
  phase: 'idle' | 'running' | 'degraded' | 'stopped' | string;
  indexed_posts: number;
  total_posts: number;
  done_channels: number;
  total_channels: number;
  percent: number;
  cutoff_at: number;
  current_channel: string;
}

export interface MostiqBridge {
  getCoreConfig?: () => Promise<Record<string, unknown>>;
  openExternalSafe?: (url: string) => Promise<{ ok: boolean; error_code?: string } | boolean>;
  getAppInfo?: () => Promise<Record<string, unknown>>;
  notifyTest?: (options?: { playSound?: boolean }) => Promise<unknown>;
  mmAuthLogin?: (mmUrl: string) => Promise<{ ok?: boolean; [key: string]: unknown }>;
  mmAuthLogout?: (mmUrl: string) => Promise<unknown>;
  mmConfirmSend?: (payload: MmConfirmSendPayload) => Promise<MmConfirmSendResult>;
  mmReaction?: (payload: { postId: string; emojiName: string; action: 'add' | 'remove' }) => Promise<{ ok: boolean; cancelled?: boolean; reactions?: import('./types').PostReactionSummary[]; code?: string; error?: string }>;
  onCoreEvent?: (callback: (event: CoreEvent) => void) => () => void;
}

declare module './types' {
  interface ThreadSummary {
    channel_id?: string | null;
    first_preview?: string | null;
    notify_enabled?: number | boolean | null;
    sound_enabled?: number | boolean | null;
    is_alert?: number | boolean | null;
    channel_notify_enabled?: number | boolean | null;
    channel_sound_enabled?: number | boolean | null;
    channel_is_alert?: number | boolean | null;
  }

  interface ThreadPassport {
    overview?: string;
    summary_posts_limit?: number;
    summary_window_posts?: number;
    manual_fields?: Record<string, boolean>;
  }

  interface ChannelNotificationSetting {
    notify_enabled?: boolean | number;
    sound_enabled?: boolean | number;
    is_alert?: boolean | number;
  }

  interface LlmSettings {
    token_source?: LlmTokenSource;
    passport_summary_posts?: number;
    llm_available?: boolean;
    llm_status_reason?: string | null;
    llm_checked_at?: number | null;
  }

  interface LlmSettingsUpdate {
    passport_summary_posts?: number;
  }

  interface CoreStatus {
    index_progress?: IndexProgress | null;
  }

  interface CoreEvent {
    channel_id?: string;
    post_id?: string;
    llm_available?: boolean;
    llm_status_reason?: string | null;
    llm_checked_at?: number | null;
    available_models?: string[];
    active?: boolean; phase?: string; indexed_posts?: number; total_posts?: number;
    done_channels?: number; total_channels?: number; percent?: number; cutoff_at?: number;
    current_channel?: string; index_progress?: IndexProgress | null;
  }
}

declare global {
  interface Window {
    mostiq?: MostiqBridge;
  }
}
