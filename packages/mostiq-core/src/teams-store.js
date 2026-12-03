// Single-Writer хранилище рабочих пространств (teams) Mattermost.
import { num, str } from './util.js';

function hasTable(db, name) {
  return db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(name) !== undefined;
}

function hasColumn(db, table, col) {
  return db.prepare('SELECT 1 AS ok FROM pragma_table_info(?) WHERE name=?').get(table, col) !== undefined;
}

function isReadOnly(db) {
  try {
    const row = db.prepare('PRAGMA query_only').get();
    if (Number(row?.query_only) === 1) return true;
  } catch { /* ignore */ }
  return false;
}

export function computeTeamMonogram(displayName, name = '') {
  const src = (str(displayName).trim() || str(name).trim() || 'MM');
  const words = src.split(/[\s_-]+/).filter(Boolean);
  if (words.length >= 2) {
    const a = Array.from(words[0])[0] || '';
    const b = Array.from(words[1])[0] || '';
    return `${a}${b}`.toUpperCase();
  }
  const chars = Array.from(src.replace(/[^A-Za-zА-Яа-яЁё0-9]/g, '') || src);
  return chars.slice(0, 2).join('').toUpperCase();
}

export function ensureTeamsSchema(db) {
  if (isReadOnly(db)) return false;
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS teams (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        display_name TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        update_at INTEGER NOT NULL DEFAULT 0,
        icon_kind TEXT NOT NULL DEFAULT 'monogram',
        icon_monogram TEXT NOT NULL DEFAULT '',
        icon_path TEXT NOT NULL DEFAULT '',
        unread_count INTEGER NOT NULL DEFAULT 0,
        unread_threads INTEGER NOT NULL DEFAULT 0,
        channels_count INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 0,
        last_synced_at INTEGER NOT NULL DEFAULT 0
      );
    `);
    if (hasTable(db, 'channels')) {
      if (!hasColumn(db, 'channels', 'team_id')) {
        db.exec("ALTER TABLE channels ADD COLUMN team_id TEXT NOT NULL DEFAULT ''");
      }
      db.exec('CREATE INDEX IF NOT EXISTS channels_team ON channels(team_id);');
    }
    return true;
  } catch (err) {
    if (/readonly/i.test(String(err?.message))) return false;
    throw err;
  }
}

export function upsertTeam(db, raw = {}, { sortOrder = 0, now = Date.now() } = {}) {
  const id = str(raw.id).trim();
  if (!id) return null;
  const name = str(raw.name).trim();
  const displayName = str(raw.display_name || raw.displayName || name || id).trim();
  const monogram = computeTeamMonogram(displayName, name);
  const ts = num(now, Date.now());
  db.prepare(`
    INSERT INTO teams(
      id, name, display_name, description, update_at,
      icon_kind, icon_monogram, icon_path, sort_order, last_synced_at
    ) VALUES(?, ?, ?, ?, ?, 'monogram', ?, '', ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE teams.name END,
      display_name = CASE WHEN excluded.display_name <> '' THEN excluded.display_name ELSE teams.display_name END,
      description = excluded.description,
      update_at = MAX(teams.update_at, excluded.update_at),
      icon_monogram = CASE WHEN excluded.icon_monogram <> '' THEN excluded.icon_monogram ELSE teams.icon_monogram END,
      sort_order = excluded.sort_order,
      last_synced_at = excluded.last_synced_at
  `).run(
    id,
    name,
    displayName,
    str(raw.description).trim(),
    num(raw.update_at ?? raw.last_team_icon_update, 0),
    monogram,
    num(sortOrder, 0),
    ts,
  );
  return { id, name, display_name: displayName, icon_kind: 'monogram', icon_monogram: monogram };
}

function queryTeamStatsMap(db) {
  const map = new Map();
  if (!hasTable(db, 'channels') || !hasColumn(db, 'channels', 'team_id')) return map;
  const hasStats = hasTable(db, 'channel_stats');
  const rows = hasStats
    ? db.prepare(`
        SELECT c.team_id AS team_id,
               COUNT(DISTINCT c.id) AS channels_count,
               COALESCE(SUM(s.unread_count), 0) AS unread_count,
               COALESCE(SUM(s.unread_threads), 0) AS unread_threads
        FROM channels c
        LEFT JOIN channel_stats s ON s.channel_id = c.id
        WHERE COALESCE(c.team_id, '') <> '' AND UPPER(COALESCE(c.type, 'O')) NOT IN ('D', 'G')
        GROUP BY c.team_id
      `).all()
    : db.prepare(`
        SELECT c.team_id AS team_id,
               COUNT(DISTINCT c.id) AS channels_count,
               COALESCE(SUM(MAX(0, t.unread_count)), 0) AS unread_count,
               COALESCE(SUM(CASE WHEN t.unread_count > 0 THEN 1 ELSE 0 END), 0) AS unread_threads
        FROM channels c
        LEFT JOIN threads t ON t.channel_id = c.id
        WHERE COALESCE(c.team_id, '') <> '' AND UPPER(COALESCE(c.type, 'O')) NOT IN ('D', 'G')
        GROUP BY c.team_id
      `).all();
  for (const r of rows) {
    map.set(str(r.team_id), {
      channels_count: num(r.channels_count, 0),
      unread_count: num(r.unread_count, 0),
      unread_threads: num(r.unread_threads, 0),
    });
  }
  return map;
}

export function listTeamsWithCounts(db) {
  const agg = queryTeamStatsMap(db);
  if (!hasTable(db, 'teams')) {
    const derived = Array.from(agg.entries()).map(([id, st], idx) => ({
      id,
      name: id,
      display_name: id,
      icon_kind: 'monogram',
      icon_monogram: computeTeamMonogram(id),
      ...st,
      sort_order: idx,
    }));
    return { teams: derived, total: derived.length };
  }
  const rows = db.prepare(`
    SELECT id, name, display_name, description, icon_kind, icon_monogram, sort_order, last_synced_at
    FROM teams
    ORDER BY sort_order ASC, LOWER(COALESCE(NULLIF(display_name, ''), name, id)) ASC, id ASC
  `).all();
  const teams = rows.map((r) => {
    const id = str(r.id);
    const st = agg.get(id) || { channels_count: 0, unread_count: 0, unread_threads: 0 };
    const displayName = str(r.display_name || r.name || id);
    return {
      id,
      name: str(r.name),
      display_name: displayName,
      description: str(r.description),
      icon_kind: str(r.icon_kind, 'monogram'),
      icon_monogram: str(r.icon_monogram) || computeTeamMonogram(displayName, r.name),
      channels_count: st.channels_count,
      unread_count: st.unread_count,
      unread_threads: st.unread_threads,
      sort_order: num(r.sort_order, 0),
      last_synced_at: num(r.last_synced_at, 0),
    };
  });
  return { teams, total: teams.length };
}
