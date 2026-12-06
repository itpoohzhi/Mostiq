import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MessageFeed from '../components/MessageFeed';
import GlobalFeedView from '../components/feed/GlobalFeedView';

const feed = vi.hoisted(() => ({
  items: [{ id: 'm1', text: 'Текст', author: 'Анна', ts: 1, channel_id: 'ch1' }],
  filters: { channels: [], users: [] }, pendingNewCount: 0, loading: false, error: null, hasMore: false,
  setAtTop: vi.fn(), refresh: vi.fn(), addChannelFilter: vi.fn(), removeChannelFilter: vi.fn(),
  addUserFilter: vi.fn(), removeUserFilter: vi.fn(), clearFilters: vi.fn(), loadMore: vi.fn(),
}));
vi.mock('../hooks/useGlobalFeed', () => ({ useGlobalFeed: () => feed }));
vi.mock('../components/feed/GlobalFeedFilterBar', () => ({ GlobalFeedFilterBar: () => null }));
vi.mock('../components/feed/useFeedVirtualizer', () => ({ useFeedVirtualizer: () => ({ virtualizer: { scrollToIndex: vi.fn() }, virtualItems: [], totalSize: 1000, measureElement: vi.fn() }) }));
vi.mock('@tanstack/react-virtual', () => ({ useVirtualizer: () => ({ getTotalSize: () => 1000, getVirtualItems: () => [], measureElement: vi.fn() }) }));

let resize: (() => void)[] = [];
beforeEach(() => {
  resize = [];
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200);
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize.push(callback); }
    observe() {} disconnect() {} unobserve() {}
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const messages = [{ id: 'm1', text: 'Текст', author: 'Анна', ts: 1 }];

describe('UX-v19: переход к актуальному краю ленты', () => {
  it('MessageFeed показывает переход при первом открытии вне конца без scroll-события', async () => {
    render(<MessageFeed messages={messages} threadId="t1" meUserId="me" highlightMessageId="m1" />);
    const pill = await screen.findByTestId('jump-to-bottom-pill');
    expect(pill.textContent).toBe('↓ К новым');
    fireEvent.click(pill);
    expect(screen.queryByTestId('jump-to-bottom-pill')).toBeNull();
    const scroll = screen.getByTestId('message-feed-scroll');
    expect(scroll.scrollTop).toBe(1000);
    scroll.scrollTop = 500;
    act(() => resize.forEach(callback => callback()));
    expect(screen.getByTestId('jump-to-bottom-pill')).toBeTruthy();
  });

  it('hasMoreAfter оставляет переход у нижнего края и вызывает загрузку новее', async () => {
    const onLoadAfter = vi.fn();
    render(<MessageFeed messages={messages} meUserId="me" hasMoreAfter onLoadAfter={onLoadAfter} />);
    fireEvent.click(await screen.findByTestId('jump-to-bottom-pill'));
    expect(onLoadAfter).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('jump-to-bottom-pill')).toBeTruthy();
  });

  it('GlobalFeedView показывает ↑ при pendingNewCount=0 и возвращает к новым', async () => {
    const { container } = render(<GlobalFeedView onOpenThread={vi.fn()} />);
    await waitFor(() => expect(feed.setAtTop).toHaveBeenCalledWith(true));
    const scroll = container.querySelector('.global-feed-scroll') as HTMLDivElement;
    scroll.scrollTop = 300;
    fireEvent.scroll(scroll);
    expect(screen.getByTestId('jump-to-bottom-pill').textContent).toBe('↑ К новым');
    fireEvent.click(screen.getByTestId('jump-to-bottom-pill'));
    expect(scroll.scrollTop).toBe(0);
    expect(screen.queryByTestId('jump-to-bottom-pill')).toBeNull();
    expect(feed.refresh).toHaveBeenCalled();
    scroll.scrollTop = 300;
    act(() => resize.forEach(callback => callback()));
    expect(screen.getByTestId('jump-to-bottom-pill')).toBeTruthy();
  });
});

describe('UX-v19: размеры форматирования', () => {
  it('панель минимум 40px, инструменты 36×36, CSS использует токены', () => {
    const css = readFileSync(resolve(__dirname, '../components/composer/composer.css'), 'utf8');
    expect(css).toMatch(/\.composer-toolbar\s*\{[^}]*gap: 6px;[^}]*padding: 4px 2px;[^}]*min-height: 40px;/);
    expect(css).toMatch(/\.composer-tool-btn\s*\{[^}]*min-width: 36px;[^}]*height: 36px;[^}]*min-height: 36px;[^}]*padding: 0 6px;[^}]*font-size: 16px;/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });
});
