// UX-v11 REQ-03: общая хронологическая «Лента» — последние посты со всех каналов (create_at DESC, id DESC).
// Чистое чтение локальной БД; keyset-курсор (before_ts, before_id) опирается на индекс posts_time_id_idx.
import { listMuteRules, replay } from './anti-noise.js';
import { RAW_DM_RE, authorFields } from './author-label.js';
import { readMeUserId } from './identity.js';
import { userDisplayName } from './normalize.js';
import { resolveChannelDisplay } from './passport-auto.js';
import { getReactionsByPostIds } from './reactions-store.js';
import { enrichReplyMeta, extractWebhookMeta, resolvePostRootId } from './reply-meta.js';
import { clampInt, lower, num, parseJson, preview, str } from './util.js';

export const GLOBAL_FEED_MAX_LIMIT = 200; // тот же потолок, что у ленты канала (listChannelPosts)
export const GLOBAL_FEED_CHANNEL_TYPES = ['all', 'channels', 'dm'];
export const GLOBAL_FEED_ORDERS = ['desc', 'asc'];
const THREAD_TITLE_MAX = 120; // длина заголовка треда в контекстной полосе ответа
const MAX_SCAN_BATCHES = 20; // защита от полного скана БД, когда почти всё скрыто mute-правилами
const MAX_SEARCH_LEN = 200;

const hasTable = (db, name) => Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name));
const escapeLike = (s) => s.replace(/[\\%_]/g, (ch) => `\\${ch}`);

// Условия WHERE + аргументы: фильтры канала, команды, типа, поиска и keyset-курсора.
function buildWhere({ teamId, includeMuted, channelType, search, beforeTs = null, beforeId = null, afterTs = null, afterId = null, channelIds, userIds, excludeChannelIds, excludeUserIds }) {
  const where = ["NOT (p.type LIKE 'system\\_%' ESCAPE '\\')"]; // системные join/leave в ленту не попадают
  const args = [];
  const selected = [];
  if (channelIds.length) { selected.push(`p.channel_id IN (${channelIds.map(() => '?').join(',')})`); args.push(...channelIds); }
  if (userIds.length) { selected.push(`p.user_id IN (${userIds.map(() => '?').join(',')})`); args.push(...userIds); }
  if (selected.length) where.push(`(${selected.join(' OR ')})`);
  if (excludeChannelIds.length) { where.push(`COALESCE(p.channel_id, '') NOT IN (${excludeChannelIds.map(() => '?').join(',')})`); args.push(...excludeChannelIds); }
  if (excludeUserIds.length) { where.push(`COALESCE(p.user_id, '') NOT IN (${excludeUserIds.map(() => '?').join(',')})`); args.push(...excludeUserIds); }
  if (channelType === 'dm') where.push("c.type = 'D'");
  else if (channelType === 'channels') where.push("COALESCE(c.type, 'O') <> 'D'");
  if (teamId) {
    // Семантика matchChannelTeam: ЛС/группы видны во всех командах, остальные — по team_id.
    where.push("(c.team_id = ? OR UPPER(COALESCE(c.type, 'O')) IN ('D', 'G'))");
    args.push(teamId);
  }
  if (!includeMuted) where.push('COALESCE(c.is_muted, 0) = 0');
  if (search) {
    where.push("p.message_lower LIKE ? ESCAPE '\\'");
    args.push(`%${escapeLike(search)}%`);
  }
  if (beforeTs !== null && beforeId) {
    where.push('(p.create_at < ? OR (p.create_at = ? AND p.id < ?))');
    args.push(beforeTs, beforeTs, beforeId);
  } else if (beforeTs !== null) {
    where.push('p.create_at < ?');
    args.push(beforeTs);
  }
  // after-курсор (догон после разрыва SSE): строго новее (create_at, id).
  if (afterTs !== null && afterId) {
    where.push('(p.create_at > ? OR (p.create_at = ? AND p.id > ?))');
    args.push(afterTs, afterTs, afterId);
  } else if (afterTs !== null) {
    where.push('p.create_at > ?');
    args.push(afterTs);
  }
  return { sql: where.join(' AND '), args };
}

