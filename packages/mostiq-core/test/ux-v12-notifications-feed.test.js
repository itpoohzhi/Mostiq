// UX-v12: настройки тостов, DTO, фильтры ленты и события синхронизации.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getNotificationSettings, updateNotificationSettings, TOAST_FONT_SIZE_DEFAULT, TOAST_FONT_SIZE_MIN, TOAST_FONT_SIZE_MAX, emitNotification, mapEvent } from '../src/notifications.js';
import { buildNotificationDto, dropUnclosedMarkers, MAX_DTO_BYTES } from '../src/notification-dto.js';
import { listGlobalFeed } from '../src/global-feed.js';
import { registerGlobalFeedRoutes } from '../src/api-global-feed.js';
import { createHandlers, matchRoute } from '../src/api.js';
import { createCoreServer, SSE_EVENT_TYPES, startServer } from '../src/server.js';
import { migrate } from '../src/schema.js';
import { ensureGlobalFeedIndex } from '../src/migrations.js';
import { MmRealtimeClient } from '../src/mm-realtime.js';
import { seededDb, api, openSse, T0 } from './helpers.js';

test('шрифт тоста: дефолт, clamp, GET/PATCH и settings.updated', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  assert.deepEqual([TOAST_FONT_SIZE_DEFAULT, TOAST_FONT_SIZE_MIN, TOAST_FONT_SIZE_MAX], [15, 12, 22]);
  assert.equal(getNotificationSettings(ctx.db).toast_font_size, 15);
  assert.equal(updateNotificationSettings(ctx.db, { toast_font_size: 1 }).toast_font_size, 12);
  assert.equal(updateNotificationSettings(ctx.db, { toast_font_size: 100 }).toast_font_size, 22);
  const events = [], handlers = createHandlers({ db: ctx.db, dataDir: ctx.dir, now: () => T0, emit: (...args) => events.push(args) });
  const result = await handlers.patchNotificationSettings({ body: { toast_font_size: 18 } });
  assert.equal(result.status, 200); assert.equal(handlers.getNotificationSettings().body.settings.toast_font_size, 18);
  assert.equal(events.at(-1)[0], 'settings.updated');
});

test('markdown: незакрытые маркеры после обрезки и сохранение закрытых пар', () => {
  for (const marker of ['`', '***', '**', '__', '~~']) {
    assert.equal(dropUnclosedMarkers(`до ${marker}хвост`), 'до хвост');
    const closed = `до ${marker}текст${marker} после`;
    assert.equal(dropUnclosedMarkers(closed), closed);
  }
  assert.equal(dropUnclosedMarkers('до ```js\nхвост'), 'до ');
  assert.equal(dropUnclosedMarkers('до [label](https://a'), 'до ');
  assert.equal(dropUnclosedMarkers('до [label'), 'до ');
  const closed = '```js\r\ncode\r\n``` **жирный** [label](https://a) `code`';
  assert.equal(dropUnclosedMarkers(closed), closed);
  for (const code of ['`[label`', '`**пример`', '**текст `код` ещё**', '```\n[label **\n```']) assert.equal(dropUnclosedMarkers(code), code);
  assert.equal(dropUnclosedMarkers('**пара** затем **хвост'), '**пара** затем хвост');
  assert.equal(dropUnclosedMarkers('A'.repeat(116)).length, 116);
  assert.equal(Array.from(dropUnclosedMarkers('🚀'.repeat(400))).length, 400);
  const dto = buildNotificationDto({ author_name: 'A'.repeat(118) + '**хвост', thread_title: 'B'.repeat(198) + '__хвост', message: 'C'.repeat(398) + '~~хвост' });
  assert.equal(dto.author_name, 'A'.repeat(118)); assert.equal(dto.thread_title, 'B'.repeat(198)); assert.equal(dto.body, 'C'.repeat(398));
});

test('DTO: аватар, бот, HTTPS-иконка и неприкосновенные навигационные поля при бюджете', () => {
  const raw = { user_id: 'user_actor', channel_id: 'channel_one', thread_id: 'thread_one', post_id: 'post_one', is_bot: true, override_icon_url: 'https://example.test/icon.png',
    author_name: 'Автор', message: '🚀'.repeat(1000), attachments: Array.from({ length: 300 }, () => ({ name: 'Файл'.repeat(100) })) };
  const dto = buildNotificationDto(raw);
  assert.equal(dto.user_id, 'user_actor'); assert.equal(dto.avatar_url, '/api/v1/users/user_actor/avatar'); assert.equal(dto.is_bot, true);
  assert.equal(dto.override_icon_url, raw.override_icon_url); assert.deepEqual(dto.click_channel, { kind: 'channel', channel_id: 'channel_one' });
  assert.equal(dto.post_id, 'post_one'); assert.equal(dto.click.post_id, 'post_one'); assert.equal(dto.click.thread_id, 'thread_one');
  assert.ok(Buffer.byteLength(JSON.stringify(dto)) <= MAX_DTO_BYTES);
  for (const value of ['http://example.test/a', 'javascript:alert(1)', 'https://user:pass@example.test/a', 'не URL']) assert.equal(buildNotificationDto({ override_icon_url: value }).override_icon_url, '');
  assert.equal(buildNotificationDto({ user_id: '../bad' }).avatar_url, '');
  assert.equal(buildNotificationDto({}).click_channel, null);
});

