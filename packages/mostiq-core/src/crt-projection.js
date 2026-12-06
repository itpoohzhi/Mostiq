// Проекция Mattermost Collapsed Reply Threads (CRT): синхронизация и ключевой снапшот (REQ-06).
import { sortWithPins, getPinsMap } from './pins-store.js';
import { createHash } from 'node:crypto';
import { isCrtEligible } from './crt-eligibility.js';
import { getMeta, setMeta, withTransaction } from './db.js';
import { mmAllowlistedGetJson } from './mm-allowlist.js';
import { upsertMmPostsBatch } from './mm-post-upsert.js';
import { dedupeCrtRows, readSnapshotSlice } from './crt-slice.js';
import { boolInt, clampInt, fail, newId, num, str } from './util.js';

export const MAX_CRT_ENTRIES = 20_000;
export const CRT_SNAPSHOT_TTL_MS = 10 * 60 * 1000;

// RC-3: серверные unread принимаем только для активности новее local_read_at (строки, треда или канала).
const READ_WM = `MAX(mm_crt_threads.local_read_at,
  COALESCE((SELECT t.local_read_at FROM threads t WHERE t.id = mm_crt_threads.thread_id), 0),
  COALESCE((SELECT c.local_read_at FROM channels c WHERE c.id = mm_crt_threads.channel_id), 0))`;
const FRESH = `(${READ_WM} = 0 OR MAX(excluded.last_reply_at, excluded.last_post_at, excluded.activity_at) > ${READ_WM})`;

// Новые строки (INSERT без конфликта) тоже не воскрешают unread у уже прочитанных треда/канала.
const OWN_WM = `MAX(local_read_at, COALESCE((SELECT t.local_read_at FROM threads t WHERE t.id = mm_crt_threads.thread_id), 0), COALESCE((SELECT c.local_read_at FROM channels c WHERE c.id = mm_crt_threads.channel_id), 0))`;
const CRT_INSERT_GUARD_SQL = `
UPDATE mm_crt_threads SET unread = 0, unread_replies = 0, unread_mentions = 0, local_read_at = ${OWN_WM}
WHERE projection_seq = ? AND (unread_replies > 0 OR unread_mentions > 0)
  AND ${OWN_WM} > 0 AND MAX(last_reply_at, last_post_at, activity_at) <= ${OWN_WM}
`;

const CRT_UPSERT_SQL = `
INSERT INTO mm_crt_threads (
  thread_id, team_id, channel_id, root_post_id, reply_count,
  is_following, last_reply_at, last_post_at, activity_at,
  unread, unread_replies, unread_mentions, projection_seq, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(thread_id) DO UPDATE SET
  team_id = COALESCE(NULLIF(excluded.team_id, ''), mm_crt_threads.team_id),
  channel_id = COALESCE(NULLIF(excluded.channel_id, ''), mm_crt_threads.channel_id),
  root_post_id = COALESCE(NULLIF(excluded.root_post_id, ''), mm_crt_threads.root_post_id),
  reply_count = excluded.reply_count,
  is_following = excluded.is_following,
  last_reply_at = excluded.last_reply_at,
  last_post_at = excluded.last_post_at,
  activity_at = excluded.last_post_at,
  unread = CASE WHEN ${FRESH} THEN excluded.unread_replies + excluded.unread_mentions ELSE 0 END,
  unread_replies = CASE WHEN ${FRESH} THEN excluded.unread_replies ELSE 0 END,
  unread_mentions = CASE WHEN ${FRESH} THEN excluded.unread_mentions ELSE 0 END,
  local_read_at = MAX(mm_crt_threads.local_read_at, excluded.local_read_at),
  projection_seq = excluded.projection_seq,
  updated_at = excluded.updated_at
`;

