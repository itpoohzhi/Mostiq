import { afterEach, describe, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NotificationStack, type NotificationToastItem } from './NotificationStack';

describe('NotificationStack UX-v9', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('рендерит notice с markdown, блокирует javascript: URL, вызывает onOpenExternal и заполняет live-region', () => {
    const onOpenExternal = vi.fn();
    const onDismissNotice = vi.fn();
    const items: NotificationToastItem[] = [
      {
        id: 'n-1',
        channel_name: 'GD-WebAccess-alerts',
        author_name: 'Proxy alerts',
        title: '[FIRING] Proxy',
        body: 'CPU > 90%',
      },
    ];

    render(
      <NotificationStack
        notifications={items}
        notice="**[FIRING]** `Proxy` — см. [дашборд](https://grafana.example.com/d/1) и [плохой](javascript:alert(1))"
        onDismissNotice={onDismissNotice}
        onOpenExternal={onOpenExternal}
      />,
    );

    const statusBanner = screen.getByRole('status');
    expect(statusBanner.textContent).toContain('[FIRING]');
    expect(statusBanner.textContent).toContain('Proxy');

    const safeLink = screen.getByRole('link', { name: 'дашборд' });
    fireEvent.click(safeLink);
    expect(onOpenExternal).toHaveBeenCalledWith('https://grafana.example.com/d/1');

    expect(screen.queryByRole('link', { name: 'плохой' })).toBeNull();
    expect(screen.getByTestId('notification-live-region').textContent).toContain('Proxy alerts');

    fireEvent.click(screen.getByRole('button', { name: 'Закрыть уведомление' }));
    expect(onDismissNotice).toHaveBeenCalledTimes(1);
  });

  it('делает error-баннер sticky с role="alert" и не автоскрывает его по таймеру', () => {
    vi.useFakeTimers();
    const onDismissError = vi.fn();
    const onDismissNotice = vi.fn();

    render(
      <NotificationStack
        error="Ошибка соединения с ядром"
        notice="Сохранено"
        noticeAutoDismissMs={1500}
        onDismissError={onDismissError}
        onDismissNotice={onDismissNotice}
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert.dataset.sticky).toBe('true');
    expect(alert.textContent).toContain('Ошибка соединения с ядром');

    vi.advanceTimersByTime(3000);
    expect(onDismissNotice).toHaveBeenCalledTimes(1);
    expect(onDismissError).not.toHaveBeenCalled();
  });
});
