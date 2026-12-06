// Безопасность HTTP-слоя presence/avatar: statuses по id и HMAC confirm_token над status:ts:nonce.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { startServer } from '../src/index.js';
import { saveMmSession } from '../src/mm-session.js';
import { CORE_STARTED_AT, MM_PRESENCE_NONCE_TTL_MS } from '../src/mm-ro.js';
import { seededDb, api } from './helpers.js';
import { isBlockedIp, registerPresenceRoutes } from '../src/api-presence.js';

const MM_URL = 'https://mm.sberdevices.ru';
const TOKEN = 'tok-mm-secret-9f3a';
const COOKIE = 'up-cookie-7c1d';
const SECRET = 'presence-ipc-secret';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const UPSTREAM_RE = /\/api\/v4\/users\/(status\/ids|ids|[^/]+\/(image|status))/;
const sign = (secret, { status, ts, nonce }) =>
  createHmac('sha256', secret).update(`${status}:${ts}:${nonce}`).digest('hex');
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const rawGet = (srv, pathname, auth = true) => fetch(srv.url + pathname, { headers: auth ? { authorization: `Bearer ${srv.token}` } : {} });

async function boot(t, { withSecret = true } = {}) {
  const ctx = seededDb();
  const previousSecret = process.env.MM_SEND_IPC_SECRET;
  if (withSecret) process.env.MM_SEND_IPC_SECRET = SECRET;
  else delete process.env.MM_SEND_IPC_SECRET;
  t.after(() => {
    if (previousSecret === undefined) delete process.env.MM_SEND_IPC_SECRET;
    else process.env.MM_SEND_IPC_SECRET = previousSecret;
  });
  const calls = [];
  const env = { ...process.env, MM_SEND_IPC_SECRET: SECRET };
  if (!withSecret) delete env.MM_SEND_IPC_SECRET;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: u, method: init.method || 'GET', headers: init.headers || {}, body });
    if (u.endsWith('/users/me')) return jsonRes({ id: 'u_me', username: 'me' });
    if (u.endsWith('/users/status/ids')) return jsonRes(body.map((id) => ({ user_id: id, status: 'online', manual: false, last_activity_at: 1 })));
    if (u.endsWith('/users/ids')) return jsonRes(body.map((id) => ({ id, username: id, email: `${id}@corp.ru`, props: {} })));
    if (u.endsWith('/users/u_missing/image')) return jsonRes({ message: `no image for ${TOKEN}` }, 404);
    if (u.endsWith('/image')) {
      return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png', 'set-cookie': `MMAUTHTOKEN=${COOKIE}; Path=/`, 'x-mm-token': TOKEN } });
    }
    if (init.method === 'PUT' && u.endsWith('/users/me/status')) return jsonRes({ user_id: 'u_me', status: body.status });
    return jsonRes({ message: 'not found' }, 404);
  };
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, env, fetchImpl });
  t.after(async () => { await srv.close(); ctx.close(); });
  await saveMmSession(ctx.db, ctx.dir, { mm_url: MM_URL, token: TOKEN }, { fetchImpl: async () => jsonRes({ id: 'u_me', username: 'me' }) });
  const upstream = () => calls.filter((c) => UPSTREAM_RE.test(c.url));
  const statusPuts = () => calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/users/me/status'));
  return { srv, ctx, calls, upstream, statusPuts };
}

// Подготавливает подписанное тело PUT; overrides намеренно применяются после подписи.
let nonceSeq = 0;
function consent(env, status, overrides = {}) {
  const fields = { status, ts: Date.now(), nonce: `n-${Date.now()}-${nonceSeq += 1}` };
  const body = { ...fields, confirmed: true, confirm_token: sign(SECRET, fields), ...overrides };
  return { body, headers: {} };
}
const putMe = (env, { body, headers }) => api(env.srv.url, env.srv.token, '/api/presence/me', { method: 'PUT', body, headers });

