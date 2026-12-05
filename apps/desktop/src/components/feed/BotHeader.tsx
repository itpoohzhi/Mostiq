import { memo } from 'react';
import { useProxyIcon } from '../../hooks/useAvatar';

export interface BotHeaderProps {
  name: string;
  iconUrl?: string | null;
  showAvatar?: boolean;
  compact?: boolean;
}

/** Шапка бота/вебхука (AD-004): иконка через proxy-icon, имя бота и бейдж BOT; без данных человека. */
export const BotHeader = memo(function BotHeader({ name, iconUrl, showAvatar = true, compact = false }: BotHeaderProps) {
  const icon = useProxyIcon(iconUrl ?? undefined);
  const size = compact ? 22 : 32;

  return (
    <span className="bot-header" data-testid="bot-header" data-compact={compact ? 'true' : undefined}>
      {showAvatar ? (
        <span data-testid="message-avatar">
          {icon.url ? (
            <img
              src={icon.url}
              alt={name}
              className="bot-header__avatar"
              width={size}
              height={size}
              referrerPolicy="no-referrer"
            />
          ) : (
            <span className="bot-header__fallback-icon" data-testid="bot-fallback-avatar" role="img" aria-label={name}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="11" width="18" height="10" rx="2" />
                <circle cx="12" cy="5" r="2" />
                <path d="M12 7v4" />
                <line x1="8" y1="16" x2="8" y2="16" />
                <line x1="16" y1="16" x2="16" y2="16" />
              </svg>
            </span>
          )}
        </span>
      ) : null}
      <span className="bot-header__author" data-testid="bot-header-author">{name}</span>
      <span className="bot-badge" data-testid="bot-badge" aria-label="Бот">BOT</span>
    </span>
  );
});

export default BotHeader;
