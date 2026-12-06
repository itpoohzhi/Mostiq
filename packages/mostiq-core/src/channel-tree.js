import { pinsJoin, PIN_SELECT, PIN_ORDER } from './pins-store.js';
// Построение списка каналов и дерева категорий за O(channels) без N+1 (с RO fallback для старых БД).
import { ensureChannelNotifyColumns } from './notification-settings.js';
import { readMeUserId } from './identity.js';
import { resolveChannelDisplay } from './passport-auto.js';
import { sortChannelsAlphabetically } from './channel-sort.js';
import { str, num, clampInt, parseJson } from './util.js';

function hasTable(db, name) {
  const row = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name);
  return row !== undefined;
}

function hasColumn(db, table, col) {
  const row = db.prepare('SELECT 1 AS ok FROM pragma_table_info(?) WHERE name=?').get(table, col);
  return row !== undefined;
}

function buildDerivedCategories(channels) {
  const dm = [];
  const priv = [];
  const pub = [];
  for (const ch of channels) {
    const t = str(ch.type, 'O').toUpperCase();
    if (t === 'D' || t === 'G') dm.push(ch.id);
    else if (t === 'P') priv.push(ch.id);
    else pub.push(ch.id);
  }
  const defs = [
    { id: 'cat:direct', display_name: 'Личные сообщения', type: 'direct_messages', sort_order: 0, channel_ids: dm },
    { id: 'cat:private', display_name: 'Приватные каналы', type: 'private', sort_order: 1, channel_ids: priv },
    { id: 'cat:public', display_name: 'Публичные каналы', type: 'public', sort_order: 2, channel_ids: pub },
  ];
  return defs.filter((c) => c.channel_ids.length > 0).map((c) => ({ ...c, collapsed: false }));
}

function loadStoredCategories(db, channelIdsSet, teamFilter = '') {
  if (!hasTable(db, 'channel_categories')) return [];
  const rows = teamFilter
    ? db.prepare("SELECT id, team_id, display_name, type, sort_order, collapsed, channel_ids_json FROM channel_categories WHERE team_id = ? OR team_id = '' ORDER BY sort_order ASC, id ASC").all(teamFilter)
    : db.prepare('SELECT id, team_id, display_name, type, sort_order, collapsed, channel_ids_json FROM channel_categories ORDER BY sort_order ASC, id ASC').all();
  if (!rows.length) return [];
  const assigned = new Set();
  const out = [];
  for (const r of rows) {
    const rawIds = parseJson(r.channel_ids_json, []);
    const ids = Array.isArray(rawIds) ? rawIds.filter((id) => typeof id === 'string' && channelIdsSet.has(id) && !assigned.has(id)) : [];
    for (const id of ids) assigned.add(id);
    if (!ids.length) continue;
    out.push({
      id: str(r.id),
      team_id: str(r.team_id),
      display_name: str(r.display_name) || 'Категория',
      type: str(r.type, 'custom'),
      sort_order: num(r.sort_order, 0),
      collapsed: Boolean(r.collapsed),
      channel_ids: ids,
    });
  }
  const leftovers = [];
  for (const id of channelIdsSet) if (!assigned.has(id)) leftovers.push(id);
  if (leftovers.length) {
    out.push({ id: teamFilter ? `cat:other:${teamFilter}` : 'cat:other', team_id: teamFilter, display_name: 'Прочие каналы', type: 'channels', sort_order: out.length, collapsed: false, channel_ids: leftovers });
  }
  return out;
}

