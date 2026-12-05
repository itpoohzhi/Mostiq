// Изменения бокового меню: удалённая запись только после HMAC, локальная — после успеха MM.
import { randomUUID } from 'node:crypto';
import { withTransaction } from './db.js';
import { getMmSession, assertSafeMmUrl } from './mm-session.js';
import { readMeUserId } from './identity.js';
import { readSecretFile } from './secret-store.js';
import { assertConfirmedMmWrite } from './mm-ro.js';
import { fail, parseJson, str } from './util.js';

const safeId = (id) => {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) throw fail(400, 'INVALID_SIDEBAR_ID', 'Некорректный идентификатор');
  return id;
};
const idsOf = (cat) => parseJson(cat?.channel_ids_json, []);
const categories = (db, teamId) => db.prepare('SELECT * FROM channel_categories WHERE team_id = ? ORDER BY sort_order, id').all(teamId);
function save(db, cat) {
  db.prepare(`INSERT INTO channel_categories(id, team_id, display_name, type, sort_order, collapsed, channel_ids_json, updated_at)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET channel_ids_json=excluded.channel_ids_json, updated_at=excluded.updated_at`)
    .run(cat.id, cat.team_id, cat.display_name, cat.type, cat.sort_order || 0, cat.collapsed || 0, JSON.stringify(cat.channel_ids), Date.now());
}
async function write(deps, opts, method, path, body) {
  const session = deps.dataDir ? getMmSession(deps.db, deps.dataDir) : { has_session: false };
  if (!session.has_session) return null;
  const origin = assertSafeMmUrl(session.mm_url);
  assertConfirmedMmWrite(`${origin}${path}`, { ...opts, method, scope: 'sidebar', allowedOrigin: origin });
  const res = await (deps.fetchImpl || globalThis.fetch)(`${origin}${path}`, {
    method, redirect: 'error', headers: { authorization: `Bearer ${readSecretFile(deps.dataDir, 'mm-session-token')}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res?.ok) throw fail(502, 'MM_SIDEBAR_HTTP_ERROR', `Mattermost HTTP ${res?.status ?? 'ERR'}`);
  return res.json();
}
function channel(db, channelId) {
  const row = db.prepare('SELECT * FROM channels WHERE id = ?').get(safeId(channelId));
  if (!row) throw fail(404, 'CHANNEL_NOT_FOUND', 'Канал не найден');
  return row;
}
export async function favoriteChannel(deps, opts = {}) {
  const { channelId, favorite } = opts, ch = channel(deps.db, channelId);
  if (typeof favorite !== 'boolean') throw fail(400, 'INVALID_FAVORITE', 'Нужен флаг favorite');
  const teamId = str(opts.teamId || ch.team_id), rows = categories(deps.db, teamId);
  const cat = rows.find((r) => r.type === 'favorites') || { id: `favorites_${teamId || 'local'}`, team_id: teamId, display_name: 'Избранное', type: 'favorites' };
  await write(deps, opts, 'POST', '/api/v4/users/me/preferences', [{ user_id: readMeUserId(deps.db), category: 'favorite_channel', name: channelId, value: String(favorite) }]);
  withTransaction(deps.db, () => {
    if (favorite) for (const row of rows.filter((r) => r.id !== cat.id && idsOf(r).includes(channelId))) {
      save(deps.db, { ...row, channel_ids: idsOf(row).filter((id) => id !== channelId) });
    }
    save(deps.db, { ...cat, channel_ids: [...new Set([...idsOf(cat).filter((id) => id !== channelId), ...(favorite ? [channelId] : [])])] });
    if (!favorite && !rows.some((r) => r.id !== cat.id && idsOf(r).includes(channelId))) {
      const type = ['D', 'G'].includes(ch.type) ? 'direct_messages' : 'channels';
      const fallback = rows.find((r) => r.type === type) || { id: `${type}_${teamId || 'local'}`, team_id: teamId, display_name: type, type };
      save(deps.db, { ...fallback, channel_ids: [...new Set([...idsOf(fallback), channelId])] });
    }
  });
  deps.emit?.('channels.updated', { channel_id: channelId });
  return { ok: true, channel_id: channelId, favorite };
}
export async function moveChannelToCategory(deps, opts = {}) {
  const { channelId, categoryId } = opts, ch = channel(deps.db, channelId), teamId = str(opts.teamId || ch.team_id);
  const rows = categories(deps.db, teamId);
  let target = rows.find((r) => r.id === categoryId || r.type === categoryId);
  if (!target && ['favorites', 'direct_messages', 'channels'].includes(categoryId)) {
    target = { id: `${categoryId}_${teamId || 'local'}`, team_id: teamId, display_name: categoryId, type: categoryId };
    rows.push(target);
  }
  if (!target) throw fail(404, 'CATEGORY_NOT_FOUND', 'Категория не найдена');
  const changed = rows.filter((r) => r.id === target.id || idsOf(r).includes(channelId)).map((r) => ({
    ...r, channel_ids: [...idsOf(r).filter((id) => id !== channelId), ...(r.id === target.id ? [channelId] : [])],
  }));
  await write(deps, opts, 'PUT', `/api/v4/users/me/teams/${safeId(teamId || 'local')}/channels/categories`, changed);
  withTransaction(deps.db, () => changed.forEach((cat) => save(deps.db, cat)));
  deps.emit?.('channels.updated', { channel_id: channelId });
  return { ok: true, channel_id: channelId, category_id: target.id };
}
export async function createSidebarCategory(deps, opts = {}) {
  const displayName = str(opts.displayName).trim();
  if (!displayName) throw fail(400, 'INVALID_CATEGORY_NAME', 'Нужно название категории');
  const channelIds = [...new Set(opts.channelIds || [])];
  channelIds.forEach((id) => channel(deps.db, id));
  const teamId = str(opts.teamId || (channelIds[0] && channel(deps.db, channelIds[0]).team_id));
  const cat = { id: randomUUID(), team_id: teamId, display_name: displayName, type: 'custom', channel_ids: channelIds };
  const remote = await write(deps, opts, 'POST', `/api/v4/users/me/teams/${safeId(teamId || 'local')}/channels/categories`, cat);
  if (remote?.id) cat.id = safeId(remote.id);
  withTransaction(deps.db, () => {
    for (const row of categories(deps.db, teamId)) save(deps.db, { ...row, channel_ids: idsOf(row).filter((id) => !channelIds.includes(id)) });
    save(deps.db, cat);
  });
  channelIds.forEach((id) => deps.emit?.('channels.updated', { channel_id: id }));
  return { ok: true, category_id: cat.id, category: cat };
}
