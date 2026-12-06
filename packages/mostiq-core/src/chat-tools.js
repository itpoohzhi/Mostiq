// Typed read-only chat tools (search_local_posts, get_local_thread), redaction и <untrusted_content> защита.
import { clipUtf8Bytes } from './agents-store.js';
import { readMeUserId } from './identity.js';
import { assertSafeMmUrl } from './mm-session.js';
import { userDisplayName } from './normalize.js';
import { resolveChannelDisplay } from './passport-auto.js';
import { search } from './search.js';
import { clampInt, fail, jsonText, num, parseJson, str } from './util.js';

export const CHAT_TOOLS = Object.freeze(['search_local_posts', 'get_local_thread', 'get_local_channel_posts']);
export const MAX_CHAT_TOOL_RESULT_BYTES = 2 * 1024;
export const MAX_CHAT_TOOL_OUTPUT_BYTES = 16 * 1024;
export const MAX_SEARCH_LIMIT = 20;
export const MAX_THREAD_LIMIT = 40;

const TOOL_METRICS = new WeakMap();
const FALLBACK_METRICS = { total_calls: 0, rejected_calls: 0, bytes_total: 0, by_tool: { search_local_posts: 0, get_local_thread: 0, get_local_channel_posts: 0 } };

function getMetricsBucket(db) {
  if (!db || typeof db !== 'object') return FALLBACK_METRICS;
  let m = TOOL_METRICS.get(db);
  if (!m) {
    m = { total_calls: 0, rejected_calls: 0, bytes_total: 0, by_tool: { search_local_posts: 0, get_local_thread: 0, get_local_channel_posts: 0 } };
    TOOL_METRICS.set(db, m);
  }
  return m;
}

export function getChatToolMetrics(db) {
  const m = getMetricsBucket(db);
  return { ...m, by_tool: { ...m.by_tool } };
}

export function resetChatToolMetrics(db) {
  const m = getMetricsBucket(db);
  m.total_calls = 0;
  m.rejected_calls = 0;
  m.bytes_total = 0;
  m.by_tool.search_local_posts = 0;
  m.by_tool.get_local_thread = 0;
  m.by_tool.get_local_channel_posts = 0;
}

