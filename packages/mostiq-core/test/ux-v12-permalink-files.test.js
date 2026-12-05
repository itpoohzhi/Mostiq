// UX-v12: превью, вложения и участники тредов через локальные HTTP-контракты.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, lstatSync, readFileSync, mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { startServer } from '../src/index.js';
import { createCoreServer } from '../src/server.js';
import { getPostPreview } from '../src/permalink-preview.js';
import { getMmFile } from '../src/mm-files.js';
import { registerPresenceRoutes } from '../src/api-presence.js';
import { registerChannelFeedRoutes } from '../src/api-channel-feed.js';
import { listChannelPosts } from '../src/channel-feed.js';
import { writeSecretFile } from '../src/secret-store.js';
import { setAppSetting } from '../src/notification-settings.js';
import { writeIdentity, bumpSessionEpoch } from '../src/identity.js';
import { seededDb, api, T0 } from './helpers.js';

const binary = (type = 'image/png', disposition = '') => new Response('данные', { headers: { 'content-type': type, 'content-disposition': disposition } });
function dispatch(core, url) {
  return new Promise((resolve) => {
    const req = Readable.from([]);
    Object.assign(req, { url, method: 'GET', headers: { host: '127.0.0.1', authorization: 'Bearer test-core' } });
    const res = { headersSent: false, setHeader() {}, writeHead(status, headers) { this.status = status; this.headers = headers; this.headersSent = true; },
      end(body) { resolve({ status: this.status, headers: this.headers, body: Buffer.isBuffer(body) ? body : JSON.parse(body) }); } };
    core.server.emit('request', req, res);
  });
}
function session(ctx, token = 'test-session-a') {
  writeSecretFile(ctx.dir, 'mm-session-token', token);
  setAppSetting(ctx.db, 'mm_url', 'https://mm.example.test');
}
function localPost(db) {
  db.prepare("UPDATE posts SET id = 'post_local', file_ids_json = '[\"file_local\"]' WHERE id = 'p7'").run();
}

test('превью: локальный пост, файлы и отсутствие сессии, валидация HTTP', async (t) => {
  const ctx = seededDb(); localPost(ctx.db);
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir });
  t.after(async () => { await srv.close(); ctx.close(); });
  const bad = await api(srv.url, srv.token, '/api/v1/posts/bad!/preview');
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'INVALID_POST_ID');
  const res = await api(srv.url, srv.token, '/api/v1/posts/post_local/preview');
  assert.equal(res.status, 200);
  assert.equal(res.body.post.author_username, 'bob');
  assert.equal(res.body.post.channel_display_name, 'Разработка');
  assert.deepEqual(res.body.post.file_ids, ['file_local']);
  assert.deepEqual(res.body.post.files, []);
  await assert.rejects(getPostPreview(ctx.db, ctx.dir, 'missing_post'), { status: 404, code: 'POST_NOT_FOUND' });
});

test('превью: локальные реакции и best-effort files/info', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close()); localPost(ctx.db); session(ctx);
  ctx.db.prepare("INSERT INTO reactions(post_id,user_id,emoji_name,create_at) VALUES('post_local','u_me','+1',1)").run();
  let called = 0;
  const fetchImpl = async (url, init) => {
    assert.ok(url.endsWith('/posts/post_local/files/info')); assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); called++;
    return Response.json([{ id: 'file_local', name: 'Фото', mime_type: 'IMAGE/PNG; charset=binary', size: 12, width: 3, height: 4 }]);
  };
  const result = await getPostPreview(ctx.db, ctx.dir, 'post_local', { fetchImpl });
  assert.equal(called, 1); assert.equal(result.post.files[0].is_image, true); assert.equal(result.post.files[0].mime_type, 'image/png');
  assert.deepEqual(result.post.reactions.map(({ emoji_name, count, me }) => ({ emoji_name, count, me })), [{ emoji_name: '+1', count: 1, me: true }]);
  const fallback = await getPostPreview(ctx.db, ctx.dir, 'post_local', { fetchImpl: async () => { throw Error('сбой'); } });
  assert.deepEqual(fallback.post.files, []); assert.deepEqual(fallback.post.file_ids, ['file_local']);
});