export function listChannelsWithTree(db, { limit = 500, teamId = '' } = {}) {
  const max = clampInt(limit, 1, 2000, 500);
  const teamFilter = str(teamId).trim();
  // На RO-архиве ensureChannelNotifyColumns может попытаться выполнить ALTER -> пропускаем при readonly.
  let canUseNotifyCols = hasColumn(db, 'channels', 'notify_enabled');
  if (!canUseNotifyCols) {
    try {
      ensureChannelNotifyColumns(db);
      canUseNotifyCols = true;
    } catch { /* legacy read-only БД без колонок уведомлений */ }
  }

  const useStatsTable = hasTable(db, 'channel_stats');
  const notifySelect = canUseNotifyCols
    ? 'c.notify_enabled, c.sound_enabled, c.is_alert,'
    : '1 AS notify_enabled, 0 AS sound_enabled, 0 AS is_alert,';
  const muteCol = hasColumn(db, 'channels', 'is_muted') ? 'c.is_muted' : '0 AS is_muted';
  const resolvedCol = hasColumn(db, 'channels', 'resolved_display_name') ? 'c.resolved_display_name' : 'NULL AS resolved_display_name';
  const hasTeamCol = hasColumn(db, 'channels', 'team_id');
  const teamCol = hasTeamCol ? 'c.team_id' : "'' AS team_id";
  const whereClause = teamFilter && hasTeamCol ? "WHERE (c.team_id = ? OR UPPER(COALESCE(c.type, 'O')) IN ('D', 'G'))" : '';
  const sqlArgs = teamFilter && hasTeamCol ? [teamFilter, max + 1] : [max + 1];

  const rows = useStatsTable
    ? db.prepare(`SELECT c.id, ${teamCol}, c.type, c.name, c.display_name, ${resolvedCol}, ${muteCol},
          ${notifySelect} ${PIN_SELECT},
          COALESCE(s.threads_count, 0) AS threads_count,
          COALESCE(s.unread_threads, 0) AS unread_threads,
          COALESCE(s.unread_count, 0) AS unread_count,
          COALESCE(s.last_post_at, 0) AS last_post_at
        FROM channels c${pinsJoin(db, 'channel', 'c.id')}
        LEFT JOIN channel_stats s ON s.channel_id = c.id
        ${whereClause}
        ORDER BY ${PIN_ORDER}, last_post_at DESC, c.id ASC LIMIT ?`).all(...sqlArgs)
    : db.prepare(`SELECT c.id, ${teamCol}, c.type, c.name, c.display_name, ${resolvedCol}, ${muteCol},
          ${notifySelect} ${PIN_SELECT},
          COUNT(t.id) AS threads_count,
          COALESCE(SUM(CASE WHEN t.unread_count > 0 THEN 1 ELSE 0 END), 0) AS unread_threads,
          COALESCE(SUM(t.unread_count), 0) AS unread_count,
          COALESCE(MAX(t.last_post_at), 0) AS last_post_at
        FROM channels c${pinsJoin(db, 'channel', 'c.id')} LEFT JOIN threads t ON t.channel_id = c.id
        ${whereClause}
        GROUP BY c.id ORDER BY ${PIN_ORDER}, last_post_at DESC, c.id ASC LIMIT ?`).all(...sqlArgs);

  const meId = hasTable(db, 'app_settings') ? str(readMeUserId(db)) : '';
  const allMapped = rows.map((r) => ({
    id: r.id, ui_pinned: Boolean(r.ui_pinned), ui_pinned_at: r.ui_pinned_at ?? null,
    team_id: str(r.team_id),
    type: str(r.type),
    name: str(r.name),
    display_name: resolveChannelDisplay(db, r, meId) || str(r.id),
    is_muted: num(r.is_muted, 0),
    notify_enabled: num(r.notify_enabled, 1),
    sound_enabled: num(r.sound_enabled, 0),
    is_alert: num(r.is_alert, 0),
    threads_count: num(r.threads_count, 0),
    unread_threads: num(r.unread_threads, 0),
    unread_count: num(r.unread_count, 0),
    last_post_at: num(r.last_post_at, 0),
  }));

  const channels = sortChannelsAlphabetically(allMapped);
  const visibleChannels = channels.slice(0, max);
  const storedCats = loadStoredCategories(db, new Set(visibleChannels.map((c) => c.id)), teamFilter);
  const categories = storedCats.length ? storedCats : buildDerivedCategories(visibleChannels);
  const byId = new Map(visibleChannels.map((channel) => [channel.id, channel]));
  const sortedCategories = categories.map((category) => ({
    ...category,
    channel_ids: sortChannelsAlphabetically(category.channel_ids.map((id) => byId.get(id)).filter(Boolean)).map((channel) => channel.id),
  }));
  return {
    channels: visibleChannels,
    total: channels.length,
    categories: sortedCategories,
    categories_source: storedCats.length ? 'mm_ro' : 'derived',
    meta: { truncated: rows.length > max, total: allMapped.length },
  };
}

export function matchChannelTeam(db, channelId, teamId) {
  const tf = str(teamId).trim();
  if (!tf || !hasColumn(db, 'channels', 'team_id')) return true;
  const ch = db.prepare('SELECT team_id, type FROM channels WHERE id = ?').get(channelId);
  if (!ch) return false;
  const typ = str(ch.type).toUpperCase();
  return typ === 'D' || typ === 'G' || str(ch.team_id) === tf;
}

export function teamThreadJoin(db, teamId, alias = 't') {
  const tf = str(teamId).trim();
  if (!tf || !hasColumn(db, 'channels', 'team_id')) return { joinSql: '', whereSql: '', args: [] };
  return {
    joinSql: ` JOIN channels __tch ON __tch.id = ${alias}.channel_id`,
    whereSql: " AND (__tch.team_id = ? OR UPPER(COALESCE(__tch.type, 'O')) IN ('D', 'G'))",
    args: [tf],
  };
}
