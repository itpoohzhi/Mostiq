// Чистая группировка последовательных одинаковых сообщений ботов/вебхуков в ленте (REQ-UXV9-03, REQ-UXV9-09).
import { createHash } from 'node:crypto';
import { parseJson, str } from './util.js';
import { usableLabel, dmTitle } from './thread-identity.js';

export const DEFAULT_BOT_COLLAPSE_WINDOW_MS = 300_000;
export const BOT_COLLAPSE_MAX_EXPANDED = 20;

function extractProps(item) {
  if (!item || typeof item !== 'object') return {};
  if (item.props && typeof item.props === 'object') return item.props;
  const parsed = parseJson(item.props_json, {});
  return parsed && typeof parsed === 'object' ? parsed : {};
}

function normalizeAttachmentsForHash(props) {
  const raw = Array.isArray(props.attachments) ? props.attachments : [];
  if (raw.length === 0) return '';
  // Исключаем ts / footer_ts, чтобы периодические алерты с разными таймстемпами схлопывались (§5.1).
  const stripped = raw.map((att) => {
    if (!att || typeof att !== 'object') return att;
    const copy = {};
    for (const key of Object.keys(att).sort()) {
      if (key === 'ts' || key === 'footer_ts') continue;
      copy[key] = att[key];
    }
    return copy;
  });
  return createHash('sha256').update(JSON.stringify(stripped)).digest('hex');
}

