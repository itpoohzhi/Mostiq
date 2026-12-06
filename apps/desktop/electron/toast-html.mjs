import { toastAttachmentText } from './toast-media.mjs';
// Нормализация и безопасная HTML-генерация системного тоста (0 сети, escapeHtml, CSP-safe). Markdown — в toast-markdown.mjs.
import {
  CLOSE_PAD_RIGHT,
  CLOSE_PAD_TOP,
  CLOSE_SIZE,
  DEFAULT_TOAST_FONT_SIZE,
  computeToastLayout,
} from './toast-layout.mjs';
import { replaceToastEmojis } from './toast-emoji.mjs';
import { escapeHtml, renderToastInlineMarkdown, sliceCodePoints, sliceToastText, str } from './toast-markdown.mjs';

export {
  escapeHtml, renderToastInlineMarkdown, safeToastHref, shortenDisplayUrl, sliceCodePoints, sliceToastText, str, stripToastMarkdown,
} from './toast-markdown.mjs';

const MAX_TITLE_CP = 120, MAX_THREAD_TITLE_CP = 200, MAX_BODY_CP = 400, MAX_ATTACH_CP = 200;
const MAX_AVATAR_DATA_URL_LEN = 512 * 1024 + 64;
const SAFE_AVATAR_DATA_URL = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/;
const BOT_AVATAR_SVG = '<svg class="toast-avatar-bot" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="11" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9 16h6"/></svg>';

export const TOAST_BASE_CSS = `
html, body { margin: 0; height: 100%; overflow: hidden; }
body {
  position: relative;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  padding: 12px ${CLOSE_PAD_RIGHT + CLOSE_SIZE + 8}px 12px 14px;
  background: var(--toast-bg);
  color: var(--toast-fg);
  font: var(--toast-font);
  border-left: 4px solid var(--toast-accent);
  user-select: none;
  cursor: default;
}
body.toast-silent { border-left-color: var(--toast-accent-silent); }
.toast-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 16px; margin-bottom: 2px; }
.reason { color: var(--toast-accent); font-size: 10px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.reason-alert { color: var(--toast-accent-alert); }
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
.toast-header { height: 34px; display: flex; align-items: center; gap: 8px; margin-bottom: 4px; min-width: 0; }
.toast-avatar { width: 32px; height: 32px; flex: 0 0 32px; border-radius: 50%; overflow: hidden; display: flex; align-items: center; justify-content: center; background: var(--toast-avatar-bg); color: var(--toast-avatar-fg); font-size: 12px; font-weight: 700; }
.toast-avatar-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.toast-avatar-bot { width: 18px; height: 18px; display: block; }
.toast-avatar-initials { line-height: 1; letter-spacing: 0.02em; }
.title { flex: 1 1 auto; min-width: 0; color: var(--toast-fg); font-size: 13px; font-weight: 600; line-height: 18px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.toast-nav { height: var(--toast-nav-h, 24px); display: flex; align-items: center; gap: 6px; margin-bottom: 6px; min-width: 0; }
.toast-channel-pill { width: var(--toast-channel-w); flex: 0 0 auto; height: var(--toast-nav-h, 24px); line-height: calc(var(--toast-nav-h, 24px) - 2px); box-sizing: border-box; padding: 0 10px; border-radius: 999px; border: 1px solid var(--toast-pill-border); background: var(--toast-pill-bg); color: var(--toast-pill-fg); font-size: 11.5px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.toast-thread-pill { flex: 1 1 auto; min-width: 0; font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: var(--toast-thread-fg); }
.text { color: var(--toast-fg); font-size: var(--toast-font-size, 15px); font-weight: 400; line-height: 1.35; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.text code, .title code, .toast-thread-pill code { font-family: var(--toast-mono); font-size: 11.5px; padding: 0 4px; border-radius: 4px; background: var(--toast-code-bg); overflow-wrap: anywhere; }
.text a, .title a, .toast-thread-pill a { color: var(--toast-link); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 2px; pointer-events: none; }
.text strong, .title strong, .toast-thread-pill strong { font-weight: 600; color: var(--toast-strong-fg); }
.text em, .title em, .toast-thread-pill em { font-style: italic; }
.text del, .title del, .toast-thread-pill del { color: var(--toast-muted); }
.toast-quote { font-style: italic; color: var(--toast-muted); }
.toast-mention { font-weight: 600; color: var(--toast-fg); }
.toast-emoji { font-family: inherit; }
.attachments { color: var(--toast-muted); font-size: 11px; height: 16px; line-height: 16px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.toast-bottom { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: auto; padding-top: 4px; }
.extra, .toast-time { flex-shrink: 0; color: var(--toast-muted); font-size: 11px; white-space: nowrap; font-variant-numeric: tabular-nums; }
`;

