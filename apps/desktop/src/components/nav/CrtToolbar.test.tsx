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
    expect(screen.getByTestId('crt-status').textContent).toBe('Локальные');
    expect(toggle.getAttribute('data-mode')).toBe('all_threads');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText('MM CRT треды')).toBeNull();
  });
});
