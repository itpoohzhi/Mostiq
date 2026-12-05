const SAFE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export interface NavTarget {
  threadId: string;
  postId: string | null;
}

export function isSafeNavId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_ID_RE.test(value.trim());
}

/** REQ-05: валидация `ui.navigate_thread` (thread_id + опциональный post_id / click.post_id). */
export function parseNavigateEvent(raw: unknown): NavTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const ev = raw as { thread_id?: unknown; post_id?: unknown; click?: { post_id?: unknown } };
  const threadId = typeof ev.thread_id === 'string' ? ev.thread_id.trim() : '';
  if (!SAFE_ID_RE.test(threadId)) return null;
  const rawPost = typeof ev.post_id === 'string'
    ? ev.post_id
    : (typeof ev.click?.post_id === 'string' ? ev.click.post_id : '');
  const postId = rawPost.trim();
  return { threadId, postId: postId && SAFE_ID_RE.test(postId) ? postId : null };
}

export interface ChannelNavTarget {
  channelId: string;
  postId: string | null;
}

/** REQ-10: валидация `ui.navigate_channel` (channel_id + опциональный post_id / click.post_id). */
export function parseNavigateChannelEvent(raw: unknown): ChannelNavTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const ev = raw as { channel_id?: unknown; post_id?: unknown; click?: { channel_id?: unknown; post_id?: unknown } };
  const rawChannel = typeof ev.channel_id === 'string'
    ? ev.channel_id
    : (typeof ev.click?.channel_id === 'string' ? ev.click.channel_id : '');
  const channelId = rawChannel.trim();
  if (!SAFE_ID_RE.test(channelId)) return null;
  const rawPost = typeof ev.post_id === 'string'
    ? ev.post_id
    : (typeof ev.click?.post_id === 'string' ? ev.click.post_id : '');
  const postId = rawPost.trim();
  return { channelId, postId: postId && SAFE_ID_RE.test(postId) ? postId : null };
}
