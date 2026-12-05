import type { CSSProperties } from 'react';
import type { MentionInteraction, ThreadMessage } from '../../api/types';
import type { PresenceStatus } from '../../api/types-presence';
import type { AuthorState } from '../../lib/displayLabel';
import { Avatar } from '../avatar/Avatar';
import { AuthorChip } from './AuthorChip';

export interface AuthorIdentProps {
  message: Pick<ThreadMessage, 'user_id'>;
  label: string;
  state: AuthorState;
  slot: number;
  showAvatar?: boolean;
  showAuthor?: boolean;
  showSelfPill?: boolean;
  presence?: PresenceStatus;
  compact?: boolean;
  mentionContext?: MentionInteraction;
  onNotice?: (message: string) => void;
}

const MUTED_STYLE: CSSProperties = { color: 'var(--text-muted)', fontStyle: 'italic' };

/** Аватар и имя человека по состоянию разрешения (ux-contracts §4.1); цвет --author-N только для full/username. */
export function AuthorIdent({
  message, label, state, slot, showAvatar = true, showAuthor = true, showSelfPill = false, presence, compact = false, mentionContext, onNotice,
}: AuthorIdentProps) {
  const userId = message.user_id ?? '';
  const pending = state === 'pending';
  const known = state === 'full' || state === 'username';
  const nameStyle: CSSProperties | undefined = known ? { color: `var(--author-${slot})` } : pending ? undefined : MUTED_STYLE;

  const avatar = !showAvatar ? null : pending ? (
    <span className="avatar author-avatar" data-testid="message-avatar" data-author-state={state} aria-hidden="true" aria-label="Загрузка имени" />
  ) : (
    <span className="avatar-wrap" data-testid="message-avatar" data-author-state={state}>
      <Avatar userId={userId} name={label.replace(/^@/, '')} size={compact ? 24 : 32} status={presence} />
    </span>
  );

  const name = !showAuthor ? null : pending ? (
    <span className="author-skeleton message-author" data-author-state={state} aria-label="Загрузка имени" role="img" />
  ) : (
    <AuthorChip
      label={label}
      userId={userId || undefined}
      className="message-author"
      style={showSelfPill ? undefined : nameStyle}
      isStrong
      mentionContext={mentionContext}
      onNotice={onNotice}
    />
  );

  return (
    <>
      {avatar}
      {showSelfPill && (
        <span className="me-pill" data-testid="msg-self-badge" aria-label="Отправлено из вашей сессии">✓✓ Вы</span>
      )}
      {name}
    </>
  );
}

export default AuthorIdent;
