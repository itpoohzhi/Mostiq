import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ChannelCrumbHeader } from '../components/nav/ChannelCrumbHeader';

describe('W1-J: Slack-style ChannelCrumbHeader (REQ-03)', () => {
  it('renders chevron icon and channel crumb without "← Все каналы" text and triggers onBack', () => {
    const onBack = vi.fn();
    render(<ChannelCrumbHeader channelTitle="# GD-DevOps" onBack={onBack} />);

    const back = screen.getByTestId('channels-back-btn');
    expect(back.textContent?.trim()).toBe('');
    expect(screen.queryByText(/Все каналы/i)).toBeNull();
    const title = screen.getByTestId('active-channel-title');
    expect(title.textContent).toBe('# GD-DevOps');
    expect(title.getAttribute('aria-current')).toBe('page');

    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
