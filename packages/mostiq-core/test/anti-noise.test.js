import test from 'node:test';
import assert from 'node:assert/strict';
import { createMuteRule, undoByAuditId, replay, decide, listMuteRules, threadDecision } from '../src/anti-noise.js';
import { emitNotification, listNotifications, DEBOUNCE_WINDOW_MS } from '../src/notifications.js';
import { buildInbox } from '../src/inbox.js';
import { seededDb, T0 } from './helpers.js';

const NOW = T0 + 1_000_000;
const CTX = { threadId: 'p1', channelId: 'c_dev', userId: 'u_anna' };

test('приоритет скоупов: thread > user_in_channel > user_global > channel', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  assert.equal(threadDecision(ctx.db, 'p1', { now: NOW }).hidden, false);
  createMuteRule(ctx.db, { scope: 'channel', channelId: 'c_dev' }, { now: NOW });
  let d = threadDecision(ctx.db, 'p1', { now: NOW });
  assert.equal(d.hidden, true);
  assert.equal(d.winner.scope, 'channel');
  createMuteRule(ctx.db, { scope: 'user_global', userId: 'u_anna' }, { now: NOW + 1 });
  assert.equal(threadDecision(ctx.db, 'p1', { now: NOW }).winner.scope, 'user_global');
  createMuteRule(ctx.db, { scope: 'user_in_channel', userId: 'u_anna', channelId: 'c_dev' }, { now: NOW + 2 });
  assert.equal(threadDecision(ctx.db, 'p1', { now: NOW }).winner.scope, 'user_in_channel');
  const threadRule = createMuteRule(ctx.db, { scope: 'thread', threadId: 'p1', reason: 'шумный тред' }, { now: NOW + 3 });
  d = threadDecision(ctx.db, 'p1', { now: NOW });
  assert.equal(d.winner.scope, 'thread');
  assert.match(d.reason, /Скрыто: scope=thread/);
  assert.match(d.reason, /шумный тред/);
  assert.equal(d.candidates.length, 4);
  assert.ok(threadRule.auditId);
});

test('unmute_override сильнее мьюта lower-скоупа', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  createMuteRule(ctx.db, { scope: 'channel', channelId: 'c_dev' }, { now: NOW });
  createMuteRule(ctx.db, { scope: 'thread', threadId: 'p1', unmuteOverride: true }, { now: NOW + 1 });
  const d = threadDecision(ctx.db, 'p1', { now: NOW });
  assert.equal(d.hidden, false);
  assert.equal(d.winner.effect, 'unmute');
  assert.match(d.reason, /явный unmute/);
  const inbox = buildInbox(ctx.db, { now: NOW });
  assert.ok(inbox.items.some((i) => i.thread_id === 'p1'));
});

test('undo через rule_audit_log восстанавливает предыдущее правило', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const first = createMuteRule(ctx.db, { scope: 'thread', threadId: 'p1', unmuteOverride: true }, { now: NOW });
  const second = createMuteRule(ctx.db, { scope: 'thread', threadId: 'p1', reason: 'mute' }, { now: NOW + 1 });
  assert.equal(second.replacedRuleId, first.rule.id);
  assert.equal(threadDecision(ctx.db, 'p1', { now: NOW }).hidden, true);
  const undone = undoByAuditId(ctx.db, second.auditId, { now: NOW + 2 });
  assert.equal(undone.restoredRuleId, first.rule.id);
  assert.equal(threadDecision(ctx.db, 'p1', { now: NOW }).hidden, false);
  assert.throws(() => undoByAuditId(ctx.db, second.auditId), /AUDIT_ALREADY_UNDONE/);
  assert.throws(() => undoByAuditId(ctx.db, 'audit_missing'), /AUDIT_NOT_FOUND/);
  const auditRows = ctx.db.prepare('SELECT action FROM rule_audit_log ORDER BY created_at').all().map((r) => r.action);
  assert.deepEqual(auditRows, ['create', 'create', 'undo']);
});

test('replay чистый: без БД и без побочных эффектов', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  createMuteRule(ctx.db, { scope: 'channel', channelId: 'c_dev' }, { now: NOW });
  const counts = () => ['mute_rules', 'rule_audit_log', 'posts', 'threads', 'notification_events']
    .map((table) => ctx.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);
  const before = counts();
  const d1 = decide(ctx.db, CTX, { now: NOW });
  const d2 = replay(listMuteRules(ctx.db), CTX, { now: NOW });
  assert.deepEqual(d1, d2);
  assert.deepEqual(counts(), before);
  const pure = replay([{ id: 'v1', scope: 'thread', thread_id: 'p1', active: 1, unmute_override: 0, created_at: 1 }], CTX, { now: NOW });
  assert.equal(pure.hidden, true);
  assert.equal(pure.candidates[0].rule_id, 'v1');
  const expired = replay([{ id: 'v2', scope: 'channel', channel_id: 'c_dev', active: 1, expires_at: NOW - 1 }], CTX, { now: NOW });
  assert.equal(expired.hidden, false);
  assert.deepEqual(counts(), before);
});

test('уведомления: без звука, дебаунс и подавление по правилу', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const before = listNotifications(ctx.db, { includeSuppressed: true }).length;
  const input = { threadId: 'p1', channelId: 'c_dev', userId: 'u_anna', postId: 'p2_1', kind: 'reply' };
  const first = emitNotification(ctx.db, input, { now: NOW });
  assert.equal(first.suppressed, false);
  assert.equal(first.event.sound, 0);
  const second = emitNotification(ctx.db, { ...input, postId: 'p2_2' }, { now: NOW + 1000 });
  assert.equal(second.suppressed, true);
  assert.match(second.reason, /Дебаунс|debounced/i);
  const later = emitNotification(ctx.db, { ...input, postId: 'p2_3' }, { now: NOW + DEBOUNCE_WINDOW_MS + 1 });
  assert.equal(later.suppressed, false);
  createMuteRule(ctx.db, { scope: 'thread', threadId: 'p1' }, { now: NOW });
  const muted = emitNotification(ctx.db, { ...input, postId: 'p2_4' }, { now: NOW + 500_000 });
  assert.equal(muted.suppressed, true);
  assert.match(muted.reason, /Скрыто|muted:/i);
  assert.equal(muted.decision.hidden, true);
  assert.ok(listNotifications(ctx.db).filter((n) => n.kind !== 'mention').every((n) => n.sound === 0));
  assert.equal(listNotifications(ctx.db, { includeSuppressed: true }).length, before + 4);
});
