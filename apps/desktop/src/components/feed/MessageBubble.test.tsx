import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

// UX v10 (red-фаза, Wave 0): REQ-05 (бот по props.*) и REQ-06 (пустые и длинные алерты).
// Контракт: ux-contracts §6.1, §7.2, §7.3; T-GUI-05.1, 06.1, 06.3. Поля REQ-05/06 пока не входят в типы.
function v10Post(extra: Record<string, unknown>): ThreadMessage {
  return { id: 'v10-1', root_id: 'v10-1', author: 'Виталий Копачев', user_id: 'owner-1', text: '', ts: 1_700_000_000_000, ...extra } as unknown as ThreadMessage;
}

const LONG_ALERT = `[dead_urls] 1/305: 6748; ${Array.from({ length: 100 }, (_, i) => `1/${127 + i}: ${i + 1}`).join('; ')}`;

describe('MessageBubble REQ-05: бот только по props (T-GUI-05.1)', () => {
  it('рендерит BotHeader с override_username и без имени владельца вебхука', () => {
    const msg = v10Post({ text: 'алерт', props: { from_webhook: 'true', override_username: 'Proxy alerts' } });
    render(<MessageBubble message={msg} groupPosition="single" />);
    const header = screen.queryByTestId('bot-header');
    expect(header, 'bot-header должен рендериться для props.from_webhook (§6.1)').not.toBeNull();
    expect(header!.textContent).toContain('Proxy alerts');
    expect(header!.textContent).not.toContain('Виталий Копачев');
  });

  it('BotHeader не содержит аватара человека', () => {
    const msg = v10Post({ text: 'алерт', props: { from_webhook: 'true', override_username: 'Proxy alerts' } });
    render(<MessageBubble message={msg} groupPosition="single" />);
    const header = screen.queryByTestId('bot-header');
    expect(header).not.toBeNull();
    expect(header!.querySelector('.avatar')).toBeNull();
  });
});

describe('MessageBubble REQ-06: пустые посты и плейсхолдер (T-GUI-06.1)', () => {
  it('пост с пустым text и без вложений не рендерится (§7.2)', () => {
    const { container } = render(<MessageBubble message={v10Post({ text: '' })} groupPosition="single" />);
    expect(container.querySelector('article.message[data-message-id="v10-1"]')).toBeNull();
  });

  it('пост с пустым text, но с непустым вложением рендерится', () => {
    const msg = v10Post({ text: '', props: { attachments: [{ title: '[RESOLVED] ProxyOk' }] } });
    const { container } = render(<MessageBubble message={msg} groupPosition="single" />);
    expect(container.querySelector('article.message[data-message-id="v10-1"]')).not.toBeNull();
  });

  it('webhook.is_empty_attachment даёт плейсхолдер вместо пустой карточки', () => {
    const msg = v10Post({ text: '', webhook: { from_webhook: true, is_bot: true, override_username: 'Proxy alerts', is_empty_attachment: true } });
    const { container } = render(<MessageBubble message={msg} groupPosition="single" />);
    const article = container.querySelector('article.message[data-message-id="v10-1"]');
    expect(article, 'пост с is_empty_attachment не должен пропадать').not.toBeNull();
    expect(article!.textContent).toContain('Вложение алерта (данные не сохранены в архиве)');
  });
});

