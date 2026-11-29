// Обработчики локального HTTP API. Все записи — только в локальную БД внутри MM_CLIENT_DATA_DIR.
import { buildInbox, threadView, explainThread } from './inbox.js';
import { search } from './search.js';
import { getPassport, updatePassport } from './passport.js';
import { setTriage } from './triage.js';
import { createMuteRule, undoByAuditId, listMuteRules, replay, normalizeReplayRule } from './anti-noise.js';
import { listNotifications, actOnNotification } from './notifications.js';
import { createLlmClient, enrichThread } from './llm.js';
import { getMeta } from './db.js';
import { str, clampInt, fail } from './util.js';

export const ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/health$/, name: 'health' },
  { method: 'GET', pattern: /^\/api\/v1\/inbox$/, name: 'inbox' },
  { method: 'GET', pattern: /^\/api\/v1\/search$/, name: 'search' },
  { method: 'GET', pattern: /^\/api\/v1\/threads\/([^/]+)$/, name: 'thread' },
  { method: 'GET', pattern: /^\/api\/v1\/threads\/([^/]+)\/passport$/, name: 'getPassport' },
  { method: 'POST', pattern: /^\/api\/v1\/threads\/([^/]+)\/passport$/, name: 'setPassport' },
  { method: 'PATCH', pattern: /^\/api\/v1\/threads\/([^/]+)\/passport$/, name: 'setPassport' },
  { method: 'POST', pattern: /^\/api\/v1\/threads\/([^/]+)\/passport\/enrich$/, name: 'enrich' },
  { method: 'POST', pattern: /^\/api\/v1\/threads\/([^/]+)\/triage$/, name: 'triage' },
  { method: 'GET', pattern: /^\/api\/v1\/threads\/([^/]+)\/explain$/, name: 'explain' },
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

function flag(query, name) {
  return ['1', 'true', 'yes'].includes(str(query.get(name)).toLowerCase());
}

function intParam(query, name, def, min, max) {
  return clampInt(query.get(name) ?? def, min, max, def);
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

    inbox: ({ query }) => ok(buildInbox(db, { now: now(), includeHidden: flag(query, 'include_hidden') || query.get('tab') === 'muted',
      includeDone: flag(query, 'include_done'), limit: intParam(query, 'limit', 120, 1, 500) })),

    thread: ({ params, query }) => {
      const beforeRaw = query.get('before_seq');
      const view = threadView(db, params[0], {
        now: now(),
        expandBursts: flag(query, 'expand_bursts'),
        limit: query.has('limit') ? intParam(query, 'limit', 200, 1, 1000) : 200,
        beforeSeq: beforeRaw ? intParam(query, 'before_seq', 0, 1, 1_000_000_000) : null,
      });
      if (!view) throw fail(404, 'THREAD_NOT_FOUND', `Тред ${params[0]} не найден`);
      return ok(view);
    },

    search: ({ query }) => ok(search(db, query.get('q') || '', { limit: intParam(query, 'limit', 30, 1, 200) })),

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
      const client = deps.llmClient || createLlmClient({ env });
      const result = await enrichThread(db, params[0], { client, now: now() });
      emit('passport.enriched', { thread_id: params[0], title_applied: result.title_applied, title_protected: result.title_protected });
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

    listRules: ({ query }) => ok({ rules: listMuteRules(db, { activeOnly: !flag(query, 'include_inactive') }),
      scopes_order: ['thread', 'user_in_channel', 'user_global', 'channel'] }),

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
      const decision = replay(rules, replayContext(body), { now: now() });
      return ok({ decision, rules_count: rules.length, side_effects: false, me_user_id: getMeta(db, 'me_user_id') });
    },

    notifications: ({ query }) => ok({ notifications: listNotifications(db, { includeSuppressed: flag(query, 'include_suppressed'),
      limit: intParam(query, 'limit', 50, 1, 200) }), sound_enabled: false }),

    notificationAction: ({ params, body }) => {
      const result = actOnNotification(db, params[0], body.action, { now: now(), snoozeMinutes: body.snooze_minutes ?? 60 });
      emit('notification.action', { id: params[0], action: result.notification.action });
      return ok(result);
    },
  };
}
