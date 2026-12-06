import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useGlobalFeed } from '../hooks/useGlobalFeed';
import { fetchGlobalFeed, GLOBAL_FEED_FILTERS_KEY } from '../api/feed';
import { GlobalFeedFilterBar } from '../components/feed/GlobalFeedFilterBar';
import type { CoreEvent, MmBridge } from '../api/types';

let events: Set<(event: CoreEvent & { user_id?: string }) => void>;
let request: ReturnType<typeof vi.fn>;
beforeEach(() => {
  const bag = new Map<string, string>();
  const storage = { getItem: (key: string) => bag.get(key) ?? null, setItem: (key: string, value: string) => bag.set(key, value) };
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  events = new Set();
  request = vi.fn(async () => ({ items: [], has_more: false, next_cursor: null }));
  window.mmApi = { request, status: vi.fn(), onEvent: (callback) => { events.add(callback); return () => { events.delete(callback); }; } } as MmBridge;
});
afterEach(() => vi.restoreAllMocks());

it('мигрирует v1, переключает include/exclude без конфликта и сохраняет четыре набора', async () => {
  localStorage.setItem(GLOBAL_FEED_FILTERS_KEY, JSON.stringify({ channel_ids: ['dev'], user_ids: ['anna'] }));
  const hook = renderHook(() => useGlobalFeed());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.filters).toEqual({ channel_ids: ['dev'], user_ids: ['anna'], exclude_channel_ids: [], exclude_user_ids: [] });
  act(() => hook.result.current.addExcludeChannelFilter('dev'));
  act(() => hook.result.current.addExcludeUserFilter('anna'));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.filters).toEqual({ channel_ids: [], user_ids: [], exclude_channel_ids: ['dev'], exclude_user_ids: ['anna'] });
  expect(JSON.parse(localStorage.getItem(GLOBAL_FEED_FILTERS_KEY)!)).toEqual(hook.result.current.filters);
  act(() => hook.result.current.addChannelFilter('dev'));
  act(() => hook.result.current.addUserFilter('anna'));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(hook.result.current.filters.exclude_channel_ids).toEqual([]);
  expect(hook.result.current.filters.exclude_user_ids).toEqual([]);
});

it('передаёт CSV exclude и не догоняет по SSE исключённые посты (новые внизу)', async () => {
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
  await fetchGlobalFeed({ exclude_channel_ids: ['dev', 'dev'], exclude_user_ids: ['anna'] });
  expect(request.mock.calls[0][0]).toContain('exclude_channel_ids=dev&exclude_user_ids=anna');
  localStorage.setItem(GLOBAL_FEED_FILTERS_KEY, JSON.stringify({ exclude_channel_ids: ['dev'], exclude_user_ids: ['anna'] }));
  const hook = renderHook(() => useGlobalFeed());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  const calls = request.mock.calls.length;
  act(() => {
    events.forEach((cb) => cb({ type: 'posts.created', channel_id: 'dev', post_id: 'blocked-channel' }));
    events.forEach((cb) => cb({ type: 'posts.created', user_id: 'anna', post_id: 'blocked-user' }));
  });
  expect(request).toHaveBeenCalledTimes(calls);
  expect(hook.result.current.appendCount).toBe(0);
  request.mockResolvedValueOnce({ items: [{ id: 'allowed', author: 'Боб', text: 'Текст', ts: 5, channel_id: 'other', channel_name: 'o', channel_display_name: 'O', channel_type: 'O', is_dm: false, thread_id: 'allowed' }], has_more: false, next_cursor: null });
  act(() => events.forEach((cb) => cb({ type: 'posts.created', channel_id: 'other', user_id: 'bob', post_id: 'allowed' })));
  await waitFor(() => expect(request).toHaveBeenCalledTimes(calls + 1));
  await waitFor(() => expect(hook.result.current.items.map((p) => p.id)).toEqual(['allowed']));
});

it('переключает режим в поповере и показывает отдельные exclude чипы', async () => {
  const hook = renderHook(() => useGlobalFeed());
  const View = () => {
    const feed = hook.result.current;
    return <GlobalFeedFilterBar filters={feed.filters} channels={[{ id: 'dev', type: 'O', name: 'dev', display_name: 'Разработка', threads_count: 0, unread_count: 0 }]} users={[{ id: 'anna', username: 'anna' }]}
      onAddChannel={feed.addChannelFilter} onRemoveChannel={feed.removeChannelFilter} onAddUser={feed.addUserFilter} onRemoveUser={feed.removeUserFilter}
      onAddExcludeChannel={feed.addExcludeChannelFilter} onRemoveExcludeChannel={feed.removeExcludeChannelFilter} onAddExcludeUser={feed.addExcludeUserFilter} onRemoveExcludeUser={feed.removeExcludeUserFilter} onClear={feed.clearFilters} />;
  };
  const view = render(<View />);
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  expect(screen.getByTestId('global-feed-filter-add').textContent).toBe('+ Показывать');
  expect(screen.getByTestId('global-feed-filter-exclude').textContent).toBe('− Исключить');
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByTestId('global-feed-filter-exclude'));
  expect(screen.getByTestId('global-feed-mode-exclude').getAttribute('aria-checked')).toBe('true');
  fireEvent.click(screen.getByText('#Разработка'));
  view.rerender(<View />);
  const chip = screen.getByTestId('global-feed-chip-exclude-channel-dev');
  expect(chip.textContent).toContain('−');
  expect(chip.getAttribute('aria-label')).toContain('Исключено');
  fireEvent.click(chip);
  view.rerender(<View />);
  expect(screen.queryByTestId('global-feed-chip-exclude-channel-dev')).toBeNull();
  fireEvent.change(screen.getByTestId('global-feed-filter-input'), { target: { value: '-anna' } });
  fireEvent.click(screen.getByText('anna'));
  view.rerender(<View />);
  expect(screen.getByTestId('global-feed-chip-exclude-user-anna')).toBeTruthy();
  fireEvent.change(screen.getByTestId('global-feed-filter-input'), { target: { value: '+anna' } });
  expect(screen.getByTestId('global-feed-mode-include').getAttribute('aria-checked')).toBe('true');
  expect(screen.getByText('anna')).toBeTruthy();
  fireEvent.click(screen.getByText('Сбросить'));
  view.rerender(<View />);
  expect(screen.queryByTestId('global-feed-chip-exclude-user-anna')).toBeNull();
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
});
