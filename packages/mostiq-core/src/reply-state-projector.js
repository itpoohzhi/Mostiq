// Материализация thread_reply_state, извлечение post_mentions и аудит ручных действий (REQ-01).
import { num, str, parseJson, jsonText, fail } from './util.js';
import { isTextMention } from './notifications.js';
import {
  compareEventKey,
  computeReplyStateV2,
  formatEventKey,
  maxEventKey,
  parseEventKey,
} from './reply-policy.js';

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function isPostDeleted(post) {
  return num(post?.delete_at, 0) > 0 || str(post?.type) === 'system_post_deleted';
}

function isOwnPost(post, meId) {
  const uid = str(post?.user_id);
  return uid === 'me' || (Boolean(meId) && uid === meId);
}

function detectMentionSource(post, meId, meUsername) {
  const props = parseJson(post?.props_json, {});
  const mentions = Array.isArray(props?.mentions) ? props.mentions : [];
  if (mentions.some((m) => str(m) === meId || (meUsername && str(m).toLowerCase() === meUsername.toLowerCase()))) {
    return 'structured';
  }
  if (meUsername && isTextMention(str(post?.message), meUsername)) return 'text';
  return null;
}

export function extractPostMentions(db, post, meId, meUsername = '') {
  const uid = str(meId);
  const postId = str(post?.id);
  if (!uid || !postId) return { inserted: false, deleted: false, source: null };
  const canPersist = hasTable(db, 'post_mentions');
  if (isPostDeleted(post) || isOwnPost(post, uid)) {
    const changes = canPersist ? db.prepare('DELETE FROM post_mentions WHERE post_id = ? AND user_id = ?').run(postId, uid).changes : 0;
    return { inserted: false, deleted: changes > 0, source: null };
  }
  const source = detectMentionSource(post, uid, str(meUsername));
  if (!source) {
    const changes = canPersist ? db.prepare('DELETE FROM post_mentions WHERE post_id = ? AND user_id = ?').run(postId, uid).changes : 0;
    return { inserted: false, deleted: changes > 0, source: null };
  }
  if (canPersist) {
    db.prepare(`INSERT INTO post_mentions(post_id, user_id, thread_id, channel_id, create_at, source)
      VALUES(?,?,?,?,?,?) ON CONFLICT(post_id, user_id) DO UPDATE SET
      thread_id=excluded.thread_id, channel_id=excluded.channel_id, create_at=excluded.create_at, source=excluded.source`)
      .run(postId, uid, str(post.thread_id), str(post.channel_id), num(post.create_at, 0), source);
  }
  return { inserted: true, deleted: false, source };
}

function queryMaxMyPostKey(db, threadId, meId) {
  if (!meId || !threadId) return null;
  const row = db.prepare(`SELECT id AS post_id, create_at FROM posts
    WHERE thread_id = ? AND type != 'system_post_deleted' AND user_id IN (?, 'me')
    ORDER BY create_at DESC, id DESC LIMIT 1`).get(threadId, meId);
  return row ? { create_at: num(row.create_at, 0), post_id: str(row.post_id) } : null;
}

function queryMaxMentionKey(db, threadId, meId, meUsername) {
  if (!meId || !threadId) return null;
  let best = null;
  if (hasTable(db, 'post_mentions')) {
    const row = db.prepare(`SELECT pm.post_id, pm.create_at FROM post_mentions pm
      JOIN posts p ON p.id = pm.post_id
      WHERE pm.thread_id = ? AND pm.user_id = ? AND p.type != 'system_post_deleted' AND p.user_id NOT IN (?, 'me')
      ORDER BY pm.create_at DESC, pm.post_id DESC LIMIT 1`).get(threadId, meId, meId);
    if (row) best = { create_at: num(row.create_at, 0), post_id: str(row.post_id) };
  }
  const incoming = db.prepare(`SELECT id, create_at, message, props_json, user_id, type FROM posts
    WHERE thread_id = ? AND type != 'system_post_deleted' AND user_id != '' AND user_id NOT IN (?, 'me')
    ORDER BY create_at DESC, id DESC`).all(threadId, meId);
  for (const p of incoming) {
    if (detectMentionSource(p, meId, meUsername)) {
      best = maxEventKey(best, { create_at: num(p.create_at, 0), post_id: str(p.id) });
      break;
    }
  }
  return best;
}

