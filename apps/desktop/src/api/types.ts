import type { UiTheme, UiThemeInput } from '../theme';

export type TabKey = 'needs_reply' | 'mentions' | 'active' | 'pinned' | 'muted';

export const TABS: { key: TabKey; label: string }[] = [
  { key: 'needs_reply', label: 'Нужен ответ' },
  { key: 'mentions', label: '@Упоминания' },
  { key: 'active', label: 'Активные' },
  { key: 'pinned', label: 'Закреплённые' },
  { key: 'muted', label: 'Замьюченные' },
];

export interface RequestOptions { method?: string; body?: unknown }

export interface CoreStatus {
  state: 'starting' | 'ready' | 'stopped' | 'error';
  port: number;
  pid: number | null;
  dataDir: string; restarts: number;
}

export interface CoreEvent {
  type: string;
  thread_id?: string;
  title?: string;
  body?: string;
  priority?: 'low' | 'normal' | 'high';
  scope?: string;
  settings?: unknown;
  rev?: number;
}

export interface MmBridge {
  request<T>(path: string, init?: RequestOptions): Promise<T>;
  status(): Promise<CoreStatus>;
  onEvent(callback: (event: CoreEvent) => void): () => void;
  toast?(payload: { title: string; body: string }): Promise<void> | void;
}

export interface ChannelSummary {
  id: string;
  type: string;
  name: string;
  display_name: string;
  notify_enabled?: number;
  sound_enabled?: number;
  is_alert?: number;
  threads_count: number; unread_count: number;
  last_post_at?: number;
}

export interface ThreadSummary {
  id: string;
  title: string;
  channel_name?: string | null;
  resolved_display_name?: string | null;
  is_dm?: boolean;
  unread?: number;
  unread_count?: number;
  status?: string;
  triage_status?: string;
  pinned?: boolean;
  muted?: boolean;
  preview?: string;
  last_ts?: number;
  last_post_at?: number;
  last_is_me?: boolean;
  mentions_count?: number;
  needs_reply?: boolean;
  needs_reply_code?: string | null;
  needs_reply_reason?: string | null;
}

export interface ThreadMessage {
  id: string;
  author: string;
  text: string;
  ts: number;
  user_id?: string;
  is_me?: boolean | null;
  seq?: number;
  root_id?: string;
  props?: Record<string, unknown>;
  file_ids?: string[];
  reply_to_post_id?: string;
  reply_to_author?: string;
  reply_to_excerpt?: string;
  reply_to_missing?: boolean;
}

export interface ThreadPassport {
  thread_id: string;
  title: string;
  title_locked: number | boolean;
  title_source: 'manual' | 'auto' | 'llm';
  gist: string;
  pains: string[];
  points?: string[]; tags?: string[];
  owner?: string | null;
  next_step?: string | null;
  participants?: string[];
  posts_count?: number;
  auto_generated?: boolean;
  status: string;
  channel_name?: string | null;
  resolved_display_name?: string | null;
  is_dm?: boolean;
  enriched_at?: string | number | null;
}

export type Passport = ThreadPassport;

export interface ThreadDetail {
  id: string;
  messages: ThreadMessage[];
  passport: ThreadPassport | null;
  triage_status?: string;
  last_is_me?: boolean;
  needs_reply_code?: string | null;
  needs_reply_reason?: string | null;
  total_posts?: number;
  has_more_before?: boolean;
  oldest_seq?: number | null;
  me_user_id?: string | null;
}

export type ThreadView = ThreadDetail;

export interface SearchHit {
  thread_id: string;
  thread_title: string;
  message_id: string;
  snippet: string;
  ts: number;
  author?: string;
  visited?: { visited_at: number; visit_count: number; last_query: string } | null;
}

export interface SearchVisited {
  thread_id: string;
  message_id?: string;
  visited_at: number;
  visit_count: number;
  last_query: string;
}

export type MuteScope = 'thread' | 'channel' | 'user' | 'keyword';

export interface MuteRule {
  id: string;
  scope: MuteScope;
  target: string;
  unmute_override: boolean;
  reason?: string;
  audit_id?: string;
}

export interface DecisionTraceStep {
  step: string;
  rule_id?: string | null;
  scope?: string;
  matched?: boolean;
  detail?: string;
}

export interface ExplainResult {
  thread_id: string;
  decision: string;
  reason: string;
  audit_id?: string | null;
  trace: DecisionTraceStep[];
}

export interface ReplayResult {
  dry_run: boolean;
  affected: number;
  muted: number; restored: number;
  samples: { thread_id: string; title: string; decision: string }[];
}

export interface ChannelNotificationSetting {
  channel_id: string;
  channel_name?: string;
  enabled: boolean;
  mentions_only?: boolean;
  alert_level?: string;
}

export interface NotificationSettings {
  enabled: boolean;
  channels: ChannelNotificationSetting[];
  alert_channels?: string[];
}

export interface LlmSettings {
  provider?: string;
  model?: string;
  base_url?: string;
  enabled?: boolean;
  has_token: boolean;
}

export interface LlmSettingsUpdate {
  provider?: string;
  model?: string;
  base_url?: string;
  enabled?: boolean;
  token?: string;
}

export type { UiTheme, UiThemeInput };

export type SidebarMode = 'compact' | 'normal' | 'wide';
export type FeedStyle = 'bubbles' | 'list';
export type UiDensity = 'compact' | 'cozy' | 'roomy';
export type BubbleRadius = 'sharp' | 'soft' | 'round';
export type ContrastMode = 'normal' | 'high';

export interface UiAppearance {
  sidebar_mode: SidebarMode;
  feed_style: FeedStyle;
  density: UiDensity;
  bubble_radius: BubbleRadius;
  bubble_tails: boolean;
  contrast: ContrastMode;
  overrides: Record<string, string>;
}

export interface UiSettingsV2Response {
  settings: { schema_version: 2; theme: string; appearance: UiAppearance };
  capabilities: { schema: number; overrides: boolean; presets: string[] };
  rev: number;
}

export interface UiSettings { theme: UiThemeInput }

export interface MeInfo {
  id: string;
  username?: string;
  display_name?: string;
  email?: string;
  avatar_url?: string | null;
}

export interface NotificationItem {
  id: string;
  thread_id: string;
  title: string;
  body: string;
  priority: 'low' | 'normal' | 'high';
}

declare global {
  interface Window { mmApi?: MmBridge }
}
