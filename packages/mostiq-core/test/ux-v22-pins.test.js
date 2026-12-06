// UX-v22: закрепления независимы от ToDo и сортируются до пагинации.
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededDb, T0 } from './helpers.js';
import { applyPinsSchema } from '../src/schema-pins.js';
import { listPins, getPinsMap, pinEntity, unpinEntity, sortWithPins, queryThreadPinPage } from '../src/pins-store.js';
import { createHandlers, matchRoute } from '../src/api.js';
import { buildInbox } from '../src/inbox.js';
import { listChannelsWithTree } from '../src/channel-tree.js';
import { listRepliedChannelThreads } from '../src/channel-feed.js';
import { queryMentionsKeyset, queryNeedsReplyRows } from '../src/inbox-query.js';
import { queryCrtThreadRows, queryCrtThreadsPage, materializeCrtThreads, normalizeCrtThread } from '../src/crt-projection.js';
import { addTodo, listTodos } from '../src/todo-store.js';

function fixture(t) { const ctx = seededDb(); t.after(ctx.close); return ctx.db; }
const pin = (db, id, now = 10) => pinEntity(db, { entityType: 'thread', entityId: id, now });

test('аддитивная схема, идемпотентность, scope и сохранение порядка', (t) => {
  const db = fixture(t);
  applyPinsSchema(db); applyPinsSchema(db);
  assert.equal(pin(db, 'p1', 20).changed, true);
  assert.deepEqual(pin(db, 'p1', 90), { ok: true, pinned: true, entityType: 'thread', entityId: 'p1', pinnedAt: 20, changed: false });
  pin(db, 'p7', 10);
  pinEntity(db, { entityType: 'channel', entityId: 'c_dev', now: 5 });
  pinEntity(db, { entityType: 'thread', entityId: 'p1', scopeKey: 'other', now: 1 });
  assert.deepEqual(listPins(db, { entityType: 'thread' }).map((p) => p.entityId), ['p7', 'p1']);
  assert.equal(getPinsMap(db, 'thread', 'other').get('p1'), 1);
  assert.equal(unpinEntity(db, { entityType: 'thread', entityId: 'p1' }).changed, true);
  assert.equal(unpinEntity(db, { entityType: 'thread', entityId: 'p1' }).changed, false);
  assert.equal(getPinsMap(db, 'thread', 'other').get('p1'), 1);
});

test('валидация типа/пустой цели, неизвестная цель и запрет закрепления ответа', (t) => {
  const db = fixture(t);
  for (const entityType of ['post', '', null]) assert.throws(() => pinEntity(db, { entityType, entityId: 'p1' }), (e) => e.status === 400);
  for (const entityId of ['', '  ', null, undefined, 7]) assert.throws(() => pinEntity(db, { entityType: 'thread', entityId }), (e) => e.status === 400);
  for (const entityType of ['channel', 'thread']) assert.throws(() => pinEntity(db, { entityType, entityId: 'missing' }), (e) => e.status === 404);
  assert.throws(() => pin(db, 'p4'), (e) => e.status === 404);
  assert.throws(() => listPins(db, { entityType: 'invalid' }), (e) => e.status === 400);
});

test('ToDo и ui_pins не влияют друг на друга', (t) => {
  const db = fixture(t);
  addTodo(db, { kind: 'thread', thread_id: 'p7' });
  const before = db.prepare('SELECT * FROM triage_state ORDER BY thread_id').all();
  pin(db, 'p1'); unpinEntity(db, { entityType: 'thread', entityId: 'p1' });
  assert.deepEqual(db.prepare('SELECT * FROM triage_state ORDER BY thread_id').all(), before);
  assert.equal(listTodos(db).items.length, 1);
  assert.equal(getPinsMap(db, 'thread').size, 0);
});

test('старый закреплённый канал не теряется до LIMIT и остаётся первым в категории', (t) => {
  const db = fixture(t);
  pinEntity(db, { entityType: 'channel', entityId: 'c_dev', now: 5 });
  const result = listChannelsWithTree(db, { limit: 1 });
  assert.equal(result.channels[0].id, 'c_dev');
  assert.equal(result.channels[0].ui_pinned, true);
  assert.equal(result.channels[0].ui_pinned_at, 5);
  assert.equal(result.categories[0].channel_ids[0], 'c_dev');
});

test('threads/mentions/active и топики: закрепление до LIMIT, снятие возвращает хронологию', (t) => {
  const db = fixture(t);
  const originalFirst = buildInbox(db, { tab: 'threads', source: 'local', limit: 1 }).items[0].thread_id;
  pin(db, 'p1');
  for (const tab of ['threads', 'all_threads', 'mentions', 'needs_reply', 'active']) {
    const result = buildInbox(db, { tab, source: 'local', limit: 1, now: T0 + 1_000_000 });
    assert.equal(result.items[0].thread_id, 'p1', tab);
    assert.equal(result.items[0].ui_pinned, true, tab);
    assert.equal(result.items[0].ui_pinned_at, 10, tab);
  }
  assert.equal(queryMentionsKeyset(db, { meId: 'u_me', meUsername: 'me', limit: 1 })[0].id, 'p1');
  assert.equal(queryNeedsReplyRows(db, { meId: 'u_me', meUsername: 'me', limit: 1 })[0].id, 'p1');
  assert.equal(listRepliedChannelThreads(db, 'c_dev', { limit: 1 }).threads[0].ui_pinned, true);
  unpinEntity(db, { entityType: 'thread', entityId: 'p1' });
  assert.equal(buildInbox(db, { tab: 'threads', source: 'local', limit: 1 }).items[0].thread_id, originalFirst);
});

