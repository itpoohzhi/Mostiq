// Роуты просмотра и размещения каналов в боковом меню.
import { markChannelViewed } from './mm-post-upsert.js';
import { favoriteChannel, moveChannelToCategory, createSidebarCategory } from './mm-sidebar.js';

export const CHANNEL_ACTION_ROUTES = ['view', 'favorite', 'category'].map((action) => ({
  method: 'POST', pattern: new RegExp(`^/api/v1/channels/([^/]+)/${action}$`), name: `channelAction_${action}`,
}));
export function registerChannelActionRoutes(deps) {
  return {
    channelAction_view: ({ params }) => {
      const result = markChannelViewed(deps.db, decodeURIComponent(params[0]));
      deps.emit?.('channels.updated', { channel_id: result.channel_id });
      return { status: 200, body: result };
    },
    channelAction_favorite: async ({ params, body = {} }) => ({ status: 200, body: await favoriteChannel(deps, {
      ...body, channelId: decodeURIComponent(params[0]), teamId: body.team_id,
    }) }),
    channelAction_category: async ({ params, body = {} }) => {
      const channelId = decodeURIComponent(params[0]);
      const opts = { ...body, channelId, teamId: body.team_id, categoryId: body.category_id };
      const result = body.display_name || body.new_category_name
        ? await createSidebarCategory(deps, { ...opts, displayName: body.display_name || body.new_category_name, channelIds: [channelId] })
        : await moveChannelToCategory(deps, opts);
      return { status: 200, body: result };
    },
  };
}
