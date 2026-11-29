// Поиск: FTS5 trigram (>=3 символов) + LIKE-fallback (<3 символов), группировка по тредам.
import { str, num, lower, clampInt, preview } from './util.js';

function threadTitle(db, threadId) {
  const row = db.prepare(`SELECT COALESCE(NULLIF(p.title, ''), NULLIF(t.title, '')) AS title
    FROM threads t
    LEFT JOIN thread_passports p ON p.thread_id = t.id
    WHERE t.id = ?`).get(threadId);
  if (row && row.title) return row.title;
  const root = db.prepare('SELECT message FROM posts WHERE id = ?').get(threadId);
  return preview(root && root.message, 80);
}

function ftsRows(db, q, limit) {
  const phrase = `"${q.replace(/"/g, '""')}"`;
  const rows = db.prepare(`SELECT p.id, p.thread_id, p.channel_id, p.seq, p.user_id, p.create_at, p.burst_id,
      snippet(posts_fts, 2, '[', ']', '…', 12) AS snip
    FROM posts_fts
    JOIN posts p ON p.id = posts_fts.post_id
    WHERE posts_fts.message_lower MATCH ?
    LIMIT ?`).all(phrase, limit);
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

function likeRows(db, q, limit) {
  const escaped = lower(q).replace(/[\\%_]/g, (c) => `\\${c}`);
  const rows = db.prepare("SELECT id, thread_id, channel_id, seq, user_id, create_at, burst_id, message FROM posts WHERE message_lower LIKE ? ESCAPE '\\' ORDER BY create_at DESC, seq DESC LIMIT ?")
    .all(`%${escaped}%`, limit);
  return rows.map((post) => ({ post, snippet: highlight(post.message, q) }));
}

export function search(db, query, { limit = 30 } = {}) {
  const q = str(query).trim();
  const max = clampInt(limit, 1, 200, 30);
  if (!q) return { query: q, mode: 'empty', total: 0, groups: [] };
  let mode = [...q].length >= 3 ? 'fts_trigram' : 'like';
  let rows = [];
  if (mode === 'fts_trigram') {
    try {
      rows = ftsRows(db, q, max * 5);
    } catch {
      rows = likeRows(db, q, max * 5);
      mode = 'like_fallback';
    }
  } else {
    rows = likeRows(db, q, max * 5);
  }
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
  const list = [...groups.values()].sort((a, b) => b.last_post_at - a.last_post_at).slice(0, max);
  return { query: q, mode, total: rows.length, groups: list };
}
