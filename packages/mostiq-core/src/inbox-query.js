// Keyset-запросы для вкладок inbox и консистентная сборка полей ответа (REQ-01, REQ-07).
import { clampInt, num, str } from './util.js';
import { recomputeThreadReplyState } from './reply-state-projector.js';

const EXPLICIT_TRIAGE_STATUSES = new Set(['done', 'archived', 'snoozed', 'no_reply_needed', 'answered']);
const LEGACY_OR_NEEDS_REPLY = new Set(['needs_reply', 'manual_needs_reply', 'legacy_auto', 'import']);

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function keysetClause(alias, afterTs, afterId) {
  if (afterTs === null || afterTs === undefined) return { sql: '', args: [] };
  const ts = num(afterTs, 0);
  const id = str(afterId);
  const p = alias ? `${alias}.` : '';
  return {
    sql: `(${p}last_post_at < ? OR (${p}last_post_at = ? AND ${p}id < ?))`,
    args: [ts, ts, id],
  };
}

function ensureReplyStateProjected(db, meId, meUsername) {
  const head = db.prepare(`SELECT t.* FROM threads t
    LEFT JOIN thread_reply_state trs ON trs.thread_id = t.id
    WHERE trs.thread_id IS NULL
    ORDER BY t.last_post_at DESC, t.id DESC LIMIT 200`);
  const tail = db.prepare(`SELECT t.* FROM threads t
    LEFT JOIN thread_reply_state trs ON trs.thread_id = t.id
    WHERE trs.thread_id IS NULL AND (t.last_post_at < ? OR (t.last_post_at = ? AND t.id < ?))
    ORDER BY t.last_post_at DESC, t.id DESC LIMIT 200`);
  let cursor = null;
  for (;;) {
    const batch = cursor ? tail.all(cursor.ts, cursor.ts, cursor.id) : head.all();
    if (!batch.length) break;
    for (const t of batch) {
      recomputeThreadReplyState(db, t.id, { meId, meUsername, thread: t, persist: true, source: 'lazy_recompute' });
    }
    const last = batch[batch.length - 1];
    cursor = { ts: num(last.last_post_at), id: last.id };
    if (batch.length < 200) break;
  }
}

function queryNeedsReplyFallback(db, { meId, meUsername, afterActivity, afterId, max }) {
  const picked = [];
  let cursor = (afterActivity !== null && afterActivity !== undefined)
    ? { ts: num(afterActivity, 0), id: str(afterId) }
    : null;
  const head = db.prepare('SELECT * FROM threads ORDER BY last_post_at DESC, id DESC LIMIT 200');
  const tail = db.prepare('SELECT * FROM threads WHERE (last_post_at < ? OR (last_post_at = ? AND id < ?)) ORDER BY last_post_at DESC, id DESC LIMIT 200');
  for (;;) {
    const batch = cursor ? tail.all(cursor.ts, cursor.ts, cursor.id) : head.all();
    if (!batch.length) break;
    for (const t of batch) {
      const res = recomputeThreadReplyState(db, t.id, { meId, meUsername, thread: t, persist: false });
      if (res.needsReply) {
        picked.push({ ...t, activity_at: res.activity_at, answered_at: res.answered_at, revision: res.revision });
        if (picked.length >= max) return picked;
      }
    }
    const last = batch[batch.length - 1];
    cursor = { ts: num(last.last_post_at), id: last.id };
    if (batch.length < 200) break;
  }
  return picked;
}

export function queryNeedsReplyRows(db, { meId = '', meUsername = '', afterLastPostAt = null, afterActivity = null, afterId = '', limit = 200 } = {}) {
  const uid = str(meId);
  if (!uid) return [];
  const max = clampInt(limit, 1, 500, 200);
  const uname = str(meUsername);
  const cursorActivity = afterLastPostAt ?? afterActivity;
  if (!hasTable(db, 'thread_reply_state')) {
    return queryNeedsReplyFallback(db, { meId: uid, meUsername: uname, afterActivity: cursorActivity, afterId, max });
  }
  ensureReplyStateProjected(db, uid, uname);
  const hasCursor = cursorActivity !== null && cursorActivity !== undefined;
  const ts = hasCursor ? num(cursorActivity, 0) : 0;
  const id = str(afterId);
  const cursorSql = hasCursor ? 'AND (t.last_post_at < ? OR (t.last_post_at = ? AND t.id < ?))' : '';
  const args = hasCursor ? [ts, ts, id, max] : [max];
  return db.prepare(`SELECT t.*, trs.activity_at AS activity_at, trs.answered_at AS answered_at, trs.revision AS revision
    FROM thread_reply_state trs
    JOIN threads t ON t.id = trs.thread_id
    WHERE trs.needs_reply = 1 ${cursorSql}
    ORDER BY t.last_post_at DESC, t.id DESC
    LIMIT ?`).all(...args);
}

