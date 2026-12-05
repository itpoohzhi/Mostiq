// Чистый идемпотентный upsert/delete постов Mattermost в SQLite (posts, threads, posts_fts).
import { syncPostReactionsSnapshot } from './reactions-store.js';
import { str, num, lower, jsonText, preview } from './util.js';
import { dropUnclosedMarkers } from './notification-dto.js';
import { computeActivityAt } from './crt-eligibility.js';

function parseRawPost(rawPost) {
  if (!rawPost) return null;
  if (typeof rawPost === 'string') {
    try {
      const parsed = JSON.parse(rawPost);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return typeof rawPost === 'object' ? rawPost : null;
}

function sanitizePostProps(raw, rootId) {
  const src = raw.props && typeof raw.props === 'object' && !Array.isArray(raw.props) ? raw.props : {};
  const fromWebhook = src.from_webhook === true || src.from_webhook === 'true';
  const isBot = src.is_bot === true || src.is_bot === 'true';
  return {
    ...(typeof src.reply_to_post_id === 'string' && src.reply_to_post_id ? { reply_to_post_id: src.reply_to_post_id } : {}),
    ...(rootId ? { root_id: rootId } : {}),
    ...(Array.isArray(src.attachments) ? { attachments: src.attachments } : {}),
    ...(fromWebhook ? { from_webhook: true } : {}),
    ...((src.from_bot === true || src.from_bot === 'true') ? { from_bot: true } : {}),
    ...(isBot ? { is_bot: true } : {}),
    ...(typeof src.override_username === 'string' && src.override_username.trim() ? { override_username: src.override_username.trim() } : {}),
    ...(typeof src.override_icon_url === 'string' && src.override_icon_url.trim() ? { override_icon_url: src.override_icon_url.trim() } : {}),
  };
}

export function normalizeMmPost(rawPost) {
  const raw = parseRawPost(rawPost);
  if (!raw) return null;
  const id = str(raw.id || raw.post_id).trim();
  if (!id) return null;
  const rootId = str(raw.root_id || raw.rootId).trim();
  const createAt = num(raw.create_at, 0);
  const updateAt = num(raw.update_at, createAt);
  const message = str(raw.message);
  const fileIds = Array.isArray(raw.file_ids) ? raw.file_ids.filter((v) => typeof v === 'string' && v) : [];
  return {
    id,
    root_id: rootId,
    thread_id: rootId || id,
    channel_id: str(raw.channel_id).trim(),
    user_id: str(raw.user_id).trim(),
    create_at: createAt,
    update_at: updateAt,
    message,
    message_lower: lower(message),
    type: str(raw.type),
    reply_count: num(raw.reply_count, 0),
    props_json: jsonText(sanitizePostProps(raw, rootId), {}),
    file_ids_json: jsonText(fileIds, []),
  };
}

function runInSavepoint(db, name, fn) {
  db.exec(`SAVEPOINT ${name}`);
  try {
    const result = fn();
    db.exec(`RELEASE SAVEPOINT ${name}`);
    return result;
  } catch (err) {
    try {
      db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
      db.exec(`RELEASE SAVEPOINT ${name}`);
    } catch { /* ignore */ }
    throw err;
  }
}

function syncPostFts(db, postId, threadId, messageLower) {
  try {
    db.prepare('DELETE FROM posts_fts WHERE post_id = ?').run(postId);
    db.prepare('INSERT INTO posts_fts(post_id, thread_id, message_lower) VALUES(?, ?, ?)').run(postId, threadId, messageLower);
  } catch { /* FTS5 опциональна в урезанных тестовых БД */ }
}

function upsertThreadOnNewPost(db, post, { unreadDelta, now, meId }) {
  const title = dropUnclosedMarkers(preview(post.message, 120)) || post.thread_id;
  const ts = post.create_at || now;
  const replyTs = post.thread_id && post.id !== post.thread_id ? ts : 0;
  db.prepare(`
    INSERT INTO threads(
      id, channel_id, root_post_id, author_id, title, reply_count,
      participants_json, first_post_at, last_post_at, last_reply_at, unread_count,
      mentions_count, is_following, updated_at
    )
    VALUES(?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, 0, 0, ?)
    ON CONFLICT(id) DO UPDATE SET
      channel_id = COALESCE(NULLIF(threads.channel_id, ''), excluded.channel_id),
      author_id = CASE
        WHEN ? = threads.id AND excluded.author_id <> '' THEN excluded.author_id
        ELSE COALESCE(NULLIF(threads.author_id, ''), excluded.author_id)
      END,
      title = CASE
        WHEN ? = threads.id AND excluded.title <> '' THEN excluded.title
        ELSE COALESCE(NULLIF(threads.title, ''), excluded.title)
      END,
      first_post_at = CASE
        WHEN threads.first_post_at > 0 AND excluded.first_post_at > 0 THEN MIN(threads.first_post_at, excluded.first_post_at)
        ELSE MAX(threads.first_post_at, excluded.first_post_at)
      END,
      last_post_at = MAX(threads.last_post_at, excluded.last_post_at),
      last_reply_at = MAX(threads.last_reply_at, excluded.last_reply_at),
      reply_count = MAX(
        threads.reply_count,
        excluded.reply_count,
        MAX(0, (SELECT COUNT(*) - 1 FROM posts WHERE thread_id = threads.id))
      ),
      unread_count = threads.unread_count + excluded.unread_count,
      updated_at = MAX(threads.updated_at, excluded.updated_at)
  `).run(
    post.thread_id, post.channel_id, post.thread_id, post.user_id, title, post.reply_count,
    ts, ts, replyTs, unreadDelta, now, post.id, post.id,
  );
  syncCrtThreadOnNewPost(db, post, { ts, replyTs, unreadDelta, now, meId });
}

function readCrtIntent(db, threadId) {
  try {
    return db.prepare('SELECT author_id, reply_count, is_following, explicit_follow, explicit_unfollow FROM threads WHERE id = ?').get(threadId) || {};
  } catch { return {}; }
}

function isMeInvolved(db, post, intent, meId) {
  if (!meId) return false;
  if (intent.author_id === meId || post.user_id === meId) return true;
  const me = db.prepare('SELECT username FROM users WHERE id = ?').get(meId);
  const name = str(me?.username).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (name && new RegExp(`(^|[^\\w.-])@${name}(?![\\w.-])`, 'i').test(post.message)) return true;
  return Boolean(db.prepare('SELECT 1 FROM posts WHERE thread_id = ? AND user_id = ? LIMIT 1').get(post.thread_id, meId));
}

// Подписка CRT: корень без ответов сам не подписывается; ответ подписывает автора/участника/упомянутого;
// явная отписка сильнее автоподписки; explicit_follow/explicit_unfollow здесь никогда не пишутся.
function shouldFollowCrt(db, post, isReply, meId) {
  const intent = readCrtIntent(db, post.thread_id);
  if (Number(intent.explicit_unfollow) === 1) return false;
  if (Number(intent.explicit_follow) === 1) return true;
  if (Math.max(num(intent.reply_count, 0), post.reply_count, isReply) < 1) return false;
  return Number(intent.is_following) === 1 || isMeInvolved(db, post, intent, meId);
}

function syncCrtThreadOnNewPost(db, post, { ts, replyTs, unreadDelta, now, meId }) {
  try {
    const hasCrtTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mm_crt_threads'").get();
    if (!hasCrtTable) return;
    const isReply = replyTs > 0 ? 1 : 0;
    const intent = readCrtIntent(db, post.thread_id);
    const explicitUnfollow = Number(intent.explicit_unfollow) === 1;
    const follow = shouldFollowCrt(db, post, isReply, meId) ? 1 : 0;
    const effectiveUnreadDelta = explicitUnfollow ? 0 : unreadDelta;
    const replyCount = Math.max(num(intent.reply_count, 0), post.reply_count, isReply);
    const activityAt = computeActivityAt({ last_reply_at: replyTs, create_at: ts });
    if (follow) db.prepare('UPDATE threads SET is_following = 1 WHERE id = ? AND explicit_unfollow = 0').run(post.thread_id);
    const upd = db.prepare(`
      UPDATE mm_crt_threads
      SET
        is_following = CASE WHEN ? = 1 THEN 0 WHEN ? = 1 THEN 1 ELSE is_following END,
        last_post_at = MAX(last_post_at, ?),
        last_reply_at = MAX(last_reply_at, ?),
        activity_at = MAX(activity_at, ?),
        reply_count = MAX(reply_count + ?, ?, MAX(0, (SELECT COUNT(*) - 1 FROM posts WHERE thread_id = mm_crt_threads.thread_id))),
        unread_replies = unread_replies + ?,
        unread = unread_replies + ? + unread_mentions,
        updated_at = MAX(updated_at, ?)
      WHERE thread_id = ?
    `).run(
      explicitUnfollow ? 1 : 0, follow, ts, replyTs, activityAt,
      isReply, replyCount, effectiveUnreadDelta, effectiveUnreadDelta, now, post.thread_id,
    );
    if (upd.changes === 0 && follow) {
      db.prepare(`
        INSERT OR IGNORE INTO mm_crt_threads(
          thread_id, team_id, channel_id, root_post_id, reply_count,
          is_following, last_reply_at, last_post_at, activity_at,
          unread, unread_replies, unread_mentions, projection_seq, updated_at
        )
        VALUES(?, COALESCE((SELECT team_id FROM channels WHERE id = ?), ''), ?, ?, ?, 1, ?, ?, ?, ?, ?, 0, 0, ?)
      `).run(
        post.thread_id, post.channel_id, post.channel_id, post.thread_id, replyCount,
        replyTs, ts, activityAt, effectiveUnreadDelta, effectiveUnreadDelta, now,
      );
    }
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='crt_page_snapshot'").get()) {
      db.prepare('UPDATE crt_page_snapshot SET activity_at = MAX(activity_at, ?) WHERE thread_id = ?').run(activityAt, post.thread_id);
    }
  } catch { /* опциональная таблица CRT в урезанных тестовых БД */ }
}

function updateExistingPost(db, existing, post, now) {
  const prevUpdate = num(existing.update_at, 0);
  if (post.update_at > 0 && prevUpdate > post.update_at) {
    return { inserted: false, updated: false, deduplicated: true, post_id: post.id, thread_id: existing.thread_id, channel_id: existing.channel_id, seq: num(existing.seq, 0) };
  }
  const changed = existing.message !== post.message
    || existing.props_json !== post.props_json
    || existing.file_ids_json !== post.file_ids_json
    || post.update_at > prevUpdate;
  if (changed) {
    db.prepare(`
      UPDATE posts
      SET message = ?, message_lower = ?, props_json = ?, file_ids_json = ?, update_at = MAX(update_at, ?)
      WHERE id = ?
    `).run(post.message, post.message_lower, post.props_json, post.file_ids_json, post.update_at, post.id);
    if (existing.message !== post.message) syncPostFts(db, post.id, existing.thread_id, post.message_lower);
  }
  if (post.reply_count > 0 || changed) {
    db.prepare('UPDATE threads SET reply_count = MAX(reply_count, ?), updated_at = MAX(updated_at, ?) WHERE id = ?')
      .run(post.reply_count, now, existing.thread_id);
  }
  return { inserted: false, updated: changed, deduplicated: !changed, post_id: post.id, thread_id: existing.thread_id, channel_id: existing.channel_id || post.channel_id, seq: num(existing.seq, 0) };
}

function upsertNormalizedPost(db, post, { incrementUnread = true, meId = '', now = Date.now() } = {}) {
  return runInSavepoint(db, 'mm_post_upsert', () => {
    const existing = db.prepare('SELECT seq, thread_id, channel_id, message, props_json, file_ids_json, update_at FROM posts WHERE id = ?').get(post.id);
    if (existing) return updateExistingPost(db, existing, post, now);
    const res = db.prepare(`
      INSERT INTO posts(id, thread_id, channel_id, user_id, create_at, update_at, message, message_lower, type, props_json, file_ids_json, is_burst, burst_id)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
    `).run(
      post.id, post.thread_id, post.channel_id, post.user_id, post.create_at, post.update_at,
      post.message, post.message_lower, post.type, post.props_json, post.file_ids_json,
    );
    const unreadDelta = incrementUnread && (!meId || post.user_id !== meId) ? 1 : 0;
    upsertThreadOnNewPost(db, post, { unreadDelta, now, meId });
    syncPostFts(db, post.id, post.thread_id, post.message_lower);
    return { inserted: true, updated: false, deduplicated: false, post_id: post.id, thread_id: post.thread_id, channel_id: post.channel_id, seq: num(res.lastInsertRowid, 0) };
  });
}

export function upsertMmPost(db, rawPost, opts = {}) {
  const parsed = parseRawPost(rawPost);
  const post = normalizeMmPost(parsed);
  if (!post) {
    return { inserted: false, updated: false, deduplicated: false, skipped: true, post_id: '', thread_id: '', channel_id: '', seq: 0 };
  }
  const res = upsertNormalizedPost(db, post, opts);
  const rawReactions = parsed?.metadata?.reactions || parsed?.reactions;
  if (Array.isArray(rawReactions)) {
    syncPostReactionsSnapshot(db, post.id, rawReactions, { now: opts.now });
  }
  return res;
}

export function upsertMmPostsBatch(db, rawPosts, opts = {}) {
  const list = (Array.isArray(rawPosts) ? rawPosts : [])
    .map(normalizeMmPost)
    .filter(Boolean)
    .sort((a, b) => a.create_at - b.create_at);
  const summary = { inserted: 0, updated: 0, deduplicated: 0, touched_thread_ids: [] };
  if (!list.length) return summary;
  const touched = new Set();
  runInSavepoint(db, 'mm_posts_batch', () => {
    for (const post of list) {
      const res = upsertNormalizedPost(db, post, opts);
      if (res.inserted) summary.inserted += 1;
      else if (res.updated) summary.updated += 1;
      else if (res.deduplicated) summary.deduplicated += 1;
      if (res.thread_id) touched.add(res.thread_id);
    }
  });
  summary.touched_thread_ids = [...touched];
  return summary;
}

export function deleteMmPost(db, postOrId, { now = Date.now() } = {}) {
  const raw = parseRawPost(postOrId);
  const postId = str(raw?.id || raw?.post_id || (!raw && typeof postOrId === 'string' ? postOrId : '')).trim();
  if (!postId) return { deleted: false, post_id: '', thread_id: '', channel_id: '' };
  return runInSavepoint(db, 'mm_post_delete', () => {
    const existing = db.prepare('SELECT id, thread_id, channel_id FROM posts WHERE id = ?').get(postId);
    if (!existing) return { deleted: false, post_id: postId, thread_id: '', channel_id: '' };
    db.prepare('DELETE FROM posts WHERE id = ?').run(postId);
    try { db.prepare('DELETE FROM posts_fts WHERE post_id = ?').run(postId); } catch { /* fts optional */ }
    const agg = db.prepare('SELECT COUNT(*) AS c, COALESCE(MAX(create_at), 0) AS last_at FROM posts WHERE thread_id = ?').get(existing.thread_id);
    db.prepare('UPDATE threads SET reply_count = ?, last_post_at = CASE WHEN ? > 0 THEN ? ELSE last_post_at END, updated_at = MAX(updated_at, ?) WHERE id = ?')
      .run(Math.max(0, num(agg?.c, 0) - 1), num(agg?.last_at, 0), num(agg?.last_at, 0), now, existing.thread_id);
    return { deleted: true, post_id: postId, thread_id: existing.thread_id, channel_id: existing.channel_id };
  });
}

export function markChannelViewed(db, channelId, { now = Date.now() } = {}) {
  const cid = str(channelId).trim();
  if (!cid) return { ok: false, channel_id: '', updated_threads: 0 };
  const res = db.prepare('UPDATE threads SET unread_count = 0, updated_at = MAX(updated_at, ?) WHERE channel_id = ? AND unread_count > 0').run(now, cid);
  const crt = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mm_crt_threads'").get()
    ? db.prepare('UPDATE mm_crt_threads SET unread = 0, unread_replies = 0, unread_mentions = 0, updated_at = MAX(updated_at, ?) WHERE channel_id = ? AND (unread <> 0 OR unread_replies <> 0 OR unread_mentions <> 0)').run(now, cid) : null;
  return { ok: true, channel_id: cid, updated_threads: num(res.changes, 0), updated_crt: num(crt?.changes, 0) };
}
