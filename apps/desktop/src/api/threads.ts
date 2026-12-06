import { normalizePinnedFields } from './pinTypes';
import { normalizeThreadIdentity } from './threadIdentity';
import { apiFetch } from './client';
import { normalizeAuthorFields } from './authorFields';
import { resolveUnreadCount } from '../lib/unreadCount';
import type {
  ChannelCategory, ChannelSummary, ExplainResult, MeInfo, Passport,
  TabKey, ThreadDetail, ThreadMessage, ThreadPassport, ThreadSummary,
} from './types';
const enc = encodeURIComponent;
function list<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  const record = (payload ?? {}) as Record<string, unknown>;
  for (const key of keys) {
    if (Array.isArray(record[key])) return record[key] as T[];
  }
  return [];
}

function unwrap<T>(payload: unknown, key: string): T {
  const record = (payload ?? {}) as Record<string, unknown>;
  return record[key] && typeof record[key] === 'object' ? record[key] as T : payload as T;
}

function normalizeSummary(value: Record<string, unknown>): ThreadSummary {
  return {
    ...normalizePinnedFields(value), ...normalizeThreadIdentity(value),
    passport_title: typeof value.passport_title === 'string' ? value.passport_title : null,
    id: String(value.id ?? value.thread_id ?? ''),
    title: String(value.title ?? value.thread_id ?? 'Без названия'),
    channel_id: value.channel_id ? String(value.channel_id) : null,
    channel_name: value.channel_name ? String(value.channel_name) : null,
    resolved_display_name: value.resolved_display_name ? String(value.resolved_display_name) : null,
    channel_type: value.channel_type ? String(value.channel_type) : null,
    is_dm: value.channel_type === 'D' || Boolean(value.is_dm),
    status: value.status ? String(value.status) : undefined,
    triage_status: String(value.triage_status ?? value.status ?? 'needs_reply'),
    unread: resolveUnreadCount(value),
    unread_count: resolveUnreadCount(value),
    reply_count: value.reply_count == null ? undefined : Number(value.reply_count),
    pinned: Boolean(value.pinned),
    muted: Boolean(value.muted ?? value.hidden),
    first_preview: value.first_preview ? String(value.first_preview) : null,
    preview: value.preview ? String(value.preview) : undefined,
    notify_enabled: value.notify_enabled == null ? undefined : Boolean(value.notify_enabled),
    sound_enabled: value.sound_enabled == null ? undefined : Boolean(value.sound_enabled),
    is_alert: value.is_alert == null ? undefined : Boolean(value.is_alert),
    last_ts: Number(value.last_ts ?? value.last_post_at ?? 0),
    last_post_at: Number(value.last_post_at ?? value.last_ts ?? 0),
    last_is_me: Boolean(value.last_is_me),
    focus_post_id: value.focus_post_id ? String(value.focus_post_id) : (value.target_message_id ? String(value.target_message_id) : null),
    target_message_id: value.target_message_id ? String(value.target_message_id) : (value.focus_post_id ? String(value.focus_post_id) : null),
    mentions_count: Number(value.mentions_count ?? 0),
    needs_reply: value.needs_reply == null ? undefined : Boolean(value.needs_reply),
    needs_reply_code: value.needs_reply_code ? String(value.needs_reply_code) : null,
    needs_reply_reason: value.needs_reply_reason ? String(value.needs_reply_reason) : null,
  };
}

