// UX-v19 REQ-05: единый сервис монотонной локальной отметки прочитанного (local_read_at).
// Только локальная SQLite: ни одного write-запроса в Mattermost. Потолок watermark — max(now, upTo, last_*_at).
import { readMeUserId } from './identity.js';
import { fail, num, str } from './util.js';

/** Канонический me_user_id (identity.js) без исключений в урезанных тестовых БД. */
export function safeMeUserId(db) {
  try { return str(readMeUserId(db)); } catch { return ''; }
}

const hasCrtTable = (db) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mm_crt_threads'").get());

function atomically(db, fn) {
  db.exec('SAVEPOINT read_watermark');
  try {
    const out = fn();
    db.exec('RELEASE SAVEPOINT read_watermark');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK TO SAVEPOINT read_watermark'); db.exec('RELEASE SAVEPOINT read_watermark'); } catch { /* ignore */ }
    throw err;
  }
}

const CRT_CLEAR_SQL = 'unread = 0, unread_replies = 0, unread_mentions = 0, local_read_at = MAX(local_read_at, ?)';

/** Максимум local_read_at треда и его канала: всё, что создано не позже, считается прочитанным. */
export function readLocalReadAt(db, threadId, channelId) {
  const t = threadId ? db.prepare('SELECT local_read_at AS v FROM threads WHERE id = ?').get(threadId) : null;
  const c = channelId ? db.prepare('SELECT local_read_at AS v FROM channels WHERE id = ?').get(channelId) : null;
  return Math.max(num(t?.v, 0), num(c?.v, 0));
}

/** Нужно ли считать пост непрочитанным: не свой и новее watermark треда/канала. */
export function shouldCountUnread(db, post, { meId = '', now = Date.now() } = {}) {
  if (meId && post.user_id === meId) return false;
  return (post.create_at || now) > readLocalReadAt(db, post.thread_id, post.channel_id);
}

/** Удаление поста: безопасно уменьшаем unread (не ниже 0) только если пост реально был непрочитанным. */
export function decrementUnreadForDeletedPost(db, post, { meId = '' } = {}) {
  if (!post || (meId && post.user_id === meId)) return false;
  const th = db.prepare('SELECT unread_count FROM threads WHERE id = ?').get(post.thread_id);
  if (!th || num(th.unread_count, 0) <= 0) return false;
  if (num(post.create_at, 0) <= readLocalReadAt(db, post.thread_id, post.channel_id)) return false;
  db.prepare('UPDATE threads SET unread_count = MAX(0, unread_count - 1) WHERE id = ?').run(post.thread_id);
  if (hasCrtTable(db)) {
    db.prepare('UPDATE mm_crt_threads SET unread_replies = MAX(0, unread_replies - 1), unread = MAX(0, unread_replies - 1) + unread_mentions WHERE thread_id = ? AND unread_replies > 0').run(post.thread_id);
  }
  return true;
}

