// Публичная поверхность ядра mostiq-core.
export { SCHEMA_SQL, SCHEMA_VERSION, migrate } from './schema.js';
export { openDatabase, openMemoryDatabase, openReadOnlySnapshot, withTransaction, getMeta, setMeta } from './db.js';
export { resolveDataDir, resolveIndexPath, ensureDataDir, ensureServerToken, assertWritablePath, isDrivePath } from './paths.js';
export { normalizeUser, normalizeChannel, normalizePost, normalizeThread, userDisplayName, dmPeerId } from './normalize.js';
export { readJsonlFile, readIndexDir, readSnapshot, normalizeBundle } from './sources.js';
export { ingestBundle, ingestFromIndex, ingestFromSnapshot, ingestSnapshotFast, ingestFixtures, recomputeThread } from './ingest.js';
export { computeBursts, groupSeries, expandBurst, burstSummaries, BURST_WINDOW_MS } from './bursts.js';
export {
  createMuteRule, undoByAuditId, listMuteRules, getRule, matchRule, replay, decide,
  matchMuteScope, threadDecision, normalizeReplayRule, normalizeRuleInput, rowToRule,
  SCOPE_RANK, SCOPES, SCOPE_ORDER,
} from './anti-noise.js';
export { getTriage, setTriage, TRIAGE_STATUSES } from './triage.js';
export {
  decideNotification, emitNotification, generateNotifications, listNotifications, actOnNotification,
  getNotificationSettings, updateNotificationSettings, detectAlertChannels, updateChannelNotifications,
  matchMask, isTextMention, getAppSetting, setAppSetting, debounceKey, mapEvent,
  DEFAULT_NOTIFICATION_SETTINGS, DEBOUNCE_WINDOW_MS, NOTIFICATION_ACTIONS,
} from './notifications.js';
export {
  getPassport, ensurePassport, updatePassport, setManualTitle, applyLlmSuggestion,
  isManual, mapPassport, PASSPORT_STATUSES,
} from './passport.js';
export { search } from './search.js';
export { assistSearch, assistSearchWithExpansion } from './search-assist.js';
export { getMmSession, saveMmSession, restoreMmSession, clearMmSession, syncMmReadOnly, assertSafeMmUrl, mmFetchGet, DEFAULT_MM_URL } from './mm-session.js';
export { createLlmClient, assertLoopback, enrichThread, parseSuggestion, buildEnrichMessages, DEFAULT_LLM_BASE_URL } from './llm.js';
export {
  buildInbox, threadView, explainThread, collapsePosts, mapPost, mapThread,
  getMeInfo, listSearchVisited, markSearchVisited, clearSearchVisited, enrichSearchResult,
} from './inbox.js';
export { mmGet, assertReadOnlyMm, MM_BASE_URL, ALLOWED_MM_METHODS } from './mm-ro.js';
export { createHandlers, matchRoute, ROUTES } from './api.js';
export { createCoreServer, startServer, isAuthorized, sendJson, writeEvent, SSE_EVENT_TYPES } from './server.js';

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openDatabase } from './db.js';
import { createLlmClient } from './llm.js';
import { ingestBundle, ingestFromIndex, ingestFromSnapshot } from './ingest.js';
import { decideNotification, emitNotification } from './notifications.js';
import { startServer } from './server.js';

// Фасад для CLI/MCP/desktop: одна БД, один LLM-клиент, один HTTP-сервер.
export function createCore({ dataDir, env = process.env, filename } = {}) {
  const { db, dataDir: dir, file } = openDatabase({ dataDir, env, filename });
  const llmClient = createLlmClient({ env });
  return {
    db,
    dataDir: dir,
    dbFile: file,
    llmClient,
    ingest: (bundle, opts) => ingestBundle(db, bundle, opts),
    ingestIndex: (opts = {}) => ingestFromIndex(db, { env, ...opts }),
    ingestSnapshot: (snapshotFile, opts = {}) => ingestFromSnapshot(db, snapshotFile, opts),
    decideNotification: (input, opts) => decideNotification(db, input, opts),
    emitNotification: (input, opts) => emitNotification(db, input, opts),
    start: (opts = {}) => startServer({ db, dataDir: dir, env, llmClient, ...opts }),
    close: () => db.close(),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const core = createCore({ env: process.env });
  const port = Number(process.env.MM_CORE_PORT || 8787);
  const token = process.env.MM_CORE_API_TOKEN || undefined;
  const srv = await core.start({ port, token });
  fs.writeFileSync(path.join(srv.dataDir, 'api-token'), `${srv.token}\n`, { mode: 0o600 });
  console.log(`mostiq-core listening on ${srv.url}`);
  const shutdown = async () => { await srv.close(); core.close(); process.exit(0); };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
