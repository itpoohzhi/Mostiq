import { Avatar as UserAvatar } from '../avatar/Avatar';

/** Адаптер карточки треда/ЛС к существующему контракту общего аватара. */
export function Avatar({ userId, displayName, fallbackName = 'Участник', size }: { userId?: string; displayName: string; fallbackName?: string; size: 24 }) {
  return <UserAvatar userId={userId ?? ''} name={displayName || fallbackName} size={size} />;
}
