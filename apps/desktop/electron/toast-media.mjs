// Загрузка аватара уведомления через loopback-ядро в безопасный растровый data: URI (0 сети из окна тоста).

export const ALLOWED_AVATAR_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const MAX_AVATAR_BASE64_LEN = 512 * 1024;
export const SAFE_USER_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function unwrap(event) {
  const base = event && typeof event === 'object' ? event : {};
  const inner = [base.notification, base.event, base.data].find(
    (v) => v && typeof v === 'object' && !Array.isArray(v),
  );
  return inner ?? base;
}

export function parseSafeHttpsUrl(raw) {
  if (typeof raw !== 'string') return '';
  const str = raw.trim();
  if (!str || /[\s\u0000-\u001f\u007f]/.test(str)) return '';
  try {
    const u = new URL(str);
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    return u.href;
  } catch {
    return '';
  }
}

export function resolveToastAvatarPath(event) {
  const base = event && typeof event === 'object' ? event : {};
  const data = unwrap(base);
  const overrideHref = parseSafeHttpsUrl(
    data.override_icon_url ?? data.overrideIconUrl ?? base.override_icon_url ?? base.overrideIconUrl,
  );
  if (overrideHref) return `/media/proxy-icon?url=${encodeURIComponent(overrideHref)}`;
  if (data.is_bot === true || data.isBot === true || base.is_bot === true || base.isBot === true) return '';
  const rawUserId = data.user_id ?? data.userId ?? base.user_id ?? base.userId;
  const userId = typeof rawUserId === 'string' ? rawUserId.trim() : '';
  if (userId && SAFE_USER_ID_RE.test(userId)) {
    return `/users/${encodeURIComponent(userId)}/avatar`;
  }
  return '';
}

export function hasToastAvatarSource(event) {
  return Boolean(resolveToastAvatarPath(event));
}

export async function fetchToastAvatarDataUrl(client, event, { timeoutMs = 1200 } = {}) {
  if (!client || typeof client.requestBinary !== 'function') return '';
  const reqPath = resolveToastAvatarPath(event);
  if (!reqPath) return '';
  const limitMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 1200;
  let timer = null;
  try {
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), limitMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    const reqPromise = Promise.resolve().then(() => client.requestBinary(reqPath)).catch(() => null);
    const res = await Promise.race([reqPromise, timeoutPromise]);
    if (!res || res.ok !== true) return '';
    const mime = String(res.contentType || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_AVATAR_MIMES.has(mime)) return '';
    const b64 = res.base64;
    if (typeof b64 !== 'string' || b64.length === 0 || b64.length > MAX_AVATAR_BASE64_LEN) return '';
    if (!/^[A-Za-z0-9+/=]+$/.test(b64)) return '';
    return `data:${mime};base64,${b64}`;
  } catch {
    return '';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Содержимое Slack-вложений проходит тот же безопасный Markdown-рендер, что и message.
export function toastAttachmentText(data) {
  const attachments = data.attachments ?? data.props?.attachments;
  return (Array.isArray(attachments) ? attachments : []).map((a) => [a?.pretext, a?.title, a?.text].filter((v) => typeof v === 'string' && v.trim()).join('\n') || a?.fallback || '').filter(Boolean).join('\n');
}
