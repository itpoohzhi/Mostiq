import { useState } from 'react';
import type { CoreStatus } from '../api';
import type { PresenceStatus } from '../api/types-presence';
import { DISPLAY_BRAND_NAME, DISPLAY_BRAND_SUB } from '../lib/displayBrand';
import { formatCoreStatusLabel } from '../lib/statusLabels';
import type { UiTheme, UiThemeInput } from '../theme';
import { TeamSwitcher } from './TeamSwitcher';
import { StatusMenu } from './status/StatusMenu';

type StatusBridge = {
  setMyStatus?: (status: string) => Promise<{ ok?: boolean; cancelled?: boolean; status?: PresenceStatus }>;
};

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
  const [myStatus, setMyStatus] = useState<PresenceStatus>('offline');
  const [statusPending, setStatusPending] = useState(false);
  const [statusError, setStatusError] = useState('');
  const bridge = window.mostiq as StatusBridge | undefined;
  const selectStatus = async (next: PresenceStatus) => {
    if (!bridge?.setMyStatus || statusPending) return;
    setStatusPending(true);
    setStatusError('');
    try {
      const result = await bridge.setMyStatus(next);
      if (result.ok && result.status) setMyStatus(result.status);
      else if (!result.cancelled) setStatusError('Не удалось сменить статус');
    } catch {
      setStatusError('Не удалось сменить статус');
    } finally {
      setStatusPending(false);
    }
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="brand">
          <strong>{DISPLAY_BRAND_NAME}</strong> <span className="brand-sub">{DISPLAY_BRAND_SUB}</span>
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
        <StatusMenu status={myStatus} onSelectStatus={selectStatus} disabled={!coreReady || !bridge?.setMyStatus || statusPending} />
        {statusError ? <span role="alert">{statusError}</span> : null}
      </div>
      {themeStatusText ? <span className="sr-only" role="status">{themeStatusText}</span> : null}
    </header>
  );
}

export default TopBar;
