/// <reference types="vite/client" />
import '../styles/topbar-profile.css';
import { useEffect, useState } from 'react';
import type { CoreStatus } from '../api';
import { apiFetch } from '../api/client';
import type { CustomStatusDto, PresenceStatus } from '../api/types-presence';
import { useIndexProgress } from '../hooks/useIndexProgress';
import { APP_BRAND_NAME, BRAND_CORNER_BOTTOM, BRAND_CORNER_TOP } from '../lib/displayBrand';
import { formatCoreStatusLabel } from '../lib/statusLabels';
import type { UiTheme, UiThemeInput } from '../theme';
import { LlmTokenButton } from './settings/LlmTokenModal';
import { TopBarProfileMenu } from './status/TopBarProfileMenu';
import { TeamSwitcher } from './TeamSwitcher';

type StatusBridge = {
  setMyStatus?: (status: string, options?: { dnd_end_time?: number }) => Promise<{ ok?: boolean; cancelled?: boolean; status?: PresenceStatus }>;
};

export interface TopBarProps {
  llmAvailable?: boolean; llmStatusReason?: string | null;
  status: CoreStatus | null;
  meName: string;
  sidePanelOpen?: boolean;
  mmUrl?: string;
  theme?: UiThemeInput;
  onThemeChange?: (t: UiTheme) => void;
  themeStatusText?: string | null;
  reloadKey?: number;
  onOpenSettings?: () => void;
  /** @deprecated UX v6 REQ-09: управление подключением и панелью вынесено в Настройки / хоткеи. */
  onConnectMm?: () => void;
  /** @deprecated UX v6 REQ-09: переключение боковой панели через edge-grip и Cmd/Ctrl+. */
  onToggleSidePanel?: () => void;
}

