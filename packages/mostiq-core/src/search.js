// Поиск: FTS5 trigram (>=3 символов) + LIKE-fallback (<3 символов), группировка по тредам,
// пометки «посещено» из search_visited (thread:<thread_id>, post:<post_id>).
import { str, num, lower, clampInt, preview } from './util.js';
import { getVisitedMap, visitedKey } from './visited.js';

function threadTitle(db, threadId) {
  const row = db.prepare(`SELECT COALESCE(NULLIF(p.title, ''), NULLIF(t.title, '')) AS title
    FROM threads t
    LEFT JOIN thread_passports p ON p.thread_id = t.id
    WHERE t.id = ?`).get(threadId);
  if (row && row.title) return row.title;
  const root = db.prepare('SELECT message FROM posts WHERE id = ?').get(threadId);
  return preview(root && root.message, 80);
}

function ftsRows(db, q, limit, channelId) {
  const phrase = `"${q.replace(/"/g, '""')}"`;
  const rows = db.prepare(`SELECT p.id, p.thread_id, p.channel_id, p.seq, p.user_id, p.create_at, p.burst_id,
      snippet(posts_fts, 2, '[', ']', '…', 12) AS snip
    FROM posts_fts
    JOIN posts p ON p.id = posts_fts.post_id
    WHERE posts_fts.message_lower MATCH ?
      AND (? IS NULL OR p.channel_id = ?)
    LIMIT ?`).all(phrase, channelId, channelId, limit);
  return rows.map((r) => ({ post: r, snippet: str(r.snip) }));
}

function highlight(message, q) {
  const text = str(message);
  const idx = lower(text).indexOf(lower(q));
  if (idx < 0) return preview(text, 160);
  const from = Math.max(0, idx - 40);
  const to = Math.min(text.length, idx + q.length + 80);
  return `${from > 0 ? '…' : ''}${text.slice(from, idx)}[${text.slice(idx, idx + q.length)}]${text.slice(idx + q.length, to)}${to < text.length ? '…' : ''}`;
}

function likeRows(db, q, limit, channelId) {
  const escaped = lower(q).replace(/[\\%_]/g, (c) => `\\${c}`);
  const rows = db.prepare("SELECT id, thread_id, channel_id, seq, user_id, create_at, burst_id, message FROM posts WHERE message_lower LIKE ? ESCAPE '\\' AND (? IS NULL OR channel_id = ?) ORDER BY create_at DESC, seq DESC LIMIT ?")
    .all(`%${escaped}%`, channelId, channelId, limit);
  return rows.map((post) => ({ post, snippet: highlight(post.message, q) }));
}

function pickRows(db, q, max, channelId) {
  if ([...q].length < 3) return { mode: 'like', rows: likeRows(db, q, max * 5, channelId) };
  try {
    return { mode: 'fts_trigram', rows: ftsRows(db, q, max * 5, channelId) };
  } catch {
    return { mode: 'like_fallback', rows: likeRows(db, q, max * 5, channelId) };
  }
}

function groupRows(db, rows) {
  const groups = new Map();
  for (const { post, snippet } of rows) {
    let g = groups.get(post.thread_id);
    if (!g) {
      g = { thread_id: post.thread_id, channel_id: post.channel_id, title: threadTitle(db, post.thread_id), last_post_at: 0, matches: [] };
      groups.set(post.thread_id, g);
    }
    g.matches.push({
      post_id: post.id, seq: num(post.seq), user_id: post.user_id, create_at: num(post.create_at),
      snippet, burst_id: post.burst_id || null,
    });
    g.last_post_at = Math.max(g.last_post_at, num(post.create_at));
  }
  return [...groups.values()];
}

function visitedMeta(row) {
  if (!row) return null;
  return { visited_at: row.visited_at, visit_count: row.visit_count, last_query: row.last_query };
}

function attachVisited(db, groups) {
  const keys = [];
  for (const g of groups) {
    keys.push(visitedKey('thread', g.thread_id));
    for (const m of g.matches) keys.push(visitedKey('post', m.post_id));
  }
  const map = getVisitedMap(db, keys);
  for (const g of groups) {
    g.visited = visitedMeta(map.get(visitedKey('thread', g.thread_id)));
    for (const m of g.matches) m.visited = visitedMeta(map.get(visitedKey('post', m.post_id)));
  }
}

export function search(db, query, { limit = 30, channelId = null } = {}) {
  const q = str(query).trim();
  const max = clampInt(limit, 1, 200, 30);
  if (!q) return { query: q, mode: 'empty', total: 0, groups: [] };
  const channel = channelId ? str(channelId) : null;
  const { mode, rows } = pickRows(db, q, max, channel);
  const list = groupRows(db, rows).sort((a, b) => b.last_post_at - a.last_post_at).slice(0, max);
  attachVisited(db, list);
  return { query: q, mode, total: rows.length, groups: list };
}
