// CRT: чтение страницы снапшота с едиными полями ЛС/автора + дедупликация (REQ-01 UX-v11). Только SELECT.
import { pinsJoin, PIN_SELECT } from './pins-store.js';
import { readMeUserId } from './identity.js';
import { dedupeInboxRows } from './inbox-grouping.js';
import { dmLastPost, threadIdentityFields } from './thread-identity.js';
import { clampInt, str } from './util.js';

const CRT_SUM_FIELDS = ['unread', 'unread_replies', 'unread_mentions'];

function encodeCursor(snapshotId, pos) {
  return `${snapshotId}:${pos}`;
}

// Одна строка на ЛС (channel_id, победитель — максимум last_post_at, unread суммируется) и на тред.
export function dedupeCrtRows(db, rows) {
  const dmIds = new Set(db.prepare("SELECT id FROM channels WHERE type = 'D'").all().map((r) => str(r.id)));
  if (!dmIds.size && rows.length < 2) return rows;
  return dedupeInboxRows(rows, { isDm: (r) => dmIds.has(str(r.channel_id)), sumFields: CRT_SUM_FIELDS });
}

function enrichRow(db, row, meId, channels) {
  const chId = str(row.channel_id);
  if (!channels.has(chId)) channels.set(chId, db.prepare('SELECT * FROM channels WHERE id = ?').get(chId) || null);
  const channel = channels.get(chId);
  const rootId = str(row.root_post_id) || str(row.thread_id);
  const first = db.prepare('SELECT message, props_json, type, user_id FROM posts WHERE id = ?').get(rootId);
  const threadLast = db.prepare('SELECT message, user_id FROM posts WHERE thread_id = ? ORDER BY create_at DESC, seq DESC LIMIT 1').get(row.thread_id);
  const passport = { title: row.passport_title, title_locked: row.title_locked };
  const t = { channel_id: chId, title: row.thread_title, author_id: row.root_user_id };
  const dmLast = str(channel?.type) === 'D' ? dmLastPost(db, chId) : null;
  const ident = threadIdentityFields(db, { t, channel, meId, passport, first, last: dmLast || threadLast, channelLabel: row.resolved_display_name });
  const { root_user_id: _u, passport_title: _p, thread_title: _t, ...rest } = row;
  // Для ЛС имя канала — ФИО собеседника, а не сырой uid1__uid2.
  return { ...rest, ui_pinned: Boolean(row.ui_pinned), ...ident, channel_name: ident.is_dm ? (ident.peer_name || ident.resolved_display_name) : row.channel_name };
}

// Один DM-канал = одна строка на весь снапшот (минимальный pos): pos/курсор совпадают с дедуплицированной выдачей.
export function readSnapshotSlice(db, snapshotId, afterPos, pageLimit) {
  const limit = clampInt(pageLimit, 1, 200, 200);
  const rows = db.prepare(`
    SELECT s.pos, c.*, ${PIN_SELECT},
      c.thread_id AS id,
      COALESCE(NULLIF(p.title, ''), NULLIF(t.title, ''), NULLIF(SUBSTR(TRIM(rp.message), 1, 120), ''), c.thread_id) AS title,
      p.title AS passport_title, COALESCE(p.title_locked, 0) AS title_locked, t.title AS thread_title, COALESCE(NULLIF(rp.user_id, ''), NULLIF(t.author_id, '')) AS root_user_id,
      COALESCE(ch.name, '') AS channel_name,
      COALESCE(NULLIF(ch.resolved_display_name, ''), NULLIF(ch.display_name, ''), ch.name, '') AS resolved_display_name,
      COALESCE(ch.type, '') AS channel_type,
      CASE WHEN COALESCE(ch.type, '') = 'D' THEN COALESCE(dm_agg.dm_unread, c.unread) ELSE c.unread END AS unread,
      CASE WHEN COALESCE(ch.type, '') = 'D' THEN COALESCE(dm_agg.dm_unread_replies, c.unread_replies) ELSE c.unread_replies END AS unread_replies,
      CASE WHEN COALESCE(ch.type, '') = 'D' THEN COALESCE(dm_agg.dm_unread_mentions, c.unread_mentions) ELSE c.unread_mentions END AS unread_mentions,
      CASE WHEN COALESCE(ch.type, '') = 'D' THEN COALESCE(dm_agg.dm_reply_count, c.reply_count) ELSE c.reply_count END AS reply_count,
      COALESCE(ch.is_muted, 0) AS muted,
      COALESCE(tr.status, 'inbox') AS triage_status,
      COALESCE(tr.pinned, 0) AS pinned,
      SUBSTR(TRIM(COALESCE(rp.message, '')), 1, 160) AS first_preview,
      COALESCE(NULLIF(t.last_post_at, 0), NULLIF(c.last_post_at, 0), s.activity_at) AS last_post_at,
      COALESCE(NULLIF(t.last_post_at, 0), NULLIF(c.last_post_at, 0), s.activity_at) AS last_ts
    FROM crt_page_snapshot s
    JOIN mm_crt_threads c ON c.thread_id = s.thread_id${pinsJoin(db, 'thread', 'c.thread_id')}
    LEFT JOIN threads t ON t.id = c.thread_id
    LEFT JOIN channels ch ON ch.id = c.channel_id
    LEFT JOIN thread_passports p ON p.thread_id = c.thread_id
    LEFT JOIN triage_state tr ON tr.thread_id = c.thread_id
    LEFT JOIN posts rp ON rp.id = COALESCE(NULLIF(c.root_post_id, ''), c.thread_id)
    LEFT JOIN (
      SELECT c2.channel_id,
             SUM(COALESCE(c2.unread, 0)) AS dm_unread,
             SUM(COALESCE(c2.unread_replies, 0)) AS dm_unread_replies,
             SUM(COALESCE(c2.unread_mentions, 0)) AS dm_unread_mentions,
             SUM(COALESCE(c2.reply_count, 0)) AS dm_reply_count
      FROM crt_page_snapshot s2
      JOIN mm_crt_threads c2 ON c2.thread_id = s2.thread_id
      WHERE s2.snapshot_id = ?
      GROUP BY c2.channel_id
    ) dm_agg ON dm_agg.channel_id = c.channel_id AND COALESCE(ch.type, '') = 'D'
    WHERE s.snapshot_id = ? AND s.pos > ?
      AND NOT (COALESCE(ch.type, '') = 'D' AND EXISTS (
        SELECT 1 FROM crt_page_snapshot s2 JOIN mm_crt_threads c2 ON c2.thread_id = s2.thread_id
        WHERE s2.snapshot_id = s.snapshot_id AND s2.pos < s.pos AND c2.channel_id = c.channel_id))
    ORDER BY s.pos ASC
    LIMIT ?
  `).all(snapshotId, snapshotId, afterPos, limit + 1);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore && page.length ? encodeCursor(snapshotId, page[page.length - 1].pos) : null;
  const meId = str(readMeUserId(db));
  const channels = new Map();
  const items = dedupeInboxRows(page.map((r) => enrichRow(db, r, meId, channels)), { meId, sumFields: CRT_SUM_FIELDS });
  return { items, hasMore, nextCursor };
}
