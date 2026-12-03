// W0-03 (red-фаза): контракт mm-presence — батч-статусы, нормализация customStatus, TTL-кэш, отсутствие утечек.
// Контракт модуля ../src/mm-presence.js:
//   createPresenceService({ db, dataDir, fetchImpl, now, ttlMs }) -> { getPresence(userIds), clearCache() }
//   normalizeCustomStatus(raw, { now }) -> { emoji, text, expires_at } | null   (expires_at — epoch ms, 0 = бессрочно)
//   normalizePresenceStatus(raw) -> 'online' | 'away' | 'dnd' | 'offline'
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveMmSession } from '../src/mm-session.js';
import { getMmAvatar } from '../src/mm-avatar.js';
import { seededDb, T0 } from './helpers.js';

const MM_URL = 'https://mm.sberdevices.ru';
const TOKEN = 'tok-mm-secret-9f3a';
const TTL_MS = 30_000;
const load = () => import('../src/mm-presence.js');
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const STATUS_ROWS = {
  u_anna: { user_id: 'u_anna', status: 'dnd', manual: true, last_activity_at: T0 + 5 },
  u_bob: { user_id: 'u_bob', status: 'away', manual: false, last_activity_at: T0 + 7 },
  u_me: { user_id: 'u_me', status: 'online', manual: false, last_activity_at: T0 + 9 },
  u_odd: { user_id: 'u_odd', status: 'invisible', manual: false, last_activity_at: T0 + 11 },
};
const USER_ROWS = {
  u_anna: {
    id: 'u_anna', username: 'anna', email: 'anna@corp.ru', auth_data: 'ldap-secret', last_password_update: 1,
    props: { customStatus: JSON.stringify({ emoji: ':calendar:', text: '  На встрече  ', duration: 'today', expires_at: '2099-01-01T00:00:00Z' }) },
  },
  u_bob: { id: 'u_bob', username: 'bob', email: 'bob@corp.ru', props: {} },
  u_me: { id: 'u_me', username: 'me', props: { customStatus: JSON.stringify({ emoji: 'palm_tree', text: 'Отпуск', expires_at: '0001-01-01T00:00:00Z' }) } },
};

// Подключённая MM-сессия + stub апстрима, который пишет все вызовы.
async function setup(t, { connect = true, statusReply } = {}) {
  const ctx = seededDb();
  t.after(() => ctx.close());
  if (connect) {
    await saveMmSession(ctx.db, ctx.dir, { mm_url: MM_URL, token: TOKEN }, { fetchImpl: async () => jsonRes({ id: 'u_me', username: 'me' }) });
  }
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body });
    if (String(url).endsWith('/api/v4/users/status/ids')) {
      return statusReply ? statusReply() : jsonRes(body.filter((id) => STATUS_ROWS[id]).map((id) => STATUS_ROWS[id]));
    }
    if (String(url).endsWith('/api/v4/users/ids')) return jsonRes(body.filter((id) => USER_ROWS[id]).map((id) => USER_ROWS[id]));
    return jsonRes({ message: 'not found' }, 404);
  };
  const clock = { now: T0 };
  const { createPresenceService } = await load();
  const service = createPresenceService({ db: ctx.db, dataDir: ctx.dir, fetchImpl, now: () => clock.now, ttlMs: TTL_MS });
  const of = (suffix) => calls.filter((c) => c.url.endsWith(suffix));
  return { ctx, service, calls, clock, statusCalls: () => of('/users/status/ids'), userCalls: () => of('/users/ids') };
}

test('батч-запрос: один POST /api/v4/users/status/ids с дедупом id и Bearer только к апстриму', async (t) => {
  const { service, statusCalls, userCalls } = await setup(t);
  await service.getPresence(['u_anna', 'u_bob', 'u_anna', 'u_me']);
  assert.equal(statusCalls().length, 1);
  assert.equal(statusCalls()[0].method, 'POST');
  assert.equal(statusCalls()[0].url, `${MM_URL}/api/v4/users/status/ids`);
  assert.deepEqual(statusCalls()[0].body, ['u_anna', 'u_bob', 'u_me']);
  assert.equal(statusCalls()[0].headers.authorization, `Bearer ${TOKEN}`);
  assert.equal(userCalls().length, 1, 'customStatus берётся одним батчем POST /api/v4/users/ids');
  assert.deepEqual(userCalls()[0].body, ['u_anna', 'u_bob', 'u_me']);
});

