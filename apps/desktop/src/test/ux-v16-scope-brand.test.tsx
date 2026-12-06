// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChannelSummary, CoreEvent, ExtendedPassport, MmBridge } from '../api';
import SidePanel from '../components/SidePanel';
import { TopBar } from '../components/TopBar';
import { DISPLAY_BRAND_NAME, DISPLAY_BRAND_SUB, DISPLAY_WINDOW_TITLE } from '../lib/displayBrand';

const READY = { state: 'ready', port: 8787, pid: 1, dataDir: '/tmp/mostiq', restarts: 0 } as const;

const THREAD_PASSPORT: ExtendedPassport = {
  thread_id: 'th-1',
  channel_id: 'ch-1',
  channel_name: 'dev',
  title: 'Инцидент в проде',
  title_locked: false,
  title_source: 'auto',
  gist: 'Разбор',
  pains: [],
  status: 'needs_reply',
  is_dm: false,
};

const DM_PASSPORT: ExtendedPassport = {
  ...THREAD_PASSPORT,
  thread_id: 'th-dm',
  channel_id: 'dm-42',
  title: 'Личная переписка',
  resolved_display_name: 'Анна Петрова',
  is_dm: true,
};

function installBridge() {
  const calls: string[] = [];
  window.mmApi = {
    request: vi.fn(async (path: string) => {
      calls.push(path);
      if (path === '/teams') return { teams: [] };
      if (path === '/presence/me') return { user_id: 'u-1', status: 'online', custom_status: null };
      if (path.startsWith('/chat/sessions/')) {
        const [, , , kind, scopeId] = path.split('?')[0].split('/');
        return {
          session: {
            session_id: `s-${kind}-${scopeId}`,
            scope_kind: kind,
            scope_id: scopeId,
            channel_id: scopeId,
            generation: 1,
            compacted_through_seq: 0,
            summary_text: '',
            created_at: 1,
            updated_at: 1,
          },
          summary_text: '',
          messages: [],
        };
      }
      return {};
    }),
    onEvent: (_cb: (ev: CoreEvent) => void) => () => {},
  } as unknown as MmBridge;
  return calls;
}

describe('UX-v16: восстановленный бренд TopBar и 4 scope чата (thread, dm, channel, global)', () => {
  afterEach(() => {
    cleanup();
    delete window.mmApi;
  });

  it('TopBar: логотип img.topbar-logo, GIGA MostIQ МостИк и 0 <button> в header.topbar', async () => {
    installBridge();
    const { container } = render(<TopBar status={READY} meName="alice" llmAvailable={false} />);
    expect(DISPLAY_BRAND_NAME).toBe('GIGA MostIQ');
    expect(DISPLAY_BRAND_SUB).toBe('МостИк');
    expect(DISPLAY_WINDOW_TITLE).toBe('GIGA MostIQ — МостИк');
    expect(container.querySelectorAll('header.topbar button')).toHaveLength(0);
    expect(container.querySelector('header.topbar .brand img.topbar-logo')).toBeTruthy();
    expect(container.querySelector('header.topbar .brand')?.textContent).toContain('GIGA MostIQ МостИк');
    expect(screen.queryByTestId('presence-badge')).toBeNull();
    expect(screen.getByTestId('status-menu-summary').getAttribute('title')).toContain('Статус загружается');
    await waitFor(() => expect(screen.getByTestId('presence-badge').getAttribute('data-status')).toBe('online'));
  });

  it('SidePanel + ThreadChatPanel: корректно маршрутизируют thread, dm, channel и global', async () => {
    const calls = installBridge();
    const openChannel: ChannelSummary = {
      id: 'ch-ops', team_id: 't1', type: 'O', name: 'ops', display_name: 'Ops Support', threads_count: 3, unread_count: 0,
    };
    const dmChannel: ChannelSummary = {
      id: 'dm-99', team_id: 't1', type: 'D', name: 'dm-99', display_name: 'Иван Сидоров', threads_count: 1, unread_count: 0,
    };

    const view = render(
      <SidePanel
        activeTab="chat" onTabChange={vi.fn()} passport={THREAD_PASSPORT} enriching={false}
        onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} threadId="th-1"
        selectedChannel={null} navMode="inbox" theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable
      />,
    );
    await waitFor(() => expect(calls.some((p) => p === '/chat/sessions/thread/th-1?channel_id=ch-1')).toBe(true));
    expect(screen.getByTestId('thread-chat-toggle').textContent).toContain('Чат с моделью по треду');
    expect(screen.getByTestId('chat-scope-label').textContent).toBe('Инцидент в проде');

    view.rerender(
      <SidePanel
        activeTab="chat" onTabChange={vi.fn()} passport={DM_PASSPORT} enriching={false}
        onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} threadId="th-dm"
        selectedChannel={null} navMode="inbox" theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable
      />,
    );
    await waitFor(() => expect(calls.some((p) => p === '/chat/sessions/dm/dm-42?channel_id=dm-42')).toBe(true));
    expect(screen.getByTestId('thread-chat-toggle').textContent).toContain('Чат с моделью по диалогу');
    expect(screen.getByTestId('chat-scope-label').textContent).toBe('Анна Петрова');

    view.rerender(
      <SidePanel
        activeTab="chat" onTabChange={vi.fn()} passport={null} enriching={false}
        onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} threadId={null}
        selectedChannel={dmChannel} navMode="channels" theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable
      />,
    );
    await waitFor(() => expect(calls.some((p) => p === '/chat/sessions/dm/dm-99?channel_id=dm-99')).toBe(true));
    expect(screen.getByTestId('thread-chat-toggle').textContent).toContain('Чат с моделью по диалогу');
    expect(screen.getByTestId('chat-scope-label').textContent).toBe('Иван Сидоров');

    view.rerender(
      <SidePanel
        activeTab="chat" onTabChange={vi.fn()} passport={null} enriching={false}
        onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} threadId={null}
        selectedChannel={openChannel} navMode="channels" theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable
      />,
    );
    await waitFor(() => expect(calls.some((p) => p === '/chat/sessions/channel/ch-ops?channel_id=ch-ops')).toBe(true));
    expect(screen.getByTestId('thread-chat-toggle').textContent).toContain('Чат с моделью по каналу');
    expect(screen.getByTestId('chat-scope-label').textContent).toBe('Ops Support');

    view.rerender(
      <SidePanel
        activeTab="chat" onTabChange={vi.fn()} passport={THREAD_PASSPORT} enriching={false}
        onSavePassport={vi.fn()} onEnrichPassport={vi.fn()} threadId="th-1"
        selectedChannel={null} navMode="feed" theme="mattermost-denim" onThemeChange={vi.fn()} llmAvailable
      />,
    );
    await waitFor(() => expect(calls.some((p) => p === '/chat/sessions/global/workspace')).toBe(true));
    expect(screen.getByTestId('thread-chat-toggle').textContent).toContain('Чат с моделью по workspace');
    expect(screen.getByTestId('chat-scope-label').textContent).toBe('Все пространство');
  });
});
