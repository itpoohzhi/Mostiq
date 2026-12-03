import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CrtToolbar } from './CrtToolbar';

describe('CrtToolbar', () => {
  it('keeps the mode micro-toggle in the single status row', () => {
    const onToggleMode = vi.fn();
    const onParentClick = vi.fn();
    const props = { statusText: 'Синхронизировано', refreshing: false, onRefresh: vi.fn(), onToggleMode };
    const { rerender } = render(
      <div onClick={onParentClick}><CrtToolbar {...props} threadsMode="crt" /></div>,
    );
    expect(screen.getByTestId('crt-status').textContent).toBe('CRT');
    const toggle = screen.getByTestId('threads-mode-toggle');
    expect(toggle.className).toContain('micro-toggle');
    expect(toggle.getAttribute('data-mode')).toBe('crt');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toContain('все локальные треды (не MM CRT)');
    fireEvent.click(toggle);
    expect(onToggleMode).toHaveBeenCalledTimes(1);
    expect(onParentClick).not.toHaveBeenCalled();

    rerender(<div onClick={onParentClick}><CrtToolbar {...props} threadsMode="all_threads" /></div>);
    expect(screen.getByTestId('crt-status').textContent).toBe('Локальные');
    expect(toggle.getAttribute('data-mode')).toBe('all_threads');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText('MM CRT треды')).toBeNull();
  });
});
