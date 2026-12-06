import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CrtToolbar } from './CrtToolbar';
import { useState } from 'react';

type Filter = 'all' | 'unreads' | 'favorites';

function ThreadsToolbar({ onFilterChange = vi.fn() }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const props = {
    statusText: '', refreshing: false, threadsMode: 'crt' as const,
    onRefresh: vi.fn(), onToggleMode: vi.fn(), filter, query,
    onFilterChange: (next: Filter) => { setFilter(next); onFilterChange(next); },
    onQueryChange: setQuery,
  };
  return <CrtToolbar {...props} />;
}

describe('CrtToolbar', () => {
  it('renders all three thread filter tabs', () => {
    render(<ThreadsToolbar />);
    for (const name of ['Все', 'Непрочитанные', 'Избранные']) {
      expect(screen.getByRole('tab', { name })).toBeTruthy();
    }
  });

  it('renders the compact channel search and updates its query', () => {
    render(<ThreadsToolbar />);
    const search = screen.getByRole('searchbox', { name: /канал/i });
    expect(search.getAttribute('placeholder')).toBe('Найти канал');
    expect(search.closest('[data-testid="rail-search"]')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'infra' } });
    expect((search as HTMLInputElement).value).toBe('infra');
  });

  it('switches the selected filter and invokes its callback', () => {
    const onFilterChange = vi.fn();
    render(<ThreadsToolbar onFilterChange={onFilterChange} />);
    expect(screen.getByRole('tab', { name: 'Все' }).getAttribute('aria-selected')).toBe('true');
    for (const [name, mode] of [
      ['Непрочитанные', 'unreads'], ['Избранные', 'favorites'], ['Все', 'all'],
    ]) {
      fireEvent.click(screen.getByRole('tab', { name }));
      expect(onFilterChange).toHaveBeenLastCalledWith(mode);
      for (const label of ['Все', 'Непрочитанные', 'Избранные']) {
        expect(screen.getByRole('tab', { name: label }).getAttribute('aria-selected'))
          .toBe(String(label === name));
      }
    }
    expect(onFilterChange).toHaveBeenCalledTimes(3);
  });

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
    // REQ-07 §8.1: текст CRT в обоих режимах, режим — через data-mode/aria-pressed.
    expect(screen.getByTestId('crt-status').textContent).toBe('CRT');
    expect(toggle.getAttribute('data-mode')).toBe('all_threads');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText('MM CRT треды')).toBeNull();
  });
});

describe('CrtToolbar REQ-07 (T-GUI-07, W0-11)', () => {
  const base = { statusText: '', refreshing: false, onRefresh: vi.fn(), onToggleMode: vi.fn() };

  it('uses the crt-toolbar class, not feed-load-more, and no inline flexWrap', () => {
    render(<CrtToolbar {...base} threadsMode="crt" threadFilters={{ value: 'all', onChange: vi.fn() }} />);
    const toolbar = screen.getByTestId('crt-toolbar');
    expect(toolbar.className).toContain('crt-toolbar');
    expect(toolbar.className).not.toContain('feed-load-more');
    expect(toolbar.style.flexWrap).toBe('');
    expect(toolbar.getAttribute('style') ?? '').not.toMatch(/flex-?wrap/i);
  });

  it('renders thread-filter-tabs without an inline style attribute', () => {
    render(<CrtToolbar {...base} threadsMode="crt" threadFilters={{ value: 'all', onChange: vi.fn() }} />);
    expect(screen.getByTestId('thread-filter-tabs').hasAttribute('style')).toBe(false);
  });

  it('keeps the CRT label text in both modes (mode is conveyed by state/aria)', () => {
    const { rerender } = render(<CrtToolbar {...base} threadsMode="crt" />);
    const toggle = screen.getByTestId('threads-mode-toggle');
    expect(toggle.textContent).toContain('CRT');
    rerender(<CrtToolbar {...base} threadsMode="all_threads" />);
    expect(screen.getByTestId('threads-mode-toggle').textContent).toContain('CRT');
    expect(screen.getByTestId('threads-mode-toggle').getAttribute('data-mode')).toBe('all_threads');
  });

  it('caps the unread badge at 99+ for 150', () => {
    render(<CrtToolbar {...base} threadsMode="crt" threadFilters={{ value: 'all', unreadCount: 150, onChange: vi.fn() }} />);
    expect(screen.getByTestId('thread-filter-unread-count').textContent).toBe('99+');
  });

  it('shows the exact unread count up to 99 and hides the badge at 0', () => {
    const { rerender } = render(
      <CrtToolbar {...base} threadsMode="crt" threadFilters={{ value: 'all', unreadCount: 23, onChange: vi.fn() }} />,
    );
    expect(screen.getByTestId('thread-filter-unread-count').textContent).toBe('23');
    rerender(<CrtToolbar {...base} threadsMode="crt" threadFilters={{ value: 'all', unreadCount: 0, onChange: vi.fn() }} />);
    expect(screen.queryByTestId('thread-filter-unread-count')).toBeNull();
  });
});
