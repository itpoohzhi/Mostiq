// Политика «Нужен ответ» (REQ-01): чистый предикат V2 и совместимость с reply-state-projector.
import { num, str } from './util.js';
import { recomputeThreadReplyState } from './reply-state-projector.js';

const EXPLICIT_DONE_STATUSES = new Set(['done', 'archived', 'no_reply_needed']);
const MANUAL_PASSPORT_SOURCES = new Set(['manual_reopen', 'manual', 'user']);

export function parseEventKey(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') {
    const createAt = num(raw.create_at, 0);
    const postId = str(raw.post_id);
    return createAt > 0 || postId ? { create_at: createAt, post_id: postId } : null;
  }
  const text = str(raw).trim();
  if (!text) return null;
  if (text.startsWith('{')) {
    try {
      return parseEventKey(JSON.parse(text));
    } catch {
      return null;
    }
  }
  const idx = text.indexOf(':');
  if (idx === -1) {
    const createAt = num(text, 0);
    return createAt > 0 ? { create_at: createAt, post_id: '' } : null;
  }
  const createAt = num(text.slice(0, idx), 0);
  const postId = text.slice(idx + 1);
  return createAt > 0 || postId ? { create_at: createAt, post_id: postId } : null;
}

export function formatEventKey(key) {
  const parsed = parseEventKey(key);
  return parsed ? `${parsed.create_at}:${parsed.post_id}` : '';
}

export function compareEventKey(a, b) {
  const ka = parseEventKey(a);
  const kb = parseEventKey(b);
  if (!ka && !kb) return 0;
  if (!ka) return -1;
  if (!kb) return 1;
  if (ka.create_at !== kb.create_at) return ka.create_at < kb.create_at ? -1 : 1;
  return ka.post_id === kb.post_id ? 0 : (ka.post_id < kb.post_id ? -1 : 1);
}

export function maxEventKey(...keys) {
  let best = null;
  for (const k of keys) {
    const parsed = parseEventKey(k);
    if (parsed && (!best || compareEventKey(parsed, best) > 0)) best = parsed;
  }
  return best;
}

export function resolveExplicitStatus({ triage = null, passport = null, now = Date.now() } = {}) {
  const tStatus = str(triage?.status, 'inbox');
  if (tStatus === 'snoozed' && num(triage?.snooze_until, 0) <= now) return 'inbox';
  if (tStatus && tStatus !== 'inbox') return tStatus;
  const pStatus = str(passport?.status);
  if (pStatus === 'legacy_auto' || pStatus === 'import') return 'inbox';
  return pStatus || 'inbox';
}

function resolveManualReopen(input, answeredKey) {
  if (!input.manualReopen) return null;
  const reopenKey = parseEventKey(input.reopenKey || {
    create_at: num(input.reopenCreateAt, 0),
    post_id: str(input.reopenPostId),
  });
  if (!reopenKey) return null;
  return compareEventKey(reopenKey, answeredKey) > 0 ? reopenKey : null;
}

function resolveLegacyManual(input, answeredKey) {
  const pStatus = str(input.passportStatus ?? input.passport?.status);
  const source = str(input.manualSource ?? input.passportSource ?? input.passport?.title_source);
  if (pStatus !== 'manual_needs_reply' && pStatus !== 'needs_reply') return null;
  if (!MANUAL_PASSPORT_SOURCES.has(source)) return null;
  const manualKey = parseEventKey(input.manualKey) || {
    create_at: num(input.passport?.updated_at, 1),
    post_id: '',
  };
  return !answeredKey || compareEventKey(manualKey, answeredKey) > 0 ? manualKey : null;
}

function evaluateWithoutMyPosts(input, { Q, D, A, isDm }) {
  if (Q && compareEventKey(Q, A) > 0) {
    return {
      needsReply: true,
      code: 'mention',
      reason: input.meUsername ? `Вас упомянули (@${input.meUsername})` : 'Вас упомянули',
      triggerKey: Q,
      answeredKey: A,
    };
  }
  if (isDm && D && compareEventKey(D, A) > 0) {
    return { needsReply: true, code: 'direct', reason: 'Личное сообщение', triggerKey: D, answeredKey: A };
  }
  const manualKey = resolveLegacyManual(input, A);
  if (manualKey) {
    return { needsReply: true, code: 'manual', reason: 'Помечено вручную: нужен ответ', triggerKey: manualKey, answeredKey: A };
  }
  return { needsReply: false, code: 'none', reason: null, triggerKey: null, answeredKey: A };
}

