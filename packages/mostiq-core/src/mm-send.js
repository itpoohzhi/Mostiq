// Двухфазная подтверждённая отправка в Mattermost (единственное место POST /api/v4/posts):
// доверенный preview по SQLite + одноразовый confirm_token (TTL 120s)
// + обязательный fail-closed HMAC X-Mostiq-Send-Consent от Electron Main (ipc.mjs).
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { getMmSession, assertSafeMmUrl, DEFAULT_MM_URL } from './mm-session.js';
import { assertConfirmedMmWrite } from './mm-ro.js';
import { upsertMmPost } from './mm-post-upsert.js';
import { readSecretFile } from './secret-store.js';
import { readMeUserId } from './identity.js';
import { str, fail, preview, newId } from './util.js';

export const MM_SEND_TTL_SEC = 120;
const MM_TOKEN_FILE = 'mm-session-token';
const BINDING_FIELDS = ['channel_id', 'root_id', 'text_sha256', 'reply_to_post_id'];
const storesByDb = new WeakMap();

// Владелец состояния подтверждений: инкапсулированные #tokens, без module-level mutable state.
export class MmSendConsentStore {
  #tokens = new Map();
  #ttlMs;
  #now;

  constructor({ ttlMs = MM_SEND_TTL_SEC * 1000, now = Date.now } = {}) {
    this.#ttlMs = ttlMs;
    this.#now = now;
  }

