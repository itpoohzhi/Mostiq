import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelSummary, ExtendedPassport, MentionInteraction, MmBridge } from '../api/types';
import { installMockBridge } from './mm-bridge-mock';

const spies = vi.hoisted(() => ({
  channelFeed: vi.fn(),
  threadOrContext: vi.fn(),
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (opts: { count: number }) => ({
    measureElement: vi.fn(),
    getTotalSize: () => opts.count * 160,
    getVirtualItems: () => Array.from({ length: opts.count }, (_, index) => ({ index, start: index * 160 })),
  }),
}));
vi.mock('../hooks/useAvatar', () => ({ useAvatar: () => ({ url: null, loading: false, error: false }) }));
vi.mock('../components/ChannelFeedPanel', () => ({
  ChannelFeedPanel: (p: Record<string, unknown>) => {
    spies.channelFeed(p);
    return <div data-testid="mock-channel-feed" />;
  },
}));
vi.mock('../components/feed/ThreadOrContext', () => ({
  default: (p: Record<string, unknown>) => {
    spies.threadOrContext(p);
    return <div data-testid="mock-thread-or-context" />;
  },
}));

import App from '../App';
import CenterWorkspace from '../components/CenterWorkspace';
import PassportLinksText from '../components/PassportLinksText';
import PassportPanel from '../components/PassportPanel';
import SidePanel from '../components/SidePanel';
import ThreadChatPanel from '../components/ThreadChatPanel';
import GlobalFeedView from '../components/feed/GlobalFeedView';
import { openThreadForPost } from '../components/feed/openThreadForPost';
import { ThreadRowItem } from '../components/nav/ThreadRow';
import { TopicRowItem } from '../components/nav/TopicRow';

const SRC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FEED_POST = {
  id: 'p1', author: 'Алиса', user_id: 'u1', text: 'Привет из ленты', ts: 1000,
  channel_id: 'ch1', channel_name: 'dev', channel_display_name: 'Разработка',
  channel_type: 'O', is_dm: false, thread_id: 'p1',
};
const PASSPORT: ExtendedPassport = {
  thread_id: 'th-1', title: 'Релиз @ivanov #dev :rocket: https://mm.example.test/team/pl/abc',
  title_locked: 0, title_source: 'auto', gist: 'Сводка', pains: [],
  tags: ['sdk-dev', 'release'], status: 'needs_reply', channel_id: 'ch-1', channel_name: 'sdk-dev', is_dm: false,
};

let requestMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  spies.channelFeed.mockClear();
  spies.threadOrContext.mockClear();
  requestMock = vi.fn(async (path: string) => {
    if (path.startsWith('/feed')) return { items: [FEED_POST], has_more: false, next_cursor: null };
    if (path.startsWith('/posts/p1/context')) return { thread_id: 'root-9', post_id: 'p1' };
    return {};
  });
  window.mmApi = {
    request: requestMock,
    status: async () => ({ state: 'ready', port: 0, pid: null, dataDir: '', restarts: 0 }),
    onEvent: () => () => {},
  } as unknown as MmBridge;
});
afterEach(() => {
  delete window.mmApi;
  vi.restoreAllMocks();
});

