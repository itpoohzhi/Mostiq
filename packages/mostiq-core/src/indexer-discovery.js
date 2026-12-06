// Discovery каналов: teams → channels команды (дедуп по id) → INSERT OR IGNORE в channels + курсоры idle.
import { MM_ID_RE } from './mm-allowlist.js';
import { str } from './util.js';

const isDirect = (type) => type === 'D' || type === 'G';

export function normalizeDiscoveredChannel(ch, team, meId = '') {
  const type = str(ch?.type, 'O');
  const name = str(ch?.name);
  const peer = type === 'D' ? name.split('__').find((p) => p && p !== meId) || null : null;
  return {
    id: str(ch?.id), team_id: isDirect(type) ? '' : str(ch?.team_id || team?.id), type, name,
    display_name: str(ch?.display_name), resolved_display_name: str(ch?.display_name || (isDirect(type) ? '' : name)),
    peer_user_id: peer,
  };
}

// ctx: { client, store, now }. Возвращает счётчики; ошибки наверх (цикл ставит backoff).
export async function discover(ctx) {
  const meId = await ctx.store.meUserId();
  const teams = await ctx.client.getJson('/api/v4/users/me/teams');
  const byId = new Map();
  for (const team of Array.isArray(teams) ? teams : []) {
    const teamId = str(team?.id);
    if (!MM_ID_RE.test(teamId)) continue;
    const list = await ctx.client.getJson(`/api/v4/users/me/teams/${teamId}/channels`);
    for (const ch of Array.isArray(list) ? list : []) {
      const norm = normalizeDiscoveredChannel(ch, team, meId);
      if (MM_ID_RE.test(norm.id) && !byId.has(norm.id)) byId.set(norm.id, norm);
    }
  }
  const channels = [...byId.values()];
  const added = channels.length ? await ctx.store.ensureChannels(channels, ctx.now()) : 0;
  return { teams: Array.isArray(teams) ? teams.length : 0, channels: channels.length, added };
}
