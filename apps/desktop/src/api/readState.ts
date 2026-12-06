// UX-v19 REQ-05: тонкие обёртки локального прочтения (POST /threads/:id/view, /channels/:id/view). Только локальный Core.
import { apiFetch } from './client';

export interface ReadStateResponse {
  ok?: boolean;
  thread_id?: string;
  channel_id?: string;
  unread_count?: number;
  was_unread?: number;
  updated_threads?: number;
  is_dm?: boolean;
  local_read_at?: number;
}

const enc = (id: string) => encodeURIComponent(String(id || '').trim());

export function markThreadViewed(threadId: string, upTo?: number): Promise<ReadStateResponse | null> {
  if (!String(threadId || '').trim()) return Promise.resolve(null);
  return apiFetch<ReadStateResponse>(`/threads/${enc(threadId)}/view`, { method: 'POST', body: upTo ? { up_to: upTo } : {} });
}

export function markChannelViewed(channelId: string, upTo?: number): Promise<ReadStateResponse | null> {
  if (!String(channelId || '').trim()) return Promise.resolve(null);
  return apiFetch<ReadStateResponse>(`/channels/${enc(channelId)}/view`, { method: 'POST', body: upTo ? { up_to: upTo } : {} });
}

const DEDUPE_WINDOW_MS = 2000;
const recentChannelViews = new Map<string, { at: number; promise: Promise<ReadStateResponse | null> }>();

/** Один POST на «визит» канала: повторные вызовы из ChannelBrowser/ChannelFeedPanel/CrossLink в окне склеиваются. */
export function markChannelViewedOnce(channelId: string, windowMs = DEDUPE_WINDOW_MS): Promise<ReadStateResponse | null> {
  const id = String(channelId || '').trim();
  if (!id) return Promise.resolve(null);
  const now = Date.now();
  const prev = recentChannelViews.get(id);
  if (prev && now - prev.at < windowMs) return prev.promise;
  const promise = markChannelViewed(id).catch(() => { recentChannelViews.delete(id); return null; });
  recentChannelViews.set(id, { at: now, promise });
  return promise;
}

/** Визит закончен (выход из канала): следующий вход снова отправит POST. */
export function forgetChannelView(channelId: string): void {
  recentChannelViews.delete(String(channelId || '').trim());
}

export function resetChannelViewDedupe(): void {
  recentChannelViews.clear();
}
