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
        error="Connection failed"
        onRetry={onRetry}
        onDismissError={onDismissError}
      />,
    );

    expect(container.querySelector('.banner--error')).not.toBeNull();
    expect(screen.getByText('Connection failed')).toBeTruthy();
    fireEvent.click(screen.getByTestId('retry-app-btn'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss error' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(onDismissNotice).toHaveBeenCalledTimes(1);
    expect(container.querySelector('button button')).toBeNull();
  });
});
