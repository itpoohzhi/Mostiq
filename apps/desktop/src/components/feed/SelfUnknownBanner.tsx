// Компактный баннер: текущий пользователь MM не определён (meUserId === null),
// поэтому все сообщения ленты выровнены по левому краю (resolveSelf → null).
import { AlertTriangleIcon } from '../icons';

export interface SelfUnknownBannerProps {
  meUserId?: string | null;
  onConnectMm: () => void;
}

export default function SelfUnknownBanner({ meUserId = null, onConnectMm }: SelfUnknownBannerProps) {
  const known = typeof meUserId === 'string' && meUserId.trim().length > 0;
  if (known) return null;
  return (
    <div role="status" className="banner banner--notice self-unknown-banner" data-testid="self-unknown-banner">
      <AlertTriangleIcon size={16} className="banner__icon" />
      <span className="banner__text">
        Текущий пользователь не определён — все сообщения выровнены по левому краю
      </span>
      <button
        type="button" className="banner__action" data-testid="self-unknown-connect-btn"
        title="Открыть настройки подключения Mattermost" onClick={onConnectMm}
      >
        Подключить MM
      </button>
    </div>
  );
}