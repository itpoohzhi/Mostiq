// Контрактные red-repro тесты: MmRealtimeClient, 2-фазная отправка с fail-closed HMAC и inbox first_preview/notify.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash } from 'node:crypto';
import { startServer, createCoreServer, buildInbox } from '../src/index.js';
import { seededDb, api, T0 } from './helpers.js';

const signConsent = (secret, { confirm_token, channel_id, root_id, text_sha256 }) =>
  createHmac('sha256', secret).update(`${confirm_token}:${channel_id}:${root_id}:${text_sha256}`).digest('hex');

const sha256Hex = (text) => createHash('sha256').update(String(text)).digest('hex');

function makeFakeWsClass(frames) {
  return class FakeWebSocket {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    listeners = new Map();
    constructor(url) { this.url = url; queueMicrotask(() => this.#emit('open', {})); }
    addEventListener(ev, fn) { this.listeners.set(ev, [...(this.listeners.get(ev) || []), fn]); }
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; this.#emit('close', { code: 1000 }); }
    emitMessage(obj) { this.#emit('message', { data: JSON.stringify(obj) }); }
    #emit(ev, arg) { for (const fn of this.listeners.get(ev) || []) fn(arg); }
    static attachLast(instance) { frames.push(instance); }
  };
}

test('MmRealtimeClient: WS auth, posted upsert dedup, reconnect backoff и snapshot', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const { MmRealtimeClient } = await import('../src/mm-realtime.js');
  const sockets = [];
  const BaseWs = makeFakeWsClass(sockets);
  class TrackedWs extends BaseWs { constructor(u) { super(u); sockets.push(this); } }
  let syncCalls = 0;
  const client = new MmRealtimeClient({
    db: ctx.db, dataDir: ctx.dir, WebSocketImpl: TrackedWs,
    syncFn: async () => { syncCalls += 1; return { ok: true }; },
    mmUrl: 'https://mm.example.ru', mmToken: 'mm-tok', backoffBaseMs: 5,
  });
  t.after(() => client.stop());
  await client.start();
  assert.equal(sockets.length, 1);
  sockets[0].emitMessage({ event: 'hello', seq: 0, data: { server_version: '9.0' } });
  assert.equal(sockets[0].sent[0].action, 'authentication_challenge');
  assert.equal(sockets[0].sent[0].data.token, 'mm-tok');
  const post = { id: 'p_ws1', channel_id: 'c_dev', root_id: 'p1', user_id: 'u_anna', create_at: T0 + 900_000, update_at: T0 + 900_000, message: 'WS msg' };
  const ev = { event: 'posted', seq: 1, data: { post: JSON.stringify(post) } };
  sockets[0].emitMessage(ev);
  sockets[0].emitMessage(ev);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM posts WHERE id = ?').get('p_ws1').c, 1);
  assert.equal(typeof client.getSnapshot().status, 'string');
  sockets[0].close();
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(sockets.length >= 2 || syncCalls >= 1);
});

test('prepare по SQLite выдаёт доверенный preview и TTL 120s', async (t) => {
  const ctx = seededDb();
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, env: { ...process.env, MM_SEND_IPC_SECRET: 'sec-1' } });
  t.after(async () => { await srv.close(); ctx.close(); });
  const { status, body } = await api(srv.url, srv.token, '/api/v1/mm/send/prepare', {
    method: 'POST', body: { thread_id: 'p1', text: 'Привет команде' },
  });
  assert.equal(status, 200);
  assert.ok(body.confirm_token);
  assert.equal(body.channel_id, 'c_dev');
  assert.equal(body.root_id, 'p1');
  assert.equal(body.channel_name, 'Разработка');
  assert.ok(body.recipient_label);
  assert.ok(body.text_preview.includes('Привет команде'));
  assert.equal(body.text_sha256, sha256Hex('Привет команде'));
  assert.ok(body.ttl_sec === 120 || (body.expires_at && body.expires_at > Date.now()));
});

test('send без confirmed=true -> 400 MM_SEND_CONFIRMATION_REQUIRED', async (t) => {
  const ctx = seededDb();
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, env: { ...process.env, MM_SEND_IPC_SECRET: 'sec-2' } });
  t.after(async () => { await srv.close(); ctx.close(); });
  const prep = await api(srv.url, srv.token, '/api/v1/mm/send/prepare', { method: 'POST', body: { thread_id: 'p1', text: 'hi' } });
  assert.equal(prep.status, 200);
  const res = await api(srv.url, srv.token, '/api/v1/threads/p1/send', {
    method: 'POST', body: { confirm_token: prep.body.confirm_token, text: 'hi', confirmed: false },
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'MM_SEND_CONFIRMATION_REQUIRED');
});

