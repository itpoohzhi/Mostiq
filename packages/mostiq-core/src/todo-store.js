// Хранилище ToDo (UX-v21 REQ-05): посты и треды, dual-write в triage_state.pinned.
import { withTransaction } from './db.js';
import { applyTodoSchema } from './schema-todo.js';
import { userDisplayName } from './normalize.js';
import { resolveChannelDisplay } from './passport-auto.js';
import { resolvePostActor } from './reply-meta.js';
import { safeAuthorLabel } from './author-label.js';
import { str, num, preview, fail, newId } from './util.js';

const MAX_NOTE_LEN = 500;
const STATUSES = new Set(['open', 'done', 'all']);
const ensSet = new WeakSet();

function ensureTodoSchema(db) {
  if (ensSet.has(db)) return;
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='todo_items'").get();
  if (!has) applyTodoSchema(db);
  ensSet.add(db);
}

const openCount = (db) => num(db.prepare('SELECT COUNT(*) AS n FROM todo_items WHERE done_at IS NULL').get()?.n);

function syncPinned(db, threadId, pinned, now) {
  db.prepare(`
    INSERT INTO triage_state (thread_id, status, snooze_until, pinned, updated_at)
    VALUES (?, 'inbox', 0, ?, ?)
    ON CONFLICT(thread_id) DO UPDATE SET pinned = excluded.pinned, updated_at = excluded.updated_at
  `).run(threadId, pinned ? 1 : 0, now);
}

function resolveAuthor(post, user) {
  const userLabel = user ? safeAuthorLabel(userDisplayName(user)) : '';
  return safeAuthorLabel(resolvePostActor(post, userLabel)) || '';
}

function hydrateRow(db, row) {
  const thread = db.prepare('SELECT * FROM threads WHERE id = ?').get(row.thread_id);
  const passport = db.prepare('SELECT title FROM thread_passports WHERE thread_id = ?').get(row.thread_id);
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(row.channel_id);
  const targetPostId = row.kind === 'post' ? row.post_id : (str(thread?.root_post_id) || row.thread_id);
  const post = targetPostId ? db.prepare('SELECT * FROM posts WHERE id = ?').get(targetPostId) : null;
  const user = post?.user_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(post.user_id) : null;
  const channelLabel = resolveChannelDisplay(db, channel, '') || str(channel?.resolved_display_name || channel?.display_name || channel?.name || row.channel_id);
  const title = str(passport?.title) || str(thread?.title) || preview(post?.message, 80) || row.thread_id;
  const isReply = row.kind === 'post' && Boolean(post && post.id !== row.thread_id);
  return {
    id: row.id,
    kind: row.kind,
    channel_id: row.channel_id,
    channel_display_name: channelLabel,
    thread_id: row.thread_id,
    post_id: row.post_id || null,
    title,
    author: resolveAuthor(post, user),
    preview: preview(post?.message || title, 160),
    is_reply: isReply,
    note: row.note ?? null,
    source: row.source,
    created_at: num(row.created_at),
    done_at: row.done_at == null ? null : num(row.done_at),
  };
}

/** Список задач ToDo с гидратацией автора, превью (<=160) и названия канала. */
export function listTodos(db, { status = 'open' } = {}) {
  ensureTodoSchema(db);
  const st = str(status, 'open').toLowerCase();
  if (!STATUSES.has(st)) throw fail(400, 'BAD_TODO_STATUS', `Допустимые статусы: ${[...STATUSES].join(', ')}`);
  const where = st === 'open' ? 'WHERE done_at IS NULL' : st === 'done' ? 'WHERE done_at IS NOT NULL' : '';
  const rows = db.prepare(`SELECT * FROM todo_items ${where} ORDER BY COALESCE(done_at, 0) ASC, created_at DESC`).all();
  return { items: rows.map((r) => hydrateRow(db, r)), open_count: openCount(db) };
}

function validateNote(note) {
  if (note === undefined || note === null) return null;
  if (typeof note !== 'string') throw fail(400, 'INVALID_TODO_NOTE', 'note должен быть строкой');
  if (note.length > MAX_NOTE_LEN) throw fail(400, 'TODO_NOTE_TOO_LONG', `note длиннее ${MAX_NOTE_LEN} символов`);
  return note;
}

