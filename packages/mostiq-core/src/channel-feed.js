// Лента канала (хронологические сообщения create_at ASC) + выборка тредов с reply_count > 0 по last_reply_at DESC.
import { queryThreadPinPage } from './pins-store.js';
import { getReactionsByPostIds } from './reactions-store.js';
import { dedupeInboxRows } from './inbox-grouping.js';
import { getPassport } from './passport.js';
import { dmLastPost, threadIdentityFields } from './thread-identity.js';
import { readMeUserId } from './identity.js';
import { resolveChannelDisplay } from './passport-auto.js';
import { userDisplayName } from './normalize.js';
import { enrichReplyMeta, extractWebhookMeta, resolvePostRootId } from './reply-meta.js';
import { RAW_DM_RE, authorFields, safeAuthorLabel } from './author-label.js';
import { clampInt, fail, num, parseJson, preview, str } from './util.js';

const cleanLabel = safeAuthorLabel;

function hasUsersTable(db) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='users'").get());
}

export function queryRepliedThreadRows(db, { channelId = null, limit = 200 } = {}) {
  const max = clampInt(limit, 1, 500, 200);
  return queryThreadPinPage(db, { whereSql: channelId ? 't.channel_id = ? AND t.reply_count > 0' : 't.reply_count > 0', args: channelId ? [str(channelId)] : [], limit: max });
}

export function listRepliedChannelThreads(db, channelId, { limit = 200 } = {}) {
  const chId = str(channelId).trim();
  const rows = queryRepliedThreadRows(db, { channelId: chId, limit });
  const ch = db.prepare('SELECT id, name, display_name, resolved_display_name, type, peer_user_id, notify_enabled, sound_enabled, is_alert FROM channels WHERE id = ?').get(chId);
  const meId = str(readMeUserId(db));
  const firstStmt = db.prepare('SELECT message, props_json, type, user_id FROM posts WHERE thread_id = ? ORDER BY create_at ASC, seq ASC LIMIT 1');
  const lastStmt = db.prepare('SELECT message, user_id FROM posts WHERE thread_id = ? ORDER BY create_at DESC, seq DESC LIMIT 1');
  const dmLast = str(ch?.type) === 'D' ? dmLastPost(db, chId) : null;
  const mapped = rows.map((t) => ({
    // REQ-01 UX-v11: единые поля ЛС/автора/заголовка (заголовок канального треда — из первого сообщения).
    ...threadIdentityFields(db, { t, channel: ch, meId, passport: getPassport(db, str(t.id)), first: firstStmt.get(t.id), last: dmLast || lastStmt.get(t.id) }),
    id: str(t.id), ui_pinned: Boolean(t.ui_pinned), ui_pinned_at: t.ui_pinned_at ?? null,
    thread_id: str(t.id),
    channel_id: str(t.channel_id),
    channel_name: ch ? str(ch.resolved_display_name || ch.display_name || ch.name) : str(t.channel_id),
    reply_count: num(t.reply_count, 0),
    unread_count: num(t.unread_count, 0),
    first_post_at: num(t.first_post_at, 0),
    last_post_at: num(t.last_post_at, 0),
    last_reply_at: num(t.last_reply_at, 0),
    activity_at: num(t.last_post_at, 0) || num(t.last_reply_at, 0),
    notify_enabled: ch?.notify_enabled ?? 1,
    sound_enabled: ch?.sound_enabled ?? 0,
    pinned: Boolean(t.pinned),
    triage_status: str(t.triage_status, 'needs_reply'),
  }));
  const threads = dedupeInboxRows(mapped, { meId });
  return { channel_id: chId, threads, total: threads.length };
}

