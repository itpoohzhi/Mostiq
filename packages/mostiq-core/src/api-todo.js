// HTTP-роуты ToDo (/api/v1/todo) с SSE-событием todo.changed (UX-v21 REQ-05).
import { listTodos, addTodo, updateTodo, deleteTodo } from './todo-store.js';
import { str } from './util.js';

export const TODO_ROUTES = [
  { method: 'GET', pattern: /^\/api\/v1\/todo$/, name: 'listTodos' },
  { method: 'POST', pattern: /^\/api\/v1\/todo$/, name: 'addTodo' },
  { method: 'PATCH', pattern: /^\/api\/v1\/todo\/([^/]+)$/, name: 'updateTodo' },
  { method: 'DELETE', pattern: /^\/api\/v1\/todo\/([^/]+)$/, name: 'deleteTodo' },
];

const decodeSeg = (raw) => { try { return decodeURIComponent(str(raw)); } catch { return str(raw); } };

export function registerTodoRoutes({ db, now = Date.now, emit = () => {} } = {}) {
  const emitChanged = (id, op, openCount) => {
    if (typeof emit === 'function') emit('todo.changed', { id, op, open_count: openCount });
  };
  return {
    listTodos: ({ query }) => ({ status: 200, body: listTodos(db, { status: str(query.get('status'), 'open') }) }),
    addTodo: ({ body }) => {
      const res = addTodo(db, body, { now: now() });
      emitChanged(res.item.id, 'add', res.open_count);
      return { status: res.created ? 201 : 200, body: { item: res.item, open_count: res.open_count } };
    },
    updateTodo: ({ params, body }) => {
      const id = decodeSeg(params[0]);
      const res = updateTodo(db, id, body, { now: now() });
      emitChanged(res.item.id, 'update', res.open_count);
      return { status: 200, body: { item: res.item, open_count: res.open_count } };
    },
    deleteTodo: ({ params }) => {
      const id = decodeSeg(params[0]);
      const res = deleteTodo(db, id, { now: now() });
      emitChanged(res.id, 'delete', res.open_count);
      return { status: 204, body: Buffer.alloc(0) };
    },
  };
}
