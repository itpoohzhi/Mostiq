// Постраничная RO-синхронизация каналов команды без привязки к транспорту.
export async function fetchTeamChannelsPaged(mmGet, teamId, opts = {}) {
  const perPage = Number.isInteger(opts.perPage) && opts.perPage > 0 ? opts.perPage : 200;
  const maxPages = Number.isInteger(opts.maxPages) && opts.maxPages > 0 ? opts.maxPages : 25;
  const byId = new Map();
  let truncated = false;

  for (let page = 0; page < maxPages; page += 1) {
    opts.assertActive?.();
    const rows = await mmGet(`/api/v4/users/me/teams/${encodeURIComponent(teamId)}/channels?page=${page}&per_page=${perPage}`);
    if (!Array.isArray(rows) || rows.length === 0) break;

    let newAdded = 0;
    for (const channel of rows) {
      const id = String(channel?.id ?? '');
      if (!id || byId.has(id)) continue;
      byId.set(id, channel);
      newAdded += 1;
    }

    if (rows.length < perPage || newAdded === 0) break;
    if (page === maxPages - 1) {
      truncated = true;
      break;
    }
  }

  return { channels: [...byId.values()], truncated };
}

export function splitChannels(channels) {
  const regular = [];
  const direct = [];
  for (const channel of Array.isArray(channels) ? channels : []) {
    const type = String(channel?.type ?? 'O').toUpperCase();
    if (type === 'D' || type === 'G') direct.push(channel);
    else regular.push(channel);
  }
  return { regular, direct };
}

export function pickPreloadChannels(channels, limit) {
  const { regular, direct } = splitChannels(channels);
  const count = Math.max(0, Math.trunc(Number(limit) || 0));
  if (count === 0) return [];
  const sortedDirect = [...direct].sort((a, b) => (Number(b?.last_post_at) || 0) - (Number(a?.last_post_at) || 0));
  // Резервируем до половины лимита под личные/групповые чаты, чтобы >=10 обычных каналов не вытесняли ЛС.
  const directReserve = Math.min(sortedDirect.length, Math.floor(count / 2));
  const regularTake = Math.min(regular.length, count - directReserve);
  const directTake = Math.min(sortedDirect.length, count - regularTake);
  const extraRegular = Math.min(regular.length - regularTake, count - regularTake - directTake);
  return [
    ...regular.slice(0, regularTake + extraRegular),
    ...sortedDirect.slice(0, directTake),
  ];
}