function safeId(value) {
  const s = str(value).trim();
  if (!s || s.includes('://') || /[/\\?#\s]/.test(s)) return '';
  return /^[A-Za-z0-9._:-]{1,128}$/.test(s) ? s : '';
}

function safeHttpsIconUrl(value) {
  const s = str(value).trim();
  if (!s || /[\s\u0000-\u001f\u007f]/.test(s)) return '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : '';
  } catch {
    return '';
  }
}

function isSafeAvatarDataUrl(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_AVATAR_DATA_URL_LEN
    && SAFE_AVATAR_DATA_URL.test(value);
}

function avatarInitials(name) {
  const parts = str(name).replace(/^@+/, '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'M';
  const pick = (s, n) => Array.from(s).slice(0, n).join('');
  const raw = parts.length >= 2 ? pick(parts[0], 1) + pick(parts[1], 1) : pick(parts[0], 2);
  return raw.toUpperCase() || 'M';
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

export function sanitizeClickTarget(base = {}, data = {}) {
  const b = base && typeof base === 'object' ? base : {};
  const d = data && typeof data === 'object' ? data : {};
  const clickSrc = (d.click && typeof d.click === 'object' ? d.click : null)
    ?? (b.click && typeof b.click === 'object' ? b.click : null) ?? {};
  const thread_id = safeId(clickSrc.thread_id ?? clickSrc.threadId ?? d.thread_id ?? d.threadId);
  const channel_id = safeId(clickSrc.channel_id ?? clickSrc.channelId ?? d.channel_id ?? d.channelId);
  const post_id = safeId(clickSrc.post_id ?? clickSrc.postId ?? d.post_id ?? d.postId);
  if (thread_id) return { kind: 'thread', thread_id, channel_id, ...(post_id ? { post_id } : {}) };
  if (channel_id) return { kind: 'channel', channel_id, ...(post_id ? { post_id } : {}) };
  return null;
}

export function sanitizeChannelClickTarget(base = {}, data = {}) {
  const b = base && typeof base === 'object' ? base : {};
  const d = data && typeof data === 'object' ? data : {};
  const src = (d.click_channel && typeof d.click_channel === 'object' ? d.click_channel : null)
    ?? (b.click_channel && typeof b.click_channel === 'object' ? b.click_channel : null) ?? {};
  const channel_id = safeId(src.channel_id ?? src.channelId ?? d.channel_id ?? d.channelId ?? b.channel_id ?? b.channelId);
  return channel_id ? { kind: 'channel', channel_id } : null;
}

function reasonLabel(reason, data) {
  if (reason === 'alert' || reason === 'alert_channel') return 'АЛЕРТ';
  if (reason === 'mention' || reason === 'mention_override') return '@упоминание';
  if (reason === 'direct' || reason === 'dm' || data.is_dm || str(data.channel_type).toUpperCase() === 'D') return str(data.peer_name ?? data.peerName ?? data.channel_name);
  return Number(data.reply_count ?? data.replyCount) >= 1 || data.root_id ? 'ТРЕД' : 'СООБЩЕНИЕ';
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

export function formatToastChannelLabel(channelName) {
  const ch = str(channelName).trim();
  if (!ch) return '';
  if (ch === 'ЛС' || ch.startsWith('#')) return ch;
  return `#${ch}`;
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
  const slack = data.body ? '' : toastAttachmentText(data);
  if (explicit || slack) return [explicit, slack && !explicit.includes(slack) ? slack : ''].filter(Boolean).join('\n');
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
  const isDm = ['direct', 'dm'].includes(data.reason ?? data.kind) || data.is_dm === true || str(data.channel_type ?? data.channelType).toUpperCase() === 'D';
  const channel_name = str((isDm ? data.peer_name ?? data.peerName : '') || data.channel_name || data.channelName).trim();
  const rawThreadTitle = replaceToastEmojis(str(data.thread_title ?? data.threadTitle).trim());
  const rawAuthor = replaceToastEmojis(str(data.author_name ?? data.authorName).trim());
  const thread_title = sliceToastText(rawThreadTitle, MAX_THREAD_TITLE_CP);
  const author_name = sliceToastText(rawAuthor, MAX_TITLE_CP);
  const rawTitle = replaceToastEmojis(rawAuthor && channel_name
    ? `${rawAuthor} · ${channel_name}`
    : (rawAuthor || channel_name || str(data.title || data.subject).trim() || 'MostIQ'));
  const { names, count, line } = resolveAttachments(data);
  const rawBody = replaceToastEmojis(resolveToastBody(data, names, count, thread_title));
  const reason = [base.kind, data.kind, base.reason, data.reason, data.decision_reason].find((r) => r === 'alert' || r === 'alert_channel') || str(base.reason ?? data.reason ?? data.kind ?? data.decision_reason).trim().toLowerCase();
  const forceSilent = resolveForceSilent(base, data, reason);
  const requestedSound = base.play_sound === true || base.playSound === true || data.play_sound === true || data.playSound === true;
  const created_at = Math.max(0, Number(data.created_at ?? data.createdAt ?? data.create_at ?? base.created_at ?? 0) || 0);
  const reply_count = Math.max(0, Number(data.reply_count ?? data.replyCount ?? base.reply_count ?? 0) || 0);
  return {
    is_dm: isDm, peer_name: isDm ? channel_name : '', channel_name, thread_title, author_name, created_at, reply_count,
    user_id: safeId(data.user_id ?? data.userId ?? base.user_id ?? base.userId),
    is_bot: Boolean(data.is_bot ?? data.isBot ?? base.is_bot ?? base.isBot),
    override_icon_url: safeHttpsIconUrl(data.override_icon_url ?? data.overrideIconUrl ?? base.override_icon_url ?? base.overrideIconUrl),
    time_label: formatToastTime(created_at, now),
    title: sliceToastText(rawTitle, MAX_TITLE_CP),
    body: sliceToastText(rawBody, MAX_BODY_CP),
    reason,
    reason_label: reasonLabel(reason, { ...data, channel_name }),
    attachments: names.map((name) => ({ name: sliceCodePoints(name, 160) })),
    attachment_count: count,
    attachments_line: sliceCodePoints(line, MAX_ATTACH_CP),
    play_sound: !forceSilent && requestedSound,
    click: sanitizeClickTarget(base, data),
    click_channel: sanitizeChannelClickTarget(base, data),
  };
}

function resolveDisplayParts(p) {
  const heading = str(p.author_name).trim() || str(p.title).trim() || 'MostIQ';
  const textContent = str(p.body).trim() || str(p.thread_title).trim() || heading || 'Новое уведомление';
  const attText = str(p.attachments_line).trim();
  const hasAttachments = Boolean(attText && attText !== textContent);
  const channelLabel = p.is_dm ? p.channel_name : formatToastChannelLabel(p.channel_name);
  return { heading, textContent, attText, hasAttachments, channelLabel };
}

export function resolveToastRenderLayout(payload, { fontSize = DEFAULT_TOAST_FONT_SIZE } = {}) {
  const p = payload && typeof payload === 'object' && 'attachments_line' in payload && 'reason_label' in payload
    ? payload
    : normalizeToastPayload(payload);
  const { channelLabel, hasAttachments } = resolveDisplayParts(p);
  const hasChannel = Boolean(channelLabel);
  const channelTextLen = hasChannel ? Array.from(channelLabel).length : 0;
  return computeToastLayout({ fontSize, hasChannel, channelTextLen, hasAttachments });
}

export function renderToastHtml(raw, themeCss = '', { now = Date.now(), fontSize = DEFAULT_TOAST_FONT_SIZE, avatarDataUrl = '' } = {}) {
  const p = normalizeToastPayload(raw, { now });
  const { heading, textContent, attText, hasAttachments, channelLabel } = resolveDisplayParts(p);
  const layout = resolveToastRenderLayout(p, { fontSize });
  const isAlert = p.reason === 'alert' || p.reason === 'alert_channel';
  const replyCount = Number.isFinite(Number(p.reply_count)) && Number(p.reply_count) > 0 ? Math.floor(Number(p.reply_count)) : 0;
  const hasSafeAvatar = isSafeAvatarDataUrl(avatarDataUrl) && (!p.is_bot || Boolean(p.override_icon_url));
  const avatarInner = hasSafeAvatar
    ? `<img class="toast-avatar-img" src="${avatarDataUrl}" alt="">`
    : (p.is_bot ? BOT_AVATAR_SVG : `<span class="toast-avatar-initials">${escapeHtml(avatarInitials(heading))}</span>`);
  const csp = hasSafeAvatar
    ? "default-src 'none'; img-src data:; style-src 'unsafe-inline'"
    : "default-src 'none'; style-src 'unsafe-inline'";
  const navParts = [
    channelLabel ? `<div class="toast-channel-pill">${escapeHtml(channelLabel)}</div>` : '',
    p.thread_title ? `<div class="toast-thread-pill">${renderToastInlineMarkdown(p.thread_title)}</div>` : '',
  ].join('');
  const navHtml = navParts ? `<div class="toast-nav">${navParts}</div>` : '';
  const bottom = [
    replyCount > 0 ? `<div class="extra">Ответов: ${escapeHtml(String(replyCount))}</div>` : '',
    p.time_label ? `<span class="toast-time">${escapeHtml(p.time_label)}</span>` : '',
  ].join('');
  const attHtml = hasAttachments ? `<div class="attachments">${escapeHtml(attText)}</div>` : '';
  const bodyVars = [
    `--toast-font-size:${layout.fontSize}px`,
    `--toast-nav-h:${layout.navHeight}px`,
    ...(layout.channelRect ? [`--toast-channel-w:${layout.channelRect.width}px`] : []),
  ].join(';');
  const bodyClass = p.play_sound === false ? ' class="toast-silent"' : '';
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8">`
    + `<meta http-equiv="Content-Security-Policy" content="${csp}">`
    + `<style>${themeCss}${TOAST_BASE_CSS}</style></head><body${bodyClass} style="${bodyVars}">`
    + `<div class="toast-close" aria-hidden="true">×</div>`
    + `<div class="toast-top"><div class="reason${isAlert ? ' reason-alert' : ''}">${escapeHtml(p.reason_label)}</div></div>`
    + `<div class="toast-header"><div class="toast-avatar">${avatarInner}</div><div class="title">${renderToastInlineMarkdown(heading)}</div></div>`
    + navHtml
    + `<div class="text">${renderToastInlineMarkdown(textContent)}</div>`
    + attHtml
    + (bottom ? `<div class="toast-bottom">${bottom}</div>` : '')
    + '</body></html>';
}
