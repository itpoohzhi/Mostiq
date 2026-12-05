// Центрированное row-value окно треда (<= 200 постов), честный tail и детерминированный focus_post_id.
import { str, num, clampInt, fail } from './util.js';

const POST_SELECT = `p.seq, p.id, p.thread_id, p.channel_id, p.user_id, p.create_at, p.update_at, p.message, p.type,
  p.props_json, p.file_ids_json, p.is_burst, p.burst_id,
  COALESCE(u.is_bot, 0) AS is_bot,
  COALESCE(NULLIF(TRIM(u.first_name || ' ' || u.last_name), ''), NULLIF(TRIM(u.display_name), ''), NULLIF(TRIM(u.nickname), ''), u.username) AS author_name,
  u.username AS author_username,
  (u.id IS NOT NULL) AS author_known`;

function resolveAnchor(db, threadId, { focusPostId = '', aroundSeq = null } = {}) {
  const fpid = str(focusPostId).trim();
  if (fpid) {
    const row = db.prepare('SELECT seq, id, create_at, thread_id, burst_id FROM posts WHERE id = ?').get(fpid);
    if (!row || str(row.thread_id) !== str(threadId)) {
      throw fail(404, 'FOCUS_POST_NOT_FOUND', `Пост ${fpid} не найден в треде ${threadId}`);
    }
    return { seq: num(row.seq), create_at: num(row.create_at), id: str(row.id), burst_id: row.burst_id || null };
  }
  if (aroundSeq !== null && aroundSeq !== undefined && aroundSeq !== '') {
    const targetSeq = num(aroundSeq, -1);
    if (targetSeq <= 0) throw fail(400, 'INVALID_CURSOR', 'around_seq должен быть положительным числом');
    const exact = db.prepare('SELECT seq, id, create_at, burst_id FROM posts WHERE thread_id = ? AND seq <= ? ORDER BY create_at DESC, seq DESC LIMIT 1').get(threadId, targetSeq)
      || db.prepare('SELECT seq, id, create_at, burst_id FROM posts WHERE thread_id = ? AND seq > ? ORDER BY create_at ASC, seq ASC LIMIT 1').get(threadId, targetSeq);
    if (!exact) return null;
    return { seq: num(exact.seq), create_at: num(exact.create_at), id: str(exact.id), burst_id: exact.burst_id || null };
  }
  return null;
}

