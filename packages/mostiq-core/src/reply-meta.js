// Денормализация метаданных цитат: окно постов + добор недостающих родителей из локальной SQLite (0 запросов к MM).
import { str, parseJson } from './util.js';
import { userDisplayName } from './normalize.js';

const EXTRA_CHUNK = 400;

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

// REQ-02: цель цитаты = явный reply_to_post_id, либо (по флагу) корень треда, но никогда сам пост.
export function resolveQuoteTargetId(post, { includeRootFallback = false } = {}) {
  const direct = extractReplyTargetId(post);
  if (direct) return direct;
  if (!includeRootFallback) return '';
  const rootId = resolvePostRootId(post);
  return rootId && rootId !== str(post?.id) ? rootId : '';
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
  return resolvePostActor(target, known || str(target.author) || str(target.username));
}

function toMap(source) {
  if (!source) return new Map();
  if (typeof source.get === 'function' && typeof source[Symbol.iterator] === 'function') return source;
  if (typeof source === 'object') return new Map(Object.entries(source));
  return new Map();
}

export function buildReplyMetaIndex(rows, { usersById = null, maxExcerpt = 160, extraById = null, includeRootFallback = false } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const byId = new Map();
  for (const row of list) {
    const id = str(row?.id);
    if (id && !byId.has(id)) byId.set(id, row);
  }
  for (const [id, row] of toMap(extraById)) {
    if (id && row && !byId.has(id)) byId.set(id, row);
  }
  const index = new Map();
  for (const row of list) {
    const id = str(row?.id);
    const targetId = resolveQuoteTargetId(row, { includeRootFallback });
    if (!id || !targetId || targetId === id || index.has(id)) continue;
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

function hasUsersTable(db) {
  try {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='users'").get());
  } catch { return false; }
}

function extraAuthorLabel(row) {
  const full = [str(row.first_name).trim(), str(row.last_name).trim()].filter(Boolean).join(' ');
  return str(row.display_name).trim() || full || str(row.nickname).trim() || str(row.username).trim();
}

// Только параметризованный SQL: имена колонок — константы, значения — плейсхолдеры (?, чанки по 400).
function fetchExtraPosts(db, ids) {
  const out = new Map();
  if (!db || typeof db.prepare !== 'function' || !ids.length) return out;
  const joined = hasUsersTable(db);
  const cols = joined
    ? 'p.id, p.thread_id, p.channel_id, p.user_id, p.message, p.props_json, u.username, u.first_name, u.last_name, u.display_name, u.nickname'
    : 'p.id, p.thread_id, p.channel_id, p.user_id, p.message, p.props_json';
  const from = joined ? ' FROM posts p LEFT JOIN users u ON u.id = p.user_id WHERE p.id IN (' : ' FROM posts p WHERE p.id IN (';
  for (let i = 0; i < ids.length; i += EXTRA_CHUNK) {
    const chunk = ids.slice(i, i + EXTRA_CHUNK);
    const sql = `SELECT ${cols}${from}${chunk.map(() => '?').join(', ')})`;
    let rows = [];
    try { rows = db.prepare(sql).all(...chunk); } catch { rows = []; }
    for (const row of rows) {
      const id = str(row?.id);
      if (id && !out.has(id)) out.set(id, { ...row, author: extraAuthorLabel(row) });
    }
  }
  return out;
}

// REQ-02: родители цитат вне текущего окна добираются из локальной posts (без кнопок и без MM-запросов).
export function enrichReplyMeta(db, rows, { usersById = null, maxExcerpt = 160, includeRootFallback = false } = {}) {
  const list = Array.isArray(rows) ? rows : [];
  const present = new Set(list.map((r) => str(r?.id)).filter(Boolean));
  const seen = new Set();
  const missing = [];
  for (const row of list) {
    const targetId = resolveQuoteTargetId(row, { includeRootFallback });
    if (!targetId || present.has(targetId) || seen.has(targetId)) continue;
    seen.add(targetId);
    missing.push(targetId);
  }
  const extraById = missing.length ? fetchExtraPosts(db, missing) : new Map();
  return buildReplyMetaIndex(list, { usersById, maxExcerpt, extraById, includeRootFallback });
}

const ATTACHMENT_COLORS = new Set(['good', 'warning', 'danger']);
const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function normalizeHttpsUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function normalizeHttpOrHttpsUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function sanitizeAttachmentColor(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const low = trimmed.toLowerCase();
  if (ATTACHMENT_COLORS.has(low)) return low;
  if (HEX_COLOR_RE.test(trimmed)) return trimmed;
  return null;
}

export function sanitizeAttachments(props) {
  const list = props && typeof props === 'object' ? props.attachments : null;
  if (!Array.isArray(list) || list.length === 0) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const fields = Array.isArray(item.fields)
      ? item.fields
          .filter((f) => f && typeof f === 'object' && !Array.isArray(f))
          .map((f) => ({
            title: f.title == null ? '' : String(f.title),
            value: f.value == null ? '' : String(f.value),
            short: Boolean(f.short),
          }))
      : [];
    out.push({
      color: sanitizeAttachmentColor(item.color),
      pretext: item.pretext == null ? '' : String(item.pretext),
      title: item.title == null ? '' : String(item.title),
      title_link: normalizeHttpOrHttpsUrl(item.title_link),
      text: item.text == null ? '' : String(item.text),
      fallback: item.fallback == null ? '' : String(item.fallback),
      author_name: item.author_name == null ? '' : String(item.author_name),
      author_link: normalizeHttpOrHttpsUrl(item.author_link),
      author_icon: normalizeHttpsUrl(item.author_icon),
      image_url: normalizeHttpsUrl(item.image_url),
      thumb_url: normalizeHttpsUrl(item.thumb_url),
      footer: item.footer == null ? '' : String(item.footer),
      footer_icon: normalizeHttpsUrl(item.footer_icon),
      fields,
    });
  }
  return out;
}

function isTrue(v) {
  return v === true || v === 'true';
}

function attachmentHasContent(att) {
  return Boolean(att.title || att.text || att.pretext || att.fallback || att.footer || att.author_name
    || att.image_url || att.thumb_url || att.fields.length > 0);
}

// REQ-05/06 (AD-004): бот-пост = пустой message + (вложение с footer/footer_icon/author_name ИЛИ type==='slack_attachment'),
// либо явные флаги webhook/bot. Имя: override_username → attachment.author_name → приложение из footer → 'Бот'.
export function extractWebhookMeta(row) {
  const props = postProps(row);
  const fromWebhook = isTrue(props.from_webhook);
  const fromBotFlag = isTrue(props.from_bot);
  const attachments = sanitizeAttachments(props);
  const firstAtt = attachments[0] || null;
  const emptyMessage = !String(row?.message ?? '').trim();
  const isSlackAttachment = emptyMessage && str(row?.type) === 'slack_attachment';
  const hasAttachmentSignal = Boolean(firstAtt && (firstAtt.footer || firstAtt.footer_icon || firstAtt.author_name));
  const alertMarker = attachments.some((att) => Boolean(att && typeof att === 'object' && att.color && /\[(?:FIRING|RESOLVED)\]/i.test(`${att.title ?? ''} ${att.fallback ?? ''}`)));
  const isAttachmentAlert = (emptyMessage && (hasAttachmentSignal || isSlackAttachment))
    || (str(row?.type) === 'slack_attachment' && Boolean(str(props.override_username).trim() || fromWebhook || fromBotFlag || alertMarker));
  const isBot = Boolean(row?.is_bot || fromWebhook || fromBotFlag || isTrue(props.is_bot) || isAttachmentAlert);
  const rawOverrideName = typeof props.override_username === 'string' ? props.override_username.trim() : '';
  const footerApp = firstAtt?.footer ? firstAtt.footer.split(/\s+v?\d/i)[0].trim() : '';
  const fallbackAlertName = isAttachmentAlert ? (firstAtt?.author_name || footerApp || 'Бот') : '';
  const effectiveName = isBot ? (rawOverrideName || firstAtt?.author_name || fallbackAlertName) : '';
  const overrideUsername = effectiveName ? Array.from(effectiveName).slice(0, 64).join('') : null;
  const overrideIconUrl = normalizeHttpsUrl(props.override_icon_url);
  const isEmptyAttachment = emptyMessage && (isSlackAttachment || attachments.length > 0) && !attachments.some(attachmentHasContent);
  return {
    from_webhook: fromWebhook || isAttachmentAlert,
    is_bot: isBot,
    override_username: overrideUsername,
    override_icon_url: overrideIconUrl,
    is_empty_attachment: isEmptyAttachment,
    attachments,
  };
}

// Имя фактического отправителя имеет приоритет над владельцем вебхука.
export function resolvePostActor(post, fallback = '') {
  const props = postProps(post), meta = extractWebhookMeta(post);
  if (!(meta.is_bot || meta.from_webhook || post?.is_bot || post?.user?.is_bot)) return fallback;
  return str(props.override_username).trim() || str(props.attachments?.[0]?.author_name).trim() || meta.override_username || fallback || 'Бот';
}
