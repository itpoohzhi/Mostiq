// Wave 0 (red): T-GUI-01.8 — сокращённый голый URL + title, live-region без Markdown-маркеров.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NotificationStack, type NotificationToastItem } from './NotificationStack';

const LONG_URL = 'https://very-long-host.example.com/a/b/c/d/e/f/g/h';

describe('NotificationStack UX-v10 (REQ-01)', () => {
  it('голый URL: <a> ≤ 42 символов, title = полный URL', () => {
    render(<NotificationStack notice={`см. ${LONG_URL}`} />);
    const link = screen.getByRole('link');
    expect((link.textContent ?? '').length).toBeLessThanOrEqual(42);
    expect(link.getAttribute('title')).toBe(LONG_URL);
    expect(link.getAttribute('href')).toBe(LONG_URL);
  });

  it('короткий URL остаётся читаемым и тоже имеет title', () => {
    render(<NotificationStack notice="см. https://x.y/a" />);
    const link = screen.getByRole('link');
    expect((link.textContent ?? '').length).toBeLessThanOrEqual(42);
    expect(link.getAttribute('title')).toBe('https://x.y/a');
  });

  it('live-region не содержит Markdown-маркеров', () => {
    const items: NotificationToastItem[] = [
      {
        id: 'n-1',
        channel_name: 'GD-WebAccess-alerts',
        author_name: 'Proxy alerts',
        title: '**[FIRING]** Proxy',
        body: '**Высокая** доля `429` ошибок ~~старое~~ [дашборд](https://g.example.com/d/1)',
      },
    ];
    render(<NotificationStack notifications={items} notice={`см. ${LONG_URL}`} />);
    const live = screen.getByTestId('notification-live-region');
    expect(live.textContent).not.toContain('**');
    expect(live.textContent).not.toContain('`');
    expect(live.textContent).not.toContain('~~');
    expect(live.textContent).toContain('Высокая');
    expect(live.textContent).toContain('дашборд');
  });
});
