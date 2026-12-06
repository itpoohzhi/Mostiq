// @vitest-environment jsdom
// UX-v21 REQ-05 & REQ-07: вкладка ToDo, разблокированный пункт меню постов, TodoList, search-match-badge и SemanticIndexSettings.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from '../App';
import { installMockBridge } from './mm-bridge-mock';
import { normalizeUiTab } from '../api/types';
import { NavTabs } from '../components/nav/NavTabs';
import { TodoList } from '../components/nav/TodoList';
import { buildPostMenuItems } from '../components/menu/postMenuItems';
import { buildThreadMenuItems, type ThreadMenuItem } from '../components/menu/threadMenuItems';
import SearchResultCard from '../components/SearchResultCard';
import SearchLlmPanel from '../components/SearchLlmPanel';
import { SemanticIndexSettings } from '../components/settings/SemanticIndexSettings';
import type { CoreEvent, MmBridge, RequestOptions, ThreadMessage } from '../api';
import type { TodoItem } from '../api/todoTypes';

const listeners = new Set<(ev: CoreEvent) => void>();
const apiRequests: Array<{ path: string; method: string; body: unknown }> = [];

function installMock(items: TodoItem[] = []) {
  listeners.clear();
  apiRequests.length = 0;
  let stateItems = [...items];
  const bridge: MmBridge = {
    async request<T>(path: string, init?: RequestOptions): Promise<T> {
      const method = init?.method ?? 'GET';
      apiRequests.push({ path, method, body: init?.body ?? null });
      if (path.startsWith('/todo?status=done')) {
        return { items: stateItems.filter((i) => i.done_at != null), open_count: stateItems.filter((i) => i.done_at == null).length } as T;
      }
      if (path.startsWith('/todo?status=')) {
        return { items: stateItems.filter((i) => i.done_at == null), open_count: stateItems.filter((i) => i.done_at == null).length } as T;
      }
      if (path === '/todo' && method === 'POST') {
        const b = (init?.body ?? {}) as { kind?: 'post' | 'thread'; post_id?: string; thread_id?: string };
        const created: TodoItem = {
          id: `todo-${stateItems.length + 1}`, kind: b.kind ?? 'post', channel_id: 'ch-1', channel_display_name: 'dev',
          thread_id: b.thread_id ?? 'th-1', post_id: b.post_id ?? null, title: 'Тред', author: 'Аня',
          preview: 'Текст', is_reply: false, note: null, source: 'manual', created_at: Date.now(), done_at: null,
        };
        stateItems = [created, ...stateItems];
        return { item: created, open_count: stateItems.filter((i) => i.done_at == null).length } as T;
      }
      if (path.startsWith('/todo/') && method === 'PATCH') {
        const id = decodeURIComponent(path.slice('/todo/'.length));
        const b = (init?.body ?? {}) as { done?: boolean };
        stateItems = stateItems.map((i) => (i.id === id ? { ...i, done_at: b.done ? Date.now() : null } : i));
        const item = stateItems.find((i) => i.id === id)!;
        return { item, open_count: stateItems.filter((i) => i.done_at == null).length } as T;
      }
      if (path.startsWith('/todo/') && method === 'DELETE') {
        const id = decodeURIComponent(path.slice('/todo/'.length));
        stateItems = stateItems.filter((i) => i.id !== id);
        return null as T;
      }
      if (path === '/indexer/semantic' && method === 'POST') {
        const b = (init?.body ?? {}) as { action?: string; enabled?: boolean; model?: string };
        return {
          ok: true,
          semantic: {
            enabled: b.enabled ?? true,
            paused: b.action === 'pause' || b.enabled === false,
            status: b.enabled === false ? 'disabled' : (b.action === 'pause' ? 'paused' : 'indexing'),
            model: b.model ?? 'web-access/Qwen/Qwen3-Embedding-0.6B',
            done: 120,
            total: 500,
          },
        } as T;
      }
      return {} as T;
    },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp', restarts: 0 }; },
    onEvent(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
  window.mmApi = bridge;
}

beforeEach(() => { installMock(); });
afterEach(() => { cleanup(); delete window.mmApi; delete window.mostiq; vi.restoreAllMocks(); });

describe('UX-v21 ToDo UI и меню', () => {
  it('App: ToDo остаётся слева при открытии канала и треда, счётчик обновляется', async () => {
    installMock([{
      id: 'todo-1', kind: 'post', channel_id: 'ch-1', channel_display_name: 'sdk-dev',
      thread_id: 't1', post_id: 'm1', title: 'Проверить сборку', author: 'Иван',
      preview: 'Нужно проверить билд', is_reply: false, note: null, source: 'manual',
      created_at: Date.now(), done_at: null,
    }]);
    const todoBridge = window.mmApi!;
    const mock = installMockBridge();
    const bridge = window.mmApi!;
    const request = bridge.request.bind(bridge);
    bridge.request = <T,>(path: string, init?: RequestOptions): Promise<T> => (
      path.startsWith('/todo') ? todoBridge.request<T>(path, init) : request<T>(path, init)
    );
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('nav-tab-todo').textContent).toBe('ToDo'));
    expect(screen.queryByTestId('nav-tab-todo-badge')).toBeNull();
    fireEvent.click(screen.getByTestId('nav-tab-todo'));
    await screen.findByTestId('todo-item');
    expect(screen.queryByLabelText('Фильтр тредов')).toBeNull();
    fireEvent.click(screen.getByTestId('todo-item-open'));
    await screen.findByTestId('channel-feed-panel');
    expect(screen.getByTestId('channel-feed-title').textContent).toContain('sdk-dev');
    expect(screen.getByTestId('todo-list')).toBeTruthy();
    await waitFor(() => expect(mock.calls.some((c) => c.path.includes('/channels/ch-1/posts') && c.path.includes('m1'))).toBe(true));
    act(() => window.dispatchEvent(new CustomEvent('mostiq:open-target', { detail: { threadId: 't1', postId: 'm2' } })));
    await screen.findByTestId('slim-thread-header');
    expect(screen.queryByTestId('channel-feed-panel')).toBeNull();
    expect(screen.getByTestId('todo-list')).toBeTruthy();
    expect(mock.calls.some((c) => /[?&]tab=todo(?:&|$)/.test(c.path))).toBe(false);
    fireEvent.click(screen.getByTestId('todo-item-toggle'));
    await waitFor(() => expect(apiRequests.some((r) => r.method === 'PATCH' && r.path === '/todo/todo-1')).toBe(true));
    expect(screen.getByTestId('nav-tab-todo').textContent).toBe('ToDo');
    expect(screen.queryByTestId('nav-tab-todo-badge')).toBeNull();
  });

  it('NavTabs: вкладка ToDo без бейджа и normalizeUiTab(pinned) -> todo', () => {
    expect(normalizeUiTab('pinned')).toBe('todo');
    render(<NavTabs value="todo" onChange={vi.fn()} />);
    expect(screen.getByTestId('nav-tab-todo').textContent).toBe('ToDo');
    expect(screen.queryByTestId('nav-tab-todo-badge')).toBeNull();
  });

  it('postMenuItems и threadMenuItems: пункт ToDo активен и вызывает /api/v1/todo', async () => {
    const msg = { id: 'p-10', author: 'Аня', text: 'Проверить деплой', ts: 1 } as ThreadMessage;
    const postItems = buildPostMenuItems({ message: msg, threadId: 'th-1' });
    const todoEntry = postItems.find((e) => e.kind !== 'separator' && e.testId === 'post-menu-todo');
    expect(todoEntry).toBeTruthy();
    expect(todoEntry && todoEntry.kind !== 'separator' ? todoEntry.label : '').toBe('Добавить в ToDo');
    expect(todoEntry && todoEntry.kind !== 'separator' ? todoEntry.disabled : true).toBeUndefined();
    await act(async () => { if (todoEntry && todoEntry.kind !== 'separator') todoEntry.onSelect?.(); });
    await waitFor(() => expect(apiRequests.some((r) => r.method === 'POST' && r.path === '/todo')).toBe(true));

    const threadItems = buildThreadMenuItems({ threadId: 'th-1', pinned: false });
    const threadTodo = threadItems.find((e) => e.kind !== 'separator' && e.testId === 'thread-menu-todo') as ThreadMenuItem;
    expect(threadTodo.label).toBe('Добавить в ToDo');
  });

  it('TodoList: рендер, отметка выполнения, фильтр Выполненные и навигация mostiq:open-target', async () => {
    installMock([{
      id: 'todo-1', kind: 'post', channel_id: 'ch-dev', channel_display_name: 'Разработка',
      thread_id: 'th-1', post_id: 'p-42', title: 'Релиз SDK', author: 'Иван',
      preview: 'Нужно проверить билд', is_reply: true, note: null, source: 'manual',
      created_at: Date.now() - 1000, done_at: null,
    }]);
    const opened: unknown[] = [];
    const onOpenEvt = (e: Event) => opened.push((e as CustomEvent).detail);
    window.addEventListener('mostiq:open-target', onOpenEvt);
    const onSelectTarget = vi.fn();

    render(<TodoList onSelectTarget={onSelectTarget} />);
    const item = await screen.findByTestId('todo-item');
    expect(item.textContent).toContain('#Разработка');
    expect(item.textContent).toContain('Нужно проверить билд');

    fireEvent.click(screen.getByTestId('todo-item-open'));
    expect(onSelectTarget).toHaveBeenCalledTimes(1);
    expect(opened[0]).toEqual({ channelId: 'ch-dev', threadId: 'th-1', postId: 'p-42', highlight: true });

    fireEvent.click(screen.getByTestId('todo-item-toggle'));
    await waitFor(() => expect(apiRequests.some((r) => r.method === 'PATCH' && r.path === '/todo/todo-1')).toBe(true));

    fireEvent.click(screen.getByTestId('todo-filter-done'));
    await waitFor(() => expect(screen.getByTestId('todo-item')).toBeTruthy());
    window.removeEventListener('mostiq:open-target', onOpenEvt);
  });
});

