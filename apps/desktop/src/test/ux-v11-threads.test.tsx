import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ThreadRowItem } from '../components/nav/ThreadRow';
import NavTabs from '../components/nav/NavTabs';
import { parseThreadsPage } from '../hooks/threadSessionHelpers';
import { fetchInbox } from '../api/threads';

vi.mock('../hooks/useAvatar', () => ({ useAvatar: () => ({ url: null, loading: false, error: false }) }));
beforeEach(() => { window.mmApi = { request: vi.fn(), onEvent: () => () => {} } as never; });

describe('UX-v11: проекция тредов и ЛС', () => {
  const dm = { id: 'dm', title: 'Старый заголовок', is_dm: true, peer_user_id: 'peer', peer_name: 'Анна Петрова', channel_type: 'D', author_id: 'me', author_name: 'Я', team_id: 'team', subject: 'Тема', first_preview: 'Первое', preview: 'Последнее' };
  it('сохраняет поля собеседника и корневого сообщения в CRT и inbox', async () => {
    expect(parseThreadsPage({ items: [dm] }, 'crt').threads[0]).toMatchObject(dm);
    window.mmApi!.request = vi.fn().mockResolvedValue({ items: [dm] });
    expect((await fetchInbox('active')).threads[0]).toMatchObject(dm);
  });
  it('показывает ФИО и настоящий компонент аватара; превью ЛС — последнее сообщение', () => {
    const view = render(<ThreadRowItem thread={dm} selected={false} onSelect={vi.fn()} sidebarMode="normal" />);
    expect(screen.getByText('Личная переписка с Анна Петрова')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Анна Петрова' })).toBeTruthy();
    expect(screen.getByTestId('avatar').className).toContain('avatar--24');
    expect(screen.getByText('Последнее')).toBeTruthy();
    expect(view.container.textContent).not.toContain('Первое');
    expect(view.container.querySelector('button button')).toBeNull();
  });
  it('не заменяет ручной заголовок и не показывает заглушки/ID', () => {
    const view = render(<ThreadRowItem thread={{ ...dm, title_locked: true, title: 'Мой заголовок' }} selected={false} onSelect={vi.fn()} />);
    expect(screen.getByText('Мой заголовок')).toBeTruthy();
    view.rerender(<ThreadRowItem thread={{ ...dm, peer_name: 'Участник', resolved_display_name: 'abcdefghijklmnopqrstuvwxyz' }} selected={false} onSelect={vi.fn()} />);
    expect(screen.getByText('Личная переписка')).toBeTruthy();
  });
  it('канальный тред сохраняет корневое превью и счётчик ответов', () => {
    render(<ThreadRowItem thread={{ id: 'root', title: 'Корневой заголовок', first_preview: 'Корневое сообщение', preview: 'Последний комментарий', reply_count: 7 }} selected={false} onSelect={vi.fn()} sidebarMode="normal" />);
    expect(screen.getByText('Корневое сообщение')).toBeTruthy();
    expect(screen.queryByText('Последний комментарий')).toBeNull();
    expect(screen.getByLabelText('Ответов: 7')).toBeTruthy();
  });
  it('Лента — первая вкладка и вызывает отдельный переход', () => {
    const open = vi.fn();
    render(<NavTabs value="threads" navMode="feed" onOpenFeed={open} onChange={vi.fn()} onToggleChannels={vi.fn()} onOpenSearch={vi.fn()} />);
    expect(screen.getAllByRole('tab')[0]).toBe(screen.getByTestId('nav-tab-feed'));
    expect(screen.getByTestId('nav-tab-feed').getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByTestId('nav-tab-feed')); expect(open).toHaveBeenCalledOnce();
  });
});
