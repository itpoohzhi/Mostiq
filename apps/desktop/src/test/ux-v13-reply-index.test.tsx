// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CoreEvent, MmBridge, RequestOptions, ThreadDetail, UiAppearance } from '../api';
import { ChannelFeedPanel } from '../components/ChannelFeedPanel';
import { DraftComposer } from '../components/DraftComposer';
import ThreadOrContext from '../components/feed/ThreadOrContext';
import { appendReplyQuoteToDraft } from '../components/menu/menuActions';
import { StyleKnobs } from '../components/settings/StyleKnobs';
import { TopBar } from '../components/TopBar';

const APPEARANCE: UiAppearance = {
  sidebar_mode: 'compact', feed_style: 'bubbles', density: 'cozy',
  bubble_radius: 'soft', bubble_tails: false, contrast: 'normal', overrides: {},
};
const CHANNEL = {
  id: 'ch-9', type: 'O', name: 'devops', display_name: 'DevOps',
  notify_enabled: 1, sound_enabled: 0, is_alert: 0, threads_count: 0, unread_count: 0,
};

function makeBridge(handlers: {
  request?: (path: string, init?: RequestOptions) => Promise<unknown>;
  listeners?: Set<(ev: CoreEvent) => void>;
} = {}): MmBridge {
  const listeners = handlers.listeners ?? new Set<(ev: CoreEvent) => void>();
  return {
    async request<T>(path: string, init?: RequestOptions): Promise<T> {
      if (handlers.request) return (await handlers.request(path, init)) as T;
      return {} as T;
    },
    async status() { return { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 }; },
    onEvent(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; }, clear: () => map.clear(), getItem: (k) => map.get(k) ?? null,
    key: (i) => Array.from(map.keys())[i] ?? null, removeItem: (k) => { map.delete(k); }, setItem: (k, v) => { map.set(k, String(v)); },
  };
}

beforeEach(() => {
  const storage = createMemoryStorage();
  vi.stubGlobal('localStorage', storage);
  Object.defineProperty(window, 'localStorage', { value: storage, configurable: true });
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => { cb(0); return 1; });
});