function fetchBatch(db, filter, cursor, batch, forward = false) {
  const { sql, args } = buildWhere({ ...filter, ...(forward ? { afterTs: cursor.ts, afterId: cursor.id } : { beforeTs: cursor.ts, beforeId: cursor.id }) });
  const dir = forward ? 'ASC' : 'DESC';
  // LEFT JOIN (не INNER): у части тредов корневого поста нет в локальной БД — ответ нельзя терять.
  return db.prepare(`
    SELECT p.*, COALESCE(t.reply_count, 0) AS thread_reply_count,
           t.title AS thread_title_raw, rp.message AS root_message, rp.user_id AS root_user_id,
           c.name AS ch_name, c.display_name AS ch_display_name, c.resolved_display_name AS ch_resolved,
           c.type AS ch_type, c.team_id AS ch_team_id, c.peer_user_id AS ch_peer_user_id
    FROM posts p
    LEFT JOIN channels c ON c.id = p.channel_id
    LEFT JOIN threads t ON t.id = p.thread_id
    LEFT JOIN posts rp ON rp.id = p.thread_id AND p.thread_id <> p.id
    WHERE ${sql}
    ORDER BY p.create_at ${dir}, p.id ${dir}
    LIMIT ?
  `).all(...args, batch);
}

function loadUsers(db, rows) {
  const ids = [...new Set(rows.flatMap((r) => [str(r.user_id), str(r.root_user_id)]).filter(Boolean))];
  if (!ids.length || !hasTable(db, 'users')) return new Map();
  const marks = ids.map(() => '?').join(',');
  return new Map(db.prepare(`SELECT * FROM users WHERE id IN (${marks})`).all(...ids).map((u) => [str(u.id), u]));
}

// Метаданные канала для карточки: display-имя считается один раз на канал.
function channelMeta(db, row, meId, cache) {
  const id = str(row.channel_id);
  if (cache.has(id)) return cache.get(id);
  const type = str(row.ch_type);
  const ch = { id, name: str(row.ch_name), display_name: str(row.ch_display_name), resolved_display_name: str(row.ch_resolved), type, peer_user_id: row.ch_peer_user_id };
  const isDm = type === 'D' || RAW_DM_RE.test(ch.name);
  const display = resolveChannelDisplay(db, ch, meId) || (isDm ? 'Личные сообщения' : ch.name || id);
  const meta = { channel_name: ch.name, channel_display_name: display, channel_type: type, is_dm: isDm, team_id: str(row.ch_team_id) };
  cache.set(id, meta);
  return meta;
}

// Контекст ответа: заголовок треда (threads.title → текст корня, ≤120) и автор корня.
function threadContext(p, usersById) {
  const id = str(p.id);
  const rootId = resolvePostRootId(p);
  const title = str(p.thread_title_raw).trim() || preview(p.root_message, THREAD_TITLE_MAX);
  const rootUser = usersById.get(str(p.root_user_id));
  const rootAuthor = rootUser ? (userDisplayName(rootUser) || str(rootUser.username)) : '';
  return {
    is_reply: Boolean(rootId && rootId !== id),
    thread_title: title ? title.slice(0, THREAD_TITLE_MAX) : null,
    root_author: rootAuthor || null,
  };
}

function mapFeedPost(p, { usersById, replyMeta, reactionsMap, meId, chMeta }) {
  const uid = str(p.user_id);
  const userRow = usersById.get(uid);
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
    ...threadContext(p, usersById),
    channel_id: str(p.channel_id),
    ...chMeta,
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
    ...(hasWebhook ? { webhook } : {}),
    reply_count: num(p.thread_reply_count),
    reactions: reactionsMap.get(str(p.id)) || [],
    reply_to_post_id: str(meta.reply_to_post_id),
    reply_to_author: str(meta.reply_to_author),
    reply_to_excerpt: str(meta.reply_to_excerpt),
    reply_to_missing: Boolean(meta.reply_to_missing),
  };
}

