// UX-v19 REQ-05: WS-события прочтения (viewed/read_changed/thread_updated) → локальные watermark + SSE-паритет.
// Только локальная SQLite; в Mattermost ничего не пишем. Свои посты не считаются непрочитанными (readMeUserId).
import { markChannelViewed, markThreadViewed, safeMeUserId } from './read-watermark.js';
import { num, str } from './util.js';

export const REALTIME_READ_EVENTS = new Set(['channel_viewed', 'multiple_channels_viewed', 'thread_read_changed', 'thread_updated']);

export const readMeId = (db) => (db ? safeMeUserId(db) : '');

function parseObject(value) {
  if (value && typeof value === 'object') return value;
  try { const parsed = JSON.parse(str(value)); return parsed && typeof parsed === 'object' ? parsed : null; } catch { return null; }
}

function emitThreadRead(emit, res) {
  if (!emit) return;
  const payload = { thread_id: res.thread_id, channel_id: res.channel_id, team_id: res.team_id, unread_count: 0 };
  emit('thread_updated', payload);
  emit('threads.updated', payload);
  if (res.is_dm) emit('channels.updated', { channel_id: res.channel_id, team_id: res.team_id });
}

function viewThread(db, threadId, { upTo, now, emit }) {
  try {
    emitThreadRead(emit, markThreadViewed(db, threadId, { upTo, now }));
  } catch { /* тред ещё не синхронизирован локально — нечего отмечать */ }
}

function viewChannel(db, channelId, { upTo, now, emit }) {
  const id = str(channelId).trim();
  if (!id) return;
  const res = markChannelViewed(db, id, { upTo, now });
  if (!res.ok || !emit) return;
  if (res.updated_threads > 0 || res.updated_crt > 0) emit('channel_viewed', { channel_id: res.channel_id, updated_threads: res.updated_threads });
  emit('channels.updated', { channel_id: res.channel_id });
  emit('threads.updated', { channel_id: res.channel_id });
}

/** Возвращает true, если событие обработано как событие прочтения. */
export function handleRealtimeReadEvent(db, msg, { now = Date.now(), emit = null } = {}) {
  if (!db || !msg) return false;
  const event = str(msg.event);
  const data = msg.data && typeof msg.data === 'object' ? msg.data : {};
  const ctx = { now, emit };
  if (event === 'channel_viewed') {
    viewChannel(db, data.channel_id || msg.broadcast?.channel_id, { ...ctx, upTo: 0 });
  } else if (event === 'multiple_channels_viewed') {
    const times = parseObject(data.channel_times) || {};
    for (const [channelId, ts] of Object.entries(times)) viewChannel(db, channelId, { ...ctx, upTo: num(ts, 0) });
  } else if (event === 'thread_read_changed') {
    // Сервер сообщает, что тред прочитан в другом клиенте: гасим только при нулевых счётчиках.
    const read = num(data.unread_replies, -1) === 0 && num(data.unread_mentions, -1) === 0;
    const threadId = str(data.thread_id).trim();
    if (read && threadId) viewThread(db, threadId, { ...ctx, upTo: num(data.timestamp, 0) });
    else if (threadId) emit?.('threads.updated', { thread_id: threadId, channel_id: str(data.channel_id) });
  } else if (event === 'thread_updated') {
    const thread = parseObject(data.thread) || {};
    const threadId = str(thread.id || data.thread_id).trim();
    if (!threadId) return true;
    const read = thread.unread_replies !== undefined && num(thread.unread_replies, -1) === 0 && num(thread.unread_mentions, 0) === 0;
    if (read) viewThread(db, threadId, { ...ctx, upTo: num(thread.last_viewed_at, 0) });
    else emit?.('threads.updated', { thread_id: threadId, channel_id: str(thread.post?.channel_id || data.channel_id) });
  } else {
    return false;
  }
  return true;
}
