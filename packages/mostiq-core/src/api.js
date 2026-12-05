// Обработчики локального HTTP API. Все записи — только в локальную БД и dataDir внутри MM_CLIENT_DATA_DIR.
import { buildInbox, threadView, explainThread, getMeInfo, listSearchVisited, markSearchVisited, clearSearchVisited, enrichSearchResult, listChannels, listChannelThreads } from './inbox.js';
import { listUsersDirectory, resolveUsersByMention } from './users-directory.js';
import { search } from './search.js';
import { assistSearchWithExpansion } from './search-assist.js';
import { getMmSession, saveMmSession, clearMmSession, syncMmReadOnly, assertSafeMmUrl } from './mm-session.js';
import { scheduleBackgroundThreadBackfill } from './mm-thread-backfill.js';
import { getPassport, updatePassport } from './passport.js';
import { setTriage } from './triage.js';
import { createMuteRule, undoByAuditId, listMuteRules, replay, normalizeReplayRule } from './anti-noise.js';
import { listNotifications, actOnNotification, getNotificationSettings, updateNotificationSettings, updateChannelNotifications, detectAlertChannels } from './notifications.js';
import { createLlmClient, enrichThread } from './llm.js';
import { readLlmToken, readLlmConfig, buildLlmDto, updateLlmConfig, testLlmConfig } from './llm-settings.js';
import { readSecretFile } from './secret-store.js';
import { getUiSettings, getUiSettingsV2, updateUiSettings, updateUiSettingsV2 } from './ui-settings.js';
import { getWorkspaceSettings, updateWorkspaceSettings } from './workspace-settings.js';
import { getMeta } from './db.js';
import { str, num, clampInt, fail } from './util.js';
import { registerRealtimeLlmRoutes, REALTIME_LLM_ROUTES } from './api-realtime-llm.js';
import { BATCH2_ROUTES, registerBatch2Routes } from './api-batch2-router.js';
import { CHANNEL_FEED_ROUTES, registerChannelFeedRoutes } from './api-channel-feed.js';
import { UX_V6_ROUTES, registerUxV6Routes } from './ux-v6-routes.js';
import { UX_V7_ROUTES, registerUxV7Routes } from './api-extra-routes.js';
import { listRepliedChannelThreads } from './channel-feed.js';
import { queryCrtThreadsPage } from './crt-projection.js';
import { hydrateThreadViewUsers, markUnresolvedAuthors } from './mm-user-hydrate.js';
import { withThreadTabCounts } from './threads-filter.js';
import { PRESENCE_ROUTES, registerPresenceRoutes } from './api-presence.js';
import { GLOBAL_FEED_ROUTES, registerGlobalFeedRoutes } from './api-global-feed.js';