test('DTO: ровно user_id/status/last_activity_at/custom_status; неизвестный статус -> offline; нет в ответе -> offline', async (t) => {
  const { service } = await setup(t);
  const dto = await service.getPresence(['u_anna', 'u_bob', 'u_me', 'u_odd', 'u_ghost']);
  const byId = Object.fromEntries(dto.map((row) => [row.user_id, row]));
  for (const row of dto) {
    assert.deepEqual(Object.keys(row).sort(), ['custom_status', 'last_activity_at', 'status', 'user_id']);
    assert.ok(['online', 'away', 'dnd', 'offline'].includes(row.status));
  }
  assert.equal(byId.u_anna.status, 'dnd');
  assert.equal(byId.u_bob.status, 'away');
  assert.equal(byId.u_me.status, 'online');
  assert.equal(byId.u_odd.status, 'offline');
  assert.equal(byId.u_anna.last_activity_at, T0 + 5);
  assert.deepEqual(byId.u_ghost, { user_id: 'u_ghost', status: 'offline', last_activity_at: 0, custom_status: null });
  assert.equal(byId.u_bob.custom_status, null);
});

test('customStatus: emoji без двоеточий, trim текста, expires_at в epoch ms, нулевая дата MM = бессрочно', async (t) => {
  const { service } = await setup(t);
  const byId = Object.fromEntries((await service.getPresence(['u_anna', 'u_me'])).map((row) => [row.user_id, row]));
  assert.deepEqual(byId.u_anna.custom_status, { emoji: 'calendar', text: 'На встрече', expires_at: Date.parse('2099-01-01T00:00:00Z') });
  assert.deepEqual(byId.u_me.custom_status, { emoji: 'palm_tree', text: 'Отпуск', expires_at: 0 });
});

test('normalizeCustomStatus: протухший, битый JSON, пустой и нестроковый ввод -> null', async () => {
  const { normalizeCustomStatus, normalizePresenceStatus } = await load();
  const now = () => T0;
  const json = (obj) => JSON.stringify(obj);
  assert.equal(normalizeCustomStatus(json({ emoji: 'x', text: 'старый', expires_at: new Date(T0 - 1000).toISOString() }), { now }), null);
  assert.equal(normalizeCustomStatus('{not-json', { now }), null);
  assert.equal(normalizeCustomStatus(json({ emoji: '', text: '   ' }), { now }), null);
  assert.equal(normalizeCustomStatus(undefined, { now }), null);
  assert.equal(normalizeCustomStatus(42, { now }), null);
  assert.deepEqual(normalizeCustomStatus({ emoji: 'a', text: 'объект' }, { now }), { emoji: 'a', text: 'объект', expires_at: 0 });
  assert.deepEqual(normalizeCustomStatus(json({ text: 'только текст' }), { now }), { emoji: '', text: 'только текст', expires_at: 0 });
  for (const ok of ['online', 'away', 'dnd', 'offline']) assert.equal(normalizePresenceStatus(ok), ok);
  for (const bad of ['invisible', 'ONLINE', '', null, undefined, 7]) assert.equal(normalizePresenceStatus(bad), 'offline');
});

test('TTL-кэш: повтор внутри TTL без апстрима, догрузка только отсутствующих, refetch после TTL, clearCache', async (t) => {
  const { service, clock, statusCalls } = await setup(t);
  await service.getPresence(['u_anna']);
  clock.now += TTL_MS - 1000;
  await service.getPresence(['u_anna']);
  assert.equal(statusCalls().length, 1, 'внутри TTL — из кэша');

  await service.getPresence(['u_anna', 'u_bob']);
  assert.equal(statusCalls().length, 2);
  assert.deepEqual(statusCalls()[1].body, ['u_bob'], 'в апстрим уходят только промахи кэша');

  clock.now += TTL_MS + 1000;
  await service.getPresence(['u_anna', 'u_bob']);
  assert.equal(statusCalls().length, 3, 'после TTL — повторный батч');
  assert.deepEqual(statusCalls()[2].body, ['u_anna', 'u_bob']);

  service.clearCache();
  await service.getPresence(['u_bob']);
  assert.equal(statusCalls().length, 4, 'clearCache сбрасывает кэш');
});

test('TTL-кэш: параллельные запросы тех же id делят один апстрим-вызов', async (t) => {
  const { service, statusCalls } = await setup(t);
  const [a, b] = await Promise.all([service.getPresence(['u_anna', 'u_bob']), service.getPresence(['u_bob', 'u_anna'])]);
  assert.equal(statusCalls().length, 1);
  assert.deepEqual([...a].sort((x, y) => x.user_id.localeCompare(y.user_id)), [...b].sort((x, y) => x.user_id.localeCompare(y.user_id)));
});

test('утечки: DTO не содержит токен, заголовки, email/auth_data и прочие поля апстрима', async (t) => {
  const { service } = await setup(t);
  const dto = await service.getPresence(['u_anna', 'u_bob', 'u_me']);
  const wire = JSON.stringify(dto);
  for (const secret of [TOKEN, 'MMAUTHTOKEN', 'Bearer', 'authorization', 'anna@corp.ru', 'ldap-secret', 'manual', 'password']) {
    assert.ok(!wire.includes(secret), `DTO не должен содержать ${secret}`);
  }
});