test('GET /api/presence: валидные id -> 200 DTO без секретов, один батч в апстрим, Bearer только апстриму', async (t) => {
  const env = await boot(t);
  const res = await api(env.srv.url, env.srv.token, '/api/presence?userIds=u_anna,u_bob,u-3');
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body.statuses).sort(), ['u-3', 'u_anna', 'u_bob']);
  for (const row of Object.values(res.body.statuses)) assert.deepEqual(row, { status: 'online', customStatus: null });
  const wire = JSON.stringify(res.body);
  for (const secret of [TOKEN, 'MMAUTHTOKEN', 'Bearer', '@corp.ru']) assert.ok(!wire.includes(secret), secret);
  const batch = env.upstream().filter((c) => c.url.endsWith('/users/status/ids'));
  assert.equal(batch.length, 1);
  assert.equal(batch[0].headers.authorization, `Bearer ${TOKEN}`);
});

test('GET /api/presence: пусто/без userIds/небезопасные символы/дубль-запятые -> 400 и ноль вызовов апстрима', async (t) => {
  const env = await boot(t);
  const bad = ['', '?userIds=', '?userIds=,', '?userIds=u_anna,,u_bob', '?userIds=u_anna,../etc/passwd', '?userIds=a%20b',
    '?userIds=u_anna;x', '?userIds=u.anna', '?userIds=%2e%2e', '?userIds=u_anna%2Cu_bob%0A'];
  for (const q of bad) {
    const res = await api(env.srv.url, env.srv.token, `/api/presence${q}`);
    assert.equal(res.status, 400, `query=${q}`);
  }
  assert.equal(env.upstream().length, 0);
});

test('GET /api/presence: лимит 100 id — 100 проходит одним батчем, 101 -> 400', async (t) => {
  const env = await boot(t);
  const ids = (n) => Array.from({ length: n }, (_, i) => `u${i}`).join(',');
  const ok = await api(env.srv.url, env.srv.token, `/api/presence?userIds=${ids(100)}`);
  assert.equal(ok.status, 200);
  assert.equal(Object.keys(ok.body.statuses).length, 100);
  const before = env.upstream().length;
  const tooMany = await api(env.srv.url, env.srv.token, `/api/presence?userIds=${ids(101)}`);
  assert.equal(tooMany.status, 400);
  assert.equal(env.upstream().length, before, '101 id не доходят до апстрима');
});

test('GET /api/users/:id/avatar: проксирует байты, но не пробрасывает cookie/токены апстрима', async (t) => {
  const env = await boot(t);
  const res = await rawGet(env.srv, '/api/users/u_anna/avatar');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'private, max-age=300');
  assert.match(res.headers.get('content-type') || '', /^image\//);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), PNG);
  for (const header of ['set-cookie', 'authorization', 'x-mm-token', 'cookie']) assert.equal(res.headers.get(header), null, header);
  const dump = JSON.stringify([...res.headers.entries()]);
  assert.ok(!dump.includes(TOKEN) && !dump.includes(COOKIE));
  const [call] = env.upstream().filter((c) => c.url.endsWith('/image'));
  assert.equal(call.url, `${MM_URL}/api/v4/users/u_anna/image`);
  assert.equal(call.method, 'GET');
  assert.equal(call.headers.authorization, `Bearer ${TOKEN}`);
});

test('GET /api/users/:id/avatar: небезопасный id -> 400 без апстрима; ошибка апстрима не светит токен', async (t) => {
  const env = await boot(t);
  for (const id of ['a.b', 'a%20b', 'x;y', 'u_anna%0d%0ax', 'a%5Cb']) {
    const res = await rawGet(env.srv, `/api/users/${id}/avatar`);
    assert.equal(res.status, 400, `id=${id}`);
  }
  assert.equal(env.upstream().length, 0);
  const missing = await rawGet(env.srv, '/api/users/u_missing/avatar');
  assert.ok([404, 502].includes(missing.status), `status=${missing.status}`);
  const text = await missing.text();
  assert.ok(!text.includes(TOKEN) && !text.includes(COOKIE));
});