describe('UX-v21 Поиск: matched_by, semantic_only и SemanticIndexSettings', () => {
  it('SearchResultCard показывает search-match-badge (Текст / Смысл / Текст + Смысл)', () => {
    const base = { thread_id: 't1', thread_title: 'T', snippet: 'abc', ts: Date.now() };
    const { rerender } = render(
      <SearchResultCard threadId="t1" title="T" hits={[{ ...base, message_id: 'm1', matched_by: ['fts', 'vector'] }]} onSelectHit={vi.fn()} />,
    );
    expect(screen.getByTestId('search-match-badge').textContent).toBe('Текст + Смысл');
    rerender(<SearchResultCard threadId="t1" title="T" hits={[{ ...base, message_id: 'm2', matched_by: ['vector'] }]} onSelectHit={vi.fn()} />);
    expect(screen.getByTestId('search-match-badge').textContent).toBe('Смысл');
    rerender(<SearchResultCard threadId="t1" title="T" hits={[{ ...base, message_id: 'm3', matched_by: ['fts'] }]} onSelectHit={vi.fn()} />);
    expect(screen.getByTestId('search-match-badge').textContent).toBe('Текст');
  });

  it('SearchLlmPanel честно показывает semantic_only', () => {
    render(<SearchLlmPanel info={{ status: 'semantic_only' }} />);
    expect(screen.getByTestId('search-llm-status').textContent).toContain('Показаны семантические и полнотекстовые совпадения');
  });

  it('SemanticIndexSettings показывает прогресс, переключает индекс и выбирает модель', async () => {
    render(
      <SemanticIndexSettings
        semantic={{ enabled: true, paused: false, status: 'indexing', model: 'web-access/Qwen/Qwen3-Embedding-0.6B', done: 1240, total: 48821 }}
      />,
    );
    expect(screen.getByTestId('semantic-index-status').textContent).toContain('1240 / 48821');
    fireEvent.click(screen.getByTestId('semantic-index-toggle'));
    await waitFor(() => expect(apiRequests.some((r) => r.path === '/indexer/semantic' && r.method === 'POST')).toBe(true));
    fireEvent.change(screen.getByTestId('semantic-model-select'), { target: { value: 'web-access/BAAI/bge-m3' } });
    await waitFor(() => expect(apiRequests.some((r) => JSON.stringify(r.body).includes('BAAI/bge-m3'))).toBe(true));
  });
});
