import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveBotIdentity } from '../lib/botIdentity';
import { ThreadAvatar } from '../components/avatar/ThreadAvatar';
import { ThreadRowItem } from '../components/nav/ThreadRow';
import { TopicRowItem } from '../components/nav/TopicRow';
import { normalizeThreadIdentity } from '../api/threadIdentity';
import { parseThreadsPage } from '../hooks/threadSessionHelpers';

const hooks = vi.hoisted(() => ({ avatar: vi.fn(() => ({ url: null, loading: false, error: false })), icon: vi.fn(() => ({ url: null as string | null, loading: false, error: false })) }));
vi.mock('../hooks/useAvatar', () => ({ useAvatar: hooks.avatar, useProxyIcon: hooks.icon }));
afterEach(() => { vi.clearAllMocks(); hooks.icon.mockReturnValue({ url: null, loading: false, error: false }); });

describe('UX-v20: аватары списков', () => {
  for (const Row of [ThreadRowItem, TopicRowItem]) {
    it(`бот/вебхук в ${Row === ThreadRowItem ? 'thread' : 'topic'} не запрашивает фото человека`, () => {
      const thread = { id: 'root', title: 'Deploy', author_id: 'owner', author_name: 'Robot', from_webhook: true, is_bot: true };
      render(Row === ThreadRowItem ? <ThreadRowItem thread={thread} selected={false} onSelect={vi.fn()} /> : <TopicRowItem topic={thread} selected={false} onSelect={vi.fn()} />);
      expect(screen.getByTestId('thread-bot-avatar')).toBeTruthy();
      expect(hooks.avatar).not.toHaveBeenCalled();
    });
  }
  it('использует существующий proxy и при ошибке не возвращается к фото владельца', () => {
    hooks.icon.mockReturnValue({ url: 'blob:icon', loading: false, error: false });
    const view = render(<ThreadAvatar userId="owner" displayName="Robot" isBot overrideIconUrl="https://example.org/icon.png" />);
    expect(view.container.querySelector('img')?.getAttribute('src')).toBe('blob:icon');
    expect(hooks.icon).toHaveBeenCalledWith('https://example.org/icon.png');
    fireEvent.error(view.container.querySelector('img')!);
    expect(screen.getByTestId('thread-bot-avatar')).toBeTruthy();
    expect(view.container.querySelector('img')).toBeNull();
    expect(hooks.avatar).not.toHaveBeenCalled();
  });
  it('human DM сохраняет фото собеседника', () => {
    render(<ThreadAvatar userId="peer" displayName="Анна" isDm />);
    expect(screen.getByTestId('avatar')).toBeTruthy();
    expect(hooks.avatar).toHaveBeenCalledWith('peer');
    expect(hooks.icon).not.toHaveBeenCalled();
  });
  it('оба адаптера сохраняют bot-поля и очищают owner id', () => {
    const value = { id: 'root', author_id: 'owner', from_webhook: true, is_bot: true, override_icon_url: 'https://example.org/icon.png' };
    for (const row of [normalizeThreadIdentity(value), parseThreadsPage({ items: [value] }, 'crt').threads[0]]) {
      expect(row).toMatchObject({ author_id: null, from_webhook: true, is_bot: true, override_icon_url: value.override_icon_url });
    }
  });
});

it('бот в DM не запрашивает человеческое фото', () => {
  render(<ThreadAvatar userId="bot-peer" displayName="Helper" isDm isBot />);
  expect(screen.getByTestId('thread-bot-avatar')).toBeTruthy();
  expect(hooks.avatar).not.toHaveBeenCalled();
});

for (const flag of ['from_webhook', 'from_bot']) {
  for (const value of [true, 'true', false, 'false']) {
    it(`props.${flag}=${String(value)} (${typeof value}) сохраняет identity`, () => {
      expect(resolveBotIdentity({ props: { [flag]: value } }).isBot).toBe(value === true || value === 'true');
    });
  }
}
