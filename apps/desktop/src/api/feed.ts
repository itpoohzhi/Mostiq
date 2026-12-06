import { apiFetch } from './client';
import { normalizeMessage } from './threads';
import type { ThreadMessage } from './types';

export interface GlobalFeedPost extends ThreadMessage {
  channel_id: string; channel_name: string; channel_display_name: string;
  channel_type: string; is_dm: boolean; thread_id: string;
}
export interface FeedCursor { before_ts: number; before_id: string }
export interface FeedPage { items: GlobalFeedPost[]; has_more: boolean; next_cursor: FeedCursor | null }
export interface GlobalFeedFilters { channel_ids: string[]; user_ids: string[]; exclude_channel_ids: string[]; exclude_user_ids: string[] }
export const GLOBAL_FEED_FILTERS_KEY = 'mostiq_global_feed_filters_v1';

export interface FeedParams {
  limit?: number; before_ts?: number; before_id?: string; team_id?: string;
  include_muted?: boolean; channel_type?: 'all' | 'channels' | 'dm'; q?: string;
  channel_ids?: string[]; user_ids?: string[];
  exclude_channel_ids?: string[]; exclude_user_ids?: string[];
}

export function normalizeFeedIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  return [...new Set(ids.filter((id): id is string => typeof id === 'string').map((id) => id.trim()).filter((id) => /^[A-Za-z0-9._:-]{1,128}$/.test(id)))];
}

export async function fetchGlobalFeed(params: FeedParams = {}): Promise<FeedPage> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    if (key === 'channel_ids' || key === 'user_ids' || key === 'exclude_channel_ids' || key === 'exclude_user_ids') {
      const unique = normalizeFeedIds(value);
      if (unique.length) query.set(key, unique.join(','));
      continue;
    }
    query.set(key, String(value));
  }
  const raw = await apiFetch<unknown>(`/feed?${query}`);
  if (!raw || typeof raw !== 'object' || !('items' in raw) || !Array.isArray(raw.items)) throw new Error('Некорректная страница ленты');
  const page = raw as Record<string, unknown>;
  const cursor = page.next_cursor as Partial<FeedCursor> | null;
  const nextCursor = cursor && typeof cursor.before_ts === 'number' && typeof cursor.before_id === 'string'
    ? { before_ts: cursor.before_ts, before_id: cursor.before_id } : null;
  return {
    has_more: page.has_more === true && nextCursor !== null, next_cursor: nextCursor,
    items: raw.items.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && typeof item.id === 'string')).map((post) => ({
      ...normalizeMessage(post),
      channel_id: String(post.channel_id ?? ''), channel_name: String(post.channel_name ?? ''),
      channel_display_name: String(post.channel_display_name ?? ''), channel_type: String(post.channel_type ?? ''),
      is_dm: post.is_dm === true || post.channel_type === 'D', thread_id: String(post.thread_id ?? post.root_id ?? post.id),
      reply_count: typeof post.reply_count === 'number' ? post.reply_count : undefined,
    })),
  };
}