export function computeReplyStateV2(input = {}) {
  const meId = str(input.meId);
  if (input.meUnknown === true || !meId) {
    return { needsReply: false, code: 'identity_unknown', reason: 'Не определён текущий пользователь (fail-closed)', triggerKey: null, answeredKey: null };
  }
  const now = num(input.now, Date.now());
  const triageStatus = str(input.triageStatus ?? input.triage?.status, 'inbox');
  const snoozeUntil = num(input.snoozeUntil ?? input.triage?.snooze_until, 0);
  if (triageStatus === 'snoozed' && snoozeUntil > now) {
    return { needsReply: false, code: 'snoozed', reason: null, triggerKey: null, answeredKey: parseEventKey(input.answeredEventKey) };
  }
  const M = parseEventKey(input.myLastKey ?? input.M);
  const Q = parseEventKey(input.mentionKey ?? input.Q);
  const D = parseEventKey(input.dmKey ?? input.D);
  const answeredFallback = triageStatus === 'answered' && num(input.triage?.updated_at, 0) > 0
    ? { create_at: num(input.triage.updated_at, 0), post_id: '' }
    : null;
  const A = maxEventKey(M, input.answeredEventKey ?? input.A ?? answeredFallback);
  const openReopen = resolveManualReopen(input, A);
  if (openReopen) {
    return { needsReply: true, code: 'manual', reason: 'Помечено вручную: нужен ответ', triggerKey: openReopen, answeredKey: A };
  }
  if (EXPLICIT_DONE_STATUSES.has(triageStatus)) {
    return { needsReply: false, code: triageStatus, reason: null, triggerKey: null, answeredKey: A };
  }
  if (M) {
    if (Q && compareEventKey(Q, M) > 0 && compareEventKey(Q, A) > 0) {
      return { needsReply: true, code: 'mention', reason: 'Упоминание @вы после вашего ответа', triggerKey: Q, answeredKey: A };
    }
    return { needsReply: false, code: 'replied_or_none', reason: null, triggerKey: null, answeredKey: A };
  }
  return evaluateWithoutMyPosts(input, { Q, D, A, isDm: Boolean(input.isDm) });
}

export const evaluateNeedsReplyPure = computeReplyStateV2;

export function evaluateNeedsReply(db, t, channel, {
  meId = '',
  meUsername = '',
  triage = { status: 'inbox', snooze_until: 0, updated_at: 0 },
  passport = null,
  now = Date.now(),
} = {}) {
  const res = recomputeThreadReplyState(db, t?.id, {
    meId, meUsername, triage, passport, channel, thread: t, now, persist: false,
  });
  return {
    needsReply: res.needsReply,
    code: res.code,
    reason: res.reason,
    answered_at: res.answered_at,
  };
}

export function queryNeedsReplyCandidates(db, meId, meUsername, scanLimit) {
  if (!meId) return [];
  const ftsMention = meUsername ? `"@${meUsername.toLowerCase().replace(/"/g, '')}"` : '';
  const sql = `SELECT t.* FROM threads t
    JOIN channels c ON c.id = t.channel_id
    LEFT JOIN thread_passports tp ON tp.thread_id = t.id
    LEFT JOIN triage_state ts ON ts.thread_id = t.id
    WHERE COALESCE(ts.status, 'inbox') NOT IN ('done', 'archived', 'no_reply_needed')
      AND (
        c.type = 'D'
        OR tp.status IN ('needs_reply', 'manual_needs_reply')
        OR t.mentions_count > 0
        OR EXISTS (SELECT 1 FROM posts p WHERE p.thread_id = t.id AND p.user_id IN (?, 'me'))
        ${ftsMention ? 'OR t.id IN (SELECT DISTINCT thread_id FROM posts_fts WHERE posts_fts MATCH ?)' : ''}
      )
    ORDER BY t.last_post_at DESC, t.id DESC
    LIMIT ?`;
  const args = [meId, ...(ftsMention ? [ftsMention] : []), scanLimit];
  return db.prepare(sql).all(...args);
}