export function normalizeCrtThread(raw, teamId = '') {
  if (!raw || typeof raw !== 'object') return null;
  const threadId = str(raw.id || raw.thread_id || raw.post_id || raw.root_post_id || raw.post?.id).trim();
  if (!threadId) return null;
  const rootPostId = str(raw.post?.id || raw.root_post_id || raw.post_id || threadId).trim() || threadId;
  const channelId = str(raw.channel_id || raw.post?.channel_id || raw.channel?.id).trim();
  const resolvedTeamId = str(raw.team_id || raw.channel?.team_id || teamId).trim();
  const replyCount = Math.max(0, Math.trunc(num(raw.reply_count, 0)));
  const isFollowing = boolInt(raw.is_following);
  const lastReplyAt = Math.max(0, Math.trunc(num(raw.last_reply_at, 0)));
  const lastPostAt = Math.max(0, Math.trunc(num(raw.last_post_at ?? raw.post?.create_at, 0)));
  const activityAt = lastPostAt;
  const unreadReplies = Math.max(0, Math.trunc(num(raw.unread_replies, 0)));
  const unreadMentions = Math.max(0, Math.trunc(num(raw.unread_mentions, 0)));
  return {
    thread_id: threadId,
    team_id: resolvedTeamId,
    channel_id: channelId,
    root_post_id: rootPostId,
    reply_count: replyCount,
    is_following: isFollowing,
    last_reply_at: lastReplyAt,
    last_post_at: lastPostAt,
    activity_at: activityAt,
    unread: unreadReplies + unreadMentions,
    unread_replies: unreadReplies,
    unread_mentions: unreadMentions,
  };
}

function upsertExtendedChannel(stmt, ch, fallbackTeamId, now) {
  if (!ch || typeof ch !== 'object') return;
  const id = str(ch.id).trim();
  if (!id) return;
  const name = str(ch.name);
  const display = str(ch.display_name);
  stmt.run(
    id, str(ch.team_id, fallbackTeamId), str(ch.type, 'O'),
    name, display, display || name, now,
  );
}

function collectExtendedEntities(data, rawThreads, teamId) {
  const posts = [];
  const channels = [];
  for (const item of rawThreads) {
    if (item?.post && typeof item.post === 'object') posts.push(item.post);
    if (item?.channel && typeof item.channel === 'object') channels.push(item.channel);
  }
  const extraCh = Array.isArray(data?.channels) ? data.channels : Object.values(data?.channels || {});
  for (const ch of extraCh) { if (ch && typeof ch === 'object') channels.push(ch); }
  const extraPosts = Array.isArray(data?.posts) ? data.posts : Object.values(data?.posts || {});
  for (const p of extraPosts) { if (p && typeof p === 'object') posts.push(p); }
  return { posts, channels, teamId };
}

export function materializeCrtThreads(db, items, { posts = [], channels = [], teamId = '', now = Date.now() } = {}) {
  const at = Math.trunc(num(now, Date.now()));
  return withTransaction(db, () => {
    const chStmt = db.prepare(`
      INSERT INTO channels(id, team_id, type, name, display_name, resolved_display_name, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        team_id = COALESCE(NULLIF(excluded.team_id, ''), channels.team_id),
        type = COALESCE(NULLIF(excluded.type, ''), channels.type),
        name = COALESCE(NULLIF(excluded.name, ''), channels.name),
        display_name = COALESCE(NULLIF(excluded.display_name, ''), channels.display_name),
        resolved_display_name = COALESCE(NULLIF(excluded.resolved_display_name, ''), channels.resolved_display_name),
        updated_at = MAX(channels.updated_at, excluded.updated_at)
    `);
    for (const ch of channels) upsertExtendedChannel(chStmt, ch, teamId, at);
    if (posts.length) upsertMmPostsBatch(db, posts, { incrementUnread: false, now: at });
    const seq = num(getMeta(db, 'crt_projection_seq'), 0) + 1;
    const stmt = db.prepare(CRT_UPSERT_SQL);
    for (const row of items) {
      stmt.run(
        row.thread_id, row.team_id, row.channel_id, row.root_post_id, row.reply_count,
        row.is_following, row.last_reply_at, row.last_post_at, row.activity_at,
        row.unread, row.unread_replies, row.unread_mentions, seq, at,
      );
    }
    db.prepare(CRT_INSERT_GUARD_SQL).run(seq);
    db.prepare(`
      DELETE FROM mm_crt_threads
      WHERE thread_id NOT IN (
        SELECT thread_id FROM mm_crt_threads ORDER BY activity_at DESC, thread_id DESC LIMIT ?
      )
    `).run(MAX_CRT_ENTRIES);
    const total = num(db.prepare('SELECT COUNT(*) AS c FROM mm_crt_threads').get()?.c, 0);
    setMeta(db, 'crt_projection_seq', String(seq));
    setMeta(db, 'crt_last_synced_at', String(at));
    setMeta(db, 'crt_last_error', '');
    setMeta(db, 'crt_source', 'mm_crt');
    return { seq, total };
  });
}

