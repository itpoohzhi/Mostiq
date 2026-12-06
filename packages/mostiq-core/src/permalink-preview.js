// Превью ссылки: локальный пост либо безопасное чтение Mattermost без записи в БД.
import { getMmSession, mmFetchGet } from './mm-session.js';
import { readSecretFile } from './secret-store.js';
import { readMeUserId } from './identity.js';
import { getPostReactions } from './reactions-store.js';
import { resolveChannelDisplay } from './passport-auto.js';
import { userDisplayName } from './normalize.js';
import { fail, str, num, parseJson } from './util.js';

export const SAFE_MM_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

function aggregateReactions(rows, meId) {
  const grouped = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const emoji = str(row?.emoji_name);
    if (!emoji) continue;
    const item = grouped.get(emoji) || { emoji_name: emoji, count: 0, me: false };
    item.count += 1;
    item.me ||= Boolean(meId && str(row.user_id) === meId);
    grouped.set(emoji, item);
  }
  return [...grouped.values()];
}

export async function getPostPreview(db, dataDir, postId, { fetchImpl = globalThis.fetch } = {}) {
  if (!SAFE_MM_ID_RE.test(str(postId))) throw fail(400, 'INVALID_POST_ID', 'Некорректный идентификатор сообщения');
  const meId = str(readMeUserId(db));
  let post = db.prepare('SELECT id, channel_id, user_id, create_at, message, file_ids_json, props_json FROM posts WHERE id = ?').get(postId);
  const local = Boolean(post);
  const session = dataDir ? getMmSession(db, dataDir) : { has_session: false };
  const token = session.has_session ? readSecretFile(dataDir, 'mm-session-token') : '';
  const hasActiveSession = Boolean(session.has_session && token);
  const get = (suffix) => mmFetchGet(session.mm_url, suffix, token, { fetchImpl });
  const best = async (suffix, fallback) => { try { return await get(suffix); } catch { return fallback; } };
  let rawRemotePost;
  if (!post) {
    if (!hasActiveSession) throw fail(404, 'POST_NOT_FOUND', 'Сообщение не найдено');
    try { rawRemotePost = await get(`/api/v4/posts/${postId}`); }
    catch (err) {
      if (err?.status === 404 || /Mattermost API 404\b/.test(str(err?.message))) throw fail(404, 'POST_NOT_FOUND', 'Сообщение не найдено');
      throw fail(err?.status === 401 ? 401 : 502, 'MM_API_ERROR', 'Не удалось получить сообщение Mattermost');
    }
    post = rawRemotePost || {};
  }
  const channelId = str(post.channel_id), userId = str(post.user_id);
  let ch = db.prepare('SELECT id, name, display_name, resolved_display_name, type, peer_user_id FROM channels WHERE id = ?').get(channelId);
  let user = db.prepare('SELECT id, username, first_name, last_name, display_name, nickname, is_bot FROM users WHERE id = ?').get(userId);
  const fileIds = local ? parseJson(post.file_ids_json, []) : (Array.isArray(post.file_ids) ? post.file_ids : []);
  let files = [], reactions = local ? getPostReactions(db, postId, meId) : [];
  if (hasActiveSession) {
    if (!ch && SAFE_MM_ID_RE.test(channelId)) ch = await best(`/api/v4/channels/${channelId}`, null);
    if (!user && SAFE_MM_ID_RE.test(userId)) user = await best(`/api/v4/users/${userId}`, null);
    files = Array.isArray(rawRemotePost?.metadata?.files) ? rawRemotePost.metadata.files
      : fileIds.length ? await best(`/api/v4/posts/${postId}/files/info`, []) : [];
    if (!local) reactions = aggregateReactions(Array.isArray(rawRemotePost?.metadata?.reactions) ? rawRemotePost.metadata.reactions : await best(`/api/v4/posts/${postId}/reactions`, []), meId);
  }
  return { ok: true, post: {
    id: str(post.id || postId), channel_id: channelId, channel_name: str(ch?.name),
    channel_display_name: (ch ? resolveChannelDisplay(db, ch, meId) : '') || str(ch?.resolved_display_name || ch?.display_name || ch?.name || channelId),
    user_id: userId, author_name: userDisplayName(user), author_username: str(user?.username),
    create_at: num(post.create_at, 0), message: str(post.message), file_ids: fileIds,
    files: (Array.isArray(files) ? files : []).map((f) => {
      const mime = str(f?.mime_type).split(';')[0].trim().toLowerCase();
      return { id: str(f?.id), name: str(f?.name), mime_type: mime, size: num(f?.size, 0), width: num(f?.width, 0), height: num(f?.height, 0), is_image: IMAGE_TYPES.includes(mime) };
    }), reactions, props: local ? parseJson(post.props_json, {}) : (post.props || {}),
  } };
}
