import { memo, type ReactNode } from 'react';
import type { ThreadMessage } from '../../api';
import { resolveSelf } from '../../lib/isSelf';
import { BellOffIcon, CheckIcon } from '../icons';
import { MessageBubble, type MessageGroupPosition } from './MessageBubble';

export { formatTime, formatTimeMeta } from './MessageBubble';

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
  groupPosition?: MessageGroupPosition;
  quoteSlot?: ReactNode;
  actionsSlot?: ReactNode;
}

export const MessageRow = memo(function MessageRow({
  message,
  meUserId = null,
  highlighted = false,
  canMarkReply = false,
  onMarkAnswered,
  onMarkNoReply,
  groupPosition = 'single',
  quoteSlot,
  actionsSlot,
}: MessageRowProps) {
  const self = resolveSelf(message, meUserId);
  const showReplyActions = self !== true && canMarkReply && Boolean(onMarkAnswered || onMarkNoReply);
  const replyActions = showReplyActions ? (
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
  ) : null;

  return (
    <MessageBubble
      message={message}
      self={self}
      highlighted={highlighted}
      groupPosition={groupPosition}
      quoteSlot={quoteSlot}
      actionsSlot={<>{actionsSlot}{replyActions}</>}
    />
  );
});
