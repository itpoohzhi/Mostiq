export type ThreadFilter = 'all' | 'unreads' | 'favorites';
export type ThreadFilterMode = ThreadFilter;

export interface ThreadFilterTabsProps {
  value: ThreadFilter;
  unreadCount?: number;
  onChange: (value: ThreadFilter) => void;
  /** Оставлен для совместимости: вид сегмента задают классы `.thread-seg*`. */
  inline?: boolean;
}

const FILTERS = [
  { value: 'all', label: 'Все' },
  { value: 'unreads', label: 'Непрочитанные' },
  { value: 'favorites', label: 'Избранные' },
] as const;

const BADGE_CAP = 99;

function StarIcon() {
  return (
    <svg className="thread-seg__icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"
      strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z" />
    </svg>
  );
}

/** Управляемые фильтры: выбор и подсчёт тредов остаются у вызывающей стороны. */
export function ThreadFilterTabs({ value, unreadCount = 0, onChange }: ThreadFilterTabsProps) {
  return (
    <div role="tablist" aria-label="Фильтры тредов" data-testid="thread-filter-tabs" className="thread-seg">
      {FILTERS.map((filter) => (
        <button
          key={filter.value}
          type="button"
          role="tab"
          className="thread-seg__btn"
          aria-selected={value === filter.value}
          data-filter={filter.value}
          onClick={() => onChange(filter.value)}
        >
          {filter.value === 'favorites' && <StarIcon />}
          <span className="thread-seg__label">{filter.label}</span>
          {filter.value === 'unreads' && unreadCount > 0 && (
            <span className="badge thread-seg__badge" data-testid="thread-filter-unread-count">
              {unreadCount > BADGE_CAP ? `${BADGE_CAP}+` : unreadCount}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
