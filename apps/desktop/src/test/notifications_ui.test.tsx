import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { NotificationStack, type NotificationToastItem } from '../components/NotificationStack';

describe('W09 NotificationStack notification/v1', () => {
  it('рендерит channel_name, thread_title, author_name, title, body и priority без обрезки', () => {
    const longBody = 'Полный текст уведомления без дополнительного вырезания: ' + 'x'.repeat(260);
    const items: NotificationToastItem[] = [
      {
        id: 'ntf_1',
        thread_id: 'thr_1',
        schema_version: 'notification/v1',
        channel_name: 'backend-alerts',
        thread_title: 'Инцидент 502 на шлюзе',
        author_name: 'Анна Смирнова',
        title: 'Анна Смирнова · backend-alerts',
        body: longBody,
        priority: 'high',
      },
    ];

    const { container } = render(<NotificationStack notifications={items} />);
    expect(screen.getByText('backend-alerts')).toBeTruthy();
    expect(screen.getByText('Инцидент 502 на шлюзе')).toBeTruthy();
    expect(screen.getByText('Анна Смирнова')).toBeTruthy();
    expect(screen.getByText('Анна Смирнова · backend-alerts')).toBeTruthy();
    expect(container.textContent).toContain(longBody);
    expect(container.querySelector('.toast--high')).toBeTruthy();
  });

  it('поддерживает fallback для attachments и attachment_count при пустом body', () => {
    const items: NotificationToastItem[] = [
      {
        id: 'ntf_att_names',
        thread_id: 'thr_2',
        title: 'Борис · qa',
        body: '',
        priority: 'normal',
        attachments: [{ name: 'spec.pdf' }, { name: 'trace.log' }],
        attachment_count: 2,
      },
      {
        id: 'ntf_att_count',
        thread_id: 'thr_3',
        title: 'Вера · ops',
        body: '',
        priority: 'normal',
        attachments: [],
        attachment_count: 4,
      },
    ];

    const { container } = render(<NotificationStack notifications={items} />);
    expect(container.textContent).toContain('spec.pdf, trace.log');
    expect(container.textContent).toContain('Вложения: 4');
  });

  it('ограничивает стек до максимум 3 видимых тостов и не содержит вложенных <button>', () => {
    const onDismiss = vi.fn();
    const items: NotificationToastItem[] = Array.from({ length: 5 }, (_, idx) => ({
      id: `ntf_${idx + 1}`,
      thread_id: `thr_${idx + 1}`,
      channel_name: `chan-${idx + 1}`,
      author_name: `Author ${idx + 1}`,
      thread_title: `Thread ${idx + 1}`,
      title: `Title ${idx + 1}`,
      body: `Body ${idx + 1}`,
      priority: 'normal',
    }));

    const { container } = render(<NotificationStack notifications={items} onDismiss={onDismiss} />);
    const toasts = container.querySelectorAll('.toast');
    expect(toasts).toHaveLength(3);
    expect(container.querySelectorAll('button button')).toHaveLength(0);

    const dismissButtons = screen.getAllByRole('button', { name: 'Скрыть уведомление' });
    expect(dismissButtons).toHaveLength(3);
    fireEvent.click(dismissButtons[1]);
    expect(onDismiss).toHaveBeenCalledWith('ntf_2');
  });
});
