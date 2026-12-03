// Локальное обнуление счётчика непрочитанных треда (0 запросов в корпоративный MM).
import { markCrtThreadViewed } from './crt-projection.js';
import { fail, num, str } from './util.js';

export function markThreadViewed(db, threadId, { emit } = {}) {
  const id = str(threadId).trim();
  if (!id) throw fail(400, 'THREAD_ID_REQUIRED', 'Обязателен thread_id');
  const row = db.prepare('SELECT id, channel_id, unread_count FROM threads WHERE id = ?').get(id);
  if (!row) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${id} не найден`);

  const wasUnread = Math.max(0, num(row.unread_count, 0));
  const channelId = str(row.channel_id);
  const ch = channelId ? db.prepare('SELECT team_id FROM channels WHERE id = ?').get(channelId) : null;
  const teamId = str(ch?.team_id);

  if (wasUnread > 0) {
    db.prepare('UPDATE threads SET unread_count = 0 WHERE id = ?').run(id);
  }
  const crtUpdated = markCrtThreadViewed(db, id);

  if (typeof emit === 'function' && (wasUnread > 0 || crtUpdated)) {
    const payload = { thread_id: id, channel_id: channelId, team_id: teamId, unread_count: 0 };
    emit('thread.updated', payload);
    emit('thread_updated', payload);
  }
  return {
    ok: true,
    thread_id: id,
    channel_id: channelId,
    team_id: teamId,
    unread_count: 0,
    was_unread: wasUnread,
    crt_updated: Boolean(crtUpdated),
  };
}