afterEach(() => {
  cleanup();
  delete window.mmApi;
  delete window.mostiq;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('UX-v13 REQ-02: ChannelFeedPanel, ComposerShell, draft-sync и ThreadOrContext', () => {
  it('ответ на standalone-пост передаёт thread_id, channel_id, root_id, reply_to_post_id; initialReplyTarget фокусирует ввод', async () => {
    const mmConfirmSend = vi.fn().mockResolvedValue({ ok: true, post_id: 'p-sent', channel_id: 'ch-9' });
    const onConsume = vi.fn();
    const onSent = vi.fn();
    window.mostiq = { mmConfirmSend };
    window.mmApi = makeBridge({
      request: async (path) => (path.startsWith('/channels/ch-9/posts') ? {
        channel_id: 'ch-9', has_more_before: false, has_more_after: false,
        posts: [{ id: 'p-solo', author: 'Борис', text: 'Одиночный пост', ts: 1700000000000, root_id: '' }],
      } : {}),
    });

    render(
      <ChannelFeedPanel
        channel={CHANNEL}
        meUserId="u-me"
        initialReplyTarget={{ postId: 'p-solo', threadId: 'p-solo', author: 'Борис', excerpt: 'Одиночный пост' }}
        onConsumeInitialReplyTarget={onConsume}
        onSent={onSent}
      />,
    );

    expect(await screen.findByText('Одиночный пост')).toBeTruthy();
    await waitFor(() => expect(onConsume).toHaveBeenCalledTimes(1));
    const input = screen.getByTestId('draft-composer-input') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: 'Отвечаю на пост' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(mmConfirmSend).toHaveBeenCalledWith({
      thread_id: 'p-solo', channel_id: 'ch-9', root_id: 'p-solo',
      reply_to_post_id: 'p-solo', text: 'Отвечаю на пост',
    }));
    expect(onSent).toHaveBeenCalledWith(expect.objectContaining({ ok: true, post_id: 'p-sent' }));
  });

  it('appendReplyQuoteToDraft диспатчит mostiq:draft-sync и синхронизирует DraftComposer и ChannelFeedPanel', async () => {
    window.mmApi = makeBridge({
      request: async (path) => (path.startsWith('/channels/ch-9/posts') ? {
        channel_id: 'ch-9', has_more_before: false, has_more_after: false, posts: [],
      } : {}),
    });
    const { unmount } = render(<DraftComposer threadId="th-77" mmUrl="https://mm.example.test" />);
    act(() => { appendReplyQuoteToDraft('th-77', 'Иван', 'Важный вопрос'); });
    const draftInput = screen.getByTestId('draft-composer-input') as HTMLTextAreaElement;
    expect(draftInput.value).toContain('> Иван: Важный вопрос');
    unmount();

    render(
      <ChannelFeedPanel
        channel={CHANNEL}
        initialReplyTarget={{ postId: 'p-5', threadId: 'th-88', author: 'Аня', excerpt: 'Привет' }}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('composer-reply-chip')).toBeTruthy());
    act(() => { appendReplyQuoteToDraft('th-88', 'Аня', 'Цитата в канал'); });
    expect((screen.getByTestId('draft-composer-input') as HTMLTextAreaElement).value).toContain('> Аня: Цитата в канал');
  });

  it('ThreadOrContext применяет pendingReplyTarget в треде и в channel-context, передавая onSent', async () => {
    const mmConfirmSend = vi.fn().mockResolvedValue({ ok: true, post_id: 'p-new' });
    const onConsume = vi.fn();
    const onSent = vi.fn();
    const onReload = vi.fn();
    window.mostiq = { mmConfirmSend };
    window.mmApi = makeBridge({
      request: async (path) => (path.startsWith('/channels/ch-ctx/posts') ? {
        channel_id: 'ch-ctx', has_more_before: false, has_more_after: false,
        posts: [{ id: 'p-ctx', author: 'Лена', text: 'Пост контекста', ts: 1700000100000, root_id: '' }],
      } : {}),
    });
    const baseProps = {
      cameFromSearch: false, onReturnToSearch: vi.fn(), selectedId: 'th-1',
      passport: null, isAlert: false, isMuted: false, enriching: false, rightPanelOpen: false,
      mmUrl: 'https://mm.example.test', channelKey: 'ch-ctx', channelNotifyEnabled: true, meUserId: 'u-me',
      targetMessageId: null, scrollNonce: 1, loadingMore: false, canMarkReply: false, lastIsMe: false,
      onSummarize: vi.fn(), onOpenPassport: vi.fn(), onSavePassport: vi.fn(), onExplain: vi.fn(),
      onTriage: vi.fn(), onLoadMore: vi.fn(), onLoadAfter: vi.fn(), onReload, onNotice: vi.fn(),
      onUndoNotice: vi.fn(), onConnectMm: vi.fn(), mmConnected: true, onSent,
      onConsumePendingReplyTarget: onConsume,
    };
    const threadDetail: ThreadDetail = {
      id: 'th-1', passport: null,
      messages: [
        { id: 'p-1', author: 'Олег', text: 'Первый', ts: 1700000000000 },
        { id: 'p-2', author: 'Олег', text: 'Второй', ts: 1700000010000, root_id: 'p-1' },
      ],
    };

    const { rerender } = render(
      <ThreadOrContext
        {...baseProps}
        detail={threadDetail}
        pendingReplyTarget={{ postId: 'p-2', threadId: 'th-1', author: 'Олег', excerpt: 'Второй' }}
      />,
    );
    await waitFor(() => expect(onConsume).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('composer-reply-chip').textContent).toContain('Олег');

    onConsume.mockClear();
    rerender(
      <ThreadOrContext
        {...baseProps}
        selectedId="p-ctx"
        detail={{ id: 'p-ctx', total_posts: 1, passport: null, messages: [{ id: 'p-ctx', author: 'Лена', text: 'Пост контекста', ts: 1700000100000 }] }}
        selectedThread={{ id: 'p-ctx', title: 'Пост контекста', reply_count: 0, channel_id: 'ch-ctx' }}
        pendingReplyTarget={{ postId: 'p-ctx', threadId: 'p-ctx', author: 'Лена', excerpt: 'Пост контекста' }}
      />,
    );
    expect(await screen.findByTestId('channel-feed-panel')).toBeTruthy();
    await waitFor(() => expect(onConsume).toHaveBeenCalledTimes(1));
    const input = screen.getByTestId('draft-composer-input');
    fireEvent.change(input, { target: { value: 'Ответ в контекст' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: false });
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(onReload).not.toHaveBeenCalled();
  });
});

describe('UX-v13 REQ-07: StyleKnobs содержит все 7 режимов обоев', () => {
  it('рендерит 7 опций и передаёт выбранный пастельный режим в onChange', () => {
    const onChange = vi.fn();
    render(<StyleKnobs appearance={APPEARANCE} onChange={onChange} />);
    const select = screen.getByTestId('knob-wallpaper-mode') as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toEqual(['gray', 'theme', 'sage', 'sand', 'lavender', 'sky', 'off']);
    fireEvent.change(select, { target: { value: 'lavender' } });
    expect(onChange).toHaveBeenCalledWith({ wallpaper_mode: 'lavender' });
  });
});

describe('UX-v13 REQ-09: TopBar + useIndexProgress (живой SSE и 0 кнопок)', () => {
  it('показывает «Индексация 5/12 · 42%», обновляется по SSE, завершается «Индекс актуален», 0 <button>', async () => {
    const listeners = new Set<(ev: CoreEvent) => void>();
    window.mmApi = makeBridge({
      listeners,
      request: async (path) => (path === '/teams' ? { teams: [] } : {}),
    });
    const { container } = render(
      <TopBar
        status={{ state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/m', restarts: 0 }}
        meName="alice"
      />,
    );
    expect(container.querySelectorAll('header.topbar button')).toHaveLength(0);
    expect(screen.queryByTestId('topbar-index-progress')).toBeNull();

    act(() => {
      for (const cb of listeners) {
        cb({
          type: 'index.progress', active: true, phase: 'running', indexed_posts: 420,
          total_posts: 420, done_channels: 5, total_channels: 12, percent: 42,
          cutoff_at: 1700000000000, current_channel: 'Разработка',
        });
      }
    });
    const badge = screen.getByTestId('topbar-index-progress');
    expect(badge.textContent).toBe('Индексация 5/12 · 42%');
    expect(badge.getAttribute('title')).toContain('Разработка');
    expect(container.querySelector('.indexer-pill__fill')?.getAttribute('style')).toContain('width: 42%');
    expect(container.querySelectorAll('header.topbar button')).toHaveLength(0);

    act(() => {
      for (const cb of listeners) {
        cb({
          type: 'index.progress', active: false, phase: 'idle', indexed_posts: 1000,
          total_posts: 1000, done_channels: 12, total_channels: 12, percent: 100,
          cutoff_at: 1700000000000, current_channel: '',
        });
      }
    });
    expect(screen.getByTestId('topbar-index-progress').textContent).toBe('Индекс актуален · время обновления неизвестно');
    expect(container.querySelector('.indexer-pill__bar')).toBeNull();
    expect(container.querySelectorAll('header.topbar button')).toHaveLength(0);
  });
});
