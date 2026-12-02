import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MM_ALLOWED_GET_ROUTES,
  MM_ID_RE,
  MM_MAX_RESPONSE_BYTES,
  assertSafeMmOrigin,
  mmAllowlistedGetJson,
  validateMmGetRequest,
} from '../src/mm-allowlist.js';

const BASE = 'https://mm.sberdevices.ru';
const TEAM_ID = 't1234567890123456789012345';
const CH_ID = 'c1234567890123456789012345';
const POST_ID = 'p1234567890123456789012345';

test('assertSafeMmOrigin: разрешает HTTPS и loopback HTTP, запрещает credentials и http-не-loopback', () => {
  assert.equal(assertSafeMmOrigin(`${BASE}/`), BASE);
  assert.equal(assertSafeMmOrigin('http://127.0.0.1:8065'), 'http://127.0.0.1:8065');
  assert.equal(assertSafeMmOrigin('http://localhost:8065'), 'http://localhost:8065');
  assert.throws(() => assertSafeMmOrigin('http://mm.sberdevices.ru'), (e) => e.status === 403 && e.code === 'MM_ALLOWLIST_DENIED');
  assert.throws(() => assertSafeMmOrigin('https://user:pass@mm.sberdevices.ru'), (e) => e.status === 403 && e.code === 'MM_ALLOWLIST_DENIED');
  assert.throws(() => assertSafeMmOrigin('ftp://mm.sberdevices.ru'), (e) => e.status === 403 && e.code === 'MM_ALLOWLIST_DENIED');
});

test('validateMmGetRequest: принимает все разрешённые GET-маршруты и валидные query', () => {
  assert.ok(MM_ALLOWED_GET_ROUTES.length >= 6);
  assert.ok(MM_ID_RE.test(TEAM_ID));

  const me = validateMmGetRequest({ baseUrl: BASE, rawPathOrUrl: '/api/v4/users/me' });
  assert.equal(me.routeId, 'users_me');
  assert.equal(me.url, `${BASE}/api/v4/users/me`);

  const teams = validateMmGetRequest({ baseUrl: BASE, rawPathOrUrl: '/api/v4/users/me/teams' });
  assert.equal(teams.routeId, 'users_me_teams');

  const chs = validateMmGetRequest({ baseUrl: BASE, rawPathOrUrl: `/api/v4/users/me/teams/${TEAM_ID}/channels` });
  assert.equal(chs.routeId, 'team_channels');

  const ch = validateMmGetRequest({ baseUrl: BASE, rawPathOrUrl: `/api/v4/channels/${CH_ID}` });
  assert.equal(ch.routeId, 'channel_by_id');

  const posts = validateMmGetRequest({
    baseUrl: BASE,
    rawPathOrUrl: `/api/v4/channels/${CH_ID}/posts?page=0&per_page=60&before=${POST_ID}&since=1700000000`,
  });
  assert.equal(posts.routeId, 'channel_posts');
  assert.deepEqual(posts.query, { page: '0', per_page: '60', before: POST_ID, since: '1700000000' });

  const posts200 = validateMmGetRequest({
    baseUrl: BASE,
    rawPathOrUrl: `/api/v4/channels/${CH_ID}/posts?per_page=200`,
    maxPerPage: 200,
  });
  assert.equal(posts200.query.per_page, '200');

  const threads = validateMmGetRequest({
    baseUrl: BASE,
    rawPathOrUrl: `/api/v4/users/me/teams/${TEAM_ID}/threads?pageSize=50&since=0&extended=true&deleted=false&unread=true&threadsOnly=false`,
  });
  assert.equal(threads.routeId, 'team_threads');

  const thread = validateMmGetRequest({
    baseUrl: BASE,
    rawPathOrUrl: `${BASE}/api/v4/posts/${POST_ID}/thread?perPage=60&fromPost=${POST_ID}`,
  });
  assert.equal(thread.routeId, 'post_thread');
});