  issue({ channel_id, root_id, text_sha256, reply_to_post_id = '' }) {
    this.pruneExpired();
    const confirmToken = newId('mmsend');
    const expiresAt = this.#now() + this.#ttlMs;
    this.#tokens.set(confirmToken, {
      channel_id: str(channel_id), root_id: str(root_id), text_sha256: str(text_sha256), expires_at: expiresAt,
      reply_to_post_id: str(reply_to_post_id).trim(),
    });
    return { confirm_token: confirmToken, expires_at: expiresAt, ttl_sec: Math.round(this.#ttlMs / 1000) };
  }

  // Одноразовое потребление: токен удаляется всегда; привязка channel_id+root_id+text_sha256 обязательна.
  consume(confirmToken, binding = {}) {
    this.pruneExpired();
    const key = str(confirmToken);
    const record = this.#tokens.get(key);
    if (!record) return null;
    this.#tokens.delete(key);
    for (const field of BINDING_FIELDS) {
      if (binding[field] !== undefined && (field === 'reply_to_post_id' ? str(binding[field]).trim() : str(binding[field])) !== record[field]) return null;
    }
    return { ...record };
  }

  pruneExpired() {
    const now = this.#now();
    let removed = 0;
    for (const [key, record] of this.#tokens) {
      if (record.expires_at <= now) { this.#tokens.delete(key); removed += 1; }
    }
    return removed;
  }
}

export function getMmSendConsentStore(db, { now = Date.now } = {}) {
  let store = storesByDb.get(db);
  if (!store) {
    store = new MmSendConsentStore({ now });
    storesByDb.set(db, store);
  }
  return store;
}

export function textSha256(text) {
  return createHash('sha256').update(str(text)).digest('hex');
}

function userLabel(u) {
  if (!u) return '';
  const full = `${str(u.first_name)} ${str(u.last_name)}`.trim();
  return full || str(u.nickname) || str(u.display_name) || (str(u.username) ? `@${str(u.username)}` : '');
}

function resolveRecipient(db, channel, channelName) {
  if (str(channel.type) !== 'D') return channelName;
  const meId = str(readMeUserId(db));
  const peerId = str(channel.name).split('__').find((p) => p && p !== meId);
  const peer = peerId ? db.prepare('SELECT * FROM users WHERE id = ?').get(peerId) : null;
  return userLabel(peer) || channelName || 'Личные сообщения';
}

// Доверенный preview: канал/получатель вычисляются ТОЛЬКО по SQLite (threads/channels/users).
// Поддерживает ответ в тред (thread_id) или новый корневой пост в канал (channel_id, root_id='').
export function prepareMmSend(db, payload = {}, { store = getMmSendConsentStore(db) } = {}) {
  const threadId = str(payload.thread_id || payload.threadId).trim();
  const reqChannelId = str(payload.channel_id || payload.channelId).trim();
  const reqRootId = str(payload.root_id || payload.rootId).trim();
  const replyToPostId = str(payload.reply_to_post_id || payload.replyToPostId).trim();
  const text = str(payload.text);
  if (!threadId && !reqChannelId) throw fail(400, 'MM_SEND_THREAD_REQUIRED', 'Нужен thread_id или channel_id');
  if (!text.trim()) throw fail(400, 'MM_SEND_EMPTY_TEXT', 'Текст сообщения пуст');
  let channelId = '';
  let rootId = '';
  if (threadId) {
    const thread = db.prepare('SELECT id, channel_id, root_post_id FROM threads WHERE id = ?').get(threadId);
    if (thread) {
      channelId = str(thread.channel_id);
      rootId = str(thread.root_post_id) || str(thread.id);
    } else {
      const post = db.prepare('SELECT id, channel_id, thread_id FROM posts WHERE id = ?').get(threadId);
      if (!post) throw fail(404, 'MM_THREAD_NOT_FOUND', `Тред не найден: ${threadId}`);
      if (reqChannelId && str(post.channel_id) !== reqChannelId) {
        throw fail(400, 'MM_ROOT_CHANNEL_MISMATCH', 'Пост не принадлежит указанному каналу');
      }
      channelId = str(post.channel_id);
      const parentThread = post.thread_id
        ? db.prepare('SELECT id, root_post_id FROM threads WHERE id = ?').get(str(post.thread_id)) : null;
      rootId = str(parentThread?.root_post_id) || str(post.thread_id) || str(post.id);
    }
  } else {
    const channelRow = db.prepare('SELECT id FROM channels WHERE id = ?').get(reqChannelId);
    if (!channelRow) throw fail(404, 'MM_CHANNEL_NOT_FOUND', `Канал не найден: ${reqChannelId}`);
    channelId = str(channelRow.id);
    if (reqRootId) {
      const parent = db.prepare('SELECT id, channel_id, thread_id FROM posts WHERE id = ?').get(reqRootId);
      if (!parent) throw fail(404, 'MM_ROOT_POST_NOT_FOUND', `Родительский пост не найден: ${reqRootId}`);
      if (str(parent.channel_id) !== channelId) {
        throw fail(400, 'MM_ROOT_CHANNEL_MISMATCH', `Пост ${reqRootId} не принадлежит каналу ${channelId}`);
      }
      const parentThread = parent.thread_id
        ? db.prepare('SELECT id, root_post_id FROM threads WHERE id = ?').get(str(parent.thread_id))
        : null;
      rootId = str(parentThread?.root_post_id) || str(parent.thread_id) || str(parent.id);
    } else {
      rootId = '';
    }
  }
  if (replyToPostId) {
    const replyPost = db.prepare('SELECT id, channel_id FROM posts WHERE id = ?').get(replyToPostId);
    if (replyPost && str(replyPost.channel_id) !== channelId) {
      throw fail(400, 'MM_ROOT_CHANNEL_MISMATCH', 'Пост ответа не принадлежит каналу');
    }
  }
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(channelId) || {};
  const channelName = str(channel.display_name) || str(channel.resolved_display_name) || str(channel.name) || channelId;
  const sha = textSha256(text);
  const issued = store.issue({ channel_id: channelId, root_id: rootId, text_sha256: sha, reply_to_post_id: replyToPostId });
  const previewLimit = 1000;
  const textTruncated = text.length > previewLimit;
  return {
    ...issued,
    ...(replyToPostId ? { reply_to_post_id: replyToPostId } : {}),
    channel_id: channelId,
    root_id: rootId,
    channel_name: channelName,
    recipient_label: resolveRecipient(db, channel, channelName),
    text_preview: textTruncated ? preview(text, previewLimit) : text,
    text_length: text.length,
    text_truncated: textTruncated,
    text_sha256: sha,
  };
}

function verifyConsentHmac(secret, header, fields) {
  const message = `${fields.confirm_token}:${fields.channel_id}:${fields.root_id}:${fields.text_sha256}`;
  const expected = Buffer.from(createHmac('sha256', secret).update(message).digest('hex'));
  const given = Buffer.from(str(header).trim().toLowerCase());
  return given.length === expected.length && given.length > 0 && timingSafeEqual(given, expected);
}

// Fail-closed: без секрета (и без явного DI consentVerifier из createServer) отправка запрещена ВСЕГДА.
function verifySendProofs(payload, { env, store, consentVerifier, consentHeader }) {
  const secret = str(env?.MM_SEND_IPC_SECRET).trim();
  const hasVerifier = typeof consentVerifier === 'function';
  if (!secret && !hasVerifier) {
    throw fail(403, 'MM_SEND_IPC_REQUIRED', 'Отправка в MM доступна только через Electron Main IPC с MM_SEND_IPC_SECRET');
  }
  const confirmedOk = payload.confirmed === true;
  if (!confirmedOk) {
    throw fail(400, 'MM_SEND_CONFIRMATION_REQUIRED', 'Отправка требует явного подтверждения (confirmed === true)');
  }
  const confirmToken = str(payload.confirm_token).trim();
  const record = confirmToken
    ? store.consume(confirmToken, { text_sha256: textSha256(payload.text), root_id: str(payload.root_id) || undefined,
      reply_to_post_id: payload.reply_to_post_id !== undefined ? str(payload.reply_to_post_id).trim() : undefined })
    : null;
  if (!record) throw fail(403, 'MM_SEND_CONSENT_REQUIRED', 'Нужен действующий одноразовый confirm_token');
  const fields = { confirm_token: confirmToken, channel_id: record.channel_id, root_id: record.root_id, text_sha256: record.text_sha256 };
  const proofOk = hasVerifier
    ? consentVerifier({ ...fields, consent_header: consentHeader })?.ok === true
    : verifyConsentHmac(secret, consentHeader, fields);
  if (!proofOk) throw fail(403, 'MM_SEND_CONSENT_REQUIRED', 'Нужна валидная HMAC-подпись X-Mostiq-Send-Consent');
  return record;
}

async function postConfirmedToMm(record, text, { db, dataDir, fetchImpl }) {
  const session = getMmSession(db, dataDir);
  const origin = assertSafeMmUrl(session.mm_url || DEFAULT_MM_URL);
  const url = assertConfirmedMmWrite(`${origin}/api/v4/posts`, { method: 'POST', confirmed: true, allowedOrigin: origin });
  const token = readSecretFile(dataDir, MM_TOKEN_FILE);
  const res = await fetchImpl(url.toString(), {
    method: 'POST',
    headers: {
      'content-type': 'application/json', accept: 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ channel_id: record.channel_id, root_id: record.root_id, message: text,
      ...(record.reply_to_post_id ? { props: { reply_to_post_id: record.reply_to_post_id } } : {}) }),
    redirect: 'error',
  });
  if (!res || !res.ok) throw fail(502, 'MM_SEND_FAILED', `Mattermost POST /api/v4/posts -> ${res ? res.status : 'нет ответа'}`);
  return res.json();
}

// Единственная точка отправки: ОБА доказательства (неиспользованный confirm_token + timing-safe
// HMAC X-Mostiq-Send-Consent) проверяются ДО любого сетевого вызова в Mattermost.
export async function sendMmMessage(db, dataDir, payload = {}, opts = {}) {
  const {
    env = process.env, store = getMmSendConsentStore(db), consentVerifier = null,
    fetchImpl = globalThis.fetch, emit = null,
  } = opts;
  const consentHeader = str(opts.consentHeader || payload.consent_header || payload['x-mostiq-send-consent']);
  const record = verifySendProofs(payload, { env, store, consentVerifier, consentHeader });
  const text = str(payload.text);
  const post = await postConfirmedToMm(record, text, { db, dataDir, fetchImpl });
  const upsert = upsertMmPost(db, post, { meId: str(readMeUserId(db)) });
  if (typeof emit === 'function') {
    emit('posts.created', { post_id: upsert.post_id, thread_id: upsert.thread_id, channel_id: upsert.channel_id });
    emit('thread_updated', { thread_id: upsert.thread_id });
  }
  return { ok: true, post, upsert };
}

export const sendMmReply = sendMmMessage;