/** Создаёт ToDo по посту или треду (идемпотентно; для thread dual-write в triage_state.pinned). */
export function addTodo(db, payload = {}, { now = Date.now() } = {}) {
  ensureTodoSchema(db);
  const kind = str(payload?.kind || (payload?.post_id ? 'post' : 'thread'));
  if (kind !== 'post' && kind !== 'thread') throw fail(400, 'INVALID_TODO_KIND', 'kind должен быть post или thread');
  const note = validateNote(payload?.note);
  let channelId = '';
  let threadId = '';
  let postId = null;

  if (kind === 'post') {
    const pid = str(payload?.post_id ?? payload?.postId).trim();
    if (!pid) throw fail(400, 'POST_ID_REQUIRED', 'Нужен post_id');
    const post = db.prepare('SELECT id, thread_id, channel_id FROM posts WHERE id = ?').get(pid);
    if (!post) throw fail(404, 'POST_NOT_FOUND', `Пост ${pid} не найден`);
    channelId = str(post.channel_id);
    threadId = str(post.thread_id || post.id);
    postId = post.id;
  } else {
    const tid = str(payload?.thread_id ?? payload?.threadId).trim();
    if (!tid) throw fail(400, 'THREAD_ID_REQUIRED', 'Нужен thread_id');
    const thread = db.prepare('SELECT id, channel_id FROM threads WHERE id = ?').get(tid);
    if (!thread) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${tid} не найден`);
    channelId = str(thread.channel_id);
    threadId = thread.id;
  }

  return withTransaction(db, () => {
    const existing = db.prepare("SELECT * FROM todo_items WHERE thread_id = ? AND IFNULL(post_id, '') = ? AND done_at IS NULL")
      .get(threadId, postId || '');
    if (existing) {
      if (kind === 'thread') syncPinned(db, threadId, true, now);
      return { item: hydrateRow(db, existing), created: false, open_count: openCount(db) };
    }
    const id = newId('todo');
    db.prepare(`INSERT INTO todo_items (id, kind, channel_id, thread_id, post_id, note, source, created_at, done_at)
      VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, NULL)`).run(id, kind, channelId, threadId, postId, note, num(now, Date.now()));
    if (kind === 'thread') syncPinned(db, threadId, true, num(now, Date.now()));
    const created = db.prepare('SELECT * FROM todo_items WHERE id = ?').get(id);
    return { item: hydrateRow(db, created), created: true, open_count: openCount(db) };
  });
}

/** Обновляет статус done или заметку ToDo; для thread синхронизирует triage_state.pinned. */
export function updateTodo(db, id, patch = {}, { now = Date.now() } = {}) {
  ensureTodoSchema(db);
  const tid = str(id).trim();
  if (!tid) throw fail(400, 'TODO_ID_REQUIRED', 'Нужен id');
  const note = Object.hasOwn(patch || {}, 'note') ? validateNote(patch.note) : undefined;
  const hasDone = Object.hasOwn(patch || {}, 'done');
  if (hasDone && typeof patch.done !== 'boolean') throw fail(400, 'INVALID_TODO_DONE', 'done должен быть boolean');
  const ts = num(now, Date.now());

  return withTransaction(db, () => {
    const row = db.prepare('SELECT * FROM todo_items WHERE id = ?').get(tid);
    if (!row) throw fail(404, 'TODO_NOT_FOUND', `ToDo ${tid} не найден`);
    const nextDoneAt = hasDone ? (patch.done ? ts : null) : row.done_at;
    const nextNote = note !== undefined ? note : row.note;
    if (hasDone && !patch.done) {
      const clash = db.prepare("SELECT id FROM todo_items WHERE thread_id = ? AND IFNULL(post_id, '') = ? AND done_at IS NULL AND id <> ?")
        .get(row.thread_id, row.post_id || '', tid);
      if (clash) throw fail(409, 'TODO_ALREADY_OPEN', 'Открытая задача для этой цели уже существует');
    }
    db.prepare('UPDATE todo_items SET done_at = ?, note = ? WHERE id = ?').run(nextDoneAt, nextNote, tid);
    if (row.kind === 'thread' && hasDone) {
      syncPinned(db, row.thread_id, !patch.done, ts);
    }
    const updated = db.prepare('SELECT * FROM todo_items WHERE id = ?').get(tid);
    return { item: hydrateRow(db, updated), open_count: openCount(db) };
  });
}

/** Удаляет ToDo; для thread снимает triage_state.pinned при отсутствии других открытых ToDo. */
export function deleteTodo(db, id, { now = Date.now() } = {}) {
  ensureTodoSchema(db);
  const tid = str(id).trim();
  if (!tid) throw fail(400, 'TODO_ID_REQUIRED', 'Нужен id');
  const ts = num(now, Date.now());
  return withTransaction(db, () => {
    const row = db.prepare('SELECT * FROM todo_items WHERE id = ?').get(tid);
    if (!row) throw fail(404, 'TODO_NOT_FOUND', `ToDo ${tid} не найден`);
    db.prepare('DELETE FROM todo_items WHERE id = ?').run(tid);
    if (row.kind === 'thread') {
      const other = db.prepare('SELECT 1 FROM todo_items WHERE thread_id = ? AND done_at IS NULL LIMIT 1').get(row.thread_id);
      if (!other) syncPinned(db, row.thread_id, false, ts);
    }
    return { deleted: true, id: tid, open_count: openCount(db) };
  });
}
