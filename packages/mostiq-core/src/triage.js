// Triage-состояние треда: inbox / answered / no_reply_needed / snoozed / done / archived.
import { str, num, boolInt, fail } from './util.js';
import { applyManualReplyAction } from './reply-state-projector.js';

export const TRIAGE_STATUSES = ['inbox', 'answered', 'no_reply_needed', 'snoozed', 'done', 'archived'];

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

function readReplyMeta(db, threadId) {
  if (!hasTable(db, 'thread_reply_state')) return null;
  return db.prepare('SELECT answered_at, manual_reopen, revision FROM thread_reply_state WHERE thread_id = ?').get(threadId);
}

export function getTriage(db, threadId) {
  const id = str(threadId);
  const row = db.prepare('SELECT * FROM triage_state WHERE thread_id = ?').get(id);
  const reply = readReplyMeta(db, id);
  const rev = reply ? num(reply.revision, 1) : 0;
  return {
    thread_id: row ? row.thread_id : id,
    status: row ? str(row.status, 'inbox') : 'inbox',
    snooze_until: row ? num(row.snooze_until) : 0,
    pinned: row ? num(row.pinned) : 0,
    updated_at: row ? num(row.updated_at) : 0,
    answered_at: reply ? num(reply.answered_at) : 0,
    manual_reopen: reply ? num(reply.manual_reopen) : 0,
    reply_revision: rev,
    revision: rev,
  };
}

function resolveActionStatus(action) {
  if (action === 'done') return 'done';
  if (action === 'answer' || action === 'answered' || action === 'replied') return 'answered';
  if (action === 'no_reply_needed' || action === 'no_reply' || action === 'skip_reply') return 'no_reply_needed';
  if (action === 'snooze' || action === 'snoozed') return 'snoozed';
  if (action === 'archive' || action === 'archived') return 'archived';
  if (action === 'unsnooze' || action === 'inbox' || action === 'reopen' || action === 'needs_reply') return 'inbox';
  return undefined;
}

export function setTriage(db, threadId, patch = {}, opts = {}) {
  const id = str(threadId);
  if (!id) throw fail(400, 'MISSING_THREAD', 'Нужен thread_id');
  const now = num(opts.now, Date.now());
  const expectedRevision = patch.expected_revision ?? patch.expectedRevision ?? opts.expected_revision ?? opts.expectedRevision;
  const current = getTriage(db, id);
  const action = str(patch.action);
  const isManualAnswer = action === 'answer' || action === 'answered' || action === 'replied';
  const isManualReopen = action === 'reopen' || action === 'needs_reply';
  if (!isManualAnswer && !isManualReopen && expectedRevision !== undefined && expectedRevision !== null) {
    if (num(expectedRevision, -1) !== current.reply_revision) {
      throw fail(409, 'REVISION_CONFLICT', `Конфликт ревизии: ожидалась ${expectedRevision}, текущая ${current.reply_revision}`);
    }
  }
  const actionStatus = resolveActionStatus(action);
  const status = patch.status !== undefined ? str(patch.status) : (actionStatus ?? current.status);
  if (!TRIAGE_STATUSES.includes(status)) throw fail(400, 'BAD_TRIAGE_STATUS', `Статусы: ${TRIAGE_STATUSES.join(', ')}`);
  if ((isManualAnswer || isManualReopen) && hasTable(db, 'thread_reply_state')) {
    applyManualReplyAction(db, id, isManualAnswer ? 'answer' : 'reopen', {
      now,
      expectedRevision: expectedRevision === null ? undefined : expectedRevision,
    });
  }
  const snooze = patch.snooze_until !== undefined
    ? num(patch.snooze_until)
    : (status === 'snoozed' ? (current.snooze_until > now ? current.snooze_until : now + 4 * 3600 * 1000) : current.snooze_until);
  const pinned = patch.pinned !== undefined
    ? boolInt(patch.pinned)
    : (action === 'pin' ? 1 : action === 'unpin' ? 0 : current.pinned);
  db.prepare(`INSERT INTO triage_state(thread_id,status,snooze_until,pinned,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(thread_id) DO UPDATE SET status=excluded.status, snooze_until=excluded.snooze_until,
      pinned=excluded.pinned, updated_at=excluded.updated_at`)
    .run(id, status, status === 'snoozed' ? snooze : 0, pinned, now);
  return getTriage(db, id);
}
