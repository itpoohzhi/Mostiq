// Confirm-gated запись реакций Mattermost: prepare по SQLite + per-action confirm_token + HMAC X-Mostiq-Send-Consent + rate limit 5/s.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { assertValidEmojiName } from './emoji-aliases.js';
import { readMeUserId } from './identity.js';
import { assertConfirmedMmWrite } from './mm-ro.js';
import { getMmSendConsentStore } from './mm-send.js';
import { assertSafeMmUrl, getMmSession } from './mm-session.js';
import { applyReactionEvent } from './reactions-store.js';
import { readSecretFile } from './secret-store.js';
import { fail, num, preview, str } from './util.js';

const MAX_REACTIONS_PER_SEC = 5;
const MM_REACTION_FETCH_TIMEOUT_MS = 15_000;
const SAFE_POST_ID_RE = /^[a-z0-9_:-]{1,64}$/i;
const reactionTimestamps = [];

const sha256Hex = (value) => createHash('sha256').update(String(value)).digest('hex');

function computeReactionHmac(secret, { confirm_token, channel_id, root_id = '', text_sha256 }) {
  return createHmac('sha256', secret)
    .update(`${confirm_token}:${channel_id}:${root_id}:${text_sha256}`)
    .digest('hex');
}

function timingSafeHexEqual(a, b) {
  const sa = str(a).trim().toLowerCase();
  const sb = str(b).trim().toLowerCase();
  if (!sa || sa.length !== sb.length) return false;
  return timingSafeEqual(Buffer.from(sa, 'utf8'), Buffer.from(sb, 'utf8'));
}

function enforceRateLimit(nowMs) {
  while (reactionTimestamps.length > 0 && nowMs - reactionTimestamps[0] >= 1000) {
    reactionTimestamps.shift();
  }
  if (reactionTimestamps.length >= MAX_REACTIONS_PER_SEC) {
    throw fail(429, 'RATE_LIMITED', 'Превышен лимит реакций (максимум 5 в секунду)');
  }
  reactionTimestamps.push(nowMs);
}

export function resetReactionRateLimitForTest() {
  reactionTimestamps.length = 0;
}

export function prepareMmReaction(db, body = {}, { store, now = Date.now } = {}) {
  const postId = str(body?.post_id ?? body?.postId).trim();
  const action = body?.action === 'remove' ? 'remove' : (body?.action === 'add' ? 'add' : '');
  if (!SAFE_POST_ID_RE.test(postId) || !action) {
    throw fail(400, 'INVALID_REACTION_PAYLOAD', 'Требуются корректные post_id и action (add|remove)');
  }
  const emojiName = assertValidEmojiName(body?.emoji_name ?? body?.emojiName);
  const row = db.prepare(`
    SELECT p.id, p.channel_id, p.message, c.name AS channel_name, c.display_name AS channel_display_name, c.resolved_display_name
    FROM posts p
    LEFT JOIN channels c ON c.id = p.channel_id
    WHERE p.id = ?
  `).get(postId);
  if (!row) throw fail(404, 'POST_NOT_FOUND', `Сообщение ${postId} не найдено`);

  const textSha256 = sha256Hex(`reaction:${action}:${postId}:${emojiName}`);
  const consentStore = store || getMmSendConsentStore(db, { now });
  const issued = consentStore.issue({
    channel_id: str(row.channel_id),
    root_id: '',
    text_sha256: textSha256,
  });
  return {
    ok: true,
    confirm_token: issued.confirm_token,
    expires_at: issued.expires_at,
    post_id: postId,
    channel_id: str(row.channel_id),
    root_id: '',
    channel_name: str(row.resolved_display_name || row.channel_display_name || row.channel_name || row.channel_id),
    emoji_name: emojiName,
    action,
    post_excerpt: preview(row.message, 120),
    text_sha256: textSha256,
  };
}