test('ошибка апстрима (401 с эхом токена) -> 401/502 без токена в сообщении, кэш не отравляется', async (t) => {
  let fail = true;
  const { service, statusCalls } = await setup(t, {
    statusReply: () => (fail ? jsonRes({ message: `invalid token ${TOKEN}` }, 401) : jsonRes([STATUS_ROWS.u_anna])),
  });
  await assert.rejects(() => service.getPresence(['u_anna']), (err) => {
    assert.ok([401, 502].includes(err.status), `status=${err.status}`);
    assert.ok(!String(err.message).includes(TOKEN));
    assert.ok(!JSON.stringify(err.details ?? {}).includes(TOKEN));
    return true;
  });
  fail = false;
  const dto = await service.getPresence(['u_anna']);
  assert.equal(dto[0].status, 'dnd');
  assert.equal(statusCalls().length, 2, 'ошибка не кэшируется');
});

test('нет MM-сессии -> 401 MM_NOT_CONNECTED без сетевых вызовов; небезопасные id -> 400', async (t) => {
  const off = await setup(t, { connect: false });
  await assert.rejects(() => off.service.getPresence(['u_anna']), (err) => err.status === 401 && err.code === 'MM_NOT_CONNECTED');
  assert.equal(off.calls.length, 0);

  const on = await setup(t);
  for (const bad of [['../etc/passwd'], ['a b'], ['u_anna', 'x;y'], [''], []]) {
    await assert.rejects(() => on.service.getPresence(bad), (err) => err.status === 400, JSON.stringify(bad));
  }
  assert.equal(on.calls.length, 0);
});

test('F-006: дисковый кэш аватаров изолирован по origin сервера', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const body = String(url).startsWith('https://mm-a.example.com/') ? 'avatar-a' : 'avatar-b';
    return new Response(Buffer.from(body), { status: 200, headers: { 'content-type': 'image/png', etag: `"${body}"` } });
  };
  const a1 = await getMmAvatar({ dataDir: ctx.dir, mmUrl: 'https://mm-a.example.com', token: 'tok-a', userId: 'u_anna', fetchImpl, now: T0 });
  assert.equal(a1.ok, true);
  assert.equal(a1.fromCache, false);
  assert.equal(a1.buffer.toString(), 'avatar-a');

  const b1 = await getMmAvatar({ dataDir: ctx.dir, mmUrl: 'https://mm-b.example.com', token: 'tok-b', userId: 'u_anna', fetchImpl, now: T0 + 10 });
  assert.equal(b1.ok, true);
  assert.equal(b1.fromCache, false);
  assert.equal(b1.buffer.toString(), 'avatar-b');

  const a2 = await getMmAvatar({ dataDir: ctx.dir, mmUrl: 'https://mm-a.example.com', token: 'tok-a', userId: 'u_anna', fetchImpl, now: T0 + 20 });
  assert.equal(a2.ok, true);
  assert.equal(a2.fromCache, true);
  assert.equal(a2.buffer.toString(), 'avatar-a');
  assert.equal(calls.length, 2);
});

test('F-008: поздний in-flight ответ от старого origin не загрязняет кэш нового origin', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  const save = (mmUrl, token) => saveMmSession(ctx.db, ctx.dir, { mm_url: mmUrl, token }, { fetchImpl: async () => jsonRes({ id: 'u_me', username: 'me' }) });
  await save('https://mm-a.example.com', 'tok-a');

  let releaseA;
  const gateA = new Promise((resolve) => { releaseA = resolve; });
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    const body = init.body ? JSON.parse(init.body) : [];
    calls.push({ url: u, body });
    if (u.startsWith('https://mm-a.example.com/') && u.endsWith('/users/status/ids')) {
      await gateA;
      return jsonRes([{ user_id: 'u_anna', status: 'dnd', manual: true, last_activity_at: T0 + 1 }]);
    }
    if (u.startsWith('https://mm-b.example.com/') && u.endsWith('/users/status/ids')) {
      return jsonRes(body.map((id) => ({ user_id: id, status: 'online', manual: false, last_activity_at: T0 + 2 })));
    }
    if (u.endsWith('/users/ids')) return jsonRes([]);
    return jsonRes({}, 404);
  };

  const { createPresenceService } = await load();
  const service = createPresenceService({ db: ctx.db, dataDir: ctx.dir, fetchImpl, now: () => T0, ttlMs: TTL_MS });
  const pendingA = service.getPresence(['u_anna']);
  await Promise.resolve();

  await save('https://mm-b.example.com', 'tok-b');
  await service.getPresence(['u_bob']);

  releaseA();
  await pendingA;

  const resB = await service.getPresence(['u_anna']);
  assert.equal(resB[0].status, 'online');
  assert.equal(calls.some((c) => c.url.startsWith('https://mm-b.example.com/') && c.body.includes('u_anna')), true);
});

