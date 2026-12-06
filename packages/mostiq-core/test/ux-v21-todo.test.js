// UX-v21 REQ-05: схема todo_items, идемпотентная миграция pinned, CRUD для post/thread, dual-write и SSE todo.changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandlers } from '../src/api.js';
import { applyTodoSchema } from '../src/schema-todo.js';
import { addTodo, deleteTodo, listTodos, updateTodo } from '../src/todo-store.js';
import { seededDb, testDb, T0 } from './helpers.js';

test('идемпотентная миграция triage_state.pinned = 1 -> todo_items', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  ctx.db.prepare('INSERT OR REPLACE INTO triage_state (thread_id, status, snooze_until, pinned, updated_at) VALUES (?, ?, 0, 1, ?)')
    .run('p1', 'inbox', T0 + 50);

  applyTodoSchema(ctx.db, { now: T0 + 100 });
  applyTodoSchema(ctx.db, { now: T0 + 200 });

  const list = listTodos(ctx.db, { status: 'open' });
  assert.equal(list.open_count, 1);
  assert.equal(list.items[0].id, 'pin:p1');
  assert.equal(list.items[0].kind, 'thread');
  assert.equal(list.items[0].source, 'migrated_pin');
  assert.equal(list.items[0].channel_id, 'c_dev');
  assert.equal(list.items[0].channel_display_name, 'Разработка');
});

test('CRUD для kind=post и kind=thread с dual-write triage_state.pinned и 404 на неизвестную цель', (t) => {
  const ctx = seededDb();
  t.after(ctx.close);

  assert.throws(() => addTodo(ctx.db, { kind: 'post', post_id: 'missing-post' }, { now: T0 }), (e) => e.status === 404);
  assert.throws(() => addTodo(ctx.db, { kind: 'thread', thread_id: 'missing-thread' }, { now: T0 }), (e) => e.status === 404);

  // Пост-ответ внутри треда p1 (p4 is_reply === true)
  const pAdd = addTodo(ctx.db, { kind: 'post', post_id: 'p4', note: 'Проверить кеш' }, { now: T0 + 10 });
  assert.equal(pAdd.created, true);
  assert.equal(pAdd.item.kind, 'post');
  assert.equal(pAdd.item.thread_id, 'p1');
  assert.equal(pAdd.item.post_id, 'p4');
  assert.equal(pAdd.item.is_reply, true);
  assert.equal(pAdd.item.channel_id, 'c_dev');
  assert.ok(pAdd.item.preview.length <= 160);

  // Идемпотентное добавление того же открытого поста
  const pDup = addTodo(ctx.db, { kind: 'post', post_id: 'p4' }, { now: T0 + 20 });
  assert.equal(pDup.created, false);
  assert.equal(pDup.item.id, pAdd.item.id);

  // Тред: dual-write triage_state.pinned = 1
  const tAdd = addTodo(ctx.db, { kind: 'thread', thread_id: 'p7' }, { now: T0 + 30 });
  assert.equal(tAdd.created, true);
  assert.equal(ctx.db.prepare('SELECT pinned FROM triage_state WHERE thread_id = ?').get('p7').pinned, 1);

  // Валидация note > 500
  assert.throws(() => updateTodo(ctx.db, tAdd.item.id, { note: 'x'.repeat(501) }, { now: T0 + 40 }), (e) => e.status === 400);

  // Закрытие тредового ToDo сбрасывает pinned = 0; повторное открытие возвращает pinned = 1
  const doneRes = updateTodo(ctx.db, tAdd.item.id, { done: true, note: 'Сделано' }, { now: T0 + 50 });
  assert.equal(doneRes.item.done_at, T0 + 50);
  assert.equal(doneRes.open_count, 1);
  assert.equal(ctx.db.prepare('SELECT pinned FROM triage_state WHERE thread_id = ?').get('p7').pinned, 0);

  updateTodo(ctx.db, tAdd.item.id, { done: false }, { now: T0 + 60 });
  assert.equal(ctx.db.prepare('SELECT pinned FROM triage_state WHERE thread_id = ?').get('p7').pinned, 1);

  // Удаление тредового ToDo снимает pinned = 0
  const del = deleteTodo(ctx.db, tAdd.item.id, { now: T0 + 70 });
  assert.equal(del.deleted, true);
  assert.equal(ctx.db.prepare('SELECT pinned FROM triage_state WHERE thread_id = ?').get('p7').pinned, 0);
});

test('HTTP-роуты /api/v1/todo и SSE todo.changed', async (t) => {
  const ctx = seededDb();
  t.after(ctx.close);
  const events = [];
  const handlers = createHandlers({ db: ctx.db, dataDir: ctx.dir, now: () => T0 + 500, emit: (type, payload) => events.push({ type, payload }), env: {} });

  const postRes = handlers.addTodo({ body: { kind: 'post', post_id: 'p1' } });
  assert.equal(postRes.status, 201);
  assert.equal(postRes.body.open_count, 1);

  const dupRes = handlers.addTodo({ body: { kind: 'post', post_id: 'p1' } });
  assert.equal(dupRes.status, 200);

  const listOpen = handlers.listTodos({ query: new URLSearchParams('status=open') });
  assert.equal(listOpen.status, 200);
  assert.equal(listOpen.body.items.length, 1);

  const patchRes = handlers.updateTodo({ params: [postRes.body.item.id], body: { done: true } });
  assert.equal(patchRes.status, 200);
  assert.equal(patchRes.body.open_count, 0);

  const listDone = handlers.listTodos({ query: new URLSearchParams('status=done') });
  assert.equal(listDone.body.items.length, 1);

  const delRes = handlers.deleteTodo({ params: [postRes.body.item.id] });
  assert.equal(delRes.status, 204);
  assert.equal(Buffer.isBuffer(delRes.body), true);
  assert.equal(delRes.body.length, 0);

  assert.deepEqual(events.map((e) => [e.type, e.payload.op, e.payload.open_count]), [
    ['todo.changed', 'add', 1],
    ['todo.changed', 'add', 1],
    ['todo.changed', 'update', 0],
    ['todo.changed', 'delete', 0],
  ]);
});

test('изолированная БД без предварительного migrate всё равно работает с applyTodoSchema', (t) => {
  const ctx = testDb();
  t.after(ctx.close);
  assert.equal(listTodos(ctx.db).open_count, 0);
});
