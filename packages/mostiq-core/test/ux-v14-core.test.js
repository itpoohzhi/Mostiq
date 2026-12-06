// Контракты первой волны UX-v14: ЛС, локальные действия, HMAC и фоновый чат.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { seededDb } from './helpers.js';
import { dedupeInboxRows } from '../src/inbox-grouping.js';
import { usableLabel } from '../src/thread-identity.js';
import { threadView, listChannelThreads } from '../src/inbox.js';
import { upsertMmPost, markChannelViewed } from '../src/mm-post-upsert.js';
import { assertConfirmedMmWrite } from '../src/mm-ro.js';
import { saveMmSession } from '../src/mm-session.js';
import { favoriteChannel, moveChannelToCategory } from '../src/mm-sidebar.js';
import { createHandlers, matchRoute } from '../src/api.js';
import { registerChatRoutes } from '../src/api-chat.js';
import { getActiveChatTurn } from '../src/chat-service.js';

const origin = 'https://mm.sberdevices.ru';
const json = (body) => new Response(JSON.stringify(body), { status: 200 });
function consent(binding) {
  const ts = Date.now(), nonce = randomUUID();
  return { confirmed: true, ts, nonce, confirm_token: createHmac('sha256', process.env.MM_SEND_IPC_SECRET).update(`${binding}:${ts}:${nonce}`).digest('hex') };
}
function secret(t) {
  const old = process.env.MM_SEND_IPC_SECRET;
  process.env.MM_SEND_IPC_SECRET = 'ux-v14-test-secret';
  t.after(() => { if (old === undefined) delete process.env.MM_SEND_IPC_SECRET; else process.env.MM_SEND_IPC_SECRET = old; });
}
function fixture(t) { const ctx = seededDb(); t.after(ctx.close); return ctx; }
function dispatch(deps) {
  const handlers = createHandlers(deps);
  return async (method, path, body = {}) => {
    const url = new URL(path, 'http://localhost'), matched = matchRoute(url.pathname, method);
    assert.ok(matched, `${method} ${path}`);
    return handlers[matched.route.name]({ params: matched.params, query: url.searchParams, body });
  };
}
async function connected(t) {
  secret(t);
  const ctx = fixture(t), calls = [];
  await saveMmSession(ctx.db, ctx.dir, { mm_url: origin, token: 'test-token' }, { fetchImpl: async () => json({ id: 'u_me', username: 'me' }) });
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init, payload: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/users/status/ids')) return json([{ user_id: 'u_me', status: 'away' }]);
    if (url.endsWith('/users/ids')) return json([{ id: 'u_me', props: { customStatus: { emoji: 'wave', text: 'Привет' } } }]);
    return json(url.endsWith('/categories') && init.method === 'POST' ? { id: 'remote_cat' } : {});
  };
  return { ...ctx, calls, deps: { db: ctx.db, dataDir: ctx.dir, fetchImpl } };
}

test('ЛС: заглушки, имя из проигравшей строки, последнее превью и первый автор me', (t) => {
  const { db } = fixture(t);
  for (const label of ['me', 'Личная переписка', 'Личные сообщения']) assert.equal(usableLabel(label), '');
  const [dm] = dedupeInboxRows([
    { is_dm: true, channel_id: 'dm', thread_id: 'old', last_post_at: 1, peer_name: 'Анна', peer_user_id: 'anna', preview: 'Старая тема' },
    { is_dm: true, channel_id: 'dm', thread_id: 'new', last_post_at: 2, peer_name: 'Личная переписка', preview: 'Последнее сообщение' },
  ]);
  assert.equal(dm.peer_name, 'Анна'); assert.equal(dm.peer_user_id, 'anna');
  assert.equal(dm.preview, 'Последнее сообщение'); assert.equal(dm.title, 'Личная переписка с Анна');
  upsertMmPost(db, { id: 'me_first', channel_id: 'c_dm', user_id: 'me', create_at: Date.now(), message: 'От меня' });
  db.prepare("UPDATE threads SET reply_count=1 WHERE channel_id='c_dm'").run();
  db.prepare("UPDATE channels SET display_name='Личная переписка', resolved_display_name='me' WHERE id='c_dm'").run();
  assert.equal(threadView(db, 'me_first').channel.resolved_display_name, 'Анна Иванова');
  const rows = listChannelThreads(db, 'c_dm').items;
  assert.equal(rows.length, 1); assert.equal(rows[0].peer_name, 'Анна Иванова');
  assert.equal(rows[0].preview, 'От меня');
});