export const ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/health$/, name: 'health' },
  { method: 'GET', pattern: /^\/api\/v1\/me$/, name: 'me' },
  { method: 'GET', pattern: /^\/api\/v1\/inbox$/, name: 'inbox' },
  { method: 'GET', pattern: /^\/api\/v1\/users$/, name: 'users' },
  { method: 'GET', pattern: /^\/api\/v1\/users\/resolve$/, name: 'resolveUsers' },
  { method: 'GET', pattern: /^\/api\/v1\/search$/, name: 'search' },
  { method: 'GET', pattern: /^\/api\/v1\/search\/visited$/, name: 'listVisited' },
  { method: 'POST', pattern: /^\/api\/v1\/search\/visited$/, name: 'markVisited' },
  { method: 'DELETE', pattern: /^\/api\/v1\/search\/visited$/, name: 'clearVisited' },
  { method: 'GET', pattern: /^\/api\/v1\/threads\/([^/]+)$/, name: 'thread' },
  { method: 'GET', pattern: /^\/api\/v1\/threads\/([^/]+)\/passport$/, name: 'getPassport' },
  { method: 'POST', pattern: /^\/api\/v1\/threads\/([^/]+)\/passport$/, name: 'setPassport' },
  { method: 'PATCH', pattern: /^\/api\/v1\/threads\/([^/]+)\/passport$/, name: 'setPassport' },
  { method: 'POST', pattern: /^\/api\/v1\/threads\/([^/]+)\/passport\/enrich$/, name: 'enrich' },
  { method: 'POST', pattern: /^\/api\/v1\/threads\/([^/]+)\/triage$/, name: 'triage' },
  { method: 'GET', pattern: /^\/api\/v1\/threads\/([^/]+)\/explain$/, name: 'explain' },
  { method: 'GET', pattern: /^\/api\/v1\/channels$/, name: 'channels' },
  { method: 'GET', pattern: /^\/api\/v1\/channels\/([^/]+)\/threads$/, name: 'channelThreads' },
  { method: 'PATCH', pattern: /^\/api\/v1\/channels\/([^/]+)\/notifications$/, name: 'channelNotifications' },
  { method: 'POST', pattern: /^\/api\/v1\/channels\/detect-alerts$/, name: 'detectAlerts' },
  { method: 'GET', pattern: /^\/api\/v1\/settings\/notifications$/, name: 'getNotificationSettings' },
  { method: 'PATCH', pattern: /^\/api\/v1\/settings\/notifications$/, name: 'patchNotificationSettings' },
  { method: 'GET', pattern: /^\/api\/v1\/settings\/ui$/, name: 'getUiSettings' },
  { method: 'PATCH', pattern: /^\/api\/v1\/settings\/ui$/, name: 'patchUiSettings' },
  { method: 'GET', pattern: /^\/api\/v1\/settings\/ui\/workspace$/, name: 'getWorkspaceSettings' },
  { method: 'PATCH', pattern: /^\/api\/v1\/settings\/ui\/workspace$/, name: 'patchWorkspaceSettings' },
  { method: 'GET', pattern: /^\/api\/v1\/settings\/llm$/, name: 'getLlmSettings' },
  { method: 'PATCH', pattern: /^\/api\/v1\/settings\/llm$/, name: 'patchLlmSettings' },
  { method: 'POST', pattern: /^\/api\/v1\/settings\/llm\/test$/, name: 'testLlmSettings' },
  { method: 'GET', pattern: /^\/api\/v1\/mm\/session$/, name: 'getMmSession' },
  { method: 'POST', pattern: /^\/api\/v1\/mm\/session$/, name: 'saveMmSession' },
  { method: 'DELETE', pattern: /^\/api\/v1\/mm\/session$/, name: 'clearMmSession' },
  { method: 'POST', pattern: /^\/api\/v1\/mm\/sync$/, name: 'syncMm' },
  { method: 'GET', pattern: /^\/api\/v1\/mute-rules$/, name: 'listRules' },
  { method: 'POST', pattern: /^\/api\/v1\/mute-rules$/, name: 'createRule' },
  { method: 'POST', pattern: /^\/api\/v1\/mute-rules\/undo\/([^/]+)$/, name: 'undoRule' },
  { method: 'POST', pattern: /^\/api\/v1\/mute-rules\/replay$/, name: 'replayRules' },
  { method: 'GET', pattern: /^\/api\/v1\/notifications$/, name: 'notifications' },
  { method: 'POST', pattern: /^\/api\/v1\/notifications\/([^/]+)\/action$/, name: 'notificationAction' },
  ...REALTIME_LLM_ROUTES,
  ...BATCH2_ROUTES,
  ...CHANNEL_FEED_ROUTES,
  ...UX_V6_ROUTES,
  ...UX_V7_ROUTES,
  ...PRESENCE_ROUTES,
  ...GLOBAL_FEED_ROUTES,
];

export function matchRoute(pathname, method) {
  let pathExists = false;
  for (const route of ROUTES) {
    const m = route.pattern.exec(pathname);
    if (!m) continue;
    pathExists = true;
    if (route.method === method) return { route, params: m.slice(1) };
  }
  return pathExists ? { methodMismatch: true } : null;
}

const ok = (body) => ({ status: 200, body });
const flag = (query, name) => ['1', 'true', 'yes'].includes(str(query.get(name)).toLowerCase());
const intParam = (query, name, def, min, max) => clampInt(query.get(name) ?? def, min, max, def);

