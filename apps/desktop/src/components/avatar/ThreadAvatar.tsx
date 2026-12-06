import { memo, useState } from 'react';
import { useProxyIcon } from '../../hooks/useAvatar';
import { Avatar } from './Avatar';

interface Props {
  userId?: string | null; displayName: string; fallbackName?: string;
  isBot?: boolean; fromWebhook?: boolean; overrideIconUrl?: string | null; isDm?: boolean;
}

// Отдельный компонент не монтирует useAvatar для бота или владельца вебхука.
function BotAvatar({ displayName, overrideIconUrl }: Props) {
  const media = useProxyIcon(overrideIconUrl ?? undefined);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const icon = media.url && !media.error && failedUrl !== media.url;
  return (
    <span className="avatar avatar--24" role="img" aria-label={`Бот ${displayName}`} data-avatar-kind={icon ? 'bot-icon' : 'bot-fallback'}>
      {icon ? <img src={media.url!} alt="" width={24} height={24} onError={() => setFailedUrl(media.url)} /> : (
        <svg data-testid="thread-bot-avatar" width={24} height={24} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden="true">
          <path d="M12 3v3M9 3h6M3 11v6m18-6v6" />
          <rect x={6} y={7} width={12} height={14} rx={3} />
          <path d="M9 12h1m4 0h1m-6 5h6" />
        </svg>
      )}
    </span>
  );
}

export const ThreadAvatar = memo(function ThreadAvatar(props: Props) {
  if ((props.isBot || props.fromWebhook) && !props.isDm) return <BotAvatar {...props} />;
  return <Avatar userId={props.userId ?? ''} name={props.displayName || props.fallbackName} size={24} />;
});