test('Просмотр канала: роут, CRT и threads очищаются, повтор идемпотентен', async (t) => {
  const { db, dir } = fixture(t), events = [];
  db.prepare("UPDATE threads SET unread_count=5 WHERE channel_id='c_dm'").run();
  db.prepare("INSERT INTO mm_crt_threads(thread_id,channel_id,unread,unread_replies,unread_mentions) VALUES('p6','c_dm',1,3,2)").run();
  const call = dispatch({ db, dataDir: dir, emit: (...args) => events.push(args) });
  const res = await call('POST', '/api/v1/channels/c_dm/view');
  assert.equal(res.status, 200); assert.equal(res.body.updated_threads, 1); assert.equal(res.body.updated_crt, 1);
  assert.equal(db.prepare("SELECT unread_count FROM threads WHERE id='p6'").get().unread_count, 0);
  const crt = db.prepare("SELECT unread,unread_replies,unread_mentions FROM mm_crt_threads WHERE thread_id='p6'").get();
  assert.deepEqual({ ...crt }, { unread: 0, unread_replies: 0, unread_mentions: 0 });
  assert.equal(markChannelViewed(db, 'c_dm').updated_crt, 0);
  assert.ok(events.some(([name]) => name === 'channels.updated'));
  db.exec('DROP TABLE mm_crt_threads'); assert.equal(markChannelViewed(db, 'c_dm').ok, true);
});

test('HMAC: sidebar, custom PUT/DELETE, запрет query/hash, replay и неверного scope', (t) => {
  secret(t);
  for (const [scope, method, path, binding] of [
    ['sidebar', 'POST', '/api/v4/users/me/preferences', 'sidebar:/api/v4/users/me/preferences'],
    ['sidebar', 'PUT', '/api/v4/users/me/teams/team/channels/categories/order', 'sidebar:/api/v4/users/me/teams/team/channels/categories/order'],
    ['presence', 'PUT', '/api/v4/users/me/status/custom', 'custom'],
    ['presence', 'DELETE', '/api/v4/users/me/status/custom', 'custom_delete'],
  ]) {
    const opts = { ...consent(binding), scope, method, status: binding };
    assertConfirmedMmWrite(origin + path, opts);
    assert.throws(() => assertConfirmedMmWrite(origin + path, opts));
    for (const suffix of ['?x=1', '#fragment']) assert.throws(() => assertConfirmedMmWrite(origin + path + suffix, { ...opts, ...consent(binding) }));
    assert.throws(() => assertConfirmedMmWrite(origin + path, { ...opts, ...consent('wrong') }));
  }
  assert.throws(() => assertConfirmedMmWrite(origin + '/api/v4/users/me/preferences', { ...consent('x'), scope: 'post' }));
});

test('Offline sidebar: избранное, перенос, создание категории через API', async (t) => {
  const { db, dir } = fixture(t), call = dispatch({ db, dataDir: dir });
  assert.equal((await call('POST', '/api/v1/channels/c_dm/favorite', { favorite: true })).body.favorite, true);
  const created = await call('POST', '/api/v1/channels/c_dm/category', { new_category_name: 'Рабочие ЛС' });
  assert.ok(created.body.category_id);
  const stored = db.prepare('SELECT * FROM channel_categories WHERE id=?').get(created.body.category_id);
  assert.equal(stored.display_name, 'Рабочие ЛС'); assert.deepEqual(JSON.parse(stored.channel_ids_json), ['c_dm']);
  await moveChannelToCategory({ db }, { channelId: 'c_dm', categoryId: 'direct_messages' });
  assert.deepEqual(JSON.parse(db.prepare('SELECT channel_ids_json FROM channel_categories WHERE id=?').get(stored.id).channel_ids_json), []);
  await call('POST', '/api/v1/channels/c_dm/favorite', { favorite: false });
  assert.deepEqual(JSON.parse(db.prepare("SELECT channel_ids_json FROM channel_categories WHERE type='favorites'").get().channel_ids_json), []);
});

test('Connected sidebar: без согласия нет fetch/локальных изменений; MM payload и создание', async (t) => {
  const { db, deps, calls } = await connected(t), call = dispatch(deps);
  await assert.rejects(() => favoriteChannel(deps, { channelId: 'c_dm', favorite: true }));
  assert.equal(calls.length, 0); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM channel_categories').get().n, 0);
  await call('POST', '/api/v1/channels/c_dm/favorite', { favorite: true, action: 'favorite', ...consent('sidebar:favorite') });
  assert.equal(calls[0].payload[0].category, 'favorite_channel'); assert.equal(calls[0].payload[0].name, 'c_dm');
  const created = await call('POST', '/api/v1/channels/c_dm/category', { display_name: 'Категория', team_id: 'team', action: 'create', ...consent('sidebar:create') });
  assert.equal(created.body.category_id, 'remote_cat');
  await call('POST', '/api/v1/channels/c_dm/category', { category_id: 'remote_cat', team_id: 'team', action: 'move', ...consent('sidebar:move') });
  assert.equal(calls.at(-1).method, 'PUT');
});

