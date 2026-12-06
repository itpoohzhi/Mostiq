import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoreEvent, MentionInteraction, MmBridge } from '../api/types';
import { fetchGlobalFeed, GLOBAL_FEED_FILTERS_KEY, type GlobalFeedPost } from '../api/feed';
import { useGlobalFeed } from '../hooks/useGlobalFeed';
import GlobalFeedView from '../components/feed/GlobalFeedView';

type FeedCoreEvent = CoreEvent & { user_id?: string };
const virtual = vi.hoisted(() => ({ measure: vi.fn(), options: vi.fn() }));
vi.mock('@tanstack/react-virtual', () => ({ useVirtualizer: (options: { count: number }) => {
  virtual.options(options);
  return { measureElement: virtual.measure, getTotalSize: () => options.count * 160,
    getVirtualItems: () => Array.from({ length: Math.min(options.count, 2) }, (_, index) => ({ index, start: index * 160 })) };
} }));
vi.mock('../hooks/useAvatar', () => ({ useAvatar: () => ({ url: null, loading: false, error: false }) }));

const post = (id: string, ts = 1000): GlobalFeedPost => ({
  id, author: 'Анна', text: `Текст ${id}`, ts, channel_id: 'ch', channel_name: 'dev',
  channel_display_name: 'Разработка', channel_type: 'O', is_dm: false, thread_id: 'root',
});

let events: Set<(event: FeedCoreEvent) => void>;
let request: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const bag = new Map<string, string>();
  const storage = { getItem: (k: string) => bag.get(k) ?? null, setItem: (k: string, v: string) => { bag.set(k, String(v)); }, removeItem: (k: string) => { bag.delete(k); }, clear: () => { bag.clear(); } };
  vi.stubGlobal('localStorage', storage); Object.defineProperty(window, 'localStorage', { value: storage, configurable: true }); localStorage.clear();
  events = new Set(); virtual.options.mockClear(); virtual.measure.mockClear();
  request = vi.fn(async () => ({ items: [post('a')], has_more: true, next_cursor: { before_ts: 1000, before_id: 'a' } }));
  window.mmApi = { request, status: async () => ({ state: 'ready', port: 0, pid: null, dataDir: '', restarts: 0 }),
    onEvent: (cb) => { events.add(cb); return () => { events.delete(cb); }; } } as MmBridge;
});
afterEach(() => vi.restoreAllMocks());

