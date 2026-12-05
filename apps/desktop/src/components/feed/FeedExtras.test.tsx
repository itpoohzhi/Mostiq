import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BotCollapseBanner, JumpToBottomPill, UnreadDivider } from './FeedExtras';

describe('FeedExtras C-31', () => {
  afterEach(() => {
    cleanup();
  });

  it('рендерит UnreadDivider, JumpToBottomPill и BotCollapseBanner', () => {
    const onJump = vi.fn();
    const onToggle = vi.fn();
    render(
      <div>
        <UnreadDivider />
        <JumpToBottomPill visible unreadCount={4} onClick={onJump} />
        <BotCollapseBanner collapsedCount={5} expanded={false} onToggle={onToggle} />
      </div>,
    );

    expect(screen.getByTestId('feed-unread-divider').textContent).toContain('Новые сообщения');
    const jump = screen.getByTestId('jump-to-bottom-pill');
    expect(jump.textContent).toContain('4');
    fireEvent.click(jump);
    expect(onJump).toHaveBeenCalledTimes(1);

    const collapseBtn = screen.getByTestId('bot-collapse-toggle');
    expect(collapseBtn.textContent).toContain('Ещё 4 похожих');
    fireEvent.click(collapseBtn);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
