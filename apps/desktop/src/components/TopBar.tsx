import type { CoreStatus } from '../api';
import { formatCoreStatusLabel } from '../lib/statusLabels';
import type { UiTheme } from '../theme';
import { ThemeQuickToggle } from './ThemeQuickToggle';

export interface TopBarProps {
  status: CoreStatus | null;
  meName: string;
  navMode: 'inbox' | 'channels';
  sidePanelOpen: boolean;
  mmUrl?: string;
  theme: UiTheme;
  onThemeChange: (t: UiTheme) => void;
  themeStatusText?: string | null;
  onToggleChannels: () => void;
  onConnectMm: () => void;
  onToggleSidePanel: () => void;
}

/** Application header bar with brand, core status badge, collapsible diagnostics, and actions. */
export function TopBar({
  status,
  meName,
  navMode,
  sidePanelOpen,
  mmUrl,
  theme,
  onThemeChange,
  themeStatusText,
  onToggleChannels,
  onConnectMm,
  onToggleSidePanel,
}: TopBarProps) {
  const coreMeta = formatCoreStatusLabel(status?.state);
  const normalizedMe = (meName || 'me').replace(/^@+/, '') || 'me';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="brand">
          <strong>Mostiq</strong> <span className="brand-sub">Мостик</span>
        </span>
        <span className="core-status" data-testid="core-status">
          <span className={`status-dot status-dot--${coreMeta.tone}`} aria-hidden="true" />
          <span>{coreMeta.label}</span>
        </span>
        <details className="topbar-tech-details" aria-label="Технические сведения ядра">
          <summary className="caption">Ядро</summary>
          <div className="topbar-tech-body">
            {status ? (
              <>
                <span>state: {status.state}</span>
                <span>127.0.0.1:{status.port}</span>
                <span>pid: {status.pid ?? '—'}</span>
                <span title={status.dataDir}>{status.dataDir}</span>
                {mmUrl ? <span>MM: {mmUrl}</span> : null}
              </>
            ) : (
              <span>Сведения недоступны</span>
            )}
          </div>
        </details>
        <span className="topbar-me" data-testid="me-indicator">@{normalizedMe}</span>
      </div>
      <div className="topbar-actions">
        <ThemeQuickToggle theme={theme} onChange={onThemeChange} compact />
        <button type="button" data-testid="toggle-channels-btn" onClick={onToggleChannels}>
          {navMode === 'channels' ? 'Триаж' : 'Каналы'}
        </button>
        <button
          type="button"
          data-testid="mm-connect-topbar-btn"
          title={mmUrl ? `Подключено: ${mmUrl}` : 'Подключить Mattermost'}
          onClick={onConnectMm}
        >
          Подключить MM
        </button>
        <button type="button" aria-expanded={sidePanelOpen} onClick={onToggleSidePanel}>
          {sidePanelOpen ? 'Скрыть панель' : 'Боковая панель'}
        </button>
        {themeStatusText ? <span className="sr-only" role="status">{themeStatusText}</span> : null}
      </div>
    </header>
  );
}

export default TopBar;
