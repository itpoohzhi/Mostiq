import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createCoreServer, startServer } from '../src/server.js';
import { assertReadOnlyMm, assertConfirmedMmWrite } from '../src/mm-ro.js';
import { seededDb, api, T0 } from './helpers.js';

async function boot(t) {
  const ctx = seededDb();
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, port: 0, env: {} });
  t.after(async () => { await srv.close(); ctx.close(); });
  return { ctx, srv };
}

test('обязательный Bearer-токен и файл 0600', async (t) => {
  const { ctx, srv } = await boot(t);
  const tokenFile = path.join(ctx.dir, 'server-token');
  assert.ok(existsSync(tokenFile));
  assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
  assert.equal((await api(srv.url, '', '/api/v1/health')).status, 401);
  assert.equal((await api(srv.url, 'wrong-token', '/api/v1/health')).status, 401);
  const okRes = await api(srv.url, srv.token, '/api/v1/health');
  assert.equal(okRes.status, 200);
  assert.equal(okRes.body.read_only_mm, true);
  assert.equal(okRes.body.sound_enabled, false);
  assert.equal(okRes.body.data_dir, ctx.dir);
  assert.ok(existsSync(ctx.file) && ctx.file.startsWith(ctx.dir));
});

test('inbox, thread и раскрытие бурста в один запрос', async (t) => {
  const { srv } = await boot(t);
  const inbox = await api(srv.url, srv.token, '/api/v1/inbox');
  assert.equal(inbox.status, 200);
  assert.ok(inbox.body.items.length >= 3);
  const item = inbox.body.items.find((i) => i.thread_id === 'p1');
  assert.equal(item.channel_name, 'Разработка');
  assert.equal(item.bursts[0].count, 3);
  assert.equal(item.hidden, false);
  const collapsed = await api(srv.url, srv.token, '/api/v1/threads/p1');
  const burst = collapsed.body.items.find((i) => i.type === 'burst');
  assert.equal(burst.count, 3);
  assert.equal(burst.expanded, false);
  assert.equal(burst.posts.length, 1);
  const expanded = await api(srv.url, srv.token, '/api/v1/threads/p1?expand_bursts=1');
  const expandedBurst = expanded.body.items.find((i) => i.type === 'burst');
  assert.equal(expandedBurst.expanded, true);
  assert.equal(expandedBurst.posts.length, 3);
  assert.equal(expanded.body.posts_count, 5);
});

test('search, explain, passport GET и 404/405', async (t) => {
  const { srv } = await boot(t);
  const found = await api(srv.url, srv.token, '/api/v1/search?q=кэш');
  assert.equal(found.status, 200);
  assert.equal(found.body.groups[0].thread_id, 'p1');
  const explain = await api(srv.url, srv.token, '/api/v1/threads/p1/explain');
  assert.equal(explain.status, 200);
  assert.match(explain.body.why_hidden, /Видно/);
  assert.deepEqual(explain.body.matched_rules, []);
  assert.equal((await api(srv.url, srv.token, '/api/v1/threads/p1/passport')).status, 404);
  assert.equal((await api(srv.url, srv.token, '/api/v1/threads/unknown')).status, 404);
  assert.equal((await api(srv.url, srv.token, '/api/v1/nope')).status, 404);
  assert.equal((await api(srv.url, srv.token, '/api/v1/health', { method: 'POST', body: {} })).status, 405);
});

test('DM-имена в inbox и сервер только на loopback', async (t) => {
  const { srv } = await boot(t);
  const inbox = await api(srv.url, srv.token, '/api/v1/inbox');
  const dm = inbox.body.items.find((i) => i.thread_id === 'p6');
  assert.equal(dm.channel_name, 'Анна Иванова');
  assert.equal(dm.channel_type, 'D');
  await assert.rejects(() => startServer({ db: {}, host: '0.0.0.0' }), /SERVER_NON_LOOPBACK/);
  assert.throws(() => assertReadOnlyMm('https://mm.sberdevices.ru/api/v4/posts', 'POST'), /MM_WRITE_FORBIDDEN/);
  assert.throws(() => assertReadOnlyMm('https://evil.example.com/api/v4/posts', 'GET'), /MM_HOST_FORBIDDEN/);
  assert.equal(assertReadOnlyMm('https://mm.sberdevices.ru/api/v4/users/me', 'GET').pathname, '/api/v4/users/me');
  assert.throws(() => assertConfirmedMmWrite('https://mm.sberdevices.ru/api/v4/posts', { method: 'POST', confirmed: false }), /MM_SEND_CONFIRMATION_REQUIRED/);
  assert.throws(() => assertConfirmedMmWrite('https://mm.sberdevices.ru/api/v4/posts', { method: 'PUT', confirmed: true }), /MM_WRITE_FORBIDDEN/);
  assert.throws(() => assertConfirmedMmWrite('https://mm.sberdevices.ru/api/v4/channels', { method: 'POST', confirmed: true }), /MM_WRITE_PATH_FORBIDDEN/);
  assert.equal(assertConfirmedMmWrite('https://mm.sberdevices.ru/api/v4/posts', { method: 'POST', confirmed: true }).pathname, '/api/v4/posts');
  assert.equal(T0 > 0, true);
});