export function normalizeMessage(value: Record<string, unknown>): ThreadMessage {
  const props = value.props;
  return {
    id: String(value.id ?? ''),
    user_id: value.user_id ? String(value.user_id) : undefined,
    is_me: value.is_me === true ? true : value.is_me === false ? false : value.user_id === 'me' ? true : null,
    seq: value.seq == null ? undefined : Number(value.seq),
    ...normalizeAuthorFields(value),
    text: String(value.text ?? value.message ?? ''),
    ts: Number(value.ts ?? value.create_at ?? 0),
    root_id: value.root_id == null ? undefined : String(value.root_id),
    reply_count: value.reply_count == null ? undefined : Number(value.reply_count),
    thread_participants: Array.isArray(value.thread_participants) ? value.thread_participants as ThreadMessage['thread_participants'] : undefined,
    props: props && typeof props === 'object' && !Array.isArray(props) ? props as Record<string, unknown> : undefined,
    file_ids: Array.isArray(value.file_ids) ? value.file_ids.filter((id): id is string => typeof id === 'string') : undefined,
    reply_to_post_id: value.reply_to_post_id == null ? undefined : String(value.reply_to_post_id),
    reply_to_author: value.reply_to_author == null ? undefined : String(value.reply_to_author),
    reply_to_excerpt: value.reply_to_excerpt == null ? undefined : String(value.reply_to_excerpt),
    reply_to_missing: value.reply_to_missing == null ? undefined : Boolean(value.reply_to_missing),
    reactions: Array.isArray(value.reactions) ? value.reactions as ThreadMessage['reactions'] : undefined,
    webhook: value.webhook && typeof value.webhook === 'object' && !Array.isArray(value.webhook) ? value.webhook as ThreadMessage['webhook'] : undefined,
    collapsed_count: value.collapsed_count == null ? undefined : Number(value.collapsed_count),
    collapsed_items: Array.isArray(value.collapsed_items) ? value.collapsed_items as ThreadMessage['collapsed_items'] : undefined,
  };
}

function normalizePassport(
  value: Record<string, unknown> | null,
  channel?: Record<string, unknown> | null,
): ThreadPassport | null {
  if (!value) return null;
  return {
    ...(value as unknown as ThreadPassport),
    thread_id: String(value.thread_id ?? ''),
    title: String(value.title ?? ''),
    overview: value.overview == null ? undefined : String(value.overview),
    gist: String(value.gist ?? ''),
    summary_posts_limit: (value.summary_posts_limit ?? value.summary_window_posts) == null ? undefined : Number(value.summary_posts_limit ?? value.summary_window_posts),
    status: String(value.status ?? ''),
    pains: Array.isArray(value.pains)
      ? value.pains as string[]
      : Array.isArray(value.pain_points)
        ? value.pain_points as string[]
        : [],
    points: Array.isArray(value.points) ? value.points as string[] : undefined,
    tags: Array.isArray(value.tags) ? value.tags as string[] : undefined,
    participants: Array.isArray(value.participants) ? value.participants as string[] : undefined,
    auto_generated: value.auto_generated == null ? undefined : Boolean(value.auto_generated),
    channel_name: String(value.channel_name ?? channel?.resolved_display_name ?? channel?.name ?? '').replace(/^[^_]+__[^_]+$/, 'Личные сообщения') || undefined,
    resolved_display_name: String(
      value.resolved_display_name ?? channel?.resolved_display_name ?? '',
    ).replace(/^[^_]+__[^_]+$/, 'Личные сообщения') || undefined,
    is_dm: Boolean(value.is_dm ?? channel?.type === 'D'),
  };
}

/** Ответ GET /api/v1/inbox; total/has_more — пагинация REQ-07 (tab=threads, offset>=0). */
export interface InboxPage {
  threads: ThreadSummary[];
  total?: number;
  has_more?: boolean;
}

export async function fetchInbox(
  tab: TabKey = 'mentions',
  options: { offset?: number; limit?: number; teamId?: string; source?: 'local' | 'crt'; crtTab?: 'all' | 'unreads' | 'favorites'; signal?: AbortSignal } = {},
): Promise<InboxPage> {
  const params = new URLSearchParams({ tab });
  if (options.source) params.set('source', options.source);
  if (options.crtTab) params.set('crt_tab', options.crtTab);
  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  if (offset > 0) params.set('offset', String(offset));
  if (options.limit != null && options.limit > 0) params.set('limit', String(Math.floor(options.limit)));
  if (options.teamId) params.set('team_id', options.teamId);
  const raw = await apiFetch<unknown>(`/inbox?${params.toString()}`, { signal: options.signal });
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const threads = list<Record<string, unknown>>(raw, ['threads', 'items', 'inbox']).map(normalizeSummary);
  const paging: Omit<InboxPage, 'threads'> = {};
  if (typeof record.total === 'number' && Number.isFinite(record.total)) paging.total = record.total;
  if (typeof record.has_more === 'boolean') paging.has_more = record.has_more;

  // REQ-07 (AD-007): «Треды» — честный pass-through без фильтрации muted и без пересортировки.
  if (tab === 'threads') return { threads, ...paging };
  // Реальный mostiq-core (отдаёт counters / generated_at) уже фильтрует вкладки по БД.
  if ('counters' in record || 'generated_at' in record) return { threads, ...paging };

  const hasCustomTabs = threads.some((t) => t.muted || t.pinned || Boolean(t.mentions_count));
  if (!hasCustomTabs && tab !== 'pinned' && tab !== 'mentions') {
    return { threads, ...paging };
  }
  const filtered = threads.filter((thread) => {
    if (thread.muted) return false;
    if (tab === 'pinned') return thread.pinned || thread.triage_status === 'pinned';
    if (tab === 'mentions') return thread.triage_status === 'mention' || Boolean(thread.mentions_count);
    return true;
  });
  return { threads: filtered, ...paging };
}

