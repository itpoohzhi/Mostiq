// Единый роутер Batch-2: индексатор, локальный чат, диагностика (REQ-03) и CRT refresh (REQ-06).
import { INDEXER_ROUTES, registerIndexerRoutes } from './api-indexer.js';
import { CHAT_ROUTES, registerChatRoutes } from './api-chat.js';
import { fetchAndSyncMmCrtThreads } from './crt-projection.js';
import { getMeta } from './db.js';
import { getThreadDiagnostics, getChannelDiagnostics } from './diagnostics.js';
import { getAppSetting } from './notification-settings.js';
import { readSecretFile } from './secret-store.js';
import { fail, str } from './util.js';

const BATCH2_EXTRA_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/threads\/([^/]+)\/diagnostics$/, name: 'threadDiagnostics' },
  { method: 'GET', pattern: /^\/api\/v1\/channels\/([^/]+)\/diagnostics$/, name: 'channelDiagnostics' },
  { method: 'POST', pattern: /^\/api\/v1\/crt\/refresh$/, name: 'crtRefresh' },
];

export const BATCH2_ROUTES = [
  ...INDEXER_ROUTES,
  ...CHAT_ROUTES,
  ...BATCH2_EXTRA_ROUTES,
];

const ok = (body) => ({ status: 200, body });
const decodeSeg = (raw) => { try { return decodeURIComponent(str(raw)); } catch { return str(raw); } };

export function registerBatch2Routes(deps = {}) {
  const { db, dataDir, now = Date.now, emit } = deps;
  if (!db) throw new TypeError('db is required');
  const indexerHandlers = registerIndexerRoutes(deps);
  const chatHandlers = registerChatRoutes(deps);
  return {
    ...indexerHandlers,
    ...chatHandlers,
    threadDiagnostics: ({ params }) => ok(getThreadDiagnostics(db, decodeSeg(params[0]), { now: now() })),
    channelDiagnostics: ({ params }) => ok(getChannelDiagnostics(db, decodeSeg(params[0]))),
    crtRefresh: async ({ body = {} } = {}) => {
      const mmUrl = str(body?.mm_url ?? body?.mmUrl ?? deps.mmUrl ?? getAppSetting(db, 'mm_url', '')).trim();
      const token = str(body?.token ?? deps.token ?? (dataDir ? readSecretFile(dataDir, 'mm-session-token') : '')).trim();
      const teamId = str(body?.team_id ?? body?.teamId ?? deps.teamId ?? getMeta(db, 'mm_team_id')).trim();
      if (!token) throw fail(401, 'MM_NOT_CONNECTED', 'Сессия Mattermost не подключена');
      if (!mmUrl) throw fail(400, 'MM_URL_REQUIRED', 'Обязателен mm_url');
      if (!teamId) throw fail(400, 'TEAM_ID_REQUIRED', 'Обязателен team_id');
      const result = await fetchAndSyncMmCrtThreads(db, {
        mmUrl,
        token,
        teamId,
        fetchImpl: deps.fetchImpl || globalThis.fetch,
        now: now(),
      });
      if (typeof emit === 'function') emit('crt.refreshed', result);
      return ok(result);
    },
  };
}
