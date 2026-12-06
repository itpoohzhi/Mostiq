// Поиск: FTS5 trigram и чанкованный LIKE с контекстом, AbortSignal и дедлайном.
import { createSearchDeadlineBudget } from './search-assist.js';
import { str, num, lower, clampInt, preview } from './util.js';
import { getVisitedMap, visitedKey } from './visited.js';
import { enrichSearchGroups } from './search-context.js';

function threadTitle(db, threadId) {
  const row = db.prepare(`SELECT COALESCE(NULLIF(p.title, ''), NULLIF(t.title, '')) AS title
    FROM threads t LEFT JOIN thread_passports p ON p.thread_id = t.id WHERE t.id = ?`).get(threadId);
  if (row && row.title) return row.title;
  const root = db.prepare('SELECT message FROM posts WHERE id = ?').get(threadId);
  return preview(root && root.message, 80);
}

function postExtras(db, prefix = '') {
  const columns = new Set(db.prepare('PRAGMA table_info(posts)').all().map((row) => row.name));
  return ['props_json', 'type'].map((name) => columns.has(name)
    ? `${prefix}${name}` : `NULL AS ${name}`).join(', ');
}

const ftsQuote = (token) => `"${token.replace(/"/g, '""')}"`;
const likeEscape = (token) => `%${lower(token).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Запрос не зависит от rowid и устойчив к дублям в posts_fts (IN по post_id); свежие посты — первыми.
function ftsSelect(db, match, limit, channelId, likeTokens = []) {
  const likes = likeTokens.map(() => " AND p.message_lower LIKE ? ESCAPE '\\'").join('');
  return db.prepare(`SELECT p.id, p.thread_id, p.channel_id, p.seq, p.user_id, p.create_at, p.burst_id,
      p.message, ${postExtras(db, 'p.')}
    FROM posts p
    WHERE p.id IN (SELECT post_id FROM posts_fts WHERE posts_fts.message_lower MATCH ?)
      AND (? IS NULL OR p.channel_id = ?)${likes}
    ORDER BY p.create_at DESC LIMIT ?`).all(match, channelId, channelId, ...likeTokens.map(likeEscape), limit);
}

// Фраза целиком; при малом числе совпадений многословного запроса — AND по токенам (короткие — через LIKE).
function ftsRows(db, q, limit, channelId) {
  const out = [];
  const seen = new Set();
  const push = (rows, matchKind) => {
    for (const r of rows) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push({ post: r, snippet: highlight(r.message, q), match_kind: matchKind });
    }
  };
  push(ftsSelect(db, ftsQuote(q), limit, channelId), 'phrase');
  const tokens = [...new Set(q.split(/\s+/).filter(Boolean))];
  if (tokens.length > 1 && out.length < Math.min(3, limit)) {
    const long = tokens.filter((t) => [...t].length >= 3);
    const short = tokens.filter((t) => [...t].length < 3);
    // Без FTS-токена полный скан posts слишком дорог — такой запрос остаётся только фразой.
    if (long.length) push(ftsSelect(db, long.map(ftsQuote).join(' AND '), limit, channelId, short), 'all_terms');
  }
  return out;
}

function highlight(message, q) {
  const text = str(message);
  const folded = lower(text);
  let idx = folded.indexOf(lower(q));
  let len = q.length;
  if (idx < 0) {
    // Многословный запрос: якорь — самое раннее вхождение отдельного слова.
    for (const term of lower(q).split(/\s+/).filter(Boolean)) {
      const at = folded.indexOf(term);
      if (at >= 0 && (idx < 0 || at < idx)) { idx = at; len = term.length; }
    }
  }
  if (idx < 0) return preview(text, 160);
  const from = Math.max(0, idx - 40);
  const to = Math.min(text.length, idx + len + 80);
  return `${from > 0 ? '…' : ''}${text.slice(from, idx)}[${text.slice(idx, idx + len)}]${text.slice(idx + len, to)}${to < text.length ? '…' : ''}`;
}

function likeRowsChunked(db, q, targetRows, channelId, { maxDurationMs = 2000, chunkSize = 50000, signal = null } = {}) {
  const pattern = `%${lower(q).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const maxRow = db.prepare('SELECT MAX(seq) AS max_seq FROM posts').get();
  let cursorSeq = maxRow?.max_seq != null ? num(maxRow.max_seq) + 1 : 0;
  if (cursorSeq <= 0) return { rows: [], partial_results: false, search_aborted_reason: null };
  const budget = createSearchDeadlineBudget(Math.min(Math.max(100, num(maxDurationMs, 2000)), 8000), signal);
  const chunkStmt = db.prepare(`SELECT id, thread_id, channel_id, seq, user_id, create_at, burst_id,
      message, ${postExtras(db)}
    FROM posts WHERE seq < ? AND seq >= ? AND message_lower LIKE ? ESCAPE '\\'
    AND (? IS NULL OR channel_id = ?) ORDER BY seq DESC LIMIT ?`);
  const collected = [];
  let abortedReason = null;
  try {
    while (cursorSeq > 1 && collected.length < targetRows) {
      if (budget.signal.aborted) {
        abortedReason = budget.isTimedOut() ? 'DEADLINE' : 'ABORTED';
        break;
      }
      const lowSeq = Math.max(1, cursorSeq - chunkSize);
      const hit = chunkStmt.all(cursorSeq, lowSeq, pattern, channelId, channelId, targetRows - collected.length);
      for (const post of hit) collected.push({ post, snippet: highlight(post.message, q), match_kind: 'phrase' });
      cursorSeq = lowSeq;
    }
  } finally {
    budget.cleanup();
  }
  return { rows: collected, partial_results: Boolean(abortedReason), search_aborted_reason: abortedReason };
}

