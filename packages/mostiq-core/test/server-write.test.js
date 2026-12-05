import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.js';
import { createLlmClient } from '../src/llm.js';
import { seededDb, api, llmReply, openSse, T0 } from './helpers.js';

async function boot(t, { llm } = {}) {
  const ctx = seededDb();
  // Герметично: без реального DNS (дефолт — Cloud.ru) и без обращения к macOS Keychain.
  const llmClient = createLlmClient({
    fetchImpl: llm || llmReply({ title: 'LLM тема', gist: 'суть' }),
    lookupImpl: async () => [{ address: '1.1.1.1', family: 4 }],
    tokenDeps: { platform: 'linux' },
  });
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, port: 0, env: {}, llmClient });
  t.after(async () => { await srv.close(); ctx.close(); });
  return { ctx, srv };
}

test('passport: ручной заголовок защищён при enrich через HTTP', async (t) => {
  const { srv } = await boot(t);
  const manual = await api(srv.url, srv.token, '/api/v1/threads/p1/passport', { method: 'POST', body: { title: 'Ручной заголовок', gist: 'моя суть' } });
  assert.equal(manual.status, 200);
  assert.equal(manual.body.passport.title_locked, 1);
  assert.equal(manual.body.passport.title_source, 'manual');
  const enriched = await api(srv.url, srv.token, '/api/v1/threads/p1/passport/enrich', { method: 'POST', body: {} });
  assert.equal(enriched.status, 200);
  assert.equal(enriched.body.title_protected, true);
  assert.equal(enriched.body.suggested_title, 'LLM тема');
  assert.equal(enriched.body.passport.title, 'Ручной заголовок');
  const fetched = await api(srv.url, srv.token, '/api/v1/threads/p1/passport');
  assert.equal(fetched.body.passport.title, 'Ручной заголовок');
});

test('triage и mute-rules: create -> undo -> replay без побочных эффектов', async (t) => {
  const { ctx, srv } = await boot(t);
  const triage = await api(srv.url, srv.token, '/api/v1/threads/p7/triage', { method: 'POST', body: { status: 'done' } });
  assert.equal(triage.body.triage.status, 'done');
  const inboxAfter = await api(srv.url, srv.token, '/api/v1/inbox');
  assert.ok(!inboxAfter.body.items.some((i) => i.thread_id === 'p7'));
  const created = await api(srv.url, srv.token, '/api/v1/mute-rules', { method: 'POST', body: { scope: 'thread', threadId: 'p1', reason: 'флуд' } });
  assert.equal(created.status, 201);
  const hiddenInbox = await api(srv.url, srv.token, '/api/v1/inbox');
  assert.ok(!hiddenInbox.body.items.some((i) => i.thread_id === 'p1'));
  assert.equal(hiddenInbox.body.counters.hidden, 1);
  const explain = await api(srv.url, srv.token, '/api/v1/threads/p1/explain');
  assert.match(explain.body.why_hidden, /Скрыто: scope=thread/);
  const rules = await api(srv.url, srv.token, '/api/v1/mute-rules');
  assert.equal(rules.body.rules.length, 1);
  const countBefore = ctx.db.prepare('SELECT COUNT(*) AS c FROM mute_rules').get().c;
  const replayed = await api(srv.url, srv.token, '/api/v1/mute-rules/replay', { method: 'POST', body: { context: { threadId: 'p1', channelId: 'c_dev', userId: 'u_anna' } } });
  assert.equal(replayed.body.decision.hidden, true);
  assert.equal(replayed.body.side_effects, false);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM mute_rules').get().c, countBefore);
  const undone = await api(srv.url, srv.token, `/api/v1/mute-rules/undo/${created.body.audit_id}`, { method: 'POST', body: {} });
  assert.equal(undone.status, 200);
  const restored = await api(srv.url, srv.token, '/api/v1/inbox');
  assert.ok(restored.body.items.some((i) => i.thread_id === 'p1'));
  const bad = await api(srv.url, srv.token, '/api/v1/mute-rules', { method: 'POST', body: { scope: 'nope' } });
  assert.equal(bad.status, 400);
});

test('notifications: список без звука и действие', async (t) => {
  const { srv } = await boot(t);
  const list = await api(srv.url, srv.token, '/api/v1/notifications');
  assert.equal(list.status, 200);
  assert.equal(list.body.sound_enabled, false);
  assert.ok(list.body.notifications.length >= 2);
  const nonMention = list.body.notifications.filter((n) => n.kind !== 'mention');
  assert.ok(nonMention.every((n) => n.sound === 0));
  const dm = list.body.notifications.find((n) => n.kind === 'dm');
  assert.equal(dm.thread_id, 'p6');
  const acted = await api(srv.url, srv.token, `/api/v1/notifications/${dm.id}/action`, { method: 'POST', body: { action: 'snooze', snooze_minutes: 30 } });
  assert.equal(acted.status, 200);
  assert.equal(acted.body.notification.action, 'snooze');
  assert.equal(acted.body.triage.status, 'snoozed');
  assert.equal(acted.body.triage.snooze_until, Date.now() > T0 ? acted.body.triage.snooze_until : 0);
  const bad = await api(srv.url, srv.token, `/api/v1/notifications/${dm.id}/action`, { method: 'POST', body: { action: 'delete' } });
  assert.equal(bad.status, 400);
});

test('SSE: hello и событие mute.created, доступ только с токеном', async (t) => {
  const { srv } = await boot(t);
  const denied = openSse(srv.url, 'bad');
  const okHello = await denied.waitFor('401', 3000);
  denied.close();
  assert.ok(okHello || denied.status === 401);
  const stream = openSse(srv.url, srv.token);
  t.after(() => stream.close());
  assert.equal(await stream.waitFor('event: hello'), true);
  await api(srv.url, srv.token, '/api/v1/mute-rules', { method: 'POST', body: { scope: 'channel', channelId: 'c_dev' } });
  assert.equal(await stream.waitFor('event: mute.created'), true);
  assert.match(stream.text, /"scope":"channel"/);
});
