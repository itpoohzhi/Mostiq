import type { CoreStatus } from '../api';
import { formatCoreStatusLabel } from '../lib/statusLabels';
import type { UiTheme, UiThemeInput } from '../theme';
import { TeamSwitcher } from './TeamSwitcher';

export interface TopBarProps {
  status: CoreStatus | null;
  meName: string;
  sidePanelOpen?: boolean;
  mmUrl?: string;
  theme?: UiThemeInput;
  onThemeChange?: (t: UiTheme) => void;
  themeStatusText?: string | null;
  reloadKey?: number;
  /** @deprecated UX v6 REQ-09: управление подключением и панелью вынесено в Настройки / хоткеи. */
  onConnectMm?: () => void;
  /** @deprecated UX v6 REQ-09: переключение боковой панели через edge-grip и Cmd/Ctrl+. */
  onToggleSidePanel?: () => void;
}

/** Верхняя панель без кнопок действий (REQ-06/REQ-09): бренд, статус ядра, пространства, профиль. */
export function TopBar({ status, meName, mmUrl, themeStatusText, reloadKey = 0 }: TopBarProps) {
  const coreMeta = formatCoreStatusLabel(status?.state);
  const cleanMe = (meName || '').replace(/^@+/, '').trim();
  const meLabel = !cleanMe || cleanMe === 'me' ? 'Профиль не определён' : `@${cleanMe}`;
  const coreReady = status?.state === 'ready';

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
        <TeamSwitcher coreReady={coreReady} reloadKey={reloadKey} />
        <span className="topbar-me" data-testid="me-indicator">{meLabel}</span>
      </div>
      {themeStatusText ? <span className="sr-only" role="status">{themeStatusText}</span> : null}
    </header>
  );
}

export default TopBar;