test('уведомления: обогащение ботом/иконкой и legacy user_id', (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  ctx.db.prepare("UPDATE users SET is_bot=1 WHERE id='u_bob'").run();
  ctx.db.prepare('UPDATE posts SET props_json=? WHERE id=?').run(JSON.stringify({ override_icon_url: 'https://example.test/bot.png' }), 'p7');
  const { event } = emitNotification(ctx.db, { postId: 'p7', threadId: 'p7', channelId: 'c_dev', userId: 'u_bob', kind: 'alert' }, { now: T0 });
  assert.equal(event.user_id, 'u_bob'); assert.equal(event.avatar_url, '/api/v1/users/u_bob/avatar'); assert.equal(event.is_bot, true);
  assert.equal(event.override_icon_url, 'https://example.test/bot.png'); assert.deepEqual(event.click_channel, { kind: 'channel', channel_id: 'c_dev' });
  const legacy = mapEvent({ id: 'legacy', user_id: 'user_old', channel_id: 'channel_old', payload_json: '{}' });
  assert.equal(legacy.payload.user_id, 'user_old'); assert.equal(legacy.avatar_url, '/api/v1/users/user_old/avatar');
});

test('индекс автора: schema и идемпотентная миграция', (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  const index = () => ctx.db.prepare("SELECT sql FROM sqlite_master WHERE name='posts_user_time_id_idx'").get();
  assert.match(index().sql, /posts\(user_id, create_at DESC, id DESC\)/);
  ctx.db.exec('DROP INDEX posts_user_time_id_idx'); ensureGlobalFeedIndex(ctx.db); ensureGlobalFeedIndex(ctx.db); assert.ok(index());
  ctx.db.exec('DROP INDEX posts_user_time_id_idx'); migrate(ctx.db); assert.ok(index());
});

test('лента: SQL-фильтры каналов/авторов объединяются через OR; CSV, повторы, лимит и валидация', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  const ids = (opts) => listGlobalFeed(ctx.db, opts).items.map((p) => p.id).sort();
  assert.deepEqual(ids({ channelIds: ['c_dm'] }), ['p6']);
  assert.deepEqual(ids({ userIds: ['u_bob'] }), ['p4', 'p7']);
  assert.deepEqual(ids({ channelIds: ['c_dm'], userIds: ['u_bob'] }), ['p4', 'p6', 'p7']);
  assert.equal(ids({}).length, 7);
  const { globalFeed } = registerGlobalFeedRoutes({ db: ctx.db, dataDir: ctx.dir });
  const call = (q) => globalFeed({ query: new URLSearchParams(q) });
  const result = await call('channel_ids=c_dm,c_dm2&channel_ids=c_dm&user_ids=u_bob');
  assert.deepEqual(result.body.items.map((p) => p.id).sort(), ['p4', 'p6', 'p7']);
  assert.deepEqual((await call('user_ids=u_bob&user_ids=u_bob')).body.items.map((p) => p.id).sort(), ['p4', 'p7']);
  for (const key of ['channel_ids', 'user_ids']) {
    await assert.rejects(call(`${key}=${Array.from({ length: 101 }, (_, i) => `id_${i}`).join(',')}`), { status: 400, code: 'TOO_MANY_FILTER_IDS' });
    await assert.rejects(call(`${key}=${Array(101).fill('same').join(',')}`), { status: 400, code: 'TOO_MANY_FILTER_IDS' });
    await assert.rejects(call(`${key}=bad%2Fid`), { status: 400, code: 'INVALID_FILTER_ID' });
  }
  assert.equal(matchRoute('/api/v1/feed', 'GET').route.name, 'globalFeed');
});

test('API и SSE: session.updated/synced после POST/DELETE сессии и sync', async (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  assert.ok(SSE_EVENT_TYPES.includes('mm.synced')); assert.ok(SSE_EVENT_TYPES.includes('mm.session.updated'));
  const events = [], handlers = createHandlers({ db: ctx.db, dataDir: ctx.dir, now: () => T0, emit: (...args) => events.push(args), fetchImpl: async (url, init) => {
    assert.equal(init.method, 'GET'); assert.equal(init.redirect, 'error');
    return Response.json(url.endsWith('/teams') ? [] : { id: 'u_me', username: 'me' });
  } });
  // Все треды полны: sync проверяет только пользователя и команды.
  ctx.db.exec('UPDATE threads SET reply_count=0');
  await handlers.saveMmSession({ body: { mm_url: 'https://mm.example.test', token: 'test-session', verify: false, user: { id: 'u_me' } } });
  assert.deepEqual(events.pop(), ['mm.session.updated', { has_session: true }]);
  const synced = await handlers.syncMm({ body: {} }); assert.equal(synced.status, 200);
  assert.deepEqual(events.pop(), ['mm.synced', { channels_synced: 0, posts_synced: 0 }]);
  handlers.clearMmSession(); assert.deepEqual(events.pop(), ['mm.session.updated', { has_session: false }]);
  const core = createCoreServer({ db: ctx.db, dataDir: ctx.dir, token: 'test-api' });
  const frames = []; core.clients.add({ res: { write: (text) => frames.push(text) } });
  core.emit('mm.synced', { posts_synced: 1 }); core.emit('mm.session.updated', { has_session: false });
  assert.match(frames.join(''), /event: mm.synced/); assert.match(frames.join(''), /event: mm.session.updated/);
});

