import type { CSSProperties } from 'react';

export type ThreadFilter = 'all' | 'unreads' | 'favorites';
export type ThreadFilterMode = ThreadFilter;

export interface ThreadFilterTabsProps {
  value: ThreadFilter;
  unreadCount?: number;
  onChange: (value: ThreadFilter) => void;
}

const FILTERS = [
  { value: 'all', label: 'Все' },
  { value: 'unreads', label: 'Непрочитанные' },
  { value: 'favorites', label: 'Избранные' },
] as const;

const GROUP_STYLE: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: 'var(--space-1)',
  padding: 'var(--space-2)',
  flexShrink: 0,
};

const BUTTON_STYLE: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 'var(--space-1)',
  padding: 'var(--space-1) var(--space-2)',
  borderRadius: 'var(--radius-pill)',
  font: 'inherit',
};

/** Управляемые фильтры: выбор и подсчёт тредов остаются у вызывающей стороны. */
export function ThreadFilterTabs({ value, unreadCount = 0, onChange }: ThreadFilterTabsProps) {
  return (
    <div role="tablist" aria-label="Фильтры тредов" data-testid="thread-filter-tabs" style={GROUP_STYLE}>
      {FILTERS.map((filter) => {
        const selected = value === filter.value;
        return (
          <button
            key={filter.value}
            type="button"
            role="tab"
            aria-selected={selected}
            data-filter={filter.value}
            onClick={() => onChange(filter.value)}
            style={{
              ...BUTTON_STYLE,
              color: selected ? 'var(--accent-text)' : 'var(--text-secondary)',
              background: selected ? 'var(--surface-active)' : 'transparent',
              borderColor: selected ? 'var(--accent-bar)' : 'var(--border-subtle)',
            }}
          >
            {filter.label}
            {filter.value === 'unreads' && unreadCount > 0 && (
              <span className="badge" data-testid="thread-filter-unread-count">{unreadCount}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
