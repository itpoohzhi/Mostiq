import { memo, useState } from 'react';
import type { CSSProperties } from 'react';
import { getAvatarUrl } from '../../api/presence';
import type { PresenceStatus } from '../../api/types-presence';
import { PresenceBadge } from './PresenceBadge';

/** 32 — лента сообщений, 24 — список тредов. */
export type AvatarSize = 24 | 32;

export interface AvatarProps {
  userId: string;
  /** Отображаемое имя для инициалов и подписи; без него инициалы берутся из userId. */
  name?: string;
  size?: AvatarSize;
  /** Если задан — в правом нижнем углу рисуется PresenceBadge. */
  status?: PresenceStatus;
  className?: string;
}

const firstChar = (s: string): string => Array.from(s)[0] ?? '';

/** Инициалы: первые буквы первых двух слов имени, иначе первый символ userId. */
export function getInitials(name: string | undefined, userId: string): string {
  const words = (name ?? '').trim().split(/[\s._-]+/u).filter(Boolean);
  const parts = words.length > 0 ? words.slice(0, 2).map(firstChar) : [firstChar(userId.trim())];
  return parts.join('').toLocaleUpperCase() || '?';
}

/** Круглый аватар пользователя: картинка, при ошибке загрузки — инициалы; опциональный бейдж присутствия справа внизу. */
export const Avatar = memo(function Avatar({ userId, name, size = 32, status, className }: AvatarProps) {
  const [failedFor, setFailedFor] = useState<string | null>(null);
  // Ошибка привязана к userId: смена пользователя автоматически даёт новую попытку загрузки.
  const failed = failedFor === userId;

  const label = name?.trim() || userId;
  const base = `avatar avatar--${size}`;

  const rootStyle: CSSProperties = {
    position: 'relative',
    display: 'inline-flex',
    width: size,
    height: size,
    flex: `0 0 ${size}px`,
  };
  const circleStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    borderRadius: '50%',
    background: 'var(--avatar-fallback-bg)',
    color: 'var(--avatar-fallback-fg)',
    fontSize: size === 24 ? 10 : 12,
    fontWeight: 600,
    lineHeight: 1,
    userSelect: 'none',
  };

  return (
    <span className={className ? `${base} ${className}` : base} style={rootStyle} data-testid="avatar">
      <span style={circleStyle} role="img" aria-label={label} title={label}>
        {failed ? (
          <span aria-hidden="true" data-testid="avatar-initials">{getInitials(name, userId)}</span>
        ) : (
          <img
            src={getAvatarUrl(userId)}
            alt=""
            width={size}
            height={size}
            loading="lazy"
            decoding="async"
            draggable={false}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            onError={() => setFailedFor(userId)}
          />
        )}
      </span>
      {status ? (
        <PresenceBadge
          status={status}
          size={size === 24 ? 10 : 12}
          className="avatar__presence"
          style={{ position: 'absolute', right: -1, bottom: -1 }}
        />
      ) : null}
    </span>
  );
});