test('realtime: posts.created user_id, bot/icon и catch-up mm.synced', async (t) => {
  const ctx = seededDb(), sockets = [], events = [], notifications = [];
  class FakeWs {
    static OPEN = 1; readyState = 1; listeners = new Map();
    constructor() { sockets.push(this); }
    addEventListener(ev, fn) { this.listeners.set(ev, fn); }
    send() {} close() { this.readyState = 3; }
    frame(frame) { this.listeners.get('message')?.({ data: JSON.stringify(frame) }); }
  }
  const client = new MmRealtimeClient({ db: ctx.db, dataDir: ctx.dir, WebSocketImpl: FakeWs,
    mmUrl: 'https://mm.example.test', mmToken: 'test-session', syncFn: async () => ({ channels_synced: 2, posts_synced: 3 }),
    emit: (type, payload) => events.push([type, payload]), emitNotificationCreated: (result) => notifications.push(result.event),
  });
  t.after(() => { client.stop(); ctx.close(); });
  await client.start(); sockets[0].frame({ event: 'hello', data: {} });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(events.some(([type, p]) => type === 'mm.synced' && p.posts_synced === 3 && p.channels_synced === 2));
  sockets[0].frame({ event: 'posted', data: { post: JSON.stringify({ id: 'post_live', user_id: 'u_bob', channel_id: 'c_dev', root_id: 'p1', message: '@me привет', create_at: T0 + 999_000,
    props: { from_webhook: true, override_icon_url: 'https://example.test/icon.png' } }) } });
  assert.ok(events.some(([type, p]) => type === 'posts.created' && p.user_id === 'u_bob'));
  assert.equal(notifications.length, 1); assert.equal(notifications[0].is_bot, true); assert.equal(notifications[0].override_icon_url, 'https://example.test/icon.png');
  ctx.db.prepare("UPDATE users SET is_bot=0 WHERE id='u_bob'").run();
  for (const [index, flag] of ['false', 'true'].entries()) {
    sockets[0].frame({ event: 'posted', data: { post: JSON.stringify({ id: `post_flag_${index}`, user_id: 'u_bob', channel_id: 'c_dev', root_id: 'p1',
      message: '@me флаг', create_at: T0 + 1_000_000 + index, props: { from_webhook: flag } }) } });
    assert.equal(notifications.length, index + 2); assert.equal(notifications.at(-1).is_bot, flag === 'true');
  }
});

test('HTTP + SSE: настройки и фильтры', async (t) => {
  const ctx = seededDb(), srv = await startServer({ db: ctx.db, dataDir: ctx.dir });
  const sse = openSse(srv.url, srv.token);
  t.after(async () => { sse.close(); await srv.close(); ctx.close(); });
  assert.ok(await sse.waitFor('event: hello'));
  const result = await api(srv.url, srv.token, '/api/v1/settings/notifications', { method: 'PATCH', body: { toast_font_size: 17 } });
  assert.equal(result.status, 200); assert.ok(await sse.waitFor('settings.updated'));
  assert.equal((await api(srv.url, srv.token, '/api/v1/settings/notifications')).body.settings.toast_font_size, 17);
  const feed = await api(srv.url, srv.token, '/api/v1/feed?channel_ids=c_dm&user_ids=u_bob');
  assert.deepEqual(feed.body.items.map((p) => p.id).sort(), ['p4', 'p6', 'p7']);
  assert.equal((await api(srv.url, srv.token, '/api/v1/feed?user_ids=bad%2Fid')).status, 400);
});

test('уведомления: строковые bot-флаги, webhook и явное переопределение', (t) => {
  const ctx = seededDb(); t.after(() => ctx.close());
  ctx.db.prepare("UPDATE users SET is_bot=0 WHERE id='u_bob'").run();
  const cases = [
    [{ from_webhook: 'true' }, {}, true], [{ from_webhook: 'false' }, {}, false],
    [{ is_bot: false, from_webhook: 'true' }, {}, true],
    [{ from_webhook: 'true' }, { isBot: 'false' }, false], [{}, { is_bot: 'true' }, true],
  ];
  for (const [props, flags, expected] of cases) {
    ctx.db.prepare('UPDATE posts SET props_json=? WHERE id=?').run(JSON.stringify(props), 'p7');
    const { event } = emitNotification(ctx.db, { postId: 'p7', threadId: 'p7', channelId: 'c_dev', userId: 'u_bob', kind: 'alert', ...flags }, { now: T0, dedupe: false });
    assert.equal(event.is_bot, expected);
  }
});
