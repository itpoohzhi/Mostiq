// Anti-noise: 4 скоупа, unmute_override, DecisionTrace, undo через rule_audit_log, чистый replay.
import { withTransaction } from './db.js';
import { newId, str, num, boolInt, jsonText, parseJson, fail } from './util.js';

export const SCOPE_RANK = { channel: 1, user_global: 2, user_in_channel: 3, thread: 4 };
export const SCOPES = Object.keys(SCOPE_RANK);
export const SCOPE_ORDER = ['thread', 'user_in_channel', 'user_global', 'channel'];

export function normalizeRuleInput(input = {}) {
  const scope = str(input.scope);
  if (!SCOPE_RANK[scope]) throw fail(400, 'BAD_SCOPE', `Допустимые скоупы: ${SCOPES.join(', ')}`);
  const threadId = str(input.threadId ?? input.thread_id);
  const channelId = str(input.channelId ?? input.channel_id);
  const userId = str(input.userId ?? input.user_id);
  const values = { threadId, channelId, userId };
  const required = { thread: ['threadId'], user_in_channel: ['userId', 'channelId'], user_global: ['userId'], channel: ['channelId'] };
  for (const key of required[scope]) {
    if (!values[key]) throw fail(400, 'MISSING_TARGET', `Для scope=${scope} обязателен ${key}`);
  }
  return {
    scope,
    thread_id: scope === 'thread' ? threadId : null,
    channel_id: ['channel', 'user_in_channel'].includes(scope) ? channelId : null,
    user_id: ['user_global', 'user_in_channel'].includes(scope) ? userId : null,
    unmute_override: boolInt(input.unmuteOverride ?? input.unmute_override),
    reason: str(input.reason),
    expires_at: num(input.expiresAt ?? input.expires_at, 0) || null,
    active: 1,
  };
}

export function rowToRule(row) {
  if (!row) return null;
  return {
    id: str(row.id), scope: str(row.scope), thread_id: row.thread_id ?? null,
    channel_id: row.channel_id ?? null, user_id: row.user_id ?? null,
    unmute_override: num(row.unmute_override), reason: str(row.reason),
    created_at: num(row.created_at), expires_at: row.expires_at === null ? null : num(row.expires_at),
    active: num(row.active), precedence: SCOPE_RANK[row.scope] || 0,
  };
}

export function listMuteRules(db, { activeOnly = true } = {}) {
  const sql = activeOnly
    ? 'SELECT * FROM mute_rules WHERE active=1 ORDER BY created_at DESC, id DESC'
    : 'SELECT * FROM mute_rules ORDER BY created_at DESC, id DESC';
  return db.prepare(sql).all().map(rowToRule);
}

export function getRule(db, id) {
  return rowToRule(db.prepare('SELECT * FROM mute_rules WHERE id = ?').get(str(id)));
}

export function createMuteRule(db, input, { now = Date.now(), actor = 'user' } = {}) {
  const norm = normalizeRuleInput(input);
  const prev = db.prepare(`SELECT * FROM mute_rules WHERE active=1 AND scope=? AND IFNULL(thread_id,'')=?
    AND IFNULL(channel_id,'')=? AND IFNULL(user_id,'')=?`)
    .get(norm.scope, str(norm.thread_id), str(norm.channel_id), str(norm.user_id)) || null;
  const id = newId('rule');
  const auditId = newId('audit');
  const rule = { id, ...norm, created_at: now };
  withTransaction(db, () => {
    if (prev) db.prepare('UPDATE mute_rules SET active=0 WHERE id=?').run(prev.id);
    db.prepare(`INSERT INTO mute_rules(id,scope,thread_id,channel_id,user_id,unmute_override,reason,created_at,expires_at,active)
      VALUES(?,?,?,?,?,?,?,?,?,1)`)
      .run(id, rule.scope, rule.thread_id, rule.channel_id, rule.user_id, rule.unmute_override, rule.reason, now, rule.expires_at);
    db.prepare(`INSERT INTO rule_audit_log(id,action,rule_id,before_json,after_json,actor,created_at,undone)
      VALUES(?,?,?,?,?,?,?,0)`)
      .run(auditId, 'create', id, prev ? jsonText(rowToRule(prev), null) : null, jsonText(rule, null), str(actor), now);
  });
  return { rule: getRule(db, id), auditId, replacedRuleId: prev ? prev.id : null };
}

