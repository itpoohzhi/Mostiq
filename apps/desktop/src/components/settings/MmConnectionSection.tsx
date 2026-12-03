import { DotMenu } from '../menu/DotMenu';
import { TextField } from './SettingsFields';

export interface MmSessionState {
  mm_url: string;
  has_session: boolean;
  status: string;
  user?: { username?: string } | null;
  last_sync_at?: number;
}

export interface MmConnectionSectionProps {
  session: MmSessionState;
  syncMsg: string | null;
  onUrlChange: (url: string) => void;
  onLogin: () => void;
  onSync: () => void;
  onLogout: () => void;
}

/** Подключение к корпоративному Mattermost: disabled URL и «Выйти» при активной сессии (REQ-09). */
export function MmConnectionSection({
  session,
  syncMsg,
  onUrlChange,
  onLogin,
  onSync,
  onLogout,
}: MmConnectionSectionProps) {
  const connected = Boolean(session.has_session);
  return (
    <section className="settings-section" data-testid="mm-connection-settings" aria-labelledby="mm-connection-heading">
      <h3 id="mm-connection-heading" className="caption">Mattermost (Read-Only + OTP)</h3>
      <TextField
        label="Ссылка на Mattermost"
        ariaLabel="Ссылка на Mattermost"
        value={session.mm_url}
        disabled={connected}
        onChange={onUrlChange}
      />
      <p className="muted-text" data-testid="mm-session-status">
        {connected ? `Подключено: @${session.user?.username || 'user'}` : 'Сессия не подключена'}
      </p>
      <div className="noise-actions">
        {connected ? (
          <button type="button" className="mm-logout-btn" data-testid="mm-logout-btn" onClick={onLogout}>
            Выйти
          </button>
        ) : (
          <button type="button" data-testid="mm-login-otp-btn" onClick={onLogin}>
            Войти по ссылке (OTP)
          </button>
        )}
        <DotMenu
          items={[{ id: 'mm-sync', label: 'Синхронизировать (RO)', disabled: !connected, onSelect: onSync }]}
          label="Действия Mattermost"
          testId="mm-connection-menu"
          menuTestId="mm-connection-menu-surface"
        />
      </div>
      {syncMsg && <p data-testid="mm-sync-result">{syncMsg}</p>}
    </section>
  );
}
