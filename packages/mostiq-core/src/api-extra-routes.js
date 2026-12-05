// Аддитивные UX v7 handlers: топ реакций и окно ленты вокруг сообщения.
import { listChannelPosts } from './channel-feed.js';
import { CHANNEL_ACTION_ROUTES, registerChannelActionRoutes } from './api-channel-actions.js';
import { readMeUserId } from './identity.js';
import { listTopReactions } from './reactions-store.js';
import { clampInt, num, str } from './util.js';

export const UX_V7_ROUTES = [
  ...CHANNEL_ACTION_ROUTES,
  { method: 'GET', pattern: /^\/api\/v1\/reactions\/top$/, name: 'reactionsTop' },
];

const ok = (body) => ({ status: 200, body });

export function registerUxV7Routes(deps) {
  const { db } = deps;
  return {
    ...registerChannelActionRoutes(deps),
    reactionsTop: ({ query }) => {
      const meUserId = str(readMeUserId(db)).trim();
      const result = listTopReactions(db, {
        userId: meUserId,
        limit: clampInt(query.get('limit') ?? 8, 1, 100, 8),
      });
      return ok({ items: result.items, me_user_id: meUserId, source: result.source });
    },
    channelPosts: ({ params, query }) => ok(listChannelPosts(db, params[0], {
      limit: clampInt(query.get('limit') ?? 50, 1, 200, 50),
      before: num(query.get('before'), 0),
      after: num(query.get('after'), 0),
      aroundPostId: str(query.get('around_post_id')).trim(),
    })),
  };
}