export async function executeMmReaction(db, dataDir, body = {}, {
  env = process.env,
  store,
  consentVerifier = null,
  consentHeader = '',
  fetchImpl = globalThis.fetch,
  now = Date.now,
  emit = null,
} = {}) {
  const postId = str(body?.post_id ?? body?.postId).trim();
  const action = body?.action === 'remove' ? 'remove' : (body?.action === 'add' ? 'add' : '');
  const confirmToken = str(body?.confirm_token).trim();
  if (!SAFE_POST_ID_RE.test(postId) || !action) {
    throw fail(400, 'INVALID_REACTION_PAYLOAD', 'Требуются корректные post_id и action');
  }
  const emojiName = assertValidEmojiName(body?.emoji_name ?? body?.emojiName);
  if (!(body?.confirmed === true)) {
    throw fail(400, 'MM_SEND_CONFIRMATION_REQUIRED', 'Требуется явное подтверждение действия в Mattermost');
  }

  const secret = str(env?.MM_SEND_IPC_SECRET).trim();
  if (!secret && typeof consentVerifier !== 'function') {
    throw fail(403, 'MM_SEND_IPC_REQUIRED', 'Не задан MM_SEND_IPC_SECRET — запись в Mattermost заблокирована');
  }

  const tsNow = typeof now === 'function' ? now() : num(now, Date.now());
  enforceRateLimit(tsNow);

  const row = db.prepare('SELECT id, channel_id FROM posts WHERE id = ?').get(postId);
  if (!row) throw fail(404, 'POST_NOT_FOUND', `Сообщение ${postId} не найдено`);

  const textSha256 = sha256Hex(`reaction:${action}:${postId}:${emojiName}`);
  const verifyPayload = {
    confirm_token: confirmToken,
    channel_id: str(row.channel_id),
    root_id: '',
    text_sha256: textSha256,
  };
  const sigOk = typeof consentVerifier === 'function'
    ? Boolean(consentVerifier({ header: consentHeader, ...verifyPayload }))
    : timingSafeHexEqual(consentHeader, computeReactionHmac(secret, verifyPayload));
  if (!sigOk) {
    throw fail(403, 'MM_SEND_IPC_REQUIRED', 'Недействительная подпись X-Mostiq-Send-Consent');
  }

  const consentStore = store || getMmSendConsentStore(db, { now: () => tsNow });
  const consumed = consentStore.consume(confirmToken, {
    channel_id: str(row.channel_id),
    root_id: '',
    text_sha256: textSha256,
  });
  if (!consumed || consumed.ok === false) {
    throw fail(403, 'MM_SEND_CONFIRMATION_REQUIRED', 'Одноразовый confirm_token отсутствует или уже использован');
  }

  const sess = getMmSession(db, dataDir);
  const token = str(sess?.token || (dataDir ? readSecretFile(dataDir, 'mm-session-token') : '')).trim();
  if (!sess?.has_session || !token) {
    throw fail(401, 'MM_NOT_CONNECTED', 'Сессия Mattermost не подключена');
  }
  const mmOrigin = assertSafeMmUrl(sess.mm_url);
  const meId = str(readMeUserId(db) || sess?.user?.id).trim();
  if (!meId) {
    throw fail(401, 'MM_USER_UNKNOWN', 'Неизвестен текущий пользователь Mattermost');
  }

  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') throw fail(500, 'MM_NO_FETCH', 'Нет доступного fetch');

  const signal = AbortSignal.timeout(MM_REACTION_FETCH_TIMEOUT_MS);
  let resp;
  if (action === 'add') {
    const postUrl = `${mmOrigin}/api/v4/reactions`;
    assertConfirmedMmWrite(postUrl, { method: 'POST', allowedOrigin: mmOrigin, confirmed: true, scope: 'reaction' });
    resp = await doFetch(postUrl, {
      method: 'POST',
      signal,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ user_id: meId, post_id: postId, emoji_name: emojiName }),
    });
  } else {
    const deleteUrl = `${mmOrigin}/api/v4/users/${encodeURIComponent(meId)}/posts/${encodeURIComponent(postId)}/reactions/${encodeURIComponent(emojiName)}`;
    assertConfirmedMmWrite(deleteUrl, { method: 'DELETE', allowedOrigin: mmOrigin, confirmed: true, scope: 'reaction' });
    resp = await doFetch(deleteUrl, {
      method: 'DELETE',
      signal,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
    });
  }
  const okStatus = typeof resp?.ok === 'boolean' ? resp.ok : (resp?.status >= 200 && resp?.status < 300);
  if (!resp || !okStatus) {
    const errText = resp?.text ? await resp.text().catch(() => '') : '';
    throw fail(resp?.status === 401 ? 401 : 502, 'MM_REACTION_HTTP_ERROR', `Mattermost HTTP ${resp?.status ?? 'ERR'}: ${errText.slice(0, 120)}`);
  }

  const applied = applyReactionEvent(db, {
    kind: action,
    post_id: postId,
    user_id: meId,
    emoji_name: emojiName,
    create_at: tsNow,
    meUserId: meId,
  });
  if (typeof emit === 'function') {
    emit('reaction.updated', {
      post_id: postId,
      channel_id: str(row.channel_id),
      emoji_name: emojiName,
      action,
      reactions: applied.reactions,
    });
  }
  return { ok: true, post_id: postId, action, emoji_name: emojiName, reactions: applied.reactions };
}
