import type { MessageLayout, UiTheme, UiThemeInput } from '../theme';
export type TabKey = 'needs_reply' | 'mentions' | 'active' | 'pinned' | 'muted' | 'threads';
export const TABS: { key: TabKey; label: string }[] = [
  { key: 'needs_reply', label: 'Нужен ответ' },
  { key: 'mentions', label: '@Упоминания' },
  { key: 'active', label: 'Активные' },
  { key: 'pinned', label: 'Закреплённые' },
  { key: 'muted', label: 'Замьюченные' },
  { key: 'threads', label: 'Треды' },
];
export interface RequestOptions { method?: string; body?: unknown; signal?: AbortSignal }
export interface CoreStatus {
  state: 'starting' | 'ready' | 'stopped' | 'error'; port: number; pid: number | null; dataDir: string; restarts: number;
}
export interface CoreEvent {
  type: string; thread_id?: string; channel_id?: string; post_id?: string;
  title?: string; body?: string; priority?: 'low' | 'normal' | 'high'; scope?: string; settings?: unknown; rev?: number;
}
export interface MmBridge {
  request<T>(path: string, init?: RequestOptions): Promise<T>;
  requestBinary?: (path: string) => Promise<{ ok?: boolean; contentType?: string; base64?: string }>;
  status(): Promise<CoreStatus>;
  onEvent(callback: (event: CoreEvent) => void): () => void;
  toast?(payload: { title: string; body: string }): Promise<void> | void;
  mmReaction?(payload: { postId: string; emojiName: string; action: 'add' | 'remove' }): Promise<{ ok: boolean; reactions?: PostReactionSummary[]; cancelled?: boolean; error?: string; code?: string }>;
}
export interface ChannelSummary {
  id: string;
  team_id?: string;
  type: string;
  name: string;
  display_name: string;
  purpose?: string;
  is_muted?: number;
  notify_enabled?: number;
  sound_enabled?: number;
  is_alert?: number;
  threads_count: number;
  unread_threads?: number;
  unread_count: number;
  last_post_at?: number;
}
export interface ChannelCategory {
  id: string;
  team_id?: string;
  display_name: string;
  type: string;
  sort_order: number;
  collapsed: boolean;
  channel_ids: string[];
}

export interface PostReactionSummary { emoji_name: string; count: number; me: boolean; users?: string[]; first_at?: number; }
export interface ThreadSummary {
  peer_user_id?: string | null; peer_name?: string | null; author_id?: string | null;
  subject?: string | null; title_locked?: boolean | number;
  id: string; title: string; team_id?: string | null; channel_id?: string | null; channel_name?: string | null; resolved_display_name?: string | null;
  channel_type?: string | null; author_name?: string | null;
  is_dm?: boolean; unread?: number; unread_count?: number; reply_count?: number;
  notify_enabled?: number | boolean | null; sound_enabled?: number | boolean | null; is_alert?: number | boolean | null;
  status?: string; triage_status?: string; pinned?: boolean; muted?: boolean;
  first_preview?: string | null; preview?: string; last_ts?: number; last_post_at?: number; last_reply_at?: number;
  last_is_me?: boolean; focus_post_id?: string | null; target_message_id?: string | null; mentions_count?: number;
  needs_reply?: boolean; needs_reply_code?: string | null; needs_reply_reason?: string | null;
}

/** Локальный справочник пользователей из SQLite `users` (GET /api/v1/users, 0 вызовов к MM). */
export interface DirectoryUser {
  id: string;
  username: string;
  display_name?: string;
  first_name?: string;
  last_name?: string;
  nickname?: string;
  /** Локальный DM-канал (channels.type='D', peer_user_id=id); null — ЛС не синхронизирован. */
  dm_channel_id?: string | null;
}

export interface MessageAttachmentField { title: string; value: string; short?: boolean; }

export interface MessageAttachment {
  color?: string | null;
  pretext?: string;
  title?: string;
  title_link?: string | null;
  text?: string;
  author_name?: string;
  author_link?: string | null;
  author_icon?: string | null;
  image_url?: string | null;
  thumb_url?: string | null;
  footer?: string;
  footer_icon?: string | null;
  fields?: MessageAttachmentField[];
}

