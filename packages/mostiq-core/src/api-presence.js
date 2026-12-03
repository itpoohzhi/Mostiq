// HTTP-контракты presence; согласие проверяет общий guard Mattermost.
import { createPresenceService, PRESENCE_BATCH_MAX } from './mm-presence.js';
import { PRESENCE_STATUSES } from './mm-presence-normalize.js';
import { assertConfirmedMmWrite } from './mm-ro.js';
import { getMmAvatar, assertSafeAvatarUserId, AVATAR_CONTENT_TYPES } from './mm-avatar.js';
import { getMmSession, assertSafeMmUrl } from './mm-session.js';
import { readSecretFile } from './secret-store.js';
import { fail } from './util.js';

export const PRESENCE_ROUTES = [
  { method: 'GET', pattern: /^\/api\/(?:v1\/)?presence$/, name: 'presence' },
  { method: 'PUT', pattern: /^\/api\/(?:v1\/)?presence\/me$/, name: 'setMyPresence' },
  { method: 'GET', pattern: /^\/api\/(?:v1\/)?users\/([^/]+)\/avatar$/, name: 'userAvatar' },
];

export function registerPresenceRoutes(deps) {
  const { db, dataDir } = deps;
  const presence = createPresenceService({ ...deps, fetchImpl: deps.fetchImpl || globalThis.fetch });
  return {
    presence: async ({ query }) => {
      const ids = (query.get('userIds') || '').split(',');
      if (query.getAll('userIds').length !== 1 || ids.length > PRESENCE_BATCH_MAX) {
        throw fail(400, 'INVALID_USER_IDS', 'Нужен один допустимый батч id пользователей');
      }
      const rows = await presence.getPresence(ids);
      const statuses = Object.fromEntries(rows.map((row) => [row.user_id, {
        status: row.status, customStatus: row.custom_status,
      }]));
      return { status: 200, body: { statuses } };
    },
    setMyPresence: async ({ body = {} }) => {
      if (!PRESENCE_STATUSES.includes(body?.status)) {
        throw fail(400, 'INVALID_PRESENCE_STATUS', 'Статус должен быть online|away|dnd|offline');
      }
      // Не принимаем другие записываемые поля: подтверждение привязано только к status.
      if (!body.confirm_token || body.confirmed !== true) {
        throw fail(403, 'MM_SEND_CONSENT_REQUIRED', 'Нужно действующее IPC-подтверждение статуса');
      }
      const session = getMmSession(db, dataDir);
      const origin = assertSafeMmUrl(session.mm_url);
      assertConfirmedMmWrite(`${origin}/api/v4/users/me/status`, {
        method: 'PUT', scope: 'presence', allowedOrigin: origin,
        confirmed: body.confirmed, status: body.status, ts: body.ts,
        nonce: body.nonce, confirm_token: body.confirm_token,
      });
      return { status: 200, body: await presence.setMyStatus({ status: body.status }) };
    },
    userAvatar: async ({ params }) => {
      let id;
      try { id = decodeURIComponent(params[0]); }
      catch { throw fail(400, 'AVATAR_BAD_USER_ID', 'Некорректный идентификатор пользователя'); }
      assertSafeAvatarUserId(id);
      const session = getMmSession(db, dataDir);
      const avatar = await getMmAvatar({
        dataDir, userId: id, mmUrl: session.mm_url,
        token: session.has_session ? readSecretFile(dataDir, 'mm-session-token') : '',
        fetchImpl: deps.fetchImpl || globalThis.fetch,
      });
      if (!avatar.ok) throw fail(avatar.status, avatar.code, 'Аватар недоступен');
      if (!AVATAR_CONTENT_TYPES.includes(avatar.contentType) || !Buffer.isBuffer(avatar.buffer)) {
        throw fail(502, 'AVATAR_BAD_CONTENT_TYPE', 'Недопустимый формат аватара');
      }
      return { status: 200, body: avatar.buffer, headers: {
        'content-type': avatar.contentType, 'cache-control': 'private, no-cache',
        'x-content-type-options': 'nosniff',
      } };
    },
  };
}
