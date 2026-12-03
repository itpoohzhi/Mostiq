import type { ThreadsViewMode } from '../../hooks/useThreadSession';
import { DotMenu } from '../menu/DotMenu';

const CRT_BAR_STYLE = { flexShrink: 0, padding: 'var(--space-2)', display: 'flex', flexDirection: 'column', gap: 'var(--space-1)' } as const;

export interface CrtToolbarProps {
  statusText: string;
  refreshing: boolean;
  threadsMode: ThreadsViewMode;
  onRefresh: () => void;
  onToggleMode: () => void;
}

export function CrtToolbar({ statusText, refreshing, threadsMode, onRefresh, onToggleMode }: CrtToolbarProps) {
  return (
    <div className="feed-load-more" data-testid="crt-toolbar" style={CRT_BAR_STYLE}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-1)' }}>
        <span className="muted-text" data-testid="crt-status">{statusText}</span>
        <DotMenu
          items={[{ id: 'crt-refresh', label: refreshing ? 'Обновление…' : 'Обновить CRT', disabled: refreshing, onSelect: onRefresh }]}
          label="Действия тредов"
          testId="threads-menu"
          menuTestId="threads-menu-surface"
        />
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-1)' }}>
        <button type="button" className="btn-secondary" data-testid="threads-mode-toggle" onClick={onToggleMode}>
          {threadsMode === 'crt' ? 'Все локальные треды (не MM CRT)' : 'MM CRT треды'}
        </button>
      </div>
    </div>
  );
}
