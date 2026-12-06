// WAL-safe запись батчей индексатора: BEGIN IMMEDIATE, посты/треды/меншены/пользователи/курсор в одной транзакции.
// Модуль принимает handle БД и `cursorApi` (DML index_channel_cursor/index_runs принадлежит indexer.js) — node:sqlite не импортируется.
import { withTransaction, getMeta, setMeta } from './db.js';
import { withBusyRetry } from './db-busy-retry.js';
import { deleteMmPost, upsertMmPostsBatch } from './mm-post-upsert.js';
import { extractPostMentions, recomputeThreadReplyState } from './reply-state-projector.js';
import { repairFts } from './fts-repair.js';
import { str, num } from './util.js';

const USER_SQL = `INSERT INTO users(id,username,first_name,last_name,display_name,nickname,is_bot) VALUES(?,?,?,?,?,?,?)
  ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name, last_name=excluded.last_name,
  display_name=excluded.display_name, nickname=excluded.nickname, is_bot=excluded.is_bot`;

export function upsertUsersBatch(db, users = []) {
  const stmt = db.prepare(USER_SQL);
  let n = 0;
  for (const u of users) {
    const id = str(u?.id).trim();
    if (!id) continue;
    const full = `${str(u.first_name)} ${str(u.last_name)}`.trim() || str(u.nickname) || str(u.username);
    stmt.run(id, str(u.username), str(u.first_name), str(u.last_name), str(u.display_name) || full, str(u.nickname), u.is_bot ? 1 : 0);
    n += 1;
  }
  return n;
}

// Посты (FTS ведут триггеры v4), удаления, меншены и reply-state. Вызывать внутри транзакции.
export function applyPostsBatch(db, { posts = [], deletedIds = [], users = [], now = Date.now() } = {}) {
  const summary = upsertMmPostsBatch(db, posts, { incrementUnread: false, now });
  const touched = new Set(summary.touched_thread_ids);
  for (const id of deletedIds) {
    const res = deleteMmPost(db, id, { now });
    if (res.deleted && res.thread_id) touched.add(res.thread_id);
  }
  if (users.length) upsertUsersBatch(db, users);
  const meId = str(getMeta(db, 'me_user_id'));
  const meUsername = meId ? str(db.prepare('SELECT username FROM users WHERE id = ?').get(meId)?.username) : '';
  if (meId) for (const post of posts) extractPostMentions(db, post, meId, meUsername);
  for (const threadId of touched) recomputeThreadReplyState(db, threadId, { meId, meUsername, now, source: 'import' });
  return { ...summary, touched_thread_ids: [...touched], deleted: deletedIds.length };
}

const maxTs = (posts) => posts.reduce((m, p) => Math.max(m, num(p.create_at), num(p.update_at)), 0);

// Хранилище для цикла индексатора. Все методы синхронные; relay-прокси (indexer-worker.js) делает их асинхронными.
export function createDbStore(db, cursorApi, { dir = '', now = Date.now } = {}) {
  const store = {
    listCursors: () => db.prepare(`SELECT c.id AS channel_id, c.team_id, c.type, COALESCE(x.phase,'idle') AS phase,
      COALESCE(x.newest_before,'') AS newest_before, COALESCE(x.next_before,'') AS next_before,
      COALESCE(x.newest_create_at,0) AS newest_create_at, COALESCE(x.newest_post_id,'') AS newest_post_id,
      COALESCE(x.oldest_create_at,0) AS oldest_create_at, COALESCE(x.last_page_hash,'') AS last_page_hash,
      COALESCE(x.stagnant_runs,0) AS stagnant_runs, COALESCE(x.pages_in_run,0) AS pages_in_run,
      COALESCE(x.retry_count,0) AS retry_count, COALESCE(x.consecutive_failures,0) AS consecutive_failures,
      COALESCE(x.next_retry_at,0) AS next_retry_at, x.incremental_since AS incremental_since,
      COALESCE(x.incremental_next_at,0) AS incremental_next_at, COALESCE(x.last_error_code,'') AS last_error_code
      FROM channels c LEFT JOIN index_channel_cursor x ON x.channel_id = c.id`).all(),
    ensureChannels: (list, at = now()) => {
      const ins = db.prepare(`INSERT OR IGNORE INTO channels(id,team_id,type,name,display_name,resolved_display_name,peer_user_id,updated_at)
        VALUES(?,?,?,?,?,?,?,?)`);
      let added = 0;
      withBusyRetry(() => withTransaction(db, () => {
        added = 0;
        for (const ch of list) {
          added += Number(ins.run(ch.id, str(ch.team_id), str(ch.type, 'O'), str(ch.name), str(ch.display_name),
            str(ch.resolved_display_name), ch.peer_user_id || null, at).changes);
        }
        cursorApi.ensureCursors(db, list, at);
      }));
      return added;
    },
    // page: { channel_id, posts(raw MM), deleted_ids, users, cursor (поля курсора | null) } → одна транзакция.
    applyPage: (page) => withBusyRetry(() => withTransaction(db, () => {
      const at = num(page.now, now());
      const res = applyPostsBatch(db, { posts: page.posts || [], deletedIds: page.deleted_ids || [], users: page.users || [], now: at });
      if (page.cursor) cursorApi.patchCursor(db, page.channel_id, page.cursor, at);
      return { inserted: res.inserted, updated: res.updated, deleted: res.deleted, newest_ts: maxTs(page.posts || []) };
    })),
    patchCursor: (channelId, fields) => withBusyRetry(() => cursorApi.patchCursor(db, channelId, fields, now())),
    resetBackoff: () => withBusyRetry(() => cursorApi.resetDegraded(db, now())),
    unknownUserIds: (limit = 100, at = now(), ttl = 6 * 3600 * 1000) => db.prepare(`SELECT u AS id FROM (
      SELECT user_id AS u FROM posts UNION SELECT peer_user_id FROM channels WHERE peer_user_id IS NOT NULL)
      WHERE u <> '' AND u NOT IN (SELECT id FROM users)
        AND u NOT IN (SELECT user_id FROM user_hydrate_miss WHERE tried_at > ?) LIMIT ?`).all(at - ttl, limit).map((r) => r.id),
    upsertUsers: (users) => withBusyRetry(() => withTransaction(db, () => upsertUsersBatch(db, users))),
    markUserMiss: (ids, at = now()) => withBusyRetry(() => withTransaction(db, () => {
      const stmt = db.prepare(`INSERT INTO user_hydrate_miss(user_id,tried_at,tries) VALUES(?,?,1)
        ON CONFLICT(user_id) DO UPDATE SET tried_at=excluded.tried_at, tries=tries+1`);
      for (const id of ids) stmt.run(id, at);
    })),
    startRun: (mode) => withBusyRetry(() => cursorApi.writeRun(db, { mode, now: now() })),
    touchRun: (id, stats) => withBusyRetry(() => cursorApi.writeRun(db, { id, now: now(), ...stats })),
    recordRun: (stats) => withBusyRetry(() => cursorApi.writeRun(db, { now: now(), finished: true, ...stats })),
    setMeta: (key, value) => withBusyRetry(() => setMeta(db, key, String(value))),
    getMeta: (key) => getMeta(db, key),
    meUserId: () => str(getMeta(db, 'me_user_id')),
    ftsRepair: (opts = {}) => repairFts(db, { dir, ...opts }),
    close: () => { try { db.close(); } catch { /* уже закрыт */ } },
  };
  return store;
}
