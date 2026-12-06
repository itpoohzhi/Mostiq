// HTTP-обработчик общей ленты UX-v11 REQ-03: GET /api/v1/feed (только чтение локальной БД).
import { listGlobalFeed, GLOBAL_FEED_MAX_LIMIT } from './global-feed.js';
import { ensureMissingUsersInDb, markUnresolvedAuthors } from './mm-user-hydrate.js';
import { clampInt, fail, str } from './util.js';

export const GLOBAL_FEED_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/feed$/, name: 'globalFeed' },
];

const flag = (query, name) => ['1', 'true', 'yes'].includes(str(query.get(name)).toLowerCase());
const SAFE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
function filterIds(query, name) {
  const ids = query.getAll(name).flatMap((value) => value.split(',').map((id) => id.trim())).filter(Boolean);
  if (ids.length > 100) throw fail(400, 'TOO_MANY_FILTER_IDS', 'Слишком много идентификаторов фильтра (максимум 100)');
  if (ids.some((id) => !SAFE_ID_RE.test(id))) throw fail(400, 'INVALID_FILTER_ID', 'Некорректный идентификатор фильтра');
  return [...new Set(ids)];
}

function parseFeedQuery(query) {
  const channelType = str(query.get('channel_type'), 'all').toLowerCase();
  if (!['all', 'channels', 'dm'].includes(channelType)) throw fail(400, 'INVALID_CHANNEL_TYPE', `Недопустимый channel_type: ${channelType}`);
  const rawTs = query.get('before_ts');
  const beforeTs = rawTs === null || rawTs === '' ? null : clampInt(rawTs, 0, Number.MAX_SAFE_INTEGER, 0);
  return {
    channelIds: filterIds(query, 'channel_ids'), userIds: filterIds(query, 'user_ids'),
    excludeChannelIds: filterIds(query, 'exclude_channel_ids'), excludeUserIds: filterIds(query, 'exclude_user_ids'),
    limit: clampInt(query.get('limit') ?? 50, 1, GLOBAL_FEED_MAX_LIMIT, 50),
    beforeTs,
    beforeId: str(query.get('before_id')).trim() || null,
    teamId: str(query.get('team_id')).trim() || null,
    includeMuted: flag(query, 'include_muted'),
    channelType,
    search: str(query.get('q')),
  };
}

export function registerGlobalFeedRoutes(deps = {}) {
  const { db, dataDir, now = Date.now } = deps;
  return {
    globalFeed: async ({ query }) => {
      const opts = { ...parseFeedQuery(query), now: now() };
      let data = listGlobalFeed(db, opts);
      // Как в ленте канала: недостающие профили авторов добираем из MM один раз и перечитываем.
      const missingIds = data.items.filter((p) => p.user_id && p.hydrate_state === 'pending').map((p) => p.user_id);
      if (missingIds.length && await ensureMissingUsersInDb(db, dataDir, missingIds, { fetchImpl: deps.fetchImpl })) {
        data = listGlobalFeed(db, opts);
      }
      return { status: 200, body: markUnresolvedAuthors(data) };
    },
  };
}