test('без Core Bearer-токена presence/avatar/PUT закрыты -> 401 и ноль вызовов апстрима', async (t) => {
  const env = await boot(t);
  assert.equal((await rawGet(env.srv, '/api/presence?userIds=u_anna', false)).status, 401);
  assert.equal((await rawGet(env.srv, '/api/users/u_anna/avatar', false)).status, 401);
  const put = await fetch(`${env.srv.url}/api/presence/me`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status: 'away' }) });
  assert.equal(put.status, 401);
  assert.equal(env.upstream().length, 0);
});

test('PUT /api/presence/me: валидный consent (токен + HMAC + свежий ts + новый nonce) -> 200 и один PUT /users/me/status', async (t) => {
  const env = await boot(t);
  const res = await putMe(env, consent(env, 'away'));
  assert.equal(res.status, 200);
  assert.ok(!JSON.stringify(res.body).includes(TOKEN));
  assert.equal(env.statusPuts().length, 1);
  assert.equal(env.statusPuts()[0].url, `${MM_URL}/api/v4/users/me/status`);
  assert.equal(env.statusPuts()[0].body.status, 'away');
  assert.equal(env.statusPuts()[0].headers.authorization, `Bearer ${TOKEN}`);
});

test('PUT /api/presence/me: без confirm_token / без согласия / чужой HMAC / подпись на другой статус -> 403, апстрим не вызван', async (t) => {
  const env = await boot(t);
  const noToken = consent(env, 'away');
  delete noToken.body.confirm_token;
  assert.equal((await putMe(env, noToken)).status, 403, 'нет confirm_token');

  const noConsent = consent(env, 'away', { confirmed: false });
  assert.equal((await putMe(env, noConsent)).status, 403, 'нет явного согласия');

  const wrongKey = consent(env, 'away');
  wrongKey.body.confirm_token = sign('other-secret', wrongKey.body);
  assert.equal((await putMe(env, wrongKey)).status, 403, 'подпись чужим секретом');

  const otherStatus = consent(env, 'away');
  assert.equal((await putMe(env, { body: { ...otherStatus.body, status: 'dnd' }, headers: otherStatus.headers })).status, 403, 'токен привязан к away, не к dnd');

  const bogus = consent(env, 'away', { confirm_token: 'mmsend_not-issued' });
  assert.equal((await putMe(env, bogus)).status, 403, 'токен не выдавался');
  assert.equal(env.statusPuts().length, 0);
});

test('PUT /api/presence/me: просроченный токен, ts до старта ядра, повтор nonce и replay токена -> 403 без апстрима', async (t) => {
  const env = await boot(t);
  const expired = consent(env, 'dnd');
  expired.body.ts = Date.now() - MM_PRESENCE_NONCE_TTL_MS;
  expired.body.confirm_token = sign(SECRET, expired.body);
  assert.equal((await putMe(env, expired)).status, 403, 'токен старше TTL');

  const preStart = consent(env, 'dnd', { ts: CORE_STARTED_AT - 1 });
  preStart.body.confirm_token = sign(SECRET, preStart.body);
  assert.equal((await putMe(env, preStart)).status, 403, 'ts < CORE_STARTED_AT');
  assert.equal(env.statusPuts().length, 0);

  const first = consent(env, 'online', { nonce: 'nonce-replay-1' });
  first.body.confirm_token = sign(SECRET, first.body);
  assert.equal((await putMe(env, first)).status, 200);
  assert.equal((await putMe(env, first)).status, 403, 'тот же токен повторно');
  const sameNonce = consent(env, 'online', { nonce: 'nonce-replay-1' });
  sameNonce.body.confirm_token = sign(SECRET, sameNonce.body);
  assert.equal((await putMe(env, sameNonce)).status, 403, 'новый токен, но nonce уже использован');
  assert.equal(env.statusPuts().length, 1, 'в апстрим ушёл только первый валидный PUT');
});