test('превью: удалённые данные, агрегация реакций и преобразование MM 404', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close()); session(ctx);
  const payloads = {
    '/posts/post_remote': { id: 'post_remote', channel_id: 'channel_remote', user_id: 'user_remote', message: 'удалённый', file_ids: ['file_remote'], props: { x: 1 } },
    '/channels/channel_remote': { id: 'channel_remote', name: 'remote', display_name: 'Удалённый', type: 'O' },
    '/users/user_remote': { id: 'user_remote', username: 'remote', first_name: 'Автор' },
    '/posts/post_remote/files/info': [{ id: 'file_remote', mime_type: 'image/svg+xml', size: 99 }],
    '/posts/post_remote/reactions': [{ emoji_name: '+1', user_id: 'u_me' }, { emoji_name: '+1', user_id: 'user_remote' }],
  };
  const seen = [];
  const fetchImpl = async (url, init) => {
    assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error');
    const key = new URL(url).pathname.replace('/api/v4', ''); seen.push(key); assert.ok(payloads[key]);
    return Response.json(payloads[key]);
  };
  const handlers = registerChannelFeedRoutes({ db: ctx.db, dataDir: ctx.dir, fetchImpl });
  const { body } = await handlers.postPreview({ params: ['post_remote'] });
  assert.equal(seen.length, 5); assert.equal(body.post.author_name, 'Автор'); assert.equal(body.post.channel_display_name, 'Удалённый');
  assert.equal(body.post.files[0].is_image, false); assert.deepEqual(body.post.reactions, [{ emoji_name: '+1', count: 2, me: true }]);
  await assert.rejects(getPostPreview(ctx.db, ctx.dir, 'missing_post', { fetchImpl: async () => new Response('', { status: 404 }) }), { status: 404, code: 'POST_NOT_FOUND' });
  payloads['/posts/post_remote'].metadata = { files: [], reactions: [] }; seen.length = 0;
  const metadata = await getPostPreview(ctx.db, ctx.dir, 'post_remote', { fetchImpl });
  assert.equal(seen.length, 3); assert.deepEqual(metadata.post.files, []); assert.deepEqual(metadata.post.reactions, []);
});

test('файлы: HTTP-варианты, inline, кэш, безопасные заголовки и отсутствие сессии', async (t) => {
  const ctx = seededDb(); let calls = 0;
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir, env: { ...process.env, MM_DISABLE_STARTUP_LLM_PROBE: '1' }, fetchImpl: async (url, init) => {
    calls++; assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error'); assert.ok(init.signal);
    assert.match(url, /\/api\/v4\/files\/file_image(?:\/thumbnail)?$/); return binary();
  } });
  t.after(async () => { await srv.close(); ctx.close(); });
  const get = (suffix = '') => fetch(`${srv.url}/api/v1/files/file_image${suffix}`, { headers: { authorization: `Bearer ${srv.token}` } });
  assert.equal((await get()).status, 401); assert.equal(calls, 0);
  session(ctx);
  const invalid = await api(srv.url, srv.token, '/api/v1/files/bad!');
  assert.equal(invalid.status, 400); assert.equal(invalid.body.error, 'FILE_BAD_ID');
  const first = await get(); assert.equal(first.status, 200); assert.equal(await first.text(), 'данные');
  assert.equal(first.headers.get('content-disposition'), 'inline'); assert.equal(first.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await get()).status, 200); assert.equal(calls, 1);
  assert.equal((await get('/thumbnail')).status, 200); assert.equal(calls, 2);
  const files = readdirSync(path.join(ctx.dir, 'files')); assert.equal(files.length, 4);
  assert.equal(lstatSync(path.join(ctx.dir, 'files')).mode & 0o777, 0o700);
  for (const file of files) {
    assert.equal(lstatSync(path.join(ctx.dir, 'files', file)).mode & 0o777, 0o600);
    if (file.endsWith('.json')) assert.ok(!readFileSync(path.join(ctx.dir, 'files', file), 'utf8').includes('test-session-a'));
  }
  const { deleteSecretFile } = await import('../src/secret-store.js'); deleteSecretFile(ctx.dir, 'mm-session-token');
  const denied = await get(); assert.equal(denied.status, 401); assert.equal((await denied.json()).error, 'FILE_UNAUTHORIZED'); assert.equal(calls, 2);
});

test('файлы: SVG/HTML принудительно attachment, редиректы и лимит потока', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  const opts = { dataDir: ctx.dir, mmUrl: 'https://mm.example.test', token: 'test-token', fileId: 'file_safe' };
  for (const [i, mime] of ['image/svg+xml', 'text/html', 'application/pdf', ''].entries()) {
    const result = await getMmFile({ ...opts, fileId: `file_type_${i}`, fetchImpl: async () => binary(mime, 'attachment; filename="bad / name.svg"') });
    assert.equal(result.headers['content-type'], 'application/octet-stream');
    assert.equal(result.headers['content-disposition'], 'attachment; filename="bad___name.svg"');
    assert.equal(result.headers['x-content-type-options'], 'nosniff');
  }
  await assert.rejects(getMmFile({ ...opts, fetchImpl: async () => new Response('', { status: 302 }) }), { status: 502, code: 'FILE_REDIRECT_DENIED' });
  await assert.rejects(getMmFile({ ...opts, fetchImpl: async () => new Response(new Uint8Array(8 * 1024 * 1024 + 1)) }), { status: 413, code: 'FILE_TOO_LARGE' });
  await assert.rejects(getMmFile({ ...opts, token: '', fetchImpl: async () => { assert.fail('кэш без сессии'); } }), { status: 401 });
  await assert.rejects(getMmFile({ ...opts, fileId: '../x' }), { status: 400, code: 'FILE_BAD_ID' });
});