test('RW-020: clearCache защищает кэш от поздних ответов in-flight пачки прежнего поколения', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  await saveMmSession(ctx.db, ctx.dir, { mm_url: 'https://mm.example.com', token: 'tok' }, { fetchImpl: async () => jsonRes({ id: 'u_me', username: 'me' }) });
  let releaseFirst;
  const gateFirst = new Promise((resolve) => { releaseFirst = resolve; });
  let statusCalls = 0;
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.endsWith('/users/status/ids')) {
      statusCalls += 1;
      if (statusCalls === 1) {
        await gateFirst;
        return jsonRes([{ user_id: 'u_anna', status: 'away', manual: true, last_activity_at: T0 + 1 }]);
      }
      return jsonRes([{ user_id: 'u_anna', status: 'online', manual: false, last_activity_at: T0 + 5 }]);
    }
    if (u.endsWith('/users/ids')) return jsonRes([]);
    return jsonRes({}, 404);
  };
  const { createPresenceService } = await load();
  const service = createPresenceService({ db: ctx.db, dataDir: ctx.dir, fetchImpl, now: () => T0, ttlMs: TTL_MS });
  const pending = service.getPresence(['u_anna']);
  await Promise.resolve();

  service.clearCache();
  releaseFirst();
  await pending;

  const fresh = await service.getPresence(['u_anna']);
  assert.equal(fresh[0].status, 'online');
  assert.equal(statusCalls, 2);
});

test('RW-021: setMyStatus не перебивается запоздавшим in-flight чтением кэша', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  await saveMmSession(ctx.db, ctx.dir, { mm_url: 'https://mm.example.com', token: 'tok' }, { fetchImpl: async () => jsonRes({ id: 'u_me', username: 'me' }) });
  let releaseFirst;
  const gateFirst = new Promise((resolve) => { releaseFirst = resolve; });
  let statusCalls = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/users/me/status') && init.method === 'PUT') return jsonRes({ user_id: 'u_me', status: 'dnd' });
    if (u.endsWith('/users/status/ids')) {
      statusCalls += 1;
      if (statusCalls === 1) {
        await gateFirst;
        return jsonRes([{ user_id: 'u_me', status: 'online', manual: false, last_activity_at: T0 + 1 }]);
      }
      return jsonRes([{ user_id: 'u_me', status: 'dnd', manual: true, last_activity_at: T0 + 5 }]);
    }
    if (u.endsWith('/users/ids')) return jsonRes([]);
    return jsonRes({}, 404);
  };
  const { createPresenceService } = await load();
  const service = createPresenceService({ db: ctx.db, dataDir: ctx.dir, fetchImpl, now: () => T0, ttlMs: TTL_MS });
  const pending = service.getPresence(['u_me']);
  await Promise.resolve();

  await service.setMyStatus({ status: 'dnd' });
  releaseFirst();
  await pending;

  const after = await service.getPresence(['u_me']);
  assert.equal(after[0].status, 'dnd');
  assert.equal(statusCalls, 2);
});

test('RW-015: частичный сбой setMyStatus (ошибка customStatus после PUT status) всё равно инвалидирует кэш', async (t) => {
  const ctx = seededDb();
  t.after(() => ctx.close());
  await saveMmSession(ctx.db, ctx.dir, { mm_url: 'https://mm.example.com', token: 'tok' }, { fetchImpl: async () => jsonRes({ id: 'u_me', username: 'me' }) });
  let statusCalls = 0;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u.endsWith('/users/me/status') && init.method === 'PUT') return jsonRes({ user_id: 'u_me', status: 'away' });
    if (u.endsWith('/users/me/status/custom') && init.method === 'PUT') return jsonRes({ message: 'err' }, 500);
    if (u.endsWith('/users/status/ids')) {
      statusCalls += 1;
      return jsonRes([{ user_id: 'u_me', status: statusCalls === 1 ? 'online' : 'away', manual: statusCalls > 1, last_activity_at: T0 + statusCalls }]);
    }
    if (u.endsWith('/users/ids')) return jsonRes([]);
    return jsonRes({}, 404);
  };
  const { createPresenceService } = await load();
  const service = createPresenceService({ db: ctx.db, dataDir: ctx.dir, fetchImpl, now: () => T0, ttlMs: TTL_MS });
  const before = await service.getPresence(['u_me']);
  assert.equal(before[0].status, 'online');

  await assert.rejects(() => service.setMyStatus({ status: 'away', customStatus: { emoji: 'coffee', text: 'BRB' } }));
  const after = await service.getPresence(['u_me']);
  assert.equal(after[0].status, 'away');
  assert.equal(statusCalls, 2);
});