test('validateMmGetRequest: отклоняет не-GET методы, запрещённые пути, traversal, encoding и чужой origin', () => {
  for (const method of ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.throws(
      () => validateMmGetRequest({ baseUrl: BASE, rawPathOrUrl: '/api/v4/users/me', method }),
      (e) => e.status === 403 && e.code === 'MM_METHOD_FORBIDDEN',
    );
  }

  const badPaths = [
    '/api/v4/channels/members/me/view',
    '/api/v4/posts',
    '/api/v4/users/me/read',
    '/api/v4/users/me?foo=bar',
    '/api/v4/users/me/teams?page=0',
    `/api/v4/users/me/teams/${TEAM_ID}/channels?per_page=10`,
    `/api/v4/channels/${CH_ID}?x=1`,
    `/api/v4/channels/${CH_ID}/posts?per_page=61`,
    `/api/v4/channels/${CH_ID}/posts?per_page=0`,
    `/api/v4/channels/${CH_ID}/posts?page=10001`,
    `/api/v4/channels/${CH_ID}/posts?page=1&page=2`,
    `/api/v4/channels/${CH_ID}/posts?before=not-an-id`,
    `/api/v4/channels/${CH_ID}/posts?unknown=1`,
    `/api/v4/channels/${CH_ID}/posts??page=0`,
    `/api/v4/users/me/teams/${TEAM_ID}/threads?extended=yes`,
    `/api/v4/users/me/teams/${TEAM_ID}/threads?pageSize=201`,
    '/api/v4/users/me/..',
    '/api/v4/users/%2e%2e/me',
    `/api/v4/channels/${CH_ID}%2fposts`,
    `/api/v4/channels/${CH_ID}%2Fposts`,
    `/api/v4/channels/${CH_ID}%252fposts`,
    '/api/v4/users/me%00',
    'https://evil.example.com/api/v4/users/me',
    'https://user:pass@mm.sberdevices.ru/api/v4/users/me',
    '//evil.example.com/api/v4/users/me',
  ];
  for (const rawPathOrUrl of badPaths) {
    assert.throws(
      () => validateMmGetRequest({ baseUrl: BASE, rawPathOrUrl }),
      (e) => e.status === 403 && e.code === 'MM_ALLOWLIST_DENIED',
      `Ожидался отказ для ${rawPathOrUrl}`,
    );
  }
});

test('mmAllowlistedGetJson: redirect: error, timeout signal и жёсткий лимит размера ответа', async () => {
  assert.equal(MM_MAX_RESPONSE_BYTES, 8 * 1024 * 1024);
  let seenInit = null;
  const okData = await mmAllowlistedGetJson({
    baseUrl: BASE,
    path: '/api/v4/users/me',
    token: 'tok',
    fetchImpl: async (_url, init) => {
      seenInit = init;
      return new Response(JSON.stringify({ id: 'u1' }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  assert.deepEqual(okData, { id: 'u1' });
  assert.equal(seenInit.method, 'GET');
  assert.equal(seenInit.redirect, 'error');
  assert.ok(seenInit.signal instanceof AbortSignal);

  await assert.rejects(
    () => mmAllowlistedGetJson({
      baseUrl: BASE,
      path: '/api/v4/users/me',
      fetchImpl: async () => ({ ok: true, status: 200, redirected: true, json: async () => ({}) }),
    }),
    (e) => e.status === 403 && e.code === 'MM_ALLOWLIST_DENIED',
  );

  await assert.rejects(
    () => mmAllowlistedGetJson({
      baseUrl: BASE,
      path: '/api/v4/users/me',
      maxBytes: 32,
      fetchImpl: async () => new Response(JSON.stringify({ data: 'x'.repeat(100) }), { status: 200 }),
    }),
    (e) => e.status === 413 && e.code === 'MM_RESPONSE_TOO_LARGE',
  );
});

test('MM_ALLOWED_GET_ROUTES глубоко заморожен (route, route.segments, route.query)', () => {
  assert.equal(Object.isFrozen(MM_ALLOWED_GET_ROUTES), true);
  for (const route of MM_ALLOWED_GET_ROUTES) {
    assert.equal(Object.isFrozen(route), true, `route ${route.id} должен быть заморожен`);
    assert.equal(Object.isFrozen(route.segments), true, `segments для ${route.id} должны быть заморожены`);
    assert.equal(Object.isFrozen(route.query), true, `query для ${route.id} должен быть заморожен`);
  }
});
