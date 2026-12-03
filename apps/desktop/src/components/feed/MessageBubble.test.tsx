import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ThreadMessage } from '../../api/types';
import { MessageBubble } from './MessageBubble';
import { openThreadForPost } from './openThreadForPost';

vi.mock('./useReactions', () => ({
  useReactionsContext: () => ({ byPostId: {}, pendingKeys: new Set<string>(), toggleReaction: vi.fn() }),
}));

const message: ThreadMessage = {
  id: 'post-1', root_id: 'root-1', author: 'Alice', text: 'Hello', ts: 1,
};

describe('MessageBubble thread opening', () => {
  it('opens the root thread from a channel-feed row', () => {
    const onOpenThread = vi.fn();
    render(<MessageBubble message={message} channelFeed onOpenThread={onOpenThread} />);
    fireEvent.click(screen.getByTestId('feed-row-open-thread'));
    expect(onOpenThread).toHaveBeenCalledWith('root-1', 'post-1');
  });

  it('does not open from an interactive descendant', () => {
    const onOpenThread = vi.fn();
    render(<MessageBubble message={message} channelFeed onOpenThread={onOpenThread} actionsSlot={<button type="button">Menu</button>} />);
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    expect(onOpenThread).not.toHaveBeenCalled();
  });

  it('notices instead of opening a synthetic self-thread on context failure', async () => {
    const onOpenThread = vi.fn();
    const onNotice = vi.fn();
    const rootless = { ...message, root_id: undefined };
    await openThreadForPost(rootless, onOpenThread, () => Promise.reject(new Error('missing')), onNotice);
    expect(onOpenThread).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith('Сообщение не найдено локально');
  });
});

// UX v8 (red-фаза, Wave 0): контракт группировки сообщений и притягивания к углам.
// Новые тест-id для Wave 2: message-avatar, presence-badge, custom-status-emoji,
// message-header (верхний ряд, меню `...` справа), message-footer (нижний ряд, время справа).
// Новые необязательные props: presence ('online' | 'away' | 'dnd' | 'offline'),
// customStatus ({ emoji: shortcode, text? }). Продолжение группы — groupPosition 'middle' | 'last'.
const menuButton = <button type="button">Меню</button>;
const customStatus = { emoji: 'tada', text: 'Празднует релиз' };

function renderBubble(groupPosition: 'first' | 'middle' | 'last' | 'single', withStatus = true) {
  return render(
    <MessageBubble
      message={{ ...message, user_id: 'user-1' }}
      groupPosition={groupPosition}
      actionsSlot={menuButton}
      presence="online"
      customStatus={withStatus ? customStatus : undefined}
    />,
  );
}

describe('MessageBubble grouping: continuation (UX v8)', () => {
  it.each(['middle', 'last'] as const)('hides avatar, presence, author chip and status emoji at %s', (position) => {
    const { container } = renderBubble(position);
    expect(screen.queryByTestId('message-avatar')).toBeNull();
    expect(screen.queryByTestId('presence-badge')).toBeNull();
    expect(screen.queryByTestId('custom-status-emoji')).toBeNull();
    expect(container.querySelector('.message-author')).toBeNull();
    expect(screen.queryByTestId('msg-continuation-author')).toBeNull();
  });

  it('keeps the time bottom-right and the menu button top-right', () => {
    const { container } = renderBubble('middle');
    const header = within(screen.getByTestId('message-header'));
    const footer = within(screen.getByTestId('message-footer'));
    expect(header.getByRole('button', { name: 'Меню' })).toBeTruthy();
    expect(footer.getByText(/\d{2}:\d{2}/)).toBeTruthy();
    expect(container.querySelector('[data-testid="message-header"] time')).toBeNull();
    expect(container.querySelector('[data-testid="message-footer"] button')).toBeNull();
  });

  it('places the footer after the message body', () => {
    const { container } = renderBubble('last');
    const body = container.querySelector('.message-body-wrap')!;
    const footer = screen.getByTestId('message-footer');
    expect(body.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('MessageBubble grouping: first message of a group (UX v8)', () => {
  it.each(['first', 'single'] as const)('renders avatar, presence, author and status emoji at %s', (position) => {
    const { container } = renderBubble(position);
    const avatar = screen.getByTestId('message-avatar');
    expect(avatar).toBeTruthy();
    expect(within(avatar).getByTestId('presence-badge').getAttribute('data-status')).toBe('online');
    expect(container.querySelector('.message-author')?.textContent).toBe('Alice');
    const status = screen.getByTestId('custom-status-emoji');
    expect(status.getAttribute('role')).toBe('img');
    expect(status.getAttribute('aria-label')).toBe('Статус: Празднует релиз');
  });

  it('omits the status emoji when the user has no custom status', () => {
    renderBubble('first', false);
    expect(screen.getByTestId('message-avatar')).toBeTruthy();
    expect(screen.queryByTestId('custom-status-emoji')).toBeNull();
  });

  it('still anchors time bottom-right and menu top-right', () => {
    renderBubble('first');
    expect(within(screen.getByTestId('message-header')).getByRole('button', { name: 'Меню' })).toBeTruthy();
    expect(within(screen.getByTestId('message-footer')).getByText(/\d{2}:\d{2}/)).toBeTruthy();
  });
});