/** Верхняя панель без кнопок действий (REQ-06/REQ-09): бренд, статус ядра, пространства, настройки и профиль. */
export function TopBar({
  llmAvailable = true, llmStatusReason, status, meName, mmUrl, themeStatusText, reloadKey = 0, onOpenSettings,
}: TopBarProps) {
  const coreMeta = formatCoreStatusLabel(status?.state);
  const coreReady = status?.state === 'ready';
  const indexProgress = useIndexProgress(coreReady, status?.index_progress ?? null);
  const showIndex = Boolean(indexProgress && (indexProgress.active || indexProgress.cutoff_at > 0));
  const indexPct = Math.max(0, Math.min(100, Math.round(indexProgress?.percent ?? 0)));
  const indexTitle = indexProgress?.active
    ? `Проиндексировано: ${indexProgress.indexed_posts} · каналы: ${indexProgress.done_channels}/${indexProgress.total_channels}${indexProgress.current_channel ? ` · ${indexProgress.current_channel}` : ''}`
    : `Проиндексировано сообщений за 6 мес: ${indexProgress?.indexed_posts ?? 0}`;
  const [myStatus, setMyStatus] = useState<PresenceStatus | null>(null);
  const [customStatus, setCustomStatus] = useState<CustomStatusDto | null>(null);
  const [meUserId, setMeUserId] = useState('');
  const [statusPending, setStatusPending] = useState(false);
  const [statusError, setStatusError] = useState('');

  useEffect(() => {
    if (!coreReady) return;
    let alive = true;
    void apiFetch<{ user_id?: string; status?: string; custom_status?: CustomStatusDto | null; customStatus?: CustomStatusDto | null }>('/presence/me')
      .then((res) => {
        if (!alive || !res) return;
        if (res.user_id) setMeUserId(String(res.user_id));
        if (res.status === 'online' || res.status === 'away' || res.status === 'dnd' || res.status === 'offline') setMyStatus(res.status);
        const cs = res.custom_status ?? res.customStatus ?? null;
        if (cs !== undefined) setCustomStatus(cs);
      }).catch(() => {});
    return () => { alive = false; };
  }, [coreReady, reloadKey]);

  const bridge = window.mostiq as StatusBridge | undefined;
  const selectStatus = async (next: PresenceStatus, options?: { dnd_end_time?: number }) => {
    if (!bridge?.setMyStatus || statusPending) return;
    setStatusPending(true); setStatusError('');
    try {
      const result = options ? await bridge.setMyStatus(next, options) : await bridge.setMyStatus(next);
      if (result.ok && result.status) setMyStatus(result.status);
      else if (!result.cancelled) setStatusError('Не удалось сменить статус');
    } catch { setStatusError('Не удалось сменить статус'); }
    finally { setStatusPending(false); }
  };

  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="brand" aria-label={APP_BRAND_NAME}>
          <svg className="brand-emblem" width="26" height="26" viewBox="0 0 26 26" fill="none" aria-hidden="true">
            <defs>
              <linearGradient id="mostiq-brand-ring" x1="3" y1="3" x2="23" y2="23" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="var(--brand-giga-emerald)" />
                <stop offset="55%" stopColor="var(--brand-giga-teal)" />
                <stop offset="100%" stopColor="var(--brand-giga-navy)" />
              </linearGradient>
              <linearGradient id="mostiq-brand-arch" x1="7" y1="16" x2="19" y2="10" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="var(--brand-giga-emerald)" />
                <stop offset="100%" stopColor="var(--brand-giga-teal)" />
              </linearGradient>
            </defs>
            <path d="M16.9 4.7A9.2 9.2 0 1 0 22.1 11.4" stroke="url(#mostiq-brand-ring)" strokeWidth="2.6" strokeLinecap="round" />
            <circle cx="20.2" cy="7.3" r="2.1" fill="var(--brand-giga-teal)" />
            <path d="M7.8 15.3Q13 9.4 18.2 15.3" stroke="url(#mostiq-brand-arch)" strokeWidth="2.1" strokeLinecap="round" />
            <path d="M8.8 17.6H17.2" stroke="var(--brand-giga-emerald)" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <span className="brand-corners">
            <span className="brand-corner-top">{BRAND_CORNER_TOP}</span>
            <span className="brand-corner-bottom">{BRAND_CORNER_BOTTOM}</span>
          </span>
        </span>
        {showIndex ? (
          <span className="topbar-index-progress" data-testid="topbar-index-progress" role="status" aria-live="polite" title={indexTitle}>
            {indexProgress!.active ? (
              <>
                <span className="topbar-index-bar" aria-hidden="true"><span className="topbar-index-fill" style={{ width: `${indexPct}%` }} /></span>
                <span className="topbar-index-label">{`Индексация 6 мес: ${indexPct}%`}</span>
              </>
            ) : <span className="topbar-index-label">Индекс 6 мес</span>}
          </span>
        ) : null}
        <span className="core-status" data-testid="core-status">
          <span className={`status-dot status-dot--${coreMeta.tone}`} aria-hidden="true" />
          <span>{coreMeta.label}</span>
        </span>
        <details className="topbar-tech-details" aria-label="Технические сведения ядра">
          <summary className="caption">Ядро</summary>
          <div className="topbar-tech-body">
            {status ? (
              <>
                <span>state: {status.state}</span><span>127.0.0.1:{status.port}</span>
                <span>pid: {status.pid ?? '—'}</span><span title={status.dataDir}>{status.dataDir}</span>
                {mmUrl ? <span>MM: {mmUrl}</span> : null}
              </>
            ) : <span>Сведения недоступны</span>}
          </div>
        </details>
        <LlmTokenButton available={llmAvailable} reason={llmStatusReason} inTopBar />
        <TeamSwitcher coreReady={coreReady} reloadKey={reloadKey} />
        {statusError ? <span role="alert">{statusError}</span> : null}
      </div>
      <div className="topbar-right">
        <span
          role="button" tabIndex={0} className="topbar-settings-gear" data-testid="topbar-settings-gear"
          aria-label="Настройки" title="Настройки" onClick={() => onOpenSettings?.()}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenSettings?.(); } }}
        >
          ⚙️
        </span>
        <TopBarProfileMenu
          status={myStatus} customStatus={customStatus} userId={meUserId} meName={meName} mmUrl={mmUrl}
          disabled={!coreReady || statusPending} onSelectStatus={selectStatus} onCustomStatusUpdated={setCustomStatus}
          onLoggedOut={() => { setMyStatus('offline'); setCustomStatus(null); }}
        />
      </div>
      {themeStatusText ? <span className="sr-only" role="status">{themeStatusText}</span> : null}
    </header>
  );
}

export default TopBar;
