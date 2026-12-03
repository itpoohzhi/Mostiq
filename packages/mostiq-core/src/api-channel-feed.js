// HTTP-обработчики ленты канала (REQ-11), настроек уведомлений треда (REQ-01) и реакций (REQ-07).
import { listChannelPosts, resolvePostContext } from './channel-feed.js';
import { readMeUserId } from './identity.js';
import { prepareMmReaction, executeMmReaction } from './mm-reactions.js';
import { getMmSendConsentStore, sendMmMessage } from './mm-send.js';
import { getPostReactions } from './reactions-store.js';
import { updateThreadNotifications } from './thread-notify-overrides.js';
import { clampInt, num, str } from './util.js';

export const CHANNEL_FEED_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/channels\/([^/]+)\/posts$/, name: 'channelPosts' },
  { method: 'POST', pattern: /^\/api\/v1\/channels\/([^/]+)\/send$/, name: 'channelSend' },
  { method: 'PATCH', pattern: /^\/api\/v1\/threads\/([^/]+)\/notifications$/, name: 'threadNotifications' },
  { method: 'GET', pattern: /^\/api\/v1\/posts\/([^/]+)\/context$/, name: 'postContext' },
  { method: 'GET', pattern: /^\/api\/v1\/posts\/([^/]+)\/reactions$/, name: 'postReactions' },
  { method: 'POST', pattern: /^\/api\/v1\/mm\/reactions\/prepare$/, name: 'mmReactionPrepare' },
  { method: 'POST', pattern: /^\/api\/v1\/mm\/reactions\/execute$/, name: 'mmReactionExecute' },
];

const ok = (body) => ({ status: 200, body });
const decodeSeg = (raw) => { try { return decodeURIComponent(str(raw)); } catch { return str(raw); } };
const consentHeaderOf = (req) => str(req?.headers?.['x-mostiq-send-consent']).trim();

export function registerChannelFeedRoutes(deps = {}) {
  const { db, dataDir, env, now = Date.now, emit } = deps;
  const store = () => getMmSendConsentStore(db, { now });

  return {
    channelPosts: ({ params, query }) => ok(listChannelPosts(db, decodeSeg(params[0]), {
      limit: clampInt(query.get('limit') ?? 50, 1, 200, 50),
      before: num(query.get('before'), 0),
      after: num(query.get('after'), 0),
    })),

    channelSend: async ({ params, body = {}, req }) => {
      const channelId = decodeSeg(params[0]);
      const res = await sendMmMessage(db, dataDir, {
        channel_id: channelId,
        thread_id: str(body?.thread_id),
        root_id: str(body?.root_id),
        text: str(body?.text),
        confirm_token: str(body?.confirm_token).trim(),
        confirmed: body?.confirmed === true,
      }, {
        env,
        store: store(),
        consentVerifier: typeof deps.consentVerifier === 'function' ? deps.consentVerifier : null,
        consentHeader: consentHeaderOf(req),
        fetchImpl: deps.mmSendFetch || deps.fetchImpl || globalThis.fetch,
        emit,
      });
      return ok(res);
    },

    threadNotifications: ({ params, body = {} }) => {
      const threadId = decodeSeg(params[0]);
      const result = updateThreadNotifications(db, threadId, body, { now: now() });
      if (typeof emit === 'function') {
        emit('settings.updated', { scope: 'thread_notifications', thread_id: threadId, ...result });
      }
      return ok(result);
    },

    postContext: ({ params }) => ok(resolvePostContext(db, decodeSeg(params[0]))),

    postReactions: ({ params }) => {
      const postId = decodeSeg(params[0]);
      return ok({ ok: true, post_id: postId, reactions: getPostReactions(db, postId, readMeUserId(db)) });
    },

    mmReactionPrepare: ({ body }) => ok(prepareMmReaction(db, body, { store: store(), now })),

    mmReactionExecute: async ({ body, req }) => ok(await executeMmReaction(db, dataDir, body, {
      env,
      store: store(),
      consentVerifier: typeof deps.consentVerifier === 'function' ? deps.consentVerifier : null,
      consentHeader: consentHeaderOf(req),
      fetchImpl: deps.mmSendFetch || deps.fetchImpl || globalThis.fetch,
      now,
      emit,
    })),
  };
}
