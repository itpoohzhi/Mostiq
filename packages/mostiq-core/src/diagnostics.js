// Техническая диагностика треда и канала (REQ-03) с гарантированной редакцией секретов.
import { decide } from './anti-noise.js';
import { readMeUserId } from './identity.js';
import { buildConsistentReplyDtoFields } from './inbox-query.js';
import { getPassport } from './passport.js';
import { hasUsersTable, resolveChannelDisplay } from './passport-auto.js';
import { evaluateNeedsReply } from './reply-policy.js';
import { getTriage } from './triage.js';
import { fail, num, str } from './util.js';

const SECRET_KEY_RE = /(token|secret|key|password|raw_json|authorization|cookie|credential)/i;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const TOKEN_VALUE_RE = /\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g;

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function redactString(value) {
  return value.replace(BEARER_RE, 'Bearer [REDACTED]').replace(TOKEN_VALUE_RE, '[REDACTED]');
}

export function redactDiagnosticsSecrets(obj, seen = new WeakSet()) {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj === 'string') return redactString(obj);
  if (typeof obj !== 'object') return obj;
  if (seen.has(obj)) return null;
  seen.add(obj);
  if (Array.isArray(obj)) {
    return obj.map((item) => redactDiagnosticsSecrets(item, seen));
  }
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SECRET_KEY_RE.test(k)) continue;
    out[k] = redactDiagnosticsSecrets(v, seen);
  }
  return out;
}

function buildPermalinkPath(channel, thread) {
  const teamId = str(channel?.team_id).trim();
  const postId = str(thread?.root_post_id || thread?.id).trim();
  if (!postId) return null;
  return teamId ? `/${teamId}/pl/${postId}` : `/pl/${postId}`;
}

export function getThreadDiagnostics(db, threadId, { now = Date.now() } = {}) {
  const id = str(threadId).trim();
  const thread = id ? db.prepare('SELECT * FROM threads WHERE id = ?').get(id) : null;
  if (!thread) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${id} не найден`);

  const channel = thread.channel_id
    ? db.prepare('SELECT * FROM channels WHERE id = ?').get(thread.channel_id)
    : null;
  const meId = str(readMeUserId(db));
  const meRow = meId && hasUsersTable(db)
    ? db.prepare('SELECT username FROM users WHERE id = ?').get(meId)
    : null;
  const meUsername = str(meRow?.username);

  const triage = getTriage(db, thread.id);
  const passport = getPassport(db, thread.id);
  const lastPost = db.prepare('SELECT user_id FROM posts WHERE thread_id = ? ORDER BY create_at DESC, seq DESC LIMIT 1').get(thread.id);
  const lastUid = str(lastPost?.user_id);
  const lastIsMe = Boolean(lastUid && (lastUid === 'me' || (meId && lastUid === meId)));
  const replyEval = evaluateNeedsReply(db, thread, channel, { meId, meUsername, triage, passport, now });
  const replyDto = buildConsistentReplyDtoFields(replyEval, triage, passport, { lastIsMe });
  const decision = decide(db, { threadId: thread.id, channelId: thread.channel_id, userId: thread.author_id }, { now });
  const postCount = num(db.prepare('SELECT COUNT(*) AS c FROM posts WHERE thread_id = ?').get(thread.id)?.c, 0);

  return redactDiagnosticsSecrets({
    kind: 'thread',
    thread_id: str(thread.id),
    channel_id: str(thread.channel_id),
    channel_name: resolveChannelDisplay(db, channel, meId) || str(channel?.name),
    channel_type: str(channel?.type),
    author_id: str(thread.author_id),
    post_count: postCount,
    reply_count: num(thread.reply_count, 0),
    first_post_at: num(thread.first_post_at, 0),
    last_post_at: num(thread.last_post_at, 0),
    needs_reply: Boolean(replyDto.needs_reply),
    needs_reply_code: str(replyDto.needs_reply_code, 'none'),
    needs_reply_reason: replyDto.needs_reply_reason ?? null,
    answered_at: num(replyDto.answered_at, 0),
    reply_revision: num(triage.reply_revision, 0),
    manual_reopen: Boolean(triage.manual_reopen),
    triage_status: str(replyDto.triage_status, 'inbox'),
    pinned: Boolean(triage.pinned),
    snooze_until: num(triage.snooze_until, 0),
    hidden: Boolean(decision.hidden),
    mute_reason: decision.hidden ? str(decision.reason) : null,
    mm_permalink_path: buildPermalinkPath(channel, thread),
  });
}

function computeIndexLagNote(cursor, lastPostAt) {
  if (!cursor) return 'no_cursor';
  const errCode = str(cursor.last_error_code).trim();
  if (errCode) return `error:${errCode}`;
  if (num(lastPostAt, 0) > num(cursor.newest_create_at, 0)) return 'behind_latest_post';
  return 'ok';
}

export function getChannelDiagnostics(db, channelId) {
  const id = str(channelId).trim();
  const ch = id ? db.prepare('SELECT * FROM channels WHERE id = ?').get(id) : null;
  if (!ch) throw fail(404, 'CHANNEL_NOT_FOUND', `Канал ${id} не найден`);

  const stats = hasTable(db, 'channel_stats')
    ? db.prepare('SELECT * FROM channel_stats WHERE channel_id = ?').get(ch.id)
    : null;
  const fallback = stats ? null : db.prepare(
    'SELECT COUNT(*) AS threads_count, COALESCE(SUM(CASE WHEN unread_count > 0 THEN 1 ELSE 0 END), 0) AS unread_threads, COALESCE(MAX(last_post_at), 0) AS last_post_at FROM threads WHERE channel_id = ?'
  ).get(ch.id);
  const postCount = num(db.prepare('SELECT COUNT(*) AS c FROM posts WHERE channel_id = ?').get(ch.id)?.c, 0);
  const cursor = hasTable(db, 'index_channel_cursor')
    ? db.prepare('SELECT * FROM index_channel_cursor WHERE channel_id = ?').get(ch.id)
    : null;
  const lastPostAt = num(stats?.last_post_at ?? fallback?.last_post_at, 0);

  return redactDiagnosticsSecrets({
    kind: 'channel',
    channel_id: str(ch.id),
    team_id: str(ch.team_id),
    name: str(ch.name),
    display_name: str(ch.resolved_display_name || ch.display_name || ch.name),
    type: str(ch.type),
    threads_count: num(stats?.threads_count ?? fallback?.threads_count, 0),
    post_count: postCount,
    unread_threads: num(stats?.unread_threads ?? fallback?.unread_threads, 0),
    last_post_at: lastPostAt,
    notify_enabled: Boolean(num(ch.notify_enabled, 1)),
    sound_enabled: Boolean(num(ch.sound_enabled, 0)),
    is_alert: Boolean(num(ch.is_alert, 0)),
    is_muted: Boolean(num(ch.is_muted, 0)),
    index_phase: cursor ? str(cursor.phase, 'idle') : 'none',
    index_newest_create_at: cursor ? num(cursor.newest_create_at, 0) : 0,
    index_oldest_create_at: cursor ? num(cursor.oldest_create_at, 0) : 0,
    index_lag_note: computeIndexLagNote(cursor, lastPostAt),
  });
}
