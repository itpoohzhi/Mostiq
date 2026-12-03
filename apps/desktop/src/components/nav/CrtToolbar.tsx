import type { ThreadsViewMode } from '../../hooks/useThreadSession';
import { DotMenu } from '../menu/DotMenu';
import { CrtModeIcon } from './CrtModeIcon';
import { ThreadFilterTabs, type ThreadFilterMode, type ThreadFilterTabsProps } from './ThreadFilterTabs';
import { RailSearchField } from './RailSearchField';

const CRT_BAR_STYLE = {
  flexShrink: 0, padding: 'var(--space-2)', display: 'flex', alignItems: 'center', gap: 'var(--space-1)',
} as const;

export interface CrtToolbarProps {
  statusText: string;
  refreshing: boolean;
  threadsMode: ThreadsViewMode;
  onRefresh: () => void;
  onToggleMode: () => void;
  threadFilters?: ThreadFilterTabsProps;
  filter?: ThreadFilterMode;
  onFilterChange?: (filter: ThreadFilterMode) => void;
  query?: string;
  onQueryChange?: (query: string) => void;
}

export function CrtToolbar({
  statusText, refreshing, threadsMode, onRefresh, onToggleMode,
  threadFilters, filter, onFilterChange, query, onQueryChange,
}: CrtToolbarProps) {
  const isCrt = threadsMode === 'crt';
  const modeTitle = isCrt
    ? 'CRT. Показать все локальные треды (не MM CRT)'
    : 'Все локальные треды (не MM CRT). Показать CRT';

  return (
    <>
    <div className="feed-load-more" data-testid="crt-toolbar" style={CRT_BAR_STYLE}>
      <span className="muted-text" data-testid="crt-status" title={statusText || modeTitle}>
        {isCrt ? 'CRT' : 'Локальные'}
      </span>
      <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 'var(--space-1)' }}>
        <button
          type="button"
          className="micro-toggle"
          data-testid="threads-mode-toggle"
          data-mode={threadsMode}
          aria-pressed={isCrt}
          aria-label={modeTitle}
          title={modeTitle}
          onClick={(e) => { e.stopPropagation(); onToggleMode(); }}
        >
          <CrtModeIcon mode={threadsMode} />
        </button>
        <DotMenu
          items={[{ id: 'crt-refresh', label: refreshing ? 'Обновление…' : 'Обновить CRT', disabled: refreshing, onSelect: onRefresh }]}
          label="Действия тредов"
          testId="threads-menu"
          menuTestId="threads-menu-surface"
        />
      </div>
    </div>
    {(threadFilters || onFilterChange || filter !== undefined) && (
      <ThreadFilterTabs
        value={threadFilters?.value ?? filter ?? 'all'}
        unreadCount={threadFilters?.unreadCount ?? 0}
        onChange={threadFilters?.onChange ?? onFilterChange ?? (() => {})}
      />
    )}
    {query !== undefined && onQueryChange && (
      <RailSearchField
        query={query}
        placeholder="Найти канал"
        ariaLabel="Найти канал"
        matchedCount={0}
        totalCount={0}
        onChange={onQueryChange}
        onClear={() => onQueryChange('')}
        onKeyDown={() => {}}
      />
    )}
    </>
  );
}