export interface WebhookMeta {
  from_webhook: boolean;
  is_bot: boolean;
  override_username?: string | null;
  override_icon_url?: string | null;
  attachments?: MessageAttachment[];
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
  channel_id?: string;
  reply_count?: number;
  thread_participants?: Array<{ id: string; name?: string; username?: string }>;
  reactions?: PostReactionSummary[];
  props?: Record<string, unknown>;
  file_ids?: string[];
  webhook?: WebhookMeta;
  collapsed_count?: number;
  collapsed_ids?: string[];
  collapsed_last_ts?: number;
  collapsed_items?: ThreadMessage[];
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
export interface ExtendedPassport extends ThreadPassport {
  owner?: string | null; next_step?: string | null; points?: string[];
  channel_id?: string | null; is_alert?: boolean | number; is_muted?: boolean | number;
  llm_model?: string | null; updated_at?: string | number | null;
}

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
  has_more_after?: boolean;
  oldest_seq?: number | null;
  newest_seq?: number | null;
  focus_post_id?: string | null;
  focus_found?: boolean;
  partial_window?: boolean;
  sync_incomplete?: boolean;
  me_user_id?: string | null;
}

export type ThreadView = ThreadDetail;

/** Единый DTO контекста интерактива @упоминаний (AD-005): <=5 параметров у компонентов фида. */
export interface MentionInteraction {
  /** Кэш локального справочника пользователей (useUsersDirectory). */
  users: DirectoryUser[];
  /** Кэш каналов для перекрёстных ссылок #канал / ~канал. */
  channels?: ChannelSummary[];
  /** Локальный fallback GET /api/v1/users/resolve?q=... при промахе кэша (0 MM calls). */
  resolveUsers?: (q: string) => Promise<DirectoryUser[]>;
  /** «Найти сообщения»: локальный GET /api/v1/search?q=@username. */
  onSearchMention: (user: DirectoryUser) => void;
  /** «Открыть ЛС»: переключение на локальный dm_channel_id. */
  onOpenDm?: (user: DirectoryUser) => void;
  /** Переход в локальный канал по id или slug (#канал). */
  onOpenChannel?: (channelIdOrSlug: string) => void;
  /** Переход в тред по ссылке /pl/<postId> с безопасным внешним fallback. */
  onOpenPostLink?: (postId: string, externalUrl: string) => void;
}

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
  enabled: boolean; channels: ChannelNotificationSetting[]; alert_channels?: string[]; toast_font_size?: number;
}

export type ReasoningMode = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'auto';
export type RightPanelTab = 'passport' | 'settings';

export interface WorkspaceSettings {
  left_width: number; right_width: number; right_panel_open: boolean; active_right_tab: RightPanelTab;
}
export interface WorkspaceSettingsResult {
  settings: WorkspaceSettings; rev: number; degraded_legacy_core: boolean;
}
export interface LlmSettings {
  keychain_key?: string | null; keychain_supported?: boolean;
  provider?: string; model?: string; base_url?: string; enabled?: boolean; timeout_ms?: number;
  reasoning_effort?: ReasoningMode; search_reasoning_effort?: ReasoningMode | null;
  effective_search_reasoning_effort?: ReasoningMode; llm_fast_mode?: boolean; has_token: boolean;
}
export interface LlmSettingsUpdate {
  provider?: string; model?: string; base_url?: string; enabled?: boolean; timeout_ms?: number;
  reasoning_effort?: ReasoningMode; search_reasoning_effort?: ReasoningMode | null; token?: string;
}

export type { MessageLayout, UiTheme, UiThemeInput };
export type SidebarMode = 'compact' | 'normal' | 'wide';
export type FeedStyle = 'bubbles' | 'list';
export type UiDensity = 'compact' | 'cozy' | 'roomy';
export type BubbleRadius = 'sharp' | 'soft' | 'round';
export type ContrastMode = 'normal' | 'high';
export type WallpaperMode = 'gray' | 'theme' | 'sage' | 'sand' | 'lavender' | 'sky' | 'off';

export interface UiAppearance {
  wallpaper_mode?: WallpaperMode;
  sidebar_mode: SidebarMode; feed_style: FeedStyle; density: UiDensity;
  bubble_radius: BubbleRadius; bubble_tails: boolean; contrast: ContrastMode; overrides: Record<string, string>;
  message_layout?: MessageLayout; bot_collapse?: boolean;
}
export interface UiSettingsV2Response {
  settings: { schema_version: 2; theme: string; appearance: UiAppearance };
  capabilities: { schema: number; overrides: boolean; presets: string[]; group_window_ms?: number }; rev: number;
}
export interface UiSettings { theme: UiThemeInput }
export interface MeInfo {
  id: string; username?: string; display_name?: string; email?: string; avatar_url?: string | null;
}
export interface NotificationItem {
  id: string; thread_id: string; title: string; body: string; priority: 'low' | 'normal' | 'high';
}
export interface ExternalOpenResponse { ok: boolean; error_code?: string }

declare global {
  interface Window {
    mmApi?: MmBridge;
    desktopApi?: { openExternal?: (url: string) => Promise<ExternalOpenResponse | boolean> };
  }
}

export * from './realtimeTypes';
export type { PresenceStatus, CustomStatusDto, UserPresenceDto, CrtTab } from './types-presence';
