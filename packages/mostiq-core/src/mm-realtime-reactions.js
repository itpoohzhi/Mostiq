// Применение WS-событий reaction_added / reaction_removed для MmRealtimeClient.
import { applyReactionEvent } from './reactions-store.js';
import { parseJson, str } from './util.js';

export function handleRealtimeReactionEvent(db, { kind, data, meId = '', nowMs = Date.now(), emit = null } = {}) {
  if (!db || !data) return false;
  const raw = typeof data.reaction === 'string' ? parseJson(data.reaction, null) : (data.reaction || data);
  if (!raw || typeof raw !== 'object') return false;
  const postId = str(raw.post_id).trim();
  const userId = str(raw.user_id).trim();
  const emojiName = str(raw.emoji_name).trim();
  if (!postId || !userId || !emojiName) return false;
  const parsedTs = Number(raw.create_at);
  const createAt = Number.isFinite(parsedTs) && parsedTs > 0 ? parsedTs : nowMs;
  try {
    const res = applyReactionEvent(db, { kind, post_id: postId, user_id: userId, emoji_name: emojiName, create_at: createAt, meUserId: meId });
    if (emit) {
      const postRow = db.prepare('SELECT channel_id FROM posts WHERE id = ?').get(postId);
      emit('reaction.updated', {
        post_id: postId, channel_id: str(postRow?.channel_id), emoji_name: emojiName, action: kind, reactions: res.reactions,
      });
    }
    return true;
  } catch {
    return false;
  }
}
