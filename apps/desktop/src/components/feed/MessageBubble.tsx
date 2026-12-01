import { memo, type ReactNode } from 'react';
import type { ThreadMessage } from '../../api';
import { displayAuthorLabel } from '../../lib/displayLabel';
import type { SelfState } from '../../lib/isSelf';
import { MessageBody } from './MessageBody';

export type MessageGroupPosition = 'single' | 'first' | 'middle' | 'last';

export interface MessageBubbleProps {
  message: ThreadMessage;
  self?: SelfState;
  highlighted?: boolean;
  groupPosition?: MessageGroupPosition;
  quoteSlot?: ReactNode;
  actionsSlot?: ReactNode;
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

export function formatTimeMeta(ts: number): { short: string; iso: string; full: string } {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return { short: '', iso: '', full: '' };
  return {
    short: date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }),
    iso: date.toISOString(),
    full: date.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }),
  };
}

function authorColor(userId?: string): string {
  const value = userId ?? '';
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (Math.imul(hash, 31) + value.charCodeAt(index)) >>> 0;
  }
  return `var(--author-${(hash % 8) + 1})`;
}

function selfDataValue(self: SelfState): 'true' | 'false' | 'unknown' {
  return self === null ? 'unknown' : String(self) as 'true' | 'false';
}

function buildBubbleClassName(self: SelfState, highlighted: boolean): string {
  return [
    'message',
    self === true ? 'message-mine' : 'message-other',
    highlighted ? 'message-highlighted' : '',
  ].filter(Boolean).join(' ');
}

export const MessageBubble = memo(function MessageBubble({
  message,
  self = null,
  highlighted = false,
  groupPosition = 'single',
  quoteSlot,
  actionsSlot,
}: MessageBubbleProps) {
  const time = formatTimeMeta(message.ts);
  const className = buildBubbleClassName(self, highlighted);

  return (
    <article
      className={className}
      data-message-id={message.id}
      data-highlighted={highlighted ? 'true' : undefined}
      data-self={selfDataValue(self)}
      data-group-position={groupPosition}
    >
      <header>
        {self === true ? (
          <span className="me-pill" aria-label="Отправлено из вашей сессии">✓✓ Вы</span>
        ) : null}
        <strong style={{ color: authorColor(message.user_id) }}>
          {displayAuthorLabel(message.author)}
        </strong>
        <time className="muted-text msg-time tabular-nums" dateTime={time.iso} title={time.full}>
          {time.short}
        </time>
        {actionsSlot}
      </header>
      {quoteSlot}
      <MessageBody text={message.text} />
    </article>
  );
});
