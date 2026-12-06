import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GLOBAL_FEED_FILTERS_KEY, type GlobalFeedFilters } from '../api/feed';
import type { MmBridge } from '../api/types';
import { useGlobalFeed } from '../hooks/useGlobalFeed';
import GlobalFeedView from '../components/feed/GlobalFeedView';
import { GlobalFeedFilterBar } from '../components/feed/GlobalFeedFilterBar';
import { OPEN_TARGET_EVENT, openTarget, type OpenTargetPayload } from '../lib/openTarget';

vi.mock('@tanstack/react-virtual', () => ({ useVirtualizer: (options: { count: number }) => ({
  measureElement: vi.fn(), getTotalSize: () => options.count * 160,
  getVirtualItems: () => Array.from({ length: options.count }, (_, index) => ({ index, start: index * 160 })),
}) }));
vi.mock('../hooks/useAvatar', () => ({ useAvatar: () => ({ url: null, loading: false, error: false }) }));

const EMPTY: GlobalFeedFilters = { channel_ids: [], user_ids: [], exclude_channel_ids: [], exclude_user_ids: [] };
const noop = () => {};
let request: ReturnType<typeof vi.fn>;

beforeEach(() => {
  const bag = new Map<string, string>();
  const storage = { getItem: (k: string) => bag.get(k) ?? null, setItem: (k: string, v: string) => { bag.set(k, String(v)); }, removeItem: (k: string) => { bag.delete(k); }, clear: () => { bag.clear(); } };
  vi.stubGlobal('localStorage', storage);
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  request = vi.fn(async () => ({ items: [], has_more: false, next_cursor: null }));
  window.mmApi = { request, status: vi.fn(), onEvent: () => noop } as MmBridge;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function Bar({ filters, onClear = noop }: { filters: GlobalFeedFilters; onClear?: () => void }) {
  return <GlobalFeedFilterBar filters={filters} onAddChannel={noop} onRemoveChannel={noop} onAddUser={noop} onRemoveUser={noop} onClear={onClear} />;
}

describe('UX-v21: единая кнопка «Сбросить»', () => {
  it('всегда в DOM, приглушена и disabled без фильтров', () => {
    const onClear = vi.fn();
    render(<Bar filters={EMPTY} onClear={onClear} />);
    const reset = screen.getByTestId('global-feed-clear-filters') as HTMLButtonElement;
    expect(reset.getAttribute('data-reset-btn')).toBe('true');
    expect(reset.disabled).toBe(true);
    expect(reset.title).toBe('Нет активных фильтров');
    fireEvent.click(reset);
    expect(onClear).not.toHaveBeenCalled();
  });

  it('активна при фильтрах, одна в DOM, стоит в левой группе перед чипами', () => {
    const onClear = vi.fn();
    render(<Bar filters={{ ...EMPTY, channel_ids: ['dev'], exclude_user_ids: ['anna'] }} onClear={onClear} />);
    expect(screen.getAllByText('Сбросить')).toHaveLength(1);
    expect(document.querySelectorAll('[data-testid="global-feed-clear-filters"]')).toHaveLength(1);
    const reset = screen.getByTestId('global-feed-clear-filters') as HTMLButtonElement;
    expect(reset.disabled).toBe(false);
    const follows = (a: HTMLElement, b: HTMLElement) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByTestId('global-feed-filter-add'), screen.getByTestId('global-feed-filter-exclude'))).toBe(true);
    expect(follows(screen.getByTestId('global-feed-filter-exclude'), reset)).toBe(true);
    expect(follows(reset, screen.getByTestId('global-feed-chip-channel-dev'))).toBe(true);
    expect(follows(reset, screen.getByTestId('global-feed-chip-exclude-user-anna'))).toBe(true);
    fireEvent.click(reset);
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it('сброс очищает include+exclude и сохранённое состояние', async () => {
    localStorage.setItem(GLOBAL_FEED_FILTERS_KEY, JSON.stringify({ ...EMPTY, channel_ids: ['dev'], exclude_user_ids: ['anna'] }));
    function Connected() {
      const feed = useGlobalFeed();
      return <Bar filters={feed.filters} onClear={feed.clearFilters} />;
    }
    render(<Connected />);
    const reset = screen.getByTestId('global-feed-clear-filters') as HTMLButtonElement;
    expect(reset.disabled).toBe(false);
    fireEvent.click(reset);
    await waitFor(() => expect(JSON.parse(localStorage.getItem(GLOBAL_FEED_FILTERS_KEY)!)).toEqual(EMPTY));
    expect((screen.getByTestId('global-feed-clear-filters') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('global-feed-chip-channel-dev')).toBeNull();
    expect(screen.queryByTestId('global-feed-chip-exclude-user-anna')).toBeNull();
  });

  it('global-feed.css: токены var(--*), без цветовых литералов, стиль disabled-сброса', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../styles/global-feed.css'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    expect(css).toContain('.global-feed-clear-btn:disabled');
    expect(css).toContain('.global-feed-reply-context');
  });
});

describe('UX-v21: контекст ответа в общей ленте и openTarget', () => {
  const item = (extra: Record<string, unknown>) => ({
    id: 'r1', author: 'Анна', text: 'Ответ', ts: 1000, channel_id: 'ch', channel_name: 'dev',
    channel_display_name: 'Разработка', channel_type: 'O', is_dm: false, thread_id: 'root', ...extra,
  });

  it('is_reply рисует кликабельную полосу «↳ в треде: «…»» и открывает тред на посте', async () => {
    request.mockResolvedValue({ items: [item({ is_reply: true, thread_title: 'Релиз 2.4' }), item({ id: 'x1', ts: 1100, is_reply: false })], has_more: false, next_cursor: null });
    const onOpenThread = vi.fn();
    const seen: OpenTargetPayload[] = [];
    const listener = (event: Event) => seen.push((event as CustomEvent<OpenTargetPayload>).detail);
    window.addEventListener(OPEN_TARGET_EVENT, listener);
    render(<GlobalFeedView onOpenThread={onOpenThread} />);
    const strip = await screen.findByTestId('global-feed-reply-context');
    expect(screen.getAllByTestId('global-feed-reply-context')).toHaveLength(1);
    expect(strip.textContent).toBe('↳ в треде: «Релиз 2.4»');
    fireEvent.click(strip);
    expect(onOpenThread).toHaveBeenCalledWith('root', 'r1');
    expect(seen).toEqual([{ channelId: 'ch', threadId: 'root', postId: 'r1', highlight: true }]);
    window.removeEventListener(OPEN_TARGET_EVENT, listener);
  });

  it('без заголовка треда показывает «Перейти к треду»; openTarget диспатчит mostiq:open-target', async () => {
    request.mockResolvedValue({ items: [item({ is_reply: true, thread_title: null })], has_more: false, next_cursor: null });
    render(<GlobalFeedView onOpenThread={vi.fn()} />);
    expect((await screen.findByTestId('global-feed-reply-context')).textContent).toBe('↳ в треде: «Перейти к треду»');
    const handler = vi.fn();
    window.addEventListener('mostiq:open-target', handler);
    openTarget({ threadId: 't1' });
    expect(handler).toHaveBeenCalledTimes(1);
    expect((handler.mock.calls[0][0] as CustomEvent<OpenTargetPayload>).detail).toEqual({ threadId: 't1' });
    window.removeEventListener('mostiq:open-target', handler);
  });
});
