// Идемпотентный upsert каналов при потоковом импорте SQLite-снапшотов.
import { dmPeerId, userDisplayName } from './normalize.js';
import { str, lower } from './util.js';

export function upsertIngestChannels(db, { chSeen, usersMap, resolvedMe, now }) {
  const statement = db.prepare(`INSERT INTO channels(id,team_id,type,name,display_name,resolved_display_name,peer_user_id,is_muted,raw_json,updated_at)
    VALUES(?,?,?,?,?,?,?,0,'{}',?)
    ON CONFLICT(id) DO UPDATE SET
      team_id = CASE WHEN UPPER(excluded.type) IN ('D','G') THEN '' ELSE COALESCE(NULLIF(excluded.team_id, ''), channels.team_id) END,
      type=excluded.type, name=excluded.name,
      display_name=excluded.display_name, resolved_display_name=excluded.resolved_display_name,
      peer_user_id=excluded.peer_user_id, updated_at=excluded.updated_at`);
  let count = 0;

  for (const rawCh of chSeen.values()) {
    const type = str(rawCh.channel_type || rawCh.type, 'O').toUpperCase();
    const name = str(rawCh.channel_name || rawCh.name);
    const display = str(rawCh.channel_display_name || rawCh.display_name);
    const teamId = type === 'D' || type === 'G' ? '' : str(rawCh.team_id);
    let peer = null;
    let resolved = display || name || rawCh.channel_id;
    if (type === 'D') {
      peer = dmPeerId({ channel_name: name }, resolvedMe) || null;
      const peerLabel = userDisplayName(usersMap.get(peer));
      const candidate = (display && lower(display) !== 'me') ? display : peerLabel;
      resolved = candidate && lower(candidate) !== 'me' ? candidate : (peer ? `ЛС ${peer}` : 'Личные сообщения');
      if (peer && resolvedMe && peer === resolvedMe) resolved = 'Заметки (вы)';
    }
    statement.run(str(rawCh.channel_id), teamId, type, name, display, resolved, peer, now);
    count += 1;
  }
  return count;
}