describe('MessageBubble REQ-06: длинный алерт [dead_urls] (T-GUI-06.3)', () => {
  it('сворачивается до 6 строк, тег — чип, переключатель раскрывает и сворачивает', () => {
    const { container } = render(<MessageBubble message={v10Post({ text: LONG_ALERT })} groupPosition="single" />);
    expect(LONG_ALERT.length).toBeGreaterThan(600);
    const toggle = screen.queryByTestId('message-expand-toggle');
    expect(toggle, 'message-expand-toggle должен быть у длинного алерта (§7.3)').not.toBeNull();
    expect(toggle!.getAttribute('aria-expanded')).toBe('false');
    expect(toggle!.textContent).toContain('Показать полностью');
    expect(container.querySelector('.message-body--clamped')).not.toBeNull();
    expect(container.querySelector('.msg-tag')?.textContent).toBe('[dead_urls]');

    fireEvent.click(toggle!);
    expect(toggle!.getAttribute('aria-expanded')).toBe('true');
    expect(toggle!.textContent).toContain('Свернуть');
    expect(container.querySelector('.message-body--clamped')).toBeNull();

    fireEvent.click(toggle!);
    expect(toggle!.getAttribute('aria-expanded')).toBe('false');
    expect(container.querySelector('.message-body--clamped')).not.toBeNull();
  });

  it('переключатель стоит в футере левее времени (Corner Anchoring)', () => {
    render(<MessageBubble message={v10Post({ text: LONG_ALERT })} groupPosition="single" />);
    const toggle = screen.queryByTestId('message-expand-toggle');
    expect(toggle).not.toBeNull();
    const footer = screen.getByTestId('message-footer');
    expect(footer.contains(toggle)).toBe(true);
    const time = footer.querySelector('time.msg-time')!;
    expect(toggle!.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('обычное короткое сообщение без переключателя и чипа тега', () => {
    const { container } = render(<MessageBubble message={v10Post({ text: 'привет' })} groupPosition="single" />);
    expect(screen.queryByTestId('message-expand-toggle')).toBeNull();
    expect(container.querySelector('.msg-tag')).toBeNull();
  });
});

describe('MessageBubble Council part-4 (F-019, F-020, F-021/F-001, F-022)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('F-019: длинное сообщение человека не сворачивается даже при layout', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(120);
    const text = Array.from({ length: 12 }, (_, i) => `строка ${i + 1}`).join('\n');
    const { container } = render(<MessageBubble message={v10Post({ text })} groupPosition="single" />);
    expect(container.querySelector('.message-body--clamped')).toBeNull();
    expect(screen.queryByTestId('message-expand-toggle')).toBeNull();
  });

  it('F-020: text "" и attachments [{}] без файлов/реакций — null', () => {
    const msg = v10Post({ text: '', props: { attachments: [{}] } });
    const { container } = render(<MessageBubble message={msg} groupPosition="single" />);
    expect(container.firstChild).toBeNull();
  });

  const botPost = (attachments?: unknown[]) => v10Post({
    text: '', webhook: { from_webhook: true, is_bot: true, override_username: 'Proxy alerts', is_empty_attachment: true, attachments },
  });

  it('F-021/F-001: is_empty_attachment без вложений — плейсхолдер', () => {
    const { container } = render(<MessageBubble message={botPost([{}])} groupPosition="single" />);
    expect(container.textContent).toContain('Вложение алерта (данные не сохранены в архиве)');
    expect(screen.queryByTestId('message-attachments')).toBeNull();
  });

  it('F-021/F-001: непустое вложение показывается вместо плейсхолдера', () => {
    const { container } = render(<MessageBubble message={botPost([{ text: 'Alert details' }])} groupPosition="single" />);
    expect(screen.getByTestId('message-attachment').textContent).toContain('Alert details');
    expect(container.textContent).not.toContain('данные не сохранены в архиве');
  });

  it('F-022: markdown-ссылка в начале — кликабельная <a>, без .msg-tag', () => {
    const msg = v10Post({ text: '[jira](https://tasks.example/browse/EYE-1) подробности' });
    const { container } = render(<MessageBubble message={msg} groupPosition="single" />);
    expect(container.querySelector('a[href="https://tasks.example/browse/EYE-1"]')?.textContent).toBe('jira');
    expect(container.querySelector('.msg-tag')).toBeNull();
  });
});

describe('MessageBubble webhook & bot collapse (UX v9)', () => {
  it('renders BotHeader, MessageAttachments and expands collapsed_items via BotCollapseBanner', () => {
    const botMsg: ThreadMessage = {
      id: 'bot-1',
      root_id: 'bot-1',
      author: 'Виталий Копачев',
      text: 'Основное сообщение бота',
      ts: 1000,
      webhook: {
        from_webhook: true,
        is_bot: true,
        override_username: 'Proxy alerts',
        attachments: [{ color: 'good', title: '[RESOLVED] ProxyOk', text: 'Всё ок' }],
      },
      collapsed_count: 3,
      collapsed_items: [
        { id: 'bot-2', author: 'Proxy alerts', text: 'Повтор 2', ts: 2000 },
        { id: 'bot-3', author: 'Proxy alerts', text: 'Повтор 3', ts: 3000 },
      ],
    };

    render(<MessageBubble message={botMsg} groupPosition="single" />);

    expect(screen.getByTestId('bot-header').textContent).toContain('Proxy alerts');
    expect(screen.getByTestId('bot-badge').textContent).toBe('BOT');
    expect(screen.getByTestId('message-attachment').textContent).toContain('[RESOLVED] ProxyOk');

    const toggle = screen.getByTestId('bot-collapse-toggle');
    expect(screen.queryByTestId('bot-collapsed-list')).toBeNull();
    fireEvent.click(toggle);
    const list = screen.getByTestId('bot-collapsed-list');
    expect(list.textContent).toContain('Повтор 2');
    expect(list.textContent).toContain('Повтор 3');
  });
});
