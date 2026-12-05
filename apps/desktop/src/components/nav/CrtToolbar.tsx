import type { ThreadsViewMode } from '../../hooks/useThreadSession';
import { DotMenu } from '../menu/DotMenu';
import { CrtModeIcon } from './CrtModeIcon';
import { ThreadFilterTabs, type ThreadFilterMode, type ThreadFilterTabsProps } from './ThreadFilterTabs';
import { RailSearchField } from './RailSearchField';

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

  const hasFilters = Boolean(threadFilters || onFilterChange || filter !== undefined);

  return (
    <>
    <div className="crt-toolbar" data-testid="crt-toolbar">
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
        <span className="crt-toggle__label" data-testid="crt-status" title={statusText || modeTitle}>CRT</span>
      </button>
      {hasFilters && (
        <ThreadFilterTabs
          inline
          value={threadFilters?.value ?? filter ?? 'all'}
          unreadCount={threadFilters?.unreadCount ?? 0}
          onChange={threadFilters?.onChange ?? onFilterChange ?? (() => {})}
        />
      )}
      <DotMenu
        items={[{ id: 'crt-refresh', label: refreshing ? 'Обновление…' : 'Обновить CRT', disabled: refreshing, onSelect: onRefresh }]}
        label="Действия тредов"
        testId="threads-menu"
        menuTestId="threads-menu-surface"
      />
    </div>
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
