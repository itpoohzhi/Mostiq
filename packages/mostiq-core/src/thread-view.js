// Локальное обнуление счётчика непрочитанных треда (0 запросов в корпоративный MM): watermark local_read_at.
import { markThreadViewed as applyThreadWatermark } from './read-watermark.js';

export { markChannelViewed } from './read-watermark.js';

export function markThreadViewed(db, threadId, { emit, upTo = 0, now = Date.now() } = {}) {
  const res = applyThreadWatermark(db, threadId, { upTo, now });
  if (typeof emit === 'function' && (res.channel_unread > 0 || res.crt_updated)) {
    const payload = { thread_id: res.thread_id, channel_id: res.channel_id, team_id: res.team_id, unread_count: 0 };
    emit('thread.updated', payload);
    emit('thread_updated', payload);
    emit('threads.updated', payload);
    if (res.is_dm) emit('channels.updated', { channel_id: res.channel_id, team_id: res.team_id });
  }
  return {
    ok: true,
    thread_id: res.thread_id,
    channel_id: res.channel_id,
    team_id: res.team_id,
    unread_count: 0,
    was_unread: res.was_unread,
    crt_updated: res.crt_updated,
    is_dm: res.is_dm,
    local_read_at: res.local_read_at,
  };
}