test('keyset проходит старый pinned и новые unpinned без потерь и повторов', (t) => {
  const db = fixture(t);
  pin(db, 'p1', 10); pin(db, 'p7', 10);
  let afterTs = null, afterId = '', ids = [];
  for (let i = 0; i < 10; i++) {
    const rows = queryThreadPinPage(db, { afterTs, afterId, limit: 1 });
    if (!rows.length) break;
    ids.push(rows[0].id); afterId = rows[0].id; afterTs = rows[0].last_post_at;
  }
  assert.deepEqual(ids, ['p1', 'p7', 'p6']);
});

test('закрепление за пределами 200 строк и пагинация с фильтрами не теряют треды', (t) => {
  const db = fixture(t);
  const insert = db.prepare(`INSERT INTO threads (id, channel_id, title, root_post_id, reply_count, last_post_at, mentions_count)
    VALUES (?, 'c_dev', ?, ?, 1, ?, 1)`);
  for (let i = 0; i < 230; i++) insert.run(`new-${i}`, `Тема ${i}`, `new-${i}`, T0 + 2_000_000 + i);
  pin(db, 'p1');
  const opts = { tab: 'all_threads', source: 'local', includeHidden: false, includeDone: false, now: T0 + 3_000_000 };
  const first = buildInbox(db, { ...opts, limit: 1 });
  assert.equal(first.items[0].thread_id, 'p1');
  const rest = buildInbox(db, { ...opts, limit: 500, offset: 1 });
  assert.equal(rest.items.length, 232);
  assert.equal(new Set(rest.items.map((row) => row.thread_id)).size, 232);
  assert.equal(rest.items.some((row) => row.thread_id === 'p1'), false);
  assert.equal(queryMentionsKeyset(db, { meId: 'u_me', meUsername: 'me', limit: 1 })[0].id, 'p1');
  assert.equal(listRepliedChannelThreads(db, 'c_dev', { limit: 1 }).threads[0].id, 'p1');
});

test('стабильный порядок pinned_at/id и неизменный fallback для остальных', () => {
  const rows = [{ id: 'z', last: 10 }, { id: 'b', last: 5 }, { id: 'a', last: 0 }, { id: 'x', last: 20 }];
  const result = sortWithPins(rows, new Map([['b', 1], ['a', 1]]), (a, b) => b.last - a.last);
  assert.deepEqual(result.map((r) => r.id), ['a', 'b', 'x', 'z']);
  assert.equal(result[2].ui_pinned_at, null);
});

test('CRT сортирует до slice и сохраняет порядок и поля на следующих страницах', (t) => {
  const db = fixture(t);
  db.prepare("UPDATE threads SET reply_count = 1, is_following = 1 WHERE id = 'p7'").run();
  materializeCrtThreads(db, ['p1', 'p7'].map((id, i) => normalizeCrtThread({ id, channel_id: 'c_dev', reply_count: 1, is_following: true, last_post_at: T0 + i * 1000 })));
  pin(db, 'p1');
  assert.equal(queryCrtThreadRows(db)[0].id, 'p1');
  const first = queryCrtThreadsPage(db, { limit: 1 });
  assert.equal(first.items[0].id, 'p1');
  assert.equal(first.items[0].ui_pinned, true);
  assert.equal(first.items[0].ui_pinned_at, 10);
  const next = queryCrtThreadsPage(db, { limit: 1, cursor: first.next_cursor });
  assert.equal(next.items[0].id, 'p7');
  assert.equal(next.items[0].ui_pinned, false);
});

test('API маршруты и pins.changed только при реальном изменении', (t) => {
  const db = fixture(t), events = [];
  const handlers = createHandlers({ db, now: () => 42, emit: (...args) => events.push(args) });
  const call = (path, method, body = {}) => {
    const match = matchRoute(path, method);
    return handlers[match.route.name]({ params: match.params, query: new URLSearchParams('entityType=thread'), body });
  };
  assert.equal(call('/api/v1/pins', 'POST', { entityType: 'thread', entityId: 'p1' }).status, 200);
  call('/api/v1/pins', 'POST', { entityType: 'thread', entityId: 'p1' });
  assert.deepEqual(call('/api/v1/pins', 'GET').body.pins, [{ entityType: 'thread', entityId: 'p1', pinnedAt: 42 }]);
  call('/api/v1/pins/thread/p1', 'DELETE'); call('/api/v1/pins/thread/p1', 'DELETE');
  assert.deepEqual(events, [
    ['pins.changed', { entityType: 'thread', entityId: 'p1', pinned: true, pinnedAt: 42 }],
    ['pins.changed', { entityType: 'thread', entityId: 'p1', pinned: false, pinnedAt: null }],
  ]);
});
