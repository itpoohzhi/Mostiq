// Канонический notification/v1 DTO: surrogate-safe обрезка, RW-002 body и 16 KiB бюджет.
import { str, num } from './util.js';

export const NOTIFICATION_SCHEMA_VERSION = 'notification/v1';
export const MAX_TITLE_CODE_POINTS = 120;
export const MAX_BODY_CODE_POINTS = 400;
export const MAX_DTO_BYTES = 16 * 1024;

export function dropUnclosedMarkers(value) {
  let text = str(value);
  const fences = [...text.matchAll(/```/g)];
  if (fences.length % 2) text = text.slice(0, fences.at(-1).index);
  const maskCode = (s) => s.replace(/```[\s\S]*?```|`[^`]*`/g, (code) => ' '.repeat(code.length));
  const link = /\[[^\]\n]*\]\([^\)\n]*$|\[[^\]\n]*$/.exec(maskCode(text));
  if (link) text = text.slice(0, link.index);
  // Токенизация от длинного маркера к короткому сохраняет закрытые пары.
  const pending = new Map();
  for (const match of maskCode(text).matchAll(/\*\*\*|\*\*|__|~~|`|\*|(?<!\w)_|_(?!\w)/g)) {
    const marker = match[0];
    if (pending.has(marker)) pending.delete(marker);
    else pending.set(marker, match.index);
  }
  for (const [marker, index] of [...pending].sort((a, b) => b[1] - a[1])) text = text.slice(0, index) + text.slice(index + marker.length);
  return text;
}

function safeIconUrl(value) {
  try { const u = new URL(str(value)); return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''; }
  catch { return ''; }
}

export function sliceCodePoints(value, max) {
  const chars = Array.from(str(value));
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, Math.max(0, max)).join('');
}

export function safeId(value) {
  const s = str(value).trim();
  if (!s || s.includes('://') || /[/\\?#\s]/.test(s)) return '';
  return /^[A-Za-z0-9._:-]{1,128}$/.test(s) ? s : '';
}

function normalizeAttachments(rawAttachments) {
  if (!Array.isArray(rawAttachments)) return [];
  const out = [];
  for (const item of rawAttachments) {
    const name = str(typeof item === 'string' ? item : item?.name ?? item?.filename).trim();
    const fields = Object.fromEntries(['pretext', 'title', 'text', 'fallback'].map((key) => [key, dropUnclosedMarkers(sliceCodePoints(item?.[key], MAX_BODY_CODE_POINTS))]).filter(([, value]) => value));
    if (name || Object.keys(fields).length) out.push({ ...(name ? { name: sliceCodePoints(name, 160) } : {}), ...fields });
  }
  return out;
}

function resolveReason(raw) {
  const src = str(raw.reason || raw.decision_reason || raw.kind).toLowerCase();
  if (raw.is_mentioned === true || raw.isMentioned === true || src === 'mention' || src === 'mention_override') {
    return 'mention';
  }
  if ([raw.kind, raw.reason, raw.decision_reason].some((v) => v === 'alert' || v === 'alert_channel')) return 'alert';
  if (src === 'direct' || src === 'dm' || raw.is_dm === true || str(raw.channel_type ?? raw.channelType).toUpperCase() === 'D') {
    return 'direct';
  }
  return num(raw.reply_count ?? raw.replyCount, 0) >= 1 || raw.root_id ? 'thread' : 'message';
}

function resolveTitle(authorName, channelName) {
  if (authorName && channelName) return sliceCodePoints(`${authorName} · ${channelName}`, MAX_TITLE_CODE_POINTS);
  if (authorName || channelName) return sliceCodePoints(authorName || channelName, MAX_TITLE_CODE_POINTS);
  return 'Mostiq';
}

function resolveBody(raw, attachments, attachmentCount) {
  const hasMsg = raw.message !== undefined && raw.message !== null;
  const msg = hasMsg
    ? str(raw.message).trim()
    : str(raw.text !== undefined ? raw.text : raw.body).trim();
  const slack = attachmentText(attachments);
  if (msg || slack) {
    const suffix = attachmentCount > 0 ? ` · Вложения: ${attachmentCount}` : '';
    return sliceCodePoints(`${[msg, slack].filter(Boolean).join('\n')}${suffix}`, MAX_BODY_CODE_POINTS);
  }
  if (attachments.length > 0) {
    return sliceCodePoints(attachments.map((a) => a.name).filter(Boolean).join(', '), MAX_BODY_CODE_POINTS);
  }
  if (attachmentCount > 0) {
    return sliceCodePoints(`Вложения: ${attachmentCount}`, MAX_BODY_CODE_POINTS);
  }
  return '';
}

function resolveChannelName(raw, isDm, authorName) {
  const rawName = str(raw.channel_name ?? raw.channelName).trim();
  return sliceCodePoints(isDm ? (str(raw.peer_name ?? raw.peerName).trim() || rawName || authorName) : rawName, 120);
}

function resolveAttachmentCount(raw, attachments, fileIds) {
  return Math.max(attachments.length, num(raw.attachment_count ?? raw.attachmentCount, 0), fileIds.length);
}

function byteSize(obj) {
  return Buffer.byteLength(JSON.stringify(obj), 'utf8');
}

function shrinkFieldToBudget(dto, key) {
  const chars = Array.from(str(dto[key]));
  if (!chars.length) return;
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    dto[key] = chars.slice(0, mid).join('');
    if (byteSize(dto) <= MAX_DTO_BYTES) lo = mid;
    else hi = mid - 1;
  }
  dto[key] = dropUnclosedMarkers(chars.slice(0, lo).join(''));
}

// Бюджет режет вложения и текст: post_id, user_id, click и click_channel неприкосновенны.
export function enforceByteBudget(dto) {
  if (byteSize(dto) <= MAX_DTO_BYTES) return dto;
  while (dto.attachments.length > 0 && byteSize(dto) > MAX_DTO_BYTES) {
    dto.attachments = dto.attachments.slice(0, Math.floor(dto.attachments.length / 2));
  }
  if (byteSize(dto) > MAX_DTO_BYTES) shrinkFieldToBudget(dto, 'body');
  if (byteSize(dto) > MAX_DTO_BYTES) shrinkFieldToBudget(dto, 'thread_title');
  if (byteSize(dto) > MAX_DTO_BYTES) shrinkFieldToBudget(dto, 'title');
  if (byteSize(dto) > MAX_DTO_BYTES) shrinkFieldToBudget(dto, 'author_name');
  return dto;
}

export function buildNotificationDto(raw = {}) {
  const channelId = safeId(raw.channel_id ?? raw.channelId);
  const threadId = safeId(raw.thread_id ?? raw.threadId);
  const teamId = safeId(raw.team_id ?? raw.teamId);
  const postId = safeId(raw.post_id ?? raw.postId);
  const safeUserId = safeId(raw.user_id ?? raw.userId);
  const authorName = dropUnclosedMarkers(sliceCodePoints(str(raw.author_name ?? raw.authorName).trim(), 120));
  const isDm = raw.is_dm === true || ['direct', 'dm'].includes(raw.reason ?? raw.kind) || str(raw.channel_type ?? raw.channelType).toUpperCase() === 'D';
  const channelName = resolveChannelName(raw, isDm, authorName);
  const threadTitle = dropUnclosedMarkers(sliceCodePoints(str(raw.thread_title ?? raw.threadTitle).trim(), 200));
  const attachments = normalizeAttachments(raw.attachments);
  const fileIds = Array.isArray(raw.file_ids ?? raw.fileIds) ? (raw.file_ids ?? raw.fileIds) : [];
  const attachmentCount = resolveAttachmentCount(raw, attachments, fileIds);
  const reason = resolveReason(raw);
  const priority = reason === 'mention' || reason === 'alert' || raw.priority === 'high' ? 'high' : 'normal';
  const dto = {
    schema_version: NOTIFICATION_SCHEMA_VERSION,
    id: str(raw.id),
    thread_id: threadId || str(raw.thread_id ?? raw.threadId),
    channel_id: channelId || str(raw.channel_id ?? raw.channelId),
    post_id: postId,
    user_id: safeUserId, avatar_url: (raw.is_bot ?? raw.isBot) ? safeIconUrl(raw.override_icon_url ?? raw.overrideIconUrl) : (safeUserId ? `/api/v1/users/${safeUserId}/avatar` : ''),
    is_bot: Boolean(raw.is_bot ?? raw.isBot), override_icon_url: safeIconUrl(raw.override_icon_url ?? raw.overrideIconUrl),
    click_channel: channelId ? { kind: 'channel', channel_id: channelId } : null,
    is_dm: isDm, peer_name: isDm ? channelName : '', root_id: safeId(raw.root_id),
    channel_name: channelName,
    thread_title: threadTitle,
    author_name: authorName,
    title: dropUnclosedMarkers(resolveTitle(authorName, channelName)),
    body: dropUnclosedMarkers(resolveBody(raw, attachments, attachmentCount)),
    attachments, attachment_count: attachmentCount,
    reply_count: Math.max(0, num(raw.reply_count ?? raw.replyCount, 0)),
    reason, priority,
    play_sound: Boolean(raw.play_sound ?? raw.playSound),
    default_silent: Boolean(raw.default_silent ?? raw.defaultSilent),
    created_at: num(raw.created_at ?? raw.createdAt, 0),
    click: { kind: 'thread', team_id: teamId, channel_id: channelId, thread_id: threadId, post_id: postId },
  };
  return enforceByteBudget(dto);
}

// Slack fallback используется только при отсутствии содержательных полей.
export function attachmentText(attachments) {
  return attachments.map((a) => [a.pretext, a.title, a.text].filter(Boolean).join('\n') || a.fallback || '').filter(Boolean).join('\n');
}
