import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { ExtendedPassport } from '../../api';
import ThreadOrContext, { type ThreadOrContextProps } from './ThreadOrContext';

// Композер не участвует в контрактах навигации и меню сообщения.
vi.mock('../DraftComposer', () => ({ default: () => null }));

const passport: ExtendedPassport = {
  thread_id: 'thread-1', title: 'План релиза', title_locked: 0,
  title_source: 'auto', status: 'needs_reply', gist: '', pains: [],
  channel_id: 'channel-infra', channel_name: 'infra', is_dm: false,
};

function makeProps(pinned = false): ThreadOrContextProps {
  return {
    cameFromSearch: false, onReturnToSearch: vi.fn(), selectedId: 'thread-1',
    selectedThread: { id: 'thread-1', title: passport.title, pinned, reply_count: 1 },
    detail: {
      id: 'thread-1', passport, total_posts: 2,
      messages: [
        { id: 'post-1', author: 'Анна', text: 'Обсудим релиз', ts: 1700000000000 },
        { id: 'post-2', author: 'Борис', text: 'Согласен', ts: 1700000001000 },
      ],
    },
    passport, isAlert: false, isMuted: false, enriching: false,
    rightPanelOpen: false, mmUrl: '', channelKey: 'channel-infra',
    channelNotifyEnabled: true, meUserId: 'me', targetMessageId: null,
    scrollNonce: 0, loadingMore: false, canMarkReply: true, lastIsMe: false,
    onSummarize: vi.fn(), onOpenPassport: vi.fn(), onSavePassport: vi.fn(),
    onExplain: vi.fn(), onTriage: vi.fn(), onLoadMore: vi.fn(), onLoadAfter: vi.fn(),
    onReload: vi.fn(), onNotice: vi.fn(), onUndoNotice: vi.fn(), onConnectMm: vi.fn(),
    onOpenChannel: vi.fn(),
  };
}

describe('ThreadOrContext — контракты треда', () => {
  it.each([
    { pinned: false, label: 'Закрепить', action: 'pin' },
    { pinned: true, label: 'Открепить', action: 'unpin' },
  ])('передаёт pinned=$pinned и действие $action в меню сообщения', async ({ pinned, label, action }) => {
    const props = makeProps(pinned);
    // Предотвращает внешнюю запись, если вместо callback сработает запасной API-путь.
    const request = vi.fn().mockResolvedValue({});
    window.mmApi = {
      request, status: vi.fn(), onEvent: vi.fn(() => () => {}),
    };
    render(<ThreadOrContext {...props} />);
    fireEvent.click(screen.getByTestId('msg-dot-menu-post-1'));
    const menu = await screen.findByTestId('msg-dot-menu-surface-post-1');
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Ещё ▸' }));
    fireEvent.click(screen.getByRole('menuitem', { name: `${label} тред (локально)` }));
    expect(props.onTriage).toHaveBeenCalledExactlyOnceWith(action);
    expect(request.mock.calls.filter(([url]) => !String(url).startsWith('/api/presence') && String(url) !== '/settings/llm')).toHaveLength(0);
  });

  it('открывает контекст канала по клику на имя в заголовке треда', () => {
    const props = makeProps();
    render(<ThreadOrContext {...props} />);
    const channel = screen.getByRole('button', { name: '# infra' });
    fireEvent.click(channel);
    expect(props.onOpenChannel).toHaveBeenCalledExactlyOnceWith('channel-infra');
    expect(props.onTriage).not.toHaveBeenCalled();
  });
});
