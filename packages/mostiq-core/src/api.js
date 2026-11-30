// Обработчики локального HTTP API. Все записи — только в локальную БД и dataDir внутри MM_CLIENT_DATA_DIR.
import fs from 'node:fs';
import path from 'node:path';
import { buildInbox, threadView, explainThread, getMeInfo, listSearchVisited, markSearchVisited, clearSearchVisited, enrichSearchResult, listChannels, listChannelThreads } from './inbox.js';
import { search } from './search.js';
import { assistSearchWithExpansion } from './search-assist.js';
import { getMmSession, saveMmSession, clearMmSession, syncMmReadOnly } from './mm-session.js';
import { getPassport, updatePassport } from './passport.js';
import { setTriage } from './triage.js';
import { createMuteRule, undoByAuditId, listMuteRules, replay, normalizeReplayRule } from './anti-noise.js';
import {
  listNotifications, actOnNotification, getNotificationSettings, updateNotificationSettings,
  updateChannelNotifications, detectAlertChannels, getAppSetting, setAppSetting,
} from './notifications.js';
import { createLlmClient, enrichThread, DEFAULT_LLM_BASE_URL } from './llm.js';
import { getMeta } from './db.js';
import { str, num, clampInt, fail } from './util.js';

export const ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/health$/, name: 'health' },
  { method: 'GET', pattern: /^\/api\/v1\/me$/, name: 'me' },
  { method: 'GET', pattern: /^\/api\/v1\/inbox$/, name: 'inbox' },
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
const memSecrets = new WeakMap();

async function getSecretStore(deps) {
  try {
    const mod = await import('./secret-store.js');
    if (typeof mod.createSecretStore === 'function') return mod.createSecretStore({ dataDir: deps.dataDir, env: deps.env });
    if (typeof mod.getSecret === 'function' || typeof mod.setSecret === 'function') return mod;
  } catch { /* fallback ниже */ }
  return null;
}

function tokenFile(deps) {
  return deps.dataDir ? path.join(deps.dataDir, 'secrets', 'llm-token') : null;
}

async function readLlmToken(deps) {
  const store = await getSecretStore(deps);
  if (store?.getSecret) return str(await store.getSecret('llm_token', { dataDir: deps.dataDir }));
  if (store?.get) return str(await store.get('llm_token'));
  const file = tokenFile(deps);
  if (file) {
    try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; }
  }
  return str(memSecrets.get(deps.db)?.get('llm_token'));
}

async function writeLlmToken(deps, token) {
  const store = await getSecretStore(deps);
  if (token === null || token === '') {
    if (store?.deleteSecret) return store.deleteSecret('llm_token', { dataDir: deps.dataDir });
    if (store?.delete) return store.delete('llm_token');
    const file = tokenFile(deps);
    if (file) try { fs.unlinkSync(file); } catch { /* уже удалён */ }
    memSecrets.get(deps.db)?.delete('llm_token');
    return;
  }
  if (store?.setSecret) return store.setSecret('llm_token', token, { dataDir: deps.dataDir });
  if (store?.set) return store.set('llm_token', token);
  const file = tokenFile(deps);
  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
    return;
  }
  if (!memSecrets.has(deps.db)) memSecrets.set(deps.db, new Map());
  memSecrets.get(deps.db).set('llm_token', token);
}

function readLlmConfig(db, env = {}) {
  const raw = getAppSetting(db, 'llm_settings', {}) || {};
  return {
    enabled: Boolean(raw.enabled),
    provider: str(raw.provider, 'local'),
    base_url: str(raw.base_url, str(env.MM_LLM_BASE_URL, DEFAULT_LLM_BASE_URL)),
    model: str(raw.model, str(env.MM_LLM_MODEL, 'qwen2.5:7b-instruct')),
    timeout_ms: clampInt(raw.timeout_ms ?? 15000, 500, 120_000, 15000),
  };
}

