// Клиентская обёртка ToDo API (/api/v1/todo) и синхронный кэш для меню постов/тредов.
import { apiFetch } from './client';
import type {
  AddTodoPayload, TodoItem, TodoListResponse, TodoMutationResponse,
  TodoStatusFilter, UpdateTodoPayload,
} from './todoTypes';

export type {
  AddTodoPayload, TodoItem, TodoKind, TodoListResponse, TodoMutationResponse,
  TodoSource, TodoStatusFilter, UpdateTodoPayload,
} from './todoTypes';

const enc = encodeURIComponent;
export const TODO_CHANGED_EVENT = 'mostiq:todo-changed';

const postTodoCache = new Map<string, TodoItem>();
const threadTodoCache = new Map<string, TodoItem>();

function cacheItem(item: TodoItem): void {
  if (item.done_at == null) {
    if (item.kind === 'post' && item.post_id) postTodoCache.set(item.post_id, item);
    if (item.kind === 'thread') threadTodoCache.set(item.thread_id, item);
    return;
  }
  if (item.kind === 'post' && item.post_id && postTodoCache.get(item.post_id)?.id === item.id) {
    postTodoCache.delete(item.post_id);
  }
  if (item.kind === 'thread' && threadTodoCache.get(item.thread_id)?.id === item.id) {
    threadTodoCache.delete(item.thread_id);
  }
}

function uncacheId(id: string): void {
  for (const [k, v] of postTodoCache) if (v.id === id) postTodoCache.delete(k);
  for (const [k, v] of threadTodoCache) if (v.id === id) threadTodoCache.delete(k);
}

function notifyTodoChanged(): void {
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent(TODO_CHANGED_EVENT));
  }
}

export function getCachedTodoForPost(postId: string): TodoItem | null {
  return postTodoCache.get(postId) ?? null;
}

export function getCachedTodoForThread(threadId: string): TodoItem | null {
  return threadTodoCache.get(threadId) ?? null;
}

export function subscribeTodoCache(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => callback();
  window.addEventListener(TODO_CHANGED_EVENT, handler);
  return () => window.removeEventListener(TODO_CHANGED_EVENT, handler);
}

export async function listTodos(status: TodoStatusFilter = 'open'): Promise<TodoListResponse> {
  const res = await apiFetch<TodoListResponse>(`/todo?status=${enc(status)}`);
  const items = Array.isArray(res?.items) ? res.items : [];
  if (status === 'open') {
    postTodoCache.clear();
    threadTodoCache.clear();
    for (const item of items) cacheItem(item);
  }
  return { items, open_count: Number(res?.open_count ?? items.filter((i) => i.done_at == null).length) };
}

export async function addTodo(payload: AddTodoPayload): Promise<TodoMutationResponse> {
  const res = await apiFetch<TodoMutationResponse>('/todo', { method: 'POST', body: payload });
  if (res?.item) cacheItem(res.item);
  notifyTodoChanged();
  return res;
}

export async function updateTodo(id: string, patch: UpdateTodoPayload): Promise<TodoMutationResponse> {
  const res = await apiFetch<TodoMutationResponse>(`/todo/${enc(id)}`, { method: 'PATCH', body: patch });
  if (res?.item) cacheItem(res.item);
  notifyTodoChanged();
  return res;
}

export async function deleteTodo(id: string): Promise<void> {
  await apiFetch<void>(`/todo/${enc(id)}`, { method: 'DELETE' });
  uncacheId(id);
  notifyTodoChanged();
}

export async function togglePostTodo(postId: string): Promise<{ inTodo: boolean; item?: TodoItem }> {
  const cached = getCachedTodoForPost(postId);
  if (cached) {
    await deleteTodo(cached.id);
    return { inTodo: false };
  }
  const res = await addTodo({ kind: 'post', post_id: postId });
  return { inTodo: true, item: res?.item };
}

export async function toggleThreadTodo(threadId: string, currentlyInTodo = false): Promise<{ inTodo: boolean; item?: TodoItem }> {
  const cached = getCachedTodoForThread(threadId);
  if (cached) {
    await deleteTodo(cached.id);
    return { inTodo: false };
  }
  if (currentlyInTodo) {
    const list = await listTodos('open').catch(() => ({ items: [] as TodoItem[], open_count: 0 }));
    const match = list.items.find((i) => i.kind === 'thread' && i.thread_id === threadId);
    await deleteTodo(match ? match.id : `pin:${threadId}`);
    return { inTodo: false };
  }
  const res = await addTodo({ kind: 'thread', thread_id: threadId });
  return { inTodo: true, item: res?.item };
}
