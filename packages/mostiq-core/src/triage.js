// Triage-состояние треда: inbox / answered / no_reply_needed / snoozed / done / archived.
import { str, num, boolInt, fail } from './util.js';

export const TRIAGE_STATUSES = ['inbox', 'answered', 'no_reply_needed', 'snoozed', 'done', 'archived'];

export function getTriage(db, threadId) {
  const row = db.prepare('SELECT * FROM triage_state WHERE thread_id = ?').get(str(threadId));
  if (!row) return { thread_id: str(threadId), status: 'inbox', snooze_until: 0, pinned: 0, updated_at: 0 };
  return {
    thread_id: row.thread_id, status: str(row.status, 'inbox'), snooze_until: num(row.snooze_until),
    pinned: num(row.pinned), updated_at: num(row.updated_at),
  };
}

export function setTriage(db, threadId, patch = {}, { now = Date.now() } = {}) {
  const id = str(threadId);
  if (!id) throw fail(400, 'MISSING_THREAD', 'Нужен thread_id');
  const current = getTriage(db, id);
  const action = str(patch.action);
  const actionStatus = action === 'done' ? 'done'
    : (action === 'answered' || action === 'replied') ? 'answered'
    : (action === 'no_reply_needed' || action === 'no_reply' || action === 'skip_reply') ? 'no_reply_needed'
    : (action === 'snooze' || action === 'snoozed') ? 'snoozed'
    : (action === 'archive' || action === 'archived') ? 'archived'
    : (action === 'inbox' || action === 'reopen' || action === 'needs_reply') ? 'inbox'
    : undefined;
  const status = patch.status !== undefined ? str(patch.status) : (actionStatus ?? current.status);
  if (!TRIAGE_STATUSES.includes(status)) throw fail(400, 'BAD_TRIAGE_STATUS', `Статусы: ${TRIAGE_STATUSES.join(', ')}`);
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