function pickRows(db, q, max, channelId, opts) {
  if ([...q].length < 3) {
    return { mode: 'like', ...likeRowsChunked(db, q, max * 5, channelId, opts) };
  }
  try {
    return { mode: 'fts_trigram', rows: ftsRows(db, q, max * 5, channelId), partial_results: false, search_aborted_reason: null };
  } catch {
    return { mode: 'like_fallback', ...likeRowsChunked(db, q, max * 5, channelId, opts) };
  }
}

function groupRows(db, rows) {
  const groups = new Map();
  for (const { post, snippet, match_kind: matchKind } of rows) {
    let g = groups.get(post.thread_id);
    if (!g) {
      g = { thread_id: post.thread_id, channel_id: post.channel_id, title: threadTitle(db, post.thread_id), last_post_at: 0, matches: [] };
      groups.set(post.thread_id, g);
    }
    g.matches.push({ post_id: post.id, seq: num(post.seq), user_id: post.user_id, create_at: num(post.create_at), snippet, burst_id: post.burst_id || null,
      match_kind: matchKind || 'phrase', is_root: post.id === post.thread_id });
    g.last_post_at = Math.max(g.last_post_at, num(post.create_at));
  }
  return [...groups.values()];
}

const visitedMeta = (row) => (row ? { visited_at: row.visited_at, visit_count: row.visit_count, last_query: row.last_query } : null);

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

export function search(db, query, { limit = 30, channelId = null, maxDurationMs = 2000, chunkSize = 50000, signal = null } = {}) {
  const q = str(query).trim();
  const max = clampInt(limit, 1, 200, 30);
  if (!q) return { query: q, mode: 'empty', total: 0, groups: [] };
  const channel = channelId ? str(channelId) : null;
  const { mode, rows, partial_results, search_aborted_reason } = pickRows(db, q, max, channel, { maxDurationMs, chunkSize, signal });
  const list = groupRows(db, rows).sort((a, b) => b.last_post_at - a.last_post_at).slice(0, max);
  const rawPostsById = new Map(rows.map(({ post }) => [post.id, post]));
  enrichSearchGroups(db, list, rawPostsById, q);
  attachVisited(db, list);
  return { query: q, mode, total: rows.length, groups: list, ...(partial_results ? { partial_results: true, search_aborted_reason } : {}) };
}
