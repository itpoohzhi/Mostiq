import type { ThreadMessage } from './types';

export interface FeedCursor { before_ts: number; before_id: string }
/** Курсор догона (order=asc): посты строго новее (after_ts, after_id). */
export interface FeedAfterCursor { after_ts: number; after_id: string }
export type FeedOrder = 'asc' | 'desc';

/** Пост общей ленты v2: контекст ответа (тред, автор корня) и отображаемое имя канала. */
export interface GlobalFeedItemV2 extends ThreadMessage {
  channel_id: string;
  channel_name: string;
  channel_display_name: string;
  channel_type: string;
  is_dm: boolean;
  thread_id: string;
  is_reply?: boolean;
  thread_title?: string | null;
  root_author?: string | null;
}

export interface GlobalFeedResponseV2 {
  items: GlobalFeedItemV2[];
  /** Есть более старые посты (курсор — next_cursor). */
  has_more: boolean;
  next_cursor: FeedCursor | null;
  /** Только для запроса с after: есть ли ещё более новые посты. */
  next_after: FeedAfterCursor | null;
  order: FeedOrder;
}