// Скрыт ли пост активными mute_rules (thread > user_in_channel > user_global > channel).
function makeMuteCheck(db, now) {
  const rules = hasTable(db, 'mute_rules') ? listMuteRules(db) : [];
  if (!rules.length) return () => false;
  const memo = new Map();
  return (row) => {
    const ctx = { threadId: str(row.thread_id), channelId: str(row.channel_id), userId: str(row.user_id) };
    const key = `${ctx.threadId}|${ctx.channelId}|${ctx.userId}`;
    if (!memo.has(key)) memo.set(key, replay(rules, ctx, { now }).hidden);
    return memo.get(key);
  };
}

export function listGlobalFeed(db, {
  limit = 50, beforeTs = null, beforeId = null, afterTs = null, afterId = null, order = 'desc', teamId = null, includeMuted = false,
  channelType = 'all', search = '', meId = null, now = Date.now(), channelIds = [], userIds = [], excludeChannelIds = [], excludeUserIds = [],
} = {}) {
  const max = clampInt(limit, 1, GLOBAL_FEED_MAX_LIMIT, 50);
  const type = GLOBAL_FEED_CHANNEL_TYPES.includes(channelType) ? channelType : 'all';
  const me = str(meId) || str(readMeUserId(db));
  const filter = {
    channelIds, userIds, excludeChannelIds, excludeUserIds,
    teamId: str(teamId).trim(), includeMuted: Boolean(includeMuted), channelType: type,
    search: lower(str(search).trim().slice(0, MAX_SEARCH_LEN)),
  };
  const isMuted = filter.includeMuted ? () => false : makeMuteCheck(db, now);
  const batch = Math.min(max * 3, 600);
  const isEmpty = (v) => v === null || v === undefined || v === '';
  const forward = !isEmpty(afterTs); // after-режим: посты строго после курсора, всегда ASC
  const asc = forward || order === 'asc';
  let cursor = forward
    ? { ts: num(afterTs, 0), id: str(afterId).trim() || null }
    : { ts: isEmpty(beforeTs) ? null : num(beforeTs, 0), id: str(beforeId).trim() || null };
  const kept = [];
  let exhausted = false;
  for (let i = 0; i < MAX_SCAN_BATCHES && kept.length <= max; i += 1) {
    const raw = fetchBatch(db, filter, cursor, batch, forward);
    for (const row of raw) {
      cursor = { ts: num(row.create_at), id: str(row.id) };
      if (!isMuted(row)) kept.push(row);
      if (kept.length > max) break;
    }
    if (raw.length < batch) { exhausted = true; break; }
  }
  const overflow = kept.length > max;
  const rows = overflow ? kept.slice(0, max) : kept;
  // overflow → курсор по последнему отданному посту; упёрлись в лимит скана → по последнему просмотренному.
  const hasMore = overflow || !exhausted;
  const last = rows[rows.length - 1];
  const nextCursor = hasMore && !forward
    ? (overflow ? { before_ts: num(last.create_at), before_id: str(last.id) } : { before_ts: cursor.ts, before_id: cursor.id })
    : null;

  const usersById = loadUsers(db, rows);
  const replyMeta = enrichReplyMeta(db, rows, { usersById, includeRootFallback: true });
  const reactionsMap = getReactionsByPostIds(db, rows.map((r) => r.id), me);
  const cache = new Map();
  const items = rows.map((p) => mapFeedPost(p, { usersById, replyMeta, reactionsMap, meId: me, chMeta: channelMeta(db, p, me, cache) }));
  // order=asc: выборка по-прежнему идёт от новых к старым (next_cursor = самый старый пост среза), затем разворот.
  if (asc && !forward) items.reverse();
  const afterRef = overflow ? last : cursor;
  const nextAfter = forward && hasMore && afterRef
    ? { after_ts: num(afterRef.ts ?? afterRef.create_at), after_id: str(afterRef.id) }
    : null;
  return { items, has_more: hasMore, next_cursor: nextCursor, ...(forward ? { next_after: nextAfter } : {}), order: asc ? 'asc' : 'desc', me_user_id: me || null };
}
