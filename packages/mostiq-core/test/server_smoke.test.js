import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SSE_EVENT_TYPES, startServer } from '../src/server.js';
import { materializeCrtThreads, normalizeCrtThread } from '../src/crt-projection.js';
import { emitNotification } from '../src/notifications.js';
import { api, jsonFetch, openSse, seededDb, T0 } from './helpers.js';

test('W15: core.lock recovery на мёртвом PID, отказ на живом и удаление при close()', async (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const lockPath = path.join(ctx.dir, 'core.lock');
  writeFileSync(lockPath, JSON.stringify({ pid: process.ppid, started_at: T0 }));
  await assert.rejects(
    () => startServer({ db: ctx.db, dataDir: ctx.dir, port: 0, env: {} }),
    (err) => err.code === 'CORE_LOCKED' && /EADDRINUSE/.test(err.message),
  );
  writeFileSync(lockPath, JSON.stringify({ pid: 999_999_999, started_at: T0 }));
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, port: 0, env: {} });
  assert.equal(existsSync(lockPath), true);
  assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).pid, process.pid);
  await srv.close();
  assert.equal(existsSync(lockPath), false);
  assert.equal(srv.indexer.getStatus().phase, 'stopped');
});

test('W15: indexer status/settings, chat sessions, diagnostics, triage v1 и CRT inbox', async (t) => {
  const ctx = seededDb();
  const fakeLlm = {
    baseUrl: 'http://127.0.0.1:11434/v1',
    async chatCompletion() { return { content: 'Локальный ответ ассистента', usage: { prompt_tokens: 5, completion_tokens: 4 } }; },
  };
  const srv = await startServer({
    db: ctx.db, dataDir: ctx.dir, port: 0, env: { MM_LLM_BASE_URL: fakeLlm.baseUrl }, llmClient: fakeLlm,
    fetchImpl: jsonFetch(() => ({ model: 'gpt-local', choices: [{ message: { content: 'Локальный ответ ассистента' } }] })),
    llmModelsFetch: jsonFetch(() => ({ data: [{ id: 'gpt-local' }] })),
  });
  t.after(async () => { await srv.close(); ctx.close(); });
  await srv.llmMonitor.probe();

  const st = await api(srv.url, srv.token, '/api/v1/indexer/status');
  assert.equal(st.status, 200);
  assert.equal(st.body.enabled, true);

  const putOff = await api(srv.url, srv.token, '/api/v1/settings/indexer', {
    method: 'PUT', body: { enabled: false, expected_revision: 1 },
  });
  assert.equal(putOff.status, 200);
  assert.equal(putOff.body.enabled, false);
  assert.equal(putOff.body.revision, 2);

  const putConflict = await api(srv.url, srv.token, '/api/v1/settings/indexer', {
    method: 'PUT', body: { enabled: true, expected_revision: 1 },
  });
  assert.equal(putConflict.status, 409);
  assert.equal(putConflict.body.error, 'REVISION_CONFLICT');

  const chatInit = await api(srv.url, srv.token, '/api/v1/chat/sessions/thread/p1');
  assert.equal(chatInit.status, 200);
  const sessionId = chatInit.body.session.session_id;
  const posted = await api(srv.url, srv.token, `/api/v1/chat/sessions/${sessionId}/messages`, {
    method: 'POST', body: { text: 'Что в треде?', client_message_id: 'cm_1' },
  });
  assert.equal(posted.status, 200);
  const msgs = await api(srv.url, srv.token, `/api/v1/chat/sessions/${sessionId}/messages`);
  assert.equal(msgs.status, 200);
  assert.ok(msgs.body.messages.length >= 2);

  const td = await api(srv.url, srv.token, '/api/v1/threads/p1/diagnostics');
  assert.equal(td.status, 200);
  assert.equal(td.body.thread_id, 'p1');
  const cd = await api(srv.url, srv.token, '/api/v1/channels/c_dev/diagnostics');
  assert.equal(cd.status, 200);
  assert.equal(cd.body.channel_id, 'c_dev');

  const reopen = await api(srv.url, srv.token, '/api/v1/threads/p1/triage', {
    method: 'POST', body: { action: 'reopen' },
  });
  assert.equal(reopen.status, 200);
  assert.equal(reopen.body.schema_version, 'thread_reply_state/v1');
  assert.equal(reopen.body.needs_reply, true);
  assert.equal(reopen.body.manual_reopen, true);
  const conflict = await api(srv.url, srv.token, '/api/v1/threads/p1/triage', {
    method: 'POST', body: { action: 'answer', expected_revision: 999 },
  });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error, 'REVISION_CONFLICT');
  const answer = await api(srv.url, srv.token, '/api/v1/threads/p1/triage', {
    method: 'POST', body: { action: 'answer', expectedRevision: reopen.body.revision },
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.body.schema_version, 'thread_reply_state/v1');
  assert.equal(answer.body.needs_reply, false);
  assert.ok(answer.body.answered_at > 0);

  materializeCrtThreads(ctx.db, [
    normalizeCrtThread({ id: 'p1', channel_id: 'c_dev', reply_count: 4, is_following: true, last_reply_at: T0 + 400_000, unread_replies: 1 }),
    normalizeCrtThread({ id: 'p7', channel_id: 'c_dev', reply_count: 1, is_following: true, last_reply_at: T0 + 600_000, unread_replies: 0 }),
  ], { now: T0 });
  const crtPage1 = await api(srv.url, srv.token, '/api/v1/inbox?tab=threads&limit=1&refresh=1');
  assert.equal(crtPage1.status, 200);
  assert.equal(crtPage1.body.crt_source, 'mm_crt');
  assert.equal(crtPage1.body.items[0].thread_id, 'p7');
  const crtPage2 = await api(srv.url, srv.token, `/api/v1/inbox?tab=threads&limit=1&cursor=${encodeURIComponent(crtPage1.body.next_cursor)}`);
  assert.equal(crtPage2.status, 200);
  assert.equal(crtPage2.body.items[0].thread_id, 'p1');
  const crtUnread = await api(srv.url, srv.token, '/api/v1/inbox?tab=threads&unread=1');
  assert.deepEqual(crtUnread.body.items.map((i) => i.thread_id), ['p1']);
  const allThreads = await api(srv.url, srv.token, '/api/v1/inbox?tab=all_threads');
  assert.equal(allThreads.status, 200);
  assert.equal(allThreads.body.crt_source, 'all_threads');
});