test('при пустом/незаданном MM_SEND_IPC_SECRET -> безусловно 403 MM_SEND_IPC_REQUIRED', async (t) => {
  const ctx = seededDb();
  const env = { ...process.env };
  delete env.MM_SEND_IPC_SECRET;
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, env });
  t.after(async () => { await srv.close(); ctx.close(); });
  const res = await api(srv.url, srv.token, '/api/v1/threads/p1/send', {
    method: 'POST',
    headers: { 'x-mostiq-send-consent': 'forged-header' },
    body: { confirm_token: 'tok', confirmed: true, text: 'hi' },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, 'MM_SEND_IPC_REQUIRED');
});

test('без валидного confirm_token или без валидного HMAC -> 403 MM_SEND_CONSENT_REQUIRED', async (t) => {
  const ctx = seededDb();
  const secret = 'ipc-secret-32bytes';
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, env: { ...process.env, MM_SEND_IPC_SECRET: secret } });
  t.after(async () => { await srv.close(); ctx.close(); });
  const prep = await api(srv.url, srv.token, '/api/v1/mm/send/prepare', { method: 'POST', body: { thread_id: 'p1', text: 'ok' } });
  assert.equal(prep.status, 200);
  const noHmac = await api(srv.url, srv.token, '/api/v1/threads/p1/send', {
    method: 'POST', body: { confirm_token: prep.body.confirm_token, confirmed: true, text: 'ok' },
  });
  assert.equal(noHmac.status, 403);
  assert.equal(noHmac.body.error, 'MM_SEND_CONSENT_REQUIRED');
  const badTok = await api(srv.url, srv.token, '/api/v1/threads/p1/send', {
    method: 'POST',
    headers: { 'x-mostiq-send-consent': signConsent(secret, { ...prep.body, confirm_token: 'wrong' }) },
    body: { confirm_token: 'wrong', confirmed: true, text: 'ok' },
  });
  assert.equal(badTok.status, 403);
  assert.equal(badTok.body.error, 'MM_SEND_CONSENT_REQUIRED');
});

test('валидные token + HMAC -> 200, повторное использование токена -> 403', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const secret = 'ipc-secret-ok';
  const { sendMmReply } = await import('../src/mm-send.js');
  assert.equal(typeof sendMmReply, 'function');
  const srv = await startServer({
    db: ctx.db, dataDir: ctx.dir, env: { ...process.env, MM_SEND_IPC_SECRET: secret },
    mmSendFetch: async () => new Response(JSON.stringify({ id: 'p_sent1', channel_id: 'c_dev', root_id: 'p1', user_id: 'u_me', create_at: T0 + 999_000, message: 'Отправлено' }), { status: 201 }),
  });
  t.after(() => srv.close());
  const prep = await api(srv.url, srv.token, '/api/v1/mm/send/prepare', { method: 'POST', body: { thread_id: 'p1', text: 'Отправлено' } });
  const hmac = signConsent(secret, prep.body);
  const okRes = await api(srv.url, srv.token, '/api/v1/threads/p1/send', {
    method: 'POST', headers: { 'x-mostiq-send-consent': hmac },
    body: { confirm_token: prep.body.confirm_token, confirmed: true, text: 'Отправлено', root_id: prep.body.root_id },
  });
  assert.equal(okRes.status, 200);
  const replay = await api(srv.url, srv.token, '/api/v1/threads/p1/send', {
    method: 'POST', headers: { 'x-mostiq-send-consent': hmac },
    body: { confirm_token: prep.body.confirm_token, confirmed: true, text: 'Отправлено' },
  });
  assert.equal(replay.status, 403);
  assert.equal(replay.body.error, 'MM_SEND_CONSENT_REQUIRED');
});

test('DI consentVerifier в createCoreServer разрешает изолированный тест без env-секрета', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const { server } = createCoreServer({
    db: ctx.db, dataDir: ctx.dir, token: 'di-tok', env: {},
    consentVerifier: () => ({ ok: true }),
  });
  assert.ok(server);
});

test('inbox возвращает first_preview и флаги notify/sound канала', (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const inbox = buildInbox(ctx.db, { now: T0 + 1_000_000 });
  const item = inbox.items.find((i) => i.thread_id === 'p1');
  assert.ok(item);
  assert.match(item.first_preview, /Падает сборка/);
  assert.equal(typeof item.channel_notify_enabled, 'number');
  assert.equal(typeof item.channel_sound_enabled, 'number');
});