function queryMaxDmKey(db, threadId, meId, isDm) {
  if (!isDm || !meId || !threadId) return null;
  const row = db.prepare(`SELECT id AS post_id, create_at FROM posts
    WHERE thread_id = ? AND type != 'system_post_deleted' AND user_id != '' AND user_id NOT IN (?, 'me')
    ORDER BY create_at DESC, id DESC LIMIT 1`).get(threadId, meId);
  return row ? { create_at: num(row.create_at, 0), post_id: str(row.post_id) } : null;
}

function persistProjectedState(db, existing, state) {
  const nextRev = existing ? num(existing.revision, 1) + 1 : 1;
  db.prepare(`INSERT INTO thread_reply_state(
      thread_id, channel_id, needs_reply, reason, my_last_create_at, my_last_post_id,
      trigger_create_at, trigger_post_id, answered_at, answered_event_key,
      manual_reopen, reopen_create_at, reopen_post_id, source, revision, activity_at, updated_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(thread_id) DO UPDATE SET
      channel_id=excluded.channel_id, needs_reply=excluded.needs_reply, reason=excluded.reason,
      my_last_create_at=excluded.my_last_create_at, my_last_post_id=excluded.my_last_post_id,
      trigger_create_at=excluded.trigger_create_at, trigger_post_id=excluded.trigger_post_id,
      answered_at=excluded.answered_at, answered_event_key=excluded.answered_event_key,
      manual_reopen=excluded.manual_reopen, reopen_create_at=excluded.reopen_create_at,
      reopen_post_id=excluded.reopen_post_id, source=excluded.source,
      revision=excluded.revision, activity_at=excluded.activity_at, updated_at=excluded.updated_at`)
    .run(
      state.thread_id, state.channel_id, state.needs_reply, state.reason,
      state.my_last_create_at, state.my_last_post_id, state.trigger_create_at, state.trigger_post_id,
      state.answered_at, state.answered_event_key, state.manual_reopen, state.reopen_create_at,
      state.reopen_post_id, state.source, nextRev, state.activity_at, state.updated_at,
    );
  return nextRev;
}

function loadRecomputeContext(db, id, opts) {
  const threadRow = opts.thread || (id ? db.prepare('SELECT * FROM threads WHERE id = ?').get(id) : null);
  const channelRow = opts.channel || (threadRow?.channel_id ? db.prepare('SELECT * FROM channels WHERE id = ?').get(threadRow.channel_id) : null);
  const triageRow = opts.triage || (id && hasTable(db, 'triage_state') ? db.prepare('SELECT * FROM triage_state WHERE thread_id = ?').get(id) : null);
  const passportRow = opts.passport || (id && hasTable(db, 'thread_passports') ? db.prepare('SELECT * FROM thread_passports WHERE thread_id = ?').get(id) : null);
  const existing = id && hasTable(db, 'thread_reply_state') ? db.prepare('SELECT * FROM thread_reply_state WHERE thread_id = ?').get(id) : null;
  return { threadRow, channelRow, triageRow, passportRow, existing };
}

export function recomputeThreadReplyState(db, threadId, opts = {}) {
  const id = str(threadId);
  const meId = str(opts.meId);
  const meUsername = str(opts.meUsername);
  const now = num(opts.now, Date.now());
  const { threadRow, channelRow, triageRow, passportRow, existing } = loadRecomputeContext(db, id, opts);
  const isDm = str(channelRow?.type) === 'D';
  const M = queryMaxMyPostKey(db, id, meId);
  const Q = queryMaxMentionKey(db, id, meId, meUsername);
  const D = queryMaxDmKey(db, id, meId, isDm);
  const existingAnsweredKey = parseEventKey(existing?.answered_event_key);
  const reopenKey = num(existing?.manual_reopen, 0) === 1
    ? parseEventKey({ create_at: num(existing.reopen_create_at, 0), post_id: str(existing.reopen_post_id) })
    : null;
  const evalRes = computeReplyStateV2({
    meId, meUnknown: !meId, meUsername, triage: triageRow, passport: passportRow, isDm,
    myLastKey: M, mentionKey: Q, dmKey: D, answeredEventKey: existingAnsweredKey,
    manualReopen: Boolean(reopenKey), reopenKey, now,
  });
  const nextAnsweredKey = maxEventKey(existingAnsweredKey, M);
  const nextAnsweredAt = Math.max(num(existing?.answered_at, 0), num(M?.create_at, 0));
  const nextManualReopen = reopenKey && compareEventKey(reopenKey, nextAnsweredKey) > 0 ? 1 : 0;
  const activityAt = Math.max(num(threadRow?.last_post_at, 0), num(evalRes.triggerKey?.create_at, 0), nextAnsweredAt);
  const rowState = {
    thread_id: id, channel_id: str(channelRow?.id || threadRow?.channel_id),
    needs_reply: evalRes.needsReply ? 1 : 0, reason: str(evalRes.reason),
    my_last_create_at: num(M?.create_at, 0), my_last_post_id: str(M?.post_id),
    trigger_create_at: num(evalRes.triggerKey?.create_at, 0), trigger_post_id: str(evalRes.triggerKey?.post_id),
    answered_at: nextAnsweredAt, answered_event_key: formatEventKey(nextAnsweredKey),
    manual_reopen: nextManualReopen, reopen_create_at: num(existing?.reopen_create_at, 0),
    reopen_post_id: str(existing?.reopen_post_id), source: str(opts.source, 'recompute'),
    activity_at: activityAt, updated_at: now,
  };
  const shouldPersist = opts.persist !== false && Boolean(id) && hasTable(db, 'thread_reply_state');
  const revision = shouldPersist ? persistProjectedState(db, existing, rowState) : num(existing?.revision, 1);
  return {
    ...rowState, revision, needsReply: evalRes.needsReply, code: evalRes.code,
    reason: evalRes.reason, triggerKey: evalRes.triggerKey, myLastKey: M,
  };
}