test('W15: notification.created SSE отдаёт полный notification/v1 DTO и SSE_EVENT_TYPES включает новые события', async (t) => {
  assert.ok(SSE_EVENT_TYPES.includes('indexer.status'));
  assert.ok(SSE_EVENT_TYPES.includes('chat.updated'));
  const ctx = seededDb();
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, port: 0, env: {} });
  const sse = openSse(srv.url, srv.token);
  t.after(async () => { sse.close(); await srv.close(); ctx.close(); });
  assert.equal(await sse.waitFor('event: hello'), true);

  emitNotification(ctx.db, {
    threadId: 'p1', channelId: 'c_dev', postId: 'p_sse_test', userId: 'u_anna',
    kind: 'mention', isMentioned: true, message: 'проверь @me',
  }, { now: T0 + 2_000_000, onNotify: srv.emitNotificationCreated });

  assert.equal(await sse.waitFor('event: notification.created'), true);
  const dataLine = sse.text.split('\n').find((l) => l.startsWith('data: ') && l.includes('notification.created'));
  assert.ok(dataLine);
  const payload = JSON.parse(dataLine.slice(6));
  assert.equal(payload.event, 'notification.created');
  assert.equal(payload.notification.schema_version, 'notification/v1');
  assert.equal(payload.notification.thread_id, 'p1');
  assert.equal(payload.play_sound, payload.notification.play_sound);
});