test('Sidebar: ошибка MM не меняет локальные категории и не публикует обновление', async (t) => {
  const { db, deps } = await connected(t), events = [];
  const broken = { ...deps, emit: (...args) => events.push(args), fetchImpl: async () => new Response('{}', { status: 500 }) };
  await assert.rejects(() => favoriteChannel(broken, { channelId: 'c_dm', favorite: true, ...consent('sidebar:/api/v4/users/me/preferences') }),
    (err) => err.code === 'MM_SIDEBAR_HTTP_ERROR');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM channel_categories').get().n, 0);
  assert.equal(events.length, 0);
});

test('Presence me: offline/connected, custom PUT/DELETE и длительность dnd', async (t) => {
  const { deps, calls } = await connected(t), call = dispatch(deps);
  const me = await call('GET', '/api/v1/presence/me');
  assert.equal(me.body.user_id, 'u_me'); assert.equal(me.body.status, 'away'); assert.equal(me.body.custom_status.text, 'Привет');
  await assert.rejects(() => call('PUT', '/api/v1/presence/me/custom', { text: 'Без согласия' }));
  await call('PUT', '/api/v1/presence/me/custom', { customStatus: { emoji: 'wave', text: 'Работаю' }, ...consent('custom') });
  assert.equal(calls.at(-1).payload.text, 'Работаю');
  await call('DELETE', '/api/v1/presence/me/custom', { ...consent('custom') });
  assert.equal(calls.at(-1).method, 'DELETE');
  await call('PUT', '/api/v1/presence/me', { status: 'dnd', dnd_end_time: 12345, ...consent('dnd') });
  assert.equal(calls.at(-1).payload.dnd_end_time, 12345);
  const offline = fixture(t);
  assert.equal((await dispatch({ db: offline.db, dataDir: offline.dir })('GET', '/api/v1/presence/me')).body.status, 'offline');
});

test('Async chat: роут возвращает 202, active_turn, шаги tools/done и сохранённый ответ', async (t) => {
  const { db, dir } = fixture(t), events = [];
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const deps = { db, dataDir: dir, llmAvailable: true, emit: (...args) => events.push(args), llmCall: async ({ step }) => {
    await wait;
    return step === 1 ? { tool_calls: [{ id: 'tc', name: 'get_local_thread', args: { thread_id: 'p1' } }] } : { content: 'Ответ' };
  } };
  const call = dispatch(deps);
  const accepted = await call('POST', '/api/v1/chat/sessions/thread/p1/messages?async=1', { text: 'Найди' });
  assert.equal(accepted.status, 202); assert.ok(accepted.body.turn_id);
  const sessionId = accepted.body.session.session_id;
  const current = await call('GET', '/api/v1/chat/sessions/thread/p1');
  assert.equal(current.body.active_turn.status, 'running');
  await assert.rejects(() => call('POST', '/api/v1/chat/sessions/thread/p1/messages?async=1', { text: 'Параллельный ход' }), (err) => err.code === 'CHAT_TURN_RUNNING');
  release();
  while (getActiveChatTurn(sessionId).status === 'running') await new Promise(setImmediate);
  const messages = await call('GET', `/api/v1/chat/sessions/${sessionId}/messages`);
  assert.equal(messages.body.messages.at(-1).content, 'Ответ');
  assert.deepEqual([...new Set(messages.body.active_turn.steps.map((s) => s.type))], ['thinking', 'tool_call', 'tool_result', 'done']);
  const handlers = registerChatRoutes(deps);
  const again = await handlers.postChatMessageByScope({ params: ['thread', 'p1'], body: { text: 'Ещё', async: true } });
  while (getActiveChatTurn(sessionId).status === 'running') await new Promise(setImmediate);
  assert.equal(again.status, 202); assert.ok(events.some(([name, value]) => name === 'chat.updated' && value.step.type === 'done'));
});

test('Async chat: ошибка модели сохраняется в ходе без фантомного assistant', async (t) => {
  const { db, dir } = fixture(t);
  const handlers = registerChatRoutes({ db, dataDir: dir, llmAvailable: true, llmCall: async () => { throw new Error('test'); } });
  const res = await handlers.postChatMessageByScope({ params: ['thread', 'p1'], body: { text: 'Вопрос', async: true } });
  const id = res.body.session.session_id;
  while (getActiveChatTurn(id).status === 'running') await new Promise(setImmediate);
  assert.equal(getActiveChatTurn(id).status, 'error');
  assert.equal(handlers.getChatMessagesById({ params: [id] }).body.messages.length, 1);
});
