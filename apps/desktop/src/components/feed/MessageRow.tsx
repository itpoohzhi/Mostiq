import { memo } from 'react';
import type { ThreadMessage } from '../../api';
import { displayAuthorLabel } from '../../lib/displayLabel';
import { resolveSelf } from '../../lib/isSelf';
import { BellOffIcon, CheckCheckIcon, CheckIcon } from '../icons';

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function formatTimeMeta(ts: number): { short: string; iso: string; full: string } {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return { short: '', iso: '', full: '' };
  return {
    short: d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    iso: d.toISOString(),
    full: d.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  };
}

export function isOwnMessage(message: ThreadMessage, meUserId?: string | null): boolean {
  return resolveSelf(message, meUserId) === true;
}

export interface MessageRowProps {
  message: ThreadMessage;
  meUserId?: string | null;
  highlighted?: boolean;
  canMarkReply?: boolean;
  onMarkAnswered?: () => void;
  onMarkNoReply?: () => void;
}

export const MessageRow = memo(function MessageRow({
  message,
  meUserId = null,
  highlighted = false,
  canMarkReply = false,
  onMarkAnswered,
  onMarkNoReply,
}: MessageRowProps) {
  const mine = isOwnMessage(message, meUserId);
  const cls = [mine ? 'message message-mine' : 'message message-other', highlighted ? 'message-highlighted' : '']
    .filter(Boolean)
    .join(' ');
  const timeMeta = formatTimeMeta(message.ts);
  return (
    <article className={cls} data-message-id={message.id} data-highlighted={highlighted ? 'true' : undefined}>
      <header>
        {mine ? (
          <span className="me-pill" aria-label="Отправлено из вашей сессии">
            <span>Вы</span>
            <CheckCheckIcon size={13} aria-hidden />
          </span>
        ) : null}
        <strong>{displayAuthorLabel(message.author)}</strong>
        <time className="muted-text msg-time tabular-nums" dateTime={timeMeta.iso} title={timeMeta.full}>
          {timeMeta.short}
        </time>
        {!mine && canMarkReply && (onMarkAnswered || onMarkNoReply) && (
          <span className="msg-reply-actions">
            {onMarkAnswered && (
              <button type="button" className="msg-action-btn" data-testid="msg-answered-btn" onClick={onMarkAnswered}>
                <CheckIcon size={13} aria-hidden />
                <span>Ответил</span>
              </button>
            )}
            {onMarkNoReply && (
              <button type="button" className="msg-action-btn" data-testid="msg-no-reply-btn" onClick={onMarkNoReply}>
                <BellOffIcon size={13} aria-hidden />
                <span>Без ответа</span>
              </button>
            )}
          </span>
        )}
      </header>
      <p className="message-text">{message.text}</p>
    </article>
  );
});
