import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChannelTreeRow } from './ChannelTreeRow';
import type { ChannelSummary } from '../../api/types';

function makeChannel(overrides: Partial<ChannelSummary> & { mentions_count?: number } = {}): ChannelSummary {
  return {
    id: 'ch-1',
    type: 'O',
    name: 'alerts',
    display_name: 'GD-WebAccess-alerts',
    threads_count: 10,
    unread_count: 0,
    ...overrides,
  };
}

describe('ChannelTreeRow C-30', () => {
  it('ограничивает бейдж непрочитанных до 99+ и выделяет упоминания классом channel-unread-pill--mention', () => {
    const onSelect = vi.fn();
    const ch = makeChannel({ unread_count: 145, mentions_count: 3 });
    const { container } = render(
      <ChannelTreeRow
        channel={ch}
        onSelect={onSelect}
      />,
    );

    const pill = container.querySelector('.channel-unread-pill');
    expect(pill?.textContent).toBe('99+');
    expect(pill?.classList.contains('channel-unread-pill--mention')).toBe(true);

    fireEvent.click(screen.getByTestId('channel-item-ch-1'));
    expect(onSelect).toHaveBeenCalledWith(ch);
  });

  it('показывает бейдж unread с классом mention при unread > 0 и mentions_count > 0', () => {
    const { container } = render(
      <ChannelTreeRow
        channel={makeChannel({ unread_count: 2, mentions_count: 2 })}
        onSelect={vi.fn()}
      />,
    );

    const pill = container.querySelector('.channel-unread-pill');
    expect(pill?.textContent).toBe('2');
    expect(pill?.classList.contains('channel-unread-pill--mention')).toBe(true);
  });
});
