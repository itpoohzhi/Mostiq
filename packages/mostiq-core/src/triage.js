// Triage-состояние треда: inbox / snoozed / done / archived.
import { str, num, boolInt, fail } from './util.js';

export const TRIAGE_STATUSES = ['inbox', 'snoozed', 'done', 'archived'];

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
  const status = patch.status === undefined ? current.status : str(patch.status);
  if (!TRIAGE_STATUSES.includes(status)) throw fail(400, 'BAD_TRIAGE_STATUS', `Статусы: ${TRIAGE_STATUSES.join(', ')}`);
  const snooze = patch.snooze_until === undefined ? current.snooze_until : num(patch.snooze_until);
  const pinned = patch.pinned === undefined ? current.pinned : boolInt(patch.pinned);
  db.prepare(`INSERT INTO triage_state(thread_id,status,snooze_until,pinned,updated_at) VALUES(?,?,?,?,?)
    ON CONFLICT(thread_id) DO UPDATE SET status=excluded.status, snooze_until=excluded.snooze_until,
      pinned=excluded.pinned, updated_at=excluded.updated_at`)
    .run(id, status, status === 'snoozed' ? snooze : 0, pinned, now);
  return getTriage(db, id);
}