export async function fetchThread(
  id: string,
  options: { limit?: number; beforeSeq?: number | null; afterSeq?: number | null; aroundSeq?: number | null; focusPostId?: string | null; expandBursts?: boolean } = {},
): Promise<ThreadDetail> {
  const params = new URLSearchParams();
  if (options.limit != null) params.set('limit', String(Math.min(200, Math.max(1, options.limit))));
  if (options.beforeSeq != null) params.set('before_seq', String(options.beforeSeq));
  if (options.afterSeq != null) params.set('after_seq', String(options.afterSeq));
  if (options.aroundSeq != null) params.set('around_seq', String(options.aroundSeq));
  if (options.focusPostId) params.set('focus_post_id', options.focusPostId);
  if (options.expandBursts) params.set('expand_bursts', '1');

  const query = params.toString();
  const raw = await apiFetch<unknown>(
    `/threads/${enc(id)}${query ? `?${query}` : ''}`,
  );
  const record = (raw ?? {}) as Record<string, unknown>;
  let messages = list<Record<string, unknown>>(raw, ['messages']).map(normalizeMessage);

  if (!messages.length && Array.isArray(record.items)) {
    messages = [];
    for (const item of record.items as Array<Record<string, unknown>>) {
      if (item.type === 'post' && item.post) {
        messages.push(normalizeMessage(item.post as Record<string, unknown>));
      } else if (Array.isArray(item.posts)) {
        messages.push(...(item.posts as Array<Record<string, unknown>>).map(normalizeMessage));
      }
    }
  }

  const channel = (record.channel as Record<string, unknown>) ?? null;
  const threadRec = (record.thread as Record<string, unknown>) ?? null;
  const rawPassport = (record.passport as Record<string, unknown>)
    ?? (threadRec ? { thread_id: threadRec.id ?? id, title: threadRec.title ?? '', gist: '', status: 'new', pain_points: [] } : null);
  const passport = normalizePassport(rawPassport, channel);

  const triageRec = (record.triage as Record<string, unknown>) ?? null;
  const replyRec = (record.needs_reply as Record<string, unknown>) ?? null;
  const lastMsg = messages[messages.length - 1];
  return {
    id,
    messages,
    passport,
    triage_status: triageRec?.status ? String(triageRec.status) : undefined,
    last_is_me: record.last_is_me != null ? Boolean(record.last_is_me) : Boolean(lastMsg?.is_me),
    needs_reply_code: replyRec?.code ? String(replyRec.code) : null,
    needs_reply_reason: replyRec?.reason ? String(replyRec.reason) : null,
    total_posts: record.posts_count == null ? messages.length : Number(record.posts_count),
    has_more_before: Boolean(record.has_more_before),
    has_more_after: Boolean(record.has_more_after),
    oldest_seq: record.oldest_seq == null ? null : Number(record.oldest_seq),
    newest_seq: record.newest_seq == null ? null : Number(record.newest_seq),
    focus_post_id: record.focus_post_id == null ? (options.focusPostId ?? null) : String(record.focus_post_id),
    focus_found: record.focus_found == null ? undefined : Boolean(record.focus_found),
    partial_window: record.partial_window == null ? undefined : Boolean(record.partial_window),
    sync_incomplete: record.sync_incomplete == null ? undefined : Boolean(record.sync_incomplete),
    me_user_id: record.me_user_id == null ? null : String(record.me_user_id),
  };
}

