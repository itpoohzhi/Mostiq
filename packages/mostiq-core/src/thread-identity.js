// REQ-01 (UX-v11): единые поля ЛС / автора / заголовка треда для inbox, CRT-слайса и ленты канала.
// Чистые функции + только SELECT (Mattermost read-only).
import { RAW_DM_RE, isRawId } from './author-label.js';
import { userDisplayName } from './normalize.js';
import { extractWebhookMeta, resolvePostActor } from './reply-meta.js';
import { hasUsersTable, resolveChannelDisplay, rootTitleText } from './passport-auto.js';
import { alertThreadTitle } from './thread-title-alert.js';
import { num, preview, str } from './util.js';

export const DM_TITLE_PREFIX = 'Личная переписка';
// Заглушки, которые никогда не показываются как ФИО собеседника.
const PLACEHOLDERS = new Set(['Участник', 'Личная переписка', 'Личные сообщения', 'Заметки (вы)', 'me']);

// Пустая строка, если метка — сырой ID, ЛС-заглушка или «Участник».
export function usableLabel(value) {
  const s = str(value).trim();
  if (!s || isRawId(s) || PLACEHOLDERS.has(s)) return '';
  const lsRest = /^ЛС\s+(.+)$/.exec(s);
  return lsRest && isRawId(lsRest[1]) ? '' : s;
}

export function userLabel(db, userId) {
  const id = str(userId).trim();
  if (!id || !hasUsersTable(db)) return '';
  return usableLabel(userDisplayName(db.prepare('SELECT * FROM users WHERE id = ?').get(id)));
}

export const isDmChannel = (channel, channelId = '') => str(channel?.type) === 'D'
  || RAW_DM_RE.test(str(channel?.name)) || RAW_DM_RE.test(str(channelId));

// ID собеседника: channels.peer_user_id, иначе разбор name «uid1__uid2» с исключением me.
export function peerUserIdOf(channel, meId = '') {
  const explicit = str(channel?.peer_user_id).trim();
  if (explicit) return explicit;
  const parts = str(channel?.name).split('__').filter(Boolean);
  if (parts.length < 2) return null;
  return parts.find((id) => id !== meId) || parts[0] || null;
}

// ФИО из users; запасной вариант — нормальные display_name канала. Никогда сырой ID и «Участник».
export function peerNameOf(db, channel, peerId) {
  return userLabel(db, peerId) || usableLabel(channel?.display_name) || usableLabel(channel?.resolved_display_name) || null;
}

export const dmTitle = (peerName) => (peerName ? `${DM_TITLE_PREFIX} с ${peerName}` : DM_TITLE_PREFIX);

// Последнее сообщение всего DM-канала (а не одного треда): по нему считаются preview и needs_reply.
export const dmLastPost = (db, channelId) => db.prepare('SELECT message, user_id FROM posts WHERE channel_id = ? ORDER BY create_at DESC, seq DESC LIMIT 1').get(str(channelId));

// Общий набор полей. first — корневое сообщение треда, last — последнее (для DM — последнее в канале).
export function threadIdentityFields(db, { t, channel, meId = '', passport = null, first = null, last = null, channelLabel = '' }) {
  const isDm = isDmChannel(channel, t.channel_id);
  const peerId = isDm ? peerUserIdOf(channel, meId) : null;
  const peerName = isDm ? peerNameOf(db, channel, peerId) : null;
  const authorId = str(first?.user_id || t.author_id);
  const author = authorId && hasUsersTable(db) ? db.prepare('SELECT * FROM users WHERE id = ?').get(authorId) : null;
  const root = { ...first, is_bot: Boolean(author?.is_bot) };
  const webhook = extractWebhookMeta(root);
  const manual = passport && num(passport.title_locked) && str(passport.title);
  const label = usableLabel(channelLabel) || usableLabel(resolveChannelDisplay(db, channel, meId, peerName || '')) || (isDm ? 'Личные сообщения' : 'Канал');
  // Заголовок канального треда — строго из первого (корневого) сообщения, не из последнего ответа.
  const channelTitle = (passport?.title_locked === 1 || passport?.title_source === 'llm' ? str(passport.title) : '') || rootTitleText(first, 160) || str(passport?.title) || usableLabel(t.title) || alertThreadTitle(first, label) || 'Тред без заголовка';
  return {
    is_dm: isDm, peer_user_id: peerId, peer_name: peerName,
    author_id: webhook.from_webhook ? null : authorId || null,
    author_name: resolvePostActor(root, userLabel(db, authorId)) || null,
    is_bot: webhook.is_bot, from_webhook: webhook.from_webhook, override_icon_url: webhook.override_icon_url,
    channel_type: str(channel?.type), resolved_display_name: label,
    title: manual ? str(passport.title) : (isDm ? dmTitle(peerName) : channelTitle),
    first_preview: preview(first?.message, 160), preview: preview((last || first)?.message, 160),
  };
}

// Локальный путь tab=threads: сумма unread по всем тредам DM-канала (в списке остаётся одна строка на ЛС).
export function withDmChannelUnread(db, entries) {
  const sum = db.prepare("SELECT SUM(COALESCE(unread_count, 0)) AS u, SUM(COALESCE(mentions_count, 0)) AS m FROM threads WHERE channel_id = ?");
  const isDm = db.prepare("SELECT 1 FROM channels WHERE id = ? AND type = 'D'");
  return entries.map((e) => {
    if (!isDm.get(e.t.channel_id)) return e;
    const s = sum.get(e.t.channel_id);
    return { ...e, t: { ...e.t, unread_count: num(s?.u), mentions_count: num(s?.m) } };
  });
}