test('файлы: смена пользователя, эпохи, токена; дедупликация и запрет симлинка', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close()); session(ctx); let calls = 0;
  const handlers = registerPresenceRoutes({ db: ctx.db, dataDir: ctx.dir, fetchImpl: async () => { calls++; return binary(); } });
  const get = () => handlers.mmFile({ params: ['file_scope'] });
  await Promise.all([get(), get()]); assert.equal(calls, 1);
  writeIdentity(ctx.db, 'other_user'); await get(); assert.equal(calls, 2);
  bumpSessionEpoch(ctx.db); await get(); assert.equal(calls, 3);
  session(ctx, 'test-session-b'); await get(); assert.equal(calls, 4);
  await get(); assert.equal(calls, 4);
  const other = seededDb(); t.after(() => other.close());
  mkdirSync(path.join(other.dir, 'target')); symlinkSync(path.join(other.dir, 'target'), path.join(other.dir, 'files'));
  await assert.rejects(getMmFile({ dataDir: other.dir, mmUrl: 'https://mm.example.test', token: 'test-token', fileId: 'file_scope' }), { code: 'SYMLINK_FORBIDDEN' });
});

test('без сокетов: локальное превью, PNG full/thumbnail и отзыв доступа к кэшу', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close()); localPost(ctx.db);
  const preview = registerChannelFeedRoutes({ db: ctx.db, dataDir: ctx.dir });
  const result = await preview.postPreview({ params: ['post_local'] });
  assert.equal(result.body.post.channel_display_name, 'Разработка'); assert.equal(result.body.post.author_username, 'bob');
  assert.deepEqual(result.body.post.file_ids, ['file_local']); assert.deepEqual(result.body.post.files, []);
  await assert.rejects(preview.postPreview({ params: ['bad!'] }), { code: 'INVALID_POST_ID', status: 400 });
  let calls = 0;
  const handlers = registerPresenceRoutes({ db: ctx.db, dataDir: ctx.dir, fetchImpl: async (url) => { calls++; assert.match(url, /file_image(?:\/thumbnail)?$/); return binary(); } });
  const params = ['file_image'];
  await assert.rejects(handlers.mmFile({ params }), { code: 'FILE_UNAUTHORIZED', status: 401 }); assert.equal(calls, 0);
  session(ctx);
  const image = await handlers.mmFile({ params });
  assert.equal(image.status, 200); assert.equal(image.headers['content-type'], 'image/png');
  assert.equal(image.headers['content-disposition'], 'inline'); assert.equal(image.headers['x-content-type-options'], 'nosniff');
  assert.equal(image.body.toString(), 'данные');
  await handlers.mmFile({ params }); assert.equal(calls, 1);
  await handlers.mmFileThumbnail({ params }); assert.equal(calls, 2);
  const files = readdirSync(path.join(ctx.dir, 'files')); assert.equal(files.length, 4);
  assert.equal(lstatSync(path.join(ctx.dir, 'files')).mode & 0o777, 0o700);
  for (const file of files) assert.equal(lstatSync(path.join(ctx.dir, 'files', file)).mode & 0o777, 0o600);
  const { deleteSecretFile } = await import('../src/secret-store.js'); deleteSecretFile(ctx.dir, 'mm-session-token');
  await assert.rejects(handlers.mmFile({ params }), { code: 'FILE_UNAUTHORIZED', status: 401 }); assert.equal(calls, 2);
});

test('без сокетов: канальный обработчик сохраняет around_post_id и участников', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  const handlers = registerChannelFeedRoutes({ db: ctx.db, dataDir: ctx.dir });
  const { body } = await handlers.channelPosts({ params: ['c_dev'], query: new URLSearchParams('around_post_id=p1') });
  assert.equal(body.focus_post_id, 'p1');
  const root = body.posts.find((p) => p.id === 'p1');
  assert.deepEqual(root.thread_participants.map((p) => p.id), ['u_anna', 'u_bob']); assert.deepEqual(root.file_ids, []);
});