const UI_PATCH_ERRORS = new Set([
  'INVALID_THEME', 'SETTING_SECRET_FORBIDDEN', 'INVALID_APPEARANCE',
  'OVERRIDE_KEY_FORBIDDEN', 'OVERRIDE_VALUE_INVALID', 'OVERRIDE_CONTRAST_LOW', 'UNKNOWN_SCHEMA',
]);

function hasSyncedCrt(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mm_crt_threads'").get())
    && Boolean(db.prepare('SELECT 1 FROM mm_crt_threads LIMIT 1').get());
}
function replyStateDto(db, threadId, triage, action) {
  const rs = db.prepare('SELECT needs_reply FROM thread_reply_state WHERE thread_id = ?').get(threadId);
  const reply_state = { schema_version: 'thread_reply_state/v1', thread_id: threadId,
    needs_reply: rs ? Boolean(rs.needs_reply) : (action === 'reopen' || action === 'needs_reply'),
    answered_at: triage.answered_at, manual_reopen: Boolean(triage.manual_reopen), revision: triage.revision };
  return { triage, reply_state, ...reply_state };
}

function replayContext(body = {}) {
  const ctx = body.context || body.ctx || {};
  return {
    threadId: str(ctx.threadId ?? ctx.thread_id ?? body.threadId ?? body.thread_id),
    channelId: str(ctx.channelId ?? ctx.channel_id ?? body.channelId ?? body.channel_id),
    userId: str(ctx.userId ?? ctx.user_id ?? body.userId ?? body.user_id),
    kind: str(ctx.kind),
  };
}