function fetchChannelRows(db, id, { max, before, after }) {
  if (after > 0) {
    const raw = db.prepare(`
      SELECT p.*, COALESCE(t.reply_count, 0) AS thread_reply_count
      FROM posts p LEFT JOIN threads t ON t.id = p.thread_id
      WHERE p.channel_id = ? AND p.create_at > ?
      ORDER BY p.create_at ASC, p.id ASC LIMIT ?
    `).all(id, num(after, 0), max + 1);
    const hasMoreAfter = raw.length > max;
    const rows = hasMoreAfter ? raw.slice(0, max) : raw;
    const hasMoreBefore = rows.length > 0 && Boolean(db.prepare('SELECT 1 FROM posts WHERE channel_id = ? AND create_at < ? LIMIT 1').get(id, rows[0].create_at));
    return { rows, hasMoreBefore, hasMoreAfter };
  }
  const cond = before > 0 ? 'p.channel_id = ? AND p.create_at < ?' : 'p.channel_id = ?';
  const args = before > 0 ? [id, num(before, 0), max + 1] : [id, max + 1];
  const raw = db.prepare(`
    SELECT p.*, COALESCE(t.reply_count, 0) AS thread_reply_count
    FROM posts p LEFT JOIN threads t ON t.id = p.thread_id
    WHERE ${cond}
    ORDER BY p.create_at DESC, p.id DESC LIMIT ?
  `).all(...args);
  const hasMoreBefore = raw.length > max;
  const rows = (hasMoreBefore ? raw.slice(0, max) : raw).reverse();
  const hasMoreAfter = before > 0 && rows.length > 0 && Boolean(db.prepare('SELECT 1 FROM posts WHERE channel_id = ? AND create_at > ? LIMIT 1').get(id, rows[rows.length - 1].create_at));
  return { rows, hasMoreBefore, hasMoreAfter };
}

function fetchAroundChannelRows(db, id, postId) {
  const from = `SELECT p.*, COALESCE(t.reply_count, 0) AS thread_reply_count
    FROM posts p LEFT JOIN threads t ON t.id = p.thread_id`;
  const anchor = db.prepare(`${from} WHERE p.channel_id = ? AND p.id = ?`).get(id, postId);
  if (!anchor) return null;
  const ts = num(anchor.create_at, 0), anchorId = str(anchor.id);
  const before = db.prepare(`${from}
    WHERE p.channel_id = ? AND (p.create_at < ? OR (p.create_at = ? AND p.id < ?))
    ORDER BY p.create_at DESC, p.id DESC LIMIT 40`).all(id, ts, ts, anchorId).reverse();
  const after = db.prepare(`${from}
    WHERE p.channel_id = ? AND (p.create_at > ? OR (p.create_at = ? AND p.id > ?))
    ORDER BY p.create_at ASC, p.id ASC LIMIT 20`).all(id, ts, ts, anchorId);
  const first = before[0] || anchor, last = after[after.length - 1] || anchor;
  const firstTs = num(first.create_at, 0), lastTs = num(last.create_at, 0);
  const hasMoreBefore = Boolean(db.prepare(`SELECT 1 FROM posts
    WHERE channel_id = ? AND (create_at < ? OR (create_at = ? AND id < ?)) LIMIT 1`).get(id, firstTs, firstTs, str(first.id)));
  const hasMoreAfter = Boolean(db.prepare(`SELECT 1 FROM posts
    WHERE channel_id = ? AND (create_at > ? OR (create_at = ? AND id > ?)) LIMIT 1`).get(id, lastTs, lastTs, str(last.id)));
  return { rows: [...before, anchor, ...after], hasMoreBefore, hasMoreAfter, focusPostId: anchorId };
}

function replyUsersMap(rows, usersById) {
  const map = new Map(usersById);
  for (const p of rows) {
    const uid = str(p.user_id);
    if (uid && !map.has(uid) && str(p.author_name)) map.set(uid, { display_name: str(p.author_name) });
  }
  return map;
}

function mapChannelPost(p, { usersById, replyMeta, reactionsMap, meId, participants }) {
  const uid = str(p.user_id);
  const userRow = usersById.get(uid);
  // REQ-03: сырой uid и заглушка не подставляются; нет данных → hydrate_state='pending' (гидрация в api-channel-feed).
  const { author, author_username, hydrate_state } = authorFields({
    author_name: userDisplayName(userRow), author_username: userRow?.username, author_known: Boolean(userRow),
  });
  const meta = replyMeta.get(str(p.id)) || {};
  const webhook = extractWebhookMeta({ ...p, is_bot: userRow?.is_bot });
  const hasWebhook = Boolean(webhook.from_webhook || webhook.is_bot || webhook.override_username || webhook.override_icon_url || webhook.attachments.length > 0);
  return {
    id: str(p.id),
    seq: num(p.seq),
    thread_id: str(p.thread_id) || str(p.id),
    root_id: resolvePostRootId(p),
    channel_id: str(p.channel_id),
    user_id: uid,
    author,
    author_username,
    hydrate_state,
    is_me: !meId ? null : (uid === meId || uid === 'me'),
    ts: num(p.create_at),
    create_at: num(p.create_at),
    text: str(p.message),
    message: str(p.message),
    preview: preview(p.message, 160),
    props: parseJson(p.props_json, {}),
    file_ids: parseJson(p.file_ids_json, []),
    ...(participants.has(str(p.thread_id)) && (str(p.id) === resolvePostRootId(p) || str(p.id) === str(p.thread_id)) ? { thread_participants: participants.get(str(p.thread_id)) } : {}),
    ...(hasWebhook ? { webhook } : {}),
    reply_count: num(p.thread_reply_count),
    reactions: reactionsMap.get(str(p.id)) || [],
    reply_to_post_id: str(meta.reply_to_post_id),
    reply_to_author: str(meta.reply_to_author),
    reply_to_excerpt: str(meta.reply_to_excerpt),
    reply_to_missing: Boolean(meta.reply_to_missing),
  };
}

