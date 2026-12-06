// Контекст активной области: только локальное чтение, целые JSON-записи и безопасные ссылки.
import { getMmSession, DEFAULT_MM_URL } from './mm-session.js';
import { getAppSetting } from './notification-settings.js';
import { readMeUserId } from './identity.js';
import { userDisplayName } from './normalize.js';
import { resolveChannelDisplay } from './passport-auto.js';
import { clipUtf8Bytes } from './agents-store.js';
import { hydratePost, packWithinByteBudget, resolveSafeOrigin, redactSecrets, wrapUntrustedContent, MAX_CHAT_TOOL_RESULT_BYTES } from './chat-tools.js';
import { jsonText, str } from './util.js';

export const MAX_CHAT_CONTEXT_BYTES = 20 * 1024;
export const MAX_CHAT_CONTEXT_POSTS = 40;
const bounded = (value) => clipUtf8Bytes(redactSecrets(str(value)), MAX_CHAT_TOOL_RESULT_BYTES).text;

export function resolveChatMmUrl(db, { mmUrl = '', dataDir = '' } = {}) {
  return mmUrl || (dataDir ? getMmSession(db, dataDir).mm_url : '') || getAppSetting(db, 'mm_url', DEFAULT_MM_URL);
}

export function buildChatContextBlock(db, session, options = {}) {
  const origin = resolveSafeOrigin(resolveChatMmUrl(db, options));
  const postLink = (id) => origin && id ? `${origin}/pl/${encodeURIComponent(id)}` : null;
  const scopeKind = session.scope_kind, scopeId = session.scope_id || (scopeKind === 'global' ? 'workspace' : '');
  const thread = db.prepare(`SELECT t.*, p.title AS passport_title, p.gist, p.status, p.title_locked
    FROM threads t LEFT JOIN thread_passports p ON p.thread_id = t.id WHERE t.id = ?`).get(scopeId);
  let channelId = session.channel_id || (scopeKind === 'thread' ? thread?.channel_id : scopeId) || '';
  if (scopeKind === 'dm' && (!session.channel_id || session.channel_id === scopeId) && thread) channelId = thread.channel_id;
  if (scopeKind === 'global') channelId = '';
  const channel = db.prepare(`SELECT c.*, t.name AS team_name FROM channels c
    LEFT JOIN teams t ON t.id = c.team_id WHERE c.id = ?`).get(channelId);
  const meId = str(readMeUserId(db));
  const payload = { scope_kind: scopeKind, scope_id: scopeId, channel_id: channelId, permalink: null };
  if (scopeKind !== 'global') payload.channel_name = bounded(channel ? resolveChannelDisplay(db, channel, meId) : '');
  if (scopeKind === 'thread') {
    Object.assign(payload, { thread_id: scopeId, thread_title: bounded(thread?.passport_title || thread?.title),
      gist: bounded(thread?.gist), status: bounded(thread?.status), title_locked: Boolean(thread?.title_locked),
      permalink: postLink(thread?.root_post_id || scopeId) });
  }
  if (scopeKind === 'dm') {
    const peer = channel?.peer_user_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(channel.peer_user_id) : null;
    payload.peer_name = bounded(peer ? userDisplayName(peer) : payload.channel_name);
  }
  const rows = scopeKind === 'thread'
    ? db.prepare('SELECT id FROM posts WHERE thread_id = ? ORDER BY create_at DESC, seq DESC LIMIT ?').all(scopeId, MAX_CHAT_CONTEXT_POSTS)
    : scopeKind === 'global'
      ? db.prepare('SELECT id FROM posts ORDER BY create_at DESC, seq DESC LIMIT ?').all(MAX_CHAT_CONTEXT_POSTS)
      : db.prepare('SELECT id FROM posts WHERE channel_id = ? ORDER BY create_at DESC, seq DESC LIMIT ?').all(channelId, MAX_CHAT_CONTEXT_POSTS);
  if (scopeKind === 'dm' || scopeKind === 'channel') payload.permalink = postLink(rows[0]?.id);
  if (scopeKind === 'channel' && origin && channel?.team_name && channel?.name) {
    payload.permalink = `${origin}/${encodeURIComponent(channel.team_name)}/channels/${encodeURIComponent(channel.name)}`;
  }
  let base = payload;
  if (scopeKind === 'global') {
    const overview = db.prepare(`SELECT t.id, t.root_post_id, t.title, t.channel_id, t.unread_count,
      c.display_name AS channel_name, COALESCE(r.needs_reply, 0) AS needs_reply
      FROM threads t LEFT JOIN channels c ON c.id = t.channel_id
      LEFT JOIN thread_reply_state r ON r.thread_id = t.id
      WHERE t.unread_count > 0 OR r.needs_reply = 1
      ORDER BY t.unread_count DESC, r.needs_reply DESC, t.last_post_at DESC, t.id LIMIT ?`).all(MAX_CHAT_CONTEXT_POSTS);
    base = packWithinByteBudget(payload, 'threads', overview.map((r) => ({
      thread_id: r.id, thread_title: bounded(r.title), channel_id: r.channel_id, channel_name: bounded(r.channel_name),
      unread_count: r.unread_count, needs_reply: Boolean(r.needs_reply), permalink: postLink(r.root_post_id || r.id),
    })), 'chat_context', MAX_CHAT_CONTEXT_BYTES / 2);
  }
  const posts = rows.map((r) => hydratePost(db, r.id, meId, origin)).filter(Boolean);
  const packed = packWithinByteBudget(base, 'posts', posts.map((r) => r.item), 'chat_context', MAX_CHAT_CONTEXT_BYTES);
  packed.posts.reverse();
  packed.truncated = Boolean(base.truncated || packed.truncated || posts.some((r) => r.truncated));
  const block = wrapUntrustedContent('chat_context', redactSecrets(jsonText(packed, '{}')));
  return { payload: packed, permalink: packed.permalink, block };
}