export function undoByAuditId(db, auditId, { now = Date.now(), actor = 'user' } = {}) {
  const audit = db.prepare('SELECT * FROM rule_audit_log WHERE id = ?').get(str(auditId));
  if (!audit) throw fail(404, 'AUDIT_NOT_FOUND', `Аудит ${auditId} не найден`);
  if (num(audit.undone)) throw fail(409, 'AUDIT_ALREADY_UNDONE', 'Запись аудита уже отменена');
  if (audit.action !== 'create') throw fail(400, 'AUDIT_NOT_UNDOABLE', 'Отменить можно только создание правила');
  const before = parseJson(audit.before_json, null);
  const after = parseJson(audit.after_json, null);
  const newAuditId = newId('audit');
  withTransaction(db, () => {
    if (after) db.prepare('UPDATE mute_rules SET active=0 WHERE id=?').run(str(after.id));
    if (before) {
      db.prepare('UPDATE mute_rules SET active=1, unmute_override=?, reason=?, expires_at=? WHERE id=?')
        .run(num(before.unmute_override), str(before.reason), before.expires_at ?? null, str(before.id));
    }
    db.prepare('UPDATE rule_audit_log SET undone=1 WHERE id=?').run(audit.id);
    db.prepare(`INSERT INTO rule_audit_log(id,action,rule_id,before_json,after_json,actor,created_at,undone)
      VALUES(?,?,?,?,?,?,?,0)`)
      .run(newAuditId, 'undo', str(after && after.id), audit.after_json, audit.before_json, str(actor), now);
  });
  return { undoneAuditId: audit.id, auditId: newAuditId, deactivatedRuleId: after ? after.id : null, restoredRuleId: before ? before.id : null };
}

export function matchRule(rule, ctx = {}, now = Date.now()) {
  if (!rule || num(rule.active) !== 1) return false;
  const exp = num(rule.expires_at, 0);
  if (exp > 0 && exp <= now) return false;
  switch (rule.scope) {
    case 'thread': return !!ctx.threadId && rule.thread_id === ctx.threadId;
    case 'user_in_channel': return !!ctx.userId && !!ctx.channelId && rule.user_id === ctx.userId && rule.channel_id === ctx.channelId;
    case 'user_global': return !!ctx.userId && rule.user_id === ctx.userId;
    case 'channel': return !!ctx.channelId && rule.channel_id === ctx.channelId;
    default: return false;
  }
}

function describe(winner) {
  if (!winner) return 'Видно: подходящих правил нет';
  if (winner.effect === 'unmute') return `Видно: явный unmute (scope=${winner.scope}, правило ${winner.rule_id})`;
  const extra = winner.reason ? ` — ${winner.reason}` : '';
  return `Скрыто: scope=${winner.scope} (правило ${winner.rule_id})${extra}`;
}

// Чистая функция: никакого доступа к БД и никаких побочных эффектов.
export function replay(rules = [], ctx = {}, { now = Date.now() } = {}) {
  const candidates = rules.filter((r) => matchRule(r, ctx, now)).map((r) => ({
    rule_id: str(r.id), scope: str(r.scope), precedence: SCOPE_RANK[r.scope] || 0,
    unmute_override: num(r.unmute_override) ? 1 : 0, effect: num(r.unmute_override) ? 'unmute' : 'mute',
    reason: str(r.reason), created_at: num(r.created_at),
  })).sort((a, b) => b.precedence - a.precedence || b.unmute_override - a.unmute_override
    || b.created_at - a.created_at || a.rule_id.localeCompare(b.rule_id));
  const winner = candidates[0] || null;
  return {
    hidden: winner ? winner.effect === 'mute' : false,
    winner,
    candidates,
    reason: describe(winner),
    context: { threadId: str(ctx.threadId), channelId: str(ctx.channelId), userId: str(ctx.userId), kind: str(ctx.kind) },
    scopes_order: SCOPE_ORDER,
    evaluated_at: now,
  };
}

export function normalizeReplayRule(raw = {}) {
  return {
    id: str(raw.id, newId('virtual')), scope: str(raw.scope),
    thread_id: raw.thread_id ?? raw.threadId ?? null,
    channel_id: raw.channel_id ?? raw.channelId ?? null,
    user_id: raw.user_id ?? raw.userId ?? null,
    unmute_override: boolInt(raw.unmute_override ?? raw.unmuteOverride),
    reason: str(raw.reason), created_at: num(raw.created_at, 0),
    expires_at: raw.expires_at === undefined || raw.expires_at === null ? null : num(raw.expires_at),
    active: raw.active === undefined ? 1 : num(raw.active),
  };
}

export function decide(db, ctx, { now = Date.now() } = {}) {
  return replay(listMuteRules(db), ctx, { now });
}

export function matchMuteScope(db, ctx, { now = Date.now() } = {}) {
  const decision = decide(db, ctx, { now });
  const rule = decision.hidden ? decision.winner : null;
  return { muted: Boolean(rule), scope: rule ? rule.scope : null, rule, decision };
}

export function threadDecision(db, threadId, { now = Date.now() } = {}) {
  const t = db.prepare('SELECT id, channel_id, author_id FROM threads WHERE id = ?').get(str(threadId));
  const ctx = t ? { threadId: t.id, channelId: t.channel_id, userId: t.author_id } : { threadId: str(threadId) };
  return decide(db, ctx, { now });
}
