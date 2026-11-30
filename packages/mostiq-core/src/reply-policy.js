// Правила попадания треда в «Нужен ответ»: только ЛС, @пинг или ответ на моё сообщение/тред.
import { num, str } from './util.js';

function findMyLastPostAt(db, threadId, meId) {
  const row = meId
    ? db.prepare("SELECT COALESCE(MAX(create_at), 0) AS at FROM posts WHERE thread_id = ? AND user_id IN (?, 'me')").get(threadId, meId)
    : db.prepare("SELECT COALESCE(MAX(create_at), 0) AS at FROM posts WHERE thread_id = ? AND user_id = 'me'").get(threadId);
  return num(row?.at, 0);
}

function hasMentionAfter(db, threadId, meId, meUsername, afterAt) {
  if (!meUsername) return false;
  const escaped = meUsername.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mentionRe = new RegExp(`(?:^|[^a-z0-9_.-])@${escaped}(?=$|[^a-z0-9_])`, 'i');
  const rows = db.prepare(`SELECT COALESCE(NULLIF(message_lower, ''), message) AS txt FROM posts
    WHERE thread_id = ? AND create_at > ? AND (user_id IS NULL OR (user_id != ? AND user_id != 'me'))
      AND instr(LOWER(COALESCE(NULLIF(message_lower, ''), message)), ?) > 0`).all(threadId, num(afterAt, 0), meId || '', `@${meUsername.toLowerCase()}`);
  return rows.some((r) => mentionRe.test(str(r.txt)));
}

export function evaluateNeedsReply(db, t, channel, {
  meId = '',
  meUsername = '',
  triage = { status: 'inbox', snooze_until: 0, updated_at: 0 },
  passport = null,
  lastUid = '',
  now = Date.now(),
} = {}) {
  const tStatus = str(triage?.status, 'inbox');
  if (tStatus === 'no_reply_needed' || tStatus === 'done' || tStatus === 'archived') {
    return { needsReply: false, code: null, reason: null };
  }
  if (tStatus === 'snoozed' && num(triage?.snooze_until, 0) > now) {
    return { needsReply: false, code: null, reason: null };
  }
  const answeredAt = tStatus === 'answered' ? num(triage?.updated_at, 0) : 0;
  const lastPostAt = num(t?.last_post_at, 0);
  if (tStatus === 'answered' && lastPostAt <= answeredAt) {
    return { needsReply: false, code: null, reason: null };
  }

  const lastIsMe = Boolean(lastUid && (lastUid === 'me' || (meId && lastUid === meId)));
  if (lastIsMe) {
    return { needsReply: false, code: null, reason: null };
  }

  if (passport?.status === 'needs_reply') {
    return { needsReply: true, code: 'manual', reason: '📌 Помечено вручную: нужен ответ' };
  }

  const myLastAt = findMyLastPostAt(db, t.id, meId);
  const cutoff = Math.max(myLastAt, answeredAt);

  if (str(channel?.type) === 'D' && lastPostAt > answeredAt) {
    return { needsReply: true, code: 'direct', reason: '💬 Личное сообщение' };
  }

  if ((meUsername && hasMentionAfter(db, t.id, meId, meUsername, cutoff)) || (!meUsername && num(t?.mentions_count, 0) > 0 && cutoff === 0)) {
    const label = meUsername ? `📣 Вас упомянули (@${meUsername})` : '📣 Вас упомянули';
    return { needsReply: true, code: 'mention', reason: label };
  }

  const isMyThread = Boolean(meId && str(t?.author_id) === meId) || str(t?.author_id) === 'me';
  if ((isMyThread || myLastAt > 0) && lastPostAt > cutoff) {
    return {
      needsReply: true,
      code: 'reply_to_me',
      reason: isMyThread ? '↩️ Ответ в вашем треде' : '↩️ Ответ на ваше сообщение',
    };
  }

  return { needsReply: false, code: null, reason: null };
}

export function queryNeedsReplyCandidates(db, meId, meUsername, scanLimit) {
  const ftsMention = meUsername ? `"@${meUsername.toLowerCase().replace(/"/g, '')}"` : '';
  const participantSql = meId
    ? "OR t.author_id IN (?, 'me') OR EXISTS (SELECT 1 FROM posts p WHERE p.thread_id = t.id AND p.user_id IN (?, 'me'))"
    : "OR t.author_id = 'me' OR EXISTS (SELECT 1 FROM posts p WHERE p.thread_id = t.id AND p.user_id = 'me')";
  const sql = `SELECT t.* FROM threads t
    JOIN channels c ON c.id = t.channel_id
    LEFT JOIN thread_passports tp ON tp.thread_id = t.id
    LEFT JOIN triage_state ts ON ts.thread_id = t.id
    WHERE COALESCE(ts.status, 'inbox') NOT IN ('done', 'archived', 'no_reply_needed')
      AND (
        c.type = 'D'
        OR tp.status = 'needs_reply'
        OR t.mentions_count > 0
        ${participantSql}
        ${ftsMention ? 'OR t.id IN (SELECT DISTINCT thread_id FROM posts_fts WHERE posts_fts MATCH ?)' : ''}
      )
    ORDER BY t.last_post_at DESC, t.id DESC
    LIMIT ?`;
  const args = [...(meId ? [meId, meId] : []), ...(ftsMention ? [ftsMention] : []), scanLimit];
  return db.prepare(sql).all(...args);
}