describe('UX-v13 Wave 3 (REQ-01..REQ-10)', () => {
  it('REQ-01: global-feed.css задаёт текстовую ссылку канала без цветовых литералов', () => {
    const css = readFileSync(resolve(SRC_DIR, 'styles/global-feed.css'), 'utf8');
    expect(css).toMatch(/button\.global-feed-channel\s*\{[^}]*background:\s*transparent/);
    expect(css).toMatch(/button\.global-feed-channel\s*\{[^}]*border:\s*none/);
    expect(css).toMatch(/button\.global-feed-channel\s*\{[^}]*padding:\s*0/);
    expect(css).toMatch(/button\.global-feed-channel:hover:not\(:disabled\)\s*\{[^}]*text-decoration:\s*underline/);
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  it('REQ-02: openThreadForPost разрешает standalone-пост и обрабатывает ошибку', async () => {
    const onOpen = vi.fn(), onNotice = vi.fn();
    const resolveCtx = vi.fn().mockResolvedValue({ thread_id: 'root-77' });
    const standalone = { id: 'p-solo', author: 'Алиса', text: 'Текст', ts: 1, thread_id: 'p-solo' };
    await expect(openThreadForPost(standalone, onOpen, resolveCtx, onNotice)).resolves.toBe('root-77');
    expect(resolveCtx).toHaveBeenCalledWith('p-solo');
    expect(onOpen).toHaveBeenCalledWith('root-77', 'p-solo');

    onOpen.mockClear();
    await expect(openThreadForPost(standalone, onOpen, () => Promise.reject(new Error('404')), onNotice)).resolves.toBeNull();
    expect(onOpen).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith('Сообщение не найдено локально');
  });

  it('REQ-02: GlobalFeedView и CenterWorkspace пробрасывают ответ из ленты, scrollNonce, onSent и pendingReplyTarget', async () => {
    const onReply = vi.fn(), onOpenThread = vi.fn(), onSent = vi.fn(), onConsume = vi.fn();
    const target = { postId: 'p1', threadId: 'root-9', author: 'Алиса', excerpt: 'Привет' };
    const baseProps = {
      mode: 'feed' as const, cameFromSearch: false, onReturnToSearch: vi.fn(),
      searchQuery: '', searchLlm: false, searchFastMode: false, searchLatencyMs: null,
      searchHits: [], searchLlmAnswer: null, visitedIds: {}, searchLoading: false,
      searchError: null, searchFocusSignal: 0, searchInputRef: { current: null },
      onSearchQueryChange: vi.fn(), onSearchLlmChange: vi.fn(), onSelectHit: vi.fn(),
      selectedId: 'root-9', onSelectThread: onOpenThread, detail: null, passport: null,
      isAlert: false, isMuted: false, enriching: false, rightPanelOpen: false,
      mmUrl: 'https://mm.example.test', channelKey: 'ch1', channelNotifyEnabled: true,
      meUserId: 'me', targetMessageId: null, scrollNonce: 4, loadingMore: false,
      canMarkReply: false, lastIsMe: false, onSummarize: vi.fn(), onOpenPassport: vi.fn(),
      onSavePassport: vi.fn(), onExplain: vi.fn(), onTriage: vi.fn(), onLoadMore: vi.fn(),
      onLoadAfter: vi.fn(), onReload: vi.fn(), onNotice: vi.fn(), onUndoNotice: vi.fn(),
      onConnectMm: vi.fn(), onSent, onReplyFromFeed: onReply,
      pendingReplyTarget: target, onConsumePendingReplyTarget: onConsume,
    };
    const view = render(<CenterWorkspace {...baseProps} />);
    await waitFor(() => expect(screen.getByText('Привет из ленты')).toBeTruthy());
    fireEvent.click(screen.getByTestId('msg-dot-menu-p1'));
    expect(await screen.findByText('Ответить / цитировать')).toBeTruthy();
    expect(screen.getByText('Открыть тред')).toBeTruthy();
    fireEvent.click(screen.getByText('Ответить / цитировать'));
    await waitFor(() => expect(onReply).toHaveBeenCalledWith(
      { postId: 'p1', threadId: 'root-9', author: 'Алиса', excerpt: 'Привет из ленты' }, 'p1',
    ));

    const ch: ChannelSummary = { id: 'ch1', type: 'O', name: 'dev', display_name: 'Разработка', threads_count: 1, unread_count: 0 };
    view.rerender(<CenterWorkspace {...baseProps} mode="thread" selectedChannel={ch} />);
    expect(spies.channelFeed).toHaveBeenLastCalledWith(expect.objectContaining({ onSent, scrollNonce: 4 }));

    view.rerender(<CenterWorkspace {...baseProps} mode="thread" selectedChannel={null} />);
    expect(spies.threadOrContext).toHaveBeenLastCalledWith(expect.objectContaining({ pendingReplyTarget: target, onConsumePendingReplyTarget: onConsume }));
    const threadCallProps = spies.threadOrContext.mock.calls.at(-1)?.[0] as { onConsumePendingReplyTarget?: () => void } | undefined;
    threadCallProps?.onConsumePendingReplyTarget?.();
    expect(onConsume).toHaveBeenCalledTimes(1);
    view.rerender(<CenterWorkspace {...baseProps} mode="thread" selectedChannel={null} pendingReplyTarget={null} />);
    expect(spies.threadOrContext).toHaveBeenLastCalledWith(expect.objectContaining({ pendingReplyTarget: null, onConsumePendingReplyTarget: onConsume }));
    view.unmount();

    render(<GlobalFeedView onOpenThread={onOpenThread} onReplyToPost={onReply} />);
    await waitFor(() => expect(screen.getByTestId('msg-dot-menu-p1')).toBeTruthy());
  });

  it('REQ-03: переключение в Ленту в App не скрывает левый столбец', async () => {
    const mock = installMockBridge();
    const origReq = window.mmApi!.request;
    window.mmApi!.request = async <T,>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
      if (path.startsWith('/feed')) return { items: [], has_more: false, next_cursor: null } as T;
      if (path.startsWith('/teams')) return { teams: [] } as T;
      return origReq<T>(path, init);
    };
    const { container } = render(<App />);
    await waitFor(() => expect(container.querySelector('.rail-pane')).toBeTruthy());
    fireEvent.click(screen.getByTestId('nav-tab-feed'));
    await waitFor(() => expect(screen.getByLabelText('Общая лента')).toBeTruthy());
    expect(container.querySelector('.rail-pane')).toBeTruthy();
    expect(screen.getByTestId('workspace-shell').style.gridTemplateColumns).toBe('');
    expect(mock.state.threads.length).toBeGreaterThan(0);
  });

  it('REQ-04: ThreadRowItem и TopicRowItem рендерят аватар автора для канальных тредов и топиков', () => {
    const view = render(
      <div>
        <ThreadRowItem thread={{ id: 'th-c', title: 'Обсуждение релиза', author_id: 'u-2', author_name: 'Борис Иванов' }} selected={false} onSelect={vi.fn()} />
        <TopicRowItem topic={{ id: 'tp-1', title: 'Топик сборки', author_id: 'u-3', author_name: 'Елена Соколова' }} selected={false} onSelect={vi.fn()} />
      </div>,
    );
    expect(screen.getAllByTestId('avatar')).toHaveLength(2);
    expect(screen.getByRole('img', { name: 'Борис Иванов' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Елена Соколова' })).toBeTruthy();
    expect(view.container.textContent).not.toContain('Личная переписка');
    view.rerender(<ThreadRowItem thread={{ id: 'th-no-auth', title: 'Без автора' }} selected={false} onSelect={vi.fn()} />);
    expect(screen.getByRole('img', { name: 'Без автора' })).toBeTruthy();
  });

  it('REQ-05 & REQ-06: кликабельные теги Паспорта, некликабельный заголовок с эмодзи и чистый side-panel.css', () => {
    const onTagClick = vi.fn();
    const mentionCtx: MentionInteraction = {
      users: [{ id: 'u1', username: 'ivanov', first_name: 'Иван', last_name: 'Иванов' }],
      channels: [{ id: 'ch-1', type: 'O', name: 'dev', display_name: 'dev', threads_count: 1, unread_count: 0 }],
      onSearchMention: vi.fn(), onOpenChannel: vi.fn(), onOpenPostLink: vi.fn(),
    };
    const view = render(
      <SidePanel activeTab="passport" onTabChange={vi.fn()} passport={PASSPORT} enriching={false}
        onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} onTagClick={onTagClick}
        threadId="th-1" theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable mentionContext={mentionCtx} />,
    );
    const titleEl = view.container.querySelector('.passport-title') as HTMLElement;
    expect(titleEl.querySelectorAll('button, a')).toHaveLength(0);
    expect(within(titleEl).getByText('🚀')).toBeTruthy();

    const tagBtn = screen.getByTestId('passport-tag-0');
    expect(tagBtn.tagName).toBe('BUTTON');
    expect(tagBtn.className).toContain('tag--clickable');
    fireEvent.click(tagBtn);
    expect(onTagClick).toHaveBeenCalledWith('sdk-dev');

    view.rerender(<PassportPanel passport={PASSPORT} busy={false} onSave={vi.fn()} onEnrich={vi.fn()} />);
    expect(screen.getByTestId('passport-tags').querySelectorAll('button')).toHaveLength(0);
    expect(screen.getByTestId('passport-tags').querySelectorAll('span.tag')).toHaveLength(2);

    const sideCss = readFileSync(resolve(SRC_DIR, 'side-panel.css'), 'utf8');
    expect(sideCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
  });

  it('REQ-08: ThreadChatPanel показывает «Чат с моделью по треду» и «Чат с моделью по диалогу»', () => {
    const view = render(<ThreadChatPanel scopeKind="thread" scopeId="th-1" />);
    expect(screen.getByTestId('thread-chat-toggle').textContent).toContain('Чат с моделью по треду');
    view.rerender(<ThreadChatPanel scopeKind="dm" scopeId="dm-1" />);
    expect(screen.getByTestId('thread-chat-toggle').textContent).toContain('Чат с моделью по диалогу');
  });

  it('REQ-10: :rocket::rocket::rocket: рендерится как 3 эмодзи в PassportLinksText и ThreadRowItem', () => {
    const { container } = render(
      <div>
        <div data-testid="pp-emojis"><PassportLinksText text=":rocket::rocket::rocket:" interactive={false} /></div>
        <ThreadRowItem thread={{ id: 'th-e', title: 'Старт :rocket::rocket::rocket:', author_name: 'Иван' }} selected={false} onSelect={vi.fn()} />
      </div>,
    );
    expect(within(screen.getByTestId('pp-emojis')).getAllByText('🚀')).toHaveLength(3);
    expect(within(container.querySelector('.thread-title') as HTMLElement).getAllByText('🚀')).toHaveLength(3);
  });
});