export function markThreadViewed(db, threadId, { upTo = 0, now = Date.now() } = {}) {
  const id = str(threadId).trim();
  if (!id) throw fail(400, 'THREAD_ID_REQUIRED', 'Обязателен thread_id');
  const crtTable = hasCrtTable(db);
  const th = db.prepare('SELECT id, channel_id, unread_count, last_post_at, local_read_at FROM threads WHERE id = ?').get(id);
  const crt = crtTable
    ? db.prepare('SELECT channel_id, last_reply_at, last_post_at, local_read_at, unread, unread_replies, unread_mentions FROM mm_crt_threads WHERE thread_id = ?').get(id)
    : null;
  if (!th && !crt) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${id} не найден`);
  const channelId = str(th?.channel_id || crt?.channel_id);
  const ch = channelId ? db.prepare('SELECT team_id, type FROM channels WHERE id = ?').get(channelId) : null;
  const isDm = str(ch?.type) === 'D';
  const wm = Math.max(num(now, 0), num(upTo, 0), num(th?.last_post_at, 0), num(crt?.last_reply_at, 0), num(crt?.last_post_at, 0), num(th?.local_read_at, 0), num(crt?.local_read_at, 0));
  const wasUnread = Math.max(0, num(th?.unread_count, 0));
  const crtWasUnread = Boolean(crt && (num(crt.unread) !== 0 || num(crt.unread_replies) !== 0 || num(crt.unread_mentions) !== 0));
  let clearedThreads = 0;
  const dmUnread = isDm ? num(db.prepare('SELECT COUNT(*) AS c FROM threads WHERE channel_id = ? AND unread_count > 0').get(channelId)?.c, 0) : 0;
  atomically(db, () => {
    const where = isDm ? 'channel_id = ?' : 'id = ?';
    const crtWhere = isDm ? 'channel_id = ?' : 'thread_id = ?';
    const arg = isDm ? channelId : id;
    clearedThreads = num(db.prepare(`UPDATE threads SET unread_count = 0, local_read_at = MAX(local_read_at, ?) WHERE ${where}`).run(wm, arg).changes, 0);
    if (crtTable) db.prepare(`UPDATE mm_crt_threads SET ${CRT_CLEAR_SQL} WHERE ${crtWhere}`).run(wm, arg);
    if (isDm) db.prepare('UPDATE channels SET local_read_at = MAX(local_read_at, ?) WHERE id = ?').run(wm, channelId);
  });
  return {
    ok: true, thread_id: id, channel_id: channelId, team_id: str(ch?.team_id), channel_type: str(ch?.type), is_dm: isDm,
    unread_count: 0, was_unread: wasUnread, crt_updated: crtWasUnread, cleared_threads: clearedThreads, channel_unread: Math.max(wasUnread, dmUnread), local_read_at: wm,
  };
}

export function markChannelViewed(db, channelId, { upTo = 0, now = Date.now() } = {}) {
  const cid = str(channelId).trim();
  if (!cid) return { ok: false, channel_id: '', updated_threads: 0, updated_crt: 0 };
  const crtTable = hasCrtTable(db);
  const maxThread = db.prepare('SELECT COALESCE(MAX(last_post_at), 0) AS v FROM threads WHERE channel_id = ?').get(cid);
  const maxCrt = crtTable ? db.prepare('SELECT COALESCE(MAX(MAX(last_post_at, last_reply_at)), 0) AS v FROM mm_crt_threads WHERE channel_id = ?').get(cid) : null;
  const ch = db.prepare('SELECT local_read_at, type FROM channels WHERE id = ?').get(cid);
  const wm = Math.max(num(now, 0), num(upTo, 0), num(maxThread?.v, 0), num(maxCrt?.v, 0), num(ch?.local_read_at, 0));
  let updatedThreads = 0;
  let updatedCrt = 0;
  atomically(db, () => {
    updatedThreads = num(db.prepare('SELECT COUNT(*) AS c FROM threads WHERE channel_id = ? AND unread_count > 0').get(cid)?.c, 0);
    updatedCrt = crtTable ? num(db.prepare('SELECT COUNT(*) AS c FROM mm_crt_threads WHERE channel_id = ? AND (unread <> 0 OR unread_replies <> 0 OR unread_mentions <> 0)').get(cid)?.c, 0) : 0;
    db.prepare('UPDATE channels SET local_read_at = MAX(local_read_at, ?) WHERE id = ?').run(wm, cid);
    db.prepare('UPDATE threads SET unread_count = 0, local_read_at = MAX(local_read_at, ?) WHERE channel_id = ?').run(wm, cid);
    if (crtTable) db.prepare(`UPDATE mm_crt_threads SET ${CRT_CLEAR_SQL} WHERE channel_id = ?`).run(wm, cid);
  });
  return { ok: true, channel_id: cid, channel_type: str(ch?.type), updated_threads: updatedThreads, updated_crt: updatedCrt, local_read_at: wm };
}