export function listChannelPosts(db, channelId, { limit = 50, before = 0, after = 0, aroundPostId = '' } = {}) {
  const id = str(channelId).trim();
  const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(id);
  if (!ch) throw fail(404, 'CHANNEL_NOT_FOUND', `Канал ${id} не найден`);
  const max = clampInt(limit, 1, 200, 50);
  const meId = str(readMeUserId(db));
  const usersById = hasUsersTable(db)
    ? new Map(db.prepare('SELECT * FROM users').all().map((u) => [str(u.id), u]))
    : new Map();
  const aroundId = str(aroundPostId).trim();
  const around = aroundId ? fetchAroundChannelRows(db, id, aroundId) : null;
  const { rows, hasMoreBefore, hasMoreAfter } = around || fetchChannelRows(db, id, { max, before, after });
  const threadIds = [...new Set(rows.filter((p) => num(p.thread_reply_count) > 0 && (str(p.id) === resolvePostRootId(p) || str(p.id) === str(p.thread_id))).map((p) => str(p.thread_id)))];
  const participants = new Map(threadIds.map((tid) => [tid, []]));
  if (threadIds.length) {
    const members = db.prepare(`SELECT thread_id, user_id FROM posts WHERE thread_id IN (${threadIds.map(() => '?').join(',')}) AND user_id <> '' ORDER BY create_at DESC, seq DESC`).all(...threadIds);
    for (const p of members) {
      const list = participants.get(str(p.thread_id)), uid = str(p.user_id), u = usersById.get(uid);
      if (list.length < 5 && !list.some((item) => item.id === uid)) list.push({ id: uid, name: userDisplayName(u), username: str(u?.username) });
    }
  }
  // REQ-02: корень треда как fallback-цель (без самоцитаты) + добор родителей вне окна из локальной posts.
  const replyMeta = enrichReplyMeta(db, rows, { usersById: replyUsersMap(rows, usersById), includeRootFallback: true });
  const reactionsMap = getReactionsByPostIds(db, rows.map((r) => r.id), meId);
  const isDm = str(ch.type) === 'D' || RAW_DM_RE.test(str(ch.name));
  const channelTitle = cleanLabel(resolveChannelDisplay(db, ch, meId)) || (isDm ? 'Личные сообщения' : str(ch.name) || id);
  const posts = rows.map((p) => mapChannelPost(p, { usersById, replyMeta, reactionsMap, meId, participants }));
  return {
    channel: { id: str(ch.id), name: str(ch.name), display_name: channelTitle, type: str(ch.type) },
    channel_id: str(ch.id),
    posts,
    has_more_before: hasMoreBefore,
    has_more_after: hasMoreAfter,
    ...(around ? { focus_post_id: around.focusPostId } : {}),
    me_user_id: meId || null,
  };
}

export function resolvePostContext(db, postId) {
  const id = str(postId).trim();
  if (!id) throw fail(400, 'POST_ID_REQUIRED', 'Обязателен post_id');
  const row = db.prepare(`
    SELECT p.id, p.thread_id, p.channel_id, p.props_json,
           c.type AS channel_type, c.name AS channel_name,
           c.display_name AS channel_display_name, c.resolved_display_name
    FROM posts p
    LEFT JOIN channels c ON c.id = p.channel_id
    WHERE p.id = ?
  `).get(id);
  if (!row) throw fail(404, 'POST_NOT_FOUND', `Сообщение ${id} не найдено`);
  let rootId = '';
  try { rootId = str(JSON.parse(row.props_json || '{}').root_id); } catch { /* ignore */ }
  const threadId = str(row.thread_id) || rootId || str(row.id);
  return {
    ok: true,
    post_id: str(row.id),
    thread_id: threadId,
    root_id: rootId || threadId,
    channel_id: str(row.channel_id),
    channel_type: str(row.channel_type),
    channel_name: cleanLabel(row.resolved_display_name) || cleanLabel(row.channel_display_name) || str(row.channel_name),
  };
}
