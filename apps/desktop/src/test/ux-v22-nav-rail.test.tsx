// @vitest-environment jsdom
// UX-v22 REQ-03 (ToDo без бейджа) и REQ-04 (R-NAV-RAIL-01: детерминированная левая панель по всем 7 вкладкам).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from '../App';
import { installMockBridge } from './mm-bridge-mock';
import type { RequestOptions, ThreadSummary } from '../api';

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeThread(id: string, title: string, extra: Partial<ThreadSummary> = {}): ThreadSummary {
  return {
    id, title, channel_id: 'ch-1', channel_name: 'sdk-dev', resolved_display_name: 'sdk-dev',
    channel_type: 'O', is_dm: false, triage_status: 'needs_reply', unread: 0, unread_count: 0,
    reply_count: 2, pinned: false, muted: false, preview: `Текст ${title}`, last_ts: Date.now(),
    last_post_at: Date.now(), last_is_me: false, ...extra,
  };
}

afterEach(() => {
  cleanup();
  delete window.mmApi;
  delete window.mostiq;
  vi.restoreAllMocks();
});

describe('UX-v22 REQ-03 & REQ-04: ToDo и детерминированная левая панель', () => {
  it('REQ-03: вкладка ToDo строго «ToDo» (никогда «ToDo1») даже при открытых задачах', async () => {
    installMockBridge();
    const base = window.mmApi!.request.bind(window.mmApi!);
    window.mmApi!.request = <T,>(path: string, init?: RequestOptions): Promise<T> => {
      if (path.startsWith('/todo?status=')) {
        return Promise.resolve({
          items: [{
            id: 'td-1', kind: 'post', channel_id: 'ch-1', channel_display_name: 'sdk-dev',
            thread_id: 't1', post_id: 'm1', title: 'Задача', author: 'Иван', preview: 'Сделать релиз',
            is_reply: false, note: null, source: 'manual', created_at: Date.now(), done_at: null,
          }],
          open_count: 1,
        } as T);
      }
      return base<T>(path, init);
    };
    render(<App />);
    await screen.findByTestId('slim-thread-header');
    expect(screen.getByTestId('nav-tab-todo').textContent).toBe('ToDo');
    expect(screen.queryByTestId('nav-tab-todo-badge')).toBeNull();
  });

  it('REQ-04: Лента и Поиск сохраняют список; Каналы идемпотентны при повторном клике', async () => {
    render((installMockBridge(), <App />));
    await screen.findByTestId('slim-thread-header');
    expect(screen.getByTestId('pane-splitter-left')).toBeTruthy();

    fireEvent.click(screen.getByTestId('nav-tab-feed'));
    expect(screen.getByTestId('pane-splitter-left')).toBeTruthy();
    expect(document.querySelector('.thread-list')).toBeTruthy();
    expect(screen.queryByTestId('channel-browser')).toBeNull();

    fireEvent.click(screen.getByTestId('nav-tab-search'));
    await screen.findByTestId('search-workspace');
    expect(screen.getByTestId('pane-splitter-left')).toBeTruthy();
    expect(document.querySelector('.thread-list')).toBeTruthy();

    const channelsBtn = screen.getByTestId('toggle-channels-btn');
    fireEvent.click(channelsBtn);
    await screen.findByTestId('channel-browser');
    expect(channelsBtn.getAttribute('aria-selected')).toBe('true');

    // Повторный клик по «Каналы» НЕ сбрасывает обратно в inbox.
    fireEvent.click(channelsBtn);
    expect(screen.getByTestId('channel-browser')).toBeTruthy();
    expect(channelsBtn.getAttribute('aria-selected')).toBe('true');
  });

  it('REQ-04: Каналы → Лента/Поиск сохраняют каналы, выбор открывает канал в центре', async () => {
    installMockBridge();
    render(<App />);
    await screen.findByTestId('slim-thread-header');
    fireEvent.click(screen.getByTestId('toggle-channels-btn'));
    await screen.findByTestId('channel-item-ch-1');
    for (const tab of ['feed', 'search']) {
      fireEvent.click(screen.getByTestId(`nav-tab-${tab}`));
      expect(screen.getByTestId('pane-splitter-left')).toBeTruthy();
      expect(screen.getByTestId('channel-browser')).toBeTruthy();
      fireEvent.click(await screen.findByTestId('channel-item-ch-1'));
      await screen.findByTestId('channel-feed-panel');
      expect(screen.getByTestId('toggle-channels-btn').getAttribute('aria-selected')).toBe('true');
      expect(screen.queryByTestId('search-workspace')).toBeNull();
      fireEvent.click(screen.getByTestId('channels-back-btn'));
    }
  });

  it('REQ-04: @Упоминания → Поиск сохраняет треды, выбор открывает тред в центре', async () => {
    installMockBridge();
    render(<App />);
    await screen.findByTestId('slim-thread-header');
    fireEvent.click(screen.getByTestId('nav-tab-mentions'));
    fireEvent.click(screen.getByTestId('nav-tab-search'));
    await screen.findByTestId('search-workspace');
    expect(screen.getByTestId('pane-splitter-left')).toBeTruthy();
    const list = document.querySelector('.thread-list') as HTMLElement;
    expect(list).toBeTruthy();
    fireEvent.click(within(list).getByText('Релиз SDK 2.0'));
    await screen.findByTestId('slim-thread-header');
    expect(screen.queryByTestId('search-workspace')).toBeNull();
    expect(screen.getByTestId('nav-tab-mentions').getAttribute('aria-selected')).toBe('true');
  });

  it('REQ-04: ToDo остаётся в левой панели Ленты и Поиска', async () => {
    installMockBridge();
    render(<App />);
    await screen.findByTestId('slim-thread-header');
    fireEvent.click(screen.getByTestId('nav-tab-todo'));
    await screen.findByTestId('todo-list');
    for (const tab of ['feed', 'search']) {
      fireEvent.click(screen.getByTestId(`nav-tab-${tab}`));
      expect(screen.getByTestId('pane-splitter-left')).toBeTruthy();
      expect(screen.getByTestId('todo-list')).toBeTruthy();
    }
  });

  it('REQ-04: быстрые переключения не допускают гонок, показывают скелетон и не утекают CRT emptyReason', async () => {
    installMockBridge();
    const base = window.mmApi!.request.bind(window.mmApi!);
    const slowActive = makeDeferred<{ threads: ThreadSummary[]; counters: Record<string, number> }>();
    const fastThreads = makeDeferred<{ threads: ThreadSummary[]; total: number; has_more: boolean }>();
    let mentionsCount = 0;
    let activeRequested = false;

    window.mmApi!.request = <T,>(path: string, init?: RequestOptions): Promise<T> => {
      if (path.startsWith('/inbox?tab=active')) { activeRequested = true; return slowActive.promise as Promise<T>; }
      if (path.startsWith('/inbox?tab=mentions')) {
        mentionsCount += 1;
        return Promise.resolve({ threads: mentionsCount === 1 ? [makeThread('m-1', 'Упоминание 1')] : [], counters: {} } as T);
      }
      if (path.startsWith('/inbox?tab=threads')) return fastThreads.promise as Promise<T>;
      return base<T>(path, init);
    };

    render(<App />);
    await screen.findByText('Упоминание 1');

    // Активные (медленный) -> скелетон сразу, старые треды @Упоминания очищены.
    fireEvent.click(screen.getByTestId('nav-tab-active'));
    expect(await screen.findByTestId('threads-skeleton')).toBeTruthy();
    expect(screen.queryByText('Упоминание 1')).toBeNull();

    // Быстро уходим на @Упоминания (пустой список) -> честный emptyReason='mentions', без CRT-кнопки «Показать все».
    fireEvent.click(screen.getByTestId('nav-tab-mentions'));
    const emptyMentions = await screen.findByTestId('threads-empty');
    expect(emptyMentions.getAttribute('data-empty-reason')).toBe('mentions');
    expect(emptyMentions.textContent).toContain('Упоминаний пока нет');
    expect(within(emptyMentions).queryByRole('button', { name: 'Показать все' })).toBeNull();

    // Устаревший ответ «Активные» приходит позже и обязан быть проигнорирован без ошибок.
    await act(async () => {
      slowActive.resolve({ threads: [makeThread('stale-active', 'Устаревший активный тред')], counters: {} });
      await Promise.resolve();
    });
    expect(screen.queryByText('Устаревший активный тред')).toBeNull();
    expect(screen.getByTestId('threads-empty').getAttribute('data-empty-reason')).toBe('mentions');

    // Переключаемся на Треды -> ТоDo -> Каналы -> Лента.
    fireEvent.click(screen.getByTestId('nav-tab-threads'));
    expect(await screen.findByTestId('threads-skeleton')).toBeTruthy();
    await act(async () => {
      fastThreads.resolve({ threads: [makeThread('th-1', 'Тред первой страницы')], total: 2, has_more: true });
      await Promise.resolve();
    });
    await screen.findByText('Тред первой страницы');

    fireEvent.click(screen.getByTestId('nav-tab-todo'));
    await screen.findByTestId('todo-list');
    fireEvent.click(screen.getByTestId('toggle-channels-btn'));
    await screen.findByTestId('channel-browser');
    fireEvent.click(screen.getByTestId('nav-tab-feed'));
    expect(screen.getByTestId('channel-browser')).toBeTruthy();
    expect(activeRequested).toBe(true);
  });

  it('REQ-04: loadMoreThreads после смены вкладки не загрязняет новую вкладку и emptyReason=active честный', async () => {
    installMockBridge();
    const base = window.mmApi!.request.bind(window.mmApi!);
    const slowMore = makeDeferred<{ threads: ThreadSummary[]; total: number; has_more: boolean }>();

    window.mmApi!.request = <T,>(path: string, init?: RequestOptions): Promise<T> => {
      if (path.startsWith('/inbox?tab=threads') && path.includes('offset=1')) return slowMore.promise as Promise<T>;
      if (path.startsWith('/inbox?tab=threads')) {
        return Promise.resolve({ threads: [makeThread('th-1', 'Тред 1')], total: 2, has_more: true } as T);
      }
      if (path.startsWith('/inbox?tab=active')) {
        return Promise.resolve({ threads: [], counters: {} } as T);
      }
      return base<T>(path, init);
    };

    render(<App />);
    await screen.findByTestId('slim-thread-header');
    fireEvent.click(screen.getByTestId('nav-tab-threads'));
    await screen.findByText('Тред 1');

    // Сразу уходим на «Активные» (пусто) до разрешения догрузки.
    fireEvent.click(screen.getByTestId('nav-tab-active'));
    const emptyActive = await screen.findByTestId('threads-empty');
    expect(emptyActive.getAttribute('data-empty-reason')).toBe('active');
    expect(emptyActive.textContent).toContain('Активных тредов пока нет');
    expect(within(emptyActive).queryByRole('button', { name: 'Показать все' })).toBeNull();

    await act(async () => {
      slowMore.resolve({ threads: [makeThread('th-2', 'Поздний тред догрузки')], total: 2, has_more: false });
      await Promise.resolve();
    });
    expect(screen.queryByText('Поздний тред догрузки')).toBeNull();
    expect(screen.getByTestId('threads-empty').getAttribute('data-empty-reason')).toBe('active');
  });

  it('REQ-04: SSE pins.changed тихо обновляет inbox (сохраняя selectedId) и ChannelBrowser', async () => {
    const mock = installMockBridge();
    render(<App />);
    await screen.findByTestId('slim-thread-header');
    const inboxBefore = mock.calls.filter((c) => c.path.startsWith('/inbox?tab=mentions')).length;

    act(() => mock.emit({ type: 'pins.changed' }));
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.path.startsWith('/inbox?tab=mentions')).length).toBeGreaterThan(inboxBefore);
    });
    expect(screen.getByTestId('slim-thread-header')).toBeTruthy();

    fireEvent.click(screen.getByTestId('toggle-channels-btn'));
    await screen.findByTestId('channel-browser');
    const channelsBefore = mock.calls.filter((c) => c.path.startsWith('/channels')).length;

    act(() => mock.emit({ type: 'pins.changed' }));
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.path.startsWith('/channels')).length).toBeGreaterThan(channelsBefore);
    });
  });
});