async function buildLlmDto(deps) {
  const cfg = readLlmConfig(deps.db, deps.env);
  const hasToken = Boolean(await readLlmToken(deps));
  return { settings: { ...cfg, has_token: hasToken }, has_token: hasToken };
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
      data_dir: deps.dataDir, llm_base_url: deps.llmClient ? deps.llmClient.baseUrl : null, time: now() }),
    me: () => ok(getMeInfo(db)),
    inbox: ({ query }) => ok(buildInbox(db, { now: now(), tab: str(query.get('tab'), 'all'),
      includeHidden: flag(query, 'include_hidden') || query.get('tab') === 'muted',
      includeDone: flag(query, 'include_done'), limit: intParam(query, 'limit', 120, 1, 500) })),
    thread: ({ params, query }) => {
      const beforeRaw = query.get('before_seq');
      const view = threadView(db, params[0], {
        now: now(), expandBursts: flag(query, 'expand_bursts'),
        limit: query.has('limit') ? intParam(query, 'limit', 200, 1, 1000) : 200,
        beforeSeq: beforeRaw ? intParam(query, 'before_seq', 0, 1, 1_000_000_000) : null,
      });
      if (!view) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${params[0]} не найден`);
      return ok(view);
    },
    search: async ({ query }) => {
      const useLlm = flag(query, 'llm');
      const q = query.get('q') || '';
      const channelId = query.get('channel_id') || null;
      let res = search(db, q, { limit: intParam(query, 'limit', 30, 1, 200), channelId });
      if (useLlm) {
        const cfg = readLlmConfig(db, env);
        const token = await readLlmToken(deps);
        const client = cfg.enabled ? (deps.hasCustomLlmClient ? deps.llmClient : createLlmClient({ baseUrl: cfg.base_url, apiKey: token, model: cfg.model, timeoutMs: cfg.timeout_ms })) : null;
        res = await assistSearchWithExpansion({ db, query: q, searchResult: res, client, searchFn: search, channelId, timeoutMs: Math.min(cfg.timeout_ms || 12000, 15000) });
      }
      return ok(enrichSearchResult(db, res, { useLlm }));
    },
    listVisited: ({ query }) => {
      const items = listSearchVisited(db, { limit: intParam(query, 'limit', 100, 1, 500) });
      return ok({ items, thread_ids: items.map((i) => i.thread_id) });
    },
    markVisited: ({ body }) => {
      const res = markSearchVisited(db, body, { now: now() });
      emit('search.visited', res);
      return ok(res);
    },
    clearVisited: ({ query, body }) => {
      const res = clearSearchVisited(db, str(query.get('thread_id') ?? body?.thread_id ?? body?.threadId));
      emit('search.visited', { deleted: res.deleted, thread_id: res.thread_id });
      return ok(res);
    },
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
    enrich: async ({ params }) => {
      const cfg = readLlmConfig(db, env);
      const token = await readLlmToken(deps);
      const client = (deps.hasCustomLlmClient && deps.llmClient) ? deps.llmClient : createLlmClient({ baseUrl: cfg.base_url, model: cfg.model, apiKey: token || env?.MM_LLM_API_KEY, timeoutMs: cfg.timeout_ms, env });
      const result = await enrichThread(db, params[0], { client, now: now() });
      emit('passport.enriched', { thread_id: params[0], title_applied: result.title_applied, title_protected: result.title_protected });
      emit('passport.updated', { thread_id: params[0], title_source: result.passport?.title_source || 'llm', title_applied: result.title_applied });
      return ok(result);
    },
    triage: ({ params, body }) => {
      const triage = setTriage(db, params[0], body, { now: now() });
      emit('triage.updated', { thread_id: params[0], status: triage.status });
      return ok({ triage });
    },
    explain: ({ params }) => {
      const explanation = explainThread(db, params[0], { now: now() });
      if (!explanation) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${params[0]} не найден`);
      return ok(explanation);
    },
    channels: ({ query }) => ok(listChannels(db, { limit: intParam(query, 'limit', 500, 1, 2000) })),
    channelThreads: ({ params, query }) => ok(listChannelThreads(db, params[0], { now: now(), limit: intParam(query, 'limit', 200, 1, 500) })),
    channelNotifications: ({ params, body }) => {
      const channel = updateChannelNotifications(db, params[0], body);
      emit('settings.updated', { scope: 'channel_notifications', channel_id: channel.id, channel });
      return ok({ channel });
    },
    detectAlerts: ({ body }) => {
      const result = detectAlertChannels(db, { masks: body.masks, apply: Boolean(body.apply) });
      if (result.apply) emit('settings.updated', { scope: 'detect_alerts', updated: result.updated });
      return ok(result);
    },
    getNotificationSettings: () => ok({ settings: getNotificationSettings(db) }),
    patchNotificationSettings: ({ body }) => {
      const settings = updateNotificationSettings(db, body, { now: now() });
      emit('settings.updated', { scope: 'notifications', settings });
      return ok({ settings });
    },
    getLlmSettings: async () => ok(await buildLlmDto(deps)),
    patchLlmSettings: async ({ body }) => {
      const cur = readLlmConfig(db, env);
      const nextUrl = str(body.base_url, cur.base_url);
      const next = {
        enabled: body.enabled === undefined ? Boolean(cur.enabled || nextUrl.trim()) : Boolean(body.enabled),
        provider: str(body.provider, cur.provider),
        base_url: nextUrl,
        model: str(body.model, cur.model),
        timeout_ms: clampInt(body.timeout_ms ?? cur.timeout_ms, 500, 120_000, cur.timeout_ms),
      };
      if (Object.hasOwn(body, 'token')) {
        if (body.token !== null && typeof body.token !== 'string') throw fail(400, 'BAD_TOKEN', 'token должен быть строкой или null');
        await writeLlmToken(deps, body.token);
      }
      setAppSetting(db, 'llm_settings', next, now());
      const dto = await buildLlmDto(deps);
      emit('settings.updated', { scope: 'llm', ...dto.settings });
      return ok(dto);
    },
    testLlmSettings: async () => {
      const cfg = readLlmConfig(db, env);
      const token = await readLlmToken(deps);
      const t0 = now();
      try {
        if (deps.hasCustomLlmClient && typeof deps.llmClient?.test === 'function') {
          const out = await deps.llmClient.test(cfg);
          return ok({ ok: true, ...out, base_url: cfg.base_url, model: cfg.model, has_token: Boolean(token), latency_ms: now() - t0 });
        }
        const headers = token ? { authorization: `Bearer ${token}` } : {};
        const res = await fetch(`${cfg.base_url.replace(/\/+$/, '')}/models`, { headers, signal: AbortSignal.timeout(Math.min(cfg.timeout_ms, 5000)) });
        return ok({ ok: res.ok, status: res.status, base_url: cfg.base_url, model: cfg.model, has_token: Boolean(token), latency_ms: now() - t0 });
      } catch (err) {
        return ok({ ok: false, error: err.message, base_url: cfg.base_url, model: cfg.model, has_token: Boolean(token), latency_ms: now() - t0 });
      }
    },
    getMmSession: () => ok(getMmSession(db, deps.dataDir)),
    saveMmSession: async ({ body }) => ok(await saveMmSession(db, deps.dataDir, body, { fetchImpl: deps.fetchImpl })),
    clearMmSession: () => ok(clearMmSession(db, deps.dataDir)),
    syncMm: async ({ body }) => ok(await syncMmReadOnly(db, deps.dataDir, { ...body, fetchImpl: deps.fetchImpl })),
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
    notifications: ({ query }) => ok({ notifications: listNotifications(db, { includeSuppressed: flag(query, 'include_suppressed'), limit: intParam(query, 'limit', 50, 1, 200) }), sound_enabled: false }),
    notificationAction: ({ params, body }) => {
      const result = actOnNotification(db, params[0], body.action, { now: now(), snoozeMinutes: body.snooze_minutes ?? 60 });
      emit('notification.action', { id: params[0], action: result.notification.action });
      return ok(result);
    },
  };
}