describe('UX-v11/v12/v21: общая лента (новые внизу)', () => {
  it('передаёт обратную совместимость, order/after и channel_ids/user_ids (CSV, дедуп, пропуск пустых)', async () => {
    await fetchGlobalFeed({ before_ts: 1000, before_id: 'a/b', channel_type: 'dm', include_muted: true, team_id: 'team', q: 'срок' });
    const legacyUrl = new URL(request.mock.calls[0][0] as string, 'http://localhost');
    expect(legacyUrl.pathname).toBe('/feed');
    expect(Object.fromEntries(legacyUrl.searchParams)).toEqual({ before_ts: '1000', before_id: 'a/b', channel_type: 'dm', include_muted: 'true', team_id: 'team', q: 'срок' });

    await fetchGlobalFeed({ channel_ids: [' c1 ', '', 'c1', 'c2'], user_ids: [] });
    const filterUrl = new URL(request.mock.calls[1][0] as string, 'http://localhost');
    expect(filterUrl.searchParams.get('channel_ids')).toBe('c1,c2');
    expect(filterUrl.searchParams.has('user_ids')).toBe(false);

    await fetchGlobalFeed({ order: 'asc', after: '1000:a' });
    const ascUrl = new URL(request.mock.calls[2][0] as string, 'http://localhost');
    expect(Object.fromEntries(ascUrl.searchParams)).toEqual({ order: 'asc', after: '1000:a' });
  });

  it('догружает историю сверху по курсору без дублей, сбрасывает страницы при смене фильтра и сохраняет фильтры', async () => {
    const hook = renderHook(() => useGlobalFeed());
    await waitFor(() => expect(hook.result.current.items).toHaveLength(1));
    expect(request.mock.calls[0][0]).toContain('order=asc');
    request.mockResolvedValueOnce({ items: [post('a'), post('b', 900)], has_more: false, next_cursor: null });
    await act(() => hook.result.current.loadMore());
    expect(hook.result.current.items.map((p) => p.id)).toEqual(['b', 'a']);
    expect(request.mock.calls[1][0]).toContain('before_ts=1000&before_id=a');
    expect(hook.result.current.hasMore).toBe(false);

    act(() => hook.result.current.addChannelFilter('ch-1'));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(1));
    expect(request.mock.calls.at(-1)?.[0]).toContain('channel_ids=ch-1');
    expect(request.mock.calls.at(-1)?.[0]).not.toContain('before_id');
    expect(JSON.parse(localStorage.getItem(GLOBAL_FEED_FILTERS_KEY)!)).toEqual({ channel_ids: ['ch-1'], user_ids: [], exclude_channel_ids: [], exclude_user_ids: [] });

    hook.unmount();
    const restored = renderHook(() => useGlobalFeed());
    expect(restored.result.current.filters).toEqual({ channel_ids: ['ch-1'], user_ids: [], exclude_channel_ids: [], exclude_user_ids: [] });
    await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toContain('channel_ids=ch-1'));
  });

  it('соблюдает fail-open фильтрацию posts.created и обновляется по всем SSE-событиям', async () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
    localStorage.setItem(GLOBAL_FEED_FILTERS_KEY, JSON.stringify({ channel_ids: ['ch-1'], user_ids: [] }));
    const hook = renderHook(() => useGlobalFeed());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(request).toHaveBeenCalledTimes(1);

    act(() => events.forEach((cb) => cb({ type: 'posts.created', channel_id: 'ch-other', post_id: 'p1' })));
    expect(request).toHaveBeenCalledTimes(1);

    act(() => events.forEach((cb) => cb({ type: 'posts.created', post_id: 'p2' })));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(2));

    act(() => hook.result.current.addUserFilter('u-1'));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));

    act(() => events.forEach((cb) => cb({ type: 'posts.created', channel_id: 'ch-other', post_id: 'p3' })));
    await waitFor(() => expect(request).toHaveBeenCalledTimes(4));

    act(() => events.forEach((cb) => cb({ type: 'posts.created', channel_id: 'ch-other', user_id: 'u-other', post_id: 'p4' })));
    expect(request).toHaveBeenCalledTimes(4);

    let expectedCalls = 4;
    for (const type of ['mm.synced', 'core.ready', 'thread_updated', 'threads.updated', 'reaction.updated', 'mute.created', 'mute.undone']) {
      expectedCalls += 1;
      act(() => events.forEach((cb) => cb({ type })));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(expectedCalls));
    }
    rafSpy.mockRestore();
  });

  it('posts.created догоняет хвост через after и добавляет новые посты в конец, сохраняя историю', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
    const onAppend = vi.fn();
    request.mockResolvedValueOnce({ items: [post('m2', 2000)], has_more: true, next_cursor: { before_ts: 2000, before_id: 'm2' } });
    const hook = renderHook(() => useGlobalFeed(null, { onAppend }));
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    request.mockResolvedValueOnce({ items: [post('m1', 1000)], has_more: true, next_cursor: { before_ts: 1000, before_id: 'm1' } });
    await act(() => hook.result.current.loadMore());
    expect(hook.result.current.items.map((p) => p.id)).toEqual(['m1', 'm2']);

    request.mockResolvedValueOnce({ items: [post('m2', 2000), post('m3', 3000), post('m4', 3000)], has_more: false, next_cursor: null, next_after: null });
    act(() => events.forEach((cb) => cb({ type: 'posts.created', post_id: 'm4' })));
    await waitFor(() => expect(hook.result.current.items.map((p) => p.id)).toEqual(['m1', 'm2', 'm3', 'm4']));
    expect(request.mock.calls.at(-1)?.[0]).toContain('after=2000%3Am2');
    expect(hook.result.current.hasMore).toBe(true);
    expect(onAppend).toHaveBeenCalledWith(2, { own: false });
    expect(hook.result.current.appendCount).toBe(2);
  });

  it('помечает собственные посты (own) и не дублирует уже известные', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { cb(0); return 1; });
    const onAppend = vi.fn();
    const hook = renderHook(() => useGlobalFeed(null, { meUserId: 'me', onAppend }));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(1));
    request.mockResolvedValueOnce({ items: [post('a'), { ...post('mine', 2000), user_id: 'me' }], has_more: false, next_cursor: null });
    act(() => events.forEach((cb) => cb({ type: 'posts.created', post_id: 'mine' })));
    await waitFor(() => expect(hook.result.current.items.map((p) => p.id)).toEqual(['a', 'mine']));
    expect(onAppend).toHaveBeenCalledTimes(1);
    expect(onAppend).toHaveBeenCalledWith(1, { own: true });
  });

  it('коалесит SSE во время in-flight запроса в одно отложенное обновление', async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => { frames.push(cb); return frames.length; });
    const hook = renderHook(() => useGlobalFeed());
    await waitFor(() => expect(hook.result.current.loading).toBe(false));

    let resolve!: (value: unknown) => void;
    request.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    request.mockResolvedValueOnce({ items: [post('a'), post('b', 2000)], has_more: false, next_cursor: null });
    act(() => { events.forEach((cb) => cb({ type: 'posts.created' })); frames.shift()!(0); });
    expect(request).toHaveBeenCalledTimes(2);
    act(() => { for (let i = 0; i < 2; i += 1) { events.forEach((cb) => cb({ type: 'reaction.updated' })); frames.shift()!(0); } });
    expect(request).toHaveBeenCalledTimes(2);
    await act(async () => { resolve({ items: [post('b', 2000)], has_more: false, next_cursor: null }); });
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(hook.result.current.items.map((p) => p.id)).toEqual(['a', 'b']));
  });

  it('рендерит фильтр + по каналам и авторам, сентинел истории сверху, виртуализацию', async () => {
    const channel = vi.fn(), thread = vi.fn();
    const mentionContext: MentionInteraction = {
      channels: [{ id: 'ch-1', type: 'O', name: 'dev', display_name: 'Разработка', threads_count: 1, unread_count: 0 }, { id: 'dm-1', type: 'D', name: 'dm', display_name: 'Пётр', threads_count: 1, unread_count: 0 }],
      users: [{ id: 'u-1', username: 'ivanov', first_name: 'Иван', last_name: 'Иванов' }], onSearchMention: vi.fn(),
    };
    const view = render(<GlobalFeedView onOpenChannel={channel} onOpenThread={thread} mentionContext={mentionContext} />);
    await waitFor(() => expect(screen.getByText('Текст a')).toBeTruthy());

    for (const oldLabel of ['Все', 'Каналы', 'Личные', 'Показать замьюченные', 'Обновить']) expect(screen.queryByText(oldLabel)).toBeNull();
    expect(screen.getByTestId('global-feed-filter-bar')).toBeTruthy();
    expect(screen.getByTestId('global-feed-filter-add').textContent).toBe('+ Показывать');
    expect(screen.getByTestId('global-feed-filter-exclude').textContent).toBe('− Исключить');
    expect(virtual.measure).toHaveBeenCalled();
    expect(virtual.options).toHaveBeenLastCalledWith(expect.objectContaining({ count: 1, getItemKey: expect.any(Function) }));
    const scroller = view.container.querySelector('.global-feed-scroll') as HTMLDivElement;
    expect(scroller.firstElementChild?.getAttribute('data-testid')).toBe('global-feed-load-more-sentinel');
    fireEvent.click(screen.getByText('#Разработка')); expect(channel).toHaveBeenCalledWith('ch'); expect(thread).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('feed-row-open-thread')); expect(thread).toHaveBeenCalledWith('root', 'a');

    fireEvent.click(screen.getByTestId('global-feed-filter-add')); expect(screen.getByTestId('global-feed-filter-input')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' }); expect(screen.queryByTestId('global-feed-filter-input')).toBeNull();

    fireEvent.click(screen.getByTestId('global-feed-filter-add'));
    const input = screen.getByTestId('global-feed-filter-input');
    fireEvent.change(input, { target: { value: 'иван' } });
    fireEvent.click(screen.getByText('Иванов Иван'));
    await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toContain('user_ids=u-1'));
    expect(screen.getByTestId('global-feed-chip-user-u-1')).toBeTruthy();

    fireEvent.change(screen.getByTestId('global-feed-filter-input'), { target: { value: 'разраб' } });
    fireEvent.click(screen.getByText('#Разработка', { selector: '.global-feed-filter-option span' }));
    await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).toContain('channel_ids=ch-1'));
    expect(screen.getByTestId('global-feed-chip-channel-ch-1')).toBeTruthy();
    expect(view.container.querySelector('button button')).toBeNull();

    fireEvent.click(screen.getByTestId('global-feed-chip-user-u-1'));
    await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).not.toContain('user_ids='));
    fireEvent.click(screen.getByTestId('global-feed-clear-filters'));
    await waitFor(() => expect(request.mock.calls.at(-1)?.[0]).not.toContain('channel_ids='));
  });

  it('global-feed.css задаёт padding-inline/box-sizing для карточек и не содержит цветовых литералов', () => {
    const cssPath = resolve(dirname(fileURLToPath(import.meta.url)), '../styles/global-feed.css');
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toContain('padding-inline: var(--bubble-tail-size);');
    expect(css).toContain('box-sizing: border-box;');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