export function loadThreadWindow(db, threadId, {
  limit = 200,
  beforeSeq = null,
  afterSeq = null,
  aroundSeq = null,
  focusPostId = '',
} = {}) {
  const tid = str(threadId);
  const maxRows = clampInt(limit, 1, 200, 200);
  const hasBefore = beforeSeq !== null && beforeSeq !== undefined && beforeSeq !== '';
  const hasAfter = afterSeq !== null && afterSeq !== undefined && afterSeq !== '';
  const hasFocus = Boolean(str(focusPostId).trim());
  const hasAround = aroundSeq !== null && aroundSeq !== undefined && aroundSeq !== '';

  const cursorCount = Number(hasBefore) + Number(hasAfter) + Number(hasFocus || hasAround);
  if (cursorCount > 1) {
    throw fail(400, 'CONFLICTING_CURSORS', 'Нельзя одновременно задавать before_seq, after_seq и focus_post_id/around_seq');
  }

  // Истинные границы треда и последний пост за O(1) по индексу posts_thread_time.
  const headRow = db.prepare('SELECT seq, create_at FROM posts WHERE thread_id = ? ORDER BY create_at ASC, seq ASC LIMIT 1').get(tid);
  const tailRow = db.prepare('SELECT seq, id, user_id, create_at FROM posts WHERE thread_id = ? ORDER BY create_at DESC, seq DESC LIMIT 1').get(tid);
  const totalPosts = num(db.prepare('SELECT COUNT(*) AS c FROM posts WHERE thread_id = ?').get(tid)?.c);
  const minSeq = headRow ? num(headRow.seq) : null;
  const maxSeq = tailRow ? num(tailRow.seq) : null;

  let posts = [];
  let focusResolved = null;

  if (hasBefore) {
    const cur = db.prepare('SELECT seq, create_at FROM posts WHERE thread_id = ? AND seq = ?').get(tid, num(beforeSeq));
    const refCreateAt = cur ? num(cur.create_at) : Number.MAX_SAFE_INTEGER;
    const refSeq = cur ? num(cur.seq) : num(beforeSeq);
    posts = db.prepare(`SELECT ${POST_SELECT} FROM posts p LEFT JOIN users u ON u.id = p.user_id
      WHERE p.thread_id = ? AND (p.create_at, p.seq) < (?, ?)
      ORDER BY p.create_at DESC, p.seq DESC LIMIT ?`).all(tid, refCreateAt, refSeq, maxRows).reverse();
  } else if (hasAfter) {
    const cur = db.prepare('SELECT seq, create_at FROM posts WHERE thread_id = ? AND seq = ?').get(tid, num(afterSeq));
    const refCreateAt = cur ? num(cur.create_at) : 0;
    const refSeq = cur ? num(cur.seq) : num(afterSeq);
    posts = db.prepare(`SELECT ${POST_SELECT} FROM posts p LEFT JOIN users u ON u.id = p.user_id
      WHERE p.thread_id = ? AND (p.create_at, p.seq) > (?, ?)
      ORDER BY p.create_at ASC, p.seq ASC LIMIT ?`).all(tid, refCreateAt, refSeq, maxRows);
  } else if (hasFocus || hasAround) {
    const anchor = resolveAnchor(db, tid, { focusPostId, aroundSeq });
    if (anchor) {
      focusResolved = anchor;
      const beforeBudget = Math.floor(maxRows / 2);
      const before = db.prepare(`SELECT ${POST_SELECT} FROM posts p LEFT JOIN users u ON u.id = p.user_id
        WHERE p.thread_id = ? AND (p.create_at, p.seq) < (?, ?)
        ORDER BY p.create_at DESC, p.seq DESC LIMIT ?`).all(tid, anchor.create_at, anchor.seq, beforeBudget).reverse();
      const afterBudget = maxRows - before.length;
      const fromAnchor = db.prepare(`SELECT ${POST_SELECT} FROM posts p LEFT JOIN users u ON u.id = p.user_id
        WHERE p.thread_id = ? AND (p.create_at, p.seq) >= (?, ?)
        ORDER BY p.create_at ASC, p.seq ASC LIMIT ?`).all(tid, anchor.create_at, anchor.seq, afterBudget);
      // Если после якоря меньше постов, добираем оставшийся бюджет до maxRows слева.
      const remLeft = maxRows - before.length - fromAnchor.length;
      if (remLeft > 0 && before.length === beforeBudget && before.length > 0) {
        const extra = db.prepare(`SELECT ${POST_SELECT} FROM posts p LEFT JOIN users u ON u.id = p.user_id
          WHERE p.thread_id = ? AND (p.create_at, p.seq) < (?, ?)
          ORDER BY p.create_at DESC, p.seq DESC LIMIT ?`).all(tid, num(before[0].create_at), num(before[0].seq), remLeft).reverse();
        posts = [...extra, ...before, ...fromAnchor];
      } else {
        posts = [...before, ...fromAnchor];
      }
    }
  } else {
    posts = db.prepare(`SELECT ${POST_SELECT} FROM posts p LEFT JOIN users u ON u.id = p.user_id
      WHERE p.thread_id = ? ORDER BY p.create_at DESC, p.seq DESC LIMIT ?`).all(tid, maxRows).reverse();
  }

  const oldestSeq = posts.length ? num(posts[0].seq) : null;
  const newestWindowSeq = posts.length ? num(posts[posts.length - 1].seq) : null;
  const threadRow = db.prepare('SELECT reply_count, root_post_id FROM threads WHERE id = ?').get(tid);
  const expectedMinCount = threadRow ? num(threadRow.reply_count, 0) + 1 : 0;
  const hasRootLocally = threadRow?.root_post_id
    ? Boolean(db.prepare('SELECT 1 AS ok FROM posts WHERE id = ?').get(threadRow.root_post_id))
    : true;
  const syncIncomplete = Boolean(expectedMinCount > totalPosts || !hasRootLocally);

  return {
    posts,
    totalPosts,
    oldestSeq,
    newestWindowSeq,
    newestSeq: maxSeq,
    tailPost: tailRow || null,
    hasMoreBefore: oldestSeq !== null && minSeq !== null && oldestSeq > minSeq,
    hasMoreAfter: newestWindowSeq !== null && maxSeq !== null && newestWindowSeq < maxSeq,
    focusPostId: focusResolved ? focusResolved.id : (hasFocus ? str(focusPostId).trim() : null),
    focusBurstId: focusResolved?.burst_id || null,
    focusFound: Boolean(!hasFocus || (focusResolved && posts.some((p) => str(p.id) === focusResolved.id))),
    partialWindow: Boolean((oldestSeq !== null && minSeq !== null && oldestSeq > minSeq) || (newestWindowSeq !== null && maxSeq !== null && newestWindowSeq < maxSeq)),
    syncIncomplete,
  };
}

// Детерминированное правило выбора целевого поста для перехода из не-канальных вкладок.
export function resolveInboxFocusPostId(db, thread, { mode = 'needs_reply', meId = '', meUsername = '' } = {}) {
  const tid = str(thread?.id);
  if (!tid) return null;
  const cleanMe = str(meId);
  const cleanUser = str(meUsername).trim().toLowerCase();

  if (mode === 'mentions' && cleanUser) {
    const hit = db.prepare(`SELECT id FROM posts WHERE thread_id = ? AND message_lower LIKE ? ESCAPE '\\' ORDER BY create_at DESC, seq DESC LIMIT 1`)
      .get(tid, `%@${cleanUser.replace(/[\\%_]/g, '\\$&')}%`);
    if (hit?.id) return str(hit.id);
  }
  if (mode === 'needs_reply') {
    const other = cleanMe
      ? db.prepare("SELECT id FROM posts WHERE thread_id = ? AND user_id <> ? AND user_id <> 'me' ORDER BY create_at DESC, seq DESC LIMIT 1").get(tid, cleanMe)
      : db.prepare("SELECT id FROM posts WHERE thread_id = ? AND user_id <> 'me' ORDER BY create_at DESC, seq DESC LIMIT 1").get(tid);
    if (other?.id) return str(other.id);
  }
  if (mode === 'pinned' && thread?.root_post_id) {
    const root = db.prepare('SELECT id FROM posts WHERE thread_id = ? AND id = ?').get(tid, str(thread.root_post_id));
    if (root?.id) return str(root.id);
  }
  const latest = db.prepare('SELECT id FROM posts WHERE thread_id = ? ORDER BY create_at DESC, seq DESC LIMIT 1').get(tid);
  return latest?.id ? str(latest.id) : (thread?.root_post_id ? str(thread.root_post_id) : null);
}
