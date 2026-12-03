// Кликабельная фамилия/имя автора в шапке сообщения: поиск по автору, ЛС или копирование.
import { useMemo, useRef, useState, type CSSProperties } from 'react';
import type { DirectoryUser, MentionInteraction } from '../../api/types';
import { MenuSurface, type MenuActionItem } from '../menu/MenuSurface';
import { copyToClipboardSafe } from '../menu/menuActions';
import { Avatar, type AvatarSize } from '../avatar/Avatar';
import { CustomStatusEmoji } from '../status/CustomStatusEmoji';
import type { CustomStatusDto, PresenceStatus } from '../../api/types-presence';

export interface AuthorChipProps {
  label: string;
  userId?: string;
  className: string;
  style?: CSSProperties;
  testId?: string;
  isStrong?: boolean;
  avatarSize?: AvatarSize;
  customStatus?: CustomStatusDto | null;
  presenceStatus?: PresenceStatus;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

function findAuthorCandidate(users: readonly DirectoryUser[], userId: string | undefined, label: string): DirectoryUser | null {
  if (userId) {
    const byId = users.find((u) => u.id === userId);
    if (byId) return byId;
  }
  const norm = label.trim().toLowerCase();
  if (!norm) return null;
  return users.find((u) => (u.display_name ?? '').trim().toLowerCase() === norm || u.username.toLowerCase() === norm) ?? null;
}

export function AuthorChip({ label, userId, className, style, testId, isStrong = false, avatarSize, customStatus, presenceStatus, mentionContext, onNotice }: AuthorChipProps) {
  const [open, setOpen] = useState(false);
  const [resolved, setResolved] = useState<DirectoryUser | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const user = useMemo(
    () => resolved ?? (mentionContext ? findAuthorCandidate(mentionContext.users, userId, label) : null),
    [resolved, mentionContext, userId, label],
  );

  const items = useMemo<MenuActionItem[]>(() => {
    const target: DirectoryUser = user ?? { id: userId || label, username: label, display_name: label };
    const dmReady = Boolean(user?.dm_channel_id && mentionContext?.onOpenDm);
    return [
      {
        id: 'author-search',
        label: 'Найти сообщения автора',
        disabled: !mentionContext?.onSearchMention,
        onSelect: () => mentionContext?.onSearchMention(target),
      },
      {
        id: 'author-dm',
        label: 'Открыть ЛС с автором',
        disabled: !dmReady,
        reason: dmReady ? undefined : 'ЛС с автором недоступен локально',
        onSelect: () => { if (user && dmReady) mentionContext?.onOpenDm?.(user); },
      },
      {
        id: 'author-copy',
        label: 'Скопировать имя автора',
        onSelect: () => {
          void copyToClipboardSafe(user?.username ? `@${user.username}` : label)
            .then((ok) => onNotice?.(ok ? 'Имя автора скопировано' : 'Не удалось скопировать'));
        },
      },
    ];
  }, [user, userId, label, mentionContext, onNotice]);

  const avatarUserId = userId || user?.id;
  const content = <>
    {avatarSize && avatarUserId && <Avatar userId={avatarUserId} name={label} size={avatarSize} status={presenceStatus} />}
    {label}
    <CustomStatusEmoji customStatus={customStatus} />
  </>;

  if (!mentionContext) {
    return isStrong
      ? <strong className={className} style={style} data-testid={testId}>{content}</strong>
      : <span className={className} style={style} data-testid={testId}>{content}</span>;
  }

  const handleClick = () => {
    if (!user && mentionContext.resolveUsers) {
      void mentionContext.resolveUsers(label).then((list) => {
        if (list[0]) setResolved(list[0]);
      }).catch(() => {
        onNotice?.('Не удалось загрузить профиль автора');
      });
    }
    setOpen(true);
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`author-link-btn ${className}`}
        style={style}
        data-testid={testId ?? 'msg-author-btn'}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={handleClick}
      >
        {content}
      </button>
      <MenuSurface
        open={open}
        items={items}
        label={`Действия для ${label}`}
        triggerRef={triggerRef}
        placement="bottom-start"
        onClose={() => setOpen(false)}
      />
    </>
  );
}
