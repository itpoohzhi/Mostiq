import { apiFetch } from './client';
import type { ThreadMessage, ThreadSummary } from './types';

export interface ChannelPostsPage {
  channel_id: string;
  posts: ThreadMessage[];
  has_more_before: boolean;
  has_more_after: boolean;
  focus_post_id?: string;
}

export interface ChannelNotifyPatch {
  notify_enabled?: boolean | number;
  sound_enabled?: boolean | number;
  is_alert?: boolean | number;
}

export interface ThreadNotifyPatch {
  notify_enabled?: boolean | number | null;
  sound_enabled?: boolean | number | null;
  expected_revision?: number;
}

export function fetchChannelPosts(
  channelId: string,
  opts: { limit?: number; before?: number; after?: number; aroundPostId?: string } = {},
): Promise<ChannelPostsPage> {
  const q = new URLSearchParams();
  if (opts.limit != null) q.set('limit', String(opts.limit));
  if (opts.before != null) q.set('before', String(opts.before));
  if (opts.after != null) q.set('after', String(opts.after));
  if (opts.aroundPostId) q.set('around_post_id', opts.aroundPostId);
  const qs = q.toString();
  return apiFetch<ChannelPostsPage>(`/channels/${encodeURIComponent(channelId)}/posts${qs ? `?${qs}` : ''}`);
}

export function fetchRepliedChannelThreads(channelId: string, limit = 100): Promise<{ threads?: ThreadSummary[]; items?: ThreadSummary[] }> {
  return apiFetch(`/channels/${encodeURIComponent(channelId)}/threads?filter=replied&limit=${encodeURIComponent(String(limit))}`);
}

export function patchChannelNotifications(channelId: string, patch: ChannelNotifyPatch): Promise<Record<string, unknown>> {
  return apiFetch(`/channels/${encodeURIComponent(channelId)}/notifications`, { method: 'PATCH', body: patch });
}

export function patchThreadNotifications(threadId: string, patch: ThreadNotifyPatch): Promise<Record<string, unknown>> {
  return apiFetch(`/threads/${encodeURIComponent(threadId)}/notifications`, { method: 'PATCH', body: patch });
}

export interface PostContextInfo {
  ok: boolean;
  post_id: string;
  thread_id: string;
  root_id: string;
  channel_id: string;
  channel_type: string;
  channel_name: string;
}

export function resolvePostContext(postId: string): Promise<PostContextInfo> {
  return apiFetch<PostContextInfo>(`/posts/${encodeURIComponent(postId)}/context`);
}
