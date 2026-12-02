// RO-справочник пользователей из локальной SQLite users (0 сетевых вызовов к MM).
// AD-005: без жёсткого усечения LIMIT 2000; dm_channel_id — скалярный подзапрос
// по channels (type='D', peer_user_id); resolve — JS Unicode case-fold (LOWER() не сворачивает кириллицу).
import { str } from './util.js';

const DM_SUBQUERY = "(SELECT c.id FROM channels c WHERE c.type = 'D' AND c.peer_user_id = u.id"
  + ' ORDER BY c.updated_at DESC, c.id ASC LIMIT 1)';
const DIRECTORY_SQL = 'SELECT u.id, u.username, u.display_name, u.first_name, u.last_name, u.nickname,'
  + ` ${DM_SUBQUERY} AS dm_channel_id FROM users u ORDER BY u.updated_at DESC, u.id ASC`;

const fold = (v) => str(v).trim().toLocaleLowerCase('ru-RU');

function mapDirectoryUser(u) {
  return {
    id: str(u.id),
    username: str(u.username),
    display_name: str(u.display_name),
    first_name: str(u.first_name),
    last_name: str(u.last_name),
    nickname: str(u.nickname),
    dm_channel_id: u.dm_channel_id ? str(u.dm_channel_id) : null,
  };
}

/** Полный локальный справочник; LIMIT применяется только при явно переданном limit > 0. */
export function listUsersDirectory(db, { limit = null } = {}) {
  const explicit = limit === null || limit === undefined ? 0 : Math.trunc(Number(limit));
  const sql = Number.isFinite(explicit) && explicit > 0 ? `${DIRECTORY_SQL} LIMIT ?` : DIRECTORY_SQL;
  const rows = Number.isFinite(explicit) && explicit > 0
    ? db.prepare(sql).all(explicit)
    : db.prepare(sql).all();
  const users = rows.map(mapDirectoryUser);
  return { users, total: users.length };
}

/** Локальный lookup по @токену: точное username, затем display_name/Имя Фамилия/nickname (все омонимы). */
export function resolveUsersByMention(db, q, { limit = null } = {}) {
  const token = fold(str(q).replace(/^@+/, ''));
  if (!token) return { users: [], total: 0 };
  const { users } = listUsersDirectory(db);
  const matches = (u) => {
    if (fold(u.username) === token) return true;
    const full = fold(`${u.first_name} ${u.last_name}`);
    return [fold(u.display_name), full, fold(u.nickname)].some((v) => v !== '' && v === token);
  };
  let found = users.filter((u) => fold(u.username) === token);
  if (!found.length) found = users.filter(matches);
  found.sort((a, b) => (a.username < b.username ? -1 : a.username > b.username ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const explicit = limit === null || limit === undefined ? 0 : Math.trunc(Number(limit));
  if (Number.isFinite(explicit) && explicit > 0) found = found.slice(0, explicit);
  return { users: found, total: found.length };
}