export function createHandlers(deps) {
  const { db, now, emit, env } = deps;
  return {
    health: () => ok({ ok: true, service: 'mostiq-core', read_only_mm: true, sound_enabled: false,
      data_dir: deps.dataDir, llm_base_url: deps.llmClient ? deps.llmClient.baseUrl : readLlmConfig(db, env).base_url, time: now() }),
    me: () => ok(getMeInfo(db)),
    inbox: ({ query }) => {
      const tab = str(query.get('tab'), 'all');
      const crtTab = str(query.get('crt_tab'), 'all'), source = str(query.get('source')), teamId = str(query.get('team_id'));
      // REQ-08/AD-002: source=local обходит CRT-снапшот; REQ-07/AD-003: обе ветки tab=threads получают tab_counts/unread_total.
      if (tab === 'threads' && source !== 'local' && (query.has('cursor') || hasSyncedCrt(db))) {
        return ok(withThreadTabCounts(db, queryCrtThreadsPage(db, {
          limit: intParam(query, 'limit', 120, 1, 500), cursor: query.get('cursor') || null,
          filterUnread: flag(query, 'unread'), refresh: flag(query, 'refresh'), now: now(), teamId, tab: crtTab,
        }), { tab, teamId, source }));
      }
      if (tab === 'threads' || tab === 'all_threads') {
        // REQ-07/AD-007: hidden/done включены по умолчанию (выключаются только явным include_*=0/false);
        // offset >= 0 и total/has_more из buildInbox позволяют догрузку >500 тредов.
        return ok(withThreadTabCounts(db, buildInbox(db, { now: now(), tab, crtTab, source,
          includeHidden: !['0', 'false', 'no'].includes(str(query.get('include_hidden')).toLowerCase()),
          includeDone: !['0', 'false', 'no'].includes(str(query.get('include_done')).toLowerCase()),
          limit: intParam(query, 'limit', 120, 1, 500),
          offset: intParam(query, 'offset', 0, 0, Number.MAX_SAFE_INTEGER),
          teamId }), { tab, teamId, source }));
      }
      return ok(buildInbox(db, { now: now(), tab,
        includeHidden: flag(query, 'include_hidden') || tab === 'muted',
        includeDone: flag(query, 'include_done'), limit: intParam(query, 'limit', 120, 1, 500), teamId: str(query.get('team_id')) }));
    },
    users: ({ query }) => ok(listUsersDirectory(db, {
      limit: query.has('limit') ? intParam(query, 'limit', 0, 1, 1_000_000) : null })),
    resolveUsers: ({ query }) => ok(resolveUsersByMention(db, query.get('q'), {
      limit: query.has('limit') ? intParam(query, 'limit', 0, 1, 1_000_000) : null })),
    thread: async ({ params, query }) => {
      const opts = { now: now(), expandBursts: flag(query, 'expand_bursts'), limit: query.has('limit') ? intParam(query, 'limit', 200, 1, 200) : 200, beforeSeq: query.get('before_seq') ? intParam(query, 'before_seq', 0, 1, 1_000_000_000) : null, afterSeq: query.get('after_seq') ? intParam(query, 'after_seq', 0, 1, 1_000_000_000) : null, aroundSeq: query.get('around_seq') ? intParam(query, 'around_seq', 0, 1, 1_000_000_000) : null, focusPostId: str(query.get('focus_post_id') ?? query.get('target_message_id')).trim() };
      let view = threadView(db, params[0], opts);
      if (!view) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${params[0]} не найден`);
      if (await hydrateThreadViewUsers(db, deps, view)) view = threadView(db, params[0], opts);
      if (view.sync_incomplete && deps.dataDir) {
        const sess = getMmSession(db, deps.dataDir), mmTok = sess.has_session ? readSecretFile(deps.dataDir, 'mm-session-token') : '';
        if (sess.has_session && mmTok) scheduleBackgroundThreadBackfill({ db, threadId: view.thread.root_post_id || view.thread.id, mmUrl: assertSafeMmUrl(sess.mm_url), token: mmTok, fetchImpl: deps.fetchImpl, emit });
      }
      return ok(markUnresolvedAuthors(view));
    },
    search: async ({ query, req }) => {
      const useLlm = flag(query, 'llm'), q = query.get('q') || '', channelId = query.get('channel_id') || null;
      let res = search(db, q, { limit: intParam(query, 'limit', 30, 1, 200), channelId, signal: req?.signal });
      if (useLlm) {
        const cfg = readLlmConfig(db, env), token = await readLlmToken(deps);
        const client = cfg.enabled ? (deps.hasCustomLlmClient ? deps.llmClient : createLlmClient({ baseUrl: cfg.base_url, apiKey: token, model: cfg.model, timeoutMs: Math.min(cfg.timeout_ms || 8000, 8000), reasoningEffort: cfg.effective_search_reasoning_effort })) : null;
        res = await assistSearchWithExpansion({ db, query: q, searchResult: res, client, searchFn: search, channelId, timeoutMs: Math.min(cfg.timeout_ms || 8000, 8000), fastMode: cfg.llm_fast_mode, reasoningEffort: cfg.effective_search_reasoning_effort, signal: req?.signal });
      }
      return ok(enrichSearchResult(db, res, { useLlm }));
    },
    listVisited: ({ query }) => { const items = listSearchVisited(db, { limit: intParam(query, 'limit', 100, 1, 500) }); return ok({ items, thread_ids: items.map((i) => i.thread_id) }); },
    markVisited: ({ body }) => { const res = markSearchVisited(db, body, { now: now() }); emit('search.visited', res); return ok(res); },
    clearVisited: ({ query, body }) => { const res = clearSearchVisited(db, str(query.get('thread_id') ?? body?.thread_id ?? body?.threadId)); emit('search.visited', { deleted: res.deleted, thread_id: res.thread_id }); return ok(res); },
    getPassport: ({ params }) => {
      const passport = getPassport(db, params[0]);
      if (!passport) throw fail(404, 'PASSPORT_NOT_FOUND', `Паспорт треда ${params[0]} не найден`);
      return ok({ passport });
    },
    setPassport: ({ params, body }) => {
      const result = updatePassport(db, params[0], body, { now: now(), source: 'manual' });
      emit('passport.updated', { thread_id: params[0], title_source: result.passport.title_source });
      return ok(result);
    },
    enrich: async ({ params, body }) => {
      const cfg = readLlmConfig(db, env), token = await readLlmToken({ ...deps, baseUrl: cfg.base_url });
      const client = (deps.hasCustomLlmClient && deps.llmClient) ? deps.llmClient : createLlmClient({ baseUrl: cfg.base_url, model: cfg.model, apiKey: token || env?.MM_LLM_API_KEY, timeoutMs: cfg.timeout_ms, env });
      const result = await enrichThread(db, params[0], { client, now: now(), force: body?.force !== false, summary_posts_limit: body?.summary_posts_limit ?? body?.summaryPostsLimit });
      emit('passport.enriched', { thread_id: params[0], title_applied: result.title_applied, title_protected: result.title_protected });
      emit('passport.updated', { thread_id: params[0], title_source: result.passport?.title_source || 'llm', title_applied: result.title_applied });
      return ok(result);
    },
    triage: ({ params, body = {} }) => {
      const expectedRevision = body.expected_revision ?? body.expectedRevision;
      const triage = setTriage(db, params[0], body, { now: now(), expectedRevision });
      emit('triage.updated', { thread_id: params[0], status: triage.status, revision: triage.revision });
      const act = str(body.action);
      if (['answer', 'answered', 'replied', 'reopen', 'needs_reply'].includes(act)) {
        return ok(replyStateDto(db, params[0], triage, act));
      }
      return ok({ triage });
    },
    explain: ({ params }) => {
      const explanation = explainThread(db, params[0], { now: now() });
      if (!explanation) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${params[0]} не найден`);
      return ok(explanation);
    },
    channels: ({ query }) => ok(listChannels(db, { limit: intParam(query, 'limit', 500, 1, 2000), teamId: str(query.get('team_id')) })),
    channelThreads: ({ params, query }) => ok(query.get('filter') === 'replied'
      ? listRepliedChannelThreads(db, params[0], { limit: intParam(query, 'limit', 200, 1, 500) })
      : listChannelThreads(db, params[0], { now: now(), limit: intParam(query, 'limit', 200, 1, 500) })),
    channelNotifications: ({ params, body }) => { const channel = updateChannelNotifications(db, params[0], body); emit('settings.updated', { scope: 'channel_notifications', channel_id: channel.id, channel }); return ok({ channel }); },
    detectAlerts: ({ body }) => { const result = detectAlertChannels(db, { masks: body.masks, apply: Boolean(body.apply) }); if (result.apply) emit('settings.updated', { scope: 'detect_alerts', updated: result.updated }); return ok(result); },
    getNotificationSettings: () => ok({ settings: getNotificationSettings(db) }),
    patchNotificationSettings: ({ body }) => { const settings = updateNotificationSettings(db, body, { now: now() }); emit('settings.updated', { scope: 'notifications', settings }); return ok({ settings }); },
    getUiSettings: ({ query }) => {
      const schema = query.get('schema');
      if (query.has('schema') && schema !== '1' && schema !== '2') {
        return { status: 400, body: { error: { code: 'UNKNOWN_SCHEMA', message: `Неизвестная схема настроек UI: ${str(schema)}` } } };
      }
      // v1 остаётся байт-в-байт прежним; v2 — чистое чтение (допускает readOnly-снапшот).
      return ok(schema === '2' ? getUiSettingsV2(db) : { settings: getUiSettings(db) });
    },
    patchUiSettings: ({ body }) => {
      try {
        const settings = body?.settings || body;
        const at = typeof now === 'function' ? now() : now;
        const isV2 = settings && typeof settings === 'object' && !Array.isArray(settings)
          && (settings.schema_version === 2 || Object.hasOwn(settings, 'appearance'));
        if (isV2) {
          const v2 = updateUiSettingsV2(db, settings, { now: at });
          if (v2.changed !== false) {
            // Эмитим строго после COMMIT; старое v1-событие не меняет shape.
            emit('settings.updated', { scope: 'ui', settings: getUiSettings(db) });
            emit('settings.updated', { scope: 'ui_v2', settings: v2.settings, rev: v2.rev });
          }
          return ok({ settings: v2.settings, capabilities: v2.capabilities, rev: v2.rev });
        }
        const legacy = updateUiSettings(db, body, { now: at });
        // Старый SSE-контракт v1: одно событие scope=ui.
        emit('settings.updated', { scope: 'ui', settings: legacy });
        return ok({ settings: legacy });
      } catch (err) {
        if (UI_PATCH_ERRORS.has(err?.code)) {
          return { status: 400, body: { error: { code: err.code, message: err.message } } };
        }
        throw err;
      }
    },
    getLlmSettings: async () => ok(await buildLlmDto(deps)),
    patchLlmSettings: async ({ body }) => ok(await updateLlmConfig(deps, body)),
    getWorkspaceSettings: () => ok(getWorkspaceSettings(db)),
    patchWorkspaceSettings: ({ body }) => ok(updateWorkspaceSettings(db, body?.settings || body, { now: now(), emit })),
    testLlmSettings: async ({ body }) => ok(await testLlmConfig(deps, body)),
    getMmSession: () => ok(getMmSession(db, deps.dataDir)),
    saveMmSession: async ({ body }) => { const r = await saveMmSession(db, deps.dataDir, body, { fetchImpl: deps.fetchImpl }); emit('mm.session.updated', { has_session: Boolean(r?.has_session) }); return ok(r); },
    clearMmSession: () => { const r = clearMmSession(db, deps.dataDir); emit('mm.session.updated', { has_session: Boolean(r?.has_session) }); return ok(r); },
    syncMm: async ({ body }) => { const r = await syncMmReadOnly(db, deps.dataDir, { maxTeams: body?.maxTeams, maxChannels: body?.maxChannels, perPage: body?.perPage, team_id: body?.team_id, fetchImpl: deps.fetchImpl }); emit('mm.synced', { channels_synced: r?.channels_synced ?? 0, posts_synced: r?.posts_synced ?? 0 }); return ok(r); },
    listRules: ({ query }) => ok({ rules: listMuteRules(db, { activeOnly: !flag(query, 'include_inactive') }), scopes_order: ['thread', 'user_in_channel', 'user_global', 'channel'] }),
    createRule: ({ body }) => {
      const result = createMuteRule(db, body, { now: now(), actor: str(body.actor, 'user') });
      emit('mute.created', { rule_id: result.rule.id, scope: result.rule.scope, audit_id: result.auditId });
      return { status: 201, body: { rule: result.rule, audit_id: result.auditId, replaced_rule_id: result.replacedRuleId } };
    },
    undoRule: ({ params }) => {
      const result = undoByAuditId(db, params[0], { now: now() });
      emit('mute.undone', { audit_id: result.undoneAuditId, restored_rule_id: result.restoredRuleId });
      return ok(result);
    },
    replayRules: ({ body }) => {
      const rules = Array.isArray(body.rules) ? body.rules.map(normalizeReplayRule) : listMuteRules(db);
      return ok({ decision: replay(rules, replayContext(body), { now: now() }), rules_count: rules.length, side_effects: false, me_user_id: getMeta(db, 'me_user_id') });
    },
    notifications: ({ query }) => ok({
      notifications: listNotifications(db, {
        includeSuppressed: flag(query, 'include_suppressed'),
        includeActed: flag(query, 'include_acted'),
        limit: intParam(query, 'limit', 50, 1, 200),
      }),
      sound_enabled: false,
    }),
    notificationAction: ({ params, body }) => {
      const result = actOnNotification(db, params[0], body.action, { now: now(), snoozeMinutes: body.snooze_minutes ?? 60 });
      emit('notification.action', { id: params[0], action: result.notification.action });
      return ok(result);
    },
    ...registerRealtimeLlmRoutes(deps),
    ...registerBatch2Routes(deps),
    ...registerChannelFeedRoutes(deps),
    ...registerUxV6Routes(deps),
    ...registerUxV7Routes(deps),
    ...registerPresenceRoutes(deps),
    ...registerGlobalFeedRoutes(deps),
  };
}