export async function fetchPassport(id: string): Promise<Passport> {
  return normalizePassport(unwrap<Record<string, unknown>>(await apiFetch<unknown>(`/threads/${enc(id)}/passport`), 'passport')) as Passport;
}

export async function updatePassport(id: string, patch: Partial<ThreadPassport>): Promise<ThreadPassport> {
  return unwrap<ThreadPassport>(await apiFetch<unknown>(`/threads/${enc(id)}/passport`, { method: 'PATCH', body: patch }), 'passport');
}

export async function enrichThreadPassport(id: string): Promise<ThreadPassport> {
  return unwrap<ThreadPassport>(await apiFetch<unknown>(`/threads/${enc(id)}/passport/enrich`, { method: 'POST', body: {} }), 'passport');
}

export function setTriage(id: string, action: string): Promise<{ ok: boolean }> {
  return apiFetch(`/threads/${enc(id)}/triage`, { method: 'POST', body: { action } });
}

export async function explainThread(id: string): Promise<ExplainResult> {
  const raw = await apiFetch<Record<string, unknown>>(`/threads/${enc(id)}/explain`);
  const decObj = raw?.decision && typeof raw.decision === 'object' ? (raw.decision as Record<string, unknown>) : null;
  const ntfObj = raw?.notification_decision && typeof raw.notification_decision === 'object'
    ? (raw.notification_decision as Record<string, unknown>) : null;
  const rawSteps = Array.isArray(raw?.trace) ? raw.trace : (Array.isArray(ntfObj?.steps) ? ntfObj.steps : []);
  const trace = rawSteps.map((item) => {
    const s = (item ?? {}) as Record<string, unknown>;
    const detail = typeof s.detail === 'string' ? s.detail : (typeof s.rule_id === 'string' ? s.rule_id : undefined);
    return {
      step: String(s.name ?? s.step ?? 'step'),
      scope: typeof s.scope === 'string' ? s.scope : undefined,
      matched: Boolean(s.matched),
      ...(detail ? { detail } : {}),
    };
  });
  return {
    thread_id: String(raw?.thread_id ?? id),
    decision: typeof raw?.decision === 'string' ? raw.decision : (decObj?.hidden ? 'hidden' : 'allow'),
    reason: String(raw?.reason ?? raw?.why_hidden ?? decObj?.reason ?? ''),
    audit_id: typeof raw?.audit_id === 'string' ? raw.audit_id : null,
    trace,
  };
}

export function fetchMe(): Promise<MeInfo> {
  return apiFetch<MeInfo>('/me');
}

export async function fetchChannels(options?: { teamId?: string }): Promise<{ channels: ChannelSummary[]; categories?: ChannelCategory[]; categories_source?: string }> {
  const qs = options?.teamId ? `?team_id=${enc(options.teamId)}` : '';
  const raw = await apiFetch<unknown>(`/channels${qs}`);
  const rec = (raw ?? {}) as Record<string, unknown>;
  const channels = list<ChannelSummary>(raw, ['channels', 'items']);
  const categories = Array.isArray(rec.categories) ? rec.categories as ChannelCategory[] : undefined;
  const categories_source = typeof rec.categories_source === 'string' ? rec.categories_source : undefined;
  return { channels, ...(categories ? { categories } : {}), ...(categories_source ? { categories_source } : {}) };
}

export async function fetchChannelThreads(channelId: string): Promise<{ threads: ThreadSummary[] }> {
  const raw = await apiFetch<unknown>(`/channels/${enc(channelId)}/threads?filter=replied`);
  return { threads: list<Record<string, unknown>>(raw, ['items', 'threads']).map(normalizeSummary) };
}
export * from './mmRealtime';

export const markChannelViewed = (channelId: string) =>
  apiFetch<{ ok?: boolean }>(`/channels/${enc(channelId)}/view`, { method: 'POST', body: {} });
export const fetchPresenceMe = () => apiFetch<import('./chatTypes').MyPresenceResponse>('/presence/me');
export const setCustomStatus = ({ clear, ...payload }: { emoji?: string; text?: string; clear?: boolean }) =>
  apiFetch<import('./chatTypes').MyPresenceResponse>('/presence/me/custom', { method: clear ? 'DELETE' : 'PUT', body: payload });
export { sendChatMessageAsync } from './batch2';