test('F-021: post_deleted с JSON-строкой data.post и строковый numeric ID корректно удаляются', async (t) => {
  const { MmRealtimeClient } = await import('../src/mm-realtime.js');
  const ctx = seededDb();
  t.after(() => ctx.close());
  const events = [];
  const sockets = [];
  class WsMock extends EventTarget {
    constructor() { super(); sockets.push(this); }
    send() {}
    close() { this.dispatchEvent(new Event('close')); }
  }
  const rt = new MmRealtimeClient({
    db: ctx.db, dataDir: ctx.dir, WebSocketImpl: WsMock,
    mmUrl: 'https://mm.sberdevices.ru', mmToken: 'tok',
    emit: (type, data) => events.push({ type, ...data }),
  });
  await rt.start();
  const ws = sockets[0];
  ws.dispatchEvent(new Event('open'));
  ws.dispatchEvent(Object.assign(new Event('message'), {
    data: JSON.stringify({ event: 'posted', data: { post: JSON.stringify({ id: 'p_del', channel_id: 'c_dev', root_id: 'p1', user_id: 'u_other', create_at: T0 + 5000, message: 'Временный' }) } }),
  }));
  assert.ok(ctx.db.prepare('SELECT id FROM posts WHERE id = ?').get('p_del'));
  ws.dispatchEvent(Object.assign(new Event('message'), {
    data: JSON.stringify({ event: 'post_deleted', data: { post: JSON.stringify({ id: 'p_del', channel_id: 'c_dev', root_id: 'p1' }) } }),
  }));
  assert.equal(ctx.db.prepare('SELECT id FROM posts WHERE id = ?').get('p_del'), undefined);
  assert.ok(events.some((e) => e.type === 'thread_updated' && e.deleted === true && e.post_id === 'p_del'));
  rt.stop();
});

test('F-016 & F-001: устаревший сокет при restart не запускает reconnect; prepareMmSend раскрывает усечение >1000', async (t) => {
  const { MmRealtimeClient } = await import('../src/mm-realtime.js');
  const ctx = seededDb();
  t.after(() => ctx.close());
  const sockets = [];
  class AsyncCloseWs extends EventTarget {
    closed = false;
    constructor() { super(); sockets.push(this); }
    send() {}
    close() { this.closed = true; }
  }
  const rt = new MmRealtimeClient({
    db: ctx.db, dataDir: ctx.dir, WebSocketImpl: AsyncCloseWs,
    mmUrl: 'https://mm.sberdevices.ru', mmToken: 'tok', backoffBaseMs: 5, backoffMaxMs: 10,
  });
  await rt.start();
  const ws1 = sockets[0];
  await rt.start(); // повторный start поверх активного сокета
  assert.equal(ws1.closed, true);
  const ws2 = sockets[1];
  ws2.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({ event: 'hello', data: { server_version: '9.0' } }) }));
  ws1.dispatchEvent(new Event('close')); // запоздавший close от ws1 игнорируется
  assert.equal(rt.getStatusSnapshot().status, 'connected');
  assert.equal(sockets.length, 2);
  rt.stop();

  const { prepareMmSend } = await import('../src/mm-send.js');
  const prepLong = prepareMmSend(ctx.db, { thread_id: 'p1', text: 'x'.repeat(1200) });
  assert.equal(prepLong.text_length, 1200);
  assert.equal(prepLong.text_truncated, true);
  assert.equal(prepLong.text_preview.length, 1000);
});

test('F-012: prepareMmSend сохраняет и валидирует root_id при канальной отправке', async (t) => {
  const { prepareMmSend } = await import('../src/mm-send.js');
  const ctx = seededDb();
  t.after(() => ctx.close());

  const prepReply = prepareMmSend(ctx.db, { channel_id: 'c_dev', root_id: 'p1', text: 'ответ в ленте' });
  assert.equal(prepReply.channel_id, 'c_dev');
  assert.equal(prepReply.root_id, 'p1');

  const prepChannelRoot = prepareMmSend(ctx.db, { channel_id: 'c_dev', text: 'корневой пост' });
  assert.equal(prepChannelRoot.root_id, '');

  ctx.db.prepare("INSERT OR IGNORE INTO channels (id, team_id, type, name) VALUES ('c_other', 't1', 'O', 'other')").run();
  assert.throws(
    () => prepareMmSend(ctx.db, { channel_id: 'c_other', root_id: 'p1', text: 'чужой канал' }),
    (e) => e.status === 400 && e.code === 'MM_ROOT_CHANNEL_MISMATCH',
  );
  assert.throws(
    () => prepareMmSend(ctx.db, { channel_id: 'c_dev', root_id: 'no_such_post', text: 'нет поста' }),
    (e) => e.status === 404 && e.code === 'MM_ROOT_POST_NOT_FOUND',
  );
});
