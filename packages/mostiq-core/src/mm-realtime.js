// Real-time клиент Mattermost WebSocket: auth challenge, upsert/delete/viewed, backoff reconnect, catch-up sync.
import { getMeta } from './db.js';
import { readSecretFile } from './secret-store.js';
import { assertSafeMmUrl, getMmSession, syncMmReadOnly } from './mm-session.js';
import { upsertMmPost, deleteMmPost, markChannelViewed, normalizeMmPost } from './mm-post-upsert.js';
import { handleRealtimeReactionEvent } from './mm-realtime-reactions.js';
import { extractWebhookMeta, resolvePostActor } from './reply-meta.js';
import { userDisplayName } from './normalize.js';
import { emitNotification, isTruthyFlag } from './notifications.js';
import { str, parseJson, clampInt } from './util.js';

const MM_TOKEN_FILE = 'mm-session-token';

export function buildMmWsUrl(mmOrigin) {
  const url = new URL('/api/v4/websocket', assertSafeMmUrl(mmOrigin));
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

export class MmRealtimeClient {
  #db;
  #dataDir;
  #WebSocketImpl;
  #syncFn;
  #mmUrl;
  #mmToken;
  #emit;
  #emitNotificationCreated;
  #backoffBaseMs;
  #backoffMaxMs;
  #now;
  #state = {
    status: 'stopped',
    stopped: true,
    ws: null,
    seq: 1,
    lastEventSeq: -1,
    attempt: 0,
    reconnectTimer: null,
    syncing: false,
    lastConnectedAt: 0,
    lastEventAt: 0,
    lastSyncAt: 0,
    lastError: '',
    serverVersion: '',
    mmUrl: '',
  };

  constructor(options = {}) {
    this.#db = options.db;
    this.#dataDir = str(options.dataDir);
    this.#WebSocketImpl = options.WebSocketImpl || globalThis.WebSocket;
    this.#syncFn = options.syncFn === undefined ? syncMmReadOnly : options.syncFn;
    this.#mmUrl = str(options.mmUrl).trim();
    this.#mmToken = str(options.mmToken).trim();
    this.#emit = typeof options.emit === 'function' ? options.emit : null;
    this.#emitNotificationCreated = typeof options.emitNotificationCreated === 'function' ? options.emitNotificationCreated : null;
    this.#backoffBaseMs = clampInt(options.backoffBaseMs, 1, 60_000, 1000);
    this.#backoffMaxMs = clampInt(options.backoffMaxMs, this.#backoffBaseMs, 300_000, 30_000);
    this.#now = typeof options.now === 'function' ? options.now : Date.now;
  }

  getStatusSnapshot() {
    const s = this.#state;
    return {
      status: s.status,
      stopped: s.stopped,
      attempt: s.attempt,
      syncing: s.syncing,
      last_event_seq: s.lastEventSeq,
      last_connected_at: s.lastConnectedAt,
      last_event_at: s.lastEventAt,
      last_sync_at: s.lastSyncAt,
      last_error: s.lastError,
      server_version: s.serverVersion,
      mm_url: s.mmUrl,
    };
  }

  getSnapshot() {
    return this.getStatusSnapshot();
  }

  #resolveCredentials() {
    const session = !this.#mmUrl && this.#db && this.#dataDir ? getMmSession(this.#db, this.#dataDir) : null;
    const mmUrl = this.#mmUrl || session?.mm_url || '';
    const mmToken = this.#mmToken || (this.#dataDir ? readSecretFile(this.#dataDir, MM_TOKEN_FILE) : '');
    return { mmUrl, mmToken };
  }

  #emitStatus() {
    if (this.#emit) this.#emit('mm.realtime.status', this.getStatusSnapshot());
  }

  #clearReconnectTimer() {
    if (this.#state.reconnectTimer) {
      clearTimeout(this.#state.reconnectTimer);
      this.#state.reconnectTimer = null;
    }
  }

  async start() {
    this.#state.stopped = false;
    this.#clearReconnectTimer();
    this.#closeActiveSocket();
    const { mmUrl, mmToken } = this.#resolveCredentials();
    if (!mmUrl || !mmToken || typeof this.#WebSocketImpl !== 'function') {
      this.#state.status = 'disconnected';
      this.#state.lastError = !mmToken ? 'MM_NOT_CONNECTED' : 'WS_UNAVAILABLE';
      this.#emitStatus();
      return this.getStatusSnapshot();
    }
    const wsUrl = buildMmWsUrl(mmUrl);
    this.#state.mmUrl = wsUrl;
    this.#state.status = 'connecting';
    this.#state.lastError = '';
    this.#emitStatus();
    this.#connect(wsUrl, mmToken);
    return this.getStatusSnapshot();
  }

  #closeActiveSocket() {
    const prev = this.#state.ws;
    this.#state.ws = null;
    if (prev) {
      try { prev.close(); } catch { /* сокет уже закрыт */ }
    }
  }

  stop() {
    this.#state.stopped = true;
    this.#clearReconnectTimer();
    this.#closeActiveSocket();
    this.#state.status = 'stopped';
    this.#emitStatus();
    return this.getStatusSnapshot();
  }

  #connect(wsUrl, mmToken) {
    const ws = new this.#WebSocketImpl(wsUrl);
    this.#state.ws = ws;
    let authSent = false;
    const sendAuth = () => {
      if (authSent || this.#state.stopped || this.#state.ws !== ws) return;
      authSent = true;
      const seq = this.#state.seq;
      this.#state.seq += 1;
      ws.send(JSON.stringify({ seq, action: 'authentication_challenge', data: { token: mmToken } }));
    };
    ws.addEventListener('open', () => {
      if (this.#state.ws !== ws || this.#state.stopped) return;
      sendAuth();
    });
    ws.addEventListener('message', (ev) => {
      if (this.#state.ws !== ws || this.#state.stopped) return;
      this.#onRawMessage(ev, sendAuth);
    });
    ws.addEventListener('error', (err) => {
      if (this.#state.ws !== ws) return;
      this.#state.lastError = str(err?.message || 'WS_ERROR');
    });
    ws.addEventListener('close', () => this.#onClose(ws));
  }

  #onClose(ws) {
    if (this.#state.ws !== ws) return;
    this.#state.ws = null;
    if (this.#state.stopped) {
      this.#state.status = 'stopped';
      this.#emitStatus();
      return;
    }
    this.#state.status = 'reconnecting';
    const delay = Math.min(this.#backoffMaxMs, this.#backoffBaseMs * (2 ** this.#state.attempt));
    this.#state.attempt += 1;
    this.#emitStatus();
    this.#clearReconnectTimer();
    const timer = setTimeout(() => {
      this.#state.reconnectTimer = null;
      if (!this.#state.stopped) this.start().catch(() => {});
    }, delay);
    timer.unref?.();
    this.#state.reconnectTimer = timer;
  }

  #onRawMessage(ev, sendAuth) {
    let msg;
    try {
      msg = typeof ev?.data === 'string' ? JSON.parse(ev.data) : ev?.data;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (Number.isFinite(msg.seq)) this.#state.lastEventSeq = Math.max(this.#state.lastEventSeq, msg.seq);
    this.#state.lastEventAt = this.#now();
    this.#handleEvent(msg, sendAuth);
  }

  #handleEvent(msg, sendAuth) {
    const event = str(msg.event);
    if (event === 'hello') return this.#onHello(msg, sendAuth);
    if (event === 'posted') return this.#onPosted(msg.data);
    if (event === 'post_edited') return this.#onPostEdited(msg.data);
    if (event === 'post_deleted') return this.#onPostDeleted(msg.data);
    if (event === 'channel_viewed') return this.#onChannelViewed(msg);
    if (event === 'reaction_added') return handleRealtimeReactionEvent(this.#db, { kind: 'add', data: msg.data, meId: this.#meId(), nowMs: this.#now(), emit: this.#emit });
    if (event === 'reaction_removed') return handleRealtimeReactionEvent(this.#db, { kind: 'remove', data: msg.data, meId: this.#meId(), nowMs: this.#now(), emit: this.#emit });
  }

  #onHello(msg, sendAuth) {
    sendAuth();
    this.#state.status = 'connected';
    this.#state.attempt = 0;
    this.#state.lastConnectedAt = this.#now();
    this.#state.serverVersion = str(msg.data?.server_version);
    this.#emitStatus();
    this.#triggerCatchUpSync();
  }

  #triggerCatchUpSync() {
    if (this.#state.stopped || this.#state.syncing || typeof this.#syncFn !== 'function') return;
    this.#state.syncing = true;
    Promise.resolve(this.#syncFn(this.#db, this.#dataDir))
      .then((r) => { this.#state.lastSyncAt = this.#now(); this.#emit?.('mm.synced', { channels_synced: r?.channels_synced ?? 0, posts_synced: r?.posts_synced ?? 0 }); })
      .catch((err) => { this.#state.lastError = str(err?.message || err); })
      .finally(() => { this.#state.syncing = false; });
  }

  #meId() {
    return this.#db ? str(getMeta(this.#db, 'me_user_id')) : '';
  }

  #enrichNotificationInput(data, norm, res) {
    const ch = res.channel_id ? this.#db.prepare('SELECT team_id, type, name, display_name, resolved_display_name FROM channels WHERE id = ?').get(res.channel_id) : null;
    const th = res.thread_id ? this.#db.prepare('SELECT title FROM threads WHERE id = ?').get(res.thread_id) : null;
    const tp = res.thread_id ? this.#db.prepare('SELECT title FROM thread_passports WHERE thread_id = ?').get(res.thread_id) : null;
    const usr = norm.user_id ? this.#db.prepare('SELECT id, username, first_name, last_name, nickname, display_name, is_bot FROM users WHERE id = ?').get(norm.user_id) : null;
    const props = parseJson(norm.props_json, {});
    return {
      threadId: res.thread_id, channelId: res.channel_id, postId: res.post_id, userId: norm.user_id,
      teamId: str(ch?.team_id || data.team_id), channelType: str(ch?.type || data.channel_type),
      channelName: str(ch?.resolved_display_name || ch?.display_name || ch?.name) || str(data.channel_display_name || data.channel_name).trim(),
      threadTitle: str(tp?.title || th?.title), root_id: norm.root_id,
      authorName: resolvePostActor(norm, userDisplayName(usr) || str(data.sender_name).replace(/^@/, '').trim()),
      message: norm.message, attachments: Array.isArray(props.attachments) ? props.attachments : [],
      fileIds: parseJson(norm.file_ids_json, []), meId: this.#meId(),
      isBot: isTruthyFlag(usr?.is_bot) || extractWebhookMeta(norm).is_bot, overrideIconUrl: str(props.override_icon_url),
      payload: { message: norm.message.slice(0, 400), create_at: norm.create_at },
    };
  }

  #onPosted(data) {
    if (!this.#db || !data?.post) return;
    const now = this.#now();
    const meId = this.#meId();
    const norm = normalizeMmPost(data.post);
    const res = upsertMmPost(this.#db, data.post, { incrementUnread: true, meId, now });
    if (!res.inserted && !res.updated) return;
    if (this.#emit) {
      this.#emit('posts.created', { post_id: res.post_id, thread_id: res.thread_id, channel_id: res.channel_id, user_id: norm?.user_id || '' });
      this.#emit('thread_updated', { thread_id: res.thread_id, channel_id: res.channel_id });
    }
    if (res.inserted && norm && (!meId || norm.user_id !== meId)) {
      const onNotify = this.#emitNotificationCreated
        ? (out) => this.#emitNotificationCreated({ ...out, notification: out.event, play_sound: Boolean(out.playSound) })
        : null;
      emitNotification(this.#db, this.#enrichNotificationInput(data, norm, res), { now, onNotify });
    }
  }

  #onPostEdited(data) {
    if (!this.#db || !data?.post) return;
    const now = this.#now();
    const res = upsertMmPost(this.#db, data.post, { incrementUnread: false, meId: this.#meId(), now });
    if (res.updated && this.#emit) {
      this.#emit('thread_updated', { thread_id: res.thread_id, channel_id: res.channel_id, post_id: res.post_id });
    }
  }

  #onPostDeleted(data) {
    if (!this.#db || !data?.post) return;
    const now = this.#now();
    const res = deleteMmPost(this.#db, data.post, { now });
    if (res.deleted && this.#emit) {
      this.#emit('thread_updated', { thread_id: res.thread_id, channel_id: res.channel_id, post_id: res.post_id, deleted: true });
    }
  }

  #onChannelViewed(msg) {
    if (!this.#db) return;
    const channelId = str(msg.data?.channel_id || msg.broadcast?.channel_id).trim();
    if (!channelId) return;
    const res = markChannelViewed(this.#db, channelId, { now: this.#now() });
    if (res.ok && res.updated_threads > 0 && this.#emit) {
      this.#emit('channel_viewed', { channel_id: res.channel_id, updated_threads: res.updated_threads });
    }
  }
}