test('без сокетов: HTTP-маршрутизация превью, файлов и around_post_id', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close()); localPost(ctx.db);
  const core = createCoreServer({ db: ctx.db, dataDir: ctx.dir, token: 'test-core', fetchImpl: async (url) => url.includes('/files/') ? binary() : new Response('', { status: 404 }) });
  const bad = await dispatch(core, '/api/v1/posts/bad!/preview'); assert.equal(bad.status, 400); assert.equal(bad.body.error, 'INVALID_POST_ID');
  const preview = await dispatch(core, '/api/v1/posts/post_local/preview'); assert.equal(preview.status, 200); assert.equal(preview.body.post.author_username, 'bob');
  assert.equal((await dispatch(core, '/api/v1/files/file_local')).status, 401);
  session(ctx);
  assert.equal((await dispatch(core, '/api/v1/posts/post_missing/preview')).status, 404);
  for (const suffix of ['', '/thumbnail']) {
    const image = await dispatch(core, `/api/v1/files/file_local${suffix}`);
    assert.equal(image.status, 200); assert.equal(image.headers['content-type'], 'image/png'); assert.equal(image.body.toString(), 'данные');
  }
  const channel = await dispatch(core, '/api/v1/channels/c_dev/posts?around_post_id=p1'); assert.equal(channel.body.focus_post_id, 'p1');
});

test('лента канала: around_post_id, file_ids, до пяти уникальных участников в порядке активности', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  ctx.db.prepare("UPDATE posts SET file_ids_json = '[\"file_one\"]' WHERE id = 'p1'").run();
  for (let i = 0; i < 7; i++) {
    ctx.db.prepare('INSERT INTO users(id,username,display_name) VALUES(?,?,?)').run(`user_${i}`, `name${i}`, `Участник ${i}`);
    ctx.db.prepare('INSERT INTO posts(id,thread_id,channel_id,user_id,create_at,message) VALUES(?,?,?,?,?,?)').run(`reply_${i}`, 'p1', 'c_dev', `user_${i}`, T0 + 800_000 + i, 'ответ');
  }
  const root = listChannelPosts(ctx.db, 'c_dev').posts.find((p) => p.id === 'p1');
  assert.deepEqual(root.file_ids, ['file_one']); assert.equal(root.thread_participants.length, 5);
  assert.deepEqual(root.thread_participants.map((p) => p.id), ['user_6', 'user_5', 'user_4', 'user_3', 'user_2']);
  assert.equal(root.thread_participants[0].name, 'Участник 6');
  const srv = await startServer({ db: ctx.db, dataDir: ctx.dir }); t.after(() => srv.close());
  const res = await api(srv.url, srv.token, '/api/v1/channels/c_dev/posts?around_post_id=p1');
  assert.equal(res.status, 200); assert.equal(res.body.focus_post_id, 'p1');
  assert.deepEqual(res.body.posts.find((p) => p.id === 'p1').thread_participants, root.thread_participants);
});

test('файлы HTTP: no-store, дисковый кэш, отзыв и смена сессии', async (t) => {
  const ctx = seededDb(); let calls = 0;
  const core = createCoreServer({ db: ctx.db, dataDir: ctx.dir, token: 'test-core', fetchImpl: async (url, init) => {
    calls++; return new Response(init.headers.authorization, { headers: { 'content-type': 'image/png' } });
  } });
  t.after(() => ctx.close());
  const get = (suffix = '') => dispatch(core, `/api/v1/files/file_session${suffix}`);
  session(ctx);
  for (const suffix of ['', '', '/thumbnail', '/thumbnail']) {
    const res = await get(suffix); assert.equal(res.status, 200);
    assert.equal(res.headers['cache-control'], 'no-store'); assert.equal(res.body.toString(), 'Bearer test-session-a');
  }
  assert.equal(calls, 2);
  const { deleteSecretFile } = await import('../src/secret-store.js'); deleteSecretFile(ctx.dir, 'mm-session-token');
  for (const suffix of ['', '/thumbnail']) {
    const denied = await get(suffix); assert.equal(denied.status, 401); assert.equal(denied.body.error, 'FILE_UNAUTHORIZED');
  }
  assert.equal(calls, 2);
  writeIdentity(ctx.db, 'other_user'); bumpSessionEpoch(ctx.db); session(ctx, 'test-session-b');
  for (const suffix of ['', '', '/thumbnail', '/thumbnail']) {
    const res = await get(suffix); assert.equal(res.status, 200);
    assert.equal(res.headers['cache-control'], 'no-store'); assert.equal(res.body.toString(), 'Bearer test-session-b');
  }
  assert.equal(calls, 4);
});