export function applyManualReplyAction(db, threadId, action, { now = Date.now(), actor = 'user', expectedRevision, source = 'manual' } = {}) {
  const id = str(threadId);
  if (!id) throw fail(400, 'MISSING_THREAD', 'Нужен thread_id');
  if (action !== 'answer' && action !== 'reopen') throw fail(400, 'BAD_REPLY_ACTION', `Неизвестное действие: ${action}`);
  const existing = db.prepare('SELECT * FROM thread_reply_state WHERE thread_id = ?').get(id);
  const currentRev = existing ? num(existing.revision, 1) : 0;
  if (expectedRevision !== undefined && num(expectedRevision, -1) !== currentRev) {
    throw fail(409, 'REVISION_CONFLICT', `Конфликт ревизии: ожидалась ${expectedRevision}, текущая ${currentRev}`);
  }
  const latestPost = db.prepare("SELECT id AS post_id, create_at FROM posts WHERE thread_id = ? AND type != 'system_post_deleted' ORDER BY create_at DESC, id DESC LIMIT 1").get(id);
  const threadRow = db.prepare('SELECT channel_id, last_post_at FROM threads WHERE id = ?').get(id);
  const isAnswer = action === 'answer';
  const answeredAt = isAnswer ? now : num(existing?.answered_at, 0);
  const answeredEventKey = isAnswer ? formatEventKey(latestPost || { create_at: now, post_id: '' }) : str(existing?.answered_event_key);
  const state = {
    thread_id: id, channel_id: str(existing?.channel_id || threadRow?.channel_id),
    needs_reply: isAnswer ? 0 : 1, reason: isAnswer ? '' : 'Помечено вручную: нужен ответ',
    my_last_create_at: num(existing?.my_last_create_at, 0), my_last_post_id: str(existing?.my_last_post_id),
    trigger_create_at: isAnswer ? 0 : now, trigger_post_id: isAnswer ? '' : str(latestPost?.post_id),
    answered_at: answeredAt, answered_event_key: answeredEventKey,
    manual_reopen: isAnswer ? 0 : 1, reopen_create_at: isAnswer ? num(existing?.reopen_create_at, 0) : now,
    reopen_post_id: isAnswer ? str(existing?.reopen_post_id) : str(latestPost?.post_id),
    source: str(source, 'manual'), activity_at: Math.max(num(threadRow?.last_post_at, 0), now, answeredAt), updated_at: now,
  };
  const nextRev = persistProjectedState(db, existing, state);
  db.prepare(`INSERT INTO reply_state_audit(thread_id, action, actor, prev_needs_reply, next_needs_reply, prev_answered_at, next_answered_at, source, revision, detail_json, created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, isAnswer ? 'manual_answer' : 'manual_reopen', str(actor, 'user'), existing ? num(existing.needs_reply, 0) : null,
      state.needs_reply, existing ? num(existing.answered_at, 0) : null, answeredAt, state.source, nextRev, jsonText({ expectedRevision }), now);
  return { ...state, revision: nextRev };
}
