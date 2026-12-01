// Денормализация метаданных цитат ТОЛЬКО из уже загруженных постов: 0 новых запросов к MM.
import { str, parseJson } from './util.js';
import { userDisplayName } from './normalize.js';

function postProps(post) {
  if (!post || typeof post !== 'object') return {};
  if (post.props && typeof post.props === 'object') return post.props;
  const parsed = parseJson(post.props_json, {});
  return parsed && typeof parsed === 'object' ? parsed : {};
}

export function extractReplyTargetId(post) {
  const id = postProps(post).reply_to_post_id;
  return typeof id === 'string' ? id : '';
}

export function resolvePostRootId(post) {
  const rootId = postProps(post).root_id;
  if (typeof rootId === 'string' && rootId) return rootId;
  const threadId = str(post?.thread_id);
  return threadId && threadId !== str(post?.id) ? threadId : '';
}

function toPlainText(text) {
  return str(text)
    .replace(/```[^\n`]*\n?([\s\S]*?)```/g, ' $1 ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function replyExcerpt(message, maxExcerpt = 160) {
  const limit = Number.isFinite(maxExcerpt) && maxExcerpt > 0 ? Math.floor(maxExcerpt) : 160;
  const line = toPlainText(message);
  return line.length > limit ? line.slice(0, limit) : line;
}

function lookupUser(usersById, userId) {
  if (!usersById || !userId) return null;
  if (typeof usersById.get === 'function') return usersById.get(userId) || null;
  return typeof usersById === 'object' ? usersById[userId] || null : null;
}

function targetAuthor(target, usersById) {
  const uid = str(target.user_id) || str(target.author_id);
  const known = userDisplayName(lookupUser(usersById, uid));
  return known || str(target.author) || str(target.username);
}

export function buildReplyMetaIndex(rows, { usersById = null, maxExcerpt = 160 } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const byId = new Map();
  for (const row of list) {
    const id = str(row?.id);
    if (id && !byId.has(id)) byId.set(id, row);
  }
  const index = new Map();
  for (const row of list) {
    const id = str(row?.id);
    const targetId = extractReplyTargetId(row);
    if (!id || !targetId || index.has(id)) continue;
    const target = byId.get(targetId);
    if (!target) {
      index.set(id, { reply_to_post_id: targetId, reply_to_missing: true, reply_to_author: '', reply_to_excerpt: '' });
      continue;
    }
    index.set(id, {
      reply_to_post_id: targetId,
      reply_to_missing: false,
      reply_to_author: targetAuthor(target, usersById),
      reply_to_excerpt: replyExcerpt(target.message ?? target.text, maxExcerpt),
    });
  }
  return index;
}