test('PUT /api/presence/me: статус вне online|away|dnd|offline -> 400 без апстрима и без выдачи доступа', async (t) => {
  const env = await boot(t);
  for (const status of ['invisible', 'ONLINE', ' away', '', 'online;drop', 123, null, ['away']]) {
    const res = await putMe(env, consent(env, 'online', { status }));
    assert.equal(res.status, 400, `status=${JSON.stringify(status)}`);
  }
  const noStatus = consent(env, 'online');
  delete noStatus.body.status;
  assert.equal((await putMe(env, noStatus)).status, 400, 'status отсутствует');
  assert.equal(env.statusPuts().length, 0);
});

test('PUT /api/presence/me: без MM_SEND_IPC_SECRET и без verifier — fail-closed 403, апстрим не вызван', async (t) => {
  const env = await boot(t, { withSecret: false });
  const res = await putMe(env, consent(env, 'away'));
  assert.equal(res.status, 403);
  assert.equal(env.statusPuts().length, 0);
});

test('C-16: GET /api/media/proxy-icon отклоняет http:, loopback/private IP и отсутствие Bearer', async (t) => {
  const env = await boot(t);
  assert.equal((await rawGet(env.srv, '/api/media/proxy-icon?url=https%3A%2F%2Fexample.com%2Fa.png', false)).status, 401);
  assert.equal((await rawGet(env.srv, '/api/media/proxy-icon?url=http%3A%2F%2Fexample.com%2Fa.png')).status, 400);
  assert.equal((await rawGet(env.srv, '/api/media/proxy-icon?url=https%3A%2F%2F127.0.0.1%2Fa.png')).status, 403);
  assert.equal((await rawGet(env.srv, '/api/media/proxy-icon?url=https%3A%2F%2F10.0.0.1%2Fa.png')).status, 403);
});

test('F-001: isBlockedIp блокирует site-local fec0::/10 и расширенные IPv4-mapped формы IPv6', () => {
  for (const ip of ['fec0::1', 'feff::1', 'fef0:0:0:0:0:0:0:1', '0:0:0:0:0:ffff:7f00:1', '::ffff:127.0.0.1',
    '::127.0.0.1', '::', '::1', '0:0:0:0:0:0:0:1', 'fc00::1', 'fd12::1', 'fe80::1', 'febf::1', 'ff02::1',
    '100::1', '2001:db8::1', 'fe80::1%en0', '[::1]'.slice(1, -1)]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', 'fe7f::1', 'ff', '8.8.8.8']) {
    assert.equal(isBlockedIp(ip), ip === 'ff', ip);
  }
});

test('F-001: proxy-icon отвечает 403 PROXY_ICON_FORBIDDEN_IP для fec0::1/feff::1 (literal и через DNS), httpsRequest не вызывается', async () => {
  for (const addr of ['fec0::1', 'feff::1']) {
    for (const mode of ['literal', 'dns']) {
      let requests = 0;
      const routes = registerPresenceRoutes({
        db: null, dataDir: null,
        dnsLookup: async () => [{ address: addr, family: 6 }],
        httpsRequest: () => { requests += 1; throw new Error('не должен вызываться'); },
      });
      const url = mode === 'literal' ? `https://[${addr}]/icon.png` : 'https://icons.example.test/icon.png';
      await assert.rejects(
        routes.proxyIcon({ query: new URLSearchParams({ url }) }),
        (err) => err.status === 403 && err.code === 'PROXY_ICON_FORBIDDEN_IP',
        `${mode} ${addr}`,
      );
      assert.equal(requests, 0, `${mode} ${addr}: httpsRequest`);
    }
  }
});