export function redactSecrets(text) {
  // В сериализованном контексте редактируем значения, сохраняя валидность JSON.
  try {
    const parsed = JSON.parse(str(text));
    if (parsed && typeof parsed === 'object') {
      const clean = (value) => typeof value === 'string' ? redactSecrets(value)
        : Array.isArray(value) ? value.map(clean)
          : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)])) : value;
      return JSON.stringify(clean(parsed));
    }
  } catch { /* Обычный текст обрабатывается ниже. */ }
  return str(text)
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, '$1[REDACTED]@')
    .replace(/(^|[\s;])(Set-Cookie|Cookie)\s*:\s*[^\n\r]+/gi, '$1$2: [REDACTED]')
    .replace(/\b(Authorization)\s*:\s*[^\n\r]+/gi, '$1: [REDACTED]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9._-]{6,}|gh[pousr]_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{8,}|glpat-[A-Za-z0-9_-]{8,})\b/g, '[REDACTED]')
    .replace(/\b(MMAUTHTOKEN|MMCSRF|session[-_]?token|access[-_]?token|refresh[-_]?token|api[-_]?key|apikey|secret|password|passwd|private[-_]?key|token|key)\s*([:=])\s*(?:"[^"]*"|'[^']*'|[^\s;,\n\r]+)/gi, '$1$2[REDACTED]');
}

export function wrapUntrustedContent(label, payload) {
  const source = str(label, 'unknown').replace(/["><\r\n]/g, '_');
  const raw = typeof payload === 'string' ? payload : jsonText(payload, '');
  const escaped = raw
    .replace(/<\/\s*untrusted_content\b/gi, '&lt;/untrusted_content')
    .replace(/<\s*untrusted_content\b/gi, '&lt;untrusted_content');
  return `<untrusted_content source="${source}">${escaped}</untrusted_content>`;
}

export function resolveSafeOrigin(mmUrl) {
  const raw = str(mmUrl).trim();
  if (!raw) return null;
  try { return assertSafeMmUrl(raw); } catch { return null; }
}

export function wrapBoundedText(label, rawText, maxBytes = MAX_CHAT_TOOL_RESULT_BYTES) {
  const clean = redactSecrets(rawText);
  const overhead = Buffer.byteLength(`<untrusted_content source="${str(label, 'post')}"></untrusted_content>`, 'utf8') + 16;
  let { text, truncated } = clipUtf8Bytes(clean, Math.max(0, maxBytes - overhead));
  let wrapped = wrapUntrustedContent(label, text);
  let resultTruncated = truncated;
  while (text && Buffer.byteLength(wrapped, 'utf8') > maxBytes) {
    const excess = Buffer.byteLength(wrapped, 'utf8') - maxBytes;
    const tight = clipUtf8Bytes(text, Math.max(0, Buffer.byteLength(text, 'utf8') - excess));
    text = tight.text;
    wrapped = wrapUntrustedContent(label, text);
    resultTruncated = true;
  }
  return { text: wrapped, truncated: resultTruncated };
}

function extractAttachments(propsJson) {
  const props = parseJson(propsJson, {});
  if (!Array.isArray(props.attachments)) return [];
  return props.attachments
    .map((a) => str(typeof a === 'string' ? a : a?.name ?? a?.filename ?? a?.title).trim())
    .filter(Boolean)
    .slice(0, 5)
    .map((name) => wrapBoundedText('attachment', name, 256).text);
}

function tokenizeQuery(query) {
  const matches = str(query).toLowerCase().match(/[\p{L}\p{N}_-]{2,}/gu) || [];
  return [...new Set(matches)].slice(0, 6);
}

function collectSearchMatches(db, query, { channelId, threadId, limit }) {
  const hits = new Map();
  const addResult = (res, weight) => {
    for (const g of res.groups || []) {
      if (threadId && str(g.thread_id) !== threadId) continue;
      for (const m of g.matches || []) {
        const prev = hits.get(m.post_id);
        hits.set(m.post_id, {
          post_id: m.post_id,
          score: (prev ? prev.score : 0) + weight,
          create_at: num(m.create_at, 0),
        });
      }
    }
  };
  addResult(search(db, query, { limit: threadId ? 100 : Math.min(40, limit * 2), channelId }), 1000);
  if (hits.size < limit) {
    for (const tok of tokenizeQuery(query)) {
      addResult(search(db, tok, { limit: 40, channelId }), 10);
    }
  }
  return [...hits.values()].sort((a, b) => (b.score - a.score) || (b.create_at - a.create_at)).slice(0, limit);
}

export function hydratePost(db, postId, meId, safeOrigin, maxTextBytes = MAX_CHAT_TOOL_RESULT_BYTES) {
  const row = db.prepare(`
    SELECT p.*, u.username, u.first_name, u.last_name, u.nickname, u.display_name,
      c.type AS ch_type, c.name AS ch_name, c.display_name AS ch_display_name,
      c.resolved_display_name AS ch_resolved_display_name, c.peer_user_id AS ch_peer_user_id
    FROM posts p
    LEFT JOIN users u ON u.id = p.user_id
    LEFT JOIN channels c ON c.id = p.channel_id
    WHERE p.id = ?
  `).get(postId);
  if (!row) return null;
  const ch = { id: row.channel_id, type: row.ch_type, name: row.ch_name, display_name: row.ch_display_name, resolved_display_name: row.ch_resolved_display_name, peer_user_id: row.ch_peer_user_id };
  const bounded = wrapBoundedText('post', row.message, maxTextBytes);
  const attachments = extractAttachments(row.props_json);
  return {
    item: {
      post_id: str(row.id),
      thread_id: str(row.thread_id),
      channel_id: str(row.channel_id),
      channel_name: redactSecrets(resolveChannelDisplay(db, ch, meId) || str(row.ch_name)),
      author: redactSecrets(userDisplayName(row) || str(row.user_id)),
      create_at: num(row.create_at, 0),
      permalink: safeOrigin ? `${safeOrigin}/pl/${encodeURIComponent(str(row.id))}` : null,
      ref: `${str(row.thread_id)}/${str(row.id)}`,
      text: bounded.text,
      ...(attachments.length ? { attachments } : {}),
    },
    truncated: bounded.truncated,
  };
}

export function packWithinByteBudget(basePayload, fieldName, candidates, toolName, maxBytes = MAX_CHAT_TOOL_OUTPUT_BYTES) {
  const packed = [];
  let truncated = false;
  for (const cand of candidates) {
    const next = { ...basePayload, [fieldName]: [...packed, cand], truncated };
    const wire = wrapUntrustedContent(`tool:${toolName}`, redactSecrets(jsonText(next, '{}')));
    if (Buffer.byteLength(wire, 'utf8') > maxBytes) {
      truncated = true;
      break;
    }
    packed.push(cand);
  }
  return { ...basePayload, [fieldName]: packed, truncated };
}

export function searchLocalPosts(db, args = {}, { mmUrl = '' } = {}) {
  const query = str(args.query).trim();
  const limit = clampInt(args.limit, 1, MAX_SEARCH_LIMIT, 10);
  const channelId = str(args.channel_id ?? args.channelId).trim() || null;
  const threadId = str(args.thread_id ?? args.threadId).trim() || null;
  if (!query) return { query: '', items: [], total: 0, truncated: false };
  const safeOrigin = resolveSafeOrigin(mmUrl);
  const meId = str(readMeUserId(db));
  const matches = collectSearchMatches(db, query, { channelId, threadId, limit });
  const hydrated = [];
  let anyClipped = false;
  for (const m of matches) {
    const res = hydratePost(db, m.post_id, meId, safeOrigin, MAX_CHAT_TOOL_RESULT_BYTES);
    if (!res) continue;
    if (res.truncated) anyClipped = true;
    hydrated.push(res.item);
  }
  const packed = packWithinByteBudget({ query: redactSecrets(query), total: matches.length }, 'items', hydrated, 'search_local_posts');
  return { ...packed, truncated: Boolean(packed.truncated || anyClipped) };
}

export function getLocalThread(db, args = {}, { mmUrl = '' } = {}) {
  const threadId = str(args.thread_id ?? args.threadId).trim();
  if (!threadId) throw fail(400, 'THREAD_ID_REQUIRED', 'Обязателен thread_id');
  const limit = clampInt(args.limit, 1, MAX_THREAD_LIMIT, MAX_THREAD_LIMIT);
  const threadRow = db.prepare('SELECT id, channel_id, title, reply_count FROM threads WHERE id = ?').get(threadId);
  const rows = db.prepare('SELECT id FROM posts WHERE thread_id = ? ORDER BY create_at ASC, seq ASC LIMIT ?').all(threadId, limit);
  if (!threadRow && !rows.length) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${threadId} не найден`);
  const totalPosts = num(db.prepare('SELECT COUNT(*) AS c FROM posts WHERE thread_id = ?').get(threadId)?.c, rows.length);
  const safeOrigin = resolveSafeOrigin(mmUrl);
  const meId = str(readMeUserId(db));
  const posts = [];
  let anyClipped = false;
  for (const r of rows) {
    const res = hydratePost(db, r.id, meId, safeOrigin, MAX_CHAT_TOOL_RESULT_BYTES);
    if (!res) continue;
    if (res.truncated) anyClipped = true;
    posts.push(res.item);
  }
  const base = { thread_id: threadId, channel_id: str(threadRow?.channel_id || posts[0]?.channel_id), total_posts: totalPosts };
  const packed = packWithinByteBudget(base, 'posts', posts, 'get_local_thread');
  return { ...packed, truncated: Boolean(packed.truncated || anyClipped || totalPosts > packed.posts.length) };
}

// Канал читается с конца; бюджет отдаётся самым свежим сообщениям.
export function getLocalChannelPosts(db, args = {}, { mmUrl = '' } = {}) {
  const channelId = str(args.channel_id ?? args.channelId).trim();
  if (!channelId) throw fail(400, 'CHANNEL_ID_REQUIRED', 'Обязателен channel_id');
  const limit = clampInt(args.limit, 1, MAX_THREAD_LIMIT, MAX_THREAD_LIMIT);
  const rows = db.prepare('SELECT id FROM posts WHERE channel_id = ? ORDER BY create_at DESC, seq DESC LIMIT ?').all(channelId, limit);
  const total = num(db.prepare('SELECT COUNT(*) AS c FROM posts WHERE channel_id = ?').get(channelId)?.c, 0);
  const origin = resolveSafeOrigin(mmUrl), meId = str(readMeUserId(db));
  const hydrated = rows.map((r) => hydratePost(db, r.id, meId, origin)).filter(Boolean);
  const packed = packWithinByteBudget({ channel_id: channelId, total_posts: total }, 'posts', hydrated.map((r) => r.item), 'get_local_channel_posts');
  return { ...packed, posts: packed.posts.reverse(), truncated: packed.truncated || hydrated.some((r) => r.truncated) || total > packed.posts.length };
}

export function executeChatToolCall(db, { name, args = {}, mmUrl = '', allowExternalContext = true } = {}) {
  const toolName = str(name).trim();
  const bucket = getMetricsBucket(db);
  const startedAt = Date.now();
  if (!CHAT_TOOLS.includes(toolName)) {
    bucket.rejected_calls += 1;
    throw fail(403, 'UNKNOWN_CHAT_TOOL', `Инструмент ${toolName || '(empty)'} запрещён`);
  }
  if (!allowExternalContext) {
    bucket.rejected_calls += 1;
    throw fail(403, 'EXTERNAL_CONTEXT_DISABLED', 'Внешний контекст отключён');
  }
  const result = toolName === 'search_local_posts'
    ? searchLocalPosts(db, args, { mmUrl })
    : toolName === 'get_local_channel_posts' ? getLocalChannelPosts(db, args, { mmUrl }) : getLocalThread(db, args, { mmUrl });
  const content = wrapUntrustedContent(`tool:${toolName}`, redactSecrets(jsonText(result, '{}')));
  const bytes = Buffer.byteLength(content, 'utf8');
  bucket.total_calls += 1;
  bucket.by_tool[toolName] += 1;
  bucket.bytes_total += bytes;
  return {
    ok: true,
    tool: toolName,
    result,
    content,
    bytes,
    truncated: Boolean(result.truncated),
    metrics: { duration_ms: Math.max(0, Date.now() - startedAt), ...getChatToolMetrics(db) },
  };
}