test('AD-001: fail-closed MM_SEND_IPC_SECRET, /mm/send/prepare из SQLite, HMAC и DI consentVerifier', async (t) => {
  const { srv } = await boot(t);
  const noSecret = await api(srv.url, srv.token, '/api/v1/threads/p1/send', {
    method: 'POST', headers: { 'x-mostiq-send-consent': 'forged' }, body: { confirm_token: 't', confirmed: true, text: 'hi' },
  });
  assert.equal(noSecret.status, 403);
  assert.equal(noSecret.body.error, 'MM_SEND_IPC_REQUIRED');

  const ctxEmpty = seededDb();
  const srvEmpty = await startServer({ db: ctxEmpty.db, dataDir: ctxEmpty.dir, port: 0, env: { MM_SEND_IPC_SECRET: '   ' } });
  t.after(async () => { await srvEmpty.close(); ctxEmpty.close(); });
  const emptySecret = await api(srvEmpty.url, srvEmpty.token, '/api/v1/threads/p1/send', {
    method: 'POST', headers: { 'x-mostiq-send-consent': 'forged' }, body: { confirm_token: 't', confirmed: true, text: 'hi' },
  });
  assert.equal(emptySecret.status, 403);
  assert.equal(emptySecret.body.error, 'MM_SEND_IPC_REQUIRED');

  const ctxSec = seededDb();
  const secret = 'server-test-ipc-secret';
  const srvSec = await startServer({ db: ctxSec.db, dataDir: ctxSec.dir, port: 0, env: { MM_SEND_IPC_SECRET: secret } });
  t.after(async () => { await srvSec.close(); ctxSec.close(); });
  const prep = await api(srvSec.url, srvSec.token, '/api/v1/mm/send/prepare', { method: 'POST', body: { thread_id: 'p1', text: 'Тест' } });
  assert.equal(prep.status, 200);
  assert.equal(prep.body.channel_id, 'c_dev');
  assert.equal(prep.body.root_id, 'p1');
  assert.equal(prep.body.channel_name, 'Разработка');
  assert.equal(prep.body.text_sha256, createHash('sha256').update('Тест').digest('hex'));
  const badHmac = await api(srvSec.url, srvSec.token, '/api/v1/threads/p1/send', {
    method: 'POST', headers: { 'x-mostiq-send-consent': createHmac('sha256', 'wrong').update('x').digest('hex') },
    body: { confirm_token: prep.body.confirm_token, confirmed: true, text: 'Тест' },
  });
  assert.equal(badHmac.status, 403);
  assert.equal(badHmac.body.error, 'MM_SEND_CONSENT_REQUIRED');

  const ctxDi = seededDb();
  t.after(() => ctxDi.close());
  const core = createCoreServer({
    db: ctxDi.db, dataDir: ctxDi.dir, token: 'di-tok', env: {},
    consentVerifier: ({ consent_header }) => ({ ok: consent_header === 'di-allow' }),
    mmSendFetch: async () => new Response(JSON.stringify({ id: 'p_di', channel_id: 'c_dev', root_id: 'p1', user_id: 'u_me', create_at: T0 + 1, message: 'DI' }), { status: 201 }),
  });
  await new Promise((resolve) => core.server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => core.server.close(resolve)));
  const diUrl = `http://127.0.0.1:${core.server.address().port}`;
  const diPrep = await api(diUrl, 'di-tok', '/api/v1/mm/send/prepare', { method: 'POST', body: { thread_id: 'p1', text: 'DI' } });
  const diSend = await api(diUrl, 'di-tok', '/api/v1/threads/p1/send', {
    method: 'POST', headers: { 'x-mostiq-send-consent': 'di-allow' },
    body: { confirm_token: diPrep.body.confirm_token, confirmed: true, text: 'DI' },
  });
  assert.equal(diSend.status, 200);
});
