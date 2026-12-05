// Нормализация записей снапшота/JSONL/фикстур. DM: resolved_display_name никогда не 'me'.
import { str, num, boolInt, lower, jsonText } from './util.js';

export function pick(row, keys, fallback = undefined) {
  for (const key of keys) {
    const v = row ? row[key] : undefined;
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return fallback;
}

export function userDisplayName(user) {
  if (!user) return '';
  const full = [str(user.first_name), str(user.last_name)].filter(Boolean).join(' ').trim();
  return str(user.nickname) || str(user.display_name) || full || str(user.username) || str(user.id);
}

export function normalizeUser(raw, meId = '') {
  const id = str(pick(raw, ['id', 'user_id', 'userId']));
  if (!id) return null;
  return {
    id,
    username: str(pick(raw, ['username', 'user_name', 'login'])),
    first_name: str(pick(raw, ['first_name', 'firstName'])),
    last_name: str(pick(raw, ['last_name', 'lastName'])),
    nickname: str(pick(raw, ['nickname'])),
    display_name: str(pick(raw, ['display_name', 'displayName'])),
    is_me: meId && id === meId ? 1 : 0,
    raw_json: jsonText(raw, {}),
  };
}

export function dmPeerId(raw, meId) {
  const explicit = str(pick(raw, ['peer_user_id', 'peer_id', 'other_user_id']));
  if (explicit) return explicit;
  const parts = str(pick(raw, ['name', 'channel_name'])).split('__').filter(Boolean);
  if (parts.length === 2) return meId ? (parts.find((p) => p !== meId) || parts[1]) : parts[0];
  return '';
}

export function normalizeChannel(raw, { meId = '', users = new Map() } = {}) {
  const id = str(pick(raw, ['id', 'channel_id']));
  if (!id) return null;
  const type = str(pick(raw, ['type', 'channel_type']), 'O').toUpperCase();
  const name = str(pick(raw, ['name', 'channel_name']));
  const display = str(pick(raw, ['display_name', 'displayName']));
  let peer = null;
  let resolved;
  if (type === 'D') {
    peer = dmPeerId(raw, meId) || null;
    const label = userDisplayName(users.get(peer)) || str(pick(raw, ['peer_display_name']));
    resolved = label && lower(label) !== 'me' ? label : (peer ? `ЛС ${peer}` : 'Личные сообщения');
    if (peer && meId && peer === meId) resolved = 'Заметки (вы)';
  } else {
    resolved = display || name || id;
  }
  if (!resolved || lower(resolved) === 'me') resolved = type === 'D' ? 'Личные сообщения' : (name || id);
  return {
    id,
    team_id: str(pick(raw, ['team_id', 'teamId'])),
    type,
    name,
    display_name: display,
    resolved_display_name: resolved,
    peer_user_id: peer,
    is_muted: boolInt(pick(raw, ['is_muted', 'muted'])),
    raw_json: jsonText(raw, {}),
    updated_at: num(pick(raw, ['update_at', 'updated_at']), 0),
  };
}

// Whitelist props: reply_to_post_id, root_id, attachments и поля webhook/bot.
function safeProps(raw, rootId) {
  const props = pick(raw, ['props'], {});
  const src = props && typeof props === 'object' && !Array.isArray(props) ? props : {};
  const out = {};
  if (typeof src.reply_to_post_id === 'string' && src.reply_to_post_id !== '') {
    out.reply_to_post_id = src.reply_to_post_id;
  }
  if (rootId) out.root_id = rootId;
  if (Array.isArray(src.attachments)) out.attachments = src.attachments;
  if (src.from_webhook === true || src.from_webhook === 'true') out.from_webhook = true;
  if (src.is_bot === true || src.is_bot === 'true') out.is_bot = true;
  if (typeof src.override_username === 'string' && src.override_username.trim() !== '') {
    out.override_username = src.override_username.trim();
  }
  if (typeof src.override_icon_url === 'string' && src.override_icon_url.trim() !== '') {
    out.override_icon_url = src.override_icon_url.trim();
  }
  return out;
}

function safeFileIds(raw) {
  const ids = pick(raw, ['file_ids'], []);
  return Array.isArray(ids) ? ids.filter((v) => typeof v === 'string' && v !== '') : [];
}

export function normalizePost(raw) {
  const id = str(pick(raw, ['id', 'post_id']));
  if (!id) return null;
  const rootId = str(pick(raw, ['root_id', 'rootId', 'thread_id', 'threadId']));
  const message = str(pick(raw, ['message', 'text', 'message_text']));
  return {
    id,
    root_id: rootId,
    thread_id: rootId || id,
    channel_id: str(pick(raw, ['channel_id', 'channelId'])),
    user_id: str(pick(raw, ['user_id', 'userId', 'author_id'])),
    create_at: num(pick(raw, ['create_at', 'createAt', 'timestamp', 'ts']), 0),
    update_at: num(pick(raw, ['update_at', 'edit_at']), 0),
    message,
    message_lower: lower(message),
    type: str(pick(raw, ['type', 'post_type'])),
    props_json: jsonText(safeProps(raw, rootId), {}),
    file_ids_json: jsonText(safeFileIds(raw), []),
    reactions: Array.isArray(raw?.metadata?.reactions) ? raw.metadata.reactions : null,
    raw_json: jsonText(raw, {}),
  };
}

export function normalizeThread(raw) {
  const rootId = str(pick(raw, ['root_post_id', 'root_id', 'id', 'thread_id']));
  if (!rootId) return null;
  return {
    id: rootId,
    channel_id: str(pick(raw, ['channel_id', 'channelId'])),
    root_post_id: rootId,
    author_id: str(pick(raw, ['author_id', 'user_id'])),
    title: str(pick(raw, ['title'])),
    reply_count: num(pick(raw, ['reply_count']), 0),
    participants_json: jsonText(pick(raw, ['participants'], []), []),
    first_post_at: num(pick(raw, ['first_post_at', 'create_at']), 0),
    last_post_at: num(pick(raw, ['last_post_at', 'last_reply_at', 'update_at']), 0),
    last_reply_at: num(pick(raw, ['last_reply_at']), 0),
    unread_count: num(pick(raw, ['unread_count', 'unread_mentions']), 0),
    mentions_count: num(pick(raw, ['mentions_count', 'unread_mentions']), 0),
    is_following: boolInt(pick(raw, ['is_following', 'following'])),
    raw_json: jsonText(raw, {}),
  };
}