function toDayKey(tsMs) {
  const d = new Date(tsMs);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function hasBlockingMeta(item, props, currentUser, insideThread = false) {
  if (!item || typeof item !== 'object') return true;
  // Обязательный гейт: сообщения людей никогда не схлопываются (AC-18).
  const fromWebhookProp = props.from_webhook === true || props.from_webhook === 'true';
  const isBotLike = Boolean(item.is_bot || item.from_webhook || fromWebhookProp);
  if (!isBotLike) return true;

  const rootId = str(item.root_id || props.root_id).trim();
  const threadId = str(item.thread_id).trim();
  const id = str(item.id).trim();
  if (!insideThread && rootId && rootId !== id) return true;
  if (!insideThread && threadId && id && threadId !== id) return true;

  const replyCount = Number(item.reply_count || 0);
  if (replyCount > 0) return true;

  if (Array.isArray(item.reactions) && item.reactions.length > 0) return true;
  if (item.has_reactions === true) return true;
  if (item.is_pinned === true) return true;

  const createAt = Number(item.create_at ?? item.created_at ?? 0);
  const editAt = Number(item.edit_at ?? item.update_at ?? 0);
  if (Number.isFinite(editAt) && Number.isFinite(createAt) && editAt > createAt) return true;

  if (Array.isArray(item.file_ids) && item.file_ids.length > 0) return true;
  if (Array.isArray(props.file_ids) && props.file_ids.length > 0) return true;

  if (item.has_mention === true || item.mention_you === true) return true;
  const msg = str(item.message ?? item.text);
  if (/@(?:channel|all|here)\b/i.test(msg)) return true;
  if (currentUser && typeof currentUser === 'string') {
    const uname = currentUser.trim().replace(/^@/, '');
    if (uname && new RegExp(`@${uname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(msg)) {
      return true;
    }
  }
  return false;
}

function buildGroupSignature(item, props) {
  const channelId = str(item.channel_id);
  const userId = str(item.user_id || item.author_id);
  const overrideUsername = str(item.override_username ?? props.override_username).trim();
  const rawText = str(item.message ?? item.text);
  const attHash = normalizeAttachmentsForHash(props);
  return `${channelId}\0${userId}\0${overrideUsername}\0${rawText}\0${attHash}`;
}

/**
 * Схлопывает подряд идущие идентичные сообщения ботов/вебхуков в окне windowMs и в рамках одного календарного дня.
 * @param {Array<object>} items
 * @param {{ currentUser?: string, windowMs?: number, enabled?: boolean }} [options]
 * @returns {Array<object>}
 */
export function groupConsecutiveBotPosts(items, options = {}) {
  const list = Array.isArray(items) ? items : [];
  if (options.enabled === false) return list.slice();
  const windowMs = Number.isFinite(Number(options.windowMs)) && Number(options.windowMs) >= 0
    ? Number(options.windowMs)
    : DEFAULT_BOT_COLLAPSE_WINDOW_MS;
  const currentUser = str(options.currentUser);

  const out = [];
  let prevGroup = null;
  let prevSig = '';
  let prevTs = 0;

  for (const item of list) {
    const props = extractProps(item);
    const ts = Number(item?.create_at ?? item?.created_at ?? 0);
    const eligible = Number.isFinite(ts) && ts > 0 && !hasBlockingMeta(item, props, currentUser, Boolean(options.insideThread));

    if (!eligible) {
      prevGroup = null;
      prevSig = '';
      prevTs = 0;
      out.push(item);
      continue;
    }

    const sig = buildGroupSignature(item, props);
    const sameWindow = prevGroup !== null
      && sig === prevSig
      && Math.abs(ts - prevTs) <= windowMs
      && toDayKey(ts) === toDayKey(prevTs);

    if (sameWindow) {
      prevGroup.collapsed_count += 1;
      prevGroup.collapsed_ids.push(str(item.id));
      prevGroup.collapsed_items.push(item);
      prevGroup.collapsed_last_ts = Math.max(prevGroup.collapsed_last_ts, ts);
      prevTs = ts;
    } else {
      const node = {
        ...item,
        collapsed_count: 1,
        collapsed_ids: [str(item.id)],
        collapsed_items: [item],
        collapsed_last_ts: ts,
      };
      out.push(node);
      prevGroup = node;
      prevSig = sig;
      prevTs = ts;
    }
  }
  return out;
}

/**
 * Схлопывает дублирующиеся однотипные бот/вебхук-треды в списке левой панели (например, повторяющиеся алерты ocserv_bot).
 * Оставляет самый свежий тред с тем же каналом, автором и заголовком/превью.
 * @param {Array<object>} items
 * @returns {Array<object>}
 */
export function collapseDuplicateBotThreads(items) {
  const list = Array.isArray(items) ? items : [];
  const out = [];
  const seen = new Map();
  for (const item of list) {
    if (!item || typeof item !== 'object') { out.push(item); continue; }
    const authorName = str(item.author_name).toLowerCase();
    const replyCount = Number(item.reply_count || 0);
    const isBotAuthor = authorName.endsWith('_bot') || authorName.includes('bot') || authorName.includes('alert') || Boolean(item.is_bot);
    if (!isBotAuthor || replyCount > 0) {
      out.push(item);
      continue;
    }
    const key = `${str(item.channel_id)}\0${str(item.author_id)}\0${str(item.subject || item.title).trim()}`;
    const existing = seen.get(key);
    if (!existing) {
      const node = { ...item, collapsed_count: 1, collapsed_ids: [str(item.thread_id)] };
      seen.set(key, node);
      out.push(node);
    } else {
      existing.collapsed_count = (existing.collapsed_count || 1) + 1;
      existing.collapsed_ids.push(str(item.thread_id));
      existing.unread_count = (Number(existing.unread_count) || 0) + (Number(item.unread_count) || 0);
    }
  }
  return out;
}

const isDmItem = (item) => item.is_dm === true || str(item.channel_type) === 'D';
const rowTs = (item) => Number(item.last_post_at ?? item.last_ts ?? 0) || 0;
const sumOf = (rows, field) => rows.reduce((acc, r) => acc + (Number(r[field]) || 0), 0);

/**
 * REQ-01 (UX-v11): ровно одна строка на личную переписку (channel_id) и на канальный тред (thread_id).
 * Победитель DM — строка с максимальным last_post_at; unread суммируется; needs_reply сбрасывается,
 * если последнее сообщение диалога — от me. Порядок первых вхождений сохраняется.
 * @param {Array<object>} items
 * @param {{ meId?: string, isDm?: (item: object) => boolean, sumFields?: string[] }} [options]
 * @returns {Array<object>}
 */
export function dedupeInboxRows(items, { meId = '', isDm = isDmItem, sumFields = ['unread_count', 'mentions_count'] } = {}) {
  const groups = new Map();
  const order = [];
  for (const item of Array.isArray(items) ? items : []) {
    const obj = item && typeof item === 'object';
    const dm = obj ? isDm(item) : false;
    const id = obj ? str(dm ? item.channel_id : (item.root_post_id || item.thread_id || item.id)) : '';
    if (!id) { order.push({ raw: item }); continue; }
    const key = `${dm ? 'D' : 'T'}\0${id}`;
    const group = groups.get(key);
    if (!group) {
      const created = { dm, winner: item, rows: [item] };
      groups.set(key, created);
      order.push(created);
    } else {
      group.rows.push(item);
      if (rowTs(item) > rowTs(group.winner)) group.winner = item;
    }
  }
  return order.map((g) => {
    if (!g.rows) return g.raw;
    if (!g.dm || g.rows.length === 1) return g.winner;
    const merged = { ...g.winner, merged_thread_ids: g.rows.map((r) => str(r.thread_id || r.id)) };
    const peer = [g.winner, ...g.rows].find((r) => usableLabel(r.peer_name));
    merged.peer_name = usableLabel(peer?.peer_name) || null;
    merged.peer_user_id = peer?.peer_user_id || g.rows.find((r) => r.peer_user_id)?.peer_user_id || null;
    if (merged.peer_name && !merged.title_locked) merged.title = dmTitle(merged.peer_name);
    merged.preview = g.winner.preview ?? [...g.rows].sort((a, b) => rowTs(b) - rowTs(a)).find((r) => r.preview != null)?.preview ?? '';
    for (const f of sumFields) if (g.rows.some((r) => r[f] !== undefined)) merged[f] = sumOf(g.rows, f);
    const uid = str(merged.last_user_id);
    if ('needs_reply' in merged && (merged.last_is_me === true || (uid && (uid === 'me' || (meId && uid === meId))))) merged.needs_reply = false;
    return merged;
  });
}