export async function fetchAndSyncMmCrtThreads(db, { mmUrl, token, teamId, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const tid = str(teamId).trim();
  const at = Math.trunc(num(now, Date.now()));
  const path = `/api/v4/users/me/teams/${tid}/threads?pageSize=200&extended=true&deleted=false&unread=false&threadsOnly=true`;
  try {
    const data = await mmAllowlistedGetJson({ baseUrl: mmUrl, path, token, fetchImpl, maxPerPage: 200 });
    const rawThreads = Array.isArray(data) ? data : (Array.isArray(data?.threads) ? data.threads : []);
    const normalized = rawThreads.map((item) => normalizeCrtThread(item, tid)).filter(Boolean);
    const ext = collectExtendedEntities(data, rawThreads, tid);
    const res = materializeCrtThreads(db, normalized, { ...ext, now: at });
    return { ok: true, synced: normalized.length, total: res.total, crt_source: 'mm_crt', synced_at: at };
  } catch (err) {
    try { setMeta(db, 'crt_last_error', str(err?.code || err?.message || 'CRT_SYNC_ERROR')); } catch { /* ignore */ }
    throw err;
  }
}

function computeQueryHash({ filterUnread, teamId, tab }) {
  return createHash('sha256')
    .update(JSON.stringify({ filterUnread: Boolean(filterUnread), teamId: str(teamId).trim(), tab }))
    .digest('hex')
    .slice(0, 16);
}

function decodeCursor(cursor) {
  const raw = str(cursor).trim();
  const idx = raw.lastIndexOf(':');
  if (idx <= 0) return null;
  const snapshotId = raw.slice(0, idx);
  const pos = Number(raw.slice(idx + 1));
  if (!snapshotId || !Number.isSafeInteger(pos) || pos < 0) return null;
  return { snapshotId, pos };
}

export function queryCrtThreadRows(db, { filterUnread = false, teamId = '', tab = 'all' } = {}) {
  const rows = db.prepare(`
    SELECT t.*, c.*, c.thread_id AS id,
      CASE
        WHEN COALESCE(t.explicit_unfollow, 0) = 1 THEN 0
        WHEN COALESCE(t.explicit_follow, 0) = 1 THEN 1
        ELSE MAX(COALESCE(c.is_following, 0), COALESCE(t.is_following, 0))
      END AS is_following,
      MAX(COALESCE(t.reply_count, 0), COALESCE(c.reply_count, 0)) AS reply_count,
      COALESCE(t.explicit_follow, 0) AS explicit_follow,
      COALESCE(t.explicit_unfollow, 0) AS explicit_unfollow, COALESCE(tr.pinned, 0) AS pinned
    FROM mm_crt_threads c LEFT JOIN threads t ON t.id = c.thread_id
    LEFT JOIN triage_state tr ON tr.thread_id = c.thread_id
    WHERE (? = '' OR c.team_id = ?)
      AND (? = 0 OR c.unread > 0 OR c.unread_replies > 0)
      AND (? <> 'favorites' OR tr.pinned = 1 OR EXISTS (
        SELECT 1 FROM channel_categories cat, json_each(cat.channel_ids_json) ch
        WHERE cat.type = 'favorites' AND ch.value = c.channel_id))
    ORDER BY COALESCE(tr.pinned, 0) DESC,
      COALESCE(NULLIF(c.last_reply_at, 0), c.activity_at) DESC, c.thread_id DESC
  `).all(teamId, teamId, Number(filterUnread || tab === 'unreads'), tab).filter(isCrtEligible);
  return sortWithPins(dedupeCrtRows(db, rows), getPinsMap(db, 'thread'));
}

function buildCrtSnapshot(db, { filterUnread, teamId, tab, queryHash, now }) {
  const snapshotId = newId('crt');
  const expiresAt = now + CRT_SNAPSHOT_TTL_MS;
  const total = withTransaction(db, () => {
    db.prepare('DELETE FROM crt_page_snapshot WHERE expires_at < ?').run(now);
    const candidates = queryCrtThreadRows(db, { filterUnread, teamId, tab }).slice(0, MAX_CRT_ENTRIES);
    const ins = db.prepare(`
      INSERT INTO crt_page_snapshot(snapshot_id, pos, query_hash, thread_id, activity_at, expires_at)
      VALUES(?, ?, ?, ?, ?, ?)
    `);
    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i];
      ins.run(snapshotId, i + 1, queryHash, c.thread_id, num(c.activity_at, 0), expiresAt);
    }
    return candidates.length;
  });
  return { snapshotId, expiresAt, total };
}

