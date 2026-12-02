import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { NotificationStack, type NotificationToastItem } from '../components/NotificationStack';

const sampleNotifications: NotificationToastItem[] = [
  {
    id: 'notif-1',
    channel_name: 'town-square',
    author_name: 'Alice',
    thread_title: 'Release check',
    body: 'Build is green',
    attachments: [{ title: 'CI Report', text: 'All checks passed' }],
  },
];

describe('NotificationStack', () => {
  it('does not render visible notification cards and keeps sr-only live region', () => {
    const { container } = render(
      <NotificationStack notifications={sampleNotifications} onDismiss={vi.fn()} />,
    );

    expect(container.querySelector('section.notifications')).toBeNull();
    expect(container.querySelector('.toast')).toBeNull();

    const liveRegion = screen.getByTestId('notification-live-region');
    expect(liveRegion.className).toContain('sr-only');
    expect(liveRegion.getAttribute('aria-live')).toBe('polite');
    expect(container.querySelector('button button')).toBeNull();
  });

  it('announces the newest notification even when array is ordered DESC by created_at (numeric or ISO)', () => {
    const { rerender } = render(
      <NotificationStack
        notifications={[
          { id: 'n-new', author_name: 'Bob', body: 'Newest msg', created_at: 2000 },
          { id: 'n-old', author_name: 'Alice', body: 'Older msg', created_at: 1000 },
        ]}
      />,
    );
    const live = screen.getByTestId('notification-live-region');
    expect(live.textContent).toContain('Newest msg');
    expect(live.textContent).not.toContain('Older msg');

    rerender(
      <NotificationStack
        notifications={[
          { id: 's-old', author_name: 'Alice', body: 'Earlier ISO', created_at: '2026-12-03T09:00:00Z' },
          { id: 's-new', author_name: 'Bob', body: 'Later ISO', created_at: '2026-12-03T10:00:00Z' },
        ]}
      />,
    );
    expect(screen.getByTestId('notification-live-region').textContent).toContain('Later ISO');
  });

  it('returns null when error, notice, and notifications are empty', () => {
    const { container } = render(<NotificationStack notifications={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('renders error banner with retry and dismiss actions without nested buttons', () => {
    const onRetry = vi.fn();
    const onDismissError = vi.fn();
    const { container } = render(
      <NotificationStack
        notifications={[]}
        error={'Error: Connection failed\n  at stack:1'}
        onRetry={onRetry}
        onDismissError={onDismissError}
      />,
    );

    expect(container.querySelector('.banner--error')).not.toBeNull();
    expect(screen.getByText('Connection failed')).toBeTruthy();
    const retryBtn = screen.getByTestId('retry-app-btn');
    expect(retryBtn.className).toContain('banner__action');
    expect(retryBtn.textContent).toBe('Повторить');
    fireEvent.click(retryBtn);
    expect(onRetry).toHaveBeenCalledTimes(1);
    const closeBtn = screen.getByRole('button', { name: 'Закрыть ошибку' });
    expect(closeBtn.className).toContain('banner__close');
    fireEvent.click(closeBtn);
    expect(onDismissError).toHaveBeenCalledTimes(1);
    expect(container.querySelector('button button')).toBeNull();
  });

  it('renders notice banner and triggers onDismissNotice without nested buttons', () => {
    const onDismissNotice = vi.fn();
    const { container } = render(
      <NotificationStack
        notifications={[]}
        notice="Reconnected to server"
        onDismissNotice={onDismissNotice}
      />,
    );

    expect(container.querySelector('.banner--notice')).not.toBeNull();
    expect(screen.getByText('Reconnected to server')).toBeTruthy();
    const closeBtn = screen.getByRole('button', { name: 'Закрыть уведомление' });
    expect(closeBtn.className).toContain('banner__close');
    fireEvent.click(closeBtn);
    expect(onDismissNotice).toHaveBeenCalledTimes(1);
    expect(container.querySelector('button button')).toBeNull();
  });
});