export function buildConsistentReplyDtoFields(replyEval = {}, triage = {}, passport = null, opts = {}) {
  const needsReply = Boolean(replyEval?.needsReply);
  const answeredAt = num(replyEval?.answered_at ?? triage?.answered_at, 0);
  const lastIsMe = Boolean(opts?.lastIsMe ?? opts?.last_is_me ?? replyEval?.last_is_me ?? triage?.last_is_me);
  const fallbackStatus = (answeredAt > 0 || lastIsMe) ? 'answered' : 'new';
  const rawPassport = str(passport?.status, 'new');
  const rawTriage = str(triage?.status, 'inbox');
  const status = (!needsReply && LEGACY_OR_NEEDS_REPLY.has(rawPassport)) ? fallbackStatus : (rawPassport || 'new');
  let triageStatus;
  if (EXPLICIT_TRIAGE_STATUSES.has(rawTriage)) {
    triageStatus = rawTriage;
  } else if (!needsReply && (LEGACY_OR_NEEDS_REPLY.has(rawTriage) || LEGACY_OR_NEEDS_REPLY.has(rawPassport))) {
    triageStatus = fallbackStatus;
  } else if (rawTriage && rawTriage !== 'inbox') {
    triageStatus = rawTriage;
  } else {
    triageStatus = (rawPassport && rawPassport !== 'new') ? rawPassport : (rawTriage || 'inbox');
  }
  return {
    status,
    triage_status: triageStatus,
    needs_reply: needsReply,
    needs_reply_code: str(replyEval?.code, needsReply ? 'manual' : 'none'),
    needs_reply_reason: replyEval?.reason ?? null,
    answered_at: answeredAt,
  };
}

export function queryPinnedKeyset(db, { afterLastPostAt = null, afterId = '', limit = 200 } = {}) {
  const max = clampInt(limit, 1, 500, 200);
  const ks = keysetClause('t', afterLastPostAt, afterId);
  const where = ks.sql ? `WHERE ts.pinned = 1 AND ${ks.sql}` : 'WHERE ts.pinned = 1';
  return db.prepare(`SELECT t.* FROM threads t
    JOIN triage_state ts ON ts.thread_id = t.id
    ${where}
    ORDER BY t.last_post_at DESC, t.id DESC
    LIMIT ?`).all(...ks.args, max);
}

export function queryMentionsKeyset(db, { meId = '', meUsername = '', afterLastPostAt = null, afterId = '', limit = 200 } = {}) {
  const max = clampInt(limit, 1, 500, 200);
  const uid = str(meId);
  const uname = str(meUsername);
  const ftsMention = uname ? `"@${uname.toLowerCase().replace(/"/g, '')}"` : '';
  const conds = ['t.mentions_count > 0'];
  const args = [];
  if (uid && hasTable(db, 'post_mentions')) {
    conds.push('EXISTS (SELECT 1 FROM post_mentions pm WHERE pm.thread_id = t.id AND pm.user_id = ?)');
    args.push(uid);
  }
  if (ftsMention && hasTable(db, 'posts_fts')) {
    conds.push('t.id IN (SELECT DISTINCT thread_id FROM posts_fts WHERE posts_fts MATCH ?)');
    args.push(ftsMention);
  }
  const ks = keysetClause('t', afterLastPostAt, afterId);
  const ksSql = ks.sql ? ` AND ${ks.sql}` : '';
  return db.prepare(`SELECT t.* FROM threads t
    WHERE (${conds.join(' OR ')})${ksSql}
    ORDER BY t.last_post_at DESC, t.id DESC
    LIMIT ?`).all(...args, ...ks.args, max);
}

export function queryAllKeyset(db, { afterLastPostAt = null, afterId = '', limit = 200 } = {}) {
  const max = clampInt(limit, 1, 500, 200);
  const ks = keysetClause('', afterLastPostAt, afterId);
  const where = ks.sql ? `WHERE ${ks.sql}` : '';
  return db.prepare(`SELECT * FROM threads ${where} ORDER BY last_post_at DESC, id DESC LIMIT ?`).all(...ks.args, max);
}