export function queryCrtThreadsPage(db, {
  limit = 200, cursor = null, filterUnread = false, refresh = false, now = Date.now(), teamId = '', tab = 'all',
} = {}) {
  const pageLimit = clampInt(limit, 1, 200, 200);
  const at = Math.trunc(num(now, Date.now()));
  const tid = str(teamId).trim();
  const queryHash = computeQueryHash({ filterUnread, teamId: tid, tab });

  if (cursor && !refresh) {
    const parsed = decodeCursor(cursor);
    if (!parsed) throw fail(409, 'CRT_SNAPSHOT_EXPIRED', 'Некорректный курсор снапшота CRT');
    const meta = db.prepare('SELECT query_hash, expires_at FROM crt_page_snapshot WHERE snapshot_id = ? LIMIT 1').get(parsed.snapshotId);
    if (!meta || num(meta.expires_at, 0) < at || meta.query_hash !== queryHash) {
      throw fail(409, 'CRT_SNAPSHOT_EXPIRED', 'Снапшот CRT устарел или не соответствует запросу');
    }
    const total = num(db.prepare('SELECT COUNT(*) AS c FROM crt_page_snapshot WHERE snapshot_id = ?').get(parsed.snapshotId)?.c, 0);
    const slice = readSnapshotSlice(db, parsed.snapshotId, parsed.pos, pageLimit);
    return {
      items: slice.items, next_cursor: slice.nextCursor, has_more: slice.hasMore,
      snapshot_id: parsed.snapshotId, expires_at: num(meta.expires_at, 0), total,
      crt_source: str(getMeta(db, 'crt_source'), 'mm_crt'), stale_or_empty: false, fallback_all_threads: false,
    };
  }

  const hasAny = Boolean(db.prepare('SELECT 1 FROM mm_crt_threads LIMIT 1').get());
  const lastSynced = getMeta(db, 'crt_last_synced_at');
  if (!hasAny && !lastSynced) {
    return {
      items: [], next_cursor: null, has_more: false, snapshot_id: null, expires_at: null, total: 0,
      crt_source: 'uninitialized', stale_or_empty: true, fallback_all_threads: false,
    };
  }
  const snap = buildCrtSnapshot(db, { filterUnread, teamId: tid, tab, queryHash, now: at });
  const slice = readSnapshotSlice(db, snap.snapshotId, 0, pageLimit);
  return {
    items: slice.items, next_cursor: slice.nextCursor, has_more: slice.hasMore,
    snapshot_id: snap.snapshotId, expires_at: snap.expiresAt, total: snap.total,
    crt_source: str(getMeta(db, 'crt_source'), 'mm_crt'), stale_or_empty: false, fallback_all_threads: false,
  };
}

export function markCrtThreadViewed(db, threadId, now = Date.now()) {
  const id = str(threadId).trim();
  if (!id || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mm_crt_threads'").get()) return false;
  const wasUnread = Boolean(db.prepare('SELECT 1 FROM mm_crt_threads WHERE thread_id = ? AND (unread <> 0 OR unread_replies <> 0 OR unread_mentions <> 0)').get(id));
  db.prepare('UPDATE mm_crt_threads SET unread = 0, unread_replies = 0, unread_mentions = 0, local_read_at = MAX(local_read_at, last_reply_at, last_post_at, ?) WHERE thread_id = ?').run(Math.trunc(num(now, Date.now())), id);
  return wasUnread;
}

export function syncCrtFollow(db, threadId, flag, now) {
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mm_crt_threads'").get()) return;
    const upd = db.prepare('UPDATE mm_crt_threads SET is_following = ?, updated_at = MAX(updated_at, ?) WHERE thread_id = ?').run(flag, now, threadId);
    if (upd.changes > 0 || flag !== 1) return;
    const t = db.prepare('SELECT channel_id, reply_count, last_post_at, last_reply_at FROM threads WHERE id = ?').get(threadId);
    if (!t) return;
    const teamId = str(db.prepare('SELECT team_id FROM channels WHERE id = ?').get(t.channel_id)?.team_id, '');
    db.prepare(`INSERT OR IGNORE INTO mm_crt_threads(thread_id, team_id, channel_id, root_post_id, reply_count, is_following, last_reply_at, last_post_at, activity_at, unread, unread_replies, unread_mentions, projection_seq, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, 0, 0, 0, 0, ?)`).run(threadId, teamId, str(t.channel_id), threadId, num(t.reply_count, 0), num(t.last_reply_at, 0), num(t.last_post_at, 0), Math.max(num(t.last_reply_at, 0), num(t.last_post_at, 0)), now);
  } catch {}
}
