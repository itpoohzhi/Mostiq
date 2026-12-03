// Чистая нормализация и безопасная HTML-генерация системного тоста (0 сети, escapeHtml, CSP-safe).
import { CLOSE_PAD_RIGHT, CLOSE_PAD_TOP, CLOSE_SIZE } from './toast-layout.mjs';

const MAX_TITLE_CP = 120;
const MAX_BODY_CP = 400;
const MAX_ATTACH_CP = 200;

export const TOAST_BASE_CSS = `
html, body { margin: 0; height: 100%; overflow: hidden; }
body {
  position: relative;
  box-sizing: border-box;
  padding: var(--toast-pad);
  padding-right: ${CLOSE_PAD_RIGHT + CLOSE_SIZE + 8}px;
  background: var(--toast-bg);
  color: var(--toast-fg);
  font: var(--toast-font);
  border-left: var(--toast-accent-width) solid var(--toast-accent);
  user-select: none;
  cursor: default;
}
body.toast-silent { border-left-color: var(--toast-accent-silent); }
.toast-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 2px; }
.reason { color: var(--toast-accent); font-size: 10px; font-weight: 700; letter-spacing: 0.03em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.toast-time { color: var(--toast-muted); font-size: 10px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.toast-close {
  position: absolute;
  top: ${CLOSE_PAD_TOP}px;
  right: ${CLOSE_PAD_RIGHT}px;
  width: ${CLOSE_SIZE}px;
  height: ${CLOSE_SIZE}px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 4px;
  color: var(--toast-close-fg);
  font-size: 14px;
  line-height: 1;
  font-weight: 600;
}
.meta { color: var(--toast-muted); font-size: 11px; margin-bottom: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.title { font-weight: 600; margin-bottom: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.text { color: var(--toast-muted); line-height: 1.35; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.extra { color: var(--toast-muted); font-size: 11px; margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.attachments { color: var(--toast-muted); font-size: 11px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;

export function str(v) {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

export function escapeHtml(value) {
  return str(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function sliceCodePoints(value, max) {
  const chars = Array.from(str(value));
  return chars.length <= max ? chars.join('') : chars.slice(0, Math.max(0, max)).join('');
}

function safeId(value) {
  const s = str(value).trim();
  if (!s || s.includes('://') || /[/\\?#\s]/.test(s)) return '';
  return /^[A-Za-z0-9._:-]{1,128}$/.test(s) ? s : '';
}

export function unwrap(event) {
  const base = event && typeof event === 'object' ? event : {};
  const inner = [base.notification, base.event, base.data].find(
    (v) => v && typeof v === 'object' && !Array.isArray(v),
  );
  return inner ?? base;
}

export function shouldNotify(event) {
  const base = event && typeof event === 'object' ? event : {};
  const data = unwrap(base);
  if (base.shouldNotify === false || data.shouldNotify === false) return false;
  if (base.suppressed === true || data.suppressed === true) return false;
  return true;
}

export function sanitizeClickTarget(base, data) {
  const clickSrc = (data.click && typeof data.click === 'object' ? data.click : null)
    ?? (base.click && typeof base.click === 'object' ? base.click : null) ?? {};
  const thread_id = safeId(clickSrc.thread_id ?? clickSrc.threadId ?? data.thread_id ?? data.threadId);
  const channel_id = safeId(clickSrc.channel_id ?? clickSrc.channelId ?? data.channel_id ?? data.channelId);
  const post_id = safeId(clickSrc.post_id ?? clickSrc.postId ?? data.post_id ?? data.postId);
  if (!thread_id) return null;
  return { kind: 'thread', thread_id, channel_id, ...(post_id ? { post_id } : {}) };
}

function reasonLabel(reason) {
  if (reason === 'alert' || reason === 'alert_channel') return 'ALERT';
  if (reason === 'mention' || reason === 'mention_override') return '@упоминание';
  if (reason === 'direct' || reason === 'dm') return 'ЛС';
  return 'тред';
}

export function formatToastTime(createdAt, now = Date.now()) {
  const ts = Number(createdAt);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return '';
  const cur = new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now());
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  const sameDay = dt.getFullYear() === cur.getFullYear() && dt.getMonth() === cur.getMonth() && dt.getDate() === cur.getDate();
  if (sameDay) return `${hh}:${mm}`;
  return `${String(dt.getDate()).padStart(2, '0')}.${String(dt.getMonth() + 1).padStart(2, '0')} ${hh}:${mm}`;
}

function resolveAttachments(data) {
  const attachments = Array.isArray(data.attachments) ? data.attachments : [];
  const names = attachments.map((a) => str(typeof a === 'string' ? a : a?.name ?? a?.filename).trim()).filter(Boolean);
  const count = Math.max(attachments.length, Number(data.attachment_count ?? data.attachmentCount ?? 0) || 0);
  const line = names.length ? names.join(', ') : (count > 0 ? `Вложения: ${count}` : '');
  return { names, count, line };
}

function resolveToastBody(data, names, count, threadTitle) {
  const explicit = [data.body, data.text, data.message].map((v) => str(v).trim()).find(Boolean) ?? '';
  if (explicit) return explicit;
  if (names.length > 0) return names.join(', ');
  if (count > 0) return `Вложения: ${count}`;
  return threadTitle;
}

function resolveForceSilent(base, data, reason) {
  const isAlertOrMention = reason === 'mention' || reason === 'mention_override' || reason === 'alert' || reason === 'alert_channel';
  const explicitSilentFalse = base.default_silent === false || data.default_silent === false;
  return !isAlertOrMention && (reason === 'default_silent' || (!explicitSilentFalse && (base.default_silent === true || data.default_silent === true)));
}

export function normalizeToastPayload(raw, { now = Date.now() } = {}) {
  const base = raw && typeof raw === 'object' ? raw : {};
  const data = unwrap(base);
  const isDm = data.is_dm === true || str(data.channel_type ?? data.channelType).toUpperCase() === 'D';
  const channel_name = str(data.channel_name ?? data.channelName).trim() || (isDm ? 'ЛС' : '');
  const thread_title = str(data.thread_title ?? data.threadTitle).trim();
  const author_name = str(data.author_name ?? data.authorName).trim();
  const rawTitle = author_name && channel_name
    ? `${author_name} · ${channel_name}`
    : (author_name || channel_name || str(data.title || data.subject).trim() || 'Mostiq');
  const { names, count, line } = resolveAttachments(data);
  const rawBody = resolveToastBody(data, names, count, thread_title);
  const reason = str(base.reason ?? data.reason).trim().toLowerCase();
  const forceSilent = resolveForceSilent(base, data, reason);
  const requestedSound = base.play_sound === true || base.playSound === true || data.play_sound === true || data.playSound === true;
  const created_at = Math.max(0, Number(data.created_at ?? data.createdAt ?? data.create_at ?? base.created_at ?? 0) || 0);
  const reply_count = Math.max(0, Number(data.reply_count ?? data.replyCount ?? base.reply_count ?? 0) || 0);
  return {
    channel_name, thread_title, author_name, created_at, reply_count,
    time_label: formatToastTime(created_at, now),
    title: sliceCodePoints(rawTitle, MAX_TITLE_CP),
    body: sliceCodePoints(rawBody, MAX_BODY_CP),
    reason,
    reason_label: reasonLabel(reason),
    attachments: names.map((name) => ({ name: sliceCodePoints(name, 160) })),
    attachment_count: count,
    attachments_line: sliceCodePoints(line, MAX_ATTACH_CP),
    play_sound: !forceSilent && requestedSound,
    click: sanitizeClickTarget(base, data),
  };
}

export function renderToastHtml(raw, themeCss = '', { now = Date.now() } = {}) {
  const p = normalizeToastPayload(raw, { now });
  const metaText = [p.channel_name, p.thread_title].map((v) => str(v).trim()).filter(Boolean).join(' · ');
  const heading = str(p.author_name).trim() || str(p.title).trim() || 'Mostiq';
  const textContent = str(p.body).trim() || str(p.thread_title).trim() || heading || 'Новое уведомление';
  const attText = str(p.attachments_line).trim();
  const timeHtml = p.time_label ? `<span class="toast-time">${escapeHtml(p.time_label)}</span>` : '';
  const metaHtml = metaText ? `<div class="meta">${escapeHtml(sliceCodePoints(metaText, MAX_TITLE_CP))}</div>` : '';
  const extraParts = p.reply_count > 0 ? [`Ответов: ${p.reply_count}`] : [];
  const extraHtml = extraParts.length ? `<div class="extra">${escapeHtml(extraParts.join(' · '))}</div>` : '';
  const attHtml = attText && attText !== textContent ? `<div class="attachments">${escapeHtml(attText)}</div>` : '';
  const bodyClass = p.play_sound === false ? ' class="toast-silent"' : '';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`
    + `<style>${themeCss}${TOAST_BASE_CSS}</style></head><body${bodyClass}>`
    + `<div class="toast-close" aria-hidden="true">×</div>`
    + `<div class="toast-top"><div class="reason">${escapeHtml(p.reason_label)}</div>${timeHtml}</div>`
    + metaHtml
    + `<div class="title">${escapeHtml(heading)}</div>`
    + `<div class="text">${escapeHtml(textContent)}</div>`
    + extraHtml
    + attHtml
    + '</body></html>';
}